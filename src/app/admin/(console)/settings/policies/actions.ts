"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { activatePolicy, disablePolicy, savePolicy, validatePolicy } from "@/modules/policies/policy.service";

const versionOf = (form: FormData) => Number(form.get("version") ?? 0);
const keyOf = (form: FormData) => String(form.get("key") ?? "");

export async function savePolicyAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const values = formToObject(form);
  const result = await runAction(() => savePolicy(actor, keyOf(form), versionOf(form), values), { message: "Saved. Validate it next; nothing was switched on." });
  if (result.ok) refresh();
  return keepValues(result, form, Object.keys(values).filter((k) => !k.startsWith("$")));
}

export async function changePolicyAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const op = String(form.get("op") ?? "");
  const result = await runAction(
    async () => {
      if (op === "validate") return validatePolicy(actor, keyOf(form), versionOf(form));
      if (op === "activate") return activatePolicy(actor, keyOf(form), versionOf(form));
      if (op === "disable") return disablePolicy(actor, keyOf(form), versionOf(form));
      throw new ValidationError("Unknown action.");
    },
    { message: op === "validate" ? "The policy is complete and valid. It stays off." : op === "activate" ? "Policy switched on." : "Policy switched off." },
  );
  if (result.ok) refresh();
  return result;
}
