import "server-only";
import { z } from "zod";
import type { Prisma, QuoteStatus } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { toCsv } from "@/lib/csv";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { MAX_STORED_MINOR, minorDigits, parseMajorToMinor } from "@/lib/money";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { accountScope, assertQuoteWriter, quoteScope, quoteWriter, repScope, writableAccount, type QuoteWriter } from "@/modules/distribution/rep-scope";
import { assertModuleEnabled, isModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { getCommerceSettings } from "@/modules/settings/commerce.service";
import { loadLineVariants, priceLines, priceWholesale, pricingLines, VARIANT_NAME_SELECT, variantLabel } from "./pricing";
import { businessDateKey, canMoveQuote, dateKeyOf, parseDateKey, QUOTE_STATUS_LABEL, quotePastValidity, selectPrice } from "./rules";

type Tx = Prisma.TransactionClient;
const MODULE = "wholesale";
export const QUOTES_PAGE_SIZE = 50;

async function enter(actor: StaffActor) {
  assertCan(actor, "wholesale.view");
  await assertModuleEnabled(actor.businessId, MODULE);
}

/** Changing quotes: wholesale.manage for every account, or a sales rep for their own dealers. */
async function enterWriter(actor: StaffActor): Promise<QuoteWriter> {
  if (!can(actor, "wholesale.manage")) assertCan(actor, "wholesale.create");
  await assertModuleEnabled(actor.businessId, MODULE);
  return assertQuoteWriter(actor);
}

/** A rep sells at the account's own prices: list prices only, when the account has a list. */
function assertOnPriceList(writer: QuoteWriter, priceListId: string | null, offList: readonly string[]) {
  if (writer.all || !priceListId || offList.length === 0) return;
  throw new ValidationError(`Not on this account's price list: ${offList.slice(0, 5).join(", ")}. Ask a manager to add the price.`, { items: "A product is not on the price list" });
}

export const quoteItemsSchema = z
  .array(z.object({ variantId: z.string().min(1, "Choose a product"), quantity: z.coerce.number({ message: "Enter a quantity" }).int("Whole units only").min(1, "At least 1").max(1_000_000) }))
  .min(1, "Add at least one product")
  .max(200, "At most 200 products")
  .refine((items) => new Set(items.map((i) => i.variantId)).size === items.length, "Each product can appear once; combine the quantities.");

const deliveryFee = z
  .string()
  .trim()
  .optional()
  .default("")
  .transform((v, ctx) => {
    const minor = v ? parseMajorToMinor(v) : 0;
    if (minor === null || minor < 0 || minor > MAX_STORED_MINOR) {
      ctx.addIssue({ code: "custom", message: "Enter an amount like 500 or 500.50" });
      return z.NEVER;
    }
    return minor;
  });

const quoteSchema = z.object({
  accountId: z.string().min(1, "Choose an account"),
  salesRepId: z.string().trim().optional().default(""),
  validUntil: z.string().trim().optional().default(""),
  deliveryFee,
  note: z.string().trim().max(1000).optional().default(""),
  items: quoteItemsSchema,
});

function parseValidUntil(value: string): Date | null {
  if (!value) return null;
  const date = parseDateKey(value);
  if (!date) throw new ValidationError("Enter a valid date.", { validUntil: "Enter a valid date" });
  if (value < businessDateKey()) throw new ValidationError("The date is in the past.", { validUntil: "Choose today or later" });
  return date;
}

/** Prices the lines from the account's list and totals them with VAT. Delivery is the fee staff entered. */
export async function priceQuoteLines(client: Tx | typeof db, businessId: string, priceListId: string | null, items: readonly { variantId: string; quantity: number }[], shippingMinor: number) {
  const settings = await getCommerceSettings(client, businessId);
  const lines = await priceLines(client, businessId, priceListId, items);
  const pricing = priceWholesale({
    lines: pricingLines(lines.map((l) => ({ variant: l.variant, quantity: l.quantity, unitPriceMinor: l.price.unitPriceMinor }))),
    pricesIncludeTax: settings.pricesIncludeTax,
    coupon: null,
    zone: null,
    paymentMethod: null,
  });
  const totalMinor = pricing.totalMinor + shippingMinor;
  if (totalMinor > MAX_STORED_MINOR) throw new ValidationError("The total is too large for one quote. Split it into smaller quotes.", { items: "Total too large" });
  const priced = new Map(pricing.lines.map((l) => [l.key, l]));
  return {
    totals: { subtotalMinor: pricing.subtotalMinor, taxMinor: pricing.taxMinor, shippingMinor, totalMinor },
    items: lines.map((l) => ({ variantId: l.variant.id, quantity: l.quantity, unitPriceMinor: l.price.unitPriceMinor, lineTotalMinor: priced.get(l.variant.id)!.lineTotalMinor })),
    /** Products priced at retail because they are not on the account's list. */
    offList: lines.filter((l) => l.price.source === "RETAIL").map((l) => l.variant.label),
  };
}

async function activeAccount(businessId: string, accountId: string, writer: QuoteWriter) {
  const account = await db.wholesaleAccount.findFirst({ where: { id: accountId, businessId, AND: [writableAccount(writer)] }, select: { id: true, companyName: true, status: true, priceListId: true, currency: true, dealer: { select: { salesRepId: true } } } });
  if (!account) throw new ValidationError("Choose an account.", { accountId: "Choose an account" });
  if (account.status !== "ACTIVE") throw new ValidationError("Only active accounts can be quoted.", { accountId: "Account is not active" });
  return account;
}

/** An active rep of this business, or null when none was chosen. The current rep may stay even if inactive. */
async function resolveRep(businessId: string, salesRepId: string, current: string | null): Promise<string | null> {
  if (!salesRepId) return null;
  if (salesRepId === current) return current;
  const rep = await db.salesRep.findFirst({ where: { id: salesRepId, businessId, isActive: true }, select: { id: true } });
  if (!rep) throw new ValidationError("Choose an active sales rep.", { salesRepId: "Choose an active sales rep" });
  return rep.id;
}

export async function createQuote(actor: StaffActor, raw: unknown) {
  const writer = await enterWriter(actor);
  const input = quoteSchema.parse(raw);
  const account = await activeAccount(actor.businessId, input.accountId, writer);
  // A dealer's own rep is credited unless staff choose another one. Reps can only credit themselves.
  const salesRepId = writer.all && input.salesRepId ? await resolveRep(actor.businessId, input.salesRepId, account.dealer?.salesRepId ?? null) : (account.dealer?.salesRepId ?? null);
  const validUntil = parseValidUntil(input.validUntil);
  // Delivery fees are agreed by managers: a rep's quote starts without one.
  const priced = await priceQuoteLines(db, actor.businessId, account.priceListId, input.items, writer.all ? input.deliveryFee : 0);
  assertOnPriceList(writer, account.priceListId, priced.offList);
  return db.$transaction(async (tx) => {
    const number = formatDocumentNumber("QT", await nextSequenceValue(tx, actor.businessId, "QUOTE"));
    const quote = await tx.quote.create({
      data: { businessId: actor.businessId, number, accountId: account.id, salesRepId, status: "DRAFT", validUntil, currency: account.currency, ...priced.totals, note: input.note || null, createdById: actor.userId, quoteItems: { create: priced.items } },
      select: { id: true },
    });
    await recordAudit(tx, actor, { action: "quote.created", entityType: "Quote", entityId: quote.id, after: { number, account: account.companyName, salesRepId, ...priced.totals } });
    return quote;
  }, HEAVY_TRANSACTION);
}

/** Replaces a draft's lines; every price is worked out again. */
export async function updateQuote(actor: StaffActor, id: string, raw: unknown) {
  const writer = await enterWriter(actor);
  const input = quoteSchema.omit({ accountId: true }).parse(raw);
  const quote = await db.quote.findFirst({ where: { id, businessId: actor.businessId, account: writableAccount(writer) }, include: { account: { select: { priceListId: true } } } });
  if (!quote) throw new NotFoundError("Quote");
  if (quote.status !== "DRAFT") throw new ConflictError("Only draft quotes can be changed.");
  // A rep keeps the credited rep and the delivery fee a manager set.
  const salesRepId = writer.all ? await resolveRep(actor.businessId, input.salesRepId, quote.salesRepId) : quote.salesRepId;
  const validUntil = parseValidUntil(input.validUntil);
  const priced = await priceQuoteLines(db, actor.businessId, quote.account.priceListId, input.items, writer.all ? input.deliveryFee : quote.shippingMinor);
  assertOnPriceList(writer, quote.account.priceListId, priced.offList);
  await db.$transaction(async (tx) => {
    const updated = await tx.quote.updateMany({ where: { id, status: "DRAFT", updatedAt: quote.updatedAt, account: writableAccount(writer) }, data: { salesRepId, validUntil, note: input.note || null, ...priced.totals } });
    if (updated.count !== 1) throw new ConflictError("This quote was just changed by someone else. Reload and try again.");
    await tx.quoteItem.deleteMany({ where: { quoteId: id } });
    await tx.quoteItem.createMany({ data: priced.items.map((i) => ({ ...i, quoteId: id })) });
    await recordAudit(tx, actor, { action: "quote.updated", entityType: "Quote", entityId: id, before: { totalMinor: quote.totalMinor, salesRepId: quote.salesRepId }, after: { salesRepId, ...priced.totals, items: priced.items } });
  }, HEAVY_TRANSACTION);
}

const moveSchema = z.object({
  to: z.enum(["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED"]),
  validUntil: z.string().trim().optional().default(""),
  reason: z.string().trim().max(300).optional().default(""),
});

/**
 * Status changes except conversion. Sending prices the lines again and freezes them. Nothing is
 * emailed: "sent" records that staff gave the quote to the customer.
 */
export async function moveQuote(actor: StaffActor, id: string, raw: unknown) {
  const writer = await enterWriter(actor);
  const input = moveSchema.parse(raw);
  const to: QuoteStatus = input.to;
  const quote = await db.quote.findFirst({ where: { id, businessId: actor.businessId, account: writableAccount(writer) }, include: { account: { select: { status: true, priceListId: true } }, quoteItems: { select: { variantId: true, quantity: true } } } });
  if (!quote) throw new NotFoundError("Quote");
  if (!canMoveQuote(quote.status, to)) throw new DomainError(`A quote that is "${QUOTE_STATUS_LABEL[quote.status]}" cannot become "${QUOTE_STATUS_LABEL[to]}".`, "INVALID_TRANSITION");
  const past = quotePastValidity(quote.validUntil, businessDateKey());
  if (to === "ACCEPTED" && past) throw new DomainError("This quote is past its valid-until date. Mark it expired or return it to draft.", "QUOTE_EXPIRED");
  if (to === "EXPIRED" && !past) throw new DomainError("This quote is still valid.", "QUOTE_VALID");
  if (to === "REJECTED" && !input.reason) throw new ValidationError("Enter why the quote was rejected.", { reason: "Enter a reason" });
  if (to === "SENT" && quote.account.status !== "ACTIVE") throw new DomainError("The account is not active.", "ACCOUNT_NOT_ACTIVE");

  const data: Prisma.QuoteUpdateManyMutationInput = { status: to };
  let items: Awaited<ReturnType<typeof priceQuoteLines>>["items"] | null = null;
  if (to === "SENT") {
    const validUntil = parseValidUntil(input.validUntil);
    if (!validUntil) throw new ValidationError("Enter how long the quote is valid.", { validUntil: "Choose a date" });
    const priced = await priceQuoteLines(db, actor.businessId, quote.account.priceListId, quote.quoteItems, quote.shippingMinor);
    Object.assign(data, { validUntil, ...priced.totals });
    items = priced.items;
  }
  await db.$transaction(async (tx) => {
    const updated = await tx.quote.updateMany({ where: { id, status: quote.status, updatedAt: quote.updatedAt, account: writableAccount(writer) }, data });
    if (updated.count !== 1) throw new ConflictError("This quote was just changed by someone else. Reload and try again.");
    for (const i of items ?? []) await tx.quoteItem.update({ where: { quoteId_variantId: { quoteId: id, variantId: i.variantId } }, data: { unitPriceMinor: i.unitPriceMinor, lineTotalMinor: i.lineTotalMinor } });
    await recordAudit(tx, actor, { action: "quote.status_changed", entityType: "Quote", entityId: id, before: { status: quote.status, totalMinor: quote.totalMinor }, after: { status: to, ...(to === "SENT" ? { totalMinor: data.totalMinor, validUntil: input.validUntil } : {}) }, reason: input.reason || null });
  }, HEAVY_TRANSACTION);
}

const STATUSES: readonly QuoteStatus[] = ["REQUESTED", "DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED", "CONVERTED"];

export interface QuoteFilters {
  status?: string;
  q?: string;
  /** One account's quotes. */
  accountId?: string;
}

async function quoteListWhere(actor: StaffActor, filters: QuoteFilters): Promise<Prisma.QuoteWhereInput> {
  const status = STATUSES.find((s) => s === filters.status);
  const q = filters.q?.trim();
  return {
    businessId: actor.businessId,
    AND: [quoteScope(await repScope(actor))],
    ...(status ? { status } : {}),
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { account: { companyName: { contains: q, mode: "insensitive" } } }] } : {}),
  };
}

