/**
 * Wholesale (Gate 9) against a real Postgres (TEST_DATABASE_URL only; the suite resets it): module flag, accounts and
 * credit limits, price lists applied on the server, the quote lifecycle and its conversion to a CREDIT order, the
 * append-only credit ledger (charges, payments, idempotency, running balance), statement and aging, who may quote or
 * convert (D-064), record limits, and the customer portal's own-account-only access.
 * Needs every migration, including the Gate 7–10 ones (wholesale tables, ledger triggers and checks).
 * NOT run yet: written without a database connection; only type-checked and linted.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { createAccount, getAccount, listAccounts, setAccountStatus, updateAccount } from "@/modules/wholesale/account.service";
import { allocatePayment, getAging, getLedger, getStatement, listUnallocatedPayments, recordAccountPayment, recordAdjustment, setCreditLimit, statementRange } from "@/modules/wholesale/credit.service";
import { convertQuote } from "@/modules/wholesale/order.service";
import { answerQuote, getWholesalePortal, hasWholesalePortal, requestQuote } from "@/modules/wholesale/portal.service";
import { createPriceList, setListPrice, setPriceRule } from "@/modules/wholesale/price-list.service";
import { createQuote, expireQuotes, getQuote, listQuotes, moveQuote } from "@/modules/wholesale/quote.service";
import { addDays, businessDateKey, dateKeyOf, parseDateKey } from "@/modules/wholesale/rules";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let crm: StaffActor;
let businessId: string;
let variantId: string;
/** On the retail list only, never on the wholesale list. */
let offListVariantId: string;
let listId: string;

const SKU = "SER-HYDRA-30";
const OFF_LIST_SKU = "CLN-GENTLE-150";
/** Wholesale list: 1000.00 a unit, 900.00 from 10 units. Retail is 1250.00. */
const LIST_MINOR = 100_000;
const BREAK_MINOR = 90_000;

