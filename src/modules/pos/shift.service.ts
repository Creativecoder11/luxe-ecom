import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { MAX_STORED_MINOR, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertLocationAllowed, assertWarehouseAllowed, scopedAssignees, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { expectedCash } from "./rules";

type Client = Prisma.TransactionClient;

export const SHIFTS_PAGE_SIZE = 50;

const shiftInclude = { register: { select: { id: true, code: true, name: true, location: { select: { id: true, code: true, name: true, address: true, phone: true, warehouseId: true } } } } } as const;

const cashAmount = (label: string) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      const minor = parseMajorToMinor(v);
      if (minor === null || minor < 0 || minor > MAX_STORED_MINOR) {
        ctx.addIssue({ code: "custom", message: `Enter ${label}, like 2000 or 2000.50` });
        return z.NEVER;
      }
      return minor;
    });

/** The actor's own open shift, or null. */
export async function getOpenShift(actor: StaffActor) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  return db.posShift.findFirst({ where: { businessId: actor.businessId, cashierId: actor.userId, status: "OPEN" }, include: shiftInclude });
}

/** The actor's open shift, checked against their record scope. Every sale starts here. */
export async function requireOpenShift(actor: StaffActor) {
  const shift = await getOpenShift(actor);
  if (!shift) throw new DomainError("Open a shift before selling.", "NO_OPEN_SHIFT");
  await assertLocationAllowed(actor, shift.register.location.id);
  await assertWarehouseAllowed(actor, shift.register.location.warehouseId);
  return shift;
}

/** Registers the actor can open a shift on now. */
export async function listOpenableRegisters(actor: StaffActor) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const [locationIds, warehouseIds] = await Promise.all([scopedLocationIds(actor), scopedWarehouseIds(actor)]);
  return db.posRegister.findMany({
    where: {
      businessId: actor.businessId,
      isActive: true,
      posShifts: { none: { status: "OPEN" } },
      location: { isActive: true, warehouse: { isActive: true }, ...(locationIds ? { id: { in: locationIds } } : {}), ...(warehouseIds ? { warehouseId: { in: warehouseIds } } : {}) },
    },
    orderBy: [{ location: { name: "asc" } }, { code: "asc" }],
    select: { id: true, code: true, name: true, location: { select: { name: true } } },
  });
}

const openSchema = z.object({ registerId: z.string().min(1, "Choose a register"), openingFloat: cashAmount("the opening cash") });

export async function openShift(actor: StaffActor, raw: unknown) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const input = openSchema.parse(raw);
  const register = await db.posRegister.findFirst({ where: { id: input.registerId, businessId: actor.businessId }, select: { id: true, location: { select: { id: true, warehouseId: true } } } });
  if (!register) throw new ValidationError("Choose a register.", { registerId: "Choose a register" });
  await assertLocationAllowed(actor, register.location.id);
  await assertWarehouseAllowed(actor, register.location.warehouseId);
  try {
    return await db.$transaction(async (tx) => {
      // Waits for setup changes to this register; they wait for this shift.
      await tx.$queryRaw`SELECT "id" FROM "pos_registers" WHERE "id" = ${register.id} FOR UPDATE`;
      const current = await tx.posRegister.findUniqueOrThrow({ where: { id: register.id }, select: { isActive: true, name: true, location: { select: { isActive: true, name: true, warehouse: { select: { isActive: true } } } } } });
      if (!current.isActive || !current.location.isActive || !current.location.warehouse.isActive) throw new DomainError("This register, its location or its warehouse is not active.", "REGISTER_INACTIVE");
      const number = formatDocumentNumber("SHF", await nextSequenceValue(tx, actor.businessId, "POS_SHIFT"));
      const shift = await tx.posShift.create({ data: { businessId: actor.businessId, number, registerId: register.id, cashierId: actor.userId, openingFloatMinor: input.openingFloat } });
      await recordAudit(tx, actor, { action: "pos.shift_opened", entityType: "PosShift", entityId: shift.id, after: { number, register: current.name, location: current.location.name, openingFloatMinor: input.openingFloat } });
      return shift;
    });
  } catch (error) {
    // Partial unique indexes: one open shift per register and per cashier.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("You already have an open shift, or this register has one. Reload the page.");
    throw error;
  }
}

/** Sales, refunds and cash of one shift. */
async function shiftTotals(client: Client, shift: { id: string; openingFloatMinor: number }) {
  const sales = await client.posSale.findMany({
    where: { shiftId: shift.id },
    select: { tenderedMinor: true, changeMinor: true, order: { select: { totalMinor: true, taxMinor: true, discountMinor: true, items: { select: { quantity: true } } } } },
  });
  const refunds = await client.refund.findMany({ where: { posShiftId: shift.id, method: "CASH" }, select: { status: true, amountMinor: true } });
  const salesMinor = sales.reduce((n, s) => n + s.order.totalMinor, 0);
  const paid = refunds.filter((r) => r.status === "SUCCEEDED");
  const refundsMinor = paid.reduce((n, r) => n + r.amountMinor, 0);
  return {
    saleCount: sales.length,
    units: sales.reduce((n, s) => n + s.order.items.reduce((m, i) => m + i.quantity, 0), 0),
    salesMinor,
    vatMinor: sales.reduce((n, s) => n + s.order.taxMinor, 0),
    tenderedMinor: sales.reduce((n, s) => n + s.tenderedMinor, 0),
    changeMinor: sales.reduce((n, s) => n + s.changeMinor, 0),
    refundCount: paid.length,
    refundsMinor,
    pendingRefunds: refunds.filter((r) => r.status === "PENDING").length,
    expectedCashMinor: expectedCash(shift.openingFloatMinor, salesMinor, refundsMinor),
  };
}

