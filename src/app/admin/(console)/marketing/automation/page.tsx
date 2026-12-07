import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listAutomationRules } from "@/modules/automation/automation.service";
import { ACTION_LABEL, AUTOMATION_EVENTS } from "@/modules/automation/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";

export const metadata: Metadata = { title: "Automation" };

async function Automation() {
  const actor = await requireModule("automation");
  if (!can(actor, "automation.manage")) return <AccessDenied permission="automation.manage" />;
  const rules = await listAutomationRules(actor);
  return (
    <>
      <AdminPageHeader
        title="Automation"
        description="Rules that create tasks, notes, flags and tags when something happens to an order. They never message customers and never change an order's status."
        actions={<Link href="/admin/marketing/automation/new" className={buttonVariants()}><Plus /> New rule</Link>}
      />
      <Card>
        {rules.length === 0 ? (
          <EmptyState title="No rules yet" className="border-0" description="For example: when a delivery fails, create a follow-up task for the support team." />
        ) : (
          <Table>
            <THead><tr><Th>Rule</Th><Th>When</Th><Th>Then</Th><Th>State</Th><Th className="text-right">Ran (30 days)</Th><Th className="text-right">Failed (30 days)</Th></tr></THead>
            <TBody>
              {rules.map((r) => (
                <Tr key={r.id}>
                  <Td><Link href={`/admin/marketing/automation/${r.id}`} className="font-medium hover:underline">{r.name}</Link></Td>
                  <Td>{AUTOMATION_EVENTS.find((e) => e.key === r.event)?.label ?? "Unknown event"}</Td>
                  <Td className="text-muted-foreground">{r.actions ? r.actions.map((a) => ACTION_LABEL[a.type]).join(", ") : "Needs editing"}</Td>
                  <Td><Badge tone={r.active ? "success" : "neutral"}>{r.active ? "On" : "Off"}</Badge></Td>
                  <Td className="text-right tabular-nums">{r.ran}</Td>
                  <Td className="text-right tabular-nums">{r.failed}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">Rules run in the background worker, after the event&apos;s customer messages. A failing rule is recorded and does not stop anything else.</p>
    </>
  );
}

export default function AutomationPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Automation />
    </Suspense>
  );
}
