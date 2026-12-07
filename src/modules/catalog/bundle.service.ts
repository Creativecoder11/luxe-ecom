import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { getAvailability } from "@/modules/inventory/ledger";
import { sameContents, validateBundle, type ComponentInfo } from "./bundle-rules";
import { RETAIL_PRICE_LIST } from "./defaults";
import { DEFAULT_COMBINATION_KEY } from "./variants";

type Tx = Prisma.TransactionClient;

export const BUNDLES_PAGE_SIZE = 25;

function variantLabel(v: { title: string; combinationKey: string; product: { title: string } }): string {
  return v.combinationKey === DEFAULT_COMBINATION_KEY ? v.product.title : `${v.product.title} · ${v.title}`;
}

export async function listBundles(actor: StaffActor, filters: { q?: string; page?: number }) {
  assertCan(actor, "catalog.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.ProductVariantWhereInput = {
    businessId: actor.businessId,
    product: { productType: "BUNDLE", status: { not: "ARCHIVED" } },
    ...(q ? { OR: [{ sku: { contains: q, mode: "insensitive" } }, { product: { title: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.productVariant.findMany({
      where,
      orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
      skip: (page - 1) * BUNDLES_PAGE_SIZE,
      take: BUNDLES_PAGE_SIZE,
      select: {
        id: true,
        sku: true,
        title: true,
        combinationKey: true,
        isActive: true,
        product: { select: { id: true, title: true, status: true } },
        prices: { where: { priceList: { code: RETAIL_PRICE_LIST } }, select: { amountMinor: true } },
        bundleItems: { select: { quantity: true, componentVariant: { select: { sku: true, title: true, combinationKey: true, costMinor: true, product: { select: { title: true } } } } } },
      },
    }),
    db.productVariant.count({ where }),
  ]);
  const stock = await getAvailability(db, actor.businessId, rows.map((r) => r.id));
  return {
    rows: rows.map((r) => {
      const s = stock.get(r.id);
      const costs = r.bundleItems.map((i) => (i.componentVariant.costMinor === null ? null : i.componentVariant.costMinor * i.quantity));
      return {
        variantId: r.id,
        productId: r.product.id,
        label: variantLabel(r),
        sku: r.sku,
        status: r.product.status,
        isActive: r.isActive,
        priceMinor: r.prices[0]?.amountMinor ?? null,
        costMinor: costs.length === 0 || costs.includes(null) ? null : costs.reduce<number>((a, b) => a + (b ?? 0), 0),
        available: s && s.trackInventory ? Math.max(0, s.available) : null,
        items: r.bundleItems.map((i) => ({ label: variantLabel(i.componentVariant), sku: i.componentVariant.sku, quantity: i.quantity })),
      };
    }),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / BUNDLES_PAGE_SIZE)),
  };
}

export interface BundleOption {
  id: string;
  label: string;
  sku: string;
}

/** Choices for the bundle form: variants that can become bundles and variants that can be inside one. */
export async function getBundleOptions(actor: StaffActor): Promise<{ bundles: BundleOption[]; components: BundleOption[] }> {
  assertCan(actor, "catalog.update");
  const variants = await db.productVariant.findMany({
    where: { businessId: actor.businessId, product: { status: { not: "ARCHIVED" } } },
    orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
    take: 2000,
    select: { id: true, sku: true, title: true, combinationKey: true, product: { select: { title: true, productType: true } } },
  });
  const usedInBundles = new Set((await db.bundleItem.findMany({ where: { componentVariant: { businessId: actor.businessId } }, select: { componentVariantId: true } })).map((i) => i.componentVariantId));
  const option = (v: (typeof variants)[number]): BundleOption => ({ id: v.id, label: variantLabel(v), sku: v.sku });
  return {
    bundles: variants.filter((v) => !usedInBundles.has(v.id)).map(option),
    components: variants.filter((v) => v.product.productType !== "BUNDLE").map(option),
  };
}

export async function getBundle(actor: StaffActor, variantId: string) {
  assertCan(actor, "catalog.view");
  const v = await db.productVariant.findFirst({
    where: { id: variantId, businessId: actor.businessId },
    select: { id: true, sku: true, title: true, combinationKey: true, product: { select: { title: true, productType: true } }, bundleItems: { select: { componentVariantId: true, quantity: true } } },
  });
  if (!v) throw new NotFoundError("Product");
  return { variantId: v.id, sku: v.sku, label: variantLabel(v), isBundle: v.product.productType === "BUNDLE", items: v.bundleItems };
}

/** Orders of the bundle that were stocked as components (not sales made before it became a bundle). */
async function wasOrderedAsBundle(tx: Tx, variantId: string): Promise<boolean> {
  return (await tx.orderItem.count({ where: { variantId, order: { status: { not: "CANCELLED" }, reservations: { none: { variantId } } } } })) > 0;
}

const CONTENTS_LOCKED = "This bundle has been ordered, so its contents cannot change: returns put back what was sold. Duplicate the product to make a new bundle.";

export const bundleSchema = z.object({
  variantId: z.string().min(1, "Choose a product"),
  items: z.array(z.object({ componentVariantId: z.string().min(1, "Choose a product"), quantity: z.coerce.number().int("Whole units only") })).min(1, "Add at least one product").max(50),
});

/**
 * Sets what a bundle contains and makes its product a BUNDLE. All of that product's variants are
 * then bundles, so none may hold stock of its own or be part of another bundle.
 */
export async function saveBundle(actor: StaffActor, raw: unknown) {
  assertCan(actor, "catalog.update");
  const input = bundleSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const found = await tx.productVariant.findMany({
      where: { id: { in: [input.variantId, ...input.items.map((i) => i.componentVariantId)] }, businessId: actor.businessId },
      select: { id: true, productId: true },
    });
    const self = found.find((v) => v.id === input.variantId);
    if (!self) throw new ValidationError("Choose a valid product.", { variantId: "Choose a product" });
    // Locked in one order, so two saves cannot nest bundles in each other.
    const productIds = [...new Set(found.map((v) => v.productId))];
    const products = await tx.$queryRaw<{ id: string; productType: string; status: string }[]>`
      SELECT "id", "productType"::text AS "productType", "status"::text AS "status" FROM "products"
      WHERE "id" = ANY(${productIds}) ORDER BY "id" FOR UPDATE`;
    const productById = new Map(products.map((p) => [p.id, p]));
    const product = productById.get(self.productId);
    if (!product || product.status === "ARCHIVED") throw new ValidationError("Restore this product before making it a bundle.", { variantId: "This product is archived" });

    const components = new Map<string, ComponentInfo>(
      found.map((v) => [v.id, { productId: v.productId, isBundle: productById.get(v.productId)?.productType === "BUNDLE", isArchived: productById.get(v.productId)?.status === "ARCHIVED" }]),
    );
    const errors = validateBundle({ variantId: self.id, productId: self.productId }, input.items, components);
    if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted fields.", errors);

    const siblings = (await tx.productVariant.findMany({ where: { productId: self.productId }, select: { id: true } })).map((v) => v.id);
    if (product.productType !== "BUNDLE") {
      const used = await tx.bundleItem.count({ where: { componentVariantId: { in: siblings } } });
      if (used) throw new ValidationError("This product is part of another bundle, so it cannot be a bundle itself.", { variantId: "Part of another bundle" });
      const held = await tx.stockBalance.count({ where: { variantId: { in: siblings }, OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }] } });
      if (held) throw new ValidationError("This product has stock of its own. Adjust it to zero first: a bundle is stocked as its components.", { variantId: "Has stock of its own" });
    }

    const before = await tx.bundleItem.findMany({ where: { bundleVariantId: self.id }, select: { componentVariantId: true, quantity: true } });
    const changed = !sameContents(before, input.items);
    if (changed && before.length && (await wasOrderedAsBundle(tx, self.id))) throw new ConflictError(CONTENTS_LOCKED);

    if (product.productType !== "BUNDLE") await tx.product.update({ where: { id: self.productId }, data: { productType: "BUNDLE" } });
    if (changed) {
      await tx.bundleItem.deleteMany({ where: { bundleVariantId: self.id } });
      await tx.bundleItem.createMany({ data: input.items.map((i) => ({ bundleVariantId: self.id, componentVariantId: i.componentVariantId, quantity: i.quantity })) });
    }
    await recordAudit(tx, actor, { action: "bundle.saved", entityType: "ProductVariant", entityId: self.id, before: { productType: product.productType, items: before }, after: { productType: "BUNDLE", items: input.items } });
    return { variantId: self.id };
  }, HEAVY_TRANSACTION);
}