const EXPORT_LIMIT = 10_000;

/** CSV of the quotes matching the list filters, limited to what the actor may see (newest first). */
export async function exportQuotesCsv(actor: StaffActor, filters: QuoteFilters): Promise<{ csv: string }> {
  assertCan(actor, "reports.export");
  await enter(actor);
  const rows = await db.quote.findMany({
    where: await quoteListWhere(actor, filters),
    orderBy: { createdAt: "desc" },
    take: EXPORT_LIMIT,
    include: { account: { select: { companyName: true } }, salesRep: { select: { code: true } }, order: { select: { number: true } } },
  });
  const major = (minor: number, currency: string) => (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));
  const csv = toCsv(rows, [
    { header: "quote", value: (r) => r.number },
    { header: "created", value: (r) => businessDateKey(r.createdAt) },
    { header: "account", value: (r) => r.account.companyName },
    { header: "status", value: (r) => QUOTE_STATUS_LABEL[r.status] },
    { header: "sales_rep", value: (r) => r.salesRep?.code },
    { header: "valid_until", value: (r) => (r.validUntil ? dateKeyOf(r.validUntil) : "") },
    { header: "goods", value: (r) => major(r.subtotalMinor, r.currency) },
    { header: "vat", value: (r) => major(r.taxMinor, r.currency) },
    { header: "delivery", value: (r) => major(r.shippingMinor, r.currency) },
    { header: "total", value: (r) => major(r.totalMinor, r.currency) },
    { header: "currency", value: (r) => r.currency },
    { header: "order", value: (r) => r.order?.number },
  ]);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "quotes.exported", entityType: "Quote", after: { rows: rows.length } }));
  return { csv };
}

