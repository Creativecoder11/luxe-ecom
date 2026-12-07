/**
 * Distribution (Gate 10: dealers, sales reps, commissions) against a real Postgres. TEST_DATABASE_URL only; the
 * suite resets it. Needs every migration (the dealer, sales rep, route and commission tables come with
 * 20261129090000_gates7_10 and the later ones). NOT run yet: written without a database connection, checked
 * only with tsc and eslint.
 *
 * Wholesale orders and their converted quotes are written straight to the database (the wholesale module itself
 * is not under test here); everything about dealers, reps and commissions goes through the real services.
 * Pure rules (transitions, base after returns, percent parsing) are covered by the unit tests.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import type { OrderSource, OrderStatus } from "@/generated/prisma/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { accrueCommissions, exportCommissionsCsv, listCommissions, moveCommission } from "@/modules/distribution/commission.service";
import { assignDealerRep, createDealer, getDealer, listDealers, setDealerStatus } from "@/modules/distribution/dealer.service";
import { getRepHome } from "@/modules/distribution/rep-home.service";
import { createSalesRep, listRepOptions, listSalesReps, updateSalesRep } from "@/modules/distribution/rep.service";
import type { StaffActor } from "@/modules/identity/actor";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let businessId: string;
let owner: StaffActor;
/** Store admin who is also a sales rep: holds commissions.approve and distribution.manage. */
let adminRep: StaffActor;
let repA: StaffActor;
let repB: StaffActor;
let repC: StaffActor;

let repAId: string;
let repBId: string;
let repCId: string;
let adminRepId: string;

type Account = { id: string; customerId: string };
let accA: Account;
let accB: Account;
let accC: Account;
let dealerAId: string;
let dealerBId: string;
let dealerCId: string;

let seq = 0;
const next = () => (seq += 1);

async function wholesaleAccount(companyName: string, status: "PENDING" | "ACTIVE" = "ACTIVE"): Promise<Account> {
  const customer = await db.customer.create({ data: { businessId, name: companyName, phoneE164: `+8801711${String(next()).padStart(6, "0")}` } });
  const account = await db.wholesaleAccount.create({ data: { businessId, customerId: customer.id, companyName, status } });
  return { id: account.id, customerId: customer.id };
}

interface OrderInput {
  account: Account;
  /** Rep the converted quote credits; null for a quote without a rep. */
  salesRepId: string | null;
  status?: OrderStatus;
  source?: OrderSource;
  lines?: { quantity: number; lineTotalMinor: number }[];
  discountMinor?: number;
  taxMinor?: number;
  pricesIncludeTax?: boolean;
}

/** A wholesale order with the converted quote that links it to the account and the rep. */
async function wholesaleOrder(input: OrderInput) {
  const n = next();
  const lines = input.lines ?? [{ quantity: 1, lineTotalMinor: 10_000 }];
  const subtotalMinor = lines.reduce((s, l) => s + l.lineTotalMinor, 0);
  const discountMinor = input.discountMinor ?? 0;
  const taxMinor = input.taxMinor ?? 0;
  const pricesIncludeTax = input.pricesIncludeTax ?? false;
  const status = input.status ?? "DELIVERED";
  const totalMinor = subtotalMinor - discountMinor + (pricesIncludeTax ? 0 : taxMinor);
  const order = await db.order.create({
    data: {
      businessId,
      number: `WS-${String(n).padStart(5, "0")}`,
      publicToken: randomUUID(),
      source: input.source ?? "WHOLESALE",
      status,
      paymentMethod: "CREDIT",
      paymentStatus: "PENDING",
      customerId: input.account.customerId,
      contactName: "Dealer contact",
      contactPhoneE164: "+8801711999999",
      shippingAddress: {},
      subtotalMinor,
      discountMinor,
      taxMinor,
      pricesIncludeTax,
      totalMinor,
      idempotencyKey: randomUUID(),
      deliveredAt: status === "DELIVERED" ? new Date() : null,
      items: { create: lines.map((l, i) => ({ productTitle: `Product ${i + 1}`, variantTitle: "Default", sku: `SKU-${n}-${i + 1}`, options: {}, unitPriceMinor: Math.round(l.lineTotalMinor / l.quantity), quantity: l.quantity, lineTotalMinor: l.lineTotalMinor })) },
    },
    include: { items: { orderBy: { sku: "asc" } } },
  });
  await db.quote.create({ data: { businessId, number: `Q-${String(n).padStart(5, "0")}`, accountId: input.account.id, salesRepId: input.salesRepId, status: "CONVERTED", orderId: order.id, subtotalMinor, taxMinor, totalMinor } });
  return order;
}

