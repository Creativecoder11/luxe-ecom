import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listReviews } from "@/modules/reviews/review.service";
import { REVIEW_STATUS_LABEL, REVIEW_STATUS_TONE, type ReviewStatusKey } from "@/modules/reviews/rules";
import { Pager } from "../../pager";
import { moderateReviewAction } from "./actions";

export const metadata: Metadata = { title: "Reviews" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Reviews({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "reviews.manage")) return <AccessDenied permission="reviews.manage" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Reviews" />;
  const filters = { status: first(sp.status), q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const result = await listReviews(actor, filters);
  return (
    <>
      <AdminPageHeader title="Reviews" description={`${result.counts.PENDING ?? 0} waiting for approval. Only published reviews are shown in the store.`} />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter reviews">
          <label htmlFor="rev-q" className="sr-only">Search reviews</label>
          <Input id="rev-q" name="q" defaultValue={filters.q ?? ""} placeholder="Product, text or customer" className="h-9 w-56" />
          <label htmlFor="rev-status" className="sr-only">Status</label>
          <Select id="rev-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-56">
            <option value="">All statuses</option>
            {(Object.keys(REVIEW_STATUS_LABEL) as ReviewStatusKey[]).map((k) => <option key={k} value={k}>{REVIEW_STATUS_LABEL[k]} ({result.counts[k] ?? 0})</option>)}
          </Select>
          <button type="submit" className={buttonVariants({ variant: "outline", size: "sm" })}>Filter</button>
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title={filters.q || filters.status ? "No reviews match" : "No reviews yet"} description="Customers can review products of their delivered orders." className="m-4" />
        ) : (
          <Table>
            <THead>
              <tr><Th>Review</Th><Th>Product</Th><Th className="text-right">Rating</Th><Th>Status</Th><Th>Decision</Th></tr>
            </THead>
            <TBody>
              {result.rows.map((r) => (
                <Tr key={r.id}>
                  <Td className="max-w-md min-w-64 align-top">
                    {r.title ? <p className="font-medium break-words">{r.title}</p> : null}
                    <p className="text-sm break-words whitespace-pre-line text-muted-foreground">{r.body}</p>
                    <p className="mt-1 text-xs text-subtle-foreground">
                      {r.authorName} · {formatDateTime(r.createdAt)}
                      {r.order ? <> · <Link href={`/admin/orders/${r.order.id}`} className="hover:underline">{r.order.number}</Link></> : null}
                    </p>
                  </Td>
                  <Td className="align-top"><Link href={`/admin/catalog/products/${r.product.id}`} className="hover:underline">{r.product.title}</Link></Td>
                  <Td className="text-right align-top tabular-nums">{r.rating} / 5</Td>
                  <Td className="align-top">
                    <Badge tone={REVIEW_STATUS_TONE[r.status]}>{REVIEW_STATUS_LABEL[r.status]}</Badge>
                    {r.moderatedAt ? <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(r.moderatedAt)}{r.moderatedBy ? ` · ${r.moderatedBy}` : ""}</p> : null}
                  </Td>
                  <Td className="align-top">
                    <div className="flex flex-wrap gap-2">
                      {r.status !== "APPROVED" ? (
                        <ActionForm key={`a-${r.status}`} action={moderateReviewAction} submitLabel={r.status === "REJECTED" ? "Publish" : "Approve"} fields={[{ kind: "hidden", name: "reviewId", value: r.id }, { kind: "hidden", name: "to", value: "APPROVED" }]} />
                      ) : null}
                      {r.status !== "REJECTED" ? (
                        <ActionForm key={`r-${r.status}`} action={moderateReviewAction} submitLabel={r.status === "APPROVED" ? "Unpublish" : "Reject"} variant="outline" fields={[{ kind: "hidden", name: "reviewId", value: r.id }, { kind: "hidden", name: "to", value: "REJECTED" }]} />
                      ) : null}
                    </div>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ q: filters.q, status: filters.status }} basePath="/admin/catalog/reviews" />
      </Card>
    </>
  );
}

export default function ReviewsPage({ searchParams }: PageProps<"/admin/catalog/reviews">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Reviews searchParams={searchParams} />
    </Suspense>
  );
}
