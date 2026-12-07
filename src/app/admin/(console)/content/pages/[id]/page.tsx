import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { getContentPage } from "@/modules/content/page.service";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { PageEditor, PublishPageForm } from "../page-forms";

export const metadata: Metadata = { title: "Edit page" };

async function EditPage({ params, searchParams }: PageProps<"/admin/content/pages/[id]">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireStaff();
  if (!can(actor, "content.manage")) return <AccessDenied permission="content.manage" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Page" />;
  const p = await getContentPage(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const published = p.status === "PUBLISHED";
  return (
    <>
      <AdminPageHeader
        title={p.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {published ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}
            <span className="font-mono">/pages/{p.slug}</span>
            {p.publishedAt ? <span>First published {formatDateTime(p.publishedAt)}</span> : null}
          </span>
        }
        actions={
          <>
            <Link href="/admin/content/pages" className={buttonVariants({ variant: "ghost" })}>All pages</Link>
            {published ? (
              <Link href={`/pages/${p.slug}`} target="_blank" className={buttonVariants({ variant: "outline" })}><ExternalLink /> View on store</Link>
            ) : null}
          </>
        }
      />
      {sp.created ? <Alert tone="success" className="mb-4">Draft created.</Alert> : null}
      <div className="space-y-6">
        <Card className="p-5">
          <PublishPageForm id={p.id} title={p.title} published={published} />
        </Card>
        <PageEditor
          value={{
            id: p.id,
            updatedAt: p.updatedAt.toISOString(),
            title: p.title,
            slug: p.slug,
            body: p.body,
            showInFooter: p.showInFooter,
            sortOrder: String(p.sortOrder),
            seoTitle: p.seoTitle ?? "",
            seoDescription: p.seoDescription ?? "",
          }}
        />
      </div>
    </>
  );
}

export default function EditContentPage(props: PageProps<"/admin/content/pages/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <EditPage {...props} />
    </Suspense>
  );
}
