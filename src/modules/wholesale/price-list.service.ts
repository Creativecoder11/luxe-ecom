import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { MAX_STORED_MINOR, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { RETAIL_PRICE_LIST } from "@/modules/catalog/defaults";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { VARIANT_NAME_SELECT, variantLabel } from "./pricing";

const MODULE = "wholesale";
export const PRICE_LIST_PAGE_SIZE = 50;

async function enter(actor: StaffActor, permission: "wholesale.view" | "wholesale.manage") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, MODULE);
  if (permission !== "wholesale.view") await assertBusinessWide(actor);
}

const price = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const minor = parseMajorToMinor(v);
    if (minor === null || minor <= 0 || minor > MAX_STORED_MINOR) {
      ctx.addIssue({ code: "custom", message: "Enter a price like 450 or 450.50" });
      return z.NEVER;
    }
    return minor;
  });

/** The storefront's default list is never read or changed here. */
async function ownedList(actor: StaffActor, id: string) {
  const list = await db.priceList.findFirst({ where: { id, businessId: actor.businessId, isDefault: false } });
  if (!list || list.code === RETAIL_PRICE_LIST) throw new NotFoundError("Price list");
  return list;
}

async function ownedVariant(actor: StaffActor, variantId: string) {
  const variant = await db.productVariant.findFirst({ where: { id: variantId, businessId: actor.businessId }, select: { id: true, sku: true } });
  if (!variant) throw new ValidationError("Choose a product.", { variantId: "Choose a product" });
  return variant;
}

export async function listPriceLists(actor: StaffActor) {
  await enter(actor, "wholesale.view");
  return db.priceList.findMany({
    where: { businessId: actor.businessId, isDefault: false, code: { not: RETAIL_PRICE_LIST } },
    orderBy: { name: "asc" },
    include: { _count: { select: { prices: true, priceRules: true, wholesaleAccounts: true } } },
  });
}

/** One list with the variants on it, their retail price for comparison and quantity breaks. */
export async function getPriceList(actor: StaffActor, id: string, filters: { q?: string; page?: number } = {}) {
  await enter(actor, "wholesale.view");
  const list = await ownedList(actor, id);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.VariantPriceWhereInput = {
    priceListId: id,
    ...(q ? { variant: { OR: [{ sku: { contains: q, mode: "insensitive" } }, { title: { contains: q, mode: "insensitive" } }, { product: { title: { contains: q, mode: "insensitive" } } }] } } : {}),
  };
  const [rows, total] = await Promise.all([
    db.variantPrice.findMany({
      where,
      orderBy: [{ variant: { product: { title: "asc" } } }, { variant: { position: "asc" } }],
      skip: (page - 1) * PRICE_LIST_PAGE_SIZE,
      take: PRICE_LIST_PAGE_SIZE,
      include: {
        variant: {
          select: {
            id: true,
            sku: true,
            title: true,
            combinationKey: true,
            isActive: true,
            product: { select: { title: true, productType: true, status: true } },
            prices: { where: { priceList: { code: RETAIL_PRICE_LIST } }, select: { amountMinor: true } },
            priceRules: { where: { priceListId: id }, orderBy: { minQty: "asc" }, select: { id: true, minQty: true, amountMinor: true } },
          },
        },
      },
    }),
    db.variantPrice.count({ where }),
  ]);
  return {
    list,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / PRICE_LIST_PAGE_SIZE)),
    rows: rows.map((r) => ({
      variantId: r.variant.id,
      sku: r.variant.sku,
      label: variantLabel(r.variant),
      sellable: r.variant.isActive && r.variant.product.status === "ACTIVE",
      amountMinor: r.amountMinor,
      retailMinor: r.variant.prices[0]?.amountMinor ?? null,
      rules: r.variant.priceRules,
    })),
  };
}

/** Products for the "add a price" form. */
export async function listPriceableVariants(actor: StaffActor) {
  await enter(actor, "wholesale.view");
  const variants = await db.productVariant.findMany({
    where: { businessId: actor.businessId, isActive: true, product: { status: "ACTIVE" } },
    orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
    take: 2000,
    select: { id: true, sku: true, ...VARIANT_NAME_SELECT },
  });
  return variants.map((v) => ({ id: v.id, label: `${variantLabel(v)} (${v.sku})` }));
}

const newListSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_-]{1,29}$/, "Use 2–30 letters, digits, dashes or underscores, starting with a letter"),
});

