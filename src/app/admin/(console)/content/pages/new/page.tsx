import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { PageEditor } from "../page-forms";

export const metadata: Metadata = { title: "New page" };

async function NewPage() {
  const actor = await requireStaff();
  if (!can(actor, "content.manage")) return <AccessDenied permission="content.manage" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="New page" />;
  return (
    <>
      <AdminPageHeader title="New page" description="Saved as a draft. Publish it when the text is ready." />
      <PageEditor value={{ title: "", slug: "", body: "", showInFooter: false, sortOrder: "0", seoTitle: "", seoDescription: "" }} />
    </>
  );
}

export default function NewContentPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewPage />
    </Suspense>
  );
}
