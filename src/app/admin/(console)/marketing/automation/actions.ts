"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { saveAutomationRule, setAutomationRuleActive } from "@/modules/automation/automation.service";
import { requireStaff } from "@/modules/identity/session";

export async function saveRuleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const raw = form.get("payload");
    if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
    return saveAutomationRule(actor, String(form.get("ruleId") ?? "") || null, JSON.parse(raw));
  });
  if (!result.ok) return result;
  redirect(`/admin/marketing/automation/${result.data!}?saved=1`);
}

export async function switchRuleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const active = form.get("active") === "true";
  const result = await runAction(() => setAutomationRuleActive(actor, String(form.get("ruleId") ?? ""), active), { message: active ? "Rule switched on." : "Rule switched off." });
  if (result.ok) refresh();
  return result;
}
