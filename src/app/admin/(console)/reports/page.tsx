import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getFigureScope } from "@/modules/reports/dashboard";
import { reportDefinition } from "@/modules/reports/report-definitions";
import { openReports } from "@/modules/reports/report.service";
import { DefinitionList } from "./report-view";

export const metadata: Metadata = { title: "Reports" };

async function Reports() {
  const actor = await requireStaff();
  if (!can(actor, "reports.view")) return <AccessDenied permission="reports.view" />;
  const scope = await getFigureScope(actor);
  const { keys, hidden } = await openReports(actor);
  const metrics = [...new Set(keys.flatMap((k) => reportDefinition(k).metrics))];
  return (
    <>
      <AdminPageHeader title="Reports" description="Every figure is computed from your records when you open the report." />
      {scope.assignedOnly || scope.warehousesOnly ? (
        <Alert tone="info" className="mb-4">
          {scope.assignedOnly ? "Your assigned records only. Figures cover orders and customer records assigned to you. " : ""}
          {scope.warehousesOnly ? "Stock figures cover the warehouses your account may use." : ""}
        </Alert>
      ) : null}
      {keys.length === 0 ? <EmptyState title="No report is available for your role" description="Ask the owner for the permission you need." className="mb-6" /> : null}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {keys.map((key) => {
          const report = reportDefinition(key);
          return (
            <Link key={key} href={`/admin/reports/${key}`} className="group rounded-xl">
              <Card className="h-full transition-colors group-hover:border-border-strong">
                <CardHeader className="pb-5">
                  <CardTitle>{report.title}</CardTitle>
                  <CardDescription>{report.summary}</CardDescription>
                </CardHeader>
              </Card>
            </Link>
          );
        })}
      </div>
      {hidden > 0 ? <p className="mb-6 text-sm text-muted-foreground">{hidden} more report{hidden === 1 ? " needs a permission" : "s need permissions"} your role does not have.</p> : null}
      <DefinitionList metrics={metrics} />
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
