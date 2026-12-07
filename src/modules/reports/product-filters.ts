import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import type { ReportFilters } from "./report-filters";

/** A category and everything below it, so filtering by a parent includes its sub-categories. */
async function categoryTree(businessId: string, categoryId: string): Promise<string[]> {
  const all = await db.category.findMany({ where: { businessId }, select: { id: true, parentId: true } });
  if (!all.some((c) => c.id === categoryId)) return [];
  const ids = new Set([categoryId]);
  for (let size = 0; size !== ids.size; ) {
    size = ids.size;
    for (const c of all) if (c.parentId && ids.has(c.parentId)) ids.add(c.id);
  }
  return [...ids];
}

/** Category (with its sub-categories) and brand filters on alias "p" (products). */
export async function productFilters(businessId: string, f: Pick<ReportFilters, "categoryId" | "brandId">): Promise<Prisma.Sql> {
  const categoryIds = f.categoryId ? await categoryTree(businessId, f.categoryId) : null;
  const category = categoryIds ? Prisma.sql`AND p."primaryCategoryId" = ANY(${categoryIds}::text[])` : Prisma.empty;
  const brand = f.brandId ? Prisma.sql`AND p."brandId" = ${f.brandId}` : Prisma.empty;
  return Prisma.sql`${category} ${brand}`;
}
