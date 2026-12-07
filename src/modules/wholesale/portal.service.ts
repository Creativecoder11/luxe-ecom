import "server-only";
import { z } from "zod";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { consumeRateLimit, type RateLimitRule } from "@/lib/security/rate-limit";
import { isModuleEnabled } from "@/modules/features/flags";
import { VARIANT_NAME_SELECT, variantLabel } from "./pricing";
import { priceQuoteLines, quoteItemsSchema } from "./quote.service";
import { ageEntries, agingEntry, ALLOCATION_KEY, businessDateKey, quotePastValidity } from "./rules";

/** Requests a customer may have waiting at the same time. */
const MAX_OPEN_REQUESTS = 5;
const LEDGER_LIMIT = 50;

/**
 * The signed-in customer's own ACTIVE account, or null (module off, no account, not active). Found only
 * through the customer record linked to their login, never through a phone number.
 */
async function ownAccount(businessId: string, userId: string) {
  if (!(await isModuleEnabled(businessId, "wholesale"))) return null;
  return db.wholesaleAccount.findFirst({
    where: { businessId, status: "ACTIVE", customer: { userId } },
    select: { id: true, customerId: true, companyName: true, currency: true, priceListId: true, balanceMinor: true, creditLimitMinor: true, minOrderMinor: true, paymentTermsDays: true, dealer: { select: { code: true, salesRepId: true } } },
  });
}

/** Products on the account's price list that can be ordered now, with quantity breaks. */
async function listPrices(businessId: string, priceListId: string | null) {
  if (!priceListId) return [];
  const rows = await db.variantPrice.findMany({
    where: { priceListId, variant: { businessId, isActive: true, product: { status: "ACTIVE" } } },
    orderBy: [{ variant: { product: { title: "asc" } } }, { variant: { position: "asc" } }],
    take: 2000,
    select: { amountMinor: true, variant: { select: { id: true, sku: true, ...VARIANT_NAME_SELECT, priceRules: { where: { priceListId }, orderBy: { minQty: "asc" }, select: { minQty: true, amountMinor: true } } } } },
  });
  return rows.map((r) => ({ variantId: r.variant.id, sku: r.variant.sku, label: variantLabel(r.variant), amountMinor: r.amountMinor, breaks: r.variant.priceRules }));
}

