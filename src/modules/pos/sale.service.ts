import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { isUniqueViolationOn } from "@/lib/db/unique";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney, MAX_STORED_MINOR, parseMajorToMinor } from "@/lib/money";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { RETAIL_PRICE_LIST } from "@/modules/catalog/defaults";
import { applyProductDiscount } from "@/modules/catalog/discount";
import { orderDateKey } from "@/modules/checkout/checkout.service";
import { priceOrder } from "@/modules/checkout/pricing";
import { resolveOrderCustomer } from "@/modules/customers/customer.service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertLocationAllowed, assertWarehouseAllowed, scopedAssignees, scopedLocationIds } from "@/modules/identity/scope";
import { applyMovement, InsufficientStockError } from "@/modules/inventory/ledger";
import { issueCreditNoteTx } from "@/modules/invoices/invoice.service";
import { applyOrderTransition } from "@/modules/orders/order-workflow";
import { becomesRefunded, paymentRefundableMinor } from "@/modules/payments/refund.rules";
import { OPEN_RETURN, orderStatusAfterReturn, RETURNABLE_ORDER, returnableQuantity, shouldRestock, validateReturnLines } from "@/modules/returns/rules";
import { getCommerceSettings } from "@/modules/settings/commerce.service";
import { changeDue, exactMatch, MAX_POS_LINES, MAX_POS_QUANTITY, POS_RETURN_CONDITIONS, posRefundMinor, posReturnPath, WALK_IN_NAME, WALK_IN_PHONE, type PosItem } from "./rules";
import { lockOpenShift, requireOpenShift } from "./shift.service";

type Tx = Prisma.TransactionClient;

const SEARCH_LIMIT = 20;

const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Please reload the page and try again");

/** Sellable in the retail price list, whatever the search. */
const sellable = (businessId: string): Prisma.ProductVariantWhereInput => ({ businessId, isActive: true, product: { status: "ACTIVE" }, prices: { some: { priceList: { code: RETAIL_PRICE_LIST } } } });

const variantSelect = (warehouseId: string) =>
  ({
    id: true,
    sku: true,
    barcode: true,
    title: true,
    weightGrams: true,
    costMinor: true,
    trackInventory: true,
    prices: { where: { priceList: { code: RETAIL_PRICE_LIST } }, select: { amountMinor: true, compareAtMinor: true } },
    stock: { where: { warehouseId }, select: { onHand: true, reserved: true } },
    options: { select: { attribute: { select: { label: true } }, option: { select: { label: true } } } },
    product: { select: { id: true, title: true, productType: true, discountType: true, discountValue: true, discountStartsAt: true, discountEndsAt: true, taxClass: { select: { rateBasisPoints: true } } } },
  }) satisfies Prisma.ProductVariantSelect;

type PosVariant = Prisma.ProductVariantGetPayload<{ select: ReturnType<typeof variantSelect> }>;

function toItem(v: PosVariant, defaultRate: number): PosItem {
  const price = v.prices[0]!;
  const stock = v.stock[0];
  return {
    variantId: v.id,
    sku: v.sku,
    barcode: v.barcode,
    label: v.product.productType === "SIMPLE" ? v.product.title : `${v.product.title} · ${v.title}`,
    unitPriceMinor: applyProductDiscount(price.amountMinor, price.compareAtMinor, v.product).unitPriceMinor,
    taxRateBasisPoints: v.product.taxClass?.rateBasisPoints ?? defaultRate,
    available: v.trackInventory ? Math.max(0, (stock?.onHand ?? 0) - (stock?.reserved ?? 0)) : null,
    isBundle: v.product.productType === "BUNDLE",
  };
}

async function defaultTaxRate(businessId: string) {
  return (await db.taxClass.findFirst({ where: { businessId, isDefault: true }, select: { rateBasisPoints: true } }))?.rateBasisPoints ?? 0;
}