export async function createPriceList(actor: StaffActor, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const input = newListSchema.parse(raw);
  if (input.code === RETAIL_PRICE_LIST) throw new ValidationError("RETAIL is the storefront's own list.", { code: "Choose another code" });
  const business = await db.business.findUniqueOrThrow({ where: { id: actor.businessId }, select: { currency: true } });
  try {
    return await db.$transaction(async (tx) => {
      const list = await tx.priceList.create({ data: { businessId: actor.businessId, code: input.code, name: input.name, currency: business.currency, isDefault: false } });
      await recordAudit(tx, actor, { action: "price_list.created", entityType: "PriceList", entityId: list.id, after: input });
      return { id: list.id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError("This code is already used.", { code: "Already used" });
    throw error;
  }
}

export async function renamePriceList(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const { name } = newListSchema.pick({ name: true }).parse(raw);
  const list = await ownedList(actor, id);
  await db.$transaction(async (tx) => {
    await tx.priceList.update({ where: { id }, data: { name } });
    await recordAudit(tx, actor, { action: "price_list.renamed", entityType: "PriceList", entityId: id, before: { name: list.name }, after: { name } });
  });
}

const entrySchema = z.object({ variantId: z.string().min(1, "Choose a product"), amount: price });

export async function setListPrice(actor: StaffActor, listId: string, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const input = entrySchema.parse(raw);
  await ownedList(actor, listId);
  const variant = await ownedVariant(actor, input.variantId);
  const key = { priceListId: listId, variantId: variant.id };
  await db.$transaction(async (tx) => {
    const before = await tx.variantPrice.findUnique({ where: { priceListId_variantId: key }, select: { amountMinor: true } });
    const breaks = await tx.priceRule.findMany({ where: key, select: { minQty: true, amountMinor: true } });
    const above = breaks.find((b) => b.amountMinor >= input.amount);
    if (above) throw new ValidationError(`The price must stay above the break from ${above.minQty} units. Remove that break first.`, { amount: "Below a quantity break" });
    await tx.variantPrice.upsert({ where: { priceListId_variantId: key }, create: { ...key, amountMinor: input.amount }, update: { amountMinor: input.amount, compareAtMinor: null } });
    await recordAudit(tx, actor, { action: "price_list.price_set", entityType: "PriceList", entityId: listId, before: before ?? undefined, after: { sku: variant.sku, amountMinor: input.amount } });
  });
}

/** Takes a variant off the list, with its quantity breaks. */
export async function removeListPrice(actor: StaffActor, listId: string, variantId: string) {
  await enter(actor, "wholesale.manage");
  await ownedList(actor, listId);
  const variant = await ownedVariant(actor, variantId);
  await db.$transaction(async (tx) => {
    const key = { priceListId: listId, variantId: variant.id };
    const before = await tx.variantPrice.findUnique({ where: { priceListId_variantId: key }, select: { amountMinor: true } });
    if (!before) throw new NotFoundError("Price");
    const rules = await tx.priceRule.deleteMany({ where: key });
    await tx.variantPrice.delete({ where: { priceListId_variantId: key } });
    await recordAudit(tx, actor, { action: "price_list.price_removed", entityType: "PriceList", entityId: listId, before: { sku: variant.sku, amountMinor: before.amountMinor, breaks: rules.count } });
  });
}

const ruleSchema = z.object({
  variantId: z.string().min(1, "Choose a product"),
  minQty: z.coerce.number({ message: "Enter a quantity" }).int("Whole units only").min(2, "At least 2 units").max(1_000_000),
  amount: price,
});

/** A lower price from `minQty` units. More units must never cost more each. */
export async function setPriceRule(actor: StaffActor, listId: string, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const input = ruleSchema.parse(raw);
  await ownedList(actor, listId);
  const variant = await ownedVariant(actor, input.variantId);
  const key = { priceListId: listId, variantId: variant.id };
  await db.$transaction(async (tx) => {
    const base = await tx.variantPrice.findUnique({ where: { priceListId_variantId: key }, select: { amountMinor: true } });
    if (!base) throw new ValidationError("Set the list price of this product first.", { variantId: "Not on this list" });
    if (input.amount >= base.amountMinor) throw new ValidationError("A quantity break must be lower than the list price.", { amount: "Lower than the list price" });
    const others = await tx.priceRule.findMany({ where: { ...key, minQty: { not: input.minQty } }, select: { minQty: true, amountMinor: true } });
    if (others.some((o) => (o.minQty < input.minQty && o.amountMinor <= input.amount) || (o.minQty > input.minQty && o.amountMinor >= input.amount))) {
      throw new ValidationError("Bigger quantities must have a lower price than smaller ones.", { amount: "Check the other breaks" });
    }
    const before = await tx.priceRule.findUnique({ where: { priceListId_variantId_minQty: { ...key, minQty: input.minQty } }, select: { amountMinor: true } });
    await tx.priceRule.upsert({ where: { priceListId_variantId_minQty: { ...key, minQty: input.minQty } }, create: { ...key, minQty: input.minQty, amountMinor: input.amount }, update: { amountMinor: input.amount } });
    await recordAudit(tx, actor, { action: "price_list.break_set", entityType: "PriceList", entityId: listId, before: before ?? undefined, after: { sku: variant.sku, minQty: input.minQty, amountMinor: input.amount } });
  });
}

export async function removePriceRule(actor: StaffActor, listId: string, ruleId: string) {
  await enter(actor, "wholesale.manage");
  await ownedList(actor, listId);
  await db.$transaction(async (tx) => {
    const rule = await tx.priceRule.findFirst({ where: { id: ruleId, priceListId: listId }, select: { minQty: true, amountMinor: true, variantId: true } });
    if (!rule) throw new NotFoundError("Quantity break");
    const removed = await tx.priceRule.deleteMany({ where: { id: ruleId, priceListId: listId } });
    if (removed.count !== 1) throw new ConflictError("This break was just removed. Reload the page.");
    await recordAudit(tx, actor, { action: "price_list.break_removed", entityType: "PriceList", entityId: listId, before: rule });
  });
}
