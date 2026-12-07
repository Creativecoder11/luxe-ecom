import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { isValidSlug, slugify } from "@/lib/slug";
import { recordAudit } from "@/modules/audit/service";
import { getBusinessId } from "@/modules/business/context";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { CONTENT_TAG } from "./content.service";
import { findUnsafeLinks } from "./markup";

/** Editable store pages (/pages/[slug]). The body is the plain-text markup of ./markup. */
export const CONTENT_PAGES_PAGE_SIZE = 50;

export const contentPageSchema = z.object({
  title: z.string().trim().min(2, "Enter a title").max(120),
  slug: z.string().trim().toLowerCase().max(80).optional().default(""),
  body: z.string().trim().min(1, "Write the page text").max(40_000, "Keep the text under 40,000 characters"),
  showInFooter: z.boolean().default(false),
  sortOrder: z.coerce.number("Enter a whole number").int("Enter a whole number").min(0, "Enter 0 or more").max(9999, "Enter 9999 or less").optional().default(0),
  seoTitle: z.string().trim().max(70, "Keep the SEO title under 70 characters").optional().default(""),
  seoDescription: z.string().trim().max(160, "Keep the SEO description under 160 characters").optional().default(""),
  /** Version the editor loaded, so two editors never overwrite each other silently. */
  updatedAt: z.union([z.literal(""), z.iso.datetime()]).optional().default(""),
});

type PageInput = z.infer<typeof contentPageSchema>;

function parseInput(raw: unknown): PageInput {
  const input = contentPageSchema.parse(raw);
  const bad = findUnsafeLinks(input.body);
  if (bad.length) {
    throw new ValidationError("Please correct the highlighted fields.", {
      body: `Links must start with / or https://. Change: ${bad.slice(0, 3).join(", ")}`,
    });
  }
  return input;
}

function resolveSlug(input: PageInput, current?: string): string {
  const slug = input.slug || current || slugify(input.title);
  if (!isValidSlug(slug)) throw new ValidationError("Enter a URL slug using lowercase letters, numbers and hyphens.", { slug: "Use lowercase letters, numbers and hyphens" });
  return slug;
}

async function withSlugCheck<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ValidationError("This URL slug is already used.", { slug: "Already used by another page" });
    }
    throw error;
  }
}

function fields(input: PageInput, slug: string) {
  return {
    slug,
    title: input.title,
    body: input.body,
    showInFooter: input.showInFooter,
    sortOrder: input.sortOrder,
    seoTitle: input.seoTitle || null,
    seoDescription: input.seoDescription || null,
  };
}

// ── Staff side ─────────────────────────────────────────────────────────────

export async function listContentPages(actor: StaffActor, page = 1) {
  assertCan(actor, "content.manage");
  const current = Math.max(1, Math.floor(page) || 1);
  const where = { businessId: actor.businessId };
  const [rows, total] = await Promise.all([
    db.contentPage.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { title: "asc" }, { id: "asc" }],
      skip: (current - 1) * CONTENT_PAGES_PAGE_SIZE,
      take: CONTENT_PAGES_PAGE_SIZE,
      select: { id: true, slug: true, title: true, status: true, showInFooter: true, sortOrder: true, updatedAt: true },
    }),
    db.contentPage.count({ where }),
  ]);
  return { rows, total, page: current, pageCount: Math.max(1, Math.ceil(total / CONTENT_PAGES_PAGE_SIZE)) };
}

export async function getContentPage(actor: StaffActor, id: string) {
  assertCan(actor, "content.manage");
  const page = await db.contentPage.findFirst({ where: { id, businessId: actor.businessId } });
  if (!page) throw new NotFoundError("Page");
  return page;
}

/** Creates a draft. */
export async function createContentPage(actor: StaffActor, raw: unknown) {
  assertCan(actor, "content.manage");
  const input = parseInput(raw);
  const slug = resolveSlug(input);
  return withSlugCheck(() =>
    db.$transaction(async (tx) => {
      const page = await tx.contentPage.create({ data: { businessId: actor.businessId, updatedById: actor.userId, ...fields(input, slug) } });
      await recordAudit(tx, actor, { action: "content.page_created", entityType: "ContentPage", entityId: page.id, after: { title: input.title, slug } });
      return page;
    }),
  );
}

/** An empty slug keeps the current one. */
export async function updateContentPage(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "content.manage");
  const input = parseInput(raw);
  await withSlugCheck(() =>
    db.$transaction(async (tx) => {
      const existing = await tx.contentPage.findFirst({ where: { id, businessId: actor.businessId } });
      if (!existing) throw new NotFoundError("Page");
      const next = fields(input, resolveSlug(input, existing.slug));
      const version = input.updatedAt ? new Date(input.updatedAt) : existing.updatedAt;
      const updated = await tx.contentPage.updateMany({ where: { id, businessId: actor.businessId, updatedAt: version }, data: { ...next, updatedById: actor.userId } });
      if (updated.count !== 1) throw new ConflictError("This page was just changed by someone else. Reload and try again.");
      const { title, slug, body, showInFooter, sortOrder, seoTitle, seoDescription } = existing;
      await recordAudit(tx, actor, {
        action: "content.page_updated",
        entityType: "ContentPage",
        entityId: id,
        before: { title, slug, body, showInFooter, sortOrder, seoTitle, seoDescription },
        after: next,
      });
    }),
  );
}

export async function setContentPagePublished(actor: StaffActor, id: string, publish: boolean) {
  assertCan(actor, "content.manage");
  const from = publish ? "DRAFT" : "PUBLISHED";
  const to = publish ? "PUBLISHED" : "DRAFT";
  await db.$transaction(async (tx) => {
    const existing = await tx.contentPage.findFirst({ where: { id, businessId: actor.businessId }, select: { publishedAt: true } });
    if (!existing) throw new NotFoundError("Page");
    const updated = await tx.contentPage.updateMany({
      where: { id, businessId: actor.businessId, status: from },
      // The first publication date is kept when a page is published again.
      data: { status: to, updatedById: actor.userId, ...(publish && !existing.publishedAt ? { publishedAt: new Date() } : {}) },
    });
    if (updated.count !== 1) throw new ConflictError("This page was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, {
      action: publish ? "content.page_published" : "content.page_unpublished",
      entityType: "ContentPage",
      entityId: id,
      before: { status: from },
      after: { status: to },
    });
  });
}

// ── Storefront side (published only, cached) ───────────────────────────────

export interface StorefrontPage {
  slug: string;
  title: string;
  body: string;
  seoTitle: string | null;
  seoDescription: string | null;
}

export async function getStorefrontPage(slug: string): Promise<StorefrontPage | null> {
  "use cache";
  cacheTag(CONTENT_TAG);
  cacheLife("hours");
  const businessId = await getBusinessId();
  return orIfTableMissing(
    (client) =>
      client.contentPage.findFirst({
        where: { businessId, slug, status: "PUBLISHED" },
        select: { slug: true, title: true, body: true, seoTitle: true, seoDescription: true },
      }),
    null,
  );
}

/** Published pages in order (footer links, sitemap, prerendering). */
export async function getPublishedPages(): Promise<{ slug: string; title: string; showInFooter: boolean; updatedAt: string }[]> {
  "use cache";
  cacheTag(CONTENT_TAG);
  cacheLife("hours");
  const businessId = await getBusinessId();
  const rows = await orIfTableMissing(
    (client) =>
      client.contentPage.findMany({
        where: { businessId, status: "PUBLISHED" },
        orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
        select: { slug: true, title: true, showInFooter: true, updatedAt: true },
        take: 500,
      }),
    [],
  );
  return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
}
