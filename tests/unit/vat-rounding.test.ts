import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isVatRounding, roundVat, VAT_ROUNDING_MODES, type VatRounding } from "@/modules/purchasing/vat-rounding";

describe("VAT rounding", () => {
  // [numerator, denominator, FLOOR, HALF_UP, CEILING]
  const cases: [bigint, bigint, bigint, bigint, bigint][] = [
    [0n, 10_000n, 0n, 0n, 0n],
    [30_000n, 10_000n, 3n, 3n, 3n],
    [1n, 10_000n, 0n, 0n, 1n],
    [24_999n, 10_000n, 2n, 2n, 3n],
    [25_000n, 10_000n, 2n, 3n, 3n],
    [25_001n, 10_000n, 2n, 3n, 3n],
    [9_999n, 10_000n, 0n, 1n, 1n],
    [-21_000n, 10_000n, -3n, -2n, -2n],
    [-25_000n, 10_000n, -3n, -2n, -2n],
    [-25_001n, 10_000n, -3n, -3n, -2n],
    [-30_000n, 10_000n, -3n, -3n, -3n],
    // An odd denominator has no exact half: 1/3 and 2/3.
    [1n, 3n, 0n, 0n, 1n],
    [2n, 3n, 0n, 1n, 1n],
  ];
  it.each(cases)("%s / %s", (n, d, floor, halfUp, ceiling) => {
    expect(roundVat(n, d, "FLOOR")).toBe(floor);
    expect(roundVat(n, d, "HALF_UP")).toBe(halfUp);
    expect(roundVat(n, d, "CEILING")).toBe(ceiling);
  });

  it("keeps its definition for every small fraction", () => {
    for (let n = -40n; n <= 40n; n++)
      for (let d = 1n; d <= 9n; d++) {
        const floor = roundVat(n, d, "FLOOR");
        const ceiling = roundVat(n, d, "CEILING");
        const half = roundVat(n, d, "HALF_UP");
        expect(floor * d <= n && (floor + 1n) * d > n).toBe(true);
        expect(ceiling * d >= n && (ceiling - 1n) * d < n).toBe(true);
        // −½ < half − x ≤ ½
        expect(2n * (half * d - n) <= d && 2n * (half * d - n) > -d).toBe(true);
        expect([floor, ceiling]).toContain(half);
      }
  });

  it("is exact for amounts beyond floating point", () => {
    expect(roundVat(90_071_992_547_409_935n, 10n, "FLOOR")).toBe(9_007_199_254_740_993n);
    expect(roundVat(90_071_992_547_409_935n, 10n, "HALF_UP")).toBe(9_007_199_254_740_994n);
  });

  it("has no default and refuses unknown modes and denominators", () => {
    for (const bad of ["DOWN", "UP", "", "half_up"]) {
      expect(isVatRounding(bad)).toBe(false);
      expect(() => roundVat(1n, 2n, bad as VatRounding)).toThrow(RangeError);
    }
    expect(() => roundVat(1n, 2n, undefined as unknown as VatRounding)).toThrow(RangeError);
    for (const d of [0n, -1n]) expect(() => roundVat(1n, d, "FLOOR")).toThrow(RangeError);
  });

  it("stores exactly the modes the code knows, and bounds the rate", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../prisma/migrations/20261130090000_teams_policies_vat/migration.sql"), "utf8");
    expect(sql).toContain(`CHECK ("rounding" IN (${VAT_ROUNDING_MODES.map((m) => `'${m}'`).join(", ")}))`);
    expect(sql).toContain('CHECK ("rateBasisPoints" BETWEEN 0 AND 10000)');
    expect(sql).not.toMatch(/"rounding" TEXT NOT NULL DEFAULT/);
  });
});
