import { HandCoins } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatMoney } from "@/lib/money";
import { activeRep } from "@/modules/distribution/rep-scope";
import { listRepCandidates, listSalesReps } from "@/modules/distribution/rep.service";
import { basisPointsToPercent } from "@/modules/distribution/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { createSalesRepAction, updateSalesRepAction } from "./actions";

export const metadata: Metadata = { title: "Sales reps" };

async function SalesReps() {
  const actor = await requireModule("sales-reps");
  if (!can(actor, "distribution.view")) return <AccessDenied permission="distribution.view" />;
  const manage = can(actor, "distribution.manage");
  const [reps, candidates, rep] = await Promise.all([listSalesReps(actor), manage ? listRepCandidates(actor) : [], activeRep(actor)]);
  return (
    <>
      <AdminPageHeader title="Sales reps" description="Staff who look after dealers. Without distribution or wholesale management rights, a rep sees only their own dealers, quotes and commissions." actions={<><Link href="/admin/sales-reps/commissions" className={buttonVariants({ variant: "outline" })}><HandCoins /> Commissions</Link>{rep ? <Link href="/admin/sales-reps/me" className={buttonVariants()}>My work</Link> : null}</>} />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card className="self-start">
          {reps.length === 0 ? (
            <EmptyState title="No sales reps yet" description={manage ? "Add a staff member as a rep." : "You are not set up as a sales rep."} className="m-4" />
          ) : (
            <Table>
              <THead><tr><Th>Rep</Th><Th className="text-right">Rate</Th><Th className="text-right">Dealers</Th><Th className="text-right">Routes</Th><Th className="text-right">To pay</Th><Th className="text-right">Paid</Th>{manage ? <Th><span className="sr-only">Change</span></Th> : null}</tr></THead>
              <TBody>
                {reps.map((r) => (
                  <Tr key={r.id}>
                    <Td className="align-top">
                      <p className="font-medium">{r.user.name}</p>
                      <p className="text-xs text-muted-foreground"><span className="font-mono">{r.code}</span>{r.user.staffMember ? ` · ${r.user.staffMember.role.name}` : ""}</p>
                      <span className="flex flex-wrap gap-1">{r.isActive ? null : <Badge>Inactive</Badge>}{r.user.staffMember?.status === "ACTIVE" ? null : <Badge tone="warning">Staff account not active</Badge>}</span>
                    </Td>
                    <Td className="text-right align-top tabular-nums">{basisPointsToPercent(r.commissionBasisPoints)}%</Td>
                    <Td className="text-right align-top tabular-nums">{r._count.dealers}</Td>
                    <Td className="text-right align-top tabular-nums">{r._count.distributionRoutes}</Td>
                    <Td className="text-right align-top tabular-nums">{formatMoney(r.owedMinor)}</Td>
                    <Td className="text-right align-top tabular-nums">{formatMoney(r.paidMinor)}</Td>
                    {manage ? (
                      <Td className="align-top">
                        <RecordForm idPrefix={`rep-${r.id}`} action={updateSalesRepAction} collapsedLabel="Edit rep" submitLabel="Save rep" fields={[{ kind: "hidden", name: "repId", value: r.id }, { kind: "text", name: "rate", label: "Commission (%)", defaultValue: basisPointsToPercent(r.commissionBasisPoints), required: true, inputMode: "decimal", hint: "Used for commissions accrued from now on." }, { kind: "checkbox", name: "isActive", label: "Active", defaultChecked: r.isActive }]} />
                      </Td>
                    ) : null}
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        {manage ? (
          <Card className="self-start">
            <CardHeader><CardTitle>Add a sales rep</CardTitle><CardDescription>The staff member still needs a role that can see wholesale and dealers.</CardDescription></CardHeader>
            <CardContent>
              {candidates.length === 0 ? (
                <p className="text-sm text-muted-foreground">Every active staff member is already a rep.</p>
              ) : (
                <RecordForm idPrefix="new-rep" action={createSalesRepAction} submitLabel="Add rep" pendingLabel="Adding…" fields={[{ kind: "select", name: "userId", label: "Staff member", required: true, options: [{ value: "", label: "Choose a staff member" }, ...candidates.map((x) => ({ value: x.userId, label: x.label }))] }, { kind: "text", name: "code", label: "Rep code", required: true, maxLength: 20, hint: "e.g. SR-01" }, { kind: "text", name: "rate", label: "Commission (%)", defaultValue: "0", required: true, inputMode: "decimal" }]} />
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </>
  );
}

export default function SalesRepsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <SalesReps />
    </Suspense>
  );
}
