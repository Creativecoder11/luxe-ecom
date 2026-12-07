import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listIntegrations } from "@/modules/settings/integrations.service";
import { PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE } from "@/modules/shipments/labels";
import { getBkashNotificationState } from "@/modules/webhooks/bkash-notifications.service";
import { IntegrationForms } from "./integration-forms";

export const metadata: Metadata = { title: "Integrations" };

async function Integrations() {
  const actor = await requireStaff();
  if (!can(actor, "settings.view")) return <AccessDenied permission="settings.view" />;
  const [{ enabled, rows }, ready, bkash] = await Promise.all([listIntegrations(actor), gate7TablesReady(), getBkashNotificationState(actor)]);
  const manage = can(actor, "settings.manage");
  // A sandbox is refused in production, so it is not offered there.
  const production = process.env.APP_ENV === "production";
  return (
    <>
      <AdminPageHeader title="Integrations" description="Outside services and their real state. Credentials are environment variables on the server; only their names are shown here. A connection is used only after a real check succeeded and someone switched it on." />
      {enabled ? null : (
        <Alert tone="info" className="mb-6" title="Integrations are off">
          No outside service is called. Set INTEGRATIONS_ENABLED=true on the server to allow connections.
        </Alert>
      )}
      <Card>
        <Table>
          <THead><tr><Th>Service</Th><Th>State</Th><Th>Environment variables</Th><Th>Until then</Th><Th>Manage</Th></tr></THead>
          <TBody>
            {rows.map((r) => (
              <Tr key={r.key}>
                <Td>
                  <p className="font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground">{r.group}</p>
                </Td>
                <Td>
                  <Badge tone={PROVIDER_STATUS_TONE[r.status]}>{PROVIDER_STATUS_LABEL[r.status]}</Badge>
                  <p className="mt-1 text-xs text-muted-foreground">{r.reason}</p>
                  {r.verifiedAt ? <p className="mt-1 text-xs text-muted-foreground">Last successful check {formatDateTime(r.verifiedAt)}</p> : null}
                  {r.lastCheckError ? <p className="mt-1 text-xs text-danger">Last check{r.lastCheckAt ? ` (${formatDateTime(r.lastCheckAt)})` : ""}: {r.lastCheckError}</p> : !r.verifiedAt ? <p className="mt-1 text-xs text-muted-foreground">Never checked.</p> : null}
                </Td>
                <Td className="text-xs">
                  {r.requiredEnv.length ? (
                    <ul className="space-y-0.5 font-mono break-all">
                      {r.requiredEnv.map((name) => <li key={name}>{name} <span className="font-sans text-muted-foreground">{r.missingEnv.includes(name) ? "missing" : "set"}</span></li>)}
                      {r.missingEnv.filter((name) => !r.requiredEnv.includes(name)).map((name) => <li key={name}>{name} <span className="font-sans text-muted-foreground">missing</span></li>)}
                    </ul>
                  ) : "—"}
                  {r.optionalEnv.length ? <p className="mt-1 text-muted-foreground">Optional: <span className="font-mono break-all">{r.optionalEnv.join(", ")}</span></p> : null}
                </Td>
                <Td className="text-muted-foreground">{r.fallback}</Td>
                <Td>
                  {r.manageHref ? <Link href={r.manageHref} className="text-sm underline">{r.manageLabel}</Link> : null}
                  {!r.reference ? null : !manage ? (
                    <p className="text-xs text-muted-foreground">Changing it needs the settings.manage permission.</p>
                  ) : !ready ? (
                    <p className="text-xs text-muted-foreground">Not available until the pending database migration is applied.</p>
                  ) : (
                    <IntegrationForms
                      reference={{ ...r.reference, environments: r.reference.environments.filter((e) => !(e === "SANDBOX" && production)) }}
                      disabledReason={r.reference.canCheck ? null : r.reference.kind === "META" ? "It is checked and switched on from the channel inbox." : r.missingEnv.length && r.reference.environments.length ? `Check and connect need: ${r.missingEnv.join(", ")}.` : r.reason}
                    />
                  )}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </Card>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>bKash payment notifications</CardTitle>
          <CardDescription>Optional. A notification only starts a check with bKash; without it, payments are checked when the customer returns or staff verify again.</CardDescription>
        </CardHeader>
        <div className="space-y-3 px-5 pb-5 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone={bkash.listening ? "success" : "neutral"}>{bkash.listening ? "Listening" : "Not configured"}</Badge>
            <span className="text-muted-foreground">
              {bkash.listening ? (bkash.lastNotificationAt ? `Last notification ${formatDateTime(bkash.lastNotificationAt)}` : "No notification received yet.") : `The address answers 404 until ${bkash.topicSet ? "bKash is connected" : `${bkash.topicEnv} is set and bKash is connected`}.`}
            </span>
          </p>
          <p>Listener address for bKash support: <span className="font-mono text-xs break-all">{bkash.listenerUrl}</span></p>
          <p className="text-muted-foreground">Set <span className="font-mono text-xs">{bkash.topicEnv}</span> to the topic bKash gives you before it sends the confirmation; messages from any other topic are refused.</p>
          {bkash.pending ? (
            <Alert tone="warning" title={`Confirmation received ${formatDateTime(bkash.pending.receivedAt)}`}>
              bKash sends nothing until the subscription is confirmed. Nothing was opened automatically. Check with bKash support that it is theirs, then open the link once; it expires, so ask for a new one if it no longer works.
              {bkash.pending.link ? (
                <a href={bkash.pending.link} target="_blank" rel="noopener noreferrer" className="mt-2 block font-medium underline">Open the confirmation link (Amazon SNS)</a>
              ) : (
                <span className="mt-2 block">{manage ? "The link is not an Amazon SNS link for this topic, so it is not shown. Ask bKash to send the confirmation again." : "Opening the link needs the settings.manage permission."}</span>
              )}
            </Alert>
          ) : null}
          {bkash.unsubscribedAt ? <Alert tone="danger" title={`Unsubscribed ${formatDateTime(bkash.unsubscribedAt)}`}>bKash no longer sends notifications. Ask bKash support to subscribe the address again.</Alert> : null}
        </div>
      </Card>
      <Link href="/admin/settings" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Settings</Link>
    </>
  );
}

export default function IntegrationsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Integrations />
    </Suspense>
  );
}
