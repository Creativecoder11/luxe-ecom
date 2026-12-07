import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { isValidSlug, slugify } from "@/lib/slug";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";

/** Curated product collections (/collections/[slug]). The order of the products is the order shown. */
export const MAX_COLLECTION_PRODUCTS = 100;
export const COLLECTIONS_PAGE_SIZE = 50;

export const collectionInputSchema = z.object({
  name: z.string().trim().min(2, "Enter a collection name").max(120),
  slug: z.string().trim().toLowerCase().max(80).optional().default(""),
  description: z.string().trim().max(2000).optional().default(""),
  sortOrder: z.coerce.number("Enter a whole number").int("Enter a whole number").min(0, "Enter 0 or more").max(9999, "Enter 9999 or less").optional().default(0),
  seoTitle: z.string().trim().max(70, "Keep the SEO title under 70 characters").optional().default(""),
  seoDescription: z.string().trim().max(160, "Keep the SEO description under 160 characters").optional().default(""),
  productIds: z
    .array(z.string().min(1))
    .max(MAX_COLLECTION_PRODUCTS, `A collection can hold up to ${MAX_COLLECTION_PRODUCTS} products`)
    .refine((ids) => new Set(ids).size === ids.length, "Each product can be added once"),
  /** Version the editor loaded, so two editors never overwrite each other silently. */
  updatedAt: z.iso.datetime().optional(),
});

type CollectionInput = z.infer<typeof collectionInputSchema>;

async function withSlugCheck<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ValidationError("This URL slug is already used.", { slug: "Already used by another collection" });
    }
    throw error;
  }
}

function resolveSlug(input: CollectionInput, current?: string): string {
  const slug = input.slug || current || slugify(input.name);
  if (!isValidSlug(slug)) throw new ValidationError("Enter a URL slug using lowercase letters, numbers and hyphens.", { slug: "Use lowercase letters, numbers and hyphens" });
  return slug;
}

async function assertOwnProducts(tx: Prisma.TransactionClient, businessId: string, ids: string[]) {
  if (ids.length === 0) return;
  const found = await tx.product.count({ where: { businessId, id: { in: ids } } });
  if (found !== ids.length) throw new ValidationError("One of the products no longer exists. Reload and try again.", { productIds: "Remove the missing product" });
}

const productRows = (collectionId: string, ids: string[]) => ids.map((productId, sortOrder) => ({ collectionId, productId, sortOrder }));

function fields(input: CollectionInput, slug: string) {
  return {
    slug,
    name: input.name,
    description: input.description || null,
    sortOrder: input.sortOrder,
    seoTitle: input.seoTitle || null,
    seoDescription: input.seoDescription || null,
  };
}

export async function listCollections(actor: StaffActor, page = 1) {
  assertCan(actor, "catalog.view");
  const current = Math.max(1, Math.floor(page) || 1);
  const where = { businessId: actor.businessId };
  const [rows, total] = await Promise.all([
    db.collection.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
      skip: (current - 1) * COLLECTIONS_PAGE_SIZE,
      take: COLLECTIONS_PAGE_SIZE,
      include: { _count: { select: { collectionProducts: true } } },
    }),
    db.collection.count({ where }),
  ]);
  return { rows, total, page: current, pageCount: Math.max(1, Math.ceil(total / COLLECTIONS_PAGE_SIZE)) };
}

export async function getCollection(actor: StaffActor, id: string) {
  assertCan(actor, "catalog.view");
  const collection = await db.collection.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      collectionProducts: {
        orderBy: [{ sortOrder: "asc" }, { productId: "asc" }],
        select: { product: { select: { id: true, title: true, status: true } } },
      },
    },
  });
  if (!collection) throw new NotFoundError("Collection");
  return collection;
}

/** Products that can be added, by title. Archived products are left out. */
export async function listCollectionProductOptions(actor: StaffActor) {
  assertCan(actor, "catalog.view");
  return db.product.findMany({
    where: { businessId: actor.businessId, status: { not: "ARCHIVED" } },
    orderBy: [{ title: "asc" }, { id: "asc" }],
    select: { id: true, title: true, status: true },
    take: 3000,
  });
}