/** Company name for a list filtered to one account; null when the actor may not see it. */
export async function getQuoteAccountName(actor: StaffActor, accountId: string): Promise<string | null> {
  await enter(actor);
  const account = await db.wholesaleAccount.findFirst({ where: { id: accountId, businessId: actor.businessId, AND: [accountScope(await repScope(actor))] }, select: { companyName: true } });
  return account?.companyName ?? null;
}

/**
 * Job: marks SENT quotes past their valid-until day as expired. Accepted quotes are left to staff,
 * because the customer answered in time. Safe to run often; returns how many changed.
 */
export async function expireQuotes(businessId: string): Promise<{ expired: number }> {
  if (!(await isModuleEnabled(businessId, MODULE))) return { expired: 0 };
  const today = parseDateKey(businessDateKey())!;
  const due = await db.quote.findMany({ where: { businessId, status: "SENT", validUntil: { lt: today } }, orderBy: { validUntil: "asc" }, take: 500, select: { id: true, number: true, validUntil: true } });
  let expired = 0;
  for (const quote of due) {
    const changed = await db.$transaction(async (tx) => {
      const updated = await tx.quote.updateMany({ where: { id: quote.id, status: "SENT", validUntil: { lt: today } }, data: { status: "EXPIRED" } });
      if (updated.count !== 1) return false;
      await recordAudit(tx, { kind: "system", businessId, label: "quote-expiry" }, { action: "quote.status_changed", entityType: "Quote", entityId: quote.id, before: { status: "SENT" }, after: { status: "EXPIRED", number: quote.number }, reason: `Valid until ${quote.validUntil ? dateKeyOf(quote.validUntil) : ""}` });
      return true;
    });
    if (changed) expired += 1;
  }
  return { expired };
}