/**
 * Barcode, SKU or title lookup for the sell screen, with this location's stock. `exact` is the item
 * a scanner meant (full barcode or SKU).
 */
export async function searchPosItems(actor: StaffActor, rawQuery: unknown): Promise<{ exact: PosItem | null; items: PosItem[] }> {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const q = z.string().trim().min(1, "Scan or type a barcode, SKU or name").max(100).parse(rawQuery);
  const shift = await requireOpenShift(actor);
  const select = variantSelect(shift.register.location.warehouseId);
  const base = sellable(actor.businessId);
  const insensitive = "insensitive" as const;
  const [exactRows, rows, rate] = await Promise.all([
    db.productVariant.findMany({ where: { AND: [base, { OR: [{ barcode: { equals: q, mode: insensitive } }, { sku: { equals: q, mode: insensitive } }] }] }, select, take: 2 }),
    db.productVariant.findMany({
      where: { AND: [base, { OR: [{ sku: { contains: q, mode: insensitive } }, { barcode: { contains: q, mode: insensitive } }, { product: { title: { contains: q, mode: insensitive } } }, { title: { contains: q, mode: insensitive } }] }] },
      select,
      orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
      take: SEARCH_LIMIT,
    }),
    defaultTaxRate(actor.businessId),
  ]);
  return { exact: exactMatch(exactRows.map((v) => toItem(v, rate)), q), items: rows.map((v) => toItem(v, rate)) };
}

/** What the sell screen needs to total a cart exactly as the server will. */
export async function getSellSettings(actor: StaffActor) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  return { pricesIncludeTax: (await getCommerceSettings(db, actor.businessId)).pricesIncludeTax };
}

const saleSchema = z.object({
  items: z
    .array(z.object({ variantId: z.string().min(1), quantity: z.coerce.number().int("Whole units only").min(1, "At least 1").max(MAX_POS_QUANTITY, `At most ${MAX_POS_QUANTITY}`) }))
    .min(1, "Add at least one item")
    .max(MAX_POS_LINES),
  phone: z.string().trim().max(30).optional().default(""),
  name: z.string().trim().max(120).optional().default(""),
  tendered: z.string().trim(),
  /** The total the cashier asked the customer for; a price change since then must be seen first. */
  expectedTotalMinor: z.number().int().min(0),
  idempotencyKey,
  /** D-061: the till takes cash only. Any other method is refused, never recorded as cash. */
  paymentMethod: z.literal("CASH", "The till takes cash only.").optional(),
});

export interface PosSaleResult {
  orderId: string;
  number: string;
  totalMinor: number;
  changeMinor: number;
  existing: boolean;
}

async function findSaleByKey(actor: StaffActor, key: string, expectedTotalMinor: number): Promise<PosSaleResult | null> {
  const order = await db.order.findUnique({ where: { idempotencyKey: key }, select: { id: true, number: true, businessId: true, totalMinor: true, posSale: { select: { changeMinor: true, shift: { select: { cashierId: true } } } } } });
  if (!order) return null;
  if (order.businessId !== actor.businessId || order.posSale?.shift.cashierId !== actor.userId || order.totalMinor !== expectedTotalMinor) throw new ConflictError("This sale form was already used. Reload the page and start a new sale.");
  return { orderId: order.id, number: order.number, totalMinor: order.totalMinor, changeMinor: order.posSale.changeMinor, existing: true };
}

/**
 * Completes a cash sale: one delivered, paid order with price, tax and cost snapshots, a CASH
 * payment, and SALE movements that take on-hand stock from the location's warehouse under the ledger
 * guard (units reserved for online orders cannot be sold). No customer message is triggered. Each
 * tracked line also gets a CONSUMED reservation row, which is how the returns service knows where
 * to restock a later return. Re-sending the same key returns the sale that was already stored.
 */
