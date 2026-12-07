import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listModuleFlags } from "@/modules/features/flags";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { setModuleFlagAction } from "./actions";

export const metadata: Metadata = { title: "Modules" };

async function Modules() {
  const actor = await requireStaff();
  if (!can(actor, "settings.view")) return <AccessDenied permission="settings.view" />;
  const modules = await listModuleFlags(actor);
  const manage = can(actor, "settings.manage");
  return (
    <>
      <AdminPageHeader title="Modules" description="Optional modules. A module that is off is hidden and cannot be used by anyone, including owners." />
      <Card>
        <Table>
          <THead><tr><Th>Module</Th><Th>Release</Th><Th>Status</Th><Th>Change</Th></tr></THead>
          <TBody>
            {modules.map((m) => (
              <Tr key={m.key}>
                <Td>
                  <p className="font-medium">{m.label}</p>
                  <p className="text-xs text-muted-foreground">{m.summary}</p>
                </Td>
                <Td>{m.release}</Td>
                <Td>
                  <Badge tone={m.enabled ? "success" : "neutral"}>{m.enabled ? "On" : "Off"}</Badge>
                  {m.requiresProvider ? <p className="mt-1 text-xs text-muted-foreground">Needs a provider</p> : null}
                </Td>
                <Td>
                  {m.blocked && !m.enabled ? (
                    <span className="text-xs text-muted-foreground">{m.blocked}</span>
                  ) : manage ? (
                    <ActionForm
                      action={setModuleFlagAction}
                      submitLabel={m.enabled ? "Switch off" : "Switch on"}
                      variant="outline"
                      fields={[{ kind: "hidden", name: "moduleKey", value: m.key }, { kind: "hidden", name: "enabled", value: m.enabled ? "false" : "true" }]}
                    />
                  ) : null}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </Card>
      <Link href="/admin/settings" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Settings</Link>
    </>
  );
}

export default function ModulesPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Modules />
    </Suspense>
  );
}
