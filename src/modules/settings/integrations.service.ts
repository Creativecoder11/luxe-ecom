import "server-only";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { getAccountingPort } from "@/integrations/accounting";
import { integrationsEnabled, missingEnv, type ProviderEnvironment, type StoredProviderStatus } from "@/integrations/config";
import { COURIER_ADAPTERS, effectiveApiStatus } from "@/integrations/courier";
import { emailRequiredEnv, getEmailSender } from "@/integrations/email";
import { metaMessagingState } from "@/integrations/meta";
import { getPaymentGateway, PAYMENT_GATEWAYS, type PaymentGateway } from "@/integrations/payment";
import { BKASH_SNS_TOPIC_ENV } from "@/integrations/payment/bkash-webhook";
import { getSmsSender, unconfiguredSmsSender } from "@/integrations/sms";
import { getVoicePort } from "@/integrations/voice";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";

const CHECK_LIMIT = { name: "integrations:check", limit: 20, windowSeconds: 10 * 60 };

export type IntegrationKindKey = "PAYMENT" | "META" | "VOICE" | "ACCOUNTING";

export interface IntegrationView {
  key: string;
  group: "Couriers" | "Online payment" | "Messages" | "Channels" | "Other";
  name: string;
  status: StoredProviderStatus;
  /** Why it is in that state, and what staff do instead. */
  reason: string;
  fallback: string;
  requiredEnv: readonly string[];
  missingEnv: string[];
  optionalEnv: readonly string[];
  verifiedAt: Date | null;
  lastCheckAt: Date | null;
  lastCheckError: string | null;
  /** Managed on another page. */
  manageHref: string | null;
  manageLabel: string | null;
  /** Managed here: a row of integration_credential_references. */
  reference: { kind: IntegrationKindKey; adapter: string; canCheck: boolean; environments: readonly ProviderEnvironment[]; storedStatus: StoredProviderStatus } | null;
}

/** The status to show: a stored SANDBOX/ACTIVE counts only while the adapter itself is configured. */
function shown(stored: StoredProviderStatus, configured: boolean): StoredProviderStatus {
  return stored === "DISABLED" ? "DISABLED" : configured ? stored : "UNCONFIGURED";
}

