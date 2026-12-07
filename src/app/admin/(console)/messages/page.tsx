import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { DISPATCH_STATUSES, listDispatches, messagingProviderStatus, outboxSummary, workerHealth } from "@/modules/messaging/admin.service";
import { DISPATCH_STATUS_LABEL, DISPATCH_STATUS_TONE } from "@/modules/messaging/labels";
import { MESSAGE_EVENTS } from "@/modules/messaging/templates";
import { PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE } from "@/modules/shipments/labels";
import { Pager } from "../pager";
import { RetryEventButton, RunQueueNowButton } from "./message-forms";
import { ProviderForms } from "./provider-forms";

export const metadata: Metadata = { title: "Messages" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const EVENT_LABEL = Object.fromEntries(MESSAGE_EVENTS.map((e) => [e.key, e.label]));

async function Messages({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "messaging.view")) return <AccessDenied permission="messaging.view" />;
  const filters = { status: first(sp.status), channel: first(sp.channel), event: first(sp.event), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, outbox, health, providers] = await Promise.all([listDispatches(actor, filters), outboxSummary(actor), workerHealth(actor), messagingProviderStatus(actor)]);
  const anyConnected = providers.channels.some((p) => p.connected);
  const manage = can(actor, "messaging.manage");
  const latest = health.workers[0];
  return (
    <>
      <AdminPageHeader
        title="Messages"
        description={`Order and delivery messages to customers, with their delivery history.${anyConnected ? "" : " No SMS or email provider is connected, so messages are recorded as Unconfigured and nothing is sent."}`}
        actions={<Link href="/admin/messages/templates" className={buttonVariants({ variant: "outline", size: "sm" })}>Templates</Link>}
      />
      <div className="mb-6 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle>Worker</CardTitle></CardHeader>
          <div className="space-y-2 px-5 pb-5 text-sm">
            <Badge tone={health.online ? "success" : "warning"}>{health.online ? `Running (${health.onlineCount})` : "Not running"}</Badge>
            {latest ? <p className="text-muted-foreground">Last heartbeat {formatDateTime(latest.lastBeatAt)} · {latest.processedCount} processed · {latest.failedCount} failed{latest.stoppedAt ? ` · stopped ${formatDateTime(latest.stoppedAt)}` : ""}</p> : <p className="text-muted-foreground">No worker has run yet. Start it with <span className="font-mono">npm run worker</span>, or process the queue here.</p>}
            {health.jobs[0] ? <p className="text-xs text-muted-foreground">Last job: {health.jobs[0].job} · {health.jobs[0].status} · {formatDateTime(health.jobs[0].startedAt)}</p> : null}
          </div>
        </Card>
        <Card>
          <CardHeader><CardTitle>Queue</CardTitle></CardHeader>
          <div className="space-y-2 px-5 pb-5 text-sm">
            <p className="tabular-nums">{outbox.counts.PENDING ?? 0} waiting · {outbox.counts.PROCESSING ?? 0} in progress · {outbox.counts.FAILED ?? 0} retrying · {outbox.counts.DEAD ?? 0} dead-lettered</p>
            {outbox.oldestPendingAt ? <p className="text-xs text-muted-foreground">Oldest waiting since {formatDateTime(outbox.oldestPendingAt)}</p> : null}
            {manage ? <RunQueueNowButton /> : null}
          </div>
        </Card>
        <Card>
          <CardHeader><CardTitle>Providers</CardTitle></CardHeader>
          <ul className="space-y-2 px-5 pb-5 text-sm">
            {providers.channels.map((p) => (
              <li key={p.channel} className="space-y-1">
                <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{p.label}</span><Badge tone={PROVIDER_STATUS_TONE[p.status]}>{PROVIDER_STATUS_LABEL[p.status]}</Badge></span>
                <span className="block text-xs text-muted-foreground">{p.note}</span>
                {p.lastCheckAt ? <span className="block text-xs text-muted-foreground">Last check {formatDateTime(p.lastCheckAt)}{p.lastCheckError ? ` · failed: ${p.lastCheckError}` : " · succeeded"}</span> : null}
                {manage && p.ready ? <ProviderForms channel={p.channel} status={p.status} canSwitchOn={!!p.verifiedAt && !p.lastCheckError} /> : null}
              </li>
            ))}
            <li>
              <span className="flex flex-wrap items-center gap-2"><span className="font-medium">Meta (Messenger / WhatsApp)</span><Badge tone={PROVIDER_STATUS_TONE[providers.meta.status]}>{PROVIDER_STATUS_LABEL[providers.meta.status]}</Badge></span>
              <span className="block text-xs text-muted-foreground">{providers.meta.note}</span>
            </li>
          </ul>
        </Card>
      </div>

      {outbox.problems.length ? (
        <Card className="mb-6">
          <CardHeader><CardTitle>Events that need attention</CardTitle></CardHeader>
          <Table>
            <THead><tr><Th>Event</Th><Th>Status</Th><Th>Attempts</Th><Th>Last error</Th><Th>Next try</Th>{manage ? <Th><span className="sr-only">Retry</span></Th> : null}</tr></THead>
            <TBody>
              {outbox.problems.map((e) => (
                <Tr key={e.id}>
                  <Td className="font-mono text-xs">{e.type}</Td>
                  <Td><Badge tone={e.status === "DEAD" ? "danger" : "warning"}>{e.status === "DEAD" ? "Dead-lettered" : "Retrying"}</Badge></Td>
                  <Td className="tabular-nums">{e.attempts} of {e.maxAttempts}</Td>
                  <Td className="max-w-md text-xs text-muted-foreground">{e.lastError ?? "—"}</Td>
                  <Td className="text-muted-foreground">{e.status === "DEAD" ? "—" : formatDateTime(e.availableAt)}</Td>
                  {manage ? <Td><RetryEventButton eventId={e.id} /></Td> : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      ) : null}

      {(r.counts.UNCONFIGURED ?? 0) > 0 ? <Alert tone="info" className="mb-4">{r.counts.UNCONFIGURED} message(s) were not sent because no provider is configured. They are kept so you can see what customers would have received.</Alert> : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter messages">
          <label htmlFor="msg-status" className="sr-only">Status</label>
          <Select id="msg-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-56">
            <option value="">All statuses</option>
            {DISPATCH_STATUSES.map((s) => <option key={s} value={s}>{DISPATCH_STATUS_LABEL[s]} ({r.counts[s] ?? 0})</option>)}
          </Select>
          <label htmlFor="msg-channel" className="sr-only">Channel</label>
          <Select id="msg-channel" name="channel" defaultValue={filters.channel ?? ""} className="h-9 w-36">
            <option value="">All channels</option>
            <option value="SMS">SMS</option>
            <option value="EMAIL">Email</option>
          </Select>
          <label htmlFor="msg-event" className="sr-only">Message</label>
          <Select id="msg-event" name="event" defaultValue={filters.event ?? ""} className="h-9 w-48">
            <option value="">All messages</option>
            {MESSAGE_EVENTS.map((e) => <option key={e.key} value={e.key}>{e.label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No messages yet" description="Messages are created by the worker when orders are placed, confirmed, shipped or delivered, and when a delivery has a problem." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>When</Th><Th>Message</Th><Th>Channel</Th><Th>Recipient</Th><Th>Order</Th><Th>Status</Th></tr></THead>
            <TBody>
              {r.rows.map((d) => (
                <Tr key={d.id}>
                  <Td className="text-muted-foreground"><Link href={`/admin/messages/${d.id}`} className="hover:underline">{formatDateTime(d.createdAt)}</Link></Td>
                  <Td>{EVENT_LABEL[d.event] ?? d.event}</Td>
                  <Td>{d.channel === "SMS" ? "SMS" : "Email"}</Td>
                  <Td className="font-mono text-xs">{d.recipientMasked ?? "—"}</Td>
                  <Td>{d.orderId && d.orderNumber ? <Link href={`/admin/orders/${d.orderId}`} className="hover:underline">{d.orderNumber}</Link> : "—"}</Td>
                  <Td><Badge tone={DISPATCH_STATUS_TONE[d.status]}>{DISPATCH_STATUS_LABEL[d.status]}</Badge></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status: filters.status, channel: filters.channel, event: filters.event }} basePath="/admin/messages" />
      </Card>
    </>
  );
}

export default function MessagesPage({ searchParams }: PageProps<"/admin/messages">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Messages searchParams={searchParams} />
    </Suspense>
  );
}
