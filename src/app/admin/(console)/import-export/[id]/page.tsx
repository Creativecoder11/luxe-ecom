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
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordApprovals } from "@/modules/approvals/records.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { DOCUMENT_KINDS, DOCUMENT_STATUS, LANDED_COST_KINDS, LC_STATUS, nextDocumentStatuses, nextTradeStatuses, TRADE_DIRECTION, TRADE_STATUS } from "@/modules/trade/rules";
import { getShipment, listTradeOptions } from "@/modules/trade/trade.service";
import { addDocumentAction, addLandedCostAction, applyLandedCostAction, moveDocumentAction, moveShipmentAction, removeLandedCostAction, saveLcAction, updateShipmentAction } from "../actions";
import { RecordApprovalCard } from "../../approvals/record-approval";
import { lcFields, shipmentFields } from "../trade-fields";

export const metadata: Metadata = { title: "Shipment" };

const choose = { value: "", label: "Choose…" };

async function ShipmentDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("import-export");
  const { id } = await params;
  if (!can(actor, "trade.view")) return <AccessDenied permission="trade.view" />;
  const shipment = await getShipment(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const approvals = await recordApprovals(actor, "ImportExportShipment", [shipment.id]);
  const manage = can(actor, "trade.manage");
  const active = shipment.status === "DRAFT" || shipment.status === "IN_PROGRESS";
  const editable = manage && active && !shipment.landedAppliedAt;
  const costsOpen = manage && shipment.status !== "CANCELLED" && !shipment.landedAppliedAt;
  const options = editable ? await listTradeOptions(actor) : { suppliers: [], orders: [] };
  const hiddenId = { kind: "hidden" as const, name: "shipmentId", value: shipment.id };
  const { landed } = shipment;
  const next = nextTradeStatuses(shipment.status).filter((s) => s !== "CANCELLED" && !(s === "IN_PROGRESS" && approvals?.blocked.has(shipment.id)));
  return (
    <>
      <AdminPageHeader
        title={shipment.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={TRADE_STATUS[shipment.status].tone}>{TRADE_STATUS[shipment.status].label}</Badge> {TRADE_DIRECTION[shipment.direction]} · {shipment.supplier?.name ?? shipment.counterparty ?? "No counterparty"}</span>}
      />
      <Alert tone="info" className="mb-6">Your own tracking record. It is not bank or customs certification, and nothing here is sent to a bank or to customs.</Alert>
      {manage && active ? (
        <div className="mb-6 flex flex-wrap items-start gap-3">
          {next.map((to) => (
            <RecordForm
              key={to}
              action={moveShipmentAction}
              idPrefix={`move-${to}`}
              submitLabel={to === "IN_PROGRESS" ? "Start shipment" : "Complete shipment"}
              confirm={to === "COMPLETED" ? "Completing is final: the details can no longer be edited. Costs can still be added until landed cost is applied." : undefined}
              fields={[hiddenId, { kind: "hidden", name: "to", value: to }]}
            />
          ))}
          {shipment.landedAppliedAt ? null : (
            <RecordForm action={moveShipmentAction} idPrefix="move-cancel" collapsedLabel="Cancel shipment…" submitLabel="Cancel shipment" pendingLabel="Cancelling…" variant="danger" fields={[hiddenId, { kind: "hidden", name: "to", value: "CANCELLED" }, { kind: "text", name: "reason", label: "Reason", hint: "Cancelling is final.", required: true, maxLength: 300 }]} />
          )}
        </div>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_26rem]">
        <div className="min-w-0 space-y-6">
          <RecordApprovalCard approvals={approvals} type="ImportExportShipment" id={shipment.id} ready={shipment.status === "DRAFT"} />
          <Card>
            <CardHeader><CardTitle>Documents</CardTitle></CardHeader>
            {shipment.documents.length ? (
              <Table>
                <THead><tr><Th>Document</Th><Th>Reference</Th><Th>Date</Th><Th>Status</Th>{manage ? <Th>Change</Th> : null}</tr></THead>
                <TBody>
                  {shipment.documents.map((d) => {
                    const moves = nextDocumentStatuses(d.status);
                    return (
                      <Tr key={d.id}>
                        <Td>{d.kind}{d.note ? <p className="text-xs text-muted-foreground">{d.note}</p> : null}</Td>
                        <Td>{d.reference ?? "—"}</Td>
                        <Td className="whitespace-nowrap">{d.documentDate ? formatDate(d.documentDate) : "—"}</Td>
                        <Td><Badge tone={DOCUMENT_STATUS[d.status].tone}>{DOCUMENT_STATUS[d.status].label}</Badge></Td>
                        {manage ? (
                          <Td>
                            {moves.length ? (
                              <RecordForm
                                action={moveDocumentAction}
                                idPrefix={`doc-${d.id}`}
                                collapsedLabel="Update"
                                submitLabel="Save status"
                                fields={[
                                  { kind: "hidden", name: "documentId", value: d.id },
                                  { kind: "select", name: "to", label: "Status", required: true, options: [choose, ...moves.map((m) => ({ value: m, label: DOCUMENT_STATUS[m].label }))] },
                                  { kind: "text", name: "reference", label: "Reference", defaultValue: d.reference ?? "", maxLength: 120 },
                                ]}
                              />
                            ) : null}
                          </Td>
                        ) : null}
                      </Tr>
                    );
                  })}
                </TBody>
              </Table>
            ) : <p className="px-5 pb-5 text-sm text-muted-foreground">No documents yet.</p>}
            {manage && shipment.status !== "CANCELLED" ? (
              <div className="border-t border-border p-5">
                <RecordForm
                  action={addDocumentAction}
                  idPrefix="doc-new"
                  columns={2}
                  collapsedLabel="Add document"
                  submitLabel="Add document"
                  fields={[hiddenId, { kind: "select", name: "kind", label: "Document", required: true, options: [choose, ...DOCUMENT_KINDS.map((k) => ({ value: k, label: k }))] }, { kind: "text", name: "reference", label: "Reference", maxLength: 120 }, { kind: "date", name: "documentDate", label: "Document date" }, { kind: "text", name: "note", label: "Note", maxLength: 500 }]}
                />
              </div>
            ) : null}
          </Card>

          <Card>
            <CardHeader><CardTitle>LC references</CardTitle></CardHeader>
            {shipment.lcs.length ? (
              <Table>
                <THead><tr><Th>LC number</Th><Th>Bank</Th><Th className="text-right">Amount</Th><Th>Expires</Th><Th>Status</Th></tr></THead>
                <TBody>
                  {shipment.lcs.map((l) => (
                    <Tr key={l.id}>
                      <Td className="font-medium">{l.lcNumber}</Td>
                      <Td>{l.bankName}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(l.amountMinor, l.currency)}</Td>
                      <Td className="whitespace-nowrap">{l.expiresOn ? formatDate(l.expiresOn) : "—"} {l.expiry ? <Badge tone={l.expiry === "expired" ? "danger" : "warning"}>{l.expiry === "expired" ? "Expired" : "Expires soon"}</Badge> : null}</Td>
                      <Td><Badge tone={LC_STATUS[l.status].tone}>{LC_STATUS[l.status].label}</Badge></Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : <p className="px-5 pb-5 text-sm text-muted-foreground">No LC references yet.</p>}
            <div className="space-y-3 border-t border-border p-5">
              {manage && shipment.status !== "CANCELLED" ? <RecordForm action={saveLcAction} idPrefix="lc-new" columns={2} collapsedLabel="Add LC reference" submitLabel="Add LC reference" fields={lcFields({ shipments: [], shipmentId: shipment.id, currency: shipment.currency })} /> : null}
              <Link href="/admin/import-export/lc" className="inline-block text-sm text-muted-foreground hover:underline">Change LC status on the LC page</Link>
            </div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Landed cost</CardTitle>
              <CardDescription>Costs on top of the goods themselves: the purchase order already carries the price of the goods.</CardDescription>
            </CardHeader>
            {shipment.costItems.length ? (
              <Table>
                <THead><tr><Th>Cost</Th><Th className="text-right">Amount</Th><Th className="text-right">In BDT</Th>{costsOpen ? <Th>Change</Th> : null}</tr></THead>
                <TBody>
                  {shipment.costItems.map((c) => (
                    <Tr key={c.id}>
                      <Td>{c.kind}{c.note ? <p className="text-xs text-muted-foreground">{c.note}</p> : null}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(c.amountMinor, c.currency)}</Td>
                      <Td className="text-right tabular-nums">{c.bdtMinor === null ? <span className="text-danger">No rate</span> : formatMoney(c.bdtMinor)}</Td>
                      {costsOpen ? <Td><RecordForm action={removeLandedCostAction} idPrefix={`cost-${c.id}`} submitLabel="Remove" pendingLabel="Removing…" variant="outline" confirm="Remove this cost?" fields={[hiddenId, { kind: "hidden", name: "itemId", value: c.id }]} /></Td> : null}
                    </Tr>
                  ))}
                  <Tr>
                    <Td className="font-semibold">Total{shipment.costItems.some((c) => c.bdtMinor === null) ? " of costs with a rate" : ""}</Td>
                    <Td />
                    <Td className="text-right font-semibold tabular-nums">{formatMoney(landed.totalMinor)}</Td>
                    {costsOpen ? <Td /> : null}
                  </Tr>
                </TBody>
              </Table>
            ) : <p className="px-5 pb-5 text-sm text-muted-foreground">No costs yet.</p>}
            {costsOpen ? (
              <div className="border-t border-border p-5">
                <RecordForm
                  action={addLandedCostAction}
                  idPrefix="cost-new"
                  columns={2}
                  collapsedLabel="Add cost"
                  submitLabel="Add cost"
                  fields={[
                    hiddenId,
                    { kind: "select", name: "kind", label: "Cost", required: true, options: [choose, ...LANDED_COST_KINDS.map((k) => ({ value: k, label: k }))] },
                    { kind: "select", name: "currency", label: "Currency", required: true, defaultValue: "BDT", options: [...new Set(["BDT", shipment.currency])].map((c) => ({ value: c, label: c })) },
                    { kind: "text", name: "amount", label: "Amount", inputMode: "decimal", required: true },
                    { kind: "text", name: "note", label: "Note", maxLength: 300 },
                  ]}
                />
              </div>
            ) : null}
          </Card>

          {shipment.direction === "IMPORT" ? (
            <Card>
              <CardHeader>
                <CardTitle>Landed cost report</CardTitle>
                <CardDescription>{landed.applied || shipment.landedAppliedAt ? `Applied ${shipment.landedAppliedAt ? formatDateTime(shipment.landedAppliedAt) : ""}. Only units on hand at that time carry it.` : "The total is shared over received lines by value."}</CardDescription>
              </CardHeader>
              {landed.applied ? (
                <Table>
                  <THead><tr><Th>SKU</Th><Th className="text-right">Received</Th><Th className="text-right">Units on hand used</Th><Th className="text-right">Allocated</Th><Th className="text-right">Added to stock</Th><Th className="text-right">Cost before</Th><Th className="text-right">Cost after</Th></tr></THead>
                  <TBody>
                    {landed.applied.lines.map((l) => (
                      <Tr key={l.sku}>
                        <Td className="font-mono text-xs">{l.sku}</Td>
                        <Td className="text-right tabular-nums">{l.receivedQty}</Td>
                        <Td className="text-right tabular-nums">{l.unitsCarrying}</Td>
                        <Td className="text-right tabular-nums">{formatMoney(l.allocatedMinor)}</Td>
                        <Td className="text-right tabular-nums">{formatMoney(l.appliedMinor)}</Td>
                        <Td className="text-right tabular-nums">{l.costBeforeMinor === null ? "—" : formatMoney(l.costBeforeMinor)}</Td>
                        <Td className="text-right tabular-nums">{l.costAfterMinor === null ? "—" : formatMoney(l.costAfterMinor)}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              ) : landed.lines.length ? (
                <Table>
                  <THead><tr><Th>Product</Th><Th className="text-right">Received</Th><Th className="text-right">Unit cost</Th><Th className="text-right">Value</Th><Th className="text-right">Landed cost</Th></tr></THead>
                  <TBody>
                    {landed.lines.map((l) => (
                      <Tr key={l.sku}>
                        <Td>{l.label}<p className="font-mono text-xs text-muted-foreground">{l.sku}</p></Td>
                        <Td className="text-right tabular-nums">{l.receivedQty}</Td>
                        <Td className="text-right tabular-nums">{formatMoney(l.unitCostMinor)}</Td>
                        <Td className="text-right tabular-nums">{formatMoney(l.valueMinor)}</Td>
                        <Td className="text-right tabular-nums">{formatMoney(l.allocatedMinor)}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              ) : null}
              {shipment.landedAppliedAt ? null : (
                <div className="space-y-3 border-t border-border p-5">
                  {landed.blocked ? <Alert tone="info">{landed.blocked}</Alert> : null}
                  {!landed.blocked && !landed.fullyReceived ? <Alert tone="warning">The purchase order is not fully received. Units received later will not get a share: wait for them if they are still coming.</Alert> : null}
                  {manage && !landed.blocked ? (
                    <RecordForm
                      action={applyLandedCostAction}
                      idPrefix="apply-landed"
                      submitLabel="Apply landed cost"
                      pendingLabel="Applying…"
                      confirm={`This adds ${formatMoney(landed.totalMinor)} to the average cost of received units still on hand. The share of units already sold is not added. It can be done once and cannot be undone here.`}
                      fields={[hiddenId, { kind: "hidden", name: "confirmedTotalMinor", value: String(landed.totalMinor) }]}
                    />
                  ) : null}
                </div>
              )}
            </Card>
          ) : null}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Details</CardTitle></CardHeader>
            <div className="px-5 pb-5">
              <dl className="space-y-2 text-sm">
                <div><dt className="text-muted-foreground">Goods value</dt><dd className="tabular-nums">{formatMoney(shipment.goodsValueMinor, shipment.currency)}{shipment.currency !== "BDT" && shipment.goodsValueBdtMinor !== null ? ` (${formatMoney(shipment.goodsValueBdtMinor)})` : ""}</dd></div>
                <div><dt className="text-muted-foreground">Exchange rate</dt><dd className="tabular-nums">{shipment.currency === "BDT" ? "Not needed" : shipment.fxRate ? `${shipment.fxRate} BDT per ${shipment.currency}` : "Not entered"}</dd></div>
                {shipment.direction === "IMPORT" ? <div><dt className="text-muted-foreground">Purchase order</dt><dd>{shipment.purchaseOrder ? (can(actor, "purchasing.view") ? <Link href={`/admin/purchasing/${shipment.purchaseOrder.id}`} className="hover:underline">{shipment.purchaseOrder.number}</Link> : shipment.purchaseOrder.number) : "Not linked"}</dd></div> : null}
                <div><dt className="text-muted-foreground">Expected</dt><dd>{shipment.expectedOn ? formatDate(shipment.expectedOn) : "—"}</dd></div>
                {shipment.note ? <div><dt className="text-muted-foreground">Note</dt><dd className="whitespace-pre-line">{shipment.note}</dd></div> : null}
              </dl>
              {editable ? <RecordForm action={updateShipmentAction} idPrefix="shipment" collapsedLabel="Edit details" submitLabel="Save shipment" className="mt-4" fields={shipmentFields({ shipment, ...options })} /> : null}
            </div>
          </Card>
          <Link href="/admin/import-export" className="block text-sm text-muted-foreground hover:underline">← All shipments</Link>
        </div>
      </div>
    </>
  );
}

export default function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <ShipmentDetail params={params} />
    </Suspense>
  );
}
