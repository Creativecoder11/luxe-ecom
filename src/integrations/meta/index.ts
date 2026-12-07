/**
 * Meta messaging (Messenger / WhatsApp Business). The code in ./webhook and ./client is implemented
 * from public knowledge and NOT verified live. It needs an approved Meta app, a verified business and
 * a Page or WhatsApp Business token. This function is the environment-only state and is never
 * "connected": the channel inbox also needs the module flag, a successful check and a SANDBOX/ACTIVE
 * integration row (src/modules/channels). No message dispatch channel uses Meta.
 */
import { META_CHANNEL_ENV } from "./client";

export * from "./client";
export * from "./webhook";

export interface MetaMessagingState {
  provider: "meta";
  status: "UNCONFIGURED";
  reason: string;
  requiredEnv: readonly string[];
  missingEnv: string[];
}

/** Plus one channel: META_PAGE_ID and META_PAGE_ACCESS_TOKEN, or META_WHATSAPP_PHONE_NUMBER_ID and META_ACCESS_TOKEN. */
const REQUIRED_ENV = ["META_APP_SECRET", "META_VERIFY_TOKEN"] as const;

export function metaMessagingState(): MetaMessagingState {
  const missingEnv: string[] = REQUIRED_ENV.filter((key) => !process.env[key]);
  if (!Object.values(META_CHANNEL_ENV).some((keys) => keys.every((key) => process.env[key]))) missingEnv.push(...META_CHANNEL_ENV.messenger);
  return {
    provider: "meta",
    status: "UNCONFIGURED",
    requiredEnv: REQUIRED_ENV,
    missingEnv,
    reason: missingEnv.length
      ? "No Meta app or WhatsApp Business credentials. Facebook orders are entered manually."
      : "Credentials are set, but the connection has not been checked and switched on in the channel inbox.",
  };
}