/** Cashiers see their own shifts; pos.manage sees every shift in their location and record scope. */
async function visibleShifts(actor: StaffActor): Promise<Prisma.PosShiftWhereInput> {
  const [locationIds, scoped] = await Promise.all([scopedLocationIds(actor), scopedAssignees(actor)]);
  const cashiers = can(actor, "pos.manage") ? scoped : [actor.userId];
  return {
    businessId: actor.businessId,
    ...(locationIds ? { register: { locationId: { in: locationIds } } } : {}),
    ...(cashiers ? { cashierId: { in: cashiers } } : {}),
  };
}

export async function listShifts(actor: StaffActor, filters: { status?: string; page?: number }) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const page = Math.max(1, Math.floor(filters.page ?? 1) || 1);
  const status = filters.status === "OPEN" || filters.status === "CLOSED" ? filters.status : undefined;
  const where: Prisma.PosShiftWhereInput = { ...(await visibleShifts(actor)), ...(status ? { status } : {}) };
  const [rows, total] = await Promise.all([
    db.posShift.findMany({ where, orderBy: { openedAt: "desc" }, skip: (page - 1) * SHIFTS_PAGE_SIZE, take: SHIFTS_PAGE_SIZE, include: { ...shiftInclude, _count: { select: { posSales: true } } } }),
    db.posShift.count({ where }),
  ]);
  const users = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.cashierId))] } }, select: { id: true, name: true } });
  return {
    rows: rows.map((r) => ({ ...r, cashierName: users.find((u) => u.id === r.cashierId)?.name ?? "—" })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / SHIFTS_PAGE_SIZE)),
  };
}

export async function getShift(actor: StaffActor, id: string) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const shift = await db.posShift.findFirst({
    where: { id, ...(await visibleShifts(actor)) },
    include: {
      ...shiftInclude,
      posSales: { orderBy: { createdAt: "desc" }, include: { order: { select: { id: true, number: true, status: true, totalMinor: true, currency: true, contactName: true } } } },
      refunds: { orderBy: { createdAt: "desc" }, include: { order: { select: { id: true, number: true } } } },
    },
  });
  if (!shift) throw new NotFoundError("Shift");
  const users = await db.user.findMany({ where: { id: { in: [shift.cashierId, shift.closedById].filter((u): u is string => !!u) } }, select: { id: true, name: true } });
  const totals = await shiftTotals(db, shift);
  return {
    ...shift,
    cashierName: users.find((u) => u.id === shift.cashierId)?.name ?? "—",
    closedByName: shift.closedById ? (users.find((u) => u.id === shift.closedById)?.name ?? null) : null,
    // A closed shift's figures are the ones stored when it closed.
    totals: { ...totals, expectedCashMinor: shift.expectedCashMinor ?? totals.expectedCashMinor },
    canClose: shift.status === "OPEN" && (shift.cashierId === actor.userId || can(actor, "pos.manage")),
  };
}

const closeSchema = z.object({ countedCash: cashAmount("the counted cash"), note: z.string().trim().max(500).optional().default("") });

/** Closes a shift with the counted cash. Final: the database refuses any later change. */
export async function closeShift(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const input = closeSchema.parse(raw);
  const owned = await db.posShift.findFirst({ where: { id, ...(await visibleShifts(actor)) }, select: { id: true } });
  if (!owned) throw new NotFoundError("Shift");
  return db.$transaction(async (tx) => {
    await lockOpenShift(tx, id, "This shift is already closed.");
    const shift = await tx.posShift.findUniqueOrThrow({ where: { id } });
    const totals = await shiftTotals(tx, shift);
    if (totals.pendingRefunds) throw new DomainError("Complete or cancel this shift's pending refunds before closing it.", "PENDING_REFUNDS");
    const differenceMinor = input.countedCash - totals.expectedCashMinor;
    if (differenceMinor !== 0 && input.note.length < 3) throw new ValidationError("The counted cash differs from the expected cash. Explain it in the note.", { note: "Explain the difference" });
    const closed = await tx.posShift.updateMany({
      where: { id, status: "OPEN" },
      data: { status: "CLOSED", closedAt: new Date(), closedById: actor.userId, countedCashMinor: input.countedCash, expectedCashMinor: totals.expectedCashMinor, differenceMinor, closeNote: input.note || null },
    });
    if (closed.count !== 1) throw new ConflictError("This shift is already closed.");
    await recordAudit(tx, actor, {
      action: "pos.shift_closed",
      entityType: "PosShift",
      entityId: id,
      before: { status: "OPEN" },
      after: { status: "CLOSED", number: shift.number, sales: totals.saleCount, salesMinor: totals.salesMinor, refundsMinor: totals.refundsMinor, expectedCashMinor: totals.expectedCashMinor, countedCashMinor: input.countedCash, differenceMinor },
      reason: input.note || null,
    });
    return { number: shift.number, differenceMinor };
  }, HEAVY_TRANSACTION);
}

/**
 * Locks an open shift for the rest of the transaction, so sales, refunds and closing of one shift
 * run one after the other and the expected cash is exact.
 */
export async function lockOpenShift(tx: Client, shiftId: string, message: string) {
  const locked = await tx.posShift.updateMany({ where: { id: shiftId, status: "OPEN" }, data: { updatedAt: new Date() } });
  if (locked.count !== 1) throw new ConflictError(message);
}
