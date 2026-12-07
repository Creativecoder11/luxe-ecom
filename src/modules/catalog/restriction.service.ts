import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { z } from "zod";
import { findDistrict, isDistrictCode } from "@/lib/bd-geo";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { categoryChain, mergeRestrictions, parseComplianceTags, type EffectiveRestriction } from "./restriction-rules";
import { CATALOG_TAG } from "./storefront";

const ruleSelect = { blockedDistricts: true, nonReturnable: true, complianceTags: true } as const;

/** Every category rule of the business, with the tree to resolve them; null when no category has rules. */
async function loadCategoryRules(businessId: string) {
  const rows = await orIfTableMissing((client) => client.categoryRestriction.findMany({ where: { category: { businessId } } }), []);
  if (rows.length === 0) return null;
  const categories = await db.category.findMany({ where: { businessId }, select: { id: true, name: true, parentId: true } });
  const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
  const byCategory = new Map(rows.map((r) => [r.categoryId, r]));
  return {
    nameOf: new Map(categories.map((c) => [c.id, c.name])),
    /** Rules of the category and its ancestors, nearest first. */
    for: (categoryId: string) => categoryChain(categoryId, parentOf).flatMap((id) => byCategory.get(id) ?? []),
  };
}

/**
 * Effective rules for the given products (their own rules united with those of their primary category
 * and its ancestors); products without any are absent. A bundle also carries the rules of every product it
 * contains (P5.5): what is delivered and returned are its components. Never call inside a transaction.
 */
