"use server";

import { refresh } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { checkIntegration, setIntegrationStatus } from "@/modules/settings/integrations.service";

export async function checkIntegrationAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await checkIntegration(actor, formToObject(form))), { message: "The provider accepted the credentials." });
  refresh();
  return result;
}

export async function setIntegrationStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await setIntegrationStatus(actor, formToObject(form))), { message: "Integration status changed." });
  refresh();
  return result;
}
