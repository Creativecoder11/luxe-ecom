"use server";

import { refresh, updateTag } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { saveTheme, THEME_TAG } from "@/modules/settings/theme.service";

export async function saveThemeAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => saveTheme(actor, formToObject(form)), { message: "Theme saved. The store shows it now." });
  if (result.ok) {
    updateTag(THEME_TAG);
    refresh();
  }
  return result;
}
