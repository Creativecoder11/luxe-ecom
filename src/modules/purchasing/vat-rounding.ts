/**
 * Rounding of purchase VAT to whole minor units. Pure and exact (bigint, no floating point).
 * For the exact value x = numerator / denominator:
 *
 *   FLOOR    the largest whole number that is not above x    (2.9 → 2,  −2.1 → −3)
 *   CEILING  the smallest whole number that is not below x   (2.1 → 3,  −2.9 → −2)
 *   HALF_UP  the nearest whole number; a tie goes up, towards positive infinity: ⌊x + ½⌋  (2.5 → 3, −2.5 → −2)
 *
 * A whole x is returned unchanged by all three. There is no default: the mode is part of the confirmed VAT
 * policy. Stored values are limited to these names by purchase_order_vat_rounding_check.
 */
export const VAT_ROUNDING_MODES = ["HALF_UP", "FLOOR", "CEILING"] as const;
export type VatRounding = (typeof VAT_ROUNDING_MODES)[number];

export function isVatRounding(value: unknown): value is VatRounding {
  return (VAT_ROUNDING_MODES as readonly unknown[]).includes(value);
}

/** ⌊n / d⌋ for any sign of n (bigint division truncates towards zero). */
function floorDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  return n % d < 0n ? q - 1n : q;
}

export function roundVat(numerator: bigint, denominator: bigint, mode: VatRounding): bigint {
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  switch (mode) {
    case "FLOOR":
      return floorDiv(numerator, denominator);
    case "CEILING":
      return -floorDiv(-numerator, denominator);
    case "HALF_UP":
      return floorDiv(numerator * 2n + denominator, denominator * 2n);
    default:
      throw new RangeError("Choose a rounding mode.");
  }
}
