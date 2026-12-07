import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { DomainError } from "@/lib/errors";

/**
 * A bundle is sold as one unit and stocked as its components (PRD §5). Everything that reserves or
 * moves stock for sold lines goes through this helper, so it always acts on component variants.
 * The bundle_items table is read only when a product's type is BUNDLE.
 */

type Client = PrismaClient | Prisma.TransactionClient;

export interface StockComponent {
  variantId: string;
  sku: string;
  /** Units of this variant in one sold unit. */
  quantity: number;
  trackInventory: boolean;
  costMinor: number | null;
}

export interface StockComposition {
  variantId: string;
  isBundle: boolean;
  /** The variant itself (quantity 1) unless it is a bundle. */
  components: StockComponent[];
}

export interface SoldLine {
  variantId: string;
  quantity: number;
}

export interface StockLine {
  variantId: string;
  sku: string;
  quantity: number;
  /** Sold variants that need this stock (to name them when it is short). */
  soldVariantIds: string[];
}

// ---------- Pure rules ----------

/**
 * Sold lines → stock lines: bundles replaced by their components, one line per variant, untracked
 * variants left out. Sorted by variant id, so concurrent orders lock balances in the same order.
 */
export function expandStockLines(lines: readonly SoldLine[], composition: ReadonlyMap<string, StockComposition>): StockLine[] {
  const out = new Map<string, StockLine>();
  for (const line of lines) {
    const c = composition.get(line.variantId);
    if (!c) throw new DomainError("This item is no longer available.", "UNKNOWN_VARIANT");
    if (c.components.length === 0) throw new DomainError("This bundle has no contents yet, so it cannot be sold.", "EMPTY_BUNDLE");
    for (const part of c.components) {
      if (!part.trackInventory) continue;
      const existing = out.get(part.variantId);
      if (existing) {
        existing.quantity += part.quantity * line.quantity;
        if (!existing.soldVariantIds.includes(line.variantId)) existing.soldVariantIds.push(line.variantId);
      } else {
        out.set(part.variantId, { variantId: part.variantId, sku: part.sku, quantity: part.quantity * line.quantity, soldVariantIds: [line.variantId] });
      }
    }
  }
  return [...out.values()].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0));
}

/** Unit cost snapshot of a sold unit: the sum of component costs, null when any cost is unknown (D-016). */
export function unitCostOf(composition: StockComposition): number | null {
  let total = 0;
  for (const part of composition.components) {
    if (part.costMinor === null) return null;
    total += part.costMinor * part.quantity;
  }
  return composition.components.length ? total : null;
}

export interface BundlePartStock {
  quantity: number;
  trackInventory: boolean;
  onHand: number;
  reserved: number;
}

/** Bundle availability: the component that runs out first decides. A bundle without contents has none. */
export function bundleAvailability(parts: readonly BundlePartStock[]): { trackInventory: boolean; onHand: number; reserved: number; available: number } {
  if (parts.length === 0) return { trackInventory: true, onHand: 0, reserved: 0, available: 0 };
  const tracked = parts.filter((p) => p.trackInventory);
  if (tracked.length === 0) return { trackInventory: false, onHand: 0, reserved: 0, available: Number.POSITIVE_INFINITY };
  const onHand = Math.min(...tracked.map((p) => Math.floor(p.onHand / p.quantity)));
  const available = Math.min(...tracked.map((p) => Math.floor((p.onHand - p.reserved) / p.quantity)));
  return { trackInventory: true, onHand, reserved: Math.max(0, onHand - available), available };
}

// ---------- Reads ----------

/** What stock one unit of each variant uses. Variants of another business are left out. */
export async function loadStockComposition(client: Client, businessId: string, variantIds: readonly string[]): Promise<Map<string, StockComposition>> {
  const out = new Map<string, StockComposition>();
  const ids = [...new Set(variantIds)];
  if (ids.length === 0) return out;
  const variants = await client.productVariant.findMany({
    where: { id: { in: ids }, businessId },
    select: { id: true, sku: true, trackInventory: true, costMinor: true, product: { select: { productType: true } } },
  });
  const bundleIds: string[] = [];
  for (const v of variants) {
    const isBundle = v.product.productType === "BUNDLE";
    if (isBundle) bundleIds.push(v.id);
    out.set(v.id, {
      variantId: v.id,
      isBundle,
      components: isBundle ? [] : [{ variantId: v.id, sku: v.sku, quantity: 1, trackInventory: v.trackInventory, costMinor: v.costMinor }],
    });
  }
  if (bundleIds.length) {
    const items = await client.bundleItem.findMany({
      where: { bundleVariantId: { in: bundleIds } },
      select: { bundleVariantId: true, quantity: true, componentVariant: { select: { id: true, sku: true, trackInventory: true, costMinor: true } } },
    });
    for (const i of items) {
      const c = i.componentVariant;
      out.get(i.bundleVariantId)!.components.push({ variantId: c.id, sku: c.sku, quantity: i.quantity, trackInventory: c.trackInventory, costMinor: c.costMinor });
    }
  }
  return out;
}

/** Component balances of bundle variants in one warehouse (used by getAvailability). */
export async function loadBundleStock(client: Client, bundleVariantIds: readonly string[], warehouseId: string): Promise<Map<string, BundlePartStock[]>> {
  const out = new Map<string, BundlePartStock[]>();
  if (bundleVariantIds.length === 0) return out;
  const items = await client.bundleItem.findMany({
    where: { bundleVariantId: { in: [...bundleVariantIds] } },
    select: {
      bundleVariantId: true,
      quantity: true,
      componentVariant: { select: { trackInventory: true, stock: { where: { warehouseId }, select: { onHand: true, reserved: true } } } },
    },
  });
  for (const i of items) {
    const list = out.get(i.bundleVariantId) ?? [];
    list.push({
      quantity: i.quantity,
      trackInventory: i.componentVariant.trackInventory,
      onHand: i.componentVariant.stock[0]?.onHand ?? 0,
      reserved: i.componentVariant.stock[0]?.reserved ?? 0,
    });
    out.set(i.bundleVariantId, list);
  }
  return out;
}
