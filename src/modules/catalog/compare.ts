import "server-only";
import { getBusinessId } from "@/modules/business/context";
import { isModuleEnabled } from "@/modules/features/flags";
import { getStorefrontProduct, type StorefrontProduct } from "./storefront";

/**
 * Product comparison (PRD §6 "if enabled", D-080). Off until the owner switches the module on. The list lives in
 * the address (`/compare?items=a,b`), so nothing is stored for the shopper; only published products are shown.
 */
export const MAX_COMPARE = 4;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Up to four distinct, well-formed slugs from `items`; anything else is dropped. */
export function parseCompareItems(raw: string | string[] | undefined): string[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  return [...new Set(text.split(",").map((s) => s.trim().toLowerCase()).filter((s) => s.length <= 200 && SLUG.test(s)))].slice(0, MAX_COMPARE);
}

export async function comparisonEnabled(): Promise<boolean> {
  return isModuleEnabled(await getBusinessId(), "comparison");
}

export interface ComparedProduct {
  product: StorefrontProduct;
  /** Lowest current variant price, after product discounts. */
  fromMinor: number | null;
}

export interface Comparison {
  products: ComparedProduct[];
  /** Every specification label of the compared products, in first-seen order. */
  specLabels: string[];
}

export async function getComparison(slugs: readonly string[]): Promise<Comparison> {
  const found = await Promise.all(slugs.map((slug) => getStorefrontProduct(slug)));
  const products = found.filter((p): p is StorefrontProduct => p !== null).map((product) => ({ product, fromMinor: product.variants.length ? Math.min(...product.variants.map((v) => v.priceMinor)) : null }));
  const specLabels = [...new Set(products.flatMap((p) => p.product.specs.map((s) => s.label)))];
  return { products, specLabels };
}

/** The value of one specification for a product, or null when it has none. */
export function specValue(product: StorefrontProduct, label: string): string | null {
  return product.specs.find((s) => s.label === label)?.value ?? null;
}
