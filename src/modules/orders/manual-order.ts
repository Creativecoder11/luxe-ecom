import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { findDistrict } from "@/lib/bd-geo";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { nextSequenceValue } from "@/lib/db/sequence";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { RETAIL_PRICE_LIST } from "@/modules/catalog/defaults";
import { applyProductDiscount } from "@/modules/catalog/discount";
import { orderDateKey } from "@/modules/checkout/checkout.service";
import { priceOrder } from "@/modules/checkout/pricing";
import { resolveOrderCustomer } from "@/modules/customers/customer.service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly } from "@/modules/identity/scope";
import { applyMovement, getAvailability, getDefaultWarehouseId, InsufficientStockError } from "@/modules/inventory/ledger";
import { expandStockLines, loadStockComposition, unitCostOf } from "@/modules/inventory/stock-lines";
import { blockedTitles } from "@/modules/catalog/restriction-rules";
import { getProductRestrictions } from "@/modules/catalog/restriction.service";
import { DEFAULT_COMBINATION_KEY } from "@/modules/catalog/variants";
import { getCommerceSettings, resolveZone } from "@/modules/settings/commerce.service";
import { assignCreatedOrderTx } from "./assignment.service";
import { ORDER_STATUS_LABEL } from "./labels";

/** Channels staff can enter by hand (FR-ORD-01). Website orders only come from checkout. */
export const MANUAL_SOURCES = ["FACEBOOK_MANUAL", "PHONE", "OTHER"] as const;

/** An open order for the same phone within this window triggers the duplicate warning. */
export const DUPLICATE_WINDOW_HOURS = 72;
const OPEN_STATUSES = ["DRAFT", "PENDING_CONFIRMATION", "CONFIRMED", "PROCESSING", "PACKED", "SHIPPED", "OUT_FOR_DELIVERY"] as const;

export const manualOrderSchema = z.object({
  source: z.enum(MANUAL_SOURCES, { message: "Choose the channel" }),
  name: z.string().trim().min(2, "Enter the customer's name").max(120),
  phone: z.string().trim().min(1, "Enter a mobile number"),
  email: z.union([z.literal(""), z.email("Enter a valid email")]).optional().default(""),
  district: z.string().min(1, "Choose a district"),
  upazila: z.string().trim().min(2, "Enter the upazila / thana").max(80),
  area: z.string().trim().max(120).optional().default(""),
  addressLine: z.string().trim().min(5, "Enter the house, road and area").max(300),
  note: z.string().trim().max(500).optional().default(""),
  items: z.array(z.object({ variantId: z.string().min(1), quantity: z.coerce.number().int().min(1, "At least 1").max(99, "At most 99") })).min(1, "Add at least one product").max(50),
  /** Staff ticked "this is not a duplicate" after seeing the warning. */
  confirmDuplicate: z.boolean().optional().default(false),
  /** Confirm immediately (the customer already confirmed on the call / chat). */
  confirmNow: z.boolean().optional().default(false),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Please reload the page and try again"),
});

export type ManualOrderInput = z.input<typeof manualOrderSchema>;

/** Open orders for a phone number in the last DUPLICATE_WINDOW_HOURS (duplicate-order warning, WP4.2). */
export async function findRecentOpenOrders(businessId: string, phoneE164: string) {
  return db.order.findMany({
    where: { businessId, contactPhoneE164: phoneE164, status: { in: [...OPEN_STATUSES] }, placedAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_HOURS * 3_600_000) } },
    orderBy: { placedAt: "desc" },
    take: 5,
    select: { id: true, number: true, status: true, totalMinor: true, placedAt: true, source: true },
  });
}

/** Sellable variants for the order form, with live prices (product discount applied) and stock. */
export async function listOrderableVariants(actor: StaffActor) {
  assertCan(actor, "orders.create");
  const variants = await db.productVariant.findMany({
    where: { businessId: actor.businessId, isActive: true, product: { status: "ACTIVE" }, prices: { some: { priceList: { code: RETAIL_PRICE_LIST } } } },
    orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
    take: 1000,
    select: {
      id: true,
      sku: true,
      title: true,
      combinationKey: true,
      prices: { where: { priceList: { code: RETAIL_PRICE_LIST } }, select: { amountMinor: true, compareAtMinor: true } },
      product: { select: { title: true, productType: true, discountType: true, discountValue: true, discountStartsAt: true, discountEndsAt: true } },
    },
  });
  const stock = await getAvailability(db, actor.businessId, variants.map((v) => v.id));
  return variants.map((v) => {
    const price = applyProductDiscount(v.prices[0]!.amountMinor, v.prices[0]!.compareAtMinor, v.product);
    const s = stock.get(v.id);
    return {
      id: v.id,
      sku: v.sku,
      label: v.product.productType === "SIMPLE" || v.combinationKey === DEFAULT_COMBINATION_KEY ? v.product.title : `${v.product.title} · ${v.title}`,
      priceMinor: price.unitPriceMinor,
      available: s && s.trackInventory ? Math.max(0, s.available) : null,
    };
  });
}