const today = () => businessDateKey();
const major = (minor: bigint | number) => (Number(minor) / 100).toFixed(2);
const deliverTo = { paymentMethod: "CREDIT", recipientName: "Karim Uddin", phone: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 9, Road 4", deliveryFee: "0", note: "" };

let seq = 0;
async function newCustomer(withLogin = false) {
  seq += 1;
  const user = withLogin ? await db.user.create({ data: { id: randomUUID(), email: `buyer-${seq}-${randomUUID()}@example.test`, name: `Buyer ${seq}`, kind: "CUSTOMER" } }) : null;
  return db.customer.create({ data: { businessId, name: `Buyer ${seq}`, phoneE164: `+88017${String(seq).padStart(8, "0")}`, userId: user?.id ?? null } });
}

interface AccountOptions {
  creditLimit?: string;
  terms?: number;
  minOrder?: string;
  login?: boolean;
  activate?: boolean;
}

async function openAccount(o: AccountOptions = {}) {
  const customer = await newCustomer(o.login);
  const { id } = await createAccount(owner, {
    customerId: customer.id,
    companyName: `Shop ${seq}`,
    priceListId: listId,
    paymentTermsDays: o.terms ?? 30,
    minOrder: o.minOrder ?? "",
    creditLimit: o.creditLimit ?? "100000",
    note: "",
    ...(o.login ? { confirmLogin: "on" } : {}),
  });
  if (o.activate ?? true) await setAccountStatus(owner, id, { to: "ACTIVE" });
  return { id, customerId: customer.id, userId: customer.userId };
}

async function draftQuote(actor: StaffActor, accountId: string, quantity: number, extra: Record<string, unknown> = {}) {
  return createQuote(actor, { accountId, validUntil: "", deliveryFee: "0", note: "", items: [{ variantId, quantity }], ...extra });
}

async function acceptedQuote(accountId: string, quantity: number) {
  const { id } = await draftQuote(owner, accountId, quantity);
  await moveQuote(owner, id, { to: "SENT", validUntil: addDays(today(), 7) });
  await moveQuote(owner, id, { to: "ACCEPTED" });
  return id;
}

const ledgerOf = (accountId: string) => db.creditLedgerEntry.findMany({ where: { accountId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const accountRow = (id: string) => db.wholesaleAccount.findUniqueOrThrow({ where: { id } });

/** Every entry's balanceAfterMinor is the running sum of the amounts; returns the final balance. */
function expectRunningBalance(rows: readonly { amountMinor: bigint; balanceAfterMinor: bigint }[]): bigint {
  let running = 0n;
  for (const row of rows) {
    running += row.amountMinor;
    expect(row.balanceAfterMinor).toBe(running);
  }
  return running;
}

/** What a conversion writes, to show a refused one wrote nothing. */
async function footprint(accountId: string, quoteId: string) {
  const [orders, entries, reservations, account, quote, audits, stock] = await Promise.all([
    db.order.count({ where: { businessId, source: "WHOLESALE" } }),
    db.creditLedgerEntry.count({ where: { accountId } }),
    db.stockReservation.count(),
    accountRow(accountId),
    db.quote.findUniqueOrThrow({ where: { id: quoteId } }),
    db.auditLog.count({ where: { action: { in: ["quote.converted", "order.created_wholesale", "credit.charged"] } } }),
    db.stockBalance.aggregate({ where: { variantId }, _sum: { reserved: true } }),
  ]);
  return { orders, entries, reservations, balance: account.balanceMinor, quoteStatus: quote.status, quoteOrder: quote.orderId, quoteUpdatedAt: quote.updatedAt.getTime(), audits, reserved: stock._sum.reserved };
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  crm = await createStaffActor(businessId, "crm_agent");
  await seedCatalog(owner);
  variantId = (await db.productVariant.findFirstOrThrow({ where: { businessId, sku: SKU } })).id;
  offListVariantId = (await db.productVariant.findFirstOrThrow({ where: { businessId, sku: OFF_LIST_SKU } })).id;
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await adjustStock(owner, { variantId, quantity: 1000, reason: "OPENING_BALANCE" });
});

describe("module switched off (D-057)", () => {
  it("refuses every staff service and hides the portal, writing nothing", async () => {
    const customer = await newCustomer(true);
    await expect(listAccounts(owner, {})).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(createAccount(owner, { customerId: customer.id, companyName: "Off Shop", paymentTermsDays: 0, confirmLogin: "on" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(createPriceList(owner, { name: "Dealers", code: "DEALER" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(createQuote(owner, { accountId: "x", items: [{ variantId, quantity: 1 }] })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(convertQuote(owner, "x", deliverTo)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(recordAccountPayment(owner, "x", { amount: "1", method: "CASH", idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(getLedger(owner, "x")).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    expect(await getWholesalePortal(businessId, customer.userId!)).toBeNull();
    expect(await hasWholesalePortal(businessId, customer.userId!)).toBe(false);
    await expect(requestQuote(businessId, customer.userId!, { items: [{ variantId, quantity: 1 }] })).rejects.toBeInstanceOf(NotFoundError);
    expect(await expireQuotes(businessId)).toEqual({ expired: 0 });
    expect(await db.wholesaleAccount.count()).toBe(0);
    expect(await db.priceList.count({ where: { businessId, isDefault: false } })).toBe(0);
  });

  it("checks the permission before the flag", async () => {
    await expect(listAccounts(crm, {})).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("with the module on", () => {
  beforeAll(async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "wholesale", enabled: true } });
    listId = (await createPriceList(owner, { name: "Dealers", code: "DEALER" })).id;
    await setListPrice(owner, listId, { variantId, amount: major(LIST_MINOR) });
    await setPriceRule(owner, listId, { variantId, minQty: 10, amount: major(BREAK_MINOR) });
  });

  describe("price lists", () => {
    it("keeps the storefront list out and quantity breaks below the list price", async () => {
      await expect(createPriceList(owner, { name: "Retail copy", code: "RETAIL" })).rejects.toBeInstanceOf(ValidationError);
      await expect(setPriceRule(owner, listId, { variantId, minQty: 20, amount: major(LIST_MINOR) })).rejects.toBeInstanceOf(ValidationError);
      // A list price at or below an existing break is refused.
      await expect(setListPrice(owner, listId, { variantId, amount: major(BREAK_MINOR) })).rejects.toBeInstanceOf(ValidationError);
      const retail = await db.priceList.findFirstOrThrow({ where: { businessId, isDefault: true } });
      const customer = await newCustomer();
      await expect(createAccount(owner, { customerId: customer.id, companyName: "Retail list shop", priceListId: retail.id, paymentTermsDays: 0 })).rejects.toBeInstanceOf(ValidationError);
      expect(await db.wholesaleAccount.count({ where: { customerId: customer.id } })).toBe(0);
    });
  });

  describe("accounts and credit limits", () => {
    it("opens a PENDING account with its limit, makes the customer WHOLESALE and audits it", async () => {
      const customer = await newCustomer();
      const { id } = await createAccount(owner, { customerId: customer.id, companyName: "Rahman Traders", priceListId: listId, paymentTermsDays: 15, minOrder: "5000", creditLimit: "50,000", note: "" });
      expect(await accountRow(id)).toMatchObject({ status: "PENDING", creditLimitMinor: 5_000_000n, minOrderMinor: 500_000n, balanceMinor: 0n, paymentTermsDays: 15, priceListId: listId, currency: "BDT" });
      expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).type).toBe("WHOLESALE");
      expect(await db.auditLog.count({ where: { action: "wholesale_account.created", entityId: id } })).toBe(1);
      await expect(createAccount(owner, { customerId: customer.id, companyName: "Again", paymentTermsDays: 0 })).rejects.toBeInstanceOf(ConflictError);
      // Pending accounts cannot be quoted.
      await expect(draftQuote(owner, id, 1)).rejects.toBeInstanceOf(ValidationError);
      await expect(setAccountStatus(owner, id, { to: "SUSPENDED" })).rejects.toBeInstanceOf(ValidationError);
    });

    it("needs wholesale.credit for a limit, at opening and afterwards", async () => {
      const noCredit = { ...owner, permissions: new Set([...owner.permissions].filter((p) => p !== "wholesale.credit")) } as StaffActor;
      const customer = await newCustomer();
      await expect(createAccount(noCredit, { customerId: customer.id, companyName: "No credit shop", paymentTermsDays: 0, creditLimit: "1000" })).rejects.toBeInstanceOf(ForbiddenError);
      expect(await db.wholesaleAccount.count({ where: { customerId: customer.id } })).toBe(0);
      // Without a limit the same actor may open the account.
      const { id } = await createAccount(noCredit, { customerId: customer.id, companyName: "No credit shop", paymentTermsDays: 0, creditLimit: "" });
      expect((await accountRow(id)).creditLimitMinor).toBe(0n);
      await expect(setCreditLimit(noCredit, id, { creditLimit: "1000", reason: "Good payer" })).rejects.toBeInstanceOf(ForbiddenError);
      await setCreditLimit(owner, id, { creditLimit: "1000", reason: "Good payer" });
      expect((await accountRow(id)).creditLimitMinor).toBe(100_000n);
      expect(await db.auditLog.count({ where: { action: "credit.limit_changed", entityId: id } })).toBe(1);
      await expect(setCreditLimit(owner, id, { creditLimit: "1000", reason: "" })).rejects.toThrow();
    });
  });

  describe("server-side pricing", () => {
    it("prices quote lines from the account's list and quantity breaks, ignoring prices sent by the browser", async () => {
      const account = await openAccount();
      const small = await createQuote(owner, { accountId: account.id, deliveryFee: "0", items: [{ variantId, quantity: 2, unitPriceMinor: 1, price: "1" }] });
      const large = await createQuote(owner, { accountId: account.id, deliveryFee: "0", items: [{ variantId, quantity: 10, unitPriceMinor: 1 }] });
      expect(await db.quoteItem.findFirstOrThrow({ where: { quoteId: small.id } })).toMatchObject({ quantity: 2, unitPriceMinor: LIST_MINOR });
      expect(await db.quoteItem.findFirstOrThrow({ where: { quoteId: large.id } })).toMatchObject({ quantity: 10, unitPriceMinor: BREAK_MINOR });
      expect((await db.quote.findUniqueOrThrow({ where: { id: small.id } })).subtotalMinor).toBe(2 * LIST_MINOR);
      expect((await db.quote.findUniqueOrThrow({ where: { id: large.id } })).subtotalMinor).toBe(10 * BREAK_MINOR);
      // A product not on the list falls back to its retail price for managers.
      const offList = await createQuote(owner, { accountId: account.id, items: [{ variantId: offListVariantId, quantity: 1 }] });
      const retail = await db.variantPrice.findFirstOrThrow({ where: { variantId: offListVariantId, priceList: { isDefault: true } } });
      expect((await db.quoteItem.findFirstOrThrow({ where: { quoteId: offList.id } })).unitPriceMinor).toBe(retail.amountMinor);
    });

    it("reprices on sending, then keeps the sent prices through conversion", async () => {
      const account = await openAccount();
      const { id } = await draftQuote(owner, account.id, 2);
      await setListPrice(owner, listId, { variantId, amount: "1100" });
      await moveQuote(owner, id, { to: "SENT", validUntil: addDays(today(), 7) });
      expect((await db.quoteItem.findFirstOrThrow({ where: { quoteId: id } })).unitPriceMinor).toBe(110_000);
      await setListPrice(owner, listId, { variantId, amount: "1200" });
      await moveQuote(owner, id, { to: "ACCEPTED" });
      const order = await convertQuote(owner, id, deliverTo);
      const item = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
      expect(item).toMatchObject({ variantId, quantity: 2, unitPriceMinor: 110_000 });
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).subtotalMinor).toBe(220_000);
      await setListPrice(owner, listId, { variantId, amount: major(LIST_MINOR) });
    });
  });

  describe("quote lifecycle", () => {
    it("allows only the documented moves and needs a reason to reject", async () => {
      const account = await openAccount();
      const { id } = await draftQuote(owner, account.id, 1);
      await expect(moveQuote(owner, id, { to: "ACCEPTED" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
      await expect(moveQuote(owner, id, { to: "SENT" })).rejects.toBeInstanceOf(ValidationError);
      await expect(convertQuote(owner, id, deliverTo)).rejects.toBeInstanceOf(ConflictError);
      await moveQuote(owner, id, { to: "SENT", validUntil: addDays(today(), 3) });
      await expect(convertQuote(owner, id, deliverTo)).rejects.toBeInstanceOf(ConflictError);
      await expect(moveQuote(owner, id, { to: "EXPIRED" })).rejects.toMatchObject({ code: "QUOTE_VALID" });
      await expect(moveQuote(owner, id, { to: "REJECTED" })).rejects.toBeInstanceOf(ValidationError);
      await moveQuote(owner, id, { to: "REJECTED", reason: "Price too high" });
      await expect(moveQuote(owner, id, { to: "DRAFT" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
      expect(await db.auditLog.count({ where: { action: "quote.status_changed", entityId: id } })).toBe(2);
    });

    it("converts an accepted quote once into a confirmed CREDIT order with its stock reserved", async () => {
      const account = await openAccount();
      const quoteId = await acceptedQuote(account.id, 10);
      const reservedBefore = (await db.stockBalance.aggregate({ where: { variantId }, _sum: { reserved: true } }))._sum.reserved ?? 0;
      const results = await Promise.allSettled([convertQuote(owner, quoteId, deliverTo), convertQuote(owner, quoteId, deliverTo)]);
      const done = results.filter((r) => r.status === "fulfilled");
      expect(done).toHaveLength(1);
      const failed = results.find((r) => r.status === "rejected");
      expect(failed?.status === "rejected" && failed.reason).toBeInstanceOf(ConflictError);
      const quote = await db.quote.findUniqueOrThrow({ where: { id: quoteId } });
      expect(quote.status).toBe("CONVERTED");
      const order = await db.order.findUniqueOrThrow({ where: { id: quote.orderId! } });
      expect(order).toMatchObject({ source: "WHOLESALE", status: "CONFIRMED", paymentMethod: "CREDIT", paymentStatus: "PENDING", customerId: account.customerId, subtotalMinor: 10 * BREAK_MINOR, idempotencyKey: `quote:${quoteId}` });
      expect(await db.order.count({ where: { idempotencyKey: `quote:${quoteId}` } })).toBe(1);
      expect(await db.stockReservation.findMany({ where: { orderId: order.id }, select: { variantId: true, quantity: true } })).toEqual([{ variantId, quantity: 10 }]);
      expect((await db.stockBalance.aggregate({ where: { variantId }, _sum: { reserved: true } }))._sum.reserved).toBe(reservedBefore + 10);
      expect(await db.creditLedgerEntry.count({ where: { orderId: order.id, kind: "CHARGE" } })).toBe(1);
      expect(await db.payment.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ method: "CREDIT", status: "PENDING", amountMinor: order.totalMinor });
      await expect(convertQuote(owner, quoteId, deliverTo)).rejects.toBeInstanceOf(ConflictError);
    });

    it("expires sent quotes past their day by job, leaves accepted ones to staff and refuses converting them", async () => {
      const account = await openAccount();
      const sent = await draftQuote(owner, account.id, 1);
      await moveQuote(owner, sent.id, { to: "SENT", validUntil: addDays(today(), 7) });
      const accepted = await acceptedQuote(account.id, 1);
      const yesterday = parseDateKey(addDays(today(), -1))!;
      await db.quote.updateMany({ where: { id: { in: [sent.id, accepted] } }, data: { validUntil: yesterday } });
      expect((await expireQuotes(businessId)).expired).toBeGreaterThanOrEqual(1);
      expect((await db.quote.findUniqueOrThrow({ where: { id: sent.id } })).status).toBe("EXPIRED");
      expect((await db.quote.findUniqueOrThrow({ where: { id: accepted } })).status).toBe("ACCEPTED");
      expect(await db.auditLog.count({ where: { action: "quote.status_changed", entityId: sent.id, actorType: "SYSTEM" } })).toBe(1);
      const before = await footprint(account.id, accepted);
      await expect(convertQuote(owner, accepted, deliverTo)).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });
      expect(await footprint(account.id, accepted)).toEqual(before);
      await moveQuote(owner, accepted, { to: "EXPIRED" });
      expect((await expireQuotes(businessId)).expired).toBe(0);
    });
  });

  describe("credit limit and transaction integrity", () => {
    it("allows an order up to the limit and refuses one over it with nothing written", async () => {
      const account = await openAccount({ creditLimit: "1" });
      const first = await acceptedQuote(account.id, 10);
      const quoted = await db.quote.findUniqueOrThrow({ where: { id: first } });
      // Exactly at the limit is allowed.
      await setCreditLimit(owner, account.id, { creditLimit: major(quoted.totalMinor), reason: "Matches the first order" });
      const order = await convertQuote(owner, first, deliverTo);
      const placed = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect((await accountRow(account.id)).balanceMinor).toBe(BigInt(placed.totalMinor));

      const second = await acceptedQuote(account.id, 1);
      const before = await footprint(account.id, second);
      await expect(convertQuote(owner, second, deliverTo)).rejects.toBeInstanceOf(ValidationError);
      expect(await footprint(account.id, second)).toEqual(before);
      expect(before.quoteStatus).toBe("ACCEPTED");
      expect(before.quoteOrder).toBeNull();
    });

    it("refuses below the minimum order and on a suspended account, also with nothing written", async () => {
      const small = await openAccount({ minOrder: "100000" });
      const tooSmall = await acceptedQuote(small.id, 1);
      const before = await footprint(small.id, tooSmall);
      await expect(convertQuote(owner, tooSmall, deliverTo)).rejects.toMatchObject({ code: "MIN_ORDER" });
      expect(await footprint(small.id, tooSmall)).toEqual(before);

      const suspended = await openAccount();
      const quoteId = await acceptedQuote(suspended.id, 1);
      await setAccountStatus(owner, suspended.id, { to: "SUSPENDED", reason: "Cheque bounced" });
      const was = await footprint(suspended.id, quoteId);
      await expect(convertQuote(owner, quoteId, deliverTo)).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
      expect(await footprint(suspended.id, quoteId)).toEqual(was);
    });
  });

  describe("credit ledger", () => {
    it("charges the order, takes each payment once and keeps balanceAfterMinor running", async () => {
      const account = await openAccount({ terms: 30 });
      const order = await convertQuote(owner, await acceptedQuote(account.id, 10), deliverTo);
      const placed = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      const total = BigInt(placed.totalMinor);
      const charge = await db.creditLedgerEntry.findUniqueOrThrow({ where: { idempotencyKey: `charge:${order.id}` } });
      expect(charge).toMatchObject({ kind: "CHARGE", amountMinor: total, balanceAfterMinor: total, orderId: order.id, currency: "BDT" });
      expect(dateKeyOf(charge.dueOn!)).toBe(addDays(today(), 30));

      const payment = { amount: "1000", method: "BANK", reference: "TRX-1", note: "", orderId: order.id, idempotencyKey: randomUUID() };
      expect(await recordAccountPayment(owner, account.id, payment)).toEqual({ orderPaid: false });
      // The same form sent twice changes nothing.
      expect(await recordAccountPayment(owner, account.id, payment)).toEqual({ orderPaid: false });
      expect(await db.creditLedgerEntry.count({ where: { accountId: account.id, kind: "PAYMENT" } })).toBe(1);
      expect(await db.auditLog.count({ where: { action: "credit.payment_recorded", entityId: account.id } })).toBe(1);
      expect((await accountRow(account.id)).balanceMinor).toBe(total - 100_000n);

      // More than the order still owes is refused.
      await expect(recordAccountPayment(owner, account.id, { ...payment, amount: major(total), idempotencyKey: randomUUID() })).rejects.toBeInstanceOf(ValidationError);
      await expect(recordAccountPayment(owner, account.id, { ...payment, amount: "0", idempotencyKey: randomUUID() })).rejects.toThrow();

      const last = { ...payment, amount: major(total - 100_000n), idempotencyKey: randomUUID() };
      expect(await recordAccountPayment(owner, account.id, last)).toEqual({ orderPaid: true });
      // The last payment sent twice: nothing is written, and the answer still says the order is paid.
      expect(await recordAccountPayment(owner, account.id, last)).toEqual({ orderPaid: true });
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PAID");
      expect((await db.payment.findFirstOrThrow({ where: { orderId: order.id, method: "CREDIT" } })).status).toBe("PAID");

      const rows = await ledgerOf(account.id);
      expect(rows.map((r) => r.kind)).toEqual(["CHARGE", "PAYMENT", "PAYMENT"]);
      expect(expectRunningBalance(rows)).toBe(0n);
      expect((await accountRow(account.id)).balanceMinor).toBe(0n);
    });

    it("takes the same payment sent twice at the same moment once, including the one that closes the order", async () => {
      const account = await openAccount({ terms: 30 });
      const order = await convertQuote(owner, await acceptedQuote(account.id, 10), deliverTo);
      const total = BigInt((await db.order.findUniqueOrThrow({ where: { id: order.id } })).totalMinor);

      const part = { amount: "1000", method: "BANK", reference: "TRX-C1", note: "", orderId: order.id, idempotencyKey: randomUUID() };
      expect(await Promise.all([recordAccountPayment(owner, account.id, part), recordAccountPayment(owner, account.id, part)])).toEqual([{ orderPaid: false }, { orderPaid: false }]);
      expect(await db.creditLedgerEntry.count({ where: { accountId: account.id, kind: "PAYMENT" } })).toBe(1);

      // The closing payment, twice at once: one entry, the order paid once, and both answers say it is paid.
      const last = { ...part, amount: major(total - 100_000n), reference: "TRX-C2", idempotencyKey: randomUUID() };
      expect(await Promise.all([recordAccountPayment(owner, account.id, last), recordAccountPayment(owner, account.id, last)])).toEqual([{ orderPaid: true }, { orderPaid: true }]);
      expect(await db.creditLedgerEntry.count({ where: { accountId: account.id, kind: "PAYMENT" } })).toBe(2);
      expect(await db.auditLog.count({ where: { action: "credit.payment_recorded", entityId: account.id } })).toBe(2);
      expect(await db.auditLog.count({ where: { action: "payment.credit_paid", entityId: order.id } })).toBe(1);
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PAID");
      expect(expectRunningBalance(await ledgerOf(account.id))).toBe(0n);
      expect((await accountRow(account.id)).balanceMinor).toBe(0n);
    });

    it("allocates a payment without an order once per key, without moving the balance", async () => {
      const account = await openAccount({ terms: 30 });
      const order = await convertQuote(owner, await acceptedQuote(account.id, 10), deliverTo);
      const total = BigInt((await db.order.findUniqueOrThrow({ where: { id: order.id } })).totalMinor);
      // Paid in advance without naming the order: more than the order owes.
      await recordAccountPayment(owner, account.id, { amount: major(total + 50_000n), method: "BANK", reference: "TRX-ADV", note: "", orderId: "", idempotencyKey: randomUUID() });
      const [unallocated] = await listUnallocatedPayments(owner, account.id);
      expect(unallocated).toMatchObject({ leftMinor: total + 50_000n });
      const balanceBefore = (await accountRow(account.id)).balanceMinor;

      const first = { paymentEntryId: unallocated!.id, orderId: order.id, amount: "1000", idempotencyKey: randomUUID() };
      expect(await allocatePayment(owner, account.id, first)).toEqual({ orderPaid: false });
      expect(await allocatePayment(owner, account.id, first)).toEqual({ orderPaid: false });
      // More than the order still owes is refused, even though the payment has enough left.
      await expect(allocatePayment(owner, account.id, { ...first, amount: major(total), idempotencyKey: randomUUID() })).rejects.toBeInstanceOf(ValidationError);

      const rest = { ...first, amount: major(total - 100_000n), idempotencyKey: randomUUID() };
      expect(await allocatePayment(owner, account.id, rest)).toEqual({ orderPaid: true });
      // The closing allocation sent twice: nothing is written, and the answer still says the order is paid.
      expect(await allocatePayment(owner, account.id, rest)).toEqual({ orderPaid: true });
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PAID");
      expect(await db.creditLedgerEntry.count({ where: { accountId: account.id, kind: "ADJUSTMENT" } })).toBe(4);
      expect((await accountRow(account.id)).balanceMinor).toBe(balanceBefore);
      expect(await listUnallocatedPayments(owner, account.id)).toEqual([expect.objectContaining({ id: unallocated!.id, leftMinor: 50_000n })]);
      // A paid order takes no further allocation.
      await expect(allocatePayment(owner, account.id, { ...first, amount: "100", idempotencyKey: randomUUID() })).rejects.toBeInstanceOf(ValidationError);
      expect(expectRunningBalance(await ledgerOf(account.id))).toBe(balanceBefore);
    });

    it("records adjustments once per key, and the ledger rows cannot be changed or removed", async () => {
      const account = await openAccount();
      const adjustment = { direction: "increase", amount: "250", reason: "Opening balance", idempotencyKey: randomUUID() };
      await recordAdjustment(owner, account.id, adjustment);
      await recordAdjustment(owner, account.id, adjustment);
      await recordAdjustment(owner, account.id, { direction: "decrease", amount: "50", reason: "Rounding", idempotencyKey: randomUUID() });
      const rows = await ledgerOf(account.id);
      expect(rows.map((r) => r.amountMinor)).toEqual([25_000n, -5_000n]);
      expect(expectRunningBalance(rows)).toBe(20_000n);
      expect((await accountRow(account.id)).balanceMinor).toBe(20_000n);
      expect(await db.auditLog.count({ where: { action: "credit.adjusted", entityId: account.id } })).toBe(2);
      await expect(db.creditLedgerEntry.update({ where: { id: rows[0]!.id }, data: { note: "changed" } })).rejects.toThrow();
      await expect(db.creditLedgerEntry.delete({ where: { id: rows[0]!.id } })).rejects.toThrow();
      expect(await db.creditLedgerEntry.count({ where: { accountId: account.id } })).toBe(2);
    });

    it("builds the statement and aging from the ledger", async () => {
      const account = await openAccount({ terms: 30 });
      const order = await convertQuote(owner, await acceptedQuote(account.id, 2), deliverTo);
      await recordAccountPayment(owner, account.id, { amount: "500", method: "CASH", orderId: order.id, idempotencyKey: randomUUID() });
      const balance = (await accountRow(account.id)).balanceMinor;
      const statement = await getStatement(owner, account.id, statementRange(undefined, undefined));
      expect(statement.openingMinor).toBe(0n);
      expect(statement.closingMinor).toBe(balance);
      expect(statement.entries.map((e) => e.kind)).toEqual(["CHARGE", "PAYMENT"]);
      expect(statement.truncated).toBe(false);
      // Entries before the range move into the opening balance.
      const later = await getStatement(owner, account.id, { from: addDays(today(), 1), to: addDays(today(), 2) });
      expect(later).toMatchObject({ openingMinor: balance, closingMinor: balance, entries: [] });
      // The charge is due in 30 days: nothing is overdue yet.
      const aging = await getAging(owner, account.id);
      expect(aging.overdueMinor).toBe(0n);
      expect(aging.buckets.current).toBe(balance);
      expect(aging.buckets.current + aging.buckets.d30 + aging.buckets.d60 + aging.buckets.d90 + aging.buckets.over90 - aging.unappliedMinor).toBe(balance);
      const ledger = await getLedger(owner, account.id);
      expect(ledger.total).toBe(2);
    });
  });

  describe("who may quote, convert and change credit (D-064)", () => {
    let rep: StaffActor;
    let repId: string;
    let mine: Awaited<ReturnType<typeof openAccount>>;
    let other: Awaited<ReturnType<typeof openAccount>>;

    beforeAll(async () => {
      rep = await createStaffActor(businessId, "sales_representative");
      repId = (await db.salesRep.create({ data: { businessId, userId: rep.userId, code: "SR-1" } })).id;
      mine = await openAccount();
      other = await openAccount();
      await db.dealer.create({ data: { businessId, accountId: mine.id, code: "D-1", salesRepId: repId, status: "ACTIVE" } });
    });

    it("refuses a sales rep while the sales-reps module is off", async () => {
      const refused = draftQuote(rep, mine.id, 1);
      await expect(refused).rejects.toBeInstanceOf(DomainError);
      await expect(refused).rejects.toMatchObject({ code: "NOT_A_REP" });
      expect(await db.quote.count({ where: { accountId: mine.id } })).toBe(0);
    });

    it("lets a sales rep quote their own dealer only, at list prices and without a delivery fee", async () => {
      await db.featureFlag.create({ data: { businessId, moduleKey: "sales-reps", enabled: true } });
      const { id } = await draftQuote(rep, mine.id, 2, { deliveryFee: "500", salesRepId: "someone-else" });
      expect(await db.quote.findUniqueOrThrow({ where: { id } })).toMatchObject({ salesRepId: repId, shippingMinor: 0, subtotalMinor: 2 * LIST_MINOR, createdById: rep.userId });
      await expect(draftQuote(rep, other.id, 1)).rejects.toBeInstanceOf(ValidationError);
      await expect(createQuote(rep, { accountId: mine.id, items: [{ variantId: offListVariantId, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
      expect(await db.quote.count({ where: { accountId: other.id } })).toBe(0);
      await moveQuote(rep, id, { to: "SENT", validUntil: addDays(today(), 7) });

      await db.salesRep.update({ where: { id: repId }, data: { isActive: false } });
      await expect(draftQuote(rep, mine.id, 1)).rejects.toMatchObject({ code: "NOT_A_REP" });
      await db.salesRep.update({ where: { id: repId }, data: { isActive: true } });
    });

    it("shows a sales rep only their dealers' accounts, ledgers and quotes", async () => {
      const othersQuote = await draftQuote(owner, other.id, 1);
      expect((await listAccounts(rep, {})).rows.map((a) => a.id)).toEqual([mine.id]);
      expect((await getAccount(rep, mine.id)).id).toBe(mine.id);
      await expect(getAccount(rep, other.id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(getLedger(rep, other.id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(getQuote(rep, othersQuote.id)).rejects.toBeInstanceOf(NotFoundError);
      expect((await listQuotes(rep, {})).rows.every((q) => q.account.id === mine.id)).toBe(true);
    });

    it("never lets a sales rep convert, change credit, record payments or manage accounts and lists", async () => {
      const quoteId = await acceptedQuote(mine.id, 1);
      const before = await footprint(mine.id, quoteId);
      await expect(convertQuote(rep, quoteId, deliverTo)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await footprint(mine.id, quoteId)).toEqual(before);
      await expect(setCreditLimit(rep, mine.id, { creditLimit: "999999", reason: "Raise it" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(recordAccountPayment(rep, mine.id, { amount: "1", method: "CASH", idempotencyKey: randomUUID() })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(recordAdjustment(rep, mine.id, { direction: "decrease", amount: "1", reason: "Discount", idempotencyKey: randomUUID() })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(updateAccount(rep, mine.id, { companyName: "Renamed", paymentTermsDays: 0 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(setAccountStatus(rep, mine.id, { to: "SUSPENDED", reason: "No" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(setListPrice(rep, listId, { variantId, amount: "1" })).rejects.toBeInstanceOf(ForbiddenError);
      expect((await accountRow(mine.id)).creditLimitMinor).toBe(10_000_000n);
      // A manager converts the same quote.
      await convertQuote(owner, quoteId, deliverTo);
    });

    it("refuses a role without wholesale permissions everywhere", async () => {
      await expect(listAccounts(crm, {})).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getAccount(crm, mine.id)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(draftQuote(crm, mine.id, 1)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listQuotes(crm, {})).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getLedger(crm, mine.id)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(setCreditLimit(crm, mine.id, { creditLimit: "1", reason: "Test" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createPriceList(crm, { name: "Mine", code: "MINE" })).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("limits a store admin restricted to assigned records to nothing business-wide", async () => {
      const admin = await createStaffActor(businessId, "store_admin");
      const staff = await db.staffMember.findFirstOrThrow({ where: { userId: admin.userId } });
      await db.staffScope.create({ data: { staffId: staff.id, assignedOnly: true, warehouseIds: [], locationIds: [] } });
      const customer = await newCustomer();
      await expect(createAccount(admin, { customerId: customer.id, companyName: "Scoped shop", paymentTermsDays: 0 })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
      await expect(setCreditLimit(admin, mine.id, { creditLimit: "1", reason: "Test" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
      expect((await listAccounts(admin, {})).rows).toEqual([]);
      await expect(getAccount(admin, mine.id)).rejects.toBeInstanceOf(NotFoundError);
      expect(await db.wholesaleAccount.count({ where: { customerId: customer.id } })).toBe(0);
    });
  });

  describe("customer portal", () => {
    it("needs the login confirmed before an account opens to it", async () => {
      const customer = await newCustomer(true);
      await expect(createAccount(owner, { customerId: customer.id, companyName: "Login shop", paymentTermsDays: 0 })).rejects.toBeInstanceOf(ValidationError);
      expect(await db.wholesaleAccount.count({ where: { customerId: customer.id } })).toBe(0);
    });

    it("shows and answers only the customer's own account and quotes", async () => {
      const a = await openAccount({ login: true });
      const b = await openAccount({ login: true });
      const stranger = await newCustomer(true);
      const portal = await getWholesalePortal(businessId, a.userId!);
      expect(portal?.account.id).toBe(a.id);
      expect(portal?.prices.find((p) => p.variantId === variantId)).toMatchObject({ amountMinor: LIST_MINOR, breaks: [{ minQty: 10, amountMinor: BREAK_MINOR }] });

      // A request is priced on the server from the customer's own list; products off the list are refused.
      await expect(requestQuote(businessId, a.userId!, { items: [{ variantId: offListVariantId, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
      const { number } = await requestQuote(businessId, a.userId!, { note: "", items: [{ variantId, quantity: 10, unitPriceMinor: 1 }] });
      const requested = await db.quote.findFirstOrThrow({ where: { businessId, number }, include: { quoteItems: true } });
      expect(requested).toMatchObject({ status: "REQUESTED", accountId: a.id, subtotalMinor: 10 * BREAK_MINOR });
      expect(requested.quoteItems[0]!.unitPriceMinor).toBe(BREAK_MINOR);

      await moveQuote(owner, requested.id, { to: "DRAFT" });
      await moveQuote(owner, requested.id, { to: "SENT", validUntil: addDays(today(), 7) });
      const shown = (await getWholesalePortal(businessId, a.userId!))!.quotes.find((q) => q.id === requested.id)!;
      expect(shown).toMatchObject({ status: "SENT", canAnswer: true });

      // Another customer, or a login without an account, cannot see or answer it.
      expect((await getWholesalePortal(businessId, b.userId!))!.quotes.map((q) => q.id)).not.toContain(requested.id);
      await expect(answerQuote(businessId, b.userId!, requested.id, { to: "ACCEPTED", version: shown.version })).rejects.toBeInstanceOf(NotFoundError);
      expect(await getWholesalePortal(businessId, stranger.userId!)).toBeNull();
      await expect(answerQuote(businessId, stranger.userId!, requested.id, { to: "ACCEPTED", version: shown.version })).rejects.toBeInstanceOf(NotFoundError);
      await expect(answerQuote(businessId, a.userId!, requested.id, { to: "ACCEPTED", version: new Date(0).toISOString() })).rejects.toBeInstanceOf(ConflictError);
      expect((await db.quote.findUniqueOrThrow({ where: { id: requested.id } })).status).toBe("SENT");

      expect(await answerQuote(businessId, a.userId!, requested.id, { to: "ACCEPTED", version: shown.version })).toEqual({ number, to: "ACCEPTED" });
      expect(await db.auditLog.count({ where: { action: "quote.accepted_by_customer", entityId: requested.id, actorType: "CUSTOMER", actorId: a.userId } })).toBe(1);
      await expect(answerQuote(businessId, a.userId!, requested.id, { to: "REJECTED", version: shown.version })).rejects.toBeInstanceOf(ConflictError);

      // B's ledger never shows A's entries.
      await convertQuote(owner, requested.id, deliverTo);
      const aLedger = (await getWholesalePortal(businessId, a.userId!))!.ledger;
      expect(aLedger.map((e) => e.kind)).toContain("CHARGE");
      expect((await getWholesalePortal(businessId, b.userId!))!.ledger).toEqual([]);
    });

    it("closes the portal of a suspended account", async () => {
      const a = await openAccount({ login: true });
      expect(await hasWholesalePortal(businessId, a.userId!)).toBe(true);
      await setAccountStatus(owner, a.id, { to: "SUSPENDED", reason: "Overdue" });
      expect(await hasWholesalePortal(businessId, a.userId!)).toBe(false);
      expect(await getWholesalePortal(businessId, a.userId!)).toBeNull();
      await expect(requestQuote(businessId, a.userId!, { items: [{ variantId, quantity: 1 }] })).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
