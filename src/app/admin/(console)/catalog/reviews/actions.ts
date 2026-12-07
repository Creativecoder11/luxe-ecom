"use server";

import { refresh, updateTag } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import { CATALOG_TAG } from "@/modules/catalog/storefront";
import { requireStaff } from "@/modules/identity/session";
import { moderateReview } from "@/modules/reviews/review.service";

export async function moderateReviewAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => moderateReview(actor, String(form.get("reviewId") ?? ""), { to: form.get("to") }));
  if (result.ok) {
    updateTag(CATALOG_TAG);
    refresh();
  }
  return result;
}
