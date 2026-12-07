import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { DomainError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, relatedOrderScope } from "@/modules/identity/scope";
import { buildInvoiceSnapshot, invoiceTotalsProblems, readInvoiceSnapshot } from "./snapshot";

type Tx = Prisma.TransactionClient;

export const INVOICES_PAGE_SIZE = 50;

/** Orders that never became a sale cannot be invoiced. */
const NOT_INVOICEABLE = new Set(["DRAFT", "CANCELLED"]);

/**
 * Issues the order's invoice (FR-INVOC-01): one per order, sequential "INV-000001" number per
 * business, totals copied from the order snapshot. Idempotent: issuing again returns the existing
 * invoice. The row is append-only (database trigger), so the number and totals never change.
 */
export async function issueInvoice(actor: StaffActor, orderId: string) {
  assertCan(actor, "invoices.issue");
  await assertOrderInScope(actor, orderId);
  return db.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, include: { items: { orderBy: { id: "asc" } }, invoice: true } });
    if (!order) throw new NotFoundError("Order");
    if (order.invoice) return { invoice: order.invoice, created: false };
    if (NOT_INVOICEABLE.has(order.status)) throw new DomainError("A cancelled order cannot be invoiced.", "NOT_INVOICEABLE");
    const settings = await tx.businessSettings.findUnique({ where: { businessId: actor.businessId } });
    const snapshot = buildInvoiceSnapshot(order, {
      storeName: settings?.storeName ?? "",
      vatRegistrationNumber: settings?.vatRegistrationNumber ?? null,
      supportPhone: settings?.supportPhone ?? null,
      supportEmail: settings?.supportEmail ?? null,
    });
    const problems = invoiceTotalsProblems(snapshot);
    if (problems.length) throw new DomainError(`The order totals do not add up (${problems.join("; ")}); the invoice was not issued.`, "INVOICE_TOTALS");
    // Lock the sequence row before inserting so concurrent issues get consecutive numbers.
    const number = formatDocumentNumber("INV", await nextSequenceValue(tx, actor.businessId, "INVOICE"));
    const invoice = await tx.invoice.create({
      data: { businessId: actor.businessId, orderId: order.id, number, issuedById: actor.userId, snapshot, totalMinor: order.totalMinor },
    });
    await recordAudit(tx, actor, { action: "invoice.issued", entityType: "Invoice", entityId: invoice.id, after: { number, orderNumber: order.number, totalMinor: order.totalMinor } });
    return { invoice, created: true };
  });
}

/** Credit note against an invoice (refund or store credit on a completed return). Inside the caller's transaction. */
export async function issueCreditNoteTx(tx: Tx, actor: StaffActor, input: { invoiceId: string; returnId: string | null; amountMinor: number; reason: string }) {
  assertCan(actor, "invoices.issue");
  const invoice = await tx.invoice.findFirst({ where: { id: input.invoiceId, businessId: actor.businessId }, include: { creditNotes: true } });
  if (!invoice) throw new NotFoundError("Invoice");
  const credited = invoice.creditNotes.reduce((n, c) => n + c.amountMinor, 0);
  if (input.amountMinor <= 0) throw new DomainError("A credit note must be for more than zero.", "CREDIT_NOTE_AMOUNT");
  if (credited + input.amountMinor > invoice.totalMinor) throw new DomainError("Credit notes cannot exceed the invoice total.", "CREDIT_NOTE_AMOUNT");
  const number = formatDocumentNumber("CN", await nextSequenceValue(tx, actor.businessId, "CREDIT_NOTE"));
  const note = await tx.creditNote.create({
    data: { businessId: actor.businessId, number, invoiceId: invoice.id, returnId: input.returnId, amountMinor: input.amountMinor, reason: input.reason.slice(0, 300), issuedById: actor.userId },
  });
  await recordAudit(tx, actor, { action: "credit_note.issued", entityType: "CreditNote", entityId: note.id, after: { number, invoice: invoice.number, amountMinor: input.amountMinor } });
  return note;
}

export async function getInvoice(actor: StaffActor, id: string) {
  assertCan(actor, "invoices.view");
  const invoice = await db.invoice.findFirst({
    where: { AND: [await relatedOrderScope(actor)], id, businessId: actor.businessId },
    include: { order: { select: { id: true, number: true, status: true, paymentStatus: true, customerId: true } }, creditNotes: { orderBy: { issuedAt: "asc" } } },
  });
  if (!invoice) throw new NotFoundError("Invoice");
  const snapshot = readInvoiceSnapshot(invoice.snapshot);
  if (!snapshot) throw new DomainError("This invoice was stored in an unknown format.", "INVOICE_FORMAT");
  return { ...invoice, snapshot };
}

export async function listInvoices(actor: StaffActor, filters: { q?: string; page?: number }) {
  assertCan(actor, "invoices.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.InvoiceWhereInput = {
    AND: [await relatedOrderScope(actor)],
    businessId: actor.businessId,
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { order: { number: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.invoice.findMany({
      where,
      orderBy: { issuedAt: "desc" },
      skip: (page - 1) * INVOICES_PAGE_SIZE,
      take: INVOICES_PAGE_SIZE,
      include: { order: { select: { id: true, number: true, contactName: true, currency: true } }, creditNotes: { select: { amountMinor: true } } },
    }),
    db.invoice.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / INVOICES_PAGE_SIZE)) };
}
