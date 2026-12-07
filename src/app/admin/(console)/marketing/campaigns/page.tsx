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
import { formatDateTime } from "@/lib/format";
import { listCampaigns } from "@/modules/campaigns/campaign.service";
import { CAMPAIGN_STATUS_LABEL, CAMPAIGN_STATUS_TONE } from "@/modules/campaigns/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Campaigns" };

async function Campaigns({ searchParams }: Pick<PageProps<"/admin/marketing/campaigns">, "searchParams">) {
  const actor = await requireModule("campaigns");
  if (!can(actor, "campaigns.manage")) return <AccessDenied permission="campaigns.manage" />;
  const sp = await searchParams;
  const r = await listCampaigns(actor, Number(sp.page ?? 1) || 1);
  return (
    <>
      <AdminPageHeader
        title="Campaigns"
        description="SMS and email to customers who gave marketing consent. Automatic calls are not offered: no voice provider is connected."
        actions={<Link href="/admin/marketing/campaigns/new" className={buttonVariants()}><Plus /> New campaign</Link>}
      />
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No campaigns yet" className="border-0" description="Create a draft, choose the audience and see how many customers consented." />
        ) : (
          <Table>
            <THead><tr><Th>Campaign</Th><Th>Channel</Th><Th>Status</Th><Th className="text-right">Sent</Th><Th className="text-right">Failed</Th><Th>Scheduled</Th></tr></THead>
            <TBody>
              {r.rows.map((c) => (
                <Tr key={c.id}>
                  <Td><Link href={`/admin/marketing/campaigns/${c.id}`} className="font-medium hover:underline">{c.name}</Link></Td>
                  <Td>{c.channel === "SMS" ? "SMS" : "Email"}</Td>
                  <Td><Badge tone={CAMPAIGN_STATUS_TONE[c.status]}>{CAMPAIGN_STATUS_LABEL[c.status]}</Badge></Td>
                  <Td className="text-right tabular-nums">{c.startedAt ? c.sent : "—"}</Td>
                  <Td className="text-right tabular-nums">{c.startedAt ? c.failed : "—"}</Td>
                  <Td className="text-muted-foreground">{c.scheduledAt ? formatDateTime(c.scheduledAt) : "—"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{}} basePath="/admin/marketing/campaigns" />
      </Card>
    </>
  );
}

export default function CampaignsPage({ searchParams }: PageProps<"/admin/marketing/campaigns">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Campaigns searchParams={searchParams} />
    </Suspense>
  );
}
