import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { LC_STATUS, nextLcStatuses } from "@/modules/trade/rules";
import { listLcs, listShipmentOptions } from "@/modules/trade/trade.service";
import { moveLcAction, saveLcAction } from "../actions";
import { lcFields } from "../trade-fields";

export const metadata: Metadata = { title: "LC references" };

async function Lcs() {
  const actor = await requireModule("import-export");
  if (!can(actor, "trade.view")) return <AccessDenied permission="trade.view" />;
  const manage = can(actor, "trade.manage");
  const [lcs, shipments] = await Promise.all([listLcs(actor), manage ? listShipmentOptions(actor) : []]);
  return (
    <>
      <AdminPageHeader title="LC references" description="References to letters of credit held at your bank. Changing a status here tells the bank nothing." />
      {manage ? (
        <Card className="mb-6 max-w-3xl">
          <CardHeader><CardTitle>New LC reference</CardTitle></CardHeader>
          <div className="px-5 pb-5"><RecordForm action={saveLcAction} idPrefix="lc-new" columns={2} collapsedLabel="Add LC reference" submitLabel="Add LC reference" fields={lcFields({ shipments })} /></div>
        </Card>
      ) : null}
      <Card>
        {lcs.length === 0 ? (
          <EmptyState title="No LC references" description="Add one to follow its expiry date." className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>LC number</Th><Th>Bank</Th><Th>Shipment</Th><Th className="text-right">Amount</Th><Th>Issued</Th><Th>Expires</Th><Th>Status</Th>{manage ? <Th>Change</Th> : null}</tr></THead>
            <TBody>
              {lcs.map((l) => {
                const moves = nextLcStatuses(l.status);
                return (
                  <Tr key={l.id}>
                    <Td className="font-medium">{l.lcNumber}{l.note ? <p className="text-xs font-normal text-muted-foreground">{l.note}</p> : null}</Td>
                    <Td>{l.bankName}</Td>
                    <Td>{l.shipment ? <Link href={`/admin/import-export/${l.shipment.id}`} className="hover:underline">{l.shipment.number}</Link> : "—"}</Td>
                    <Td className="text-right tabular-nums">{formatMoney(l.amountMinor, l.currency)}</Td>
                    <Td className="whitespace-nowrap">{l.issuedOn ? formatDate(l.issuedOn) : "—"}</Td>
                    <Td className="whitespace-nowrap">{l.expiresOn ? formatDate(l.expiresOn) : "—"} {l.expiry ? <Badge tone={l.expiry === "expired" ? "danger" : "warning"}>{l.expiry === "expired" ? "Expired" : "Expires soon"}</Badge> : null}</Td>
                    <Td><Badge tone={LC_STATUS[l.status].tone}>{LC_STATUS[l.status].label}</Badge></Td>
                    {manage ? (
                      <Td>
                        {moves.length ? (
                          <div className="space-y-2">
                            <RecordForm action={saveLcAction} idPrefix={`lc-${l.id}`} collapsedLabel="Edit" submitLabel="Save LC reference" fields={lcFields({ lc: l, shipments })} />
                            <RecordForm
                              action={moveLcAction}
                              idPrefix={`lc-move-${l.id}`}
                              collapsedLabel="Change status"
                              submitLabel="Save status"
                              confirm="Closed and cancelled are final."
                              fields={[{ kind: "hidden", name: "lcId", value: l.id }, { kind: "select", name: "to", label: "Status", required: true, options: [{ value: "", label: "Choose…" }, ...moves.map((m) => ({ value: m, label: LC_STATUS[m].label }))] }]}
                            />
                          </div>
                        ) : null}
                      </Td>
                    ) : null}
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      <Link href="/admin/import-export" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← All shipments</Link>
    </>
  );
}

export default function LcPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Lcs />
    </Suspense>
  );
}
