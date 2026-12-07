import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listShifts } from "@/modules/pos/shift.service";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "POS shifts" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Shifts({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("pos");
  if (!can(actor, "pos.sell")) return <AccessDenied permission="pos.sell" />;
  const sp = await searchParams;
  const status = first(sp.status);
  const r = await listShifts(actor, { status, page: Number(first(sp.page) ?? 1) || 1 });
  return (
    <>
      <AdminPageHeader title="POS shifts" description={can(actor, "pos.manage") ? "Every shift of your locations." : "Your shifts."} actions={<><Link href="/admin/pos/receipts" className={buttonVariants({ variant: "outline" })}>Receipts</Link><Link href="/admin/pos" className={buttonVariants({ variant: "outline" })}>Open POS</Link></>} />
      <form className="mb-4 flex gap-2" aria-label="Filter shifts">
        <Select name="status" aria-label="Status" defaultValue={status ?? ""} className="w-40">
          <option value="">All shifts</option>
          <option value="OPEN">Open</option>
          <option value="CLOSED">Closed</option>
        </Select>
        <Button type="submit" variant="outline">Filter</Button>
      </form>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No shifts found" className="border-0" description="A shift starts when a cashier opens a register." />
        ) : (
          <Table>
            <THead><tr><Th>Shift</Th><Th>Register</Th><Th>Cashier</Th><Th>Opened</Th><Th>Status</Th><Th className="text-right">Sales</Th><Th className="text-right">Cash difference</Th></tr></THead>
            <TBody>
              {r.rows.map((s) => (
                <Tr key={s.id}>
                  <Td><Link href={`/admin/pos/shifts/${s.id}`} className="font-mono font-medium hover:underline">{s.number}</Link></Td>
                  <Td>{s.register.location.name}<p className="text-xs text-muted-foreground">{s.register.name}</p></Td>
                  <Td>{s.cashierName}</Td>
                  <Td className="text-muted-foreground">{formatDateTime(s.openedAt)}</Td>
                  <Td><Badge tone={s.status === "OPEN" ? "info" : "neutral"}>{s.status === "OPEN" ? "Open" : "Closed"}</Badge></Td>
                  <Td className="text-right tabular-nums">{s._count.posSales}</Td>
                  <Td className="text-right tabular-nums">{s.differenceMinor === null ? "—" : <span className={s.differenceMinor ? "font-medium text-danger" : undefined}>{formatMoney(s.differenceMinor)}</span>}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status }} basePath="/admin/pos/shifts" />
      </Card>
    </>
  );
}

export default function ShiftsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Shifts searchParams={searchParams} />
    </Suspense>
  );
}