export async function completeSale(actor: StaffActor, raw: unknown): Promise<PosSaleResult> {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const input = saleSchema.parse(raw);
  const { businessId } = actor;
  const previous = await findSaleByKey(actor, input.idempotencyKey, input.expectedTotalMinor);
  if (previous) return previous;

  const shift = await requireOpenShift(actor);
  const location = shift.register.location;
  const { warehouseId } = location;

  const tenderedMinor = parseMajorToMinor(input.tendered);
  if (tenderedMinor === null || tenderedMinor < 0 || tenderedMinor > MAX_STORED_MINOR) throw new ValidationError("Enter the cash received.", { tendered: "Enter an amount like 1000 or 1000.50" });

  let phoneE164: string | null = null;
  if (input.phone) {
    const phone = normalizeBdMobile(input.phone);
    if (!phone.ok) throw new ValidationError("Enter a valid Bangladesh mobile number, or leave it empty.", { phone: "Enter a valid mobile number, e.g. 01712345678" });
    phoneE164 = phone.e164;
  }

  const qty = new Map<string, number>();
  for (const i of input.items) qty.set(i.variantId, (qty.get(i.variantId) ?? 0) + i.quantity);
  // Sorted, so two tills selling the same items always lock stock rows in the same order.
  const [settings, rate, variants] = await Promise.all([
    getCommerceSettings(db, businessId),
    defaultTaxRate(businessId),
    db.productVariant.findMany({ where: { AND: [sellable(businessId), { id: { in: [...qty.keys()] } }] }, select: variantSelect(warehouseId), orderBy: { id: "asc" } }),
  ]);
  if (variants.length !== qty.size) throw new ValidationError("An item is no longer for sale. Remove it and try again.", { items: "An item is no longer for sale" });
  const bundle = variants.find((v) => v.product.productType === "BUNDLE");
  if (bundle) throw new ValidationError(`${bundle.product.title} is a bundle. Bundles cannot be sold at the till; sell its components separately.`, { items: "Bundles cannot be sold at the till" });

  const lines = variants.map((v) => ({ variant: v, item: toItem(v, rate), quantity: qty.get(v.id)! }));
  const pricing = priceOrder({
    lines: lines.map((l) => ({ key: l.variant.id, unitPriceMinor: l.item.unitPriceMinor, quantity: l.quantity, taxRateBasisPoints: l.item.taxRateBasisPoints, weightGrams: l.variant.weightGrams })),
    pricesIncludeTax: settings.pricesIncludeTax,
    coupon: null,
    zone: null,
    paymentMethod: null,
  });
  if (pricing.totalMinor !== input.expectedTotalMinor) {
    throw new ConflictError(`The total is now ${formatMoney(pricing.totalMinor)} because a price changed. Remove the changed items, add them again and tell the customer.`);
  }
  const changeMinor = changeDue(pricing.totalMinor, tenderedMinor);
  if (changeMinor === null) throw new ValidationError("The cash received does not cover the total.", { tendered: `At least ${formatMoney(pricing.totalMinor)}` });
  const priced = new Map(pricing.lines.map((l) => [l.key, l]));

  try {
    return await db.$transaction(async (tx) => {
      await lockOpenShift(tx, shift.id, "Your shift was closed. Open a new shift to sell.");
      let contactName = WALK_IN_NAME;
      if (phoneE164) {
        // Without customers.view the number must not reveal who it belongs to, or whether it is known.
        const known = can(actor, "customers.view") ? await tx.customer.findUnique({ where: { businessId_phoneE164: { businessId, phoneE164 } }, select: { name: true } }) : null;
        contactName = input.name || known?.name || "";
        if (contactName.length < 2) throw new ValidationError("Enter the customer's name, or clear the number.", { name: "Enter the customer's name" });
      }
      const contactPhone = phoneE164 ?? WALK_IN_PHONE;
      const customer = await resolveOrderCustomer(tx, businessId, { name: contactName, phoneE164: contactPhone, email: null, userId: null });
      const now = new Date();
      const dateKey = orderDateKey(now);
      const number = `ORD-${dateKey}-${String(await nextSequenceValue(tx, businessId, `ORDER:${dateKey}`)).padStart(4, "0")}`;
      const order = await tx.order.create({
        data: {
          businessId,
          number,
          publicToken: randomBytes(24).toString("base64url"),
          source: "POS",
          status: "DELIVERED",
          paymentMethod: "CASH",
          paymentStatus: "PAID",
          customerId: customer.id,
          contactName,
          contactPhoneE164: contactPhone,
          // Nothing is delivered: the address is the shop, in the shape other pages expect.
          shippingAddress: { recipientName: contactName, phone: contactPhone, division: "", district: "", districtName: "In store", upazila: location.name, area: null, addressLine: "Sold at the till" },
          shippingZoneName: "In store",
          subtotalMinor: pricing.subtotalMinor,
          discountMinor: pricing.discountMinor,
          shippingMinor: 0,
          codFeeMinor: 0,
          taxMinor: pricing.taxMinor,
          pricesIncludeTax: pricing.pricesIncludeTax,
          totalMinor: pricing.totalMinor,
          idempotencyKey: input.idempotencyKey,
          placedByUserId: null,
          placedAt: now,
          confirmedAt: now,
          deliveredAt: now,
          items: {
            create: lines.map((l) => {
              const p = priced.get(l.variant.id)!;
              return {
                variantId: l.variant.id,
                productId: l.variant.product.id,
                productTitle: l.variant.product.title,
                variantTitle: l.variant.product.productType === "SIMPLE" ? "" : l.variant.title,
                sku: l.variant.sku,
                options: Object.fromEntries(l.variant.options.map((o) => [o.attribute.label, o.option.label])),
                unitPriceMinor: l.item.unitPriceMinor,
                quantity: l.quantity,
                discountMinor: p.discountMinor,
                taxRateBasisPoints: l.item.taxRateBasisPoints,
                taxMinor: p.taxMinor,
                lineTotalMinor: p.lineTotalMinor,
                unitCostMinor: l.variant.costMinor,
              };
            }),
          },
          payments: { create: { method: "CASH", status: "PAID", amountMinor: pricing.totalMinor, collectedAt: now, reference: shift.number } },
          history: { create: { toStatus: "DELIVERED", actorType: "STAFF", actorId: actor.userId, note: `Sold at ${location.name}, ${shift.register.name} (${shift.number})` } },
          posSale: { create: { shiftId: shift.id, tenderedMinor, changeMinor } },
        },
      });

      const short: string[] = [];
      for (const l of lines) {
        if (!l.variant.trackInventory) continue;
        try {
          await applyMovement(tx, {
            businessId,
            warehouseId,
            variantId: l.variant.id,
            type: "SALE",
            onHandDelta: -l.quantity,
            unitCostMinor: l.variant.costMinor,
            reason: "POS sale",
            sourceType: "Order",
            sourceId: order.id,
            actor: { type: "STAFF", id: actor.userId },
          });
          await tx.stockReservation.create({ data: { orderId: order.id, variantId: l.variant.id, warehouseId, quantity: l.quantity, status: "CONSUMED", closedAt: now } });
        } catch (error) {
          if (error instanceof InsufficientStockError) short.push(`${l.item.label} (${l.item.sku})`);
          else throw error;
        }
      }
      if (short.length) throw new ValidationError(`Not enough stock here for: ${short.join(", ")}. Units reserved for online orders cannot be sold.`, { items: "Not enough stock" });

      await recordAudit(tx, actor, { action: "pos.sale", entityType: "Order", entityId: order.id, after: { number, shift: shift.number, totalMinor: pricing.totalMinor, tenderedMinor, changeMinor } });
      return { orderId: order.id, number, totalMinor: pricing.totalMinor, changeMinor, existing: false };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await findSaleByKey(actor, input.idempotencyKey, input.expectedTotalMinor);
      if (winner) return winner;
    }
    throw error;
  }
}

/** Units of each order line already held by open or completed returns. */
async function returnedUnits(tx: Tx, orderId: string) {
  const rows = await tx.returnItem.findMany({ where: { returnRequest: { orderId, status: { in: [...OPEN_RETURN, "COMPLETED"] } } }, select: { orderItemId: true, quantity: true } });
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.orderItemId, (map.get(r.orderItemId) ?? 0) + r.quantity);
  return map;
}

