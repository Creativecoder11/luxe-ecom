import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { TRANSFER_STATUS_LABEL, TRANSFER_STATUS_TONE } from "@/modules/inventory/transfer-rules";
import { getTransfer } from "@/modules/inventory/transfer.service";
import { CancelTransferForm, DispatchTransferForm, ReceiveTransferForm } from "../transfer-forms";

export const metadata: Metadata = { title: "Transfer" };

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function TransferDetail({ params, searchParams }: Props) {
  const [{ id }, sp, actor] = await Promise.all([params, searchParams, requireModule("transfers")]);
  if (!can(actor, "inventory.transfer")) return <AccessDenied permission="inventory.transfer" />;
  const t = await getTransfer(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const units = t.items.reduce((n, i) => n + i.quantity, 0);
  const received = t.status === "RECEIVED";
  const formItem = (i: (typeof t.items)[number]) => ({
    id: i.id,
    label: i.label,
    sku: i.sku,
    quantity: i.quantity,
    records: i.records.map((r) => ({ id: r.id, serialNo: r.serialNo, batchNo: r.batchNo, lotNo: r.lotNo, expiryDate: r.expiryDate, quantity: r.quantity })),
  });
  return (
    <>
      <AdminPageHeader
        title={t.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={TRANSFER_STATUS_TONE[t.status]}>{TRANSFER_STATUS_LABEL[t.status]}</Badge> {t.fromWarehouse.name} → {t.toWarehouse.name}</span>}
      />
      {sp.created && t.status === "DRAFT" ? <Alert tone="success" className="mb-4">Draft created. Dispatch it when the units leave the source.</Alert> : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <Card>
          <Table>
            <THead>
              <tr>
                <Th>Item</Th>
                <Th className="text-right">Sent</Th>
                {received ? <><Th className="text-right">Received</Th><Th className="text-right">Returned</Th><Th className="text-right">Lost</Th></> : null}
              </tr>
            </THead>
            <TBody>
              {t.items.map((i) => (
                <Tr key={i.id}>
                  <Td><p>{i.label}</p><p className="font-mono text-xs text-muted-foreground">{i.sku}</p></Td>
                  <Td className="text-right tabular-nums">{i.quantity}</Td>
                  {received ? (
                    <>
                      <Td className="text-right tabular-nums">{i.receivedQty}</Td>
                      <Td className="text-right tabular-nums">{i.returnedQty || "—"}</Td>
                      <Td className="text-right tabular-nums">{i.lostQty ? <span className="font-medium text-danger">{i.lostQty}</span> : "—"}</Td>
                    </>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
          <div className="space-y-1 border-t border-border p-5 text-sm text-muted-foreground">
            <p>Created {formatDateTime(t.createdAt)}{t.createdByName ? ` by ${t.createdByName}` : ""}</p>
            {t.dispatchedAt ? <p>Dispatched {formatDateTime(t.dispatchedAt)}{t.dispatchedByName ? ` by ${t.dispatchedByName}` : ""}</p> : null}
            {t.receivedAt ? <p>Received {formatDateTime(t.receivedAt)}{t.receivedByName ? ` by ${t.receivedByName}` : ""}</p> : null}
            {t.note ? <p className="whitespace-pre-line">Note: {t.note}</p> : null}
          </div>
        </Card>
        <div className="space-y-6">
          {t.status === "DRAFT" ? (
            <Card className="space-y-3 p-5">
              {t.sourceAllowed ? (
                <>
                  <DispatchTransferForm transferId={t.id} summary={`Send ${units} unit(s) from ${t.fromWarehouse.name} to ${t.toWarehouse.name}?`} tracked={t.items.filter((i) => i.tracked).map(formItem)} canRecord={can(actor, "inventory.adjust")} />
                  <CancelTransferForm transferId={t.id} />
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Staff of {t.fromWarehouse.name} dispatch this transfer.</p>
              )}
            </Card>
          ) : null}
          {t.status === "IN_TRANSIT" ? (
            <Card>
              <CardHeader><CardTitle>Receive at {t.toWarehouse.name}</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                {t.destinationAllowed ? (
                  <ReceiveTransferForm transferId={t.id} sourceName={t.fromWarehouse.name} canReturn={t.sourceAllowed} items={t.items.map(formItem)} />
                ) : (
                  <p className="text-sm text-muted-foreground">Staff of {t.toWarehouse.name} receive this transfer.</p>
                )}
              </div>
            </Card>
          ) : null}
          <Link href="/admin/inventory/transfers" className="text-sm text-muted-foreground hover:underline">← All transfers</Link>
        </div>
      </div>
    </>
  );
}

export default function TransferPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <TransferDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
