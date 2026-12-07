import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { effectiveApiStatus, getCourierAdapter } from "@/integrations/courier";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

/** Seeded per business (also by the Gate 6 migration): manual mode, API UNCONFIGURED. */
export const DEFAULT_COURIER_PROVIDERS = [
  { code: "steadfast", name: "Steadfast", adapter: "steadfast", sortOrder: 10 },
  { code: "pathao", name: "Pathao Courier", adapter: "pathao", sortOrder: 20 },
  { code: "redx", name: "RedX", adapter: "redx", sortOrder: 30 },
  { code: "own_rider", name: "Own rider / other", adapter: null, sortOrder: 90 },
] as const;

/** Creates the default couriers if missing (idempotent). Never changes an existing row. */
export async function ensureDefaultCourierProviders(client: Client, businessId: string) {
  await client.courierProvider.createMany({
    data: DEFAULT_COURIER_PROVIDERS.map((p) => ({ businessId, code: p.code, name: p.name, adapter: p.adapter, sortOrder: p.sortOrder })),
    skipDuplicates: true,
  });
}

/** Same mapping as the migration backfill: known courier names, otherwise a manual courier named as typed. */
export function courierCodeForName(name: string): string {
  const n = name.trim().toLowerCase();
  if (!n) return "own_rider";
  if (n.includes("steadfast")) return "steadfast";
  if (n.includes("pathao")) return "pathao";
  if (/red\s?x/.test(n)) return "redx";
  return `custom_${createHash("md5").update(n).digest("hex").slice(0, 10)}`;
}

/** Finds (or creates, as a manual courier) the provider for a free-text courier name. */
export async function resolveProviderForName(tx: Tx, businessId: string, name: string) {
  await ensureDefaultCourierProviders(tx, businessId);
  const trimmed = name.trim().slice(0, 80);
  const byName = await tx.courierProvider.findFirst({ where: { businessId, name: { equals: trimmed, mode: "insensitive" } } });
  if (byName) return byName;
  const code = courierCodeForName(trimmed);
  const existing = await tx.courierProvider.findUnique({ where: { businessId_code: { businessId, code } } });
  if (existing) return existing;
  // Legacy rows from the migration use the "legacy_" prefix for the same hash.
  const legacy = await tx.courierProvider.findUnique({ where: { businessId_code: { businessId, code: code.replace(/^custom_/, "legacy_") } } });
  if (legacy) return legacy;
  await tx.courierProvider.createMany({ data: [{ businessId, code, name: trimmed, adapter: null, sortOrder: 80 }], skipDuplicates: true });
  return tx.courierProvider.findUniqueOrThrow({ where: { businessId_code: { businessId, code } } });
}

export interface CourierProviderView {
  id: string;
  code: string;
  name: string;
  adapter: string | null;
  adapterName: string | null;
  manualEnabled: boolean;
  active: boolean;
  apiStatus: "UNCONFIGURED" | "SANDBOX" | "ACTIVE" | "DISABLED";
  apiReason: string | null;
  missingEnv: string[];
  requiredEnv: readonly string[];
  /** Variable that authenticates this courier's webhooks (name only). */
  webhookEnv: string | null;
  /** Credentials are set and integrations are on, so a check may be run. */
  canCheck: boolean;
  environments: readonly ("SANDBOX" | "ACTIVE")[];
  verifiedAt: Date | null;
  lastCheckAt: Date | null;
  lastCheckError: string | null;
  liveShipments: number;
  totalShipments: number;
}

export async function listCourierProviders(actor: StaffActor): Promise<CourierProviderView[]> {
  assertCan(actor, "couriers.view");
  await ensureDefaultCourierProviders(db, actor.businessId);
  const rows = await db.courierProvider.findMany({ where: { businessId: actor.businessId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  const counts = await db.shipment.groupBy({ by: ["providerId", "status"], where: { businessId: actor.businessId, cancelledAt: null }, _count: { _all: true } });
  return rows.map((p) => {
    const adapter = getCourierAdapter(p.adapter);
    const state = adapter?.state();
    const mine = counts.filter((c) => c.providerId === p.id);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      adapter: p.adapter,
      adapterName: adapter?.name ?? null,
      manualEnabled: p.manualEnabled,
      active: p.active,
      apiStatus: effectiveApiStatus(p),
      apiReason: state && state.state === "UNCONFIGURED" ? state.reason : adapter ? null : "No API integration. Manual booking only.",
      missingEnv: state && state.state === "UNCONFIGURED" ? state.missingEnv : [],
      requiredEnv: adapter?.requiredEnv ?? [],
      webhookEnv: adapter?.webhookEnv ?? null,
      canCheck: state?.state === "CONFIGURED",
      environments: adapter?.environments ?? [],
      verifiedAt: p.verifiedAt,
      lastCheckAt: p.lastCheckAt,
      lastCheckError: p.lastCheckError,
      liveShipments: mine.filter((c) => c.status !== "DELIVERED" && c.status !== "RETURNED_TO_ORIGIN").reduce((n, c) => n + c._count._all, 0),
      totalShipments: mine.reduce((n, c) => n + c._count._all, 0),
    };
  });
}

/** Couriers staff can book with by hand. */
export async function listBookableProviders(actor: StaffActor) {
  assertCan(actor, "couriers.view");
  await ensureDefaultCourierProviders(db, actor.businessId);
  return db.courierProvider.findMany({
    where: { businessId: actor.businessId, active: true, manualEnabled: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true },
  });
}

const providerSchema = z.object({
  name: z.string().trim().min(2, "Enter the courier's name").max(80),
  active: z.boolean().default(true),
});

/**
 * Adds a manual courier, or renames / turns one on or off. Never touches the API status, adapter or
 * credentials: those change only with a real, tested integration.
 */
export async function saveCourierProvider(actor: StaffActor, id: string | null, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const input = providerSchema.parse(raw);
  return db.$transaction(async (tx) => {
    if (id) {
      const before = await tx.courierProvider.findFirst({ where: { id, businessId: actor.businessId } });
      if (!before) throw new NotFoundError("Courier");
      const after = await tx.courierProvider.update({ where: { id }, data: { name: input.name, active: input.active } });
      await recordAudit(tx, actor, { action: "courier_provider.updated", entityType: "CourierProvider", entityId: id, before: { name: before.name, active: before.active }, after: { name: after.name, active: after.active } });
      return after;
    }
    const code = courierCodeForName(input.name);
    const clash = await tx.courierProvider.findFirst({
      where: { businessId: actor.businessId, OR: [{ code }, { name: { equals: input.name, mode: "insensitive" } }] },
    });
    if (clash) return clash;
    const created = await tx.courierProvider.create({ data: { businessId: actor.businessId, code, name: input.name, adapter: null, sortOrder: 80, active: input.active } });
    await recordAudit(tx, actor, { action: "courier_provider.created", entityType: "CourierProvider", entityId: created.id, after: { name: created.name, code } });
    return created;
  });
}