/** Empties a bundle. When no variant of the product is a bundle any more, the product is an ordinary one again. */
export async function removeBundle(actor: StaffActor, variantId: string) {
  assertCan(actor, "catalog.update");
  return db.$transaction(async (tx) => {
    const variant = await tx.productVariant.findFirst({ where: { id: variantId, businessId: actor.businessId }, select: { id: true, productId: true, product: { select: { productType: true } } } });
    if (!variant || variant.product.productType !== "BUNDLE") throw new NotFoundError("Bundle");
    await tx.$queryRaw`SELECT "id" FROM "products" WHERE "id" = ${variant.productId} FOR UPDATE`;
    if (await wasOrderedAsBundle(tx, variant.id)) throw new ConflictError("This bundle has been ordered, so it must stay a bundle. Make it inactive or archive the product instead.");
    const before = await tx.bundleItem.findMany({ where: { bundleVariantId: variant.id }, select: { componentVariantId: true, quantity: true } });
    await tx.bundleItem.deleteMany({ where: { bundleVariantId: variant.id } });
    const remaining = await tx.bundleItem.count({ where: { bundleVariant: { productId: variant.productId } } });
    if (remaining === 0) {
      const siblings = await tx.productVariant.findMany({ where: { productId: variant.productId }, select: { combinationKey: true } });
      const productType = siblings.length === 1 && siblings[0]!.combinationKey === DEFAULT_COMBINATION_KEY ? "SIMPLE" : "VARIANT";
      await tx.product.update({ where: { id: variant.productId }, data: { productType } });
    }
    await recordAudit(tx, actor, { action: "bundle.removed", entityType: "ProductVariant", entityId: variant.id, before: { items: before }, after: { items: [] } });
  }, HEAVY_TRANSACTION);
}
