import { Route } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm, type RecordField } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listDealerCandidates, listDealers } from "@/modules/distribution/dealer.service";
import { activeRep } from "@/modules/distribution/rep-scope";
import { listRepOptions } from "@/modules/distribution/rep.service";
import { isModuleEnabled } from "@/modules/features/flags";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ACCOUNT_STATUS_LABEL, ACCOUNT_STATUS_TONE } from "@/modules/wholesale/rules";
import { Pager } from "../pager";
import { createDealerAction } from "./actions";

export const metadata: Metadata = { title: "Dealers" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Dealers({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("dealers");
  if (!can(actor, "distribution.view")) return <AccessDenied permission="distribution.view" />;
  const sp = await searchParams;
  const q = first(sp.q);
  const manage = can(actor, "distribution.manage");
  const [r, candidates, reps, wholesaleOn, repsOn] = await Promise.all([listDealers(actor, { q, page: Number(first(sp.page) ?? 1) || 1 }), manage ? listDealerCandidates(actor) : [], manage ? listRepOptions(actor) : [], isModuleEnabled(actor.businessId, "wholesale"), isModuleEnabled(actor.businessId, "sales-reps")]);
  const rep = repsOn ? await activeRep(actor) : null;
  const wholesale = wholesaleOn && can(actor, "wholesale.view");
  const fields: RecordField[] = [
    { kind: "select", name: "accountId", label: "Wholesale account", required: true, options: [{ value: "", label: "Choose an account" }, ...candidates.map((a) => ({ value: a.id, label: a.companyName }))] },
    { kind: "text", name: "code", label: "Dealer code", required: true, maxLength: 20, hint: "e.g. DHK-01. Cannot be changed later." },
    ...(reps.length ? [{ kind: "select" as const, name: "salesRepId", label: "Sales rep", options: [{ value: "", label: "None" }, ...reps.map((x) => ({ value: x.id, label: x.label }))] }] : []),
  ];
  return (
    <>
      <AdminPageHeader title="Dealers" description={`${r.total} dealer${r.total === 1 ? "" : "s"}. A dealer is a wholesale account with a code, a sales rep and routes.`} actions={<>{rep ? <Link href="/admin/sales-reps/me" className={buttonVariants({ variant: "outline" })}>My work</Link> : null}<Link href="/admin/dealers/routes" className={buttonVariants({ variant: "outline" })}><Route /> Routes</Link></>} />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-4">
          <Card className="p-3">
            <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Search dealers">
              <label htmlFor="d-q" className="sr-only">Search</label>
              <Input id="d-q" name="q" defaultValue={q ?? ""} placeholder="Code or company" className="h-9 w-64" />
              <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
            </form>
          </Card>
          <Card>
            {r.rows.length === 0 ? (
              <EmptyState title={q ? "No dealers match" : "No dealers yet"} className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Dealer</Th><Th>Status</Th><Th>Sales rep</Th><Th>Routes</Th>{wholesale ? <Th><span className="sr-only">Links</span></Th> : null}</tr></THead>
                <TBody>
                  {r.rows.map((d) => (
                    <Tr key={d.id}>
                      <Td><Link href={`/admin/dealers/${d.id}`} className="font-medium hover:underline">{d.account.companyName}</Link><p className="font-mono text-xs text-muted-foreground">{d.code}</p></Td>
                      <Td><span className="flex flex-wrap gap-1"><Badge tone={ACCOUNT_STATUS_TONE[d.status]}>{ACCOUNT_STATUS_LABEL[d.status]}</Badge>{d.account.status === "ACTIVE" ? null : <Badge tone="warning">Account {ACCOUNT_STATUS_LABEL[d.account.status].toLowerCase()}</Badge>}</span></Td>
                      <Td>{d.salesRep?.user.name ?? "—"}</Td>
                      <Td className="text-muted-foreground">{d.routeDealers.map((x) => x.route.code).join(", ") || "—"}</Td>
                      {wholesale ? (
                        <Td>
                          <span className="flex flex-wrap gap-2 text-xs">
                            <Link href={`/admin/wholesale/accounts/${d.accountId}`} className="underline">Account</Link>
                            <Link href={`/admin/wholesale/quotes?account=${d.accountId}`} className="underline">Quotes</Link>
                            <Link href={`/admin/dealers/${d.id}#orders`} className="underline">Orders</Link>
                          </span>
                        </Td>
                      ) : null}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <Pager page={r.page} pageCount={r.pageCount} params={{ q }} basePath="/admin/dealers" />
          </Card>
        </div>
        {manage ? (
          <Card>
            <CardHeader><CardTitle>Add a dealer</CardTitle><CardDescription>Choose a wholesale account that is not a dealer yet.</CardDescription></CardHeader>
            <CardContent>
              {candidates.length === 0 ? <p className="text-sm text-muted-foreground">Every wholesale account is already a dealer.</p> : <RecordForm idPrefix="dealer" action={createDealerAction} fields={fields} submitLabel="Add dealer" pendingLabel="Adding…" />}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </>
  );
}

export default function DealersPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Dealers searchParams={searchParams} />
    </Suspense>
  );
}
