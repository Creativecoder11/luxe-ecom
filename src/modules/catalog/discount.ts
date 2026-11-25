/**
 * Product discounts (Products.discountType/discountValue/discountStartsAt/discountEndsAt).
 * Pure: the storefront listing, product page and cart all price through `applyProductDiscount`,
 * so what the customer sees is exactly what checkout charges.
 *
 *   PERCENT: discountValue in basis points (1000 = 10%), 1–10000.
 *   FLAT:    discountValue in minor units, taken off each unit price.
 * The discounted price is never below 1 minor unit; the base price becomes the "was" price.
 * Product discounts stack under coupons: the coupon applies to the discounted subtotal.
 */
import type { DiscountType } from "@/generated/prisma/enums";
import { percentOfMinor } from "@/lib/money";

export interface ProductDiscount {
  discountType: DiscountType | null;
  discountValue: number;
  discountStartsAt: Date | null;
  discountEndsAt: Date | null;
}

export const MAX_PERCENT_BASIS_POINTS = 10_000;

export function isDiscountActive(d: ProductDiscount, now = new Date()): boolean {
  if (!d.discountType || d.discountValue <= 0) return false;
  if (d.discountStartsAt && now < d.discountStartsAt) return false;
  if (d.discountEndsAt && now >= d.discountEndsAt) return false;
  return true;
}

export interface DiscountedPrice {
  /** What the customer pays per unit. */
  unitPriceMinor: number;
  /** Price to show struck through, if any (discount base, or the variant's compare-at price). */
  compareAtMinor: number | null;
  /** Units of currency taken off per unit by the product discount (0 when none). */
  discountPerUnitMinor: number;
}

export function applyProductDiscount(basePriceMinor: number, compareAtMinor: number | null, d: ProductDiscount | null, now = new Date()): DiscountedPrice {
  if (!d || !isDiscountActive(d, now) || basePriceMinor <= 1) {
    return { unitPriceMinor: basePriceMinor, compareAtMinor, discountPerUnitMinor: 0 };
  }
  const off = d.discountType === "PERCENT" ? percentOfMinor(basePriceMinor, Math.min(d.discountValue, MAX_PERCENT_BASIS_POINTS)) : d.discountValue;
  const unitPriceMinor = Math.max(1, basePriceMinor - off);
  // Show the higher of the original price and an existing compare-at as the "was" price.
  const was = Math.max(basePriceMinor, compareAtMinor ?? 0);
  return { unitPriceMinor, compareAtMinor: was > unitPriceMinor ? was : null, discountPerUnitMinor: basePriceMinor - unitPriceMinor };
}

/** "−10%" or "−৳50" style badge text input (caller formats money). */
export function discountBadge(d: ProductDiscount, now = new Date()): { kind: "percent"; percent: number } | { kind: "flat"; amountMinor: number } | null {
  if (!isDiscountActive(d, now)) return null;
  return d.discountType === "PERCENT" ? { kind: "percent", percent: Math.min(d.discountValue, MAX_PERCENT_BASIS_POINTS) / 100 } : { kind: "flat", amountMinor: d.discountValue };
}

/** Validation for the product editor. Returns a field error message or null. */
export function validateDiscount(input: { type: DiscountType | null; value: number | null; startsAt: Date | null; endsAt: Date | null }): Partial<Record<"discountValue" | "discountEndsAt", string>> {
  const errors: Partial<Record<"discountValue" | "discountEndsAt", string>> = {};
  if (input.type) {
    if (input.value === null || !Number.isInteger(input.value) || input.value <= 0) errors.discountValue = "Enter a discount greater than zero";
    else if (input.type === "PERCENT" && input.value > MAX_PERCENT_BASIS_POINTS) errors.discountValue = "A percentage discount cannot exceed 100%";
  }
  if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) errors.discountEndsAt = "The end must be after the start";
  return errors;
}
