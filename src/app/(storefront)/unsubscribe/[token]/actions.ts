"use server";

import { runAction, type ActionResult } from "@/lib/actions";
import { getRequestMeta } from "@/lib/request";
import { confirmUnsubscribe } from "@/modules/campaigns/unsubscribe.service";

/** Public: the signed token is the authorization. */
export async function unsubscribeAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const { ip } = await getRequestMeta();
  return runAction(() => confirmUnsubscribe(String(form.get("token") ?? ""), ip), { message: "Done. You will not receive these messages any more." });
}