/** Cashiers see receipts of their own shifts; pos.manage sees every one in their location and record scope. */
async function visibleSale(actor: StaffActor): Promise<Prisma.OrderWhereInput> {
  const [locationIds, scoped] = await Promise.all([scopedLocationIds(actor), scopedAssignees(actor)]);
  const cashiers = can(actor, "pos.manage") ? scoped : [actor.userId];
  return {
    businessId: actor.businessId,
    posSale: { is: { shift: { ...(locationIds ? { register: { locationId: { in: locationIds } } } : {}), ...(cashiers ? { cashierId: { in: cashiers } } : {}) } } },
  };
}

export const RECEIPTS_PAGE_SIZE = 50;

/** Past receipts by number, customer or day. Staff who only see masked numbers may search a full number, not parts of one. */
export async function listReceipts(actor: StaffActor, filters: { q?: string; day?: string; page?: number }) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const page = Math.max(1, Math.floor(filters.page ?? 1) || 1);
  const q = filters.q?.trim().slice(0, 100);
  const phone = q ? normalizeBdMobile(q) : null;
  const start = filters.day && /^\d{4}-\d{2}-\d{2}$/.test(filters.day) ? new Date(`${filters.day}T00:00:00+06:00`) : null;
  const where: Prisma.OrderWhereInput = {
    AND: [
      await visibleSale(actor),
      q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { contactName: { contains: q, mode: "insensitive" } }, ...(phone?.ok ? [{ contactPhoneE164: phone.e164 }] : [])] } : {},
      start && !Number.isNaN(start.getTime()) ? { placedAt: { gte: start, lt: new Date(start.getTime() + 86_400_000) } } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    db.order.findMany({
      where,
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * RECEIPTS_PAGE_SIZE,
      take: RECEIPTS_PAGE_SIZE,
      select: { id: true, number: true, status: true, placedAt: true, contactName: true, totalMinor: true, currency: true, posSale: { select: { shift: { select: { id: true, number: true, register: { select: { name: true, location: { select: { name: true } } } } } } } } },
    }),
    db.order.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / RECEIPTS_PAGE_SIZE)) };
}

