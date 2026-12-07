import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Card, CardContent } from "@/components/ui/display";
import { campaignFormOptions } from "@/modules/campaigns/campaign.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { CampaignForm } from "../campaign-forms";
import { districtGroups } from "../districts";

export const metadata: Metadata = { title: "New campaign" };

async function NewCampaign() {
  const actor = await requireModule("campaigns");
  if (!can(actor, "campaigns.manage")) return <AccessDenied permission="campaigns.manage" />;
  const options = await campaignFormOptions(actor);
  return (
    <>
      <AdminPageHeader title="New campaign" description="Write the message and choose the audience. Nothing is sent until you confirm it on the next page." />
      {!options.providers.SMS || !options.providers.EMAIL ? (
        <Alert tone="info" className="mb-4">Not connected: {[!options.providers.SMS ? "SMS" : null, !options.providers.EMAIL ? "email" : null].filter(Boolean).join(" and ")}. You can prepare a draft, but it cannot be sent before a provider is connected.</Alert>
      ) : null}
      <Card><CardContent className="pt-5"><CampaignForm tags={options.tags} storeName={options.storeName} districtGroups={districtGroups} /></CardContent></Card>
    </>
  );
}

export default function NewCampaignPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewCampaign />
    </Suspense>
  );
}
