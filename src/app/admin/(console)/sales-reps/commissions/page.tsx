import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { KpiCard } from "@/components/admin/kpi-card";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordApprovals } from "@/modules/approvals/records.service";
import { listCommissions } from "@/modules/distribution/commission.service";
import { listRepOptions } from "@/modules/distribution/rep.service";
import { basisPointsToPercent, COMMISSION_STATUS_LABEL, COMMISSION_STATUS_TONE } from "@/modules/distribution/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { RecordApprovalState } from "../../approvals/record-approval";
import { Pager } from "../../pager";
import { accrueCommissionsAction, moveCommissionAction } from "../actions";

export const metadata: Metadata = { title: "Commissions" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Commissions({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("sales-reps");
  if (!can(actor, "distribution.view")) return <AccessDenied permission="distribution.view" />;
  const sp = await searchParams;
  const filters = { status: first(sp.status), repId: first(sp.rep), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, reps] = await Promise.all([listCommissions(actor, filters), listRepOptions(actor)]);
  const approvals = await recordApprovals(actor, "CommissionEntry", r.rows.map((e) => e.id));
  const approve = can(actor, "commissions.approve");
  const query = new URLSearchParams();
  if (filters.status) query.set("status", filters.status);
  if (filters.repId) query.set("rep", filters.repId);
  const exportHref = `/admin/sales-reps/commissions/export${query.size ? `?${query}` : ""}`;
  const hidden = (id: string, to: string) => [{ kind: "hidden" as const, name: "commissionId", value: id }, { kind: "hidden" as const, name: "to", value: to }];
  return (
    <>
      <AdminPageHeader
        title="Commissions"
        description="On delivered wholesale orders whose quote has a sales rep. Base: goods after discount, without VAT, delivery or COD fees."
        actions={<><Link href="/admin/sales-reps" className={buttonVariants({ variant: "outline" })}>Sales reps</Link>{can(actor, "reports.export") ? <a href={exportHref} className={buttonVariants({ variant: "outline" })} download><Download /> Download CSV</a> : null}{approve ? <RecordForm idPrefix="accrue" action={accrueCommissionsAction} fields={[]} submitLabel="Update commissions" pendingLabel="Updating…" /> : null}</>}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Accrued" value={formatMoney(r.totals.accruedMinor)} definition="Waiting for approval." />
        <KpiCard label="Approved" value={formatMoney(r.totals.approvedMinor)} definition="Approved, not paid yet." />
        <KpiCard label="Paid" value={formatMoney(r.totals.paidMinor)} definition="Marked paid with a reference." />
        <KpiCard label="Reversed" value={formatMoney(r.totals.reversedMinor)} definition="Order cancelled or returned. Paid amounts are to be recovered." />
      </div>
      {r.recover.count ? <Alert tone="warning" className="mb-4" title="Paid before a partial return">{r.recover.count} paid commission{r.recover.count === 1 ? " is" : "s are"} {formatMoney(r.recover.amountMinor)} too high in total. Settle it with the rep outside the system; paid entries are not changed.</Alert> : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter commissions">
          <label htmlFor="c-status" className="sr-only">Status</label>
          <Select id="c-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-40">
            <option value="">All statuses</option>
            {Object.entries(COMMISSION_STATUS_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
          {reps.length > 1 ? (
            <>
              <label htmlFor="c-rep" className="sr-only">Sales rep</label>
              <Select id="c-rep" name="rep" defaultValue={filters.repId ?? ""} className="h-9 w-52">
                <option value="">All reps</option>
                {reps.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </Select>
            </>
          ) : null}
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.status || filters.repId ? "No commissions match" : "No commissions yet"} description={approve ? "Update commissions after wholesale orders are delivered." : undefined} className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Rep</Th><Th>Order</Th><Th className="text-right">Base</Th><Th className="text-right">Rate</Th><Th className="text-right">Commission</Th><Th>Status</Th>{approvals ? <Th>Approval</Th> : null}{approve ? <Th><span className="sr-only">Change</span></Th> : null}</tr></THead>
            <TBody>
              {r.rows.map((e) => (
                <Tr key={e.id}>
                  <Td className="align-top">{e.salesRep.user.name}<p className="font-mono text-xs text-muted-foreground">{e.salesRep.code}</p></Td>
                  <Td className="align-top">
                    {can(actor, "orders.view") ? <Link href={`/admin/orders/${e.order.id}`} className="font-mono hover:underline">{e.order.number}</Link> : <span className="font-mono">{e.order.number}</span>}
                    <p className="text-xs text-muted-foreground">{ORDER_STATUS_LABEL[e.order.status]}{e.order.deliveredAt ? ` · delivered ${formatDate(e.order.deliveredAt)}` : ""}</p>
                  </Td>
                  <Td className="text-right align-top tabular-nums">{formatMoney(e.baseMinor, e.order.currency)}</Td>
                  <Td className="text-right align-top tabular-nums">{basisPointsToPercent(e.basisPoints)}%</Td>
                  <Td className="text-right align-top tabular-nums">{formatMoney(e.amountMinor, e.order.currency)}</Td>
                  <Td className="align-top">
                    <Badge tone={COMMISSION_STATUS_TONE[e.status]}>{COMMISSION_STATUS_LABEL[e.status]}</Badge>
                    {e.paidAt ? <p className="mt-1 text-xs text-muted-foreground">{e.status === "REVERSED" ? "Was paid" : "Paid"} {formatDate(e.paidAt)} · {e.paidReference}</p> : null}
                    {e.excessMinor > 0 ? (
                      <p className="mt-1 text-xs font-medium text-danger">{e.status === "PAID" ? `Partly returned after payment: recover ${formatMoney(e.excessMinor, e.order.currency)}.` : `Partly returned: update commissions to take off ${formatMoney(e.excessMinor, e.order.currency)}.`}</p>
                    ) : e.order.status === "PARTIALLY_RETURNED" && e.status !== "REVERSED" ? (
                      <p className="mt-1 text-xs text-muted-foreground">Partly returned: based on the goods kept.</p>
                    ) : null}
                  </Td>
                  {approvals ? <Td className="align-top"><RecordApprovalState approvals={approvals} type="CommissionEntry" id={e.id} ready={e.status === "ACCRUED"} /></Td> : null}
                  {approve ? (
                    <Td className="space-y-2 align-top">
                      {e.canApprove && !approvals?.blocked.has(e.id) ? <RecordForm idPrefix={`ap-${e.id}`} action={moveCommissionAction} submitLabel="Approve" variant="outline" fields={hidden(e.id, "APPROVED")} /> : null}
                      {e.canPay ? <RecordForm idPrefix={`pay-${e.id}`} action={moveCommissionAction} collapsedLabel="Mark paid" submitLabel="Mark paid" confirm="This records that the rep was paid. No money is moved." fields={[...hidden(e.id, "PAID"), { kind: "text", name: "reference", label: "Payment reference", required: true, maxLength: 120 }]} /> : null}
                      {e.canReverse ? <RecordForm idPrefix={`rev-${e.id}`} action={moveCommissionAction} collapsedLabel="Reverse" variant="danger" submitLabel="Reverse commission" confirm="A reversed commission cannot be restored." fields={[...hidden(e.id, "REVERSED"), { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 300 }]} /> : null}
                    </Td>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status: filters.status, rep: filters.repId }} basePath="/admin/sales-reps/commissions" />
      </Card>
    </>
  );
}

export default function CommissionsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Commissions searchParams={searchParams} />
    </Suspense>
  );
}
