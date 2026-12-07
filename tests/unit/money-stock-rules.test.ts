import { describe, expect, it } from "vitest";
import { inventoryValue, openingLines, receivableBefore } from "@/modules/accounting/opening.rules";
import { mulDivRound, naturalBalance, periodsOverlap } from "@/modules/accounting/rules";
import { captureAttribution, parseAttribution, serializeAttribution } from "@/modules/attribution/rules";
import { validateBundle } from "@/modules/catalog/bundle-rules";
import { blockedTitles, categoryChain, mergeRestrictions } from "@/modules/catalog/restriction-rules";
import { expenseDateProblem, parseExpenseAmount } from "@/modules/finance/rules";
import { expiryState, onHandError, parseSerials, warrantyEnds } from "@/modules/inventory/traceability.rules";
import { assessOrderRisk, type RiskFacts } from "@/modules/orders/risk-rules";
import { becomesRefunded, orderRefundableMinor, paymentRefundableMinor, payoutReferenceError, refundMethodError, type PaymentFact } from "@/modules/payments/refund.rules";
import { averageConsumedCost, completionBlockedReason, findBomCycle, outputUnitCost, requiredQuantity } from "@/modules/production/rules";
import { billStatusFor, paymentError, supplierAging } from "@/modules/purchasing/bill-rules";
import { ageEntries, canMoveQuote, creditLimitError, selectPrice, unallocatedMinor, type AgingEntry } from "@/modules/wholesale/rules";

describe("refund limits", () => {
  const pay = (over: Partial<PaymentFact> = {}): PaymentFact => ({ id: "p", method: "GATEWAY", status: "PAID", amountMinor: 1000, ...over });
  it("holds pending and paid refunds, frees failed and cancelled ones", () => {
    const p = [pay()];
    expect(orderRefundableMinor(p, [{ paymentId: "p", status: "PENDING", amountMinor: 300 }, { paymentId: "p", status: "SUCCEEDED", amountMinor: 200 }])).toBe(500);
    expect(orderRefundableMinor(p, [{ paymentId: "p", status: "FAILED", amountMinor: 300 }, { paymentId: "p", status: "CANCELLED", amountMinor: 700 }])).toBe(1000);
    expect(orderRefundableMinor(p, [{ paymentId: "p", status: "SUCCEEDED", amountMinor: 5000 }])).toBe(0);
  });
  it("refunds only money that arrived, within both the payment and the order", () => {
    for (const status of ["COD_UNPAID", "COD_COLLECTION_PENDING", "INITIATED", "PENDING", "FAILED", "VOID"] as const) expect(paymentRefundableMinor(pay({ status }), [pay({ status })], []), status).toBe(0);
    const two = [pay({ id: "a", amountMinor: 400 }), pay({ id: "b", amountMinor: 600, method: "COD", status: "REMITTED" })];
    expect(paymentRefundableMinor(two[0]!, two, [{ paymentId: "a", status: "PENDING", amountMinor: 150 }])).toBe(250);
    // Refunds without a payment still count against the order.
    expect(paymentRefundableMinor(two[0]!, two, [{ paymentId: null, status: "SUCCEEDED", amountMinor: 900 }])).toBe(100);
  });
  it("becomes refunded only when the whole payment was paid out", () => {
    expect(becomesRefunded(pay(), [{ paymentId: "p", status: "PENDING", amountMinor: 1000 }])).toBe(false);
    expect(becomesRefunded(pay(), [{ paymentId: "p", status: "SUCCEEDED", amountMinor: 999 }])).toBe(false);
    expect(becomesRefunded(pay(), [{ paymentId: "p", status: "SUCCEEDED", amountMinor: 1000 }])).toBe(true);
    expect(becomesRefunded(pay({ status: "REMITTED" }), [{ paymentId: "p", status: "SUCCEEDED", amountMinor: 1000 }])).toBe(false);
  });
  it("keeps gateway refunds to gateway payments and asks for a bank reference", () => {
    expect(refundMethodError("GATEWAY", { method: "COD" })).not.toBeNull();
    expect(refundMethodError("BANK", { method: "GATEWAY" })).toBeNull();
    expect(payoutReferenceError("BANK", " ")).not.toBeNull();
    expect(payoutReferenceError("CASH", "")).toBeNull();
  });
});

