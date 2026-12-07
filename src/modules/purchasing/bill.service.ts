import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertWholeBusiness } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import {
  billedDifference,
  billStatusFor,
  businessDate,
  daysOverdue,
  dueOn,
  minorToMajorText,
  minorToNumber,
  OPEN_BILL,
  parseBillFilter,
  parseIsoDate,
  paymentError,
  remainingMinor,
  SUPPLIER_PAYMENT_METHODS,
  supplierAging,
  type BillFilter,
} from "./bill-rules";

type Client = Prisma.TransactionClient;

export const BILLS_PAGE_SIZE = 50;
const EXPORT_LIMIT = 10_000;

const RECEIVED_PO = ["PARTIALLY_RECEIVED", "RECEIVED"] as const;

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

export interface BillFilters {
  filter?: string;
  supplierId?: string;
  q?: string;
  page?: number;
}

function whereFor(actor: StaffActor, filters: BillFilters): Prisma.SupplierBillWhereInput {
  const filter: BillFilter = parseBillFilter(filters.filter);
  const q = filters.q?.trim();
  const and: Prisma.SupplierBillWhereInput[] = [];
  if (filter === "open" || filter === "overdue") and.push({ status: { in: [...OPEN_BILL] } });
  if (filter === "paid") and.push({ status: "PAID" });
  if (filter === "void") and.push({ status: "VOID" });
  if (filter === "overdue") {
    const today = parseIsoDate(businessDate())!;
    and.push({ OR: [{ dueDate: { lt: today } }, { dueDate: null, billDate: { lt: today } }] });
  }
  if (filters.supplierId) and.push({ supplierId: filters.supplierId });
  if (q) and.push({ OR: [{ number: { contains: q, mode: "insensitive" } }, { supplierRef: { contains: q, mode: "insensitive" } }, { supplier: { name: { contains: q, mode: "insensitive" } } }] });
  return { businessId: actor.businessId, AND: and };
}

const listInclude = { supplier: { select: { name: true } }, purchaseOrder: { select: { number: true } } } as const;
type ListedBill = Prisma.SupplierBillGetPayload<{ include: typeof listInclude }>;

/** No BigInt leaves the service: amounts become display numbers here. */
function toRow(b: ListedBill, today: string) {
  const due = dueOn(b);
  const open = OPEN_BILL.includes(b.status);
  return {
    id: b.id,
    number: b.number,
    supplierName: b.supplier.name,
    supplierRef: b.supplierRef,
    purchaseOrderNumber: b.purchaseOrder?.number ?? null,
    billDate: b.billDate,
    dueDate: b.dueDate,
    status: b.status,
    currency: b.currency,
    amountMinor: minorToNumber(b.amountMinor),
    paidMinor: minorToNumber(b.paidMinor),
    balanceMinor: open ? minorToNumber(remainingMinor(b)) : 0,
    daysLate: open ? Math.max(0, daysOverdue(due, today)) : 0,
  };
}

