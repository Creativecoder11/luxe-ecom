"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { cancelCampaign, saveCampaign, scheduleCampaign, unscheduleCampaign } from "@/modules/campaigns/campaign.service";

const id = (form: FormData) => String(form.get("campaignId") ?? "");

/** Permission, module switch and provider checks are enforced in the service. */
export async function saveCampaignAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const raw = form.get("payload");
    if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
    return saveCampaign(actor, id(form) || null, JSON.parse(raw));
  });
  if (!result.ok) return result;
  redirect(`/admin/marketing/campaigns/${result.data!}?saved=1`);
}

export async function scheduleCampaignAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => scheduleCampaign(actor, id(form), formToObject(form)), { message: "Campaign scheduled. The worker sends it when it is due." });
  if (result.ok) refresh();
  return keepValues(result, form, ["scheduledAt"]);
}

export async function unscheduleCampaignAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => unscheduleCampaign(actor, id(form)), { message: "Moved back to draft." });
  if (result.ok) refresh();
  return result;
}

export async function cancelCampaignAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => cancelCampaign(actor, id(form), formToObject(form)), { message: "Campaign cancelled." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}
