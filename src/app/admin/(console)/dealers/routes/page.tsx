import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardContent, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { listDealerOptions, listRoutes } from "@/modules/distribution/dealer.service";
import { listRepOptions } from "@/modules/distribution/rep.service";
import { weekdayList } from "@/modules/distribution/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { RouteForm, type RouteValue } from "./route-form";

export const metadata: Metadata = { title: "Dealer routes" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function Routes({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("dealers");
  if (!can(actor, "distribution.view")) return <AccessDenied permission="distribution.view" />;
  const sp = await searchParams;
  const manage = can(actor, "distribution.manage");
  const [routes, dealers, reps] = await Promise.all([listRoutes(actor), manage ? listDealerOptions(actor) : [], manage ? listRepOptions(actor) : []]);
  const editing = manage && typeof sp.edit === "string" ? routes.find((r) => r.id === sp.edit) : undefined;
  const value: RouteValue | null = editing
    ? { id: editing.id, code: editing.code, name: editing.name, salesRepId: editing.salesRepId ?? "", weekdays: editing.weekdays, isActive: editing.isActive, dealerIds: editing.routeDealers.map((d) => d.dealerId) }
    : manage && sp.new !== undefined
      ? { id: null, code: "", name: "", salesRepId: "", weekdays: [], isActive: true, dealerIds: [] }
      : null;
  return (
    <>
      <AdminPageHeader title="Dealer routes" description="Which dealers are visited on which days, in order." actions={<><Link href="/admin/dealers" className={buttonVariants({ variant: "outline" })}>Dealers</Link>{manage ? <Link href="?new" className={buttonVariants()}><Plus /> New route</Link> : null}</>} />
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-4">
          {routes.length === 0 ? <EmptyState title="No routes yet" /> : null}
          {routes.map((r) => (
            <Card key={r.id}>
              <CardHeader>
                <CardTitle>{r.name} <span className="font-mono text-xs font-normal text-muted-foreground">{r.code}</span></CardTitle>
                <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {r.isActive ? null : <Badge>Inactive</Badge>}
                  <span>{weekdayList(r.weekdays) || "No days set"}</span>
                  <span>{r.salesRep ? r.salesRep.user.name : "No sales rep"}</span>
                  {manage ? <Link href={`?edit=${r.id}`} className="underline">Edit route</Link> : null}
                </p>
              </CardHeader>
              <CardContent>
                {r.routeDealers.length === 0 ? <p className="text-sm text-muted-foreground">No dealers on this route.</p> : (
                  <ol className="list-inside list-decimal space-y-1 text-sm">
                    {r.routeDealers.map((d) => (
                      <li key={d.dealerId}><Link href={`/admin/dealers/${d.dealerId}`} className="hover:underline">{d.dealer.account.companyName}</Link> <span className="font-mono text-xs text-muted-foreground">{d.dealer.code}</span>{d.dealer.status === "SUSPENDED" ? <Badge tone="danger" className="ml-2">Suspended</Badge> : null}</li>
                    ))}
                  </ol>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
        {value ? (
          <Card className="self-start">
            <CardHeader><CardTitle>{value.id ? `Edit “${value.name}”` : "New route"}</CardTitle></CardHeader>
            <CardContent><RouteForm key={value.id ?? "new"} value={value} dealers={dealers} reps={reps} /></CardContent>
          </Card>
        ) : null}
      </div>
    </>
  );
}

export default function RoutesPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Routes searchParams={searchParams} />
    </Suspense>
  );
}