/**
 * Staff-entered Facebook/phone order (WP4.2). Same guarantees as website checkout: prices and
 * totals recomputed server-side, stock reserved under the ledger guard (no overselling against
 * website orders), customer de-duplicated by phone, idempotent on the form's key. A recent open
 * order for the same phone blocks submission until staff confirm it is not a duplicate.
 */
export async function createManualOrder(actor: StaffActor, raw: unknown): Promise<{ id: string; number: string; existing: boolean }> {
  assertCan(actor, "orders.create");
  const input = manualOrderSchema.parse(raw);
  // Entering an order as confirmed is confirming it.
  if (input.confirmNow) assertCan(actor, "orders.update");
  const businessId = actor.businessId;

  const previous = await db.order.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true, number: true, businessId: true } });
  if (previous && previous.businessId === businessId) return { id: previous.id, number: previous.number, existing: true };

  const phone = normalizeBdMobile(input.phone);
  if (!phone.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number, e.g. 01712345678" });
  const district = findDistrict(input.district);
  if (!district) throw new ValidationError("Choose a district.", { district: "Choose a district" });

  if (!input.confirmDuplicate) {
    const recent = await findRecentOpenOrders(businessId, phone.e164);
    if (recent.length) {
      const list = recent.map((o) => `${o.number} (${ORDER_STATUS_LABEL[o.status]}, ${formatMoney(o.totalMinor)})`).join(", ");
      throw new ValidationError(`This number already has an open order: ${list}. Tick "not a duplicate" to create another one.`, { confirmDuplicate: "Possible duplicate order" });
    }
  }

  const settings = await getCommerceSettings(db, businessId);
  const zone = await resolveZone(db, businessId, district.code);
  if (!zone) throw new ValidationError(`There is no delivery zone covering ${district.name}. Add one in Settings → Delivery zones.`, { district: "No delivery zone" });
  if (!settings.codEnabled || !zone.codEnabled) throw new ValidationError(`Cash on Delivery is switched off for ${district.name}.`, { district: "COD not available" });

  // Merge repeated lines for the same variant.
  const qty = new Map<string, number>();
  for (const i of input.items) qty.set(i.variantId, (qty.get(i.variantId) ?? 0) + i.quantity);
  const variants = await db.productVariant.findMany({
    where: { id: { in: [...qty.keys()] }, businessId, isActive: true, product: { status: "ACTIVE" } },
    include: {
      prices: { where: { priceList: { code: RETAIL_PRICE_LIST } } },
      options: { include: { attribute: { select: { label: true } }, option: { select: { label: true } } } },
      product: { select: { id: true, title: true, productType: true, discountType: true, discountValue: true, discountStartsAt: true, discountEndsAt: true, taxClass: { select: { rateBasisPoints: true } } } },
    },
  });
  if (variants.length !== qty.size || variants.some((v) => !v.prices[0])) throw new ValidationError("A product is no longer available. Remove it and try again.", { items: "A product is unavailable" });
  const defaultTax = await db.taxClass.findFirst({ where: { businessId, isDefault: true }, select: { rateBasisPoints: true } });

  const lines = variants.map((v) => {
    const price = applyProductDiscount(v.prices[0]!.amountMinor, v.prices[0]!.compareAtMinor, v.product);
    return {
      variant: v,
      quantity: qty.get(v.id)!,
      unitPriceMinor: price.unitPriceMinor,
      taxRateBasisPoints: v.product.taxClass?.rateBasisPoints ?? defaultTax?.rateBasisPoints ?? 0,
    };
  });
  const pricing = priceOrder({
    lines: lines.map((l) => ({ key: l.variant.id, unitPriceMinor: l.unitPriceMinor, quantity: l.quantity, taxRateBasisPoints: l.taxRateBasisPoints, weightGrams: l.variant.weightGrams })),
    pricesIncludeTax: settings.pricesIncludeTax,
    coupon: null,
    zone,
    paymentMethod: "COD",
  });
  if (settings.codMaxOrderMinor !== null && pricing.totalMinor > settings.codMaxOrderMinor) {
    throw new ValidationError(`Cash on Delivery is limited to ${formatMoney(settings.codMaxOrderMinor)} per order.`, { items: "Over the COD limit" });
  }
  const priced = new Map(pricing.lines.map((l) => [l.key, l]));
  const sold = lines.map((l) => ({ variantId: l.variant.id, productId: l.variant.product.id, productTitle: l.variant.product.title, quantity: l.quantity }));
  const blocked = blockedTitles(sold, await getProductRestrictions(businessId, sold.map((l) => l.productId)), district.code);
  if (blocked.length) throw new ValidationError(`These items cannot be delivered to ${district.name}: ${blocked.join(", ")}.`, { district: "Some items cannot be delivered here" });
  // Stock is held on component variants (a bundle is sold as one unit and stocked as its components).
  const composition = await loadStockComposition(db, businessId, sold.map((l) => l.variantId));
  const stockLines = expandStockLines(sold, composition);
  const warehouseId = await getDefaultWarehouseId(db, businessId);
  const status = input.confirmNow ? "CONFIRMED" : "PENDING_CONFIRMATION";
  // Read before the transaction; true only once the staff-scope table exists.
  const assignToSelf = await isAssignedOnly(actor);
  const sourceLabel = input.source === "FACEBOOK_MANUAL" ? "Facebook" : input.source === "PHONE" ? "phone" : "another channel";

  try {
    return await db.$transaction(async (tx) => {
      const customer = await resolveOrderCustomer(tx, businessId, { name: input.name, phoneE164: phone.e164, email: input.email || null, userId: null });
      const dateKey = orderDateKey();
      const number = `ORD-${dateKey}-${String(await nextSequenceValue(tx, businessId, `ORDER:${dateKey}`)).padStart(4, "0")}`;
      const order = await tx.order.create({
        data: {
          businessId,
          number,
          publicToken: randomBytes(24).toString("base64url"),
          source: input.source,
          status,
          paymentMethod: "COD",
          paymentStatus: "COD_UNPAID",
          customerId: customer.id,
          contactName: input.name,
          contactPhoneE164: phone.e164,
          contactEmail: input.email || null,
          shippingAddress: { recipientName: input.name, phone: phone.e164, division: district.division, district: district.code, districtName: district.name, upazila: input.upazila, area: input.area || null, addressLine: input.addressLine },
          shippingZoneName: zone.name,
          subtotalMinor: pricing.subtotalMinor,
          discountMinor: pricing.discountMinor,
          shippingMinor: pricing.shippingMinor ?? 0,
          codFeeMinor: pricing.codFeeMinor,
          taxMinor: pricing.taxMinor,
          pricesIncludeTax: pricing.pricesIncludeTax,
          totalMinor: pricing.totalMinor,
          customerNote: input.note || null,
          idempotencyKey: input.idempotencyKey,
          placedByUserId: null,
          ...(input.confirmNow ? { confirmedAt: new Date() } : {}),
          items: {
            create: lines.map((l) => {
              const p = priced.get(l.variant.id)!;
              return {
                variantId: l.variant.id,
                productId: l.variant.product.id,
                productTitle: l.variant.product.title,
                variantTitle: l.variant.product.productType === "SIMPLE" || l.variant.combinationKey === DEFAULT_COMBINATION_KEY ? "" : l.variant.title,
                sku: l.variant.sku,
                options: Object.fromEntries(l.variant.options.map((o) => [o.attribute.label, o.option.label])),
                unitPriceMinor: l.unitPriceMinor,
                quantity: l.quantity,
                discountMinor: p.discountMinor,
                taxRateBasisPoints: l.taxRateBasisPoints,
                taxMinor: p.taxMinor,
                lineTotalMinor: p.lineTotalMinor,
                unitCostMinor: unitCostOf(composition.get(l.variant.id)!),
              };
            }),
          },
          payments: { create: { method: "COD", status: "COD_UNPAID", amountMinor: pricing.totalMinor } },
          history: {
            create: [
              { toStatus: "PENDING_CONFIRMATION", actorType: "STAFF", actorId: actor.userId, note: `Entered by ${actor.name} from ${sourceLabel}` },
              ...(input.confirmNow ? [{ fromStatus: "PENDING_CONFIRMATION" as const, toStatus: "CONFIRMED" as const, actorType: "STAFF" as const, actorId: actor.userId, note: "Confirmed with the customer when entered" }] : []),
            ],
          },
        },
      });

      const short = new Set<string>();
      for (const s of stockLines) {
        try {
          await applyMovement(tx, { businessId, warehouseId, variantId: s.variantId, type: "RESERVE", onHandDelta: 0, reservedDelta: s.quantity, sourceType: "Order", sourceId: order.id, actor: { type: "STAFF", id: actor.userId } });
          await tx.stockReservation.create({ data: { orderId: order.id, variantId: s.variantId, warehouseId, quantity: s.quantity } });
        } catch (error) {
          if (!(error instanceof InsufficientStockError)) throw error;
          for (const l of lines) if (s.soldVariantIds.includes(l.variant.id)) short.add(`${l.variant.sku} (${l.variant.product.title})`);
        }
      }
      if (short.size) throw new ValidationError(`Not enough stock for: ${[...short].join(", ")}.`, { items: "Not enough stock" });

      await tx.outboxEvent.create({ data: { businessId, type: "order.placed", payload: { orderId: order.id, number, source: input.source }, idempotencyKey: `order.placed:${order.id}` } });
      await recordAudit(tx, actor, { action: "order.created_manual", entityType: "Order", entityId: order.id, after: { number, source: input.source, totalMinor: pricing.totalMinor, status } });
      if (assignToSelf) await assignCreatedOrderTx(tx, actor, order.id);
      return { id: order.id, number, existing: false };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await db.order.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true, number: true } });
      if (winner) return { ...winner, existing: true };
    }
    throw error;
  }
}

/** Throws NotFound when the order is not in the actor's business (used by pages). */
export async function assertOrderInBusiness(businessId: string, orderId: string) {
  const found = await db.order.findFirst({ where: { id: orderId, businessId }, select: { id: true } });
  if (!found) throw new NotFoundError("Order");
}
