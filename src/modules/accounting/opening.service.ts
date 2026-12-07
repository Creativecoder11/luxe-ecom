import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, ValidationError } from "@/lib/errors";
import { DEFAULT_CURRENCY, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { OUTSTANDING_PAYMENT } from "@/modules/payments/transitions";
import { assertAccounting, lockLedgerSetup } from "./access";
import { loadAccountMap } from "./account.service";
import { createEntryTx, postEntryTx } from "./journal.service";
import { findOpeningEntry } from "./opening-date";
import { inventoryValue, openingLines, openingSourceId, receivableBefore } from "./opening.rules";
import { NOT_SALES, OPENING_SOURCE } from "./posting-rules";
import { businessDateKey, businessDayStart, isDateKey, ledgerDecimal, ledgerMoney, mappingDefinition, parseDateKey, sumBig, type MappingKey } from "./rules";

type Client = Prisma.TransactionClient;

/** A balance read from the records of other modules, as of the start of the opening date. */
interface Figure {
  key: MappingKey;
  label: string;
  source: string;
  /** null: the records cannot tell this date's value. */
  amountMinor: bigint | null;
  notes: string[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function inventoryFigure(client: Client, businessId: string, start: Date): Promise<Figure> {
  const balances = await client.stockBalance.groupBy({ by: ["variantId"], where: { variant: { businessId } }, _sum: { onHand: true } });
  const moved = await client.stockMovement.groupBy({ by: ["variantId"], where: { businessId, createdAt: { gte: start } }, _sum: { onHandDelta: true } });
  const variants = await client.productVariant.findMany({ where: { businessId }, select: { id: true, costMinor: true } });
  const onHand = new Map(balances.map((b) => [b.variantId, b._sum.onHand ?? 0]));
  const movedSince = new Map(moved.map((m) => [m.variantId, m._sum.onHandDelta ?? 0]));
  const stock = inventoryValue(variants.map((v) => ({ onHand: onHand.get(v.id) ?? 0, movedSince: movedSince.get(v.id) ?? 0, costMinor: v.costMinor })));
  const transfers = await client.stockTransferItem.findMany({
    where: { transfer: { businessId, dispatchedAt: { lt: start }, OR: [{ status: "IN_TRANSIT" }, { status: "RECEIVED", receivedAt: { gte: start } }] } },
    select: { quantity: true, receivedQty: true, transfer: { select: { status: true } }, variant: { select: { costMinor: true } } },
  });
  const inTransit = sumBig(transfers.map((t) => BigInt(t.transfer.status === "IN_TRANSIT" ? t.quantity - t.receivedQty : t.quantity) * BigInt(t.variant.costMinor ?? 0)));
  const notes = ["Stock at the start of today, at today's moving average cost. The records keep no cost for earlier days."];
  if (inTransit > 0n) notes.push(`Includes ${ledgerMoney(inTransit)} in transit between warehouses.`);
  if (stock.uncosted) notes.push(`${plural(stock.uncosted, "stocked product has", "stocked products have")} no cost and ${stock.uncosted === 1 ? "is" : "are"} not included.`);
  if (stock.negative) notes.push(`${plural(stock.negative, "product has", "products have")} negative stock and ${stock.negative === 1 ? "is" : "are"} not included.`);
  return { key: "inventory", label: "Inventory", source: "Stock on hand at moving average cost", amountMinor: stock.amountMinor + inTransit, notes };
}

async function codFigure(client: Client, businessId: string, start: Date): Promise<Figure> {
  // Undelivered parcels are left out: their sale is posted when they are delivered.
  const delivered = { businessId, deliveredAt: { lt: start }, status: { notIn: NOT_SALES }, currency: DEFAULT_CURRENCY } satisfies Prisma.OrderWhereInput;
  const open = await client.payment.aggregate({
    where: { method: "COD", order: delivered, OR: [{ status: { in: [...OUTSTANDING_PAYMENT] } }, { remittedAt: { gte: start } }, { remittanceItems: { some: { settledAt: { gte: start } } } }] },
    _sum: { amountMinor: true },
  });
  const failed = await client.payment.count({ where: { method: "COD", status: "FAILED_COLLECTION", order: delivered } });
  const notes = ["Delivered COD orders that were not remitted at the start of today, by their status now. Earlier statuses are not kept for every payment."];
  if (failed) notes.push(`${plural(failed, "failed collection is", "failed collections are")} not included.`);
  return { key: "cod_receivable", label: "COD outstanding", source: "Delivered COD payments not remitted", amountMinor: BigInt(open._sum.amountMinor ?? 0), notes };
}

async function receivableFigure(client: Client, businessId: string, start: Date): Promise<Figure> {
  const entries = await client.creditLedgerEntry.findMany({ where: { businessId, currency: DEFAULT_CURRENCY, createdAt: { lt: start } }, select: { kind: true, amountMinor: true, orderId: true, order: { select: { deliveredAt: true } } } });
  const balance = receivableBefore(entries.map((e) => ({ kind: e.kind, amountMinor: e.amountMinor, hasOrder: e.orderId !== null, deliveredAt: e.order?.deliveredAt ?? null })), start);
  const notes = ["Wholesale credit ledger before this date. Payments already received for orders delivered later reduce it."];
  if (balance.leftOut) notes.push(`${plural(balance.leftOut, "ledger line", "ledger lines")} of orders not delivered by then ${balance.leftOut === 1 ? "is" : "are"} left out: those sales are posted on delivery.`);
  return { key: "accounts_receivable", label: "Wholesale balances", source: "Wholesale credit ledger", amountMinor: balance.amountMinor, notes };
}

async function payableFigure(client: Client, businessId: string, dateKey: string, start: Date): Promise<Figure> {
  const before = parseDateKey(dateKey)!;
  const bills = await client.supplierBill.findMany({
    where: { businessId, currency: DEFAULT_CURRENCY, status: { not: "VOID" }, billDate: { lt: before } },
    select: { amountMinor: true, purchaseOrderId: true, purchaseOrder: { select: { receipts: { where: { receivedAt: { lt: start } }, take: 1, select: { id: true } } } }, supplierPayments: { where: { paidOn: { lt: before } }, select: { amountMinor: true } } },
  });
  const counted = bills.filter((b) => b.purchaseOrderId === null || (b.purchaseOrder?.receipts.length ?? 0) > 0);
  const notes = ["Supplier bills before this date, less payments before this date. Bills voided since are left out.", "Goods received but not billed yet are not included: add them, because their later payment is posted against this account."];
  if (counted.length < bills.length) notes.push(`${plural(bills.length - counted.length, "bill", "bills")} for goods not received by then ${bills.length - counted.length === 1 ? "is" : "are"} left out: the receipt posts the amount.`);
  return { key: "accounts_payable", label: "Unpaid supplier bills", source: "Supplier bills and payments", amountMinor: sumBig(counted.map((b) => b.amountMinor - sumBig(b.supplierPayments.map((p) => p.amountMinor)))), notes };
}

/** Inventory cost and COD statuses exist only as they are now, so those two figures are offered for today alone. */
async function recordFigures(client: Client, businessId: string, dateKey: string, today: string): Promise<Figure[]> {
  const start = businessDayStart(dateKey);
  const unknown = (key: MappingKey, label: string): Figure => ({ key, label, source: "Not in the records for this date", amountMinor: null, notes: ["The records only hold the current value. Choose today as the opening date to use it, or type a figure from your own count of that date."] });
  const isToday = dateKey === today;
  return [
    isToday ? await inventoryFigure(client, businessId, start) : unknown("inventory", "Inventory"),
    isToday ? await codFigure(client, businessId, start) : unknown("cod_receivable", "COD outstanding"),
    await receivableFigure(client, businessId, start),
    await payableFigure(client, businessId, dateKey, start),
  ];
}

const NOT_OPENING: Prisma.JournalEntryWhereInput = { OR: [{ sourceType: null }, { sourceType: { not: OPENING_SOURCE } }] };

/** Why opening balances cannot be posted on this date, or null. */
async function blockedReason(client: Client, businessId: string, dateKey: string, today: string): Promise<string | null> {
  const existing = await findOpeningEntry(client, businessId);
  if (existing) return `Opening balances are already posted with ${existing.number}. Correct them with a journal entry, or reverse that entry first.`;
  if (dateKey > today) return "The opening date cannot be in the future.";
  const earlier = await client.journalEntry.findFirst({
    where: { businessId, status: "POSTED", entryDate: { lt: parseDateKey(dateKey)! }, AND: [NOT_OPENING, { OR: [{ reversalOfId: null }, { reversalOf: { is: NOT_OPENING } }] }] },
    orderBy: { entryDate: "asc" },
    select: { number: true },
  });
  if (earlier) return `${earlier.number} is already posted before this date, so opening balances would count its amounts twice.`;
  const equity = (await loadAccountMap(client, businessId)).get("opening_equity");
  if (!equity) return "Choose the opening balance equity account in the posting rules first.";
  return equity.isActive ? null : "The opening balance equity account is inactive.";
}

// ---------- Page ----------

export async function openingOverview(actor: StaffActor, askedDate: string | undefined) {
  await assertAccounting(actor, "accounting.view");
  const businessId = actor.businessId;
  const today = businessDateKey(new Date());
  const date = askedDate && isDateKey(askedDate) && askedDate <= today ? askedDate : today;
  const [existing, map, accounts] = await Promise.all([
    findOpeningEntry(db, businessId),
    loadAccountMap(db, businessId),
    db.accountingAccount.findMany({ where: { businessId, isActive: true, type: { in: ["ASSET", "LIABILITY", "EQUITY"] } }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true } }),
  ]);
  if (existing) return { state: "posted" as const, entry: { id: existing.id, number: existing.number, dateKey: existing.dateKey, postedAt: existing.postedAt } };
  const blocked = await blockedReason(db, businessId, date, today);
  const figures = await recordFigures(db, businessId, date, today);
  const equityId = map.get("opening_equity")?.accountId;
  return {
    state: "open" as const,
    date,
    today,
    blocked,
    figures: figures.map((f) => ({ key: f.key, label: f.label, source: f.source, notes: f.notes, amountMinor: f.amountMinor, account: mappingDefinition(f.key)?.label ?? f.key, accountId: map.get(f.key)?.accountId ?? null })),
    equityAccount: accounts.filter((a) => a.id === equityId).map((a) => `${a.code} ${a.name}`)[0] ?? null,
    rows: accounts
      .filter((a) => a.id !== equityId)
      .map((a) => {
        const own = figures.filter((f) => map.get(f.key)?.accountId === a.id);
        const known = own.filter((f) => f.amountMinor !== null);
        const proposed = sumBig(known.map((f) => f.amountMinor ?? 0n));
        return { accountId: a.id, label: `${a.code} ${a.name}`, type: a.type, proposed: known.length ? ledgerDecimal(proposed) : "", source: own.length ? own.map((f) => f.source).join("; ") : "Typed by staff", currentOnly: own.some((f) => f.key === "inventory" || f.key === "cod_receivable") };
      }),
  };
}

// ---------- Posting ----------

const openingSchema = z.object({
  date: z.string().trim().refine(isDateKey, "Enter the opening date"),
  ownFigures: z.boolean().optional().default(false),
  lines: z.array(z.object({ accountId: z.string().min(1).max(40), amount: z.string().trim().max(30).default("") })).max(500),
});

/** Posts the opening entry, once. Figures are typed or confirmed by staff; the records' own figures go to the audit log. */
export async function postOpening(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.post");
  assertCan(actor, "accounting.manage");
  const input = openingSchema.parse(raw);
  const businessId = actor.businessId;
  const today = businessDateKey(new Date());
  const errors: Record<string, string> = {};
  const typed = input.lines.flatMap((l) => {
    if (!l.amount) return [];
    const minor = parseMajorToMinor(l.amount);
    if (minor === null) errors[l.accountId] = "Enter an amount like 450 or 450.50";
    return minor ? [{ accountId: l.accountId, amountMinor: BigInt(minor) }] : [];
  });
  if (new Set(input.lines.map((l) => l.accountId)).size !== input.lines.length) throw new ValidationError("Each account can appear once.");
  if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted amounts.", errors);
  try {
    return await db.$transaction(async (tx) => {
      await lockLedgerSetup(tx, businessId);
      const blocked = await blockedReason(tx, businessId, input.date, today);
      if (blocked) throw new DomainError(blocked, "OPENING_BLOCKED");
      const map = await loadAccountMap(tx, businessId);
      const equityId = map.get("opening_equity")!.accountId;
      const accounts = await tx.accountingAccount.findMany({ where: { businessId, isActive: true, type: { in: ["ASSET", "LIABILITY", "EQUITY"] }, id: { in: typed.map((t) => t.accountId) } }, select: { id: true, type: true } });
      const currentOnly = [map.get("inventory")?.accountId, map.get("cod_receivable")?.accountId];
      const amounts = typed.map((t) => {
        const account = accounts.find((a) => a.id === t.accountId);
        if (!account || t.accountId === equityId) throw new ValidationError("Choose active asset, liability or equity accounts only.", { [t.accountId]: "Not available" });
        return { ...t, type: account.type };
      });
      if (input.date !== today && !input.ownFigures && amounts.some((a) => currentOnly.includes(a.accountId))) {
        throw new ValidationError("The records hold inventory and COD only as they are now. Use today as the opening date, or confirm that these figures are your own count.", { ownFigures: "Confirm the figures" });
      }
      const { lines, balancingMinor } = openingLines(amounts, equityId);
      if (lines.length < 2) throw new ValidationError("Enter at least one balance.");
      const reversedBefore = await tx.journalEntry.count({ where: { businessId, sourceType: OPENING_SOURCE } });
      const entry = await createEntryTx(tx, actor, { dateKey: input.date, memo: `Opening balances ${input.date}`, lines, source: { type: OPENING_SOURCE, id: openingSourceId(businessId, reversedBefore) } });
      // Again, now that the entry number is locked: a document being posted meanwhile has finished or will see this entry.
      const late = await blockedReason(tx, businessId, input.date, today);
      if (late) throw new ConflictError(late);
      await postEntryTx(tx, actor, entry.id);
      const figures = await recordFigures(tx, businessId, input.date, today);
      await recordAudit(tx, actor, {
        action: "opening_balances.posted",
        entityType: "JournalEntry",
        entityId: entry.id,
        after: {
          entry: entry.number,
          date: input.date,
          balancingMinor,
          ownFigures: input.ownFigures,
          fromRecords: figures.map((f) => ({ figure: f.label, amountMinor: f.amountMinor })),
          lines: lines.map((l) => ({ accountId: l.accountId, debitMinor: l.debitMinor, creditMinor: l.creditMinor })),
        },
      });
      return { id: entry.id, number: entry.number };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("Opening balances were just posted by someone else. Reload the page.");
    throw error;
  }
}