/** Creates a draft. */
export async function createCollection(actor: StaffActor, raw: unknown) {
  assertCan(actor, "catalog.create");
  const input = collectionInputSchema.parse(raw);
  const slug = resolveSlug(input);
  return withSlugCheck(() =>
    db.$transaction(async (tx) => {
      await assertOwnProducts(tx, actor.businessId, input.productIds);
      const collection = await tx.collection.create({ data: { businessId: actor.businessId, ...fields(input, slug) } });
      if (input.productIds.length) await tx.collectionProduct.createMany({ data: productRows(collection.id, input.productIds) });
      await recordAudit(tx, actor, {
        action: "collection.created",
        entityType: "Collection",
        entityId: collection.id,
        after: { name: input.name, slug, productIds: input.productIds },
      });
      return collection;
    }, HEAVY_TRANSACTION),
  );
}

/** An empty slug keeps the current one. */
export async function updateCollection(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "catalog.update");
  const input = collectionInputSchema.parse(raw);
  await withSlugCheck(() =>
    db.$transaction(async (tx) => {
      const existing = await tx.collection.findFirst({
        where: { id, businessId: actor.businessId },
        include: { collectionProducts: { orderBy: { sortOrder: "asc" }, select: { productId: true } } },
      });
      if (!existing) throw new NotFoundError("Collection");
      if (existing.status === "PUBLISHED" && input.productIds.length === 0) {
        throw new ValidationError("A published collection needs at least one product. Unpublish it first.", { productIds: "Add at least one product" });
      }
      const slug = resolveSlug(input, existing.slug);
      await assertOwnProducts(tx, actor.businessId, input.productIds);
      const version = input.updatedAt ? new Date(input.updatedAt) : existing.updatedAt;
      const updated = await tx.collection.updateMany({ where: { id, businessId: actor.businessId, updatedAt: version }, data: fields(input, slug) });
      if (updated.count !== 1) throw new ConflictError("This collection was just changed by someone else. Reload and try again.");
      await tx.collectionProduct.deleteMany({ where: { collectionId: id } });
      if (input.productIds.length) await tx.collectionProduct.createMany({ data: productRows(id, input.productIds) });
      await recordAudit(tx, actor, {
        action: "collection.updated",
        entityType: "Collection",
        entityId: id,
        before: { name: existing.name, slug: existing.slug, sortOrder: existing.sortOrder, productIds: existing.collectionProducts.map((p) => p.productId) },
        after: { name: input.name, slug, sortOrder: input.sortOrder, productIds: input.productIds },
      });
    }, HEAVY_TRANSACTION),
  );
}

export async function setCollectionPublished(actor: StaffActor, id: string, publish: boolean) {
  assertCan(actor, "catalog.publish");
  const from = publish ? "DRAFT" : "PUBLISHED";
  const to = publish ? "PUBLISHED" : "DRAFT";
  await db.$transaction(async (tx) => {
    const updated = await tx.collection.updateMany({ where: { id, businessId: actor.businessId, status: from }, data: { status: to } });
    if (updated.count !== 1) {
      if (!(await tx.collection.findFirst({ where: { id, businessId: actor.businessId }, select: { id: true } }))) throw new NotFoundError("Collection");
      throw new ConflictError("This collection was just changed by someone else. Reload and try again.");
    }
    // Checked after the row is locked by the update, so a concurrent edit cannot empty it in between.
    if (publish && (await tx.collectionProduct.count({ where: { collectionId: id } })) === 0) {
      throw new ValidationError("Add and save at least one product before publishing.");
    }
    await recordAudit(tx, actor, {
      action: publish ? "collection.published" : "collection.unpublished",
      entityType: "Collection",
      entityId: id,
      before: { status: from },
      after: { status: to },
    });
  });
}

/** Only drafts can be deleted; the products themselves are not touched. */
export async function deleteDraftCollection(actor: StaffActor, id: string) {
  assertCan(actor, "catalog.delete");
  await db.$transaction(async (tx) => {
    const existing = await tx.collection.findFirst({ where: { id, businessId: actor.businessId }, select: { name: true, slug: true } });
    if (!existing) throw new NotFoundError("Collection");
    const deleted = await tx.collection.deleteMany({ where: { id, businessId: actor.businessId, status: "DRAFT" } });
    if (deleted.count !== 1) throw new ConflictError("Only drafts can be deleted. Unpublish the collection first.");
    await recordAudit(tx, actor, { action: "collection.deleted", entityType: "Collection", entityId: id, before: existing });
  });
}
