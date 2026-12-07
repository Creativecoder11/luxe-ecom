import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { REPORTS } from "@/modules/accounting/report.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { AccountsHeader } from "../shared";

export const metadata: Metadata = { title: "Accounting reports" };

async function Reports() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  return (
    <>
      <AccountsHeader active="reports" title="Accounting reports" description="Read from posted entries. The aging reports read the wholesale ledger and supplier bills." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Object.entries(REPORTS).map(([key, r]) => (
          <Card key={key}>
            <CardHeader className="pb-5">
              <CardTitle><Link href={`/admin/accounts/reports/${key}`} className="hover:underline">{r.label}</Link></CardTitle>
              <CardDescription>{r.description}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>
    </>
  );
}

export default function ReportsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Reports />
    </Suspense>
  );
}