const entryOf = (orderId: string) => db.commissionEntry.findUniqueOrThrow({ where: { orderId } });
const setOrderStatus = (id: string, status: OrderStatus) => db.order.update({ where: { id }, data: { status } });
const auditCount = (action: string, entityId?: string) => db.auditLog.count({ where: { businessId, action, ...(entityId ? { entityId } : {}) } });
const repRow = async (actor: StaffActor) => (await db.salesRep.findUniqueOrThrow({ where: { userId: actor.userId } })).id;
const csvLines = (csv: string) => csv.replace(/^﻿/, "").trimEnd().split("\r\n");

async function limitToAssigned(actor: StaffActor) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.upsert({ where: { staffId: staff.id }, create: { staffId: staff.id, assignedOnly: true, warehouseIds: [], locationIds: [] }, update: { assignedOnly: true } });
}

beforeAll(async () => {
  delete process.env.APPROVAL_REQUIRED_FOR;
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  adminRep = await createStaffActor(businessId, "store_admin");
  repA = await createStaffActor(businessId, "sales_representative");
  repB = await createStaffActor(businessId, "sales_representative");
  repC = await createStaffActor(businessId, "sales_representative");
  accA = await wholesaleAccount("Alpha Traders");
  accB = await wholesaleAccount("Bravo Distributors");
  accC = await wholesaleAccount("Charlie Stores", "PENDING");
});

describe("module switches (D-057)", () => {
  it("refuses every distribution service while dealers and sales-reps are off", async () => {
    const off = { code: "MODULE_DISABLED" };
    await expect(listDealers(owner)).rejects.toMatchObject(off);
    await expect(createDealer(owner, { accountId: accA.id, code: "DL-A" })).rejects.toMatchObject(off);
    await expect(listSalesReps(owner)).rejects.toMatchObject(off);
    await expect(createSalesRep(owner, { userId: repA.userId, code: "RA-1", rate: "2.5" })).rejects.toMatchObject(off);
    await expect(accrueCommissions(owner)).rejects.toMatchObject(off);
    await expect(listCommissions(owner, {})).rejects.toMatchObject(off);
    await expect(exportCommissionsCsv(owner, {})).rejects.toMatchObject(off);
    await expect(getRepHome(repA)).rejects.toMatchObject(off);
    // The picker on other forms stays empty rather than failing.
    expect(await listRepOptions(owner)).toEqual([]);
    expect(await db.salesRep.count()).toBe(0);
    expect(await db.dealer.count()).toBe(0);
  });

  it("keeps the sales-rep services off while only dealers is on", async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "dealers", enabled: true } });
    expect((await listDealers(owner)).rows).toEqual([]);
    await expect(createSalesRep(owner, { userId: repA.userId, code: "RA-1", rate: "2.5" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(accrueCommissions(owner)).rejects.toMatchObject({ code: "MODULE_DISABLED" });

    await db.featureFlag.create({ data: { businessId, moduleKey: "sales-reps", enabled: true } });
    expect(await listSalesReps(owner)).toEqual([]);
  });
});

