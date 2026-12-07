"use server";

import { refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { removeBundle, saveBundle } from "@/modules/catalog/bundle.service";
import { CATALOG_TAG } from "@/modules/catalog/storefront";
import { requireStaff } from "@/modules/identity/session";

export async function saveBundleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const raw = form.get("payload");
    if (typeof raw !== "string" || raw.length > 50_000) throw new ValidationError("The form data was incomplete. Please try again.");
    await saveBundle(actor, JSON.parse(raw));
  });
  if (!result.ok) return result;
  updateTag(CATALOG_TAG);
  redirect("/admin/catalog/bundles?saved=1");
}

export async function removeBundleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => removeBundle(actor, String(form.get("variantId") ?? "")), { message: "Bundle removed." });
  if (result.ok) {
    updateTag(CATALOG_TAG);
    refresh();
  }
  return result;
}