export async function listBills(actor: StaffActor, filters: BillFilters) {
  assertCan(actor, "payables.view");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1) || 1);
  const where = whereFor(actor, filters);
  const today = businessDate();
  const [rows, total] = await Promise.all([
    db.supplierBill.findMany({ where, orderBy: [{ billDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * BILLS_PAGE_SIZE, take: BILLS_PAGE_SIZE, include: listInclude }),
    db.supplierBill.count({ where }),
  ]);
  return { rows: rows.map((b) => toRow(b, today)), total, page, pageCount: Math.max(1, Math.ceil(total / BILLS_PAGE_SIZE)) };
}

/** What is owed to each supplier today, by age. */
export async function getPayablesAging(actor: StaffActor) {
  assertCan(actor, "payables.view");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const open = await db.supplierBill.findMany({
    where: { businessId: actor.businessId, status: { in: [...OPEN_BILL] } },
    select: { supplierId: true, amountMinor: true, paidMinor: true, billDate: true, dueDate: true, supplier: { select: { name: true } } },
  });
  const rows = supplierAging(open.map(({ supplier, ...b }) => ({ ...b, supplierName: supplier.name })), businessDate());
  const owed = rows.reduce((n, r) => n + r.totalMinor, 0n);
  const notDue = rows.reduce((n, r) => n + r.buckets.notDue, 0n);
  return {
    owedMinor: minorToNumber(owed),
    overdueMinor: minorToNumber(owed - notDue),
    openBills: open.length,
    suppliers: rows.map((r) => ({
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      totalMinor: minorToNumber(r.totalMinor),
      buckets: { notDue: minorToNumber(r.buckets.notDue), d30: minorToNumber(r.buckets.d30), d60: minorToNumber(r.buckets.d60), d90: minorToNumber(r.buckets.d90), older: minorToNumber(r.buckets.older) },
    })),
  };
}

/** Suppliers that can be billed, and (for the filter) every supplier that has bills. */
export async function listBillSuppliers(actor: StaffActor) {
  assertCan(actor, "payables.view");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  return db.supplier.findMany({
    where: { businessId: actor.businessId, OR: [{ isActive: true }, { supplierBills: { some: {} } }] },
    orderBy: { name: "asc" },
    select: { id: true, name: true, isActive: true },
  });
}

/** Value received (at purchase order cost) and billed so far (non-void bills), per purchase order. */
async function purchaseOrderTotals(client: Client, purchaseOrderIds: string[]) {
  const [items, billed] = await Promise.all([
    client.goodsReceiptItem.findMany({ where: { receipt: { purchaseOrderId: { in: purchaseOrderIds } } }, select: { quantity: true, unitCostMinor: true, receipt: { select: { purchaseOrderId: true } } } }),
    client.supplierBill.groupBy({ by: ["purchaseOrderId"], where: { purchaseOrderId: { in: purchaseOrderIds }, status: { not: "VOID" } }, _sum: { amountMinor: true } }),
  ]);
  const out = new Map(purchaseOrderIds.map((id) => [id, { receivedMinor: 0n, billedMinor: 0n }]));
  for (const i of items) {
    const row = out.get(i.receipt.purchaseOrderId ?? "");
    if (row) row.receivedMinor += BigInt(i.quantity) * BigInt(i.unitCostMinor);
  }
  for (const b of billed) {
    const row = out.get(b.purchaseOrderId ?? "");
    if (row) row.billedMinor += b._sum.amountMinor ?? 0n;
  }
  return out;
}

/** Received purchase orders a bill can be linked to. */
export async function listBillablePurchaseOrders(actor: StaffActor) {
  assertCan(actor, "payables.manage");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const orders = await db.purchaseOrder.findMany({
    where: { businessId: actor.businessId, status: { in: [...RECEIVED_PO] } },
    orderBy: { createdAt: "desc" },
    take: 300,
    select: { id: true, number: true, supplierId: true },
  });
  const totals = await purchaseOrderTotals(db, orders.map((o) => o.id));
  return orders.map((o) => ({ ...o, receivedMinor: minorToNumber(totals.get(o.id)!.receivedMinor), billedMinor: minorToNumber(totals.get(o.id)!.billedMinor) }));
}

const amount = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const minor = parseMajorToMinor(v);
    if (minor === null || minor <= 0) {
      ctx.addIssue({ code: "custom", message: "Enter an amount like 4500 or 4500.50" });
      return z.NEVER;
    }
    return BigInt(minor);
  });

const date = (message: string) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      const d = parseIsoDate(v);
      if (!d) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return d;
    });

const optionalDate = (message: string) =>
  z
    .string()
    .trim()
    .optional()
    .default("")
    .transform((v, ctx) => {
      if (!v) return null;
      const d = parseIsoDate(v);
      if (!d) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return d;
    });

const billSchema = z.object({
  supplierId: z.string().min(1, "Choose a supplier"),
  purchaseOrderId: z.string().optional().default(""),
  supplierRef: z.string().trim().min(1, "Enter the supplier's bill number").max(80),
  billDate: date("Enter the bill date"),
  dueDate: optionalDate("Enter a valid date"),
  amount,
  note: z.string().trim().max(500).optional().default(""),
  acceptDifference: z.boolean().optional().default(false),
});

