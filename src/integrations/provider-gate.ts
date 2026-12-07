/**
 * Database half of the provider gate (D-055, D-057): besides credentials and INTEGRATIONS_ENABLED, a
 * messaging_providers row for this adapter must be SANDBOX or ACTIVE. The client is loaded only when
 * an adapter is configured, so unconfigured installs (and unit tests) never touch the database here.
 */
import { callableEnvironment } from "./config";

export async function messagingProviderSwitchedOn(channel: "SMS" | "EMAIL", adapter: string, businessId?: string): Promise<boolean> {
  const { db } = await import("@/lib/db/client");
  const row = await db.messagingProvider.findFirst({
    where: { channel, adapter, status: { in: ["SANDBOX", "ACTIVE"] }, ...(businessId ? { businessId } : {}) },
    select: { status: true },
  });
  // Same rule as the other integrations: SANDBOX is ignored in production.
  return row !== null && callableEnvironment(row.status) !== null;
}
