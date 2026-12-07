import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/display";
import { findDistrict } from "@/lib/bd-geo";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { campaignFormOptions, getCampaign } from "@/modules/campaigns/campaign.service";
import { CAMPAIGN_STATUS_LABEL, CAMPAIGN_STATUS_TONE, describeSegment } from "@/modules/campaigns/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { DISPATCH_STATUS_LABEL, DISPATCH_STATUS_TONE } from "@/modules/messaging/labels";
import { CampaignForm, CancelCampaignForm, ScheduleCampaignForm, UnscheduleCampaignForm } from "../campaign-forms";
import { districtGroups } from "../districts";

export const metadata: Metadata = { title: "Campaign" };

async function CampaignDetail({ params, searchParams }: PageProps<"/admin/marketing/campaigns/[id]">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireModule("campaigns");
  if (!can(actor, "campaigns.manage")) return <AccessDenied permission="campaigns.manage" />;
  const c = await getCampaign(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const options = c.status === "DRAFT" ? await campaignFormOptions(actor) : null;
  const channelLabel = c.channel === "SMS" ? "SMS" : "email";
  const counts = Object.entries(c.counts);
  return (
    <>
      <AdminPageHeader
        title={c.name}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={CAMPAIGN_STATUS_TONE[c.status]}>{CAMPAIGN_STATUS_LABEL[c.status]}</Badge> {c.channel === "SMS" ? "SMS" : "Email"}{c.status === "SCHEDULED" && c.scheduledAt ? ` · ${formatDateTime(c.scheduledAt)}` : ""}</span>}
        actions={<Link href="/admin/marketing/campaigns" className="text-sm text-muted-foreground hover:underline">All campaigns</Link>}
      />
      {sp.saved && c.status === "DRAFT" ? <Alert tone="success" className="mb-4">Draft saved. Nothing has been sent.</Alert> : null}
      {!c.providerReady && c.status !== "COMPLETED" && c.status !== "CANCELLED" ? (
        <Alert tone="warning" className="mb-4" title={`No ${channelLabel} provider is connected`}>
          {c.status === "DRAFT" ? "This campaign stays a draft until a provider is connected in " : "Sending is paused until a provider is connected in "}
          <Link href="/admin/messages" className="underline">Messages</Link>. Nothing is sent or marked as sent.
        </Alert>
      ) : null}
      {c.segment ? null : <Alert tone="warning" className="mb-4">The saved audience is not valid any more and cannot be sent. Choose it again and save.</Alert>}
      {c.cancelReason ?<Alert tone="info" className="mb-4">Cancelled: {c.cancelReason}. Messages still shown as queued will not be sent.</Alert> : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader><CardTitle>Message and audience</CardTitle></CardHeader>
          <CardContent>
            {options ? (
              <CampaignForm
                value={{ id: c.id, name: c.name, channel: c.channel, subject: c.subject ?? "", body: c.body, segment: c.segment ?? {} }}
                tags={options.tags}
                storeName={options.storeName}
                districtGroups={districtGroups}
              />
            ) : (
              <div className="space-y-3 text-sm">
                {c.subject ? <p className="font-medium">{c.subject}</p> : null}
                <p className="rounded-lg bg-surface-muted p-3 break-words whitespace-pre-line">{c.body}</p>
                <p className="text-xs text-muted-foreground">An opt-out line with the customer&apos;s own link is added to every message.</p>
                <ul className="list-inside list-disc text-muted-foreground">
                  {(c.segment ? describeSegment(c.segment, (code) => findDistrict(code)?.name ?? code) : ["The audience is not valid any more."]).map((line) => <li key={line}>{line}</li>)}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
        <div className="space-y-6">
          {c.audience ? (
            <Card>
              <CardHeader><CardTitle>Audience now</CardTitle></CardHeader>
              <dl className="space-y-1 px-5 pb-5 text-sm">
                {[
                  ["Match the audience", c.audience.matched],
                  ["Will be messaged (consented)", c.audience.ready],
                  ["Skipped: no marketing consent", c.audience.skippedNoConsent],
                  ["Skipped: no usable contact", c.audience.skippedNoContact],
                ].map(([label, n]) => (
                  <div key={label} className="flex justify-between gap-4"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{n}</dd></div>
                ))}
              </dl>
              <p className="px-5 pb-5 text-xs text-muted-foreground">Uses the saved draft. Consent is checked again for each customer at the moment of sending.</p>
            </Card>
          ) : null}
          {counts.length ? (
            <Card>
              <CardHeader><CardTitle>Delivery</CardTitle></CardHeader>
              <ul className="space-y-1 px-5 pb-5 text-sm">
                {counts.map(([status, n]) => <li key={status} className="flex justify-between gap-4"><Badge tone={DISPATCH_STATUS_TONE[status]}>{DISPATCH_STATUS_LABEL[status]}</Badge><span className="tabular-nums">{n}</span></li>)}
              </ul>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Actions</CardTitle></CardHeader>
            <div className="space-y-4 px-5 pb-5 text-sm">
              {c.status === "DRAFT" && c.providerReady && c.audience ? <ScheduleCampaignForm campaignId={c.id} ready={c.audience.ready} channelLabel={channelLabel} /> : null}
              {c.status === "SCHEDULED" ? <UnscheduleCampaignForm campaignId={c.id} /> : null}
              {c.status === "DRAFT" || c.status === "SCHEDULED" || c.status === "RUNNING" ? <CancelCampaignForm campaignId={c.id} /> : <p className="text-muted-foreground">This campaign is final.</p>}
              {c.startedAt ? <p className="text-muted-foreground">Started {formatDateTime(c.startedAt)}{c.completedAt ? ` · completed ${formatDateTime(c.completedAt)}` : ""}</p> : null}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

export default function CampaignPage(props: PageProps<"/admin/marketing/campaigns/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <CampaignDetail {...props} />
    </Suspense>
  );
}
