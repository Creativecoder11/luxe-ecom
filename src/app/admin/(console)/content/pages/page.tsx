import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { listContentPages } from "@/modules/content/page.service";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Pages" };

async function Pages({ searchParams }: Pick<PageProps<"/admin/content/pages">, "searchParams">) {
  const actor = await requireStaff();
  if (!can(actor, "content.manage")) return <AccessDenied permission="content.manage" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Pages" />;
  const sp = await searchParams;
  const { rows, page, pageCount } = await listContentPages(actor, Number(sp.page ?? 1));
  return (
    <>
      <AdminPageHeader
        title="Pages"
        description="Text pages on the store, such as About us or a privacy policy."
        actions={
          <>
            <Link href="/admin/content" className={buttonVariants({ variant: "ghost" })}>Homepage settings</Link>
            <Link href="/admin/content/pages/new" className={buttonVariants()}><Plus /> New page</Link>
          </>
        }
      />
      <Card>
        {rows.length === 0 ? (
          <EmptyState title="No pages yet" className="border-0" description="Write a page, then publish it to show it on the store." />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Page</Th>
                <Th>Status</Th>
                <Th>Footer</Th>
                <Th className="text-right">Position</Th>
                <Th>Updated</Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((p) => (
                <Tr key={p.id}>
                  <Td>
                    <Link href={`/admin/content/pages/${p.id}`} className="font-medium hover:underline">{p.title}</Link>
                    <p className="font-mono text-xs text-subtle-foreground">/pages/{p.slug}</p>
                  </Td>
                  <Td>{p.status === "PUBLISHED" ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}</Td>
                  <Td className="text-muted-foreground">{p.showInFooter ? "Linked" : "No"}</Td>
                  <Td className="text-right tabular-nums">{p.sortOrder}</Td>
                  <Td className="text-muted-foreground">{formatDate(p.updatedAt)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={page} pageCount={pageCount} params={{}} basePath="/admin/content/pages" />
      </Card>
    </>
  );
}

export default function PagesPage({ searchParams }: PageProps<"/admin/content/pages">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Pages searchParams={searchParams} />
    </Suspense>
  );
}
