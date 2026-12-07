import { AlarmClock, FileText, Plus, Store, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { KpiCard } from "@/components/admin/kpi-card";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getRepHome } from "@/modules/distribution/rep-home.service";
import { basisPointsToPercent, isoWeekday, WEEKDAYS } from "@/modules/distribution/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ACCOUNT_STATUS_LABEL, ACCOUNT_STATUS_TONE, formatBig, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";

export const metadata: Metadata = { title: "My sales work" };

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

async function MyWork() {
  const actor = await requireModule("sales-reps");
  if (!can(actor, "distribution.view")) return <AccessDenied permission="distribution.view" />;
  const home = await getRepHome(actor);
  if (!home) {
    return (
      <>
        <AdminPageHeader title="My work" actions={<Link href="/admin/sales-reps" className={buttonVariants({ variant: "outline" })}>Sales reps</Link>} />
        <EmptyState title="You are not set up as a sales rep" description="Ask a manager to add you on the sales reps page." />
      </>
    );
  }
  const day = WEEKDAYS.find((d) => d.value === isoWeekday(home.today))?.label ?? "";
  const openCount = home.openQuotes.length;
  return (
    <>
      <AdminPageHeader
        title="My work"
        description={`Rep ${home.rep.code} · commission ${basisPointsToPercent(home.rep.commissionBasisPoints)}%`}
        actions={
          <>
            <Link href="/admin/sales-reps/commissions" className={buttonVariants({ variant: "outline" })}>Commissions</Link>
            {home.dealersOn ? <Link href="/admin/dealers" className={buttonVariants({ variant: "outline" })}>Dealers</Link> : null}
            {home.wholesale ? <Link href="/admin/wholesale/quotes" className={buttonVariants({ variant: "outline" })}>Quotes</Link> : null}
            {home.canQuote ? <Link href="/admin/wholesale/quotes/new" className={buttonVariants()}><Plus /> New quote</Link> : null}
          </>
        }
      />
      {home.rep.isActive ? null : <Alert tone="warning" className="mb-4">Your rep record is inactive. You can look, but not create or change quotes.</Alert>}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="My dealers" icon={Store} value={String(home.dealers.length)} definition="Dealers assigned to you." />
        {home.wholesale ? <KpiCard label="Owed by my dealers" icon={Wallet} value={formatBig(home.totals.balanceMinor)} definition="Sum of balances above zero." /> : null}
        {home.wholesale ? <KpiCard label="Overdue" icon={AlarmClock} value={formatBig(home.totals.overdueMinor)} definition="Charges past their due date that payments do not cover." /> : null}
        {home.wholesale ? <KpiCard label="Open quotes" icon={FileText} value={openCount === 30 ? "30+" : String(openCount)} definition="Requested, draft, sent or accepted." /> : null}
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Routes today</CardTitle><CardDescription>{day} {formatDate(`${home.today}T12:00:00+06:00`)}, your dealers in visiting order.</CardDescription></CardHeader>
          <CardContent>
            {!home.dealersOn ? (
              <p className="text-sm text-muted-foreground">Routes belong to the dealers module, which is off.</p>
            ) : home.routes.length === 0 ? (
              <EmptyState title="No route today" description="Routes with today's weekday and you as the rep appear here." />
            ) : (
              <ul className="space-y-4">
                {home.routes.map((r) => (
                  <li key={r.id}>
                    <p className="font-medium">{r.name} <span className="font-mono text-xs text-muted-foreground">{r.code}</span></p>
                    {r.dealers.length === 0 ? (
                      <p className="text-sm text-muted-foreground">None of your dealers is on this route.</p>
                    ) : (
                      <ol className="mt-1 list-inside list-decimal space-y-1 text-sm">
                        {r.dealers.map((d) => (
                          <li key={d.id}>
                            <Link href={`/admin/dealers/${d.id}`} className="hover:underline">{d.companyName}</Link> <span className="font-mono text-xs text-muted-foreground">{d.code}</span>
                            {home.wholesale && d.overdueMinor > BigInt(0) ? <span className="ml-2 text-xs text-danger">{formatBig(d.overdueMinor, d.currency)} overdue</span> : null}
                          </li>
                        ))}
                      </ol>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {home.wholesale ? (
          <Card>
            <CardHeader>
              <CardTitle>My quotes</CardTitle>
              <CardDescription>
                {home.quoteTotals.length === 0 ? "No quotes credit you yet." : home.quoteTotals.map((q) => `${QUOTE_STATUS_LABEL[q.status]} ${q.count} (${formatMoney(q.totalMinor)})`).join(" · ")}
              </CardDescription>
            </CardHeader>
            {home.openQuotes.length === 0 ? (
              <EmptyState title="No open quotes" description="Requested, draft, sent and accepted quotes appear here." className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Quote</Th><Th>Account</Th><Th>Status</Th><Th className="text-right">Total</Th></tr></THead>
                <TBody>
                  {home.openQuotes.map((q) => (
                    <Tr key={q.id}>
                      <Td><Link href={`/admin/wholesale/quotes/${q.id}`} className="font-mono font-medium hover:underline">{q.number}</Link><p className="text-xs text-muted-foreground">{q.validUntil ? `Until ${formatDate(q.validUntil)}` : formatDate(q.createdAt)}</p></Td>
                      <Td>{q.account.companyName}</Td>
                      <Td><span className="flex flex-wrap gap-1"><Badge tone={QUOTE_STATUS_TONE[q.status]}>{QUOTE_STATUS_LABEL[q.status]}</Badge>{q.past ? <Badge tone="warning">Past its date</Badge> : null}</span></Td>
                      <Td className="text-right tabular-nums">{formatMoney(q.totalMinor, q.currency)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        ) : null}

        <Card>
          <CardHeader><CardTitle>My dealers</CardTitle></CardHeader>
          {home.dealers.length === 0 ? (
            <EmptyState title="No dealers yet" description="A manager assigns dealers to you." className="m-4" />
          ) : (
            <Table>
              <THead><tr><Th>Dealer</Th><Th>Status</Th>{home.wholesale ? <><Th className="text-right">Balance</Th><Th className="text-right">Overdue</Th><Th><span className="sr-only">Links</span></Th></> : null}</tr></THead>
              <TBody>
                {home.dealers.map((d) => (
                  <Tr key={d.id}>
                    <Td>{home.dealersOn ? <Link href={`/admin/dealers/${d.id}`} className="font-medium hover:underline">{d.companyName}</Link> : <span className="font-medium">{d.companyName}</span>}<p className="font-mono text-xs text-muted-foreground">{d.code}</p></Td>
                    <Td><span className="flex flex-wrap gap-1"><Badge tone={ACCOUNT_STATUS_TONE[d.status]}>{ACCOUNT_STATUS_LABEL[d.status]}</Badge>{d.accountStatus === "ACTIVE" ? null : <Badge tone="warning">Account {ACCOUNT_STATUS_LABEL[d.accountStatus].toLowerCase()}</Badge>}</span></Td>
                    {home.wholesale ? (
                      <>
                        <Td className="text-right tabular-nums">{formatBig(d.balanceMinor, d.currency)}</Td>
                        <Td className={d.overdueMinor > BigInt(0) ? "text-right text-danger tabular-nums" : "text-right tabular-nums"}>{formatBig(d.overdueMinor, d.currency)}</Td>
                        <Td>
                          <span className="flex flex-wrap gap-2 text-xs">
                            <Link href={`/admin/wholesale/accounts/${d.accountId}`} className="underline">Account</Link>
                            {home.canQuote && d.accountStatus === "ACTIVE" ? <Link href={`/admin/wholesale/quotes/new?account=${d.accountId}`} className="underline">New quote</Link> : null}
                          </span>
                        </Td>
                      </>
                    ) : null}
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>

        <Card>
          <CardHeader><CardTitle>My commissions</CardTitle><CardDescription>By the month they were accrued, last 12 months, in their status today.</CardDescription></CardHeader>
          <Table>
            <THead><tr><Th>Month</Th><Th className="text-right">Accrued</Th><Th className="text-right">Approved</Th><Th className="text-right">Paid</Th><Th className="text-right">Reversed</Th></tr></THead>
            <TBody>
              {home.commissions.map((m) => (
                <Tr key={m.month}>
                  <Td>{monthFormat.format(new Date(`${m.month}-01T00:00:00Z`))}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(m.accruedMinor)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(m.approvedMinor)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(m.paidMinor)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(m.reversedMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      </div>
    </>
  );
}

export default function MyWorkPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <MyWork />
    </Suspense>
  );
}