export async function createBill(actor: StaffActor, raw: unknown) {
  assertCan(actor, "payables.manage");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const input = billSchema.parse(raw);
  const errors: Record<string, string> = {};
  if (input.billDate > parseIsoDate(businessDate())!) errors.billDate = "The bill date cannot be in the future";
  if (input.dueDate && input.dueDate < input.billDate) errors.dueDate = "The due date cannot be before the bill date";
  const supplier = await db.supplier.findFirst({ where: { id: input.supplierId, businessId: actor.businessId, isActive: true }, select: { id: true, name: true } });
  if (!supplier) errors.supplierId = "Choose an active supplier";
  if (Object.keys(errors).length || !supplier) throw new ValidationError("Please correct the highlighted fields.", errors);
  try {
    return await db.$transaction(async (tx) => {
      let comparison: { receivedMinor: bigint; billedMinor: bigint; differenceMinor: bigint } | null = null;
      if (input.purchaseOrderId) {
        // Two bills for one purchase order are compared one after the other.
        await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${input.purchaseOrderId} AND "businessId" = ${actor.businessId} FOR UPDATE`;
        const po = await tx.purchaseOrder.findFirst({ where: { id: input.purchaseOrderId, businessId: actor.businessId, supplierId: supplier.id, status: { in: [...RECEIVED_PO] } }, select: { id: true, number: true } });
        if (!po) throw new ValidationError("Choose a received purchase order of this supplier.", { purchaseOrderId: "Choose a received purchase order of this supplier" });
        const totals = (await purchaseOrderTotals(tx, [po.id])).get(po.id)!;
        const billedMinor = totals.billedMinor + input.amount;
        const differenceMinor = billedDifference(totals.receivedMinor, billedMinor);
        comparison = { receivedMinor: totals.receivedMinor, billedMinor, differenceMinor };
        if (differenceMinor > 0n && !(input.acceptDifference && input.note.length >= 3)) {
          throw new ValidationError(
            `Billed for ${po.number} would be ${formatMoney(minorToNumber(billedMinor))}, which is ${formatMoney(minorToNumber(differenceMinor))} more than the ${formatMoney(minorToNumber(totals.receivedMinor))} received. Check the bill, or accept the difference and explain it in the note.`,
            { acceptDifference: "Accept the difference to continue", ...(input.note.length >= 3 ? {} : { note: "Explain the difference" }) },
          );
        }
      }
      const number = formatDocumentNumber("BILL", await nextSequenceValue(tx, actor.businessId, "SUPPLIER_BILL"));
      const bill = await tx.supplierBill.create({
        data: {
          businessId: actor.businessId,
          number,
          supplierId: supplier.id,
          purchaseOrderId: input.purchaseOrderId || null,
          supplierRef: input.supplierRef,
          billDate: input.billDate,
          dueDate: input.dueDate,
          amountMinor: input.amount,
          note: input.note || null,
          createdById: actor.userId,
        },
      });
      await recordAudit(tx, actor, { action: "supplier_bill.created", entityType: "SupplierBill", entityId: bill.id, after: { number, supplier: supplier.name, supplierRef: input.supplierRef, amountMinor: input.amount, purchaseOrderId: input.purchaseOrderId || null, comparison } });
      return { id: bill.id, number };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("This supplier's bill number is already recorded.", { supplierRef: "Already recorded for this supplier" });
    throw error;
  }
}

export async function getBill(actor: StaffActor, id: string) {
  assertCan(actor, "payables.view");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const bill = await db.supplierBill.findFirst({
    where: { id, businessId: actor.businessId },
    include: { ...listInclude, supplierPayments: { orderBy: [{ paidOn: "desc" }, { createdAt: "desc" }] } },
  });
  if (!bill) throw new NotFoundError("Supplier bill");
  const totals = bill.purchaseOrderId ? (await purchaseOrderTotals(db, [bill.purchaseOrderId])).get(bill.purchaseOrderId)! : null;
  const userIds = [bill.createdById, ...bill.supplierPayments.map((p) => p.recordedById)].filter((u): u is string => !!u);
  const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
  const name = (userId: string | null) => (userId ? (users.find((u) => u.id === userId)?.name ?? null) : null);
  return {
    ...toRow(bill, businessDate()),
    balanceText: OPEN_BILL.includes(bill.status) ? minorToMajorText(remainingMinor(bill)) : "0.00",
    isOpen: OPEN_BILL.includes(bill.status),
    canVoid: bill.status === "UNPAID" && bill.paidMinor === 0n,
    note: bill.note,
    voidReason: bill.voidReason,
    createdAt: bill.createdAt,
    createdByName: name(bill.createdById),
    purchaseOrder: bill.purchaseOrderId && bill.purchaseOrder && totals
      ? {
          id: bill.purchaseOrderId,
          number: bill.purchaseOrder.number,
          receivedMinor: minorToNumber(totals.receivedMinor),
          billedMinor: minorToNumber(totals.billedMinor),
          differenceMinor: minorToNumber(billedDifference(totals.receivedMinor, totals.billedMinor)),
        }
      : null,
    payments: bill.supplierPayments.map((p) => ({ id: p.id, amountMinor: minorToNumber(p.amountMinor), method: p.method, paidOn: p.paidOn, reference: p.reference, recordedByName: name(p.recordedById) })),
  };
}

const paymentSchema = z.object({
  amount,
  method: z.enum(SUPPLIER_PAYMENT_METHODS, { message: "Choose cash or bank" }),
  paidOn: date("Enter the payment date"),
  reference: z.string().trim().max(120).optional().default(""),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Please reload the page and try again"),
});

/**
 * Records money paid to a supplier. Never more than the balance (guarded against concurrent
 * payments); re-sending the same form returns the payment that was already recorded.
 */
export async function recordSupplierPayment(actor: StaffActor, billId: string, raw: unknown): Promise<{ duplicate: boolean }> {
  assertCan(actor, "payables.manage");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const input = paymentSchema.parse(raw);
  if (input.paidOn > parseIsoDate(businessDate())!) throw new ValidationError("The payment date cannot be in the future.", { paidOn: "Cannot be in the future" });
  const idempotencyKey = `bill:${billId}:${input.idempotencyKey}`;
  const recorded = async () => {
    const existing = await db.supplierPayment.findUnique({ where: { idempotencyKey }, select: { businessId: true, amountMinor: true } });
    if (!existing || existing.businessId !== actor.businessId) return false;
    if (existing.amountMinor !== input.amount) throw new ConflictError("This form was already used for another payment. Reload the page and try again.");
    return true;
  };
  if (await recorded()) return { duplicate: true };
  try {
    return await db.$transaction(async (tx) => {
      const bill = await tx.supplierBill.findFirst({ where: { id: billId, businessId: actor.businessId } });
      if (!bill) throw new NotFoundError("Supplier bill");
      const problem = paymentError(bill, input.amount);
      if (problem) throw new ValidationError(problem, { amount: problem });
      const paidMinor = bill.paidMinor + input.amount;
      const status = billStatusFor(bill.amountMinor, paidMinor);
      const updated = await tx.supplierBill.updateMany({ where: { id: bill.id, paidMinor: bill.paidMinor, status: bill.status }, data: { paidMinor, status } });
      if (updated.count !== 1) throw new ConflictError("This bill was just changed by someone else. Reload and try again.");
      const payment = await tx.supplierPayment.create({
        data: { businessId: actor.businessId, billId: bill.id, currency: bill.currency, amountMinor: input.amount, method: input.method, paidOn: input.paidOn, reference: input.reference || null, idempotencyKey, recordedById: actor.userId },
      });
      await recordAudit(tx, actor, {
        action: "supplier_payment.recorded",
        entityType: "SupplierBill",
        entityId: bill.id,
        before: { status: bill.status, paidMinor: bill.paidMinor },
        after: { status, paidMinor, paymentId: payment.id, amountMinor: input.amount, method: input.method, reference: input.reference || null },
      });
      return { duplicate: false };
    });
  } catch (error) {
    if ((isUniqueViolation(error) || error instanceof ConflictError) && (await recorded())) return { duplicate: true };
    throw error;
  }
}

const voidSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) });

/** Only a bill nobody has paid anything on can be voided; the row stays for history. */
export async function voidBill(actor: StaffActor, billId: string, raw: unknown) {
  assertCan(actor, "payables.manage");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const { reason } = voidSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const bill = await tx.supplierBill.findFirst({ where: { id: billId, businessId: actor.businessId }, select: { id: true, number: true, status: true, paidMinor: true } });
    if (!bill) throw new NotFoundError("Supplier bill");
    if (bill.status !== "UNPAID" || bill.paidMinor !== 0n) throw new DomainError("Only an unpaid bill can be voided.", "BILL_NOT_VOIDABLE");
    const updated = await tx.supplierBill.updateMany({ where: { id: bill.id, status: "UNPAID", paidMinor: 0n }, data: { status: "VOID", voidReason: reason } });
    if (updated.count !== 1) throw new ConflictError("This bill was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "supplier_bill.voided", entityType: "SupplierBill", entityId: bill.id, before: { status: "UNPAID" }, after: { status: "VOID", number: bill.number }, reason });
  });
}

export async function exportBillsCsv(actor: StaffActor, filters: BillFilters): Promise<string> {
  assertCan(actor, "payables.view");
  assertCan(actor, "reports.export");
  await assertModuleEnabled(actor.businessId, "payables");
  await assertWholeBusiness(actor);
  const bills = await db.supplierBill.findMany({ where: whereFor(actor, filters), orderBy: [{ billDate: "desc" }, { createdAt: "desc" }], take: EXPORT_LIMIT, include: listInclude });
  const today = businessDate();
  const open = (b: ListedBill) => OPEN_BILL.includes(b.status);
  const csv = toCsv(bills, [
    { header: "number", value: (b) => b.number },
    { header: "supplier", value: (b) => b.supplier.name },
    { header: "supplier_bill_number", value: (b) => b.supplierRef },
    { header: "purchase_order", value: (b) => b.purchaseOrder?.number },
    { header: "bill_date", value: (b) => b.billDate.toISOString().slice(0, 10) },
    { header: "due_date", value: (b) => dueOn(b) },
    { header: "status", value: (b) => b.status },
    { header: "currency", value: (b) => b.currency },
    { header: "amount", value: (b) => minorToMajorText(b.amountMinor) },
    { header: "paid", value: (b) => minorToMajorText(b.paidMinor) },
    { header: "balance", value: (b) => (open(b) ? minorToMajorText(remainingMinor(b)) : "0.00") },
    { header: "days_overdue", value: (b) => (open(b) ? Math.max(0, daysOverdue(dueOn(b), today)) : 0) },
    { header: "note", value: (b) => b.note },
  ]);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "supplier_bill.exported", entityType: "SupplierBill", after: { rows: bills.length, filters } }));
  return csv;
}
