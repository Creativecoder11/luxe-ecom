import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listProducibleVariants } from "@/modules/production/production.service";
import { BomForm } from "../../production-forms";

export const metadata: Metadata = { title: "New bill of materials" };

async function NewBom() {
  const actor = await requireModule("production");
  if (!can(actor, "production.manage")) return <AccessDenied permission="production.manage" />;
  const variants = await listProducibleVariants(actor);
  return (
    <>
      <AdminPageHeader title="New bill of materials" description="Saved as a draft. Activate it to use it in work orders. Only products with tracked stock are listed." />
      <BomForm variants={variants} />
      <Link href="/admin/production/boms" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Bills of materials</Link>
    </>
  );
}

export default function NewBomPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewBom />
    </Suspense>
  );
}