export async function getProductRestrictions(businessId: string, productIds: readonly (string | null)[]): Promise<Map<string, EffectiveRestriction>> {
  const ids = [...new Set(productIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const contents = await orIfTableMissing(
    (client) => client.bundleItem.findMany({ where: { bundleVariant: { productId: { in: ids }, businessId } }, select: { bundleVariant: { select: { productId: true } }, componentVariant: { select: { productId: true } } } }),
    [],
  );
  if (contents.length === 0) return ownRestrictions(businessId, ids);
  const componentsOf = new Map<string, Set<string>>();
  for (const c of contents) componentsOf.set(c.bundleVariant.productId, (componentsOf.get(c.bundleVariant.productId) ?? new Set()).add(c.componentVariant.productId));
  const all = await ownRestrictions(businessId, [...new Set([...ids, ...contents.map((c) => c.componentVariant.productId)])]);
  const out = new Map<string, EffectiveRestriction>();
  for (const id of ids) {
    const merged = mergeRestrictions([id, ...(componentsOf.get(id) ?? [])].flatMap((p) => all.get(p) ?? []));
    if (merged) out.set(id, merged);
  }
  return out;
}

async function ownRestrictions(businessId: string, ids: string[]): Promise<Map<string, EffectiveRestriction>> {
  const [rows, categoryRules] = await Promise.all([
    orIfTableMissing((client) => client.productRestriction.findMany({ where: { productId: { in: ids }, product: { businessId } }, select: { productId: true, ...ruleSelect } }), []),
    loadCategoryRules(businessId),
  ]);
  const products = categoryRules ? await db.product.findMany({ where: { id: { in: ids }, businessId }, select: { id: true, primaryCategoryId: true } }) : [];
  const categoryOf = new Map(products.map((p) => [p.id, p.primaryCategoryId]));
  const own = new Map(rows.map((r) => [r.productId, r]));
  const out = new Map<string, EffectiveRestriction>();
  for (const id of ids) {
    const mine = own.get(id);
    const categoryId = categoryOf.get(id);
    const effective = mergeRestrictions([...(mine ? [mine] : []), ...(categoryRules && categoryId ? categoryRules.for(categoryId) : [])]);
    if (effective) out.set(id, effective);
  }
  return out;
}

export interface ProductNotice {
  nonReturnable: boolean;
  blockedDistrictNames: string[];
  note: string | null;
}

/**
 * What shoppers are told on the product page. A bundle shows the rules of everything it contains too, the same
 * sources checkout and returns enforce (getProductRestrictions), so the page never promises less than they allow.
 */
export async function getProductNotice(productId: string): Promise<ProductNotice | null> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");
  const product = await db.product.findUnique({ where: { id: productId }, select: { businessId: true } });
  if (!product) return null;
  const contents = await orIfTableMissing(
    (client) => client.bundleItem.findMany({ where: { bundleVariant: { productId, businessId: product.businessId } }, select: { componentVariant: { select: { productId: true } } } }),
    [],
  );
  const ids = [...new Set([productId, ...contents.map((c) => c.componentVariant.productId)])];
  const [own, products, categoryRules] = await Promise.all([
    orIfTableMissing((client) => client.productRestriction.findMany({ where: { productId: { in: ids }, product: { businessId: product.businessId } } }), []),
    db.product.findMany({ where: { id: { in: ids }, businessId: product.businessId }, select: { primaryCategoryId: true } }),
    loadCategoryRules(product.businessId),
  ]);
  const inherited = categoryRules ? products.flatMap((p) => categoryRules.for(p.primaryCategoryId)) : [];
  const sources = [...own, ...inherited];
  const effective = mergeRestrictions(sources);
  if (!effective) return null;
  const blockedDistrictNames = effective.blockedDistricts.map((code) => findDistrict(code)?.name).filter((n): n is string => !!n);
  const note = [...new Set(sources.map((s) => s.note).filter((n): n is string => !!n))].join(" ") || null;
  if (!effective.nonReturnable && !note && blockedDistrictNames.length === 0) return null;
  return { nonReturnable: effective.nonReturnable, blockedDistrictNames, note };
}

/** A restriction that comes from a category, shown read only next to the editable one. */
export interface InheritedRestriction {
  categoryId: string;
  categoryName: string;
  blockedDistrictNames: string[];
  nonReturnable: boolean;
  complianceTags: string[];
  note: string | null;
}

export interface RestrictionEditorData {
  blockedDistricts: string[];
  nonReturnable: boolean;
  complianceTags: string[];
  note: string;
  inherited: InheritedRestriction[];
}

async function inheritedFrom(businessId: string, categoryId: string | null): Promise<InheritedRestriction[]> {
  const rules = categoryId ? await loadCategoryRules(businessId) : null;
  if (!rules || !categoryId) return [];
  return rules
    .for(categoryId)
    .filter((r) => r.blockedDistricts.length > 0 || r.nonReturnable || r.complianceTags.length > 0 || r.note)
    .map((r) => ({
      categoryId: r.categoryId,
      categoryName: rules.nameOf.get(r.categoryId) ?? "Category",
      blockedDistrictNames: r.blockedDistricts.map((code) => findDistrict(code)?.name).filter((n): n is string => !!n),
      nonReturnable: r.nonReturnable,
      complianceTags: r.complianceTags,
      note: r.note,
    }));
}

/** Editor values; null while the restrictions table does not exist yet (the card is then not shown). */
export async function getRestrictionForEdit(actor: StaffActor, productId: string): Promise<RestrictionEditorData | null> {
  assertCan(actor, "catalog.view");
  const rows = await orIfTableMissing((client) => client.productRestriction.findMany({ where: { productId, product: { businessId: actor.businessId } } }), null);
  if (rows === null) return null;
  const row = rows[0];
  const product = await db.product.findFirst({ where: { id: productId, businessId: actor.businessId }, select: { primaryCategoryId: true } });
  return { ...editorValues(row), inherited: await inheritedFrom(actor.businessId, product?.primaryCategoryId ?? null) };
}

function editorValues(row: { blockedDistricts: string[]; nonReturnable: boolean; complianceTags: string[]; note: string | null } | undefined) {
  return { blockedDistricts: row?.blockedDistricts ?? [], nonReturnable: row?.nonReturnable ?? false, complianceTags: row?.complianceTags ?? [], note: row?.note ?? "" };
}

/** Category editor values; null while the category restrictions table does not exist yet (the card is then not shown). */
export async function getCategoryRestrictionForEdit(actor: StaffActor, categoryId: string): Promise<RestrictionEditorData | null> {
  assertCan(actor, "catalog.view");
  const rows = await orIfTableMissing((client) => client.categoryRestriction.findMany({ where: { categoryId, category: { businessId: actor.businessId } } }), null);
  if (rows === null) return null;
  const category = await db.category.findFirst({ where: { id: categoryId, businessId: actor.businessId }, select: { parentId: true } });
  return { ...editorValues(rows[0]), inherited: await inheritedFrom(actor.businessId, category?.parentId ?? null) };
}

export const restrictionSchema = z.object({
  blockedDistricts: z.array(z.string()).max(64).default([]),
  nonReturnable: z.boolean().default(false),
  complianceTags: z.string().max(500).optional().default(""),
  note: z.string().trim().max(300, "Keep the note under 300 characters").optional().default(""),
});

function restrictionData(raw: unknown) {
  const input = restrictionSchema.parse(raw);
  const blockedDistricts = [...new Set(input.blockedDistricts)].sort();
  if (blockedDistricts.some((code) => !isDistrictCode(code))) throw new ValidationError("Choose districts from the list.", { blockedDistricts: "Unknown district" });
  return { blockedDistricts, nonReturnable: input.nonReturnable, complianceTags: parseComplianceTags(input.complianceTags), note: input.note || null };
}

/** Applies to every product whose primary category is this one or below it. */
export async function saveCategoryRestriction(actor: StaffActor, categoryId: string, raw: unknown): Promise<void> {
  assertCan(actor, "catalog.update");
  const data = restrictionData(raw);
  await db.$transaction(async (tx) => {
    const category = await tx.category.findFirst({ where: { id: categoryId, businessId: actor.businessId }, select: { id: true } });
    if (!category) throw new NotFoundError("Category");
    const before = await tx.categoryRestriction.findUnique({ where: { categoryId } });
    await tx.categoryRestriction.upsert({ where: { categoryId }, create: { categoryId, ...data }, update: data });
    await recordAudit(tx, actor, {
      action: "category.restrictions_changed",
      entityType: "Category",
      entityId: categoryId,
      before: before ? { blockedDistricts: before.blockedDistricts, nonReturnable: before.nonReturnable, complianceTags: before.complianceTags, note: before.note } : undefined,
      after: data,
    });
  });
}

export async function saveProductRestriction(actor: StaffActor, productId: string, raw: unknown): Promise<void> {
  assertCan(actor, "catalog.update");
  const data = restrictionData(raw);
  await db.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, businessId: actor.businessId }, select: { id: true } });
    if (!product) throw new NotFoundError("Product");
    const before = await tx.productRestriction.findUnique({ where: { productId } });
    await tx.productRestriction.upsert({ where: { productId }, create: { productId, ...data }, update: data });
    await recordAudit(tx, actor, {
      action: "product.restrictions_changed",
      entityType: "Product",
      entityId: productId,
      before: before ? { blockedDistricts: before.blockedDistricts, nonReturnable: before.nonReturnable, complianceTags: before.complianceTags, note: before.note } : undefined,
      after: data,
    });
  });
}
