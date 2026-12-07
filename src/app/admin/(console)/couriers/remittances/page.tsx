import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { isAssignedOnly } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { listBookableProviders } from "@/modules/shipments/providers";
import { REMITTANCE_STATUS_LABEL, REMITTANCE_STATUS_TONE } from "@/modules/shipments/remittance-rules";
import { codAwaitingRemittance, listRemittances } from "@/modules/shipments/remittance.service";
import { ScopeHidden } from "../../finance/finance-shell";
import { Pager } from "../../pager";
import { NewRemittanceForm } from "../remittance-forms";

export const metadata: Metadata = { title: "COD remittances" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const businessToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

async function Remittances({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "couriers.reconcile")) return <AccessDenied permission="couriers.reconcile" />;
  if (await isAssignedOnly(actor)) return <><AdminPageHeader title="COD remittances" /><ScopeHidden /></>;
  const filters = { status: first(sp.status), provider: first(sp.provider), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, awaiting, providers] = await Promise.all([listRemittances(actor, filters), codAwaitingRemittance(actor), listBookableProviders(actor)]);
  const owed = awaiting.couriers.reduce((n, c) => n + c.expectedMinor, 0);
  return (
    <>
      <AdminPageHeader
        title="COD remittances"
        description={`${formatMoney(owed)} expected from couriers for delivered COD parcels not yet remitted. Enter each courier statement, compare it with what we expect, then reconcile.`}
        actions={<Link href="/admin/couriers" className={buttonVariants({ variant: "outline", size: "sm" })}>All shipments</Link>}
      />
      {awaiting.unpaidDelivered ? (
        <Alert tone="warning" className="mb-4">
          {awaiting.unpaidDelivered} delivered COD parcel(s) have a payment still marked &ldquo;not yet paid&rdquo; (recorded before courier tracking existed). They cannot be remitted until collection is checked on each order; nothing is changed automatically.
        </Alert>
      ) : null}
      <Card className="mb-6">
        <CardHeader><CardTitle>Awaiting remittance by courier</CardTitle></CardHeader>
        {awaiting.couriers.length === 0 ? (
          <EmptyState title="Nothing awaiting remittance" description="Delivered COD parcels appear here until a courier statement settles them." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Courier</Th><Th>Parcels</Th><Th>Expected COD</Th></tr></THead>
            <TBody>
              {awaiting.couriers.map((c) => (
                <Tr key={c.providerId}><Td>{c.name}</Td><Td className="tabular-nums">{c.parcels}</Td><Td className="tabular-nums">{formatMoney(c.expectedMinor)}</Td></Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <Card className="mb-6">
        <CardHeader><CardTitle>New courier statement</CardTitle></CardHeader>
        <div className="px-5 pb-5"><NewRemittanceForm providers={providers} today={businessToday()} /></div>
      </Card>
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter remittances">
          <label htmlFor="rem-status" className="sr-only">Status</label>
          <Select id="rem-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-60">
            <option value="">All statuses</option>
            {Object.entries(REMITTANCE_STATUS_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
          <label htmlFor="rem-courier" className="sr-only">Courier</label>
          <Select id="rem-courier" name="provider" defaultValue={filters.provider ?? ""} className="h-9 w-48">
            <option value="">All couriers</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No statements yet" description="Start with a courier statement above." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Courier</Th><Th>Statement</Th><Th>Parcels</Th><Th>Expected</Th><Th>Received</Th><Th>Charges</Th><Th>Difference</Th><Th>Status</Th></tr></THead>
            <TBody>
              {r.rows.map((x) => (
                <Tr key={x.id}>
                  <Td><Link href={`/admin/couriers/remittances/${x.id}`} className="font-medium hover:underline">{x.number}</Link></Td>
                  <Td>{x.provider.name}</Td>
                  <Td><p>{x.statementRef}</p><p className="text-xs text-muted-foreground">{formatDate(x.statementDate)}</p></Td>
                  <Td className="tabular-nums">{x._count.items}</Td>
                  <Td className="tabular-nums">{formatMoney(x.expectedMinor, x.currency)}</Td>
                  <Td className="tabular-nums">{formatMoney(x.receivedMinor, x.currency)}</Td>
                  <Td className="tabular-nums">{formatMoney(x.chargesMinor, x.currency)}</Td>
                  <Td className={x.differenceMinor === 0 ? "tabular-nums" : "tabular-nums text-danger"}>{formatMoney(x.differenceMinor, x.currency)}</Td>
                  <Td><Badge tone={REMITTANCE_STATUS_TONE[x.status]}>{REMITTANCE_STATUS_LABEL[x.status]}</Badge></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status: filters.status, provider: filters.provider }} basePath="/admin/couriers/remittances" />
      </Card>
    </>
  );
}

export default function RemittancesPage({ searchParams }: PageProps<"/admin/couriers/remittances">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Remittances searchParams={searchParams} />
    </Suspense>
  );
}
