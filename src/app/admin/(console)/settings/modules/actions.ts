"use server";

import { refresh } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import { setModuleFlag } from "@/modules/features/flags";
import { requireStaff } from "@/modules/identity/session";

export async function setModuleFlagAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const enabled = form.get("enabled") === "true";
  const result = await runAction(async () => void (await setModuleFlag(actor, { moduleKey: String(form.get("moduleKey") ?? ""), enabled })), { message: enabled ? "Module switched on." : "Module switched off." });
  if (result.ok) refresh();
  return result;
}
