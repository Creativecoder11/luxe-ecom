import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { findDistrict } from "@/lib/bd-geo";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { normalizeBdMobile } from "@/lib/phone";
import { consumeRateLimit, type RateLimitRule } from "@/lib/security/rate-limit";

type Tx = Prisma.TransactionClient;

export const MAX_ADDRESSES = 20;
const ADDRESS_WRITES: RateLimitRule = { name: "address:user", limit: 30, windowSeconds: 60 * 60 };

export const addressSchema = z.object({
  label: z.string().trim().max(40).optional().default(""),
  recipientName: z.string().trim().min(2, "Enter the recipient's name").max(120),
  phone: z.string().trim().min(1, "Enter a mobile number"),
  district: z.string().min(1, "Choose a district"),
  upazila: z.string().trim().min(2, "Enter the upazila / thana").max(80),
  area: z.string().trim().max(120).optional().default(""),
  addressLine: z.string().trim().min(5, "Enter the house, road and area").max(300),
  postcode: z.string().trim().regex(/^(\d{4})?$/, "Enter a 4-digit postcode").optional().default(""),
  isDefault: z.boolean().optional().default(false),
});

export interface SavedAddress {
  id: string;
  label: string;
  recipientName: string;
  /** National form, e.g. 01712345678. */
  phone: string;
  district: string;
  districtName: string;
  upazila: string;
  area: string;
  addressLine: string;
  postcode: string;
  isDefault: boolean;
}

/** The signed-in user's own addresses (never matched by phone, D-033). */
export async function listAddresses(businessId: string, userId: string): Promise<SavedAddress[]> {
  const rows = await db.customerAddress.findMany({
    where: { customer: { businessId, userId } },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
    take: MAX_ADDRESSES,
  });
  return rows.map((a) => {
    const phone = normalizeBdMobile(a.phoneE164);
    return {
      id: a.id,
      label: a.label ?? "",
      recipientName: a.recipientName,
      phone: phone.ok ? phone.national : a.phoneE164,
      district: a.district,
      districtName: findDistrict(a.district)?.name ?? a.district,
      upazila: a.upazila,
      area: a.area ?? "",
      addressLine: a.addressLine,
      postcode: a.postcode ?? "",
      isDefault: a.isDefault,
    };
  });
}

/**
 * The user's own customer record, created when missing. Like resolveOrderCustomer, an account is
 * never linked to an existing record because a phone matches (D-033): when every number the user
 * gave already belongs to a record, no record is created.
 */
async function ownCustomerId(tx: Tx, businessId: string, user: { id: string; name: string; email: string }, phones: string[]): Promise<string> {
  const own = await tx.customer.findFirst({ where: { businessId, userId: user.id }, select: { id: true } });
  if (own) return own.id;
  const taken = new Set((await tx.customer.findMany({ where: { businessId, phoneE164: { in: phones } }, select: { phoneE164: true } })).map((c) => c.phoneE164));
  const phoneE164 = phones.find((p) => !taken.has(p));
  if (!phoneE164) {
    throw new DomainError("We could not start your address book with this mobile number. You can still check out, or contact support to link your account.", "PHONE_NOT_AVAILABLE");
  }
  // Race-safe: a concurrent insert for the same phone or user is skipped, never linked.
  await tx.customer.createMany({ data: [{ businessId, userId: user.id, name: user.name, phoneE164, email: user.email || null }], skipDuplicates: true });
  const created = await tx.customer.findFirst({ where: { businessId, userId: user.id }, select: { id: true } });
  if (!created) throw new ConflictError("Your address could not be saved just now. Please try again.");
  return created.id;
}

/** Serializes address changes of one customer, so there is always exactly one default. */
async function lockCustomer(tx: Tx, customerId: string) {
  await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${customerId} FOR UPDATE`;
}

/** Adds or edits an address. The owner comes from the session, so another customer's address is simply not found. */
export async function saveAddress(businessId: string, user: { id: string; name: string; email: string; phone: string | null }, id: string | null, raw: unknown): Promise<void> {
  const input = addressSchema.parse(raw);
  const phone = normalizeBdMobile(input.phone);
  if (!phone.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number, e.g. 01712345678" });
  const district = findDistrict(input.district);
  if (!district) throw new ValidationError("Choose a district.", { district: "Choose a district" });
  await consumeRateLimit(db, ADDRESS_WRITES, user.id);
  const profilePhone = user.phone ? normalizeBdMobile(user.phone) : null;
  const data = {
    label: input.label || null,
    recipientName: input.recipientName,
    phoneE164: phone.e164,
    division: district.division,
    district: district.code,
    upazila: input.upazila,
    area: input.area || null,
    addressLine: input.addressLine,
    postcode: input.postcode || null,
  };
  await db.$transaction(async (tx) => {
    if (id) {
      const existing = await tx.customerAddress.findFirst({ where: { id, customer: { businessId, userId: user.id } }, select: { id: true, customerId: true } });
      if (!existing) throw new NotFoundError("Address");
      await lockCustomer(tx, existing.customerId);
      if (input.isDefault) await tx.customerAddress.updateMany({ where: { customerId: existing.customerId, isDefault: true }, data: { isDefault: false } });
      const updated = await tx.customerAddress.updateMany({ where: { id: existing.id, customerId: existing.customerId }, data: { ...data, ...(input.isDefault ? { isDefault: true } : {}) } });
      if (updated.count !== 1) throw new NotFoundError("Address");
      return;
    }
    const customerId = await ownCustomerId(tx, businessId, user, [...new Set([...(profilePhone?.ok ? [profilePhone.e164] : []), phone.e164])]);
    await lockCustomer(tx, customerId);
    const count = await tx.customerAddress.count({ where: { customerId } });
    if (count >= MAX_ADDRESSES) throw new DomainError(`You can save up to ${MAX_ADDRESSES} addresses. Delete one you no longer use.`, "TOO_MANY_ADDRESSES");
    const isDefault = input.isDefault || count === 0;
    if (isDefault) await tx.customerAddress.updateMany({ where: { customerId, isDefault: true }, data: { isDefault: false } });
    await tx.customerAddress.create({ data: { ...data, customerId, isDefault } });
  });
}

export async function setDefaultAddress(businessId: string, userId: string, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const address = await tx.customerAddress.findFirst({ where: { id, customer: { businessId, userId } }, select: { id: true, customerId: true } });
    if (!address) throw new NotFoundError("Address");
    await lockCustomer(tx, address.customerId);
    await tx.customerAddress.updateMany({ where: { customerId: address.customerId, isDefault: true }, data: { isDefault: false } });
    const updated = await tx.customerAddress.updateMany({ where: { id: address.id, customerId: address.customerId }, data: { isDefault: true } });
    if (updated.count !== 1) throw new NotFoundError("Address");
  });
}

/** Deletes an address; when it was the default, the newest remaining one becomes the default. */
export async function deleteAddress(businessId: string, userId: string, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const address = await tx.customerAddress.findFirst({ where: { id, customer: { businessId, userId } }, select: { id: true, customerId: true } });
    if (!address) throw new NotFoundError("Address");
    await lockCustomer(tx, address.customerId);
    const removed = await tx.customerAddress.deleteMany({ where: { id: address.id, customerId: address.customerId } });
    if (removed.count !== 1) throw new NotFoundError("Address");
    const hasDefault = await tx.customerAddress.count({ where: { customerId: address.customerId, isDefault: true } });
    if (hasDefault) return;
    const next = await tx.customerAddress.findFirst({ where: { customerId: address.customerId }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (next) await tx.customerAddress.update({ where: { id: next.id }, data: { isDefault: true } });
  });
}
