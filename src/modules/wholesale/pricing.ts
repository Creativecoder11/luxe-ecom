import "server-only";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { ValidationError } from "@/lib/errors";
import { RETAIL_PRICE_LIST } from "@/modules/catalog/defaults";
import { applyProductDiscount } from "@/modules/catalog/discount";
import { DEFAULT_COMBINATION_KEY } from "@/modules/catalog/variants";
import { priceOrder, type PricingInput, type PricingResult } from "@/modules/checkout/pricing";
import { selectPrice, type SelectedPrice } from "./rules";

type Client = PrismaClient | Prisma.TransactionClient;

export interface VariantName {
  title: string;
  combinationKey: string;
  product: { title: string; productType: string };
}

/** Selected fields a variant label needs. */
export const VARIANT_NAME_SELECT = { title: true, combinationKey: true, product: { select: { title: true, productType: true } } } as const;

/** Variant part of the name; empty for products without options. */
export function variantTitle(v: VariantName): string {
  return v.product.productType === "SIMPLE" || v.combinationKey === DEFAULT_COMBINATION_KEY ? "" : v.title;
}

export function variantLabel(v: VariantName): string {
  const title = variantTitle(v);
  return title ? `${v.product.title} · ${title}` : v.product.title;
}

/** Everything needed to price, snapshot and stock a wholesale line. Prices are never taken from the browser. */
export async function loadLineVariants(client: Client, businessId: string, priceListId: string | null, variantIds: readonly string[]) {
  const [variants, defaultTax] = await Promise.all([
    client.productVariant.findMany({
      where: { id: { in: [...variantIds] }, businessId, isActive: true, product: { status: "ACTIVE" } },
      include: {
        prices: { where: { OR: [{ priceList: { code: RETAIL_PRICE_LIST } }, ...(priceListId ? [{ priceListId }] : [])] }, select: { priceListId: true, amountMinor: true, compareAtMinor: true } },
        options: { include: { attribute: { select: { label: true } }, option: { select: { label: true } } } },
        product: { select: { id: true, title: true, productType: true, discountType: true, discountValue: true, discountStartsAt: true, discountEndsAt: true, taxClass: { select: { rateBasisPoints: true } } } },
      },
    }),
    client.taxClass.findFirst({ where: { businessId, isDefault: true }, select: { rateBasisPoints: true } }),
  ]);
  const rules = priceListId ? await client.priceRule.findMany({ where: { priceListId, variantId: { in: [...variantIds] } }, select: { variantId: true, minQty: true, amountMinor: true } }) : [];
  return new Map(
    variants.map((v) => {
      const list = priceListId ? v.prices.find((p) => p.priceListId === priceListId) : undefined;
      const retail = v.prices.find((p) => p.priceListId !== priceListId);
      return [
        v.id,
        {
          ...v,
          label: variantLabel(v),
          taxRateBasisPoints: v.product.taxClass?.rateBasisPoints ?? defaultTax?.rateBasisPoints ?? 0,
          price: {
            listMinor: list?.amountMinor ?? null,
            rules: rules.filter((r) => r.variantId === v.id),
            retailMinor: retail ? applyProductDiscount(retail.amountMinor, retail.compareAtMinor, v.product).unitPriceMinor : null,
          },
        },
      ];
    }),
  );
}

export type LineVariant = Awaited<ReturnType<typeof loadLineVariants>> extends Map<string, infer V> ? V : never;

export interface WholesaleLine {
  variant: LineVariant;
  quantity: number;
  price: SelectedPrice;
}

/** Prices each line from the account's list; a variant that cannot be sold or priced is refused. */
export async function priceLines(client: Client, businessId: string, priceListId: string | null, items: readonly { variantId: string; quantity: number }[]): Promise<WholesaleLine[]> {
  const variants = await loadLineVariants(client, businessId, priceListId, items.map((i) => i.variantId));
  return items.map((i) => {
    const variant = variants.get(i.variantId);
    if (!variant) throw new ValidationError("A product is no longer available. Remove it and try again.", { items: "A product is unavailable" });
    const price = selectPrice(i.quantity, variant.price);
    if (!price) throw new ValidationError(`${variant.label} has no wholesale or retail price.`, { items: "A product has no price" });
    return { variant, quantity: i.quantity, price };
  });
}

/** priceOrder with a clear message when the total is above what one order can store. */
export function priceWholesale(input: PricingInput): PricingResult {
  try {
    return priceOrder(input);
  } catch (error) {
    if (error instanceof RangeError) throw new ValidationError("The total is too large for one order. Split it into smaller orders.", { items: "Total too large" });
    throw error;
  }
}

export function pricingLines(lines: readonly { variant: LineVariant; quantity: number; unitPriceMinor: number }[]) {
  return lines.map((l) => ({ key: l.variant.id, unitPriceMinor: l.unitPriceMinor, quantity: l.quantity, taxRateBasisPoints: l.variant.taxRateBasisPoints, weightGrams: l.variant.weightGrams }));
}
