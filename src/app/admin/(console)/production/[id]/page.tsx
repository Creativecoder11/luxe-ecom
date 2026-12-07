import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { DomainError, NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getWorkOrder, variantLabel } from "@/modules/production/production.service";
import { completionBlockedReason, QUALITY_STATUS, WORK_ORDER_STATUS } from "@/modules/production/rules";
import { completeWorkOrderAction, recordQualityAction, workOrderStepAction } from "../actions";
import { CancelWorkOrderForm, ConsumeForm } from "../production-forms";

export const metadata: Metadata = { title: "Work order" };

const MOVEMENT_LABEL: Record<string, string> = { PRODUCTION_CONSUME: "Consumed", PRODUCTION_OUTPUT: "Produced", ADJUSTMENT_IN: "Returned" };

async function WorkOrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("production");
  const { id } = await params;
  if (!can(actor, "production.view")) return <AccessDenied permission="production.view" />;
  const order = await getWorkOrder(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError || (e instanceof DomainError && e.code === "OUT_OF_SCOPE")) notFound();
    throw e;
  });
  const manage = can(actor, "production.manage");
  const status = WORK_ORDER_STATUS[order.status];
  const open = order.status !== "COMPLETED" && order.status !== "CANCELLED";
  const inProgress = order.status === "IN_PROGRESS";
  const blocked = completionBlockedReason(order);
  return (
    <>
      <AdminPageHeader
        title={order.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={status.tone}>{status.label}</Badge> <Badge tone={QUALITY_STATUS[order.qualityStatus].tone}>Quality: {QUALITY_STATUS[order.qualityStatus].label}</Badge> {variantLabel(order.bom.variant)} · {order.warehouse.name}</span>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Materials</CardTitle>
              {order.status === "DRAFT" ? <CardDescription>Calculated from {order.bom.name} v{order.bom.version} when the order is released.</CardDescription> : null}
            </CardHeader>
            {order.materials.length ? (
              <Table>
                <THead><tr><Th>Material</Th><Th className="text-right">Planned</Th><Th className="text-right">Consumed</Th><Th className="text-right">Available</Th><Th className="text-right">Unit cost</Th></tr></THead>
                <TBody>
                  {order.materials.map((m) => (
                    <Tr key={m.id}>
                      <Td>{m.label}<p className="font-mono text-xs text-muted-foreground">{m.sku}</p></Td>
                      <Td className="text-right tabular-nums">{m.plannedQty}</Td>
                      <Td className="text-right tabular-nums">{m.consumedQty}</Td>
                      <Td className="text-right tabular-nums">{m.available}</Td>
                      <Td className="text-right tabular-nums">{m.unitCostMinor !== null ? formatMoney(m.unitCostMinor) : m.currentCostMinor !== null ? <span className="text-muted-foreground">{formatMoney(m.currentCostMinor)} now</span> : <span className="text-danger">No cost set</span>}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : <p className="px-5 pb-5 text-sm text-muted-foreground">No material list yet.</p>}
          </Card>
          <Card>
            <CardHeader><CardTitle>Stock movements</CardTitle></CardHeader>
            {order.movements.length ? (
              <Table>
                <THead><tr><Th>Time</Th><Th>Movement</Th><Th>SKU</Th><Th className="text-right">Units</Th><Th className="text-right">Unit cost</Th></tr></THead>
                <TBody>
                  {order.movements.map((m) => (
                    <Tr key={m.id}>
                      <Td className="text-xs whitespace-nowrap">{formatDateTime(m.createdAt)}</Td>
                      <Td>{MOVEMENT_LABEL[m.type] ?? m.type}</Td>
                      <Td className="font-mono text-xs">{m.variant.sku}</Td>
                      <Td className="text-right tabular-nums">{m.onHandDelta > 0 ? `+${m.onHandDelta}` : m.onHandDelta}</Td>
                      <Td className="text-right tabular-nums">{m.unitCostMinor !== null ? formatMoney(m.unitCostMinor) : "—"}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : <p className="px-5 pb-5 text-sm text-muted-foreground">Nothing moved yet.</p>}
          </Card>
        </div>
        <div className="space-y-6">
          <Card className="p-5">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-muted-foreground">Planned</dt><dd className="tabular-nums">{order.plannedQty}</dd></div>
              <div><dt className="text-muted-foreground">Good / rejected</dt><dd className="tabular-nums">{order.producedQty} / {order.rejectedQty}</dd></div>
              <div><dt className="text-muted-foreground">Material cost</dt><dd className="tabular-nums">{formatMoney(order.materialCostMinor)}</dd></div>
              <div><dt className="text-muted-foreground">Other cost</dt><dd className="tabular-nums">{formatMoney(order.otherCostMinor)}</dd></div>
              {order.unitCostMinor !== null ? <div><dt className="text-muted-foreground">Cost per good unit</dt><dd className="font-medium tabular-nums">{formatMoney(order.unitCostMinor)}</dd></div> : null}
              <div><dt className="text-muted-foreground">Bill of materials</dt><dd><Link href={`/admin/production/boms/${order.bom.id}`} className="hover:underline">v{order.bom.version}</Link></dd></div>
              {order.startedAt ? <div className="col-span-2"><dt className="text-muted-foreground">Started</dt><dd>{formatDateTime(order.startedAt)}</dd></div> : null}
              {order.completedAt ? <div className="col-span-2"><dt className="text-muted-foreground">Completed</dt><dd>{formatDateTime(order.completedAt)}</dd></div> : null}
            </dl>
            {order.note ? <p className="mt-3 text-sm text-muted-foreground">{order.note}</p> : null}
          </Card>
          {manage && (order.status === "DRAFT" || order.status === "RELEASED") ? (
            <Card className="p-5">
              <RecordForm
                key={order.status}
                action={workOrderStepAction}
                idPrefix="wo-step"
                submitLabel={order.status === "DRAFT" ? "Release work order" : "Start production"}
                confirm={order.status === "DRAFT" ? "Releasing fixes the material list. Later changes to the bill of materials will not affect this order." : undefined}
                fields={[{ kind: "hidden", name: "workOrderId", value: order.id }, { kind: "hidden", name: "op", value: order.status === "DRAFT" ? "release" : "start" }]}
              />
            </Card>
          ) : null}
          {manage && inProgress ? (
            <>
              <Card>
                <CardHeader><CardTitle>Record consumption</CardTitle><CardDescription>Materials leave stock at their current cost. Part of the plan is fine.</CardDescription></CardHeader>
                <div className="px-5 pb-5"><ConsumeForm workOrderId={order.id} materials={order.materials.map(({ id, label, sku, plannedQty, consumedQty, available }) => ({ id, label, sku, plannedQty, consumedQty, available }))} /></div>
              </Card>
              <Card>
                <CardHeader><CardTitle>Quality</CardTitle></CardHeader>
                <div className="px-5 pb-5">
                  <RecordForm
                    action={recordQualityAction}
                    idPrefix="wo-quality"
                    submitLabel="Record result"
                    fields={[
                      { kind: "hidden", name: "workOrderId", value: order.id },
                      { kind: "select", name: "quality", label: "Result", required: true, options: [{ value: "", label: "Choose…" }, { value: "PASSED", label: "Passed" }, { value: "FAILED", label: "Failed" }] },
                      { kind: "text", name: "note", label: "Note", hint: "Required when it failed.", maxLength: 500 },
                    ]}
                  />
                </div>
              </Card>
              <Card>
                <CardHeader><CardTitle>Complete</CardTitle><CardDescription>Only good units enter stock. They carry the whole cost, including rejected units.</CardDescription></CardHeader>
                <div className="px-5 pb-5">
                  {blocked ? (
                    <Alert tone="info">{blocked}</Alert>
                  ) : (
                    <RecordForm
                      action={completeWorkOrderAction}
                      idPrefix="wo-complete"
                      submitLabel="Complete work order"
                      pendingLabel="Completing…"
                      confirm="This is final: good units enter stock and the product's average cost changes."
                      fields={[
                        { kind: "hidden", name: "workOrderId", value: order.id },
                        { kind: "text", name: "goodQty", label: "Good units", inputMode: "numeric", defaultValue: String(order.plannedQty), required: true },
                        { kind: "text", name: "rejectedQty", label: "Rejected units", inputMode: "numeric", defaultValue: "0", required: true },
                        { kind: "text", name: "otherCost", label: "Other cost (৳)", inputMode: "decimal", hint: "Labour or overhead for the whole order, if any." },
                      ]}
                    />
                  )}
                </div>
              </Card>
            </>
          ) : null}
          {manage && open ? <CancelWorkOrderForm workOrderId={order.id} materials={order.materials.map(({ id, label, sku, consumedQty }) => ({ id, label, sku, consumedQty }))} /> : null}
          <Link href="/admin/production" className="block text-sm text-muted-foreground hover:underline">← Work orders</Link>
        </div>
      </div>
    </>
  );
}

export default function WorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <WorkOrderDetail params={params} />
    </Suspense>
  );
}
