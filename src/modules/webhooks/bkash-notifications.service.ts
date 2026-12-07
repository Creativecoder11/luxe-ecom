import "server-only";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { env } from "@/lib/env";
import { textField } from "@/integrations/config";
import { allowedSubscribeUrl, BKASH_SNS_TOPIC_ENV } from "@/integrations/payment/bkash-webhook";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { connectedGateway } from "@/modules/payments/gateway.service";
import { BKASH_SUBSCRIPTION_KIND, BKASH_UNSUBSCRIBE_KIND } from "./webhook.service";

export interface BkashNotificationState {
  topicEnv: string;
  topicSet: boolean;
  /** Both set and connected: the endpoint answers. Otherwise it answers 404. */
  listening: boolean;
  listenerUrl: string;
  /** The newest confirmation bKash sent, until something newer arrives from it. */
  pending: { receivedAt: Date; /** Null when the link was not an Amazon SNS link, or for staff who may not manage settings. */ link: string | null } | null;
  unsubscribedAt: Date | null;
  lastNotificationAt: Date | null;
}

/** State of bKash's payment notifications for the integrations page. Makes no network call. */
export async function getBkashNotificationState(actor: StaffActor): Promise<BkashNotificationState> {
  assertCan(actor, "settings.view");
  const { businessId } = actor;
  const newest = (kind: string) =>
    orIfTableMissing((client) => client.webhookEvent.findFirst({ where: { businessId, provider: "bkash", kind }, orderBy: { createdAt: "desc" }, select: { createdAt: true, payload: true } }), null);
  const [subscription, unsubscribe, notification, connected] = await Promise.all([newest(BKASH_SUBSCRIPTION_KIND), newest(BKASH_UNSUBSCRIBE_KIND), newest("PAYMENT_CALLBACK"), connectedGateway(businessId, "bkash")]);
  const after = (a: { createdAt: Date } | null, b: { createdAt: Date } | null) => a !== null && (b === null || a.createdAt > b.createdAt);
  // Notifications only arrive after a confirmation, so a newer one means the link was opened.
  const pending = subscription && after(subscription, notification) && after(subscription, unsubscribe) ? subscription : null;
  const topicArn = process.env[BKASH_SNS_TOPIC_ENV] ?? "";
  return {
    topicEnv: BKASH_SNS_TOPIC_ENV,
    topicSet: topicArn !== "",
    listening: topicArn !== "" && connected !== null,
    listenerUrl: `${env().APP_URL.replace(/\/+$/, "")}/api/webhooks/payment/bkash`,
    pending: pending ? { receivedAt: pending.createdAt, link: can(actor, "settings.manage") ? allowedSubscribeUrl(textField(pending.payload, "subscribeUrl"), topicArn) : null } : null,
    unsubscribedAt: after(unsubscribe, notification) && after(unsubscribe, subscription) ? (unsubscribe?.createdAt ?? null) : null,
    lastNotificationAt: notification?.createdAt ?? null,
  };
}
