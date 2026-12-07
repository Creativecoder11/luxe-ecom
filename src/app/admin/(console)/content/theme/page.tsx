import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getThemeForAdmin } from "@/modules/settings/theme.service";
import { ThemeForm } from "./theme-form";

export const metadata: Metadata = { title: "Theme" };

async function ThemeSettings() {
  const actor = await requireStaff();
  if (!can(actor, "content.manage")) return <AccessDenied permission="content.manage" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Theme" />;
  const { theme, updatedAt } = await getThemeForAdmin(actor);
  return (
    <>
      <AdminPageHeader
        title="Theme"
        description={`Colours and fonts of the store. ${updatedAt ? `Last saved ${formatDateTime(updatedAt)}.` : "Using the built-in look."}`}
        actions={
          <>
            <Link href="/admin/content" className={buttonVariants({ variant: "ghost" })}>Homepage settings</Link>
            <Link href="/" target="_blank" className={buttonVariants({ variant: "outline" })}><ExternalLink /> View store</Link>
          </>
        }
      />
      <ThemeForm value={theme} />
    </>
  );
}

export default function ThemePage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <ThemeSettings />
    </Suspense>
  );
}
