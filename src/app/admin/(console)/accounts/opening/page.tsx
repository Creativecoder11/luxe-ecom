import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button } from "@/components/ui/button";
import { Alert, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Label } from "@/components/ui/form-controls";
import { formatDate, formatDateTime } from "@/lib/format";
import { openingOverview } from "@/modules/accounting/opening.service";
import { ACCOUNT_TYPE_LABEL, isDebitNormal, ledgerMoney } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { AccountsHeader, first, type SearchParams } from "../shared";
import { OpeningForm } from "./opening-form";

export const metadata: Metadata = { title: "Opening balances" };

async function Opening({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const o = await openingOverview(actor, first((await searchParams).date));
  const header = <AccountsHeader active="opening" title="Opening balances" description="Posted once, when the ledger starts. Balances then carry forward from year to year by themselves: no new opening entry is needed." />;
  if (o.state === "posted") {
    return (
      <>
        {header}
        <Card className="p-5 text-sm">
          <p>Opening balances are posted for {formatDate(`${o.entry.dateKey}T00:00:00Z`)} with <Link href={`/admin/accounts/journal/${o.entry.id}`} className="font-mono underline">{o.entry.number}</Link>{o.entry.postedAt ? `, ${formatDateTime(o.entry.postedAt)}` : ""}.</p>
          <p className="mt-2 text-muted-foreground">Documents dated before that day are part of these balances, so automatic posting leaves them out. Correct a figure with a journal entry.</p>
        </Card>
      </>
    );
  }
  const post = can(actor, "accounting.post") && can(actor, "accounting.manage");
  return (
    <>
      {header}
      <Card className="mb-6 p-4">
        <form aria-label="Choose the opening date" className="flex flex-wrap items-end gap-3">
          <div className="space-y-1"><Label htmlFor="op-date">Opening date</Label><Input id="op-date" type="date" name="date" max={o.today} defaultValue={o.date} className="h-9" /></div>
          <Button type="submit" variant="outline" className="h-9">Show figures</Button>
          <p className="w-full text-xs text-muted-foreground">Balances are as of the start of this day. Documents of this day and later are posted as usual; earlier ones are never posted.</p>
        </form>
      </Card>
      {o.blocked ? <Alert tone="warning" className="mb-6">{o.blocked}</Alert> : null}
      {o.date !== o.today ? <Alert tone="info" className="mb-6">Inventory cost and COD statuses exist in the records only as they are now. To use them, the opening date must be today. For an earlier date, type your own count.</Alert> : null}
      <Card className="mb-6">
        <CardHeader><CardTitle>Figures from the records</CardTitle></CardHeader>
        <dl className="grid gap-5 px-5 pb-5 text-sm sm:grid-cols-2">
          {o.figures.map((f) => (
            <div key={f.key}>
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd>
                <p className="font-medium tabular-nums">{f.amountMinor === null ? "Not available" : ledgerMoney(f.amountMinor)}</p>
                <p className="text-xs text-muted-foreground">{f.source}</p>
                {f.notes.map((n) => <p key={n} className="text-xs text-muted-foreground">{n}</p>)}
                {f.accountId ? null : <p className="text-xs text-warning">No account is chosen for &quot;{f.account}&quot; in the posting rules, so this figure is not filled in below.</p>}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      <Alert tone="info" className="mb-6">
        Leave money already received for orders delivered after this date out of cash, bank and gateway balances: automatic posting records it with the sale. Include refunds owed, VAT owed, supplier advances and loans where they apply; the records do not give those figures.
      </Alert>
      {o.rows.length === 0 ? (
        <EmptyState title="No accounts yet" description="Create the chart of accounts first." action={<Link href="/admin/accounts" className="text-sm underline">Open accounting</Link>} />
      ) : (
        <OpeningForm
          key={o.date}
          date={o.date}
          equityAccount={o.equityAccount ?? "Opening balance equity (not chosen)"}
          needsOwnFigures={o.date !== o.today && o.rows.some((r) => r.currentOnly)}
          canPost={post && !o.blocked}
          rows={o.rows.map((r) => ({ accountId: r.accountId, label: r.label, typeLabel: ACCOUNT_TYPE_LABEL[r.type], debitNormal: isDebitNormal(r.type), proposed: r.proposed, source: r.source }))}
        />
      )}
    </>
  );
}

export default function OpeningPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Opening searchParams={searchParams} />
    </Suspense>
  );
}