/** Every external port with its honest state. Makes no network call. */
export async function listIntegrations(actor: StaffActor): Promise<{ enabled: boolean; rows: IntegrationView[] }> {
  assertCan(actor, "settings.view");
  const [couriers, messaging, references] = await Promise.all([
    db.courierProvider.findMany({ where: { businessId: actor.businessId, adapter: { not: null } }, orderBy: { sortOrder: "asc" } }),
    db.messagingProvider.findMany({ where: { businessId: actor.businessId } }),
    // Before the Gate 7–10 migration there are no rows: everything shows as unconfigured.
    orIfTableMissing((client) => client.integrationCredentialReference.findMany({ where: { businessId: actor.businessId } }), []),
  ]);
  const ref = (kind: IntegrationKindKey, adapter: string) => references.find((r) => r.kind === kind && r.adapter === adapter);
  const rows: IntegrationView[] = [];

  for (const adapter of Object.values(COURIER_ADAPTERS)) {
    const row = couriers.find((c) => c.adapter === adapter.code);
    const state = adapter.state();
    rows.push({
      key: `courier-${adapter.code}`,
      group: "Couriers",
      name: adapter.name,
      status: row ? effectiveApiStatus(row) : "UNCONFIGURED",
      reason: state.state === "UNCONFIGURED" ? state.reason : row?.verifiedAt ? "Credentials are set and a check succeeded." : "Credentials are set. Check the connection.",
      fallback: "Book by hand with the courier's tracking code.",
      requiredEnv: adapter.requiredEnv,
      missingEnv: missingEnv(adapter.requiredEnv),
      optionalEnv: [adapter.webhookEnv, ...(adapter.code === "pathao" ? ["PATHAO_WEBHOOK_INTEGRATION_SECRET"] : [])],
      verifiedAt: row?.verifiedAt ?? null,
      lastCheckAt: row?.lastCheckAt ?? null,
      lastCheckError: row?.lastCheckError ?? null,
      manageHref: "/admin/couriers/providers",
      manageLabel: "Open couriers",
      reference: null,
    });
  }

  for (const gateway of Object.values(PAYMENT_GATEWAYS)) {
    const row = ref("PAYMENT", gateway.code);
    const state = gateway.state();
    const stored = row?.status ?? "UNCONFIGURED";
    rows.push({
      key: `payment-${gateway.code}`,
      group: "Online payment",
      name: gateway.name,
      status: shown(stored, state.state === "CONFIGURED"),
      reason: state.state === "UNCONFIGURED" ? state.reason : row?.verifiedAt ? "Credentials are set and a check succeeded." : "Credentials are set. Check the connection.",
      fallback: "Cash on delivery.",
      requiredEnv: gateway.requiredEnv,
      missingEnv: missingEnv(gateway.requiredEnv),
      optionalEnv: gateway.code === "bkash" ? [BKASH_SNS_TOPIC_ENV] : [],
      verifiedAt: row?.verifiedAt ?? null,
      lastCheckAt: row?.lastCheckAt ?? null,
      lastCheckError: row?.lastCheckError ?? null,
      manageHref: null,
      manageLabel: null,
      reference: { kind: "PAYMENT", adapter: gateway.code, canCheck: gateway.environments.length > 0 && state.state === "CONFIGURED", environments: gateway.environments, storedStatus: stored },
    });
  }

  const sms = getSmsSender();
  const smsRow = messaging.find((m) => m.channel === "SMS" && m.adapter === sms.provider);
  const email = getEmailSender();
  const emailRow = messaging.find((m) => m.channel === "EMAIL" && m.adapter === email.provider);
  const message = (key: string, name: string, configured: boolean, row: typeof smsRow, requiredEnv: readonly string[], fallback: string): IntegrationView => ({
    key,
    group: "Messages",
    name,
    status: shown(row?.status ?? "UNCONFIGURED", configured),
    reason: configured ? (row?.verifiedAt ? "Credentials are set and a check succeeded." : "Credentials are set. Check the connection.") : "No provider is configured, so nothing is sent.",
    fallback,
    requiredEnv,
    missingEnv: missingEnv(requiredEnv),
    optionalEnv: [],
    verifiedAt: row?.verifiedAt ?? null,
    lastCheckAt: row?.lastCheckAt ?? null,
    lastCheckError: row?.lastCheckError ?? null,
    manageHref: "/admin/messages",
    manageLabel: "Open messages",
    reference: null,
  });
  rows.push(message("sms", "SMS", sms.isConfigured(), smsRow, unconfiguredSmsSender.requiredEnv, "Call the customer."));
  rows.push(message("email", "Email", email.isConfigured(), emailRow, emailRequiredEnv(), "Send emails by hand."));

  const meta = metaMessagingState();
  const metaRow = references.find((r) => r.kind === "META");
  rows.push({
    key: "meta",
    group: "Channels",
    name: "Meta (Messenger, WhatsApp)",
    status: shown(metaRow?.status ?? "UNCONFIGURED", meta.missingEnv.length === 0 && integrationsEnabled()),
    reason: meta.reason,
    fallback: "Enter Facebook orders by hand.",
    requiredEnv: meta.requiredEnv,
    missingEnv: meta.missingEnv,
    optionalEnv: [],
    verifiedAt: metaRow?.verifiedAt ?? null,
    lastCheckAt: metaRow?.lastCheckAt ?? null,
    lastCheckError: metaRow?.lastCheckError ?? null,
    manageHref: "/admin/omnichannel/inbox",
    manageLabel: "Open channel inbox",
    reference: { kind: "META", adapter: metaRow?.adapter ?? "meta", canCheck: false, environments: [], storedStatus: metaRow?.status ?? "UNCONFIGURED" },
  });

  for (const [kind, name, port, fallback] of [
    ["VOICE", "Voice calls", getVoicePort(), "Call by phone and log the call in the CRM."],
    ["ACCOUNTING", "Accounting software", getAccountingPort(), "Export reports as CSV."],
  ] as const) {
    const row = ref(kind, port.provider);
    rows.push({
      key: kind.toLowerCase(),
      group: "Other",
      name,
      status: row?.status === "DISABLED" ? "DISABLED" : "UNCONFIGURED",
      reason: port.state().reason,
      fallback,
      requiredEnv: port.requiredEnv,
      missingEnv: [],
      optionalEnv: [],
      verifiedAt: null,
      lastCheckAt: null,
      lastCheckError: null,
      manageHref: null,
      manageLabel: null,
      reference: { kind, adapter: port.provider, canCheck: false, environments: [], storedStatus: row?.status ?? "UNCONFIGURED" },
    });
  }
  return { enabled: integrationsEnabled(), rows };
}

const targetSchema = z.object({
  kind: z.enum(["PAYMENT", "META", "VOICE", "ACCOUNTING"]),
  adapter: z.string().trim().regex(/^[a-z][a-z0-9_-]{1,39}$/),
});

/** The adapters this page may keep a row for. */
function assertKnown(kind: IntegrationKindKey, adapter: string) {
  const known = kind === "PAYMENT" ? getPaymentGateway(adapter) !== null : kind === "META" ? adapter === "meta" : kind === "VOICE" ? adapter === getVoicePort().provider : adapter === getAccountingPort().provider;
  if (!known) throw new DomainError("Unknown integration.", "UNKNOWN_INTEGRATION");
}