export async function listQuotes(actor: StaffActor, filters: QuoteFilters & { page?: number }) {
  await enter(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const where = await quoteListWhere(actor, filters);
  const [rows, total] = await Promise.all([
    db.quote.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * QUOTES_PAGE_SIZE,
      take: QUOTES_PAGE_SIZE,
      include: { account: { select: { id: true, companyName: true } }, salesRep: { select: { user: { select: { name: true } } } } },
    }),
    db.quote.count({ where }),
  ]);
  const today = businessDateKey();
  return { rows: rows.map((r) => ({ ...r, past: (r.status === "SENT" || r.status === "ACCEPTED") && quotePastValidity(r.validUntil, today) })), total, page, pageCount: Math.max(1, Math.ceil(total / QUOTES_PAGE_SIZE)) };
}

export async function getQuote(actor: StaffActor, id: string) {
  await enter(actor);
  const writer = await quoteWriter(actor);
  const quote = await db.quote.findFirst({
    where: { id, businessId: actor.businessId, AND: [quoteScope(await repScope(actor))] },
    include: {
      account: {
        select: {
          id: true, companyName: true, status: true, currency: true, priceListId: true, balanceMinor: true, creditLimitMinor: true, minOrderMinor: true, paymentTermsDays: true,
          priceList: { select: { name: true } },
          dealer: { select: { salesRepId: true } },
          customer: { select: { name: true, phoneE164: true, addresses: { orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], take: 1 } } },
        },
      },
      salesRep: { select: { id: true, code: true, user: { select: { name: true } } } },
      order: { select: { id: true, number: true, status: true } },
      quoteItems: { orderBy: { id: "asc" }, include: { variant: { select: { sku: true, ...VARIANT_NAME_SELECT } } } },
    },
  });
  if (!quote) throw new NotFoundError("Quote");
  const variants = await loadLineVariants(db, actor.businessId, quote.account.priceListId, quote.quoteItems.map((i) => i.variantId));
  const pii = can(actor, "customers.pii");
  const { addresses, ...customer } = quote.account.customer;
  return {
    ...quote,
    /** Managers, and the sales rep of the account's dealer. Converting still needs wholesale.manage. */
    canWrite: writer !== null && (writer.all || quote.account.dealer?.salesRepId === writer.repId),
    past: (quote.status === "SENT" || quote.status === "ACCEPTED") && quotePastValidity(quote.validUntil, businessDateKey()),
    items: quote.quoteItems.map((i) => {
      const current = variants.get(i.variantId);
      const price = current ? selectPrice(i.quantity, current.price) : null;
      return {
        variantId: i.variantId,
        sku: i.variant.sku,
        label: variantLabel(i.variant),
        quantity: i.quantity,
        unitPriceMinor: i.unitPriceMinor,
        lineTotalMinor: i.lineTotalMinor,
        available: current !== undefined,
        /** What the price comes from today; null when it changed since the line was priced. */
        source: price && price.unitPriceMinor === i.unitPriceMinor ? price : null,
      };
    }),
    contact: {
      name: customer.name,
      phoneDisplay: pii ? customer.phoneE164 : maskPhone(customer.phoneE164),
      /** Saved address for the conversion form; only for staff who may see addresses. */
      address: pii ? (addresses[0] ?? null) : null,
    },
  };
}

/** Accounts and products for the quote form. */
export async function getQuoteFormData(actor: StaffActor) {
  const writer = await enterWriter(actor);
  const [accounts, variants] = await Promise.all([
    db.wholesaleAccount.findMany({ where: { businessId: actor.businessId, status: "ACTIVE", AND: [writableAccount(writer)] }, orderBy: { companyName: "asc" }, take: 1000, select: { id: true, companyName: true, priceList: { select: { name: true } } } }),
    db.productVariant.findMany({
      where: { businessId: actor.businessId, isActive: true, product: { status: "ACTIVE" } },
      orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
      take: 2000,
      select: { id: true, sku: true, ...VARIANT_NAME_SELECT },
    }),
  ]);
  return {
    /** Sales reps cannot set the credited rep or the delivery fee. */
    asRep: !writer.all,
    accounts: accounts.map((a) => ({ id: a.id, label: a.companyName, priceList: a.priceList?.name ?? null })),
    variants: variants.map((v) => ({ id: v.id, label: `${variantLabel(v)} (${v.sku})` })),
  };
}
