import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Label, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { listAccounts } from "@/modules/accounting/account.service";
import { listEntries } from "@/modules/accounting/journal.service";
import { LEDGER_SOURCE_LABEL, SOURCE_LABEL, SOURCE_TYPES } from "@/modules/accounting/posting-rules";
import { ledgerMoney } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { Pager } from "../../pager";
import { AccountsHeader, first, type SearchParams } from "../shared";

export const metadata: Metadata = { title: "Journal" };

async function Journal({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const sp = await searchParams;
  const params = { q: first(sp.q), status: first(sp.status), source: first(sp.source), account: first(sp.account), from: first(sp.from), to: first(sp.to) };
  const [r, accounts] = await Promise.all([listEntries(actor, { ...params, accountId: params.account, page: Number(first(sp.page) ?? 1) || 1 }), listAccounts(actor)]);
  const filtered = Object.values(params).some(Boolean);
  return (
    <>
      <AccountsHeader
        active="journal"
        title="Journal"
        description="Drafts can be edited. Posted entries never change; corrections are reversals."
        actions={can(actor, "accounting.manage") ? <Link href="/admin/accounts/journal/new" className={buttonVariants()}><Plus /> New entry</Link> : null}
      />
      {first(sp.deleted) ? <Alert tone="success" className="mb-4">Draft deleted.</Alert> : null}
      <Card className="mb-4 p-4">
        <form role="search" aria-label="Filter journal entries" className="grid gap-3 sm:grid-cols-3 xl:grid-cols-7 xl:items-end">
          <div className="space-y-1"><Label htmlFor="j-q">Number or text</Label><Input id="j-q" name="q" defaultValue={params.q ?? ""} className="h-9" /></div>
          <div className="space-y-1">
            <Label htmlFor="j-status">Status</Label>
            <Select id="j-status" name="status" defaultValue={params.status ?? ""} className="h-9">
              <option value="">All</option>
              <option value="DRAFT">Draft</option>
              <option value="POSTED">Posted</option>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="j-source">Source</Label>
            <Select id="j-source" name="source" defaultValue={params.source ?? ""} className="h-9">
              <option value="">All</option>
              <option value="manual">Manual and reversals</option>
              {SOURCE_TYPES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
              {Object.entries(LEDGER_SOURCE_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="j-account">Account</Label>
            <Select id="j-account" name="account" defaultValue={params.account ?? ""} className="h-9">
              <option value="">All</option>
              {accounts.map(({ account: a }) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </Select>
          </div>
          <div className="space-y-1"><Label htmlFor="j-from">From</Label><Input id="j-from" type="date" name="from" defaultValue={params.from ?? ""} className="h-9" /></div>
          <div className="space-y-1"><Label htmlFor="j-to">To</Label><Input id="j-to" type="date" name="to" defaultValue={params.to ?? ""} className="h-9" /></div>
          <Button type="submit" variant="outline" className="h-9">Filter</Button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filtered ? "No entries match" : "No journal entries yet"} className="border-0" description={filtered ? <Link href="/admin/accounts/journal" className="underline">Clear the filters</Link> : "Create an entry, or post documents from automatic posting."} />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Date</Th><Th>Description</Th><Th>Source</Th><Th>Status</Th><Th className="text-right">Amount</Th></tr></THead>
            <TBody>
              {r.rows.map((e) => (
                <Tr key={e.id}>
                  <Td><Link href={`/admin/accounts/journal/${e.id}`} className="font-mono font-medium hover:underline">{e.number}</Link></Td>
                  <Td className="whitespace-nowrap">{formatDate(e.entryDate)}</Td>
                  <Td className="min-w-56">{e.memo}</Td>
                  <Td>{e.sourceLabel}</Td>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={e.status === "POSTED" ? "success" : "info"}>{e.status === "POSTED" ? "Posted" : "Draft"}</Badge>
                      {e.reversedBy ? <Badge tone="warning">Reversed by {e.reversedBy.number}</Badge> : null}
                      {e.reversalOf ? <Badge>Reverses {e.reversalOf.number}</Badge> : null}
                    </span>
                  </Td>
                  <Td className="text-right tabular-nums">{ledgerMoney(e.totalMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={params} basePath="/admin/accounts/journal" />
      </Card>
    </>
  );
}

export default function JournalPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Journal searchParams={searchParams} />
    </Suspense>
  );
}
