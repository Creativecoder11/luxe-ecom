"use server";

import { refresh, updateTag } from "next/cache";
import { keepValues, runAction, type ActionResult } from "@/lib/actions";
import { saveCategoryRestriction, saveProductRestriction } from "@/modules/catalog/restriction.service";
import { CATALOG_TAG } from "@/modules/catalog/storefront";
import { requireStaff } from "@/modules/identity/session";

export async function saveRestrictionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const input = {
    blockedDistricts: form.getAll("blockedDistricts").map(String),
    nonReturnable: form.get("nonReturnable") === "on",
    complianceTags: form.get("complianceTags") ?? "",
    note: form.get("note") ?? "",
  };
  const categoryId = String(form.get("categoryId") ?? "");
  const result = await runAction(
    () => (categoryId ? saveCategoryRestriction(actor, categoryId, input) : saveProductRestriction(actor, String(form.get("productId") ?? ""), input)),
    { message: "Restrictions saved." },
  );
  if (result.ok) {
    updateTag(CATALOG_TAG);
    refresh();
  }
  return keepValues(result, form, ["complianceTags", "note"]);
}