describe("sales reps", () => {
  it("creates reps with an upper-case code and the rate in basis points, audited", async () => {
    await createSalesRep(owner, { userId: repA.userId, code: " ra-1 ", rate: "2.5" });
    await createSalesRep(owner, { userId: repB.userId, code: "RB-1", rate: "4" });
    await createSalesRep(owner, { userId: repC.userId, code: "RC-1", rate: "2" });
    await createSalesRep(owner, { userId: adminRep.userId, code: "AD-1", rate: "1" });
    repAId = await repRow(repA);
    repBId = await repRow(repB);
    repCId = await repRow(repC);
    adminRepId = await repRow(adminRep);
    expect(await db.salesRep.findUniqueOrThrow({ where: { id: repAId } })).toMatchObject({ code: "RA-1", commissionBasisPoints: 250, isActive: true });
    expect((await db.salesRep.findUniqueOrThrow({ where: { id: repBId } })).commissionBasisPoints).toBe(400);
    expect(await auditCount("sales_rep.created", repAId)).toBe(1);
  });

  it("refuses bad rates and codes, unknown staff, duplicates, the actor themselves and staff without distribution.manage", async () => {
    const crm = await createStaffActor(businessId, "crm_agent");
    for (const rate of ["101", "2.555", "abc", "-1"]) await expect(createSalesRep(owner, { userId: crm.userId, code: "CR-1", rate })).rejects.toBeInstanceOf(ZodError);
    await expect(createSalesRep(owner, { userId: crm.userId, code: "x", rate: "1" })).rejects.toBeInstanceOf(ZodError);
    await expect(createSalesRep(owner, { userId: "no-such-user", code: "CR-1", rate: "1" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSalesRep(owner, { userId: repA.userId, code: "RA-2", rate: "1" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSalesRep(owner, { userId: crm.userId, code: "RA-1", rate: "1" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSalesRep(owner, { userId: owner.userId, code: "OW-1", rate: "1" })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    await expect(createSalesRep(repA, { userId: crm.userId, code: "CR-1", rate: "1" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.salesRep.count()).toBe(4);
  });

  it("updates the rate and active flag with an audit entry; nobody changes their own rate", async () => {
    await expect(updateSalesRep(adminRep, adminRepId, { rate: "3", isActive: true })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    // The same rate is no change of what they earn, so the rest of the record may still be saved.
    await updateSalesRep(adminRep, adminRepId, { rate: "1", isActive: true });
    await expect(updateSalesRep(owner, "no-such-rep", { rate: "1", isActive: true })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateSalesRep(owner, repBId, { rate: "4", isActive: "yes" })).rejects.toBeInstanceOf(ZodError);
    await expect(updateSalesRep(repA, repAId, { rate: "9", isActive: true })).rejects.toBeInstanceOf(ForbiddenError);

    await updateSalesRep(owner, repBId, { rate: "4.25", isActive: true });
    expect((await db.salesRep.findUniqueOrThrow({ where: { id: repBId } })).commissionBasisPoints).toBe(425);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "sales_rep.updated", entityId: repBId }, orderBy: { createdAt: "desc" } });
    expect(audit.before).toMatchObject({ commissionBasisPoints: 400 });
    expect(audit.after).toMatchObject({ commissionBasisPoints: 425, isActive: true });
    await updateSalesRep(owner, repBId, { rate: "4", isActive: true });
  });
});

describe("dealers and their rep", () => {
  it("creates dealers with validation and an audit entry", async () => {
    dealerAId = (await createDealer(owner, { accountId: accA.id, code: "dl-a", salesRepId: repAId })).id;
    dealerBId = (await createDealer(owner, { accountId: accB.id, code: "DL-B", salesRepId: repBId })).id;
    expect(await db.dealer.findUniqueOrThrow({ where: { id: dealerAId } })).toMatchObject({ code: "DL-A", salesRepId: repAId, status: "PENDING" });
    expect(await auditCount("dealer.created", dealerAId)).toBe(1);

    await expect(createDealer(owner, { accountId: "no-such-account", code: "DL-X" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createDealer(owner, { accountId: accA.id, code: "DL-X" })).rejects.toBeInstanceOf(ConflictError);
    await expect(createDealer(owner, { accountId: accC.id, code: "DL-A" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createDealer(owner, { accountId: accC.id, code: "!" })).rejects.toBeInstanceOf(ZodError);
    await expect(createDealer(owner, { accountId: accC.id, code: "DL-C", salesRepId: "no-such-rep" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createDealer(repA, { accountId: accC.id, code: "DL-C" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.dealer.count()).toBe(2);

    dealerCId = (await createDealer(owner, { accountId: accC.id, code: "DL-C", salesRepId: repCId })).id;
  });

  it("changes and clears the rep, refuses an inactive rep but keeps one already set", async () => {
    await assignDealerRep(owner, dealerBId, { salesRepId: "" });
    expect((await db.dealer.findUniqueOrThrow({ where: { id: dealerBId } })).salesRepId).toBeNull();
    await assignDealerRep(owner, dealerBId, { salesRepId: repBId });
    // The two changes are written within the same millisecond at times, so pick the row by content, not by time.
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "dealer.rep_changed", entityId: dealerBId, after: { equals: { salesRepId: repBId } } } });
    expect(audit.before).toEqual({ salesRepId: null });
    expect(await db.auditLog.count({ where: { action: "dealer.rep_changed", entityId: dealerBId } })).toBe(2);

    await updateSalesRep(owner, repCId, { rate: "2", isActive: false });
    await expect(assignDealerRep(owner, dealerAId, { salesRepId: repCId })).rejects.toBeInstanceOf(ValidationError);
    await assignDealerRep(owner, dealerCId, { salesRepId: repCId });
    expect((await db.dealer.findUniqueOrThrow({ where: { id: dealerCId } })).salesRepId).toBe(repCId);
    expect((await db.dealer.findUniqueOrThrow({ where: { id: dealerAId } })).salesRepId).toBe(repAId);
    await expect(createDealer(owner, { accountId: (await wholesaleAccount("Delta Mart")).id, code: "DL-D", salesRepId: repCId })).rejects.toBeInstanceOf(ValidationError);

    await expect(assignDealerRep(owner, "no-such-dealer", { salesRepId: repAId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(assignDealerRep(repA, dealerBId, { salesRepId: repAId })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await db.dealer.findUniqueOrThrow({ where: { id: dealerBId } })).salesRepId).toBe(repBId);
  });

  it("moves the dealer status by the account rules", async () => {
    await expect(setDealerStatus(owner, dealerAId, { to: "SUSPENDED" })).rejects.toBeInstanceOf(ValidationError);
    await expect(setDealerStatus(owner, dealerAId, { to: "SUSPENDED", reason: "Unpaid invoices" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(setDealerStatus(owner, dealerCId, { to: "ACTIVE" })).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
    await setDealerStatus(owner, dealerAId, { to: "ACTIVE" });
    expect((await db.dealer.findUniqueOrThrow({ where: { id: dealerAId } })).status).toBe("ACTIVE");
    expect(await auditCount("dealer.status_changed", dealerAId)).toBe(1);
    await expect(setDealerStatus(repA, dealerAId, { to: "SUSPENDED", reason: "No" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("rep scope (D-064)", () => {
  it("shows a rep only their own dealers and rep record, and hides other dealers as not found", async () => {
    const own = await wholesaleOrder({ account: accA, salesRepId: repAId, status: "CONFIRMED" });
    expect((await listDealers(repA)).rows.map((d) => d.code)).toEqual(["DL-A"]);
    expect((await listDealers(owner)).rows.map((d) => d.code)).toEqual(["DL-A", "DL-B", "DL-C"]);
    const dealer = await getDealer(repA, dealerAId);
    expect(dealer.orders.map((o) => o.id)).toEqual([own.id]);
    await expect(getDealer(repA, dealerBId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getDealer(repB, dealerAId)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listSalesReps(repA)).map((r) => r.id)).toEqual([repAId]);
    expect((await listRepOptions(repA)).map((r) => r.id)).toEqual([repAId]);
    expect((await listSalesReps(owner)).length).toBe(4);
  });

  it("gives a rep their own home page and staff without a rep record none", async () => {
    const home = await getRepHome(repA);
    expect(home?.rep.id).toBe(repAId);
    expect(home?.dealers.map((d) => d.id)).toEqual([dealerAId]);
    // Wholesale is off, so no quotes are offered.
    expect(home?.canQuote).toBe(false);
    expect(await getRepHome(owner)).toBeNull();
  });

  it("denies by default: an assigned-only manager without a rep record sees no dealer and changes nothing", async () => {
    const limited = await createStaffActor(businessId, "store_admin");
    await limitToAssigned(limited);
    expect((await listDealers(limited)).rows).toEqual([]);
    await expect(getDealer(limited, dealerAId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listSalesReps(limited)).toEqual([]);
    await expect(createDealer(limited, { accountId: accA.id, code: "DL-Z" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(assignDealerRep(limited, dealerAId, { salesRepId: repBId })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(accrueCommissions(limited)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
  });
});

describe("commissions", () => {
  let deliveredId: string;
  let excludedTaxId: string;

  it("accrues once on delivered wholesale orders credited to a rep, at base × rate", async () => {
    // Base: goods after discount, without VAT that the prices include: 12 000 − 2 000 − 1 000 = 9 000; 2.5% = 225.
    const delivered = await wholesaleOrder({ account: accA, salesRepId: repAId, lines: [{ quantity: 3, lineTotalMinor: 12_000 }], discountMinor: 2_000, taxMinor: 1_000, pricesIncludeTax: true });
    // VAT on top of the prices is not in the subtotal: base 10 000; 4% = 400.
    const excludedTax = await wholesaleOrder({ account: accB, salesRepId: repBId, taxMinor: 1_500 });
    const notDelivered = await wholesaleOrder({ account: accA, salesRepId: repAId, status: "SHIPPED" });
    const website = await wholesaleOrder({ account: accA, salesRepId: repAId, source: "WEBSITE" });
    const noRep = await wholesaleOrder({ account: accA, salesRepId: null });
    deliveredId = delivered.id;
    excludedTaxId = excludedTax.id;

    expect(await accrueCommissions(owner)).toEqual({ accrued: 2, reduced: 0, reversed: 0, more: false });
    expect(await entryOf(delivered.id)).toMatchObject({ salesRepId: repAId, baseMinor: 9_000, basisPoints: 250, amountMinor: 225, status: "ACCRUED" });
    expect(await entryOf(excludedTax.id)).toMatchObject({ salesRepId: repBId, baseMinor: 10_000, basisPoints: 400, amountMinor: 400, status: "ACCRUED" });
    expect(await db.commissionEntry.count({ where: { orderId: { in: [notDelivered.id, website.id, noRep.id] } } })).toBe(0);
    expect(await auditCount("commission.accrued")).toBe(1);

    // Each order once: a second run finds nothing, and the database refuses a second entry.
    expect(await accrueCommissions(owner)).toEqual({ accrued: 0, reduced: 0, reversed: 0, more: false });
    expect(await auditCount("commission.accrued")).toBe(1);
    await expect(db.commissionEntry.create({ data: { businessId, salesRepId: repAId, orderId: delivered.id, baseMinor: 1, basisPoints: 1, amountMinor: 0 } })).rejects.toMatchObject({ code: "P2002" });
    expect(await db.commissionEntry.count({ where: { orderId: delivered.id } })).toBe(1);
  });

  it("stores the rate at accrual: a later rate change leaves earlier entries alone", async () => {
    await updateSalesRep(owner, repAId, { rate: "5", isActive: true });
    const later = await wholesaleOrder({ account: accA, salesRepId: repAId });
    expect((await accrueCommissions(owner)).accrued).toBe(1);
    expect(await entryOf(later.id)).toMatchObject({ basisPoints: 500, amountMinor: 500 });
    expect(await entryOf(deliveredId)).toMatchObject({ basisPoints: 250, amountMinor: 225 });
    await updateSalesRep(owner, repAId, { rate: "2.5", isActive: true });
  });

  it("still accrues for a deactivated rep: accrual follows the quote's rep, not whether the rep is active", async () => {
    // As implemented (commission.service.ts accrueCommissions selects no isActive): see the report on this test file.
    expect((await db.salesRep.findUniqueOrThrow({ where: { id: repCId } })).isActive).toBe(false);
    const order = await wholesaleOrder({ account: accC, salesRepId: repCId });
    expect((await accrueCommissions(owner)).accrued).toBe(1);
    expect(await entryOf(order.id)).toMatchObject({ salesRepId: repCId, basisPoints: 200, amountMinor: 200 });
  });

  it("approves, then pays with a reference, and refuses every other move", async () => {
    const id = (await entryOf(deliveredId)).id;
    await expect(moveCommission(owner, id, { to: "PAID", reference: "BANK-1" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(moveCommission(owner, id, { to: "ACCRUED" })).rejects.toBeInstanceOf(ZodError);
    await expect(moveCommission(owner, "no-such-entry", { to: "APPROVED" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(moveCommission(repA, id, { to: "APPROVED" })).rejects.toBeInstanceOf(ForbiddenError);

    await moveCommission(owner, id, { to: "APPROVED" });
    expect(await entryOf(deliveredId)).toMatchObject({ status: "APPROVED", approvedById: owner.userId });
    expect(await auditCount("commission.approved", id)).toBe(1);
    await expect(moveCommission(owner, id, { to: "APPROVED" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(moveCommission(owner, id, { to: "REVERSED" })).rejects.toBeInstanceOf(ValidationError);
    await expect(moveCommission(owner, id, { to: "REVERSED", reason: "Changed my mind" })).rejects.toMatchObject({ code: "NOT_REVERSIBLE" });
    await expect(moveCommission(owner, id, { to: "PAID" })).rejects.toBeInstanceOf(ValidationError);

    await moveCommission(owner, id, { to: "PAID", reference: "BANK-1" });
    const paid = await entryOf(deliveredId);
    expect(paid).toMatchObject({ status: "PAID", paidReference: "BANK-1" });
    expect(paid.paidAt).toBeInstanceOf(Date);
    expect(await auditCount("commission.paid", id)).toBe(1);
    await expect(moveCommission(owner, id, { to: "APPROVED" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(moveCommission(owner, id, { to: "PAID", reference: "BANK-2" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
  });

  it("refuses approving your own commission", async () => {
    const order = await wholesaleOrder({ account: accB, salesRepId: adminRepId });
    expect((await accrueCommissions(owner)).accrued).toBe(1);
    const id = (await entryOf(order.id)).id;
    await expect(moveCommission(adminRep, id, { to: "APPROVED" })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    await moveCommission(owner, id, { to: "APPROVED" });
    await expect(moveCommission(adminRep, id, { to: "PAID", reference: "BANK-3" })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    expect((await entryOf(order.id)).status).toBe("APPROVED");
  });

  it("reverses commissions of cancelled and returned orders on the next run, paid ones included", async () => {
    await setOrderStatus(excludedTaxId, "CANCELLED");
    const cancelled = (await entryOf(excludedTaxId)).id;
    await expect(moveCommission(owner, cancelled, { to: "APPROVED" })).rejects.toMatchObject({ code: "ORDER_NOT_DELIVERED" });
    await setOrderStatus(deliveredId, "RETURNED");

    expect(await accrueCommissions(owner)).toEqual({ accrued: 0, reduced: 0, reversed: 2, more: false });
    expect((await entryOf(excludedTaxId)).status).toBe("REVERSED");
    const paid = await entryOf(deliveredId);
    expect(paid).toMatchObject({ status: "REVERSED", paidReference: "BANK-1" });
    expect(await auditCount("commission.reversed")).toBe(2);
    await expect(moveCommission(owner, cancelled, { to: "APPROVED" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(moveCommission(owner, cancelled, { to: "REVERSED", reason: "Again" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    expect((await accrueCommissions(owner)).reversed).toBe(0);
  });

  it("lowers an unpaid commission after a refunded partial return, and blocks approval until it is updated", async () => {
    const order = await wholesaleOrder({ account: accA, salesRepId: repAId, lines: [{ quantity: 2, lineTotalMinor: 6_000 }, { quantity: 1, lineTotalMinor: 4_000 }] });
    expect((await accrueCommissions(owner)).accrued).toBe(1);
    expect(await entryOf(order.id)).toMatchObject({ baseMinor: 10_000, amountMinor: 250 });

    // One of the two units of the first line comes back for a refund: 3 000 + 4 000 of 10 000 kept.
    await db.returnRequest.create({ data: { businessId, number: `RMA-${String(next()).padStart(6, "0")}`, orderId: order.id, status: "COMPLETED", reason: "Damaged", requestedBy: "STAFF", resolution: "REFUND", refundMinor: 3_000, items: { create: [{ orderItemId: order.items[0]!.id, quantity: 1 }] } } });
    await setOrderStatus(order.id, "PARTIALLY_RETURNED");
    const id = (await entryOf(order.id)).id;
    await expect(moveCommission(owner, id, { to: "APPROVED" })).rejects.toMatchObject({ code: "COMMISSION_OUTDATED" });

    expect(await accrueCommissions(owner)).toEqual({ accrued: 0, reduced: 1, reversed: 0, more: false });
    expect(await entryOf(order.id)).toMatchObject({ baseMinor: 7_000, amountMinor: 175, status: "ACCRUED" });
    expect(await auditCount("commission.reduced", id)).toBe(1);
    expect((await accrueCommissions(owner)).reduced).toBe(0);

    await moveCommission(owner, id, { to: "APPROVED" });
    // A partly returned order may also be reversed by hand, with a reason.
    await moveCommission(owner, id, { to: "REVERSED", reason: "Agreed with the rep" });
    expect((await entryOf(order.id)).status).toBe("REVERSED");
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "commission.reversed", entityId: id } })).reason).toBe("Agreed with the rep");
  });

  it("lists a rep only their own commissions, also when they filter by another rep", async () => {
    const mine = await listCommissions(repA, {});
    expect(mine.rows.length).toBeGreaterThan(0);
    expect(mine.rows.every((r) => r.salesRepId === repAId)).toBe(true);
    expect(mine.total).toBe(await db.commissionEntry.count({ where: { salesRepId: repAId } }));
    expect((await listCommissions(repA, { repId: repBId })).rows).toEqual([]);
    expect((await listCommissions(repB, {})).rows.map((r) => r.salesRepId)).toEqual([repBId]);
    expect((await listCommissions(owner, {})).total).toBe(await db.commissionEntry.count());
    const limited = await createStaffActor(businessId, "store_admin");
    await limitToAssigned(limited);
    expect((await listCommissions(limited, {})).rows).toEqual([]);
  });
});

describe("commission export (D-071)", () => {
  it("needs reports.export", async () => {
    await expect(exportCommissionsCsv(repA, {})).rejects.toBeInstanceOf(ForbiddenError);
    expect(await auditCount("commissions.exported")).toBe(0);
  });

  it("exports every visible row with an audit entry, and keeps the status filter", async () => {
    const lines = csvLines((await exportCommissionsCsv(owner, {})).csv);
    expect(lines[0]).toBe("accrued,rep,rep_code,order,order_status,delivered,base,rate_percent,commission,to_recover,currency,status,paid,reference");
    const total = await db.commissionEntry.count();
    expect(lines).toHaveLength(total + 1);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "commissions.exported" } });
    expect(audit).toMatchObject({ actorId: owner.userId, after: { rows: total } });

    const reversed = csvLines((await exportCommissionsCsv(owner, { status: "REVERSED" })).csv);
    expect(reversed).toHaveLength((await db.commissionEntry.count({ where: { status: "REVERSED" } })) + 1);
    // The tests above reversed entries, so the filtered export is not empty (`every` alone passes on none).
    expect(reversed.length).toBeGreaterThan(1);
    expect(reversed.slice(1).every((l) => l.includes(",Reversed,"))).toBe(true);
    expect(await auditCount("commissions.exported")).toBe(2);
  });

  it("exports only a rep's own rows when the rep may export", async () => {
    const exporter = { ...repA, permissions: new Set([...repA.permissions, "reports.export"]) } as StaffActor;
    const rows = csvLines((await exportCommissionsCsv(exporter, { repId: repBId })).csv).slice(1);
    expect(rows).toEqual([]);
    const own = csvLines((await exportCommissionsCsv(exporter, {})).csv).slice(1);
    expect(own).toHaveLength(await db.commissionEntry.count({ where: { salesRepId: repAId } }));
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((l) => l.includes(",RA-1,"))).toBe(true);
  });
});
