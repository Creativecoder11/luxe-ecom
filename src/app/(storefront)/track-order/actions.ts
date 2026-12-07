"use server";

import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { formatDateTime } from "@/lib/format";
import { getRequestMeta } from "@/lib/request";
import { getBusinessId } from "@/modules/business/context";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { trackOrder } from "@/modules/orders/track-order";

export interface TrackOrderView {
  number: string;
  statusLabel: string;
  steps: { label: string; at: string }[];
}

export async function trackOrderAction(_prev: ActionResult<TrackOrderView> | null, form: FormData): Promise<ActionResult<TrackOrderView>> {
  const result = await runAction(async (): Promise<TrackOrderView> => {
    const { ip } = await getRequestMeta();
    const order = await trackOrder(await getBusinessId(), formToObject(form), ip);
    return {
      number: order.number,
      statusLabel: ORDER_STATUS_LABEL[order.status] ?? "In progress",
      steps: order.timeline.map((t) => ({ label: ORDER_STATUS_LABEL[t.status] ?? "Updated", at: formatDateTime(t.at) })),
    };
  });
  return keepValues(result, form, ["orderNumber", "phone"]);
}
