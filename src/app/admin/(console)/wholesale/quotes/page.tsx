import { Download, Plus } from "lucide-react";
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
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { quoteWriter } from "@/modules/distribution/rep-scope";
import { getQuoteAccountName, listQuotes } from "@/modules/wholesale/quote.service";
import { QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";
import { Pager } from "../../pager";
import { WholesaleNav } from "../wholesale-nav";

export const metadata: Metadata = { title: "Quotes" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Quotes({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const sp = await searchParams;
  const filters = { q: first(sp.q), status: first(sp.status), accountId: first(sp.account), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, writer, accountName] = await Promise.all([listQuotes(actor, filters), quoteWriter(actor), filters.accountId ? getQuoteAccountName(actor, filters.accountId) : null]);
  const params = { q: filters.q, status: filters.status, account: filters.accountId };
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  return (
    <>
      <AdminPageHeader
        title="Quotes"
        description="Wholesale quotes, from request or draft to order. Nothing is emailed: staff share the quote and record the answer."
        actions={
          <>
            <WholesaleNav current="quotes" />
            {writer && !writer.all ? <Link href="/admin/sales-reps/me" className={buttonVariants({ variant: "outline" })}>My work</Link> : null}
            {can(actor, "reports.export") ? <a href={`/admin/wholesale/quotes/export${query ? `?${query}` : ""}`} className={buttonVariants({ variant: "outline" })} download><Download /> Download CSV</a> : null}
            {writer ? <Link href={`/admin/wholesale/quotes/new${filters.accountId ? `?account=${encodeURIComponent(filters.accountId)}` : ""}`} className={buttonVariants()}><Plus /> New quote</Link> : null}
          </>
        }
      />
      {accountName ? <p className="mb-4 text-sm">Quotes of <Link href={`/admin/wholesale/accounts/${filters.accountId}`} className="font-medium underline">{accountName}</Link>. <Link href="/admin/wholesale/quotes" className="underline">Show all quotes</Link></p> : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Search quotes">
          {filters.accountId ? <input type="hidden" name="account" value={filters.accountId} /> : null}
          <label htmlFor="q-q" className="sr-only">Search</label>
          <Input id="q-q" name="q" defaultValue={filters.q ?? ""} placeholder="Quote number or company" className="h-9 w-64" />
          <label htmlFor="q-status" className="sr-only">Status</label>
          <Select id="q-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-44">
            <option value="">All statuses</option>
            {Object.entries(QUOTE_STATUS_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={query ? "No quotes match" : "No quotes yet"} description={query ? "Try other filters." : writer ? "Create a quote to start." : undefined} className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Quote</Th><Th>Account</Th><Th>Status</Th><Th>Sales rep</Th><Th>Valid until</Th><Th className="text-right">Total</Th></tr></THead>
            <TBody>
              {r.rows.map((quote) => (
                <Tr key={quote.id}>
                  <Td><Link href={`/admin/wholesale/quotes/${quote.id}`} className="font-mono font-medium hover:underline">{quote.number}</Link><p className="text-xs text-muted-foreground">{formatDate(quote.createdAt)}</p></Td>
                  <Td>{quote.account.companyName}</Td>
                  <Td><span className="flex flex-wrap gap-1"><Badge tone={QUOTE_STATUS_TONE[quote.status]}>{QUOTE_STATUS_LABEL[quote.status]}</Badge>{quote.past ? <Badge tone="warning">Past its date</Badge> : null}</span></Td>
                  <Td>{quote.salesRep?.user.name ?? "—"}</Td>
                  <Td className="text-muted-foreground">{quote.validUntil ? formatDate(quote.validUntil) : "—"}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(quote.totalMinor, quote.currency)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={params} basePath="/admin/wholesale/quotes" />
      </Card>
    </>
  );
}

export default function QuotesPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Quotes searchParams={searchParams} />
    </Suspense>
  );
}