describe("wholesale prices and credit", () => {
  it("takes the lowest list price or reached quantity break, and retail only without either", () => {
    const rules = [{ minQty: 10, amountMinor: 80 }, { minQty: 50, amountMinor: 90 }];
    expect(selectPrice(9, { listMinor: 100, rules, retailMinor: 50 })).toMatchObject({ unitPriceMinor: 100, source: "LIST" });
    expect(selectPrice(60, { listMinor: 100, rules, retailMinor: 50 })).toMatchObject({ unitPriceMinor: 80, source: "RULE", minQty: 10 });
    expect(selectPrice(1, { listMinor: null, rules: [], retailMinor: 50 })).toMatchObject({ source: "RETAIL" });
    expect(selectPrice(1, { listMinor: null, rules: [], retailMinor: null })).toBeNull();
  });
  it("allows exactly the credit limit", () => {
    expect(creditLimitError(300n, 1000n, 700n)).toBeNull();
    expect(creditLimitError(300n, 1000n, 701n)).not.toBeNull();
    expect(creditLimitError(2000n, 1000n, 1n)).toContain("0");
  });
  it("cannot change a sent quote, or convert one that was not accepted", () => {
    expect(canMoveQuote("SENT", "CONVERTED")).toBe(false);
    expect(canMoveQuote("ACCEPTED", "CONVERTED")).toBe(true);
    for (const done of ["REJECTED", "EXPIRED", "CONVERTED"] as const) expect(canMoveQuote(done, "DRAFT"), done).toBe(false);
  });
  it("ages open amounts so that buckets less unapplied credit equal the balance", () => {
    const e = (amountMinor: bigint, orderId: string | null, dueKey: string, allocation = false): AgingEntry => ({ amountMinor, orderId, dueKey, allocation });
    const entries = [e(1000n, "o1", "2026-08-01"), e(500n, "o2", "2026-11-20"), e(-400n, "o2", "2026-11-25"), e(-300n, null, "2026-11-25")];
    const a = ageEntries(entries, "2026-12-01");
    expect(a.buckets).toEqual({ current: 0n, d30: 100n, d60: 0n, d90: 0n, over90: 700n });
    const total = Object.values(a.buckets).reduce((n, v) => n + v, 0n) - a.unappliedMinor;
    expect(total).toBe(entries.reduce((n, x) => n + x.amountMinor, 0n));
    const paidAhead = [e(100n, "o1", "2026-11-01"), e(-250n, null, "2026-11-02")];
    expect(ageEntries(paidAhead, "2026-12-01").unappliedMinor).toBe(150n);
    expect(unallocatedMinor(-250n, 300n)).toBe(0n);
  });
});

describe("supplier bills", () => {
  const bill = { status: "PARTIAL" as const, amountMinor: 1000n, paidMinor: 400n };
  it("cannot be overpaid, paid when void, or paid with nothing", () => {
    expect(paymentError(bill, 600n)).toBeNull();
    expect(paymentError(bill, 601n)).not.toBeNull();
    expect(paymentError(bill, 0n)).not.toBeNull();
    expect(paymentError({ ...bill, status: "VOID" }, 1n)).not.toBeNull();
    expect([billStatusFor(1000n, 0n), billStatusFor(1000n, 1n), billStatusFor(1000n, 1000n)]).toEqual(["UNPAID", "PARTIAL", "PAID"]);
  });
  it("ages by due date, or by bill date without one", () => {
    const open = (due: string | null, date: string) => ({ supplierId: "s", supplierName: "S", amountMinor: 100n, paidMinor: 0n, billDate: new Date(`${date}T00:00:00Z`), dueDate: due ? new Date(`${due}T00:00:00Z`) : null });
    const [row] = supplierAging([open("2026-12-31", "2026-01-01"), open(null, "2026-11-01"), open("2026-08-01", "2026-07-01")], "2026-12-01");
    expect(row!.buckets).toEqual({ notDue: 100n, d30: 100n, d60: 0n, d90: 0n, older: 100n });
    expect(row!.totalMinor).toBe(300n);
  });
});

