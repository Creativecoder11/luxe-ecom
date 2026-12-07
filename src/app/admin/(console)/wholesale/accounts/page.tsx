import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listAccounts } from "@/modules/wholesale/account.service";
import { ACCOUNT_STATUS_LABEL, ACCOUNT_STATUS_TONE, formatBig } from "@/modules/wholesale/rules";
import { Pager } from "../../pager";
import { WholesaleNav } from "../wholesale-nav";

export const metadata: Metadata = { title: "Wholesale accounts" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Accounts({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const sp = await searchParams;
  const filters = { q: first(sp.q), status: first(sp.status), page: Number(first(sp.page) ?? 1) || 1 };
  const r = await listAccounts(actor, filters);
  return (
    <>
      <AdminPageHeader
        title="Wholesale accounts"
        description={`${r.total} account${r.total === 1 ? "" : "s"}. One per customer.`}
        actions={<><WholesaleNav current="accounts" />{can(actor, "wholesale.manage") ? <Link href="/admin/wholesale/accounts/new" className={buttonVariants()}><Plus /> New account</Link> : null}</>}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Search accounts">
          <label htmlFor="wa-q" className="sr-only">Search</label>
          <Input id="wa-q" name="q" defaultValue={filters.q ?? ""} placeholder="Company, customer or dealer code" className="h-9 w-64" />
          <label htmlFor="wa-status" className="sr-only">Status</label>
          <Select id="wa-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-40">
            <option value="">All statuses</option>
            {Object.entries(ACCOUNT_STATUS_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.q || filters.status ? "No accounts match" : "No wholesale accounts yet"} description="Open an account for an existing customer." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Account</Th><Th>Status</Th><Th>Price list</Th><Th className="text-right">Balance</Th><Th className="text-right">Credit limit</Th><Th className="text-right">Terms</Th></tr></THead>
            <TBody>
              {r.rows.map((a) => (
                <Tr key={a.id}>
                  <Td>
                    <Link href={`/admin/wholesale/accounts/${a.id}`} className="font-medium hover:underline">{a.companyName}</Link>
                    <p className="text-xs text-muted-foreground">{a.customer.name}{a.dealer ? ` · dealer ${a.dealer.code}` : ""}</p>
                  </Td>
                  <Td><Badge tone={ACCOUNT_STATUS_TONE[a.status]}>{ACCOUNT_STATUS_LABEL[a.status]}</Badge></Td>
                  <Td>{a.priceList?.name ?? <span className="text-muted-foreground">Retail prices</span>}</Td>
                  <Td className="text-right tabular-nums">{formatBig(a.balanceMinor, a.currency)}</Td>
                  <Td className="text-right tabular-nums">{formatBig(a.creditLimitMinor, a.currency)}</Td>
                  <Td className="text-right tabular-nums">{a.paymentTermsDays} days</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ q: filters.q, status: filters.status }} basePath="/admin/wholesale/accounts" />
      </Card>
    </>
  );
}

export default function AccountsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Accounts searchParams={searchParams} />
    </Suspense>
  );
}
