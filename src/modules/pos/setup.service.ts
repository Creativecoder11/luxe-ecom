import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertLocationAllowed, assertWarehouseAllowed, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { POS_CODE } from "./rules";

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** Retail locations with their registers, and the warehouses a location can sell from. */
export async function getPosSetup(actor: StaffActor) {
  assertCan(actor, "pos.manage");
  await assertModuleEnabled(actor.businessId, "pos");
  const [locationIds, warehouseIds] = await Promise.all([scopedLocationIds(actor), scopedWarehouseIds(actor)]);
  const [locations, warehouses] = await Promise.all([
    db.retailLocation.findMany({
      where: { businessId: actor.businessId, ...(locationIds ? { id: { in: locationIds } } : {}) },
      orderBy: { name: "asc" },
      include: {
        warehouse: { select: { name: true, isActive: true } },
        posRegisters: { orderBy: { code: "asc" }, include: { posShifts: { where: { status: "OPEN" }, select: { id: true, number: true } } } },
      },
    }),
    db.warehouse.findMany({ where: { businessId: actor.businessId, isActive: true, ...(warehouseIds ? { id: { in: warehouseIds } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return { locations, warehouses, canAddLocation: !locationIds };
}

const locationSchema = z.object({
  code: z.string().trim().toUpperCase().regex(POS_CODE, "Use 2–20 letters, digits or hyphens"),
  name: z.string().trim().min(2, "Enter the location name").max(120),
  address: z.string().trim().max(500).optional().default(""),
  phone: z.string().trim().max(30).optional().default(""),
  warehouseId: z.string().min(1, "Choose a warehouse"),
  isActive: z.boolean(),
});

export async function saveLocation(actor: StaffActor, id: string | null, raw: unknown) {
  assertCan(actor, "pos.manage");
  await assertModuleEnabled(actor.businessId, "pos");
  const input = locationSchema.parse(raw);
  if (id) await assertLocationAllowed(actor, id);
  else if (await scopedLocationIds(actor)) throw new DomainError("Your account is limited to certain retail locations, so it cannot add one.", "OUT_OF_SCOPE");
  await assertWarehouseAllowed(actor, input.warehouseId);
  const data = { code: input.code, name: input.name, address: input.address || null, phone: input.phone || null, warehouseId: input.warehouseId, isActive: input.isActive };
  try {
    return await db.$transaction(async (tx) => {
      const before = id ? await tx.retailLocation.findFirst({ where: { id, businessId: actor.businessId } }) : null;
      if (id && !before) throw new NotFoundError("Retail location");
      if (!before || before.warehouseId !== input.warehouseId || (input.isActive && !before.isActive)) {
        // Locks the warehouse against being deactivated at the same moment.
        const rows = await tx.$queryRaw<{ isActive: boolean }[]>`SELECT "isActive" FROM "warehouses" WHERE "id" = ${input.warehouseId} AND "businessId" = ${actor.businessId} FOR SHARE`;
        if (!rows[0]?.isActive) throw new ValidationError("Choose an active warehouse.", { warehouseId: "Choose an active warehouse" });
      }
      if (before && (before.warehouseId !== input.warehouseId || (before.isActive && !input.isActive))) {
        // Shifts read the location when they open; locking its registers waits for a shift being opened.
        await tx.$queryRaw`SELECT "id" FROM "pos_registers" WHERE "locationId" = ${before.id} ORDER BY "id" FOR UPDATE`;
        const open = await tx.posShift.count({ where: { status: "OPEN", register: { locationId: before.id } } });
        if (open) throw new DomainError("Close this location's open shifts before changing its warehouse or deactivating it.", "OPEN_SHIFTS");
      }
      const saved = before ? await tx.retailLocation.update({ where: { id: before.id }, data }) : await tx.retailLocation.create({ data: { ...data, businessId: actor.businessId } });
      await recordAudit(tx, actor, { action: before ? "pos.location_updated" : "pos.location_created", entityType: "RetailLocation", entityId: saved.id, before: before ?? undefined, after: data });
      return saved;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("Another location already uses this code.", { code: "Already used" });
    throw error;
  }
}

const registerSchema = z.object({
  locationId: z.string().min(1, "Choose a location"),
  code: z.string().trim().toUpperCase().regex(POS_CODE, "Use 2–20 letters, digits or hyphens"),
  name: z.string().trim().min(2, "Enter the register name").max(120),
  isActive: z.boolean(),
});

export async function saveRegister(actor: StaffActor, id: string | null, raw: unknown) {
  assertCan(actor, "pos.manage");
  await assertModuleEnabled(actor.businessId, "pos");
  const input = registerSchema.parse(raw);
  await assertLocationAllowed(actor, input.locationId);
  const existing = id ? await db.posRegister.findFirst({ where: { id, businessId: actor.businessId }, select: { locationId: true } }) : null;
  if (id && !existing) throw new NotFoundError("Register");
  if (existing) await assertLocationAllowed(actor, existing.locationId);
  const data = { locationId: input.locationId, code: input.code, name: input.name, isActive: input.isActive };
  try {
    return await db.$transaction(async (tx) => {
      const location = await tx.retailLocation.findFirst({ where: { id: input.locationId, businessId: actor.businessId }, select: { id: true } });
      if (!location) throw new ValidationError("Choose a location.", { locationId: "Choose a location" });
      if (id) await tx.$queryRaw`SELECT "id" FROM "pos_registers" WHERE "id" = ${id} FOR UPDATE`;
      const before = id ? await tx.posRegister.findFirst({ where: { id, businessId: actor.businessId } }) : null;
      if (id && !before) throw new NotFoundError("Register");
      if (before && (before.locationId !== input.locationId || (before.isActive && !input.isActive)) && (await tx.posShift.count({ where: { registerId: before.id, status: "OPEN" } }))) {
        throw new DomainError("Close the open shift on this register before moving or deactivating it.", "OPEN_SHIFTS");
      }
      const saved = before ? await tx.posRegister.update({ where: { id: before.id }, data }) : await tx.posRegister.create({ data: { ...data, businessId: actor.businessId } });
      await recordAudit(tx, actor, { action: before ? "pos.register_updated" : "pos.register_created", entityType: "PosRegister", entityId: saved.id, before: before ?? undefined, after: data });
      return saved;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("Another register already uses this code.", { code: "Already used" });
    throw error;
  }
}