describe("ledger", () => {
  it("balances opening entries on the equity account", () => {
    const { lines } = openingLines([{ accountId: "cash", type: "ASSET", amountMinor: 900n }, { accountId: "ap", type: "LIABILITY", amountMinor: 250n }, { accountId: "none", type: "ASSET", amountMinor: 0n }], "eq");
    expect(lines.reduce((n, l) => n + l.debitMinor - l.creditMinor, 0n)).toBe(0n);
    expect(lines).toContainEqual({ accountId: "eq", debitMinor: 0n, creditMinor: 650n });
    expect(lines.every((l) => l.debitMinor >= 0n && l.creditMinor >= 0n)).toBe(true);
  });
  it("leaves undelivered charges and uncosted stock out, and says how many", () => {
    const start = new Date("2026-07-01");
    expect(receivableBefore([
      { kind: "CHARGE", amountMinor: 100n, hasOrder: true, deliveredAt: new Date("2026-06-01") },
      { kind: "CHARGE", amountMinor: 500n, hasOrder: true, deliveredAt: null },
      { kind: "PAYMENT", amountMinor: -40n, hasOrder: true, deliveredAt: null },
    ], start)).toEqual({ amountMinor: 60n, leftOut: 1 });
    expect(inventoryValue([{ onHand: 10, movedSince: 4, costMinor: 50 }, { onHand: 1, movedSince: 0, costMinor: null }, { onHand: 1, movedSince: 2, costMinor: 5 }])).toEqual({ amountMinor: 300n, uncosted: 1, negative: 1 });
  });
  it("rounds half away from zero and knows each account's direction", () => {
    expect([mulDivRound(5n, 1n, 2n), mulDivRound(-5n, 1n, 2n), mulDivRound(4n, 1n, 3n)]).toEqual([3n, -3n, 1n]);
    expect(naturalBalance("INCOME", 10n, 30n)).toBe(20n);
    expect(naturalBalance("EXPENSE", 30n, 10n)).toBe(20n);
    expect(periodsOverlap({ startsOn: "2026-01-01", endsOn: "2026-01-31" }, { startsOn: "2026-01-31", endsOn: "2026-02-28" })).toBe(true);
  });
});

describe("production", () => {
  it("rounds material up, never down", () => {
    expect(requiredQuantity(3, 10, 4)).toBe(8);
    expect(requiredQuantity(2, 10, 5)).toBe(4);
    expect(() => requiredQuantity(2_000_000_000, 2_000_000_000, 1)).toThrow(RangeError);
  });
  it("finds a cycle through other bills of materials", () => {
    const active = new Map([["b", ["c"]], ["c", ["a"]]]);
    expect(findBomCycle("a", ["b"], active)).toEqual(["a", "b", "c", "a"]);
    expect(findBomCycle("a", ["x"], active)).toBeNull();
    expect(findBomCycle("a", ["a"], new Map())).toEqual(["a", "a"]);
  });
  it("costs good units only and completes only after quality and consumption", () => {
    expect(averageConsumedCost(2, 100, 2, 200)).toBe(150);
    expect(outputUnitCost(1000n, 500n, 10)).toBe(150);
    expect(() => outputUnitCost(1n, 0n, 0)).toThrow(RangeError);
    const ready = { status: "IN_PROGRESS" as const, qualityStatus: "PASSED" as const, materials: [{ consumedQty: 1 }] };
    expect(completionBlockedReason(ready)).toBeNull();
    expect(completionBlockedReason({ ...ready, qualityStatus: "PENDING" })).not.toBeNull();
    expect(completionBlockedReason({ ...ready, materials: [{ consumedQty: 0 }] })).not.toBeNull();
    expect(completionBlockedReason({ ...ready, status: "COMPLETED" })).not.toBeNull();
  });
});

