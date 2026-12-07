import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { DISTRICTS, findDistrict } from "@/lib/bd-geo";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { automationAssignees, getAutomationRule } from "@/modules/automation/automation.service";
import { AUTOMATION_EVENTS, describeAction, describeCondition } from "@/modules/automation/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { RuleForm, SwitchRuleForm } from "../rule-forms";

export const metadata: Metadata = { title: "Rule" };

async function RuleDetail({ params, searchParams }: PageProps<"/admin/marketing/automation/[id]">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireModule("automation");
  if (!can(actor, "automation.manage")) return <AccessDenied permission="automation.manage" />;
  const [rule, staff] = await Promise.all([
    getAutomationRule(actor, id).catch((e: unknown) => {
      if (e instanceof NotFoundError) notFound();
      throw e;
    }),
    automationAssignees(actor),
  ]);
  const event = rule.event ?? "order.placed";
  const valid = rule.event && rule.conditions && rule.actions;
  return (
    <>
      <AdminPageHeader
        title={rule.name}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={rule.active ? "success" : "neutral"}>{rule.active ? "On" : "Off"}</Badge> {AUTOMATION_EVENTS.find((e) => e.key === rule.event)?.label ?? "Unknown event"}</span>}
      />
      {sp.saved ? <Alert tone="success" className="mb-4">Rule saved.{rule.active ? "" : " Switch it on when you are ready."}</Alert> : null}
      {valid ? null : <Alert tone="warning" className="mb-4">Parts of this rule are not valid any more. Check and save it.</Alert>}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Rule</CardTitle></CardHeader>
            <CardContent>
              <RuleForm value={{ id: rule.id, name: rule.name, event, conditions: rule.conditions ?? [], actions: rule.actions ?? [] }} staff={staff} districts={DISTRICTS.map((d) => ({ code: d.code, name: d.name }))} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Last runs</CardTitle></CardHeader>
            {rule.runs.length === 0 ? (
              <EmptyState title="Not run yet" className="m-4" description="Runs appear when an event matches while the rule is on." />
            ) : (
              <Table>
                <THead><tr><Th>When</Th><Th>Order</Th><Th>Result</Th><Th>Detail</Th></tr></THead>
                <TBody>
                  {rule.runs.map((r) => (
                    <Tr key={r.id}>
                      <Td className="text-muted-foreground">{formatDateTime(r.createdAt)}</Td>
                      <Td className="font-mono text-xs">{r.order ?? "—"}</Td>
                      <Td><Badge tone={r.succeeded ? "success" : "danger"}>{r.succeeded ? "Done" : "Failed"}</Badge></Td>
                      <Td className="max-w-md text-xs text-muted-foreground">{r.detail || "—"}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </div>
        <Card className="self-start">
          <CardHeader><CardTitle>Summary</CardTitle></CardHeader>
          <div className="space-y-3 px-5 pb-5 text-sm">
            {rule.event && rule.conditions?.length ? <ul className="list-inside list-disc">{rule.conditions.map((c, i) => <li key={i}>{describeCondition(c, event, (code) => findDistrict(code)?.name ?? code)}</li>)}</ul> : <p className="text-muted-foreground">Runs every time.</p>}
            {rule.actions ? <ul className="list-inside list-disc">{rule.actions.map((a, i) => <li key={i}>{describeAction(a, (userId) => staff.find((s) => s.id === userId)?.name ?? "someone who is no longer active")}</li>)}</ul> : null}
            <SwitchRuleForm ruleId={rule.id} active={rule.active} />
          </div>
        </Card>
      </div>
    </>
  );
}

export default function RulePage(props: PageProps<"/admin/marketing/automation/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <RuleDetail {...props} />
    </Suspense>
  );
}
