import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { consumeRateLimit, type RateLimitRule } from "@/lib/security/rate-limit";
import { recordAudit } from "@/modules/audit/service";
import { CATALOG_TAG } from "@/modules/catalog/storefront";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { canModerate, isReviewableOrder, publicAuthorName, summarizeRatings, type RatingSummary, type ReviewStatusKey } from "./rules";

export const REVIEWS_PAGE_SIZE = 25;
const REVIEWS_ON_PRODUCT_PAGE = 20;
const REVIEW_BY_USER: RateLimitRule = { name: "review:user", limit: 10, windowSeconds: 60 * 60 };

// ---------- Customers ----------

export const reviewSchema = z.object({
  orderNumber: z.string().trim().min(1).max(40),
  productId: z.string().min(1, "Choose a product"),
  rating: z.coerce.number({ message: "Choose a rating" }).int("Choose a rating").min(1, "Choose a rating").max(5, "Choose a rating"),
  title: z.string().trim().max(100, "Keep the title under 100 characters").optional().default(""),
  body: z.string().trim().min(10, "Write at least 10 characters").max(2000, "Keep the review under 2,000 characters"),
});

/** A signed-in customer reviews a product of a delivered order they placed. One review per product, shown after approval. */
export async function submitReview(businessId: string, user: { id: string; name: string }, raw: unknown): Promise<void> {
  const input = reviewSchema.parse(raw);
  await consumeRateLimit(db, REVIEW_BY_USER, user.id);
  const order = await db.order.findFirst({
    where: { businessId, number: input.orderNumber, placedByUserId: user.id, items: { some: { productId: input.productId } } },
    select: { id: true, status: true, deliveredAt: true },
  });
  if (!order) throw new NotFoundError("Order");
  if (!isReviewableOrder(order)) throw new DomainError("You can review a product after it has been delivered.", "NOT_DELIVERED");
  const product = await db.product.findFirst({ where: { id: input.productId, businessId }, select: { id: true } });
  if (!product) throw new NotFoundError("Product");
  try {
    await db.productReview.create({
      data: {
        businessId,
        productId: product.id,
        userId: user.id,
        orderId: order.id,
        authorName: publicAuthorName(user.name),
        rating: input.rating,
        title: input.title || null,
        body: input.body,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("You have already reviewed this product.");
    throw error;
  }
}

export interface OwnReviewState {
  productId: string;
  title: string;
  /** null: not reviewed yet. */
  status: ReviewStatusKey | null;
}

/** Products of an order with the customer's own review state; null while the reviews table does not exist. */
export async function getOwnReviewStates(
  userId: string,
  order: { status: string; deliveredAt: Date | null; placedByUserId: string | null; items: readonly { productId: string | null; productTitle: string }[] },
): Promise<OwnReviewState[] | null> {
  if (order.placedByUserId !== userId || !isReviewableOrder(order)) return [];
  const titles = new Map<string, string>();
  for (const i of order.items) if (i.productId && !titles.has(i.productId)) titles.set(i.productId, i.productTitle);
  if (titles.size === 0) return [];
  const own = await orIfTableMissing((client) => client.productReview.findMany({ where: { userId, productId: { in: [...titles.keys()] } }, select: { productId: true, status: true } }), null);
  if (own === null) return null;
  const status = new Map(own.map((r) => [r.productId, r.status]));
  return [...titles].map(([productId, title]) => ({ productId, title, status: status.get(productId) ?? null }));
}

// ---------- Storefront ----------

export interface PublicReview {
  id: string;
  authorName: string;
  rating: number;
  title: string | null;
  body: string;
  /** ISO date. */
  createdAt: string;
}

/** Approved reviews only: the real average and the newest reviews. */
export async function getProductReviews(productId: string): Promise<RatingSummary & { reviews: PublicReview[] }> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");
  return orIfTableMissing(
    async (client) => {
      const where = { productId, status: "APPROVED" as const };
      const [groups, reviews] = await Promise.all([
        client.productReview.groupBy({ by: ["rating"], where, _count: { _all: true } }),
        client.productReview.findMany({ where, orderBy: { createdAt: "desc" }, take: REVIEWS_ON_PRODUCT_PAGE, select: { id: true, authorName: true, rating: true, title: true, body: true, createdAt: true } }),
      ]);
      return {
        ...summarizeRatings(groups.map((g) => ({ rating: g.rating, count: g._count._all }))),
        reviews: reviews.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      };
    },
    { count: 0, average: null, reviews: [] },
  );
}

// ---------- Moderation ----------

const STATUSES: readonly ReviewStatusKey[] = ["PENDING", "APPROVED", "REJECTED"];

export async function listReviews(actor: StaffActor, filters: { status?: string; q?: string; page?: number }) {
  assertCan(actor, "reviews.manage");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = STATUSES.find((s) => s === filters.status);
  const q = filters.q?.trim();
  const where: Prisma.ProductReviewWhereInput = {
    businessId: actor.businessId,
    ...(status ? { status } : {}),
    ...(q ? { OR: [{ product: { title: { contains: q, mode: "insensitive" } } }, { body: { contains: q, mode: "insensitive" } }, { authorName: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total, groups] = await Promise.all([
    db.productReview.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * REVIEWS_PAGE_SIZE,
      take: REVIEWS_PAGE_SIZE,
      select: {
        id: true,
        authorName: true,
        rating: true,
        title: true,
        body: true,
        status: true,
        createdAt: true,
        moderatedAt: true,
        moderatedById: true,
        product: { select: { id: true, title: true } },
        order: { select: { id: true, number: true } },
      },
    }),
    db.productReview.count({ where }),
    db.productReview.groupBy({ by: ["status"], where: { businessId: actor.businessId }, _count: { _all: true } }),
  ]);
  const ids = [...new Set(rows.map((r) => r.moderatedById).filter((id): id is string => !!id))];
  const names = new Map((ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
  return {
    rows: rows.map((r) => ({ ...r, moderatedBy: r.moderatedById ? (names.get(r.moderatedById) ?? null) : null })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / REVIEWS_PAGE_SIZE)),
    counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Partial<Record<ReviewStatusKey, number>>,
  };
}

const moderationSchema = z.object({ to: z.enum(["APPROVED", "REJECTED"], { message: "Choose a decision" }) });

export async function moderateReview(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "reviews.manage");
  const { to } = moderationSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const review = await tx.productReview.findFirst({ where: { id, businessId: actor.businessId }, select: { id: true, status: true, productId: true, rating: true } });
    if (!review) throw new NotFoundError("Review");
    if (!canModerate(review.status, to)) throw new ConflictError(to === "APPROVED" ? "This review is already published." : "This review is already rejected.");
    const updated = await tx.productReview.updateMany({ where: { id: review.id, status: review.status }, data: { status: to, moderatedById: actor.userId, moderatedAt: new Date() } });
    if (updated.count !== 1) throw new ConflictError("This review was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: to === "APPROVED" ? "review.approved" : "review.rejected", entityType: "ProductReview", entityId: review.id, before: { status: review.status }, after: { status: to, productId: review.productId, rating: review.rating } });
  });
}