describe("catalog and stock records", () => {
  it("never puts a bundle, itself or a duplicate into a bundle", () => {
    const info = new Map([["v1", { productId: "p1", isBundle: false, isArchived: false }], ["v2", { productId: "p2", isBundle: true, isArchived: false }], ["v3", { productId: "bundle", isBundle: false, isArchived: false }]]);
    const check = (...ids: string[]) => validateBundle({ variantId: "bv", productId: "bundle" }, ids.map((componentVariantId) => ({ componentVariantId, quantity: 1 })), info);
    expect(check("v1")).toEqual({});
    for (const bad of [["v2"], ["v3"], ["v1", "v1"], ["missing"], []]) expect(Object.keys(check(...bad)).length, bad.join()).toBeGreaterThan(0);
    expect(validateBundle({ variantId: "bv", productId: "bundle" }, [{ componentVariantId: "v1", quantity: 0 }], info)).toHaveProperty(["items.0.quantity"]);
  });
  it("inherits restrictions from every ancestor category, and survives a cycle", () => {
    expect(categoryChain("c", new Map([["c", "b"], ["b", "a"], ["a", "c"]]))).toEqual(["c", "b", "a"]);
    expect(mergeRestrictions([{ blockedDistricts: ["1"], nonReturnable: false, complianceTags: ["18+"] }, { blockedDistricts: ["1", "2"], nonReturnable: true, complianceTags: ["Fragile", "fragile"] }])).toEqual({ blockedDistricts: ["1", "2"], nonReturnable: true, complianceTags: ["18+", "Fragile"] });
    const rules = new Map([["p", { blockedDistricts: ["dhaka"], nonReturnable: false }]]);
    expect(blockedTitles([{ productId: "p", productTitle: "P" }, { productId: "p", productTitle: "P" }], rules, "dhaka")).toEqual(["P"]);
    expect(blockedTitles([{ productId: "p", productTitle: "P" }], rules, "khulna")).toEqual([]);
  });
  it("is good through its expiry day, and cannot record more units than are on hand", () => {
    const today = new Date("2026-12-01T00:00:00Z");
    expect([expiryState(today, today), expiryState(new Date("2026-11-30T00:00:00Z"), today), expiryState(new Date("2027-06-01T00:00:00Z"), today), expiryState(null, today)]).toEqual(["soon", "expired", "ok", "none"]);
    expect(onHandError(5, 3, 2)).toBeNull();
    expect(onHandError(5, 3, 3)).not.toBeNull();
    expect(parseSerials("a1, A1\nb2")).toEqual({ serials: ["A1", "B2"], duplicates: ["A1"] });
    expect(warrantyEnds(new Date("2026-01-31T00:00:00Z"), 1).toISOString().slice(0, 10)).toBe("2026-02-28");
  });
});

describe("order risk, expenses, attribution", () => {
  const facts: RiskFacts = { totalMinor: 1000, cashOnDelivery: true, codMaxOrderMinor: null, cancelledOrders: 0, failedDeliveries: 0, otherOpenOrders: 0, deliveredOrders: 0, deliveredTotalMinor: 0 };
  const kinds = (over: Partial<RiskFacts>) => assessOrderRisk({ ...facts, ...over }).map((f) => f.kind);
  it("flags facts only", () => {
    expect(kinds({})).toEqual([]);
    expect(kinds({ cancelledOrders: 2, failedDeliveries: 2, otherOpenOrders: 2 })).toEqual(["REPEAT_CANCELLED", "REPEAT_FAILED_DELIVERY", "SEVERAL_OPEN_ORDERS"]);
    expect(kinds({ codMaxOrderMinor: 1250 })).toEqual(["HIGH_VALUE"]);
    expect(kinds({ codMaxOrderMinor: 1250, cashOnDelivery: false })).toEqual([]);
    expect(kinds({ deliveredOrders: 3, deliveredTotalMinor: 600 })).toEqual(["HIGH_VALUE"]);
  });
  it("refuses future, impossible and zero expenses", () => {
    expect(expenseDateProblem("2026-12-01", "2026-12-01")).toBeNull();
    for (const d of ["2026-12-02", "2026-02-30", "1999-12-31", "x"]) expect(expenseDateProblem(d, "2026-12-01"), d).not.toBeNull();
    expect(parseExpenseAmount("1200.50")).toEqual({ ok: true, amountMinor: 120_050 });
    for (const a of ["0", "-5", "abc", "99999999999"]) expect(parseExpenseAmount(a).ok, a).toBe(false);
  });
  it("keeps a host and campaign values only, and distrusts the cookie", () => {
    const a = captureAttribution("?utm_source=fb&utm_campaign=<b>eid", "https://www.facebook.com/path?secret=1", "shop.test")!;
    expect(a).toEqual({ utmSource: "fb", utmMedium: null, utmCampaign: "beid", referrer: "facebook.com" });
    expect(parseAttribution(serializeAttribution(a))).toEqual(a);
    expect(captureAttribution("", "https://www.shop.test/x", "shop.test")).toBeNull();
    for (const raw of ["{", "[]", '{"s":1}', "%", "x".repeat(3000)]) expect(parseAttribution(raw), raw.slice(0, 8)).toBeNull();
  });
});