export async function getReceipt(actor: StaffActor, orderId: string) {
  assertCan(actor, "pos.sell");
  await assertModuleEnabled(actor.businessId, "pos");
  const order = await db.order.findFirst({
    where: { id: orderId, ...(await visibleSale(actor)) },
    include: {
      items: { orderBy: { id: "asc" } },
      refunds: { where: { status: "SUCCEEDED" }, orderBy: { createdAt: "asc" }, select: { id: true, number: true, amountMinor: true, createdAt: true } },
      posSale: { include: { shift: { include: { register: { include: { location: true } } } } } },
    },
  });
  if (!order?.posSale) throw new NotFoundError("Receipt");
  const { shift } = order.posSale;
  const [returned, settings, cashier] = await Promise.all([
    returnedUnits(db, order.id),
    db.businessSettings.findUnique({ where: { businessId: actor.businessId }, select: { storeName: true, vatRegistrationNumber: true, supportPhone: true } }),
    db.user.findUnique({ where: { id: shift.cashierId }, select: { name: true } }),
  ]);
  const walkIn = order.contactPhoneE164 === WALK_IN_PHONE;
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    placedAt: order.placedAt,
    currency: order.currency,
    customerName: order.contactName,
    customerPhone: walkIn ? null : can(actor, "customers.pii") ? order.contactPhoneE164 : maskPhone(order.contactPhoneE164),
    subtotalMinor: order.subtotalMinor,
    taxMinor: order.taxMinor,
    pricesIncludeTax: order.pricesIncludeTax,
    totalMinor: order.totalMinor,
    tenderedMinor: order.posSale.tenderedMinor,
    changeMinor: order.posSale.changeMinor,
    items: order.items.map((i) => ({
      id: i.id,
      label: i.variantTitle ? `${i.productTitle} (${i.variantTitle})` : i.productTitle,
      sku: i.sku,
      quantity: i.quantity,
      unitPriceMinor: i.unitPriceMinor,
      lineTotalMinor: i.lineTotalMinor,
      returned: returned.get(i.id) ?? 0,
      returnable: returnableQuantity({ orderItemId: i.id, ordered: i.quantity, alreadyReturned: returned.get(i.id) ?? 0 }),
    })),
    refunds: order.refunds,
    shift: { id: shift.id, number: shift.number, open: shift.status === "OPEN" },
    register: shift.register.name,
    location: { name: shift.register.location.name, address: shift.register.location.address, phone: shift.register.location.phone },
    cashierName: cashier?.name ?? "—",
    store: { name: settings?.storeName ?? "", vatRegistrationNumber: settings?.vatRegistrationNumber ?? null, phone: settings?.supportPhone ?? null },
    canReturn: can(actor, "pos.manage") && shift.status === "OPEN" && RETURNABLE_ORDER.has(order.status),
  };
}

