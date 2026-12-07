import { describe, expect, it } from "vitest";
import { lineVat, stockUnitCost, sumVat, termsFromPolicy, type PurchaseVatTerms } from "@/modules/purchasing/purchase-vat.rules";

/** P13.4 (D-072). Rates are test values only: the real rate is whatever the owner enters. */
const terms = (over: Partial<PurchaseVatTerms> = {}): PurchaseVatTerms => ({ treatment: "EXCLUSIVE", rateBasisPoints: 1500, recoveryBasisPoints: 10_000, rounding: "HALF_UP", ...over });

describe("terms come from the owner's policy", () => {
  it("maps the treatment to a recoverable share", () => {
    const base = { priceMode: "INCLUSIVE" as const, rate: 750, recoverable: "", rounding: "FLOOR" as const };
    expect(termsFromPolicy({ ...base, treatment: "RECOVERABLE" })).toEqual({ treatment: "INCLUSIVE", rateBasisPoints: 750, recoveryBasisPoints: 10_000, rounding: "FLOOR" });
    expect(termsFromPolicy({ ...base, treatment: "NON_RECOVERABLE" }).recoveryBasisPoints).toBe(0);
    expect(termsFromPolicy({ ...base, treatment: "PARTIAL", recoverable: "62.5" }).recoveryBasisPoints).toBe(6250);
  });
});

describe("a receipt line", () => {
  it("adds VAT on top of prices that exclude it; recoverable VAT stays out of stock cost", () => {
    expect(lineVat(2, 10_000, terms())).toEqual({ chargedMinor: 20_000n, netMinor: 20_000n, vatMinor: 3_000n, recoverableMinor: 3_000n, stockCostMinor: 20_000n });
  });
  it("adds non-recoverable VAT to stock cost", () => {
    const line = lineVat(2, 10_000, terms({ recoveryBasisPoints: 0 }));
    expect([line.recoverableMinor, line.stockCostMinor]).toEqual([0n, 23_000n]);
    expect(stockUnitCost(2, line)).toBe(11_500);
  });
  it("takes VAT out of prices that include it", () => {
    const line = lineVat(1, 11_500, terms({ treatment: "INCLUSIVE" }));
    expect([line.netMinor, line.vatMinor, line.stockCostMinor]).toEqual([10_000n, 1_500n, 10_000n]);
  });
  it("splits a partly recoverable amount and rounds as the policy says", () => {
    const half = lineVat(1, 1_001, terms({ recoveryBasisPoints: 5000 }));
    expect([half.vatMinor, half.recoverableMinor, half.stockCostMinor]).toEqual([150n, 75n, 1_076n]);
    expect(lineVat(1, 1_003, terms({ rounding: "FLOOR" })).vatMinor).toBe(150n);
    expect(lineVat(1, 1_003, terms({ rounding: "CEILING" })).vatMinor).toBe(151n);
  });
  it("adds up a receipt", () => {
    expect(sumVat([lineVat(1, 1000, terms()), lineVat(3, 200, terms({ recoveryBasisPoints: 0 }))])).toEqual({ netMinor: 1600n, vatMinor: 240n, recoverableMinor: 150n });
  });
});
