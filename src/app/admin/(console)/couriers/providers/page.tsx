import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE } from "@/modules/shipments/labels";
import { listCourierProviders } from "@/modules/shipments/providers";
import { listCourierSlaTargets } from "@/modules/shipments/sla-target.service";
import { CourierConnectionForms } from "../api-forms";
import { CourierProviderForm } from "../shipment-forms";
import { SlaTargetForm } from "../sla-form";

export const metadata: Metadata = { title: "Couriers" };

async function Providers() {
  const actor = await requireStaff();
  if (!can(actor, "couriers.view")) return <AccessDenied permission="couriers.view" />;
  const [providers, targets] = await Promise.all([listCourierProviders(actor), listCourierSlaTargets(actor)]);
  const manage = can(actor, "couriers.manage");
  return (
    <>
      <AdminPageHeader
        title="Couriers"
        description="Every courier can be booked manually with the tracking code it gives you. API connections need the courier's credentials and a tested integration; until then they show Not connected."
        actions={<Link href="/admin/couriers" className={buttonVariants({ variant: "outline", size: "sm" })}>All shipments</Link>}
      />
      <Card className="mb-6">
        <Table>
          <THead><tr><Th>Courier</Th><Th>Booking</Th><Th>API connection</Th><Th>Shipments</Th>{targets ? <Th>Delivery target</Th> : null}{manage ? <Th>Edit</Th> : null}</tr></THead>
          <TBody>
            {providers.map((p) => (
              <Tr key={p.id}>
                <Td><p className="font-medium">{p.name}</p>{p.active ? null : <p className="text-xs text-muted-foreground">Not available for booking</p>}</Td>
                <Td><Badge tone={p.active && p.manualEnabled ? "info" : "neutral"}>{p.active && p.manualEnabled ? "Manual" : "Off"}</Badge></Td>
                <Td>
                  <Badge tone={PROVIDER_STATUS_TONE[p.apiStatus]}>{PROVIDER_STATUS_LABEL[p.apiStatus]}</Badge>
                  {p.apiReason ? <p className="mt-1 text-xs text-muted-foreground">{p.apiReason}</p> : null}
                  {p.requiredEnv.length ? <p className="mt-1 text-xs text-muted-foreground">Needs: <span className="font-mono break-words">{p.requiredEnv.join(", ")}</span></p> : null}
                  {p.missingEnv.length ? <p className="mt-1 text-xs text-muted-foreground">Missing: <span className="font-mono break-words">{p.missingEnv.join(", ")}</span></p> : null}
                  {p.webhookEnv ? <p className="mt-1 text-xs text-muted-foreground">Webhooks (optional): <span className="font-mono">{p.webhookEnv}</span></p> : null}
                  {p.verifiedAt ? <p className="mt-1 text-xs text-muted-foreground">Last successful check {formatDateTime(p.verifiedAt)}</p> : null}
                  {p.lastCheckError ? <p className="mt-1 text-xs text-danger">Last check{p.lastCheckAt ? ` (${formatDateTime(p.lastCheckAt)})` : ""}: {p.lastCheckError}</p> : null}
                  {manage && p.adapter ? <CourierConnectionForms providerId={p.id} canCheck={p.canCheck} environments={p.environments} stored={p.apiStatus} canChange={can(actor, "settings.manage")} /> : null}
                </Td>
                <Td className="tabular-nums">{p.liveShipments} with courier · {p.totalShipments} total</Td>
                {targets ? (
                  <Td>
                    {manage ? (
                      <SlaTargetForm providerId={p.id} courier={p.name} targetDays={targets.get(p.id) ?? null} />
                    ) : targets.has(p.id) ? (
                      `${targets.get(p.id)} day${targets.get(p.id) === 1 ? "" : "s"}`
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                  </Td>
                ) : null}
                {manage ? <Td><CourierProviderForm value={{ id: p.id, name: p.name, active: p.active }} /></Td> : null}
              </Tr>
            ))}
          </TBody>
        </Table>
      </Card>
      {manage ? (
        <Card>
          <CardHeader><CardTitle>Add a courier</CardTitle></CardHeader>
          <div className="px-5 pb-5">
            <p className="mb-3 text-sm text-muted-foreground">For couriers not listed (or your own riders). They are booked manually.</p>
            <CourierProviderForm />
          </div>
        </Card>
      ) : null}
    </>
  );
}

export default function ProvidersPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Providers />
    </Suspense>
  );
}