const returnSchema = z.object({
  lines: z.array(z.object({ orderItemId: z.string().min(1), quantity: z.coerce.number().int("Whole units only").min(0), condition: z.enum(POS_RETURN_CONDITIONS) })).min(1).max(MAX_POS_LINES),
  reason: z.string().trim().min(3, "Give a reason").max(200),
  idempotencyKey,
});

export interface PosReturnResult {
  number: string;
  refundMinor: number;
  existing: boolean;
}

/** The unique index on return_requests."idempotencyKey" (migration 20261207090000_return_request_idempotency). */
const RETURN_KEY_INDEX = { index: "return_requests_idempotencyKey_key", table: "return_requests", fields: ["idempotencyKey"] } as const;

/**
 * The till return already recorded for this request key, if any. The key is kept on the return
 * itself (so a return with nothing to refund is found too); till returns recorded before that
 * carry it on their refund only.
 */
async function findTillReturnByKey(client: Tx, key: string): Promise<PosReturnResult | null> {
  const ret = await client.returnRequest.findUnique({ where: { idempotencyKey: key }, select: { number: true, refundMinor: true } });
  if (ret) return { number: ret.number, refundMinor: ret.refundMinor ?? 0, existing: true };
  const refund = await client.refund.findUnique({ where: { idempotencyKey: key }, select: { amountMinor: true, return: { select: { number: true } } } });
  return refund ? { number: refund.return?.number ?? "", refundMinor: refund.amountMinor, existing: true } : null;
}

/**
 * Takes goods back at the till, for a sale of a shift that is still open, and pays the customer from
 * that shift's drawer. Recorded as a completed return (so the Returns page and this one share the
 * "never more than was sold" limit) with a completed CASH refund. Resaleable units go back to the
 * warehouse they were sold from. The status changes pass through the same transitions as any
 * return; none of them, and no return event, messages the customer.
 */
