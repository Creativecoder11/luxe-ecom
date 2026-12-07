import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Label } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate, formatDateTime } from "@/lib/format";
import { ledgerMoney } from "@/modules/accounting/rules";
import { yearEndOverview } from "@/modules/accounting/year-end.service";
import type { YearEndCheck } from "@/modules/accounting/year-end.rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { AccountsHeader, first, type SearchParams } from "../shared";
import { CloseYearForm } from "./close-year-form";

export const metadata: Metadata = { title: "Year-end closing" };

const CHECK: Record<YearEndCheck["state"], { label: string; tone: "success" | "danger" | "warning" }> = {
  ok: { label: "Ready", tone: "success" },
  failed: { label: "To do", tone: "danger" },
  acknowledge: { label: "Confirm", tone: "warning" },
};

const day = (key: string) => formatDate(`${key}T00:00:00Z`);
const resultLabel = (minor: bigint) => (minor < 0n ? "Loss" : "Profit");
const positive = (minor: bigint) => ledgerMoney(minor < 0n ? -minor : minor);

async function YearEnd({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const sp = await searchParams;
  const o = await yearEndOverview(actor, { startsOn: first(sp.from), endsOn: first(sp.to) });
  const p = o.preview;
  const close = can(actor, "accounting.close");
  const closed = o.closed.find((y) => y.number === first(sp.closed))?.number;
  return (
    <>
      <AccountsHeader active="year-end" title="Year-end closing" description="Moves the result of a fiscal year to retained earnings and closes its periods. Asset, liability and equity balances carry forward by themselves." />
      {closed ? <Alert tone="success" className="mb-4">Year closed. Closing entry <span className="font-mono">{closed}</span> is posted.</Alert> : null}
      {o.unclosed ? <Alert tone="warning" className="mb-4">Income and expense accounts hold {ledgerMoney(o.unclosed.amountMinor)} up to {day(o.unclosed.endsOn)}, inside a closed year: entries were posted there after it was closed. The next year-end closing includes it.</Alert> : null}
      {o.periods === 0 ? (
        <EmptyState title="No fiscal periods yet" description="Create the periods that make up the fiscal year first." action={<Link href="/admin/accounts/periods" className={buttonVariants({ variant: "outline", size: "sm" })}>Open fiscal periods</Link>} />
      ) : (
        <Card className="mb-6 p-4">
          <form aria-label="Choose the fiscal year" className="flex flex-wrap items-end gap-3">
            <div className="space-y-1"><Label htmlFor="ye-from">First day</Label><Input id="ye-from" type="date" name="from" defaultValue={o.chosen?.startsOn ?? ""} className="h-9" /></div>
            <div className="space-y-1"><Label htmlFor="ye-to">Last day</Label><Input id="ye-to" type="date" name="to" defaultValue={o.chosen?.endsOn ?? ""} className="h-9" /></div>
            <Button type="submit" variant="outline" className="h-9">Check the year</Button>
            <p className="w-full text-xs text-muted-foreground">The year starts with the first day of a fiscal period, ends with the last day of one, and the periods in between leave no gap. It lasts 12 months at most.</p>
          </form>
          {o.options.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No fiscal periods follow the last closed year yet. <Link href="/admin/accounts/periods" className="underline">Create them</Link> first.</p> : null}
        </Card>
      )}
      {o.error ? <Alert tone="danger" className="mb-6">{o.error}</Alert> : null}
      {p ? (
        <div className="mb-6 grid gap-6 xl:grid-cols-[1fr_24rem]">
          <div className="min-w-0 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Closing entry</CardTitle>
                <CardDescription>{resultLabel(p.resultMinor)} of {positive(p.resultMinor)} to retained earnings, dated {day(p.year.endsOn)}. Not posted yet.</CardDescription>
              </CardHeader>
              {p.lines.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted-foreground">No income or expense account has a balance.</p>
              ) : (
                <Table>
                  <THead><tr><Th>Account</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th></tr></THead>
                  <TBody>
                    {p.lines.map((l, i) => (
                      <Tr key={i}>
                        <Td>{l.account}</Td>
                        <Td className="text-right tabular-nums">{l.debitMinor > 0n ? ledgerMoney(l.debitMinor) : ""}</Td>
                        <Td className="text-right tabular-nums">{l.creditMinor > 0n ? ledgerMoney(l.creditMinor) : ""}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              )}
            </Card>
            {p.unposted.total ? (
              <Card>
                <CardHeader>
                  <CardTitle>Unposted documents ({p.unposted.total})</CardTitle>
                  <CardDescription>{p.unposted.byType.map((t) => `${t.label}: ${t.count}`).join(" · ")}</CardDescription>
                </CardHeader>
                <Table>
                  <THead><tr><Th>Date</Th><Th>Document</Th><Th>Kind</Th></tr></THead>
                  <TBody>
                    {p.unposted.listed.map((d) => (
                      <Tr key={d.key}>
                        <Td className="whitespace-nowrap">{day(d.dateKey)}</Td>
                        <Td className="min-w-48">{d.label}{d.blocked ? <p className="text-xs text-muted-foreground">{d.blocked}</p> : null}</Td>
                        <Td>{d.typeLabel}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
                <p className="p-5 text-sm text-muted-foreground">
                  {p.unposted.listed.length < p.unposted.total ? `The first ${p.unposted.listed.length} are shown. ` : null}
                  <Link href={`/admin/accounts/posting?from=${p.unposted.from}&to=${p.year.endsOn}`} className="underline">Open automatic posting</Link>
                </p>
              </Card>
            ) : null}
          </div>
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle>Checks</CardTitle></CardHeader>
              <ul className="space-y-3 px-5 pb-5 text-sm">
                {p.checks.map((c) => (
                  <li key={c.key}>
                    <p className="flex flex-wrap items-center justify-between gap-2 font-medium">{c.label} <Badge tone={CHECK[c.state].tone}>{CHECK[c.state].label}</Badge></p>
                    <p className="text-muted-foreground">{c.detail}</p>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader><CardTitle>Periods of the year</CardTitle></CardHeader>
              <ul className="space-y-2 px-5 pb-5 text-sm">
                {p.periods.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{x.name}{x.drafts ? <Link href={`/admin/accounts/journal?status=DRAFT&from=${x.startsOn}&to=${x.endsOn}`} className="ml-2 text-xs underline">{x.drafts} {x.drafts === 1 ? "draft" : "drafts"}</Link> : null}</span>
                    <Badge tone={x.status === "OPEN" ? "info" : "neutral"}>{x.status === "OPEN" ? "Open" : "Closed"}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
            {close ? (
              <Card className="p-5">
                {p.ready ? <CloseYearForm key={p.unposted.digest} startsOn={p.year.startsOn} endsOn={p.year.endsOn} unposted={p.unposted.total} unpostedDigest={p.unposted.digest} /> : <p className="text-sm text-muted-foreground">Finish the checks marked &quot;To do&quot; to close the year.</p>}
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Closed years</CardTitle>
          <CardDescription>To undo a closing, reopen the last period of the year and reverse the entry on its own date. Later years come first.</CardDescription>
        </CardHeader>
        {o.closed.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">No year has been closed.</p>
        ) : (
          <Table>
            <THead><tr><Th>Year</Th><Th>Entry</Th><Th>Closed</Th><Th className="text-right">Result</Th></tr></THead>
            <TBody>
              {o.closed.map((y) => (
                <Tr key={y.id}>
                  <Td className="whitespace-nowrap">{y.startsOn ? `${day(y.startsOn)} to ` : ""}{day(y.endsOn)}</Td>
                  <Td>
                    <Link href={`/admin/accounts/journal/${y.id}`} className="font-mono hover:underline">{y.number}</Link>
                    {y.reversedBy ? <Badge tone="warning" className="ml-2">Reversed by {y.reversedBy.number}</Badge> : null}
                  </Td>
                  <Td className="whitespace-nowrap">{y.postedAt ? formatDateTime(y.postedAt) : ""}</Td>
                  <Td className="text-right tabular-nums">{resultLabel(y.resultMinor)} {positive(y.resultMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function YearEndPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <YearEnd searchParams={searchParams} />
    </Suspense>
  );
}