/** One real request; `verifiedAt` and the credential name are stored only on a real success. */
async function runGatewayCheck(actor: StaffActor, gateway: PaymentGateway, environment: ProviderEnvironment) {
  const state = gateway.state();
  if (state.state !== "CONFIGURED") throw new DomainError(`${state.missingEnv.length ? `Set ${state.missingEnv.join(", ")} first.` : state.reason} Nothing was called.`, "UNCONFIGURED");
  if (!gateway.environments.includes(environment)) throw new DomainError("This gateway has no such environment. Nothing was called.", "NO_ENVIRONMENT");
  await consumeRateLimit(db, CHECK_LIMIT, actor.businessId);
  const result = await gateway.check({ environment });
  const now = new Date();
  const error = result.ok ? null : result.detail.slice(0, 300);
  const data = { lastCheckAt: now, lastCheckError: error, ...(result.ok ? { verifiedAt: now, credentialRef: gateway.requiredEnv[0] ?? null } : {}) };
  await db.$transaction(async (tx) => {
    const row = await tx.integrationCredentialReference.upsert({
      where: { businessId_kind_adapter: { businessId: actor.businessId, kind: "PAYMENT", adapter: gateway.code } },
      create: { businessId: actor.businessId, kind: "PAYMENT", adapter: gateway.code, ...data },
      update: data,
    });
    await recordAudit(tx, actor, { action: "integration.checked", entityType: "IntegrationCredentialReference", entityId: row.id, after: { kind: "PAYMENT", adapter: gateway.code, environment, succeeded: result.ok, error } });
  });
  if (!result.ok) throw new DomainError(`The check failed: ${error}`, "CHECK_FAILED");
}

const environmentSchema = z.enum(["SANDBOX", "ACTIVE"], { message: "Choose sandbox or live" });

export async function checkIntegration(actor: StaffActor, raw: unknown) {
  assertCan(actor, "settings.manage");
  const { kind, adapter, environment } = targetSchema.extend({ environment: environmentSchema }).parse(raw);
  const gateway = kind === "PAYMENT" ? getPaymentGateway(adapter) : null;
  if (!gateway) throw new DomainError("There is nothing to check: this integration is not built.", "NOT_BUILT");
  await runGatewayCheck(actor, gateway, environment);
}

const statusSchema = targetSchema.extend({ status: z.enum(["SANDBOX", "ACTIVE", "DISABLED"], { message: "Choose a status" }) });

/**
 * Disabling always works. Switching a payment gateway to SANDBOX or ACTIVE first runs a fresh check
 * against that same environment; other kinds cannot be switched on here (Meta: its own page).
 */
export async function setIntegrationStatus(actor: StaffActor, raw: unknown) {
  assertCan(actor, "settings.manage");
  const { kind, adapter, status } = statusSchema.parse(raw);
  assertKnown(kind, adapter);
  if (status !== "DISABLED") {
    const gateway = kind === "PAYMENT" ? getPaymentGateway(adapter) : null;
    if (!gateway) throw new DomainError(kind === "META" ? "Switch Meta on from the channel inbox." : "No provider is built for this integration, so it cannot be switched on.", "NOT_BUILT");
    if (status === "SANDBOX" && process.env.APP_ENV === "production") throw new DomainError("A sandbox cannot be used in production.", "SANDBOX_IN_PRODUCTION");
    await runGatewayCheck(actor, gateway, status);
  }
  await db.$transaction(async (tx) => {
    const where = { businessId_kind_adapter: { businessId: actor.businessId, kind, adapter } };
    const row = await tx.integrationCredentialReference.findUnique({ where });
    if (row?.status === status) return;
    if (!row) {
      // Only DISABLED gets here without a row: a check creates it.
      const created = await tx.integrationCredentialReference.create({ data: { businessId: actor.businessId, kind, adapter, status: "DISABLED" } });
      await recordAudit(tx, actor, { action: "integration.status_changed", entityType: "IntegrationCredentialReference", entityId: created.id, before: { status: "UNCONFIGURED" }, after: { kind, adapter, status: "DISABLED" } });
      return;
    }
    const done = await tx.integrationCredentialReference.updateMany({ where: { id: row.id, status: row.status, ...(status === "DISABLED" ? {} : { verifiedAt: { not: null }, credentialRef: { not: null } }) }, data: { status } });
    if (done.count !== 1) throw new ConflictError("This integration was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "integration.status_changed", entityType: "IntegrationCredentialReference", entityId: row.id, before: { status: row.status }, after: { kind, adapter, status } });
  });
}