export async function returnSale(actor: StaffActor, orderId: string, raw: unknown): Promise<PosReturnResult> {
  assertCan(actor, "pos.manage");
  await assertModuleEnabled(actor.businessId, "pos");
  const input = returnSchema.parse(raw);
  const chosen = input.lines.filter((l) => l.quantity > 0);
  const sale = await db.order.findFirst({
    where: { id: orderId, ...(await visibleSale(actor)) },
    select: { id: true, posSale: { select: { shiftId: true, shift: { select: { register: { select: { location: { select: { id: true, warehouseId: true } } } } } } } } },
  });
  if (!sale?.posSale) throw new NotFoundError("Sale");
  const { shiftId } = sale.posSale;
  await assertLocationAllowed(actor, sale.posSale.shift.register.location.id);
  await assertWarehouseAllowed(actor, sale.posSale.shift.register.location.warehouseId);
  const refundKey = `pos-return:${sale.id}:${input.idempotencyKey}`;

  return db.$transaction(async (tx) => {
    // A repeat of a return that already went through answers with it, even after the shift was closed since.
    const earlier = await findTillReturnByKey(tx, refundKey);
    if (earlier) return earlier;
    await lockOpenShift(tx, shiftId, "The shift of this sale is closed. Open a return on the Returns page instead.");
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${sale.id} FOR UPDATE`;
    // Checked again under the locks: two copies of the same form sent at once.
    const done = await findTillReturnByKey(tx, refundKey);
    if (done) return done;

    const order = await tx.order.findUniqueOrThrow({ where: { id: sale.id }, include: { items: true, reservations: true, payments: true, refunds: true, invoice: { select: { id: true } } } });
    if (!RETURNABLE_ORDER.has(order.status)) throw new DomainError("This sale cannot be returned now: it is fully returned, or has a return in progress.", "NOT_RETURNABLE");
    const already = await returnedUnits(tx, order.id);
    const errors = validateReturnLines(order.items.map((i) => ({ orderItemId: i.id, ordered: i.quantity, alreadyReturned: already.get(i.id) ?? 0 })), chosen);
    if (Object.keys(errors).length) throw new ValidationError(errors._ ?? "Check the quantities to return.", Object.fromEntries(Object.entries(errors).map(([k, v]) => [k === "_" ? "lines" : `qty.${k}`, v])));

    const lines = chosen.map((l) => ({ ...l, item: order.items.find((i) => i.id === l.orderItemId)! }));
    const payment = order.payments.find((p) => p.method === "CASH");
    if (!payment) throw new DomainError("This sale has no cash payment.", "NO_PAYMENT");
    const worth = posRefundMinor(lines.map((l) => ({ lineTotalMinor: l.item.lineTotalMinor, ordered: l.item.quantity, alreadyReturned: already.get(l.item.id) ?? 0, quantity: l.quantity })));
    // Money already refunded another way (goodwill, bank) is never paid out twice.
    const refundMinor = Math.min(worth, paymentRefundableMinor(payment, order.payments, order.refunds));

    const now = new Date();
    const number = formatDocumentNumber("RMA", await nextSequenceValue(tx, actor.businessId, "RETURN"));
    const restockable = lines.map((l) => {
      const reservation = l.item.variantId ? order.reservations.find((r) => r.variantId === l.item.variantId && r.status === "CONSUMED") : undefined;
      return { ...l, reservation, restock: shouldRestock(l.condition) && !!reservation };
    });
    const ret = await tx.returnRequest.create({
      data: {
        businessId: actor.businessId,
        number,
        orderId: order.id,
        status: "COMPLETED",
        reason: input.reason,
        requestedBy: "STAFF",
        requestedById: actor.userId,
        resolution: refundMinor > 0 ? "REFUND" : "NO_REFUND",
        resolutionNote: "Returned at the till",
        refundMinor,
        idempotencyKey: refundKey,
        decidedById: actor.userId,
        decidedAt: now,
        receivedAt: now,
        closedAt: now,
        items: { create: restockable.map((l) => ({ orderItemId: l.orderItemId, quantity: l.quantity, condition: l.condition, restock: l.restock })) },
      },
    });

    const restocked: string[] = [];
    for (const l of [...restockable].sort((a, b) => (a.item.variantId ?? "").localeCompare(b.item.variantId ?? ""))) {
      if (!l.restock || !l.reservation) continue;
      await applyMovement(tx, {
        businessId: actor.businessId,
        warehouseId: l.reservation.warehouseId,
        variantId: l.reservation.variantId,
        type: "RETURN_RESTOCK",
        onHandDelta: l.quantity,
        sourceType: "ReturnRequest",
        sourceId: ret.id,
        reason: `Return ${number} at the till`,
        actor: { type: "STAFF", id: actor.userId },
      });
      restocked.push(`${l.quantity}× ${l.item.sku}`);
    }

    // Overall outcome across completed returns, including this one.
    const completed = await tx.returnItem.findMany({ where: { returnRequest: { orderId: order.id, status: "COMPLETED" } }, select: { orderItemId: true, quantity: true } });
    const outcome = orderStatusAfterReturn(order.items.map((i) => ({ ordered: i.quantity, returnedTotal: completed.filter((c) => c.orderItemId === i.id).reduce((n, c) => n + c.quantity, 0) })));
    const path = posReturnPath(order.status, outcome);
    if (!path) throw new DomainError("This sale cannot be returned now.", "NOT_RETURNABLE");
    for (const to of path) await applyOrderTransition(tx, { kind: "staff", actor }, order.id, { to, note: `${number} at the till: ${input.reason}` });

    if (refundMinor > 0) {
      const refundNumber = formatDocumentNumber("RFD", await nextSequenceValue(tx, actor.businessId, "REFUND"));
      const refund = await tx.refund.create({
        data: {
          businessId: actor.businessId,
          number: refundNumber,
          orderId: order.id,
          paymentId: payment.id,
          returnId: ret.id,
          posShiftId: shiftId,
          method: "CASH",
          status: "SUCCEEDED",
          currency: order.currency,
          amountMinor: refundMinor,
          reason: input.reason,
          idempotencyKey: refundKey,
          requestedById: actor.userId,
          completedById: actor.userId,
          completedAt: now,
        },
      });
      await recordAudit(tx, actor, { action: "refund.paid_out", entityType: "Refund", entityId: refund.id, after: { number: refundNumber, amountMinor: refundMinor, method: "CASH", returnId: ret.id, posShiftId: shiftId }, reason: input.reason });
      if (becomesRefunded(payment, [...order.refunds, refund])) {
        const updated = await tx.payment.updateMany({ where: { id: payment.id, status: "PAID" }, data: { status: "REFUNDED" } });
        if (updated.count !== 1) throw new ConflictError("This payment was just changed by someone else. Reload and try again.");
        await tx.order.updateMany({ where: { id: order.id, paymentStatus: "PAID" }, data: { paymentStatus: "REFUNDED" } });
        await recordAudit(tx, actor, { action: "payment.refunded", entityType: "Payment", entityId: payment.id, before: { status: "PAID" }, after: { status: "REFUNDED", orderNumber: order.number } });
      }
      if (order.invoice) await issueCreditNoteTx(tx, actor, { invoiceId: order.invoice.id, returnId: ret.id, amountMinor: refundMinor, reason: `Return ${number} (cash refund at the till)` });
    }
    await recordAudit(tx, actor, {
      action: "pos.return",
      entityType: "Order",
      entityId: order.id,
      after: { return: number, outcome, refundMinor, restocked, lines: lines.map((l) => ({ sku: l.item.sku, quantity: l.quantity, condition: l.condition })) },
      reason: input.reason,
    });
    return { number, refundMinor, existing: false };
  }, HEAVY_TRANSACTION).catch(async (error: unknown) => {
    // Backstop for two copies of the same form that both got past the checks: the unique key on the
    // return lets only one through, and the other answers with the one that was recorded. Any other
    // unique-key error (or this one with no recorded return to show) is re-thrown unchanged.
    if (isUniqueViolationOn(error, RETURN_KEY_INDEX)) {
      const winner = await findTillReturnByKey(db, refundKey);
      if (winner) return winner;
    }
    throw error;
  });
}