export async function getWholesalePortal(businessId: string, userId: string) {
  const account = await ownAccount(businessId, userId);
  if (!account) return null;
  const [ledger, aging, orders, quotes, prices] = await Promise.all([
    // No staff notes: only the kind, amount and order are shown.
    // Allocations (two entries that cancel out) are internal bookkeeping and would only confuse here.
    db.creditLedgerEntry.findMany({ where: { accountId: account.id, businessId, NOT: { idempotencyKey: { startsWith: ALLOCATION_KEY } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LEDGER_LIMIT, select: { id: true, kind: true, amountMinor: true, balanceAfterMinor: true, dueOn: true, reference: true, createdAt: true, order: { select: { number: true } } } }),
    db.creditLedgerEntry.findMany({ where: { accountId: account.id, businessId }, select: { amountMinor: true, orderId: true, dueOn: true, createdAt: true, idempotencyKey: true } }),
    db.order.findMany({ where: { businessId, customerId: account.customerId, source: "WHOLESALE" }, orderBy: { placedAt: "desc" }, take: 50, select: { id: true, number: true, status: true, paymentStatus: true, paymentMethod: true, totalMinor: true, currency: true, placedAt: true } }),
    db.quote.findMany({ where: { businessId, accountId: account.id }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, number: true, status: true, subtotalMinor: true, taxMinor: true, shippingMinor: true, totalMinor: true, currency: true, validUntil: true, createdAt: true, updatedAt: true, quoteItems: { orderBy: { id: "asc" }, select: { quantity: true, unitPriceMinor: true, lineTotalMinor: true, variant: { select: { sku: true, ...VARIANT_NAME_SELECT } } } } } }),
    listPrices(businessId, account.priceListId),
  ]);
  const today = businessDateKey();
  const aged = ageEntries(aging.map(agingEntry), today);
  return {
    account,
    ledger,
    overdueMinor: aged.overdueMinor,
    orders,
    quotes: quotes.map(({ quoteItems, updatedAt, ...q }) => ({
      ...q,
      /** The customer answers exactly what they were shown: a quote changed since then is refused. */
      version: updatedAt.toISOString(),
      expired: q.status === "SENT" && quotePastValidity(q.validUntil, today),
      canAnswer: q.status === "SENT" && !quotePastValidity(q.validUntil, today),
      // Lines and prices are final only once the quote is sent.
      items: q.status === "REQUESTED" || q.status === "DRAFT" ? [] : quoteItems.map((i) => ({ sku: i.variant.sku, label: variantLabel(i.variant), quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, lineTotalMinor: i.lineTotalMinor })),
    })),
    prices,
  };
}

const ANSWER_LIMIT: RateLimitRule = { name: "wholesale-quote-answer:user", limit: 20, windowSeconds: 60 * 60 };

const answerSchema = z.object({
  to: z.enum(["ACCEPTED", "REJECTED"], { message: "Choose accept or reject" }),
  reason: z.string().trim().max(300).optional().default(""),
  version: z.iso.datetime({ message: "Please reload the page and try again" }),
});

/** The customer accepts or rejects a SENT quote of their own account, until its valid-until day ends. */
export async function answerQuote(businessId: string, userId: string, quoteId: string, raw: unknown): Promise<{ number: string; to: "ACCEPTED" | "REJECTED" }> {
  await consumeRateLimit(db, ANSWER_LIMIT, userId);
  const input = answerSchema.parse(raw);
  const account = await ownAccount(businessId, userId);
  if (!account) throw new NotFoundError("Wholesale account");
  return db.$transaction(async (tx) => {
    const quote = await tx.quote.findFirst({ where: { id: quoteId, businessId, accountId: account.id }, select: { id: true, number: true, status: true, validUntil: true, totalMinor: true, updatedAt: true } });
    if (!quote) throw new NotFoundError("Quote");
    if (quote.status !== "SENT") throw new ConflictError("This quote was already answered or changed. Reload the page.");
    if (quotePastValidity(quote.validUntil, businessDateKey())) throw new DomainError("This quote has expired. Please request a new one.", "QUOTE_EXPIRED");
    const updated = await tx.quote.updateMany({ where: { id: quote.id, status: "SENT", updatedAt: new Date(input.version), account: { status: "ACTIVE" } }, data: { status: input.to } });
    if (updated.count !== 1) throw new ConflictError("This quote was just changed. Reload the page and check it again.");
    await tx.auditLog.create({
      data: { businessId, actorType: "CUSTOMER", actorId: userId, action: input.to === "ACCEPTED" ? "quote.accepted_by_customer" : "quote.rejected_by_customer", entityType: "Quote", entityId: quote.id, before: { status: "SENT" }, after: { status: input.to, number: quote.number, totalMinor: quote.totalMinor }, reason: input.reason || null },
    });
    return { number: quote.number, to: input.to };
  });
}

const requestSchema = z.object({ note: z.string().trim().max(1000).optional().default(""), items: quoteItemsSchema });

/** The customer asks for a quote (REQUESTED). Only products on their own list; prices come from the server. */
export async function requestQuote(businessId: string, userId: string, raw: unknown): Promise<{ number: string }> {
  const input = requestSchema.parse(raw);
  const account = await ownAccount(businessId, userId);
  if (!account) throw new NotFoundError("Wholesale account");
  if (!account.priceListId) throw new DomainError("Your account has no price list yet. Please contact us.", "NO_PRICE_LIST");
  const listed = await db.variantPrice.findMany({ where: { priceListId: account.priceListId, variantId: { in: input.items.map((i) => i.variantId) } }, select: { variantId: true } });
  if (listed.length !== input.items.length) throw new ValidationError("A product is not on your price list. Remove it and try again.", { items: "Not on your price list" });
  const priced = await priceQuoteLines(db, businessId, account.priceListId, input.items, 0);
  return db.$transaction(async (tx) => {
    // Serializes one account's requests, so the limit holds for simultaneous submits.
    await tx.$queryRaw`SELECT "id" FROM "wholesale_accounts" WHERE "id" = ${account.id} FOR UPDATE`;
    const open = await tx.quote.count({ where: { accountId: account.id, status: "REQUESTED" } });
    if (open >= MAX_OPEN_REQUESTS) throw new DomainError("You already have several requests waiting. We will answer those first.", "TOO_MANY_REQUESTS");
    const number = formatDocumentNumber("QT", await nextSequenceValue(tx, businessId, "QUOTE"));
    const quote = await tx.quote.create({
      data: { businessId, number, accountId: account.id, salesRepId: account.dealer?.salesRepId ?? null, status: "REQUESTED", currency: account.currency, ...priced.totals, note: input.note || null, quoteItems: { create: priced.items } },
      select: { id: true },
    });
    await tx.auditLog.create({ data: { businessId, actorType: "CUSTOMER", actorId: userId, action: "quote.requested", entityType: "Quote", entityId: quote.id, after: { number, totalMinor: priced.totals.totalMinor } } });
    return { number };
  }, HEAVY_TRANSACTION);
}

/** Whether to show the wholesale link: the module is on and the customer's own account is active. */
export async function hasWholesalePortal(businessId: string, userId: string): Promise<boolean> {
  if (!(await isModuleEnabled(businessId, "wholesale"))) return false;
  return (await db.wholesaleAccount.count({ where: { businessId, status: "ACTIVE", customer: { userId } } })) > 0;
}
