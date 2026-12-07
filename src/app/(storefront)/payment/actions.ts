"use server";

import { redirect } from "next/navigation";
import { formToObject, runAction, type ActionResult } from "@/lib/actions";
import { getRequestMeta } from "@/lib/request";
import { getBusinessId } from "@/modules/business/context";
import { startOnlinePayment } from "@/modules/payments/gateway.service";

/** Sends the customer to the gateway's page. The order's public token is what authorizes it. */
export async function payOnlineAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const result = await runAction(async () => {
    const { ip } = await getRequestMeta();
    return startOnlinePayment(await getBusinessId(), ip, formToObject(form));
  });
  if (!result.ok) return { ok: false, error: result.error };
  redirect(result.data!.redirectUrl);
}
