import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { listGatewayPayments, listGatewayStates } from "@/modules/payments/gateway-admin.service";
import { PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE } from "@/modules/shipments/labels";
import { Pager } from "../../pager";
import { RecheckForm, ResolveRefundForm, SendRefundForm } from "./gateway-forms";

export const metadata: Metadata = { title: "Online payments" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

const VIEWS = [
  ["", "All payments"],
  ["open", "Not finished"],
  ["paid", "Paid"],
  ["mismatch", "Mismatches"],
  ["refund", "Refund needed"],
] as const;

const KIND_LABEL: Record<string, string> = { INITIATE: "Started", CALLBACK: "Notified", VERIFY: "Verified", REFUND: "Refund", RECONCILE: "Recorded by staff" };
const STATUS_LABEL: Record<string, string> = { PENDING: "pending", SUCCEEDED: "succeeded", FAILED: "failed" };
const FLAG_LABEL = { REFUND_NEEDED: "Refund needed", MISMATCH: "Mismatch", RISK: "Risk" } as const;
const FLAG_TONE = { REFUND_NEEDED: "warning", MISMATCH: "danger", RISK: "warning" } as const;

async function GatewayPayments({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "payments.reconcile")) return <AccessDenied permission="payments.reconcile" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Online payments" />;
  const filters = { view: first(sp.view), q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, gateways] = await Promise.all([listGatewayPayments(actor, filters), listGatewayStates(actor)]);
  const refund = can(actor, "payments.refund");
  const nameOf = (code: string | null) => gateways.find((g) => g.code === code)?.name ?? code ?? "—";
  /** Why the gateway cannot be asked now, or null. */
  const blocked = (code: string | null) => {
    const g = gateways.find((x) => x.code === code);
    return g?.connected ? null : `${g?.name ?? "The gateway"} is not connected.`;
  };
  return (
    <>
      <AdminPageHeader
        title="Online payments"
        description="Every online payment attempt and what the gateway itself confirmed. A payment counts only after that confirmation; refunds are never automatic."
        actions={<Link href="/admin/payments" className={buttonVariants({ variant: "outline", size: "sm" })}>All payments</Link>}
      />
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Gateways</CardTitle>
          <CardDescription>
            Orders are paid by cash on delivery while none is connected.
            {can(actor, "settings.view") ? <> <Link href="/admin/settings/integrations" className="underline">Open integrations</Link></> : null}
          </CardDescription>
        </CardHeader>
        <ul className="divide-y divide-border border-t border-border text-sm">
          {gateways.map((g) => (
            <li key={g.code} className="space-y-1 px-5 py-3">
              <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{g.name}</span><Badge tone={PROVIDER_STATUS_TONE[g.status]}>{PROVIDER_STATUS_LABEL[g.status]}</Badge></p>
              {g.reason ? <p className="text-muted-foreground">{g.reason}</p> : null}
              {g.missingEnv.length ? <p className="text-muted-foreground">Missing: <span className="font-mono text-xs break-all">{g.missingEnv.join(", ")}</span></p> : null}
              <p className="text-muted-foreground">{g.lastCheckAt ? `Last check ${formatDateTime(g.lastCheckAt)}` : "Never checked."}{g.verifiedAt ? ` · last success ${formatDateTime(g.verifiedAt)}` : ""}</p>
              {g.lastCheckError ? <p className="text-danger">{g.lastCheckError}</p> : null}
            </li>
          ))}
        </ul>
      </Card>

      {r.mismatches || r.refundNeeded ? (
        <p className="mb-4 flex flex-wrap gap-2 text-sm">
          {r.mismatches ? <Link href="/admin/payments/gateway?view=mismatch"><Badge tone="danger">{r.mismatches} mismatch(es)</Badge></Link> : null}
          {r.refundNeeded ? <Link href="/admin/payments/gateway?view=refund"><Badge tone="warning">{r.refundNeeded} refund(s) needed</Badge></Link> : null}
        </p>
      ) : null}

      {r.refunds.length ? (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Gateway refunds to pay out</CardTitle>
            <CardDescription>Requested on the order page. Each one is sent to the gateway once.</CardDescription>
          </CardHeader>
          <Table>
            <THead><tr><Th>Refund</Th><Th>Order</Th><Th className="text-right">Amount</Th><Th>Reason</Th><Th>Sent</Th>{refund ? <Th>Next step</Th> : null}</tr></THead>
            <TBody>
              {r.refunds.map((f) => (
                <Tr key={f.id}>
                  <Td className="font-medium">{f.number}</Td>
                  <Td><Link href={`/admin/orders/${f.order.id}`} className="hover:underline">{f.order.number}</Link></Td>
                  <Td className="text-right tabular-nums">{formatMoney(f.amountMinor, f.currency)}</Td>
                  <Td>{f.reason}</Td>
                  <Td className="text-muted-foreground">{f.sentAt ? formatDateTime(f.sentAt) : "—"}</Td>
                  {refund ? (
                    <Td>
                      {!f.sentAt && !f.gatewayPaid && blocked(f.provider) ? (
                        <p className="text-xs text-muted-foreground">{blocked(f.provider)} It cannot be sent now.</p>
                      ) : !f.sentAt || f.gatewayPaid ? (
                        <SendRefundForm refundId={f.id} summary={f.gatewayPaid ? `The gateway already paid ${f.number}; this only records it.` : `Refund ${formatMoney(f.amountMinor, f.currency)} for order ${f.order.number}.`} />
                      ) : (
                        <ResolveRefundForm refundId={f.id} />
                      )}
                    </Td>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      ) : null}

      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter online payments">
          <label htmlFor="gw-q" className="sr-only">Order number</label>
          <Input id="gw-q" name="q" defaultValue={filters.q ?? ""} placeholder="Order number" className="h-9 w-56" />
          <label htmlFor="gw-view" className="sr-only">Show</label>
          <Select id="gw-view" name="view" defaultValue={filters.view ?? ""} className="h-9 w-48">
            {VIEWS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>

      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No online payments" description="Payments appear here when a gateway is connected and customers use it." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Order</Th><Th>Gateway</Th><Th>Status</Th><Th className="text-right">Amount</Th><Th>Transactions</Th><Th>Check</Th></tr></THead>
            <TBody>
              {r.rows.map((p) => (
                <Tr key={p.id}>
                  <Td>
                    <Link href={`/admin/orders/${p.order.id}`} className="font-medium hover:underline">{p.order.number}</Link>
                    <p className="text-xs text-muted-foreground">{ORDER_STATUS_LABEL[p.order.status]}</p>
                  </Td>
                  <Td>{nameOf(p.provider)}</Td>
                  <Td>
                    <p>{PAYMENT_STATUS_LABEL[p.status]}</p>
                    {p.flag ? <Badge tone={FLAG_TONE[p.flag]}>{FLAG_LABEL[p.flag]}</Badge> : null}
                    {p.flagNote ? <p className="mt-1 text-xs text-muted-foreground">{p.flagNote}</p> : null}
                    {p.flag === "MISMATCH" ? <p className="mt-1 text-xs text-muted-foreground">Not marked paid. Settle it in the gateway&apos;s panel.</p> : null}
                  </Td>
                  <Td className="text-right tabular-nums">{formatMoney(p.amountMinor, p.order.currency)}</Td>
                  <Td>
                    <ul className="space-y-1 text-xs">
                      {p.transactions.map((t) => (
                        <li key={t.id}>
                          {KIND_LABEL[t.kind] ?? t.kind} · {STATUS_LABEL[t.status] ?? t.status} · {formatDateTime(t.createdAt)}
                          {t.kind === "REFUND" || t.kind === "RECONCILE" ? <span className="tabular-nums"> · {formatMoney(t.amountMinor, p.order.currency)}</span> : null}
                          {t.providerRef ? <span className="block font-mono break-all text-muted-foreground">{t.providerRef}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </Td>
                  <Td>
                    {p.status === "PAID" || p.status === "REFUNDED" ? "—" : blocked(p.provider) ? <p className="text-xs text-muted-foreground">{blocked(p.provider)} It cannot be verified now.</p> : <RecheckForm paymentId={p.id} />}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ view: filters.view, q: filters.q }} basePath="/admin/payments/gateway" />
      </Card>
    </>
  );
}

export default function GatewayPaymentsPage({ searchParams }: PageProps<"/admin/payments/gateway">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <GatewayPayments searchParams={searchParams} />
    </Suspense>
  );
}
