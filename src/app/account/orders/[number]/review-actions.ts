"use server";

import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { getBusinessId } from "@/modules/business/context";
import { requireCustomer } from "@/modules/identity/session";
import { submitReview } from "@/modules/reviews/review.service";

export async function submitReviewAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/orders");
  const result = await runAction(async () => submitReview(await getBusinessId(), user, formToObject(form)), { message: "Thank you. Your review will appear after we approve it." });
  // No refresh on success: the form keeps showing the thank-you message.
  return keepValues(result, form, ["rating", "title", "body"]);
}
