import "server-only";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { callableEnvironment, type IntegrationCall, type ProviderEnvironment } from "@/integrations/config";
import { getCourierAdapter, type CourierAdapter } from "@/integrations/courier";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";

const CHECK_LIMIT = { name: "couriers:check", limit: 20, windowSeconds: 10 * 60 };

/** A courier whose API may be called now: adapter configured and the row SANDBOX/ACTIVE (D-055, D-057). */
export function courierCall(provider: { adapter: string | null; apiStatus: "UNCONFIGURED" | "SANDBOX" | "ACTIVE" | "DISABLED" }): { adapter: CourierAdapter; call: IntegrationCall } | null {
  const adapter = getCourierAdapter(provider.adapter);
  const environment = callableEnvironment(provider.apiStatus);
  if (!adapter || !environment || adapter.state().state !== "CONFIGURED" || !adapter.environments.includes(environment)) return null;
  return { adapter, call: { environment } };
}

async function loadProvider(actor: StaffActor, id: string) {
  const provider = await db.courierProvider.findFirst({ where: { id, businessId: actor.businessId } });
  if (!provider) throw new NotFoundError("Courier");
  const adapter = getCourierAdapter(provider.adapter);
  if (!adapter) throw new DomainError("This courier has no API connection. Book it manually.", "NO_ADAPTER");
  return { provider, adapter };
}

/** One real, read-only request. Records the outcome; `verifiedAt` changes only on a real success. */
async function runCheck(actor: StaffActor, providerId: string, adapter: CourierAdapter, environment: ProviderEnvironment) {
  const state = adapter.state();
  if (state.state !== "CONFIGURED") throw new DomainError(state.missingEnv.length ? `Set ${state.missingEnv.join(", ")} first. Nothing was called.` : `${state.reason} Nothing was called.`, "UNCONFIGURED");
  if (!adapter.environments.includes(environment)) throw new DomainError(`${adapter.name} has no known sandbox. Nothing was called.`, "NO_SANDBOX");
  await consumeRateLimit(db, CHECK_LIMIT, actor.businessId);
  const result = await adapter.check({ environment });
  const now = new Date();
  const error = result.ok ? null : (result.detail ?? "The check failed.").slice(0, 300);
  await db.$transaction(async (tx) => {
    await tx.courierProvider.updateMany({
      where: { id: providerId, businessId: actor.businessId },
      data: { lastCheckAt: now, lastCheckError: error, ...(result.ok ? { verifiedAt: now, credentialRef: adapter.requiredEnv[0] ?? null } : {}) },
    });
    await recordAudit(tx, actor, { action: "courier_provider.checked", entityType: "CourierProvider", entityId: providerId, after: { adapter: adapter.code, environment, succeeded: result.ok, error } });
  });
  if (!result.ok) throw new DomainError(`The check failed: ${error}`, "CHECK_FAILED");
}

const environmentSchema = z.enum(["SANDBOX", "ACTIVE"], { message: "Choose sandbox or live" });

export async function checkCourierConnection(actor: StaffActor, providerId: string, rawEnvironment: unknown) {
  assertCan(actor, "couriers.manage");
  const environment = environmentSchema.parse(rawEnvironment);
  const { provider, adapter } = await loadProvider(actor, providerId);
  await runCheck(actor, provider.id, adapter, environment);
}

const statusSchema = z.enum(["SANDBOX", "ACTIVE", "DISABLED"], { message: "Choose a status" });

/**
 * Disabling is always possible. SANDBOX and ACTIVE run a fresh check against that same environment
 * first (a stored verifiedAt does not say which environment it was for); a failed check changes nothing.
 */
export async function setCourierApiStatus(actor: StaffActor, providerId: string, rawStatus: unknown) {
  assertCan(actor, "couriers.manage");
  assertCan(actor, "settings.manage");
  const status = statusSchema.parse(rawStatus);
  const { provider, adapter } = await loadProvider(actor, providerId);
  if (provider.apiStatus === status) return;
  if (status !== "DISABLED") {
    if (status === "SANDBOX" && process.env.APP_ENV === "production") throw new DomainError("A sandbox cannot be used in production.", "SANDBOX_IN_PRODUCTION");
    await runCheck(actor, provider.id, adapter, status);
  }
  await db.$transaction(async (tx) => {
    const done = await tx.courierProvider.updateMany({
      where: { id: provider.id, businessId: actor.businessId, apiStatus: provider.apiStatus, ...(status === "DISABLED" ? {} : { verifiedAt: { not: null }, credentialRef: { not: null } }) },
      data: { apiStatus: status },
    });
    if (done.count !== 1) throw new ConflictError("This courier was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "courier_provider.api_status_changed", entityType: "CourierProvider", entityId: provider.id, before: { apiStatus: provider.apiStatus }, after: { apiStatus: status } });
  });
}
