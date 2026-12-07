import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { findDistrict } from "@/lib/bd-geo";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney, MAX_STORED_MINOR, parseMajorToMinor } from "@/lib/money";
import { normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { blockedTitles } from "@/modules/catalog/restriction-rules";
import { getProductRestrictions } from "@/modules/catalog/restriction.service";
import { orderDateKey } from "@/modules/checkout/checkout.service";
import type { ZoneRule } from "@/modules/checkout/pricing";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { applyMovement, getDefaultWarehouseId, InsufficientStockError } from "@/modules/inventory/ledger";
import { expandStockLines, loadStockComposition, unitCostOf } from "@/modules/inventory/stock-lines";
import { getCommerceSettings, resolveZone } from "@/modules/settings/commerce.service";
import { chargeOrderTx, lockAccountTx } from "./credit.service";
import { loadLineVariants, priceWholesale, pricingLines, variantTitle } from "./pricing";
import { businessDateKey, creditLimitError, minOrderError, quotePastValidity } from "./rules";

export const convertSchema = z.object({
  paymentMethod: z.enum(["CREDIT", "COD"], { message: "Choose how the order is paid" }),
  recipientName: z.string().trim().min(2, "Enter who receives the goods").max(120),
  /** Empty = the customer's own number. */
  phone: z.string().trim().max(30).optional().default(""),
  district: z.string().min(1, "Choose a district"),
  upazila: z.string().trim().min(2, "Enter the upazila or thana").max(80),
  area: z.string().trim().max(120).optional().default(""),
  addressLine: z.string().trim().min(4, "Enter the address").max(300),
  /** Empty = the zone's fee for this weight. */
  deliveryFee: z
    .string()
    .trim()
    .optional()
    .default("")
    .transform((v, ctx) => {
      if (!v) return null;
      const minor = parseMajorToMinor(v);
      if (minor === null || minor < 0 || minor > MAX_STORED_MINOR) {
        ctx.addIssue({ code: "custom", message: "Enter an amount like 500 or 500.50" });
        return z.NEVER;
      }
      return minor;
    }),
  note: z.string().trim().max(500).optional().default(""),
});

/** The agreed delivery fee instead of the zone's own calculation. */
function agreedFee(zone: ZoneRule, feeMinor: number): ZoneRule {
  return { ...zone, baseFeeMinor: feeMinor, extraPerKgMinor: 0, freeShippingThresholdMinor: null };
}

/**
 * Accepted quote → confirmed WHOLESALE order at the quoted prices. VAT, delivery and totals are worked
 * out here; minimum order and credit limit are checked while the account row is locked, and the order,
 * stock reservation, charge and balance commit together or not at all. A quote converts once.
 */
export async function convertQuote(actor: StaffActor, quoteId: string, raw: unknown): Promise<{ id: string; number: string }> {
  assertCan(actor, "wholesale.manage");
  await assertModuleEnabled(actor.businessId, "wholesale");
  // Same record limit as every other wholesale change: an order and a credit charge cannot be limited to assigned records.
  await assertBusinessWide(actor);
  const input = convertSchema.parse(raw);
  const businessId = actor.businessId;

  const quote = await db.quote.findFirst({
    where: { id: quoteId, businessId },
    include: { quoteItems: { orderBy: { id: "asc" } }, account: { select: { id: true, companyName: true, priceListId: true, customer: { select: { id: true, phoneE164: true, email: true } } } } },
  });
  if (!quote) throw new NotFoundError("Quote");
  if (quote.status !== "ACCEPTED") throw new ConflictError("Only accepted quotes can become orders.");
  if (quotePastValidity(quote.validUntil, businessDateKey())) throw new DomainError("This quote is past its valid-until date. Mark it expired and send a new one.", "QUOTE_EXPIRED");

  let phoneE164 = quote.account.customer.phoneE164;
  if (input.phone) {
    const phone = normalizeBdMobile(input.phone);
    if (!phone.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid number, e.g. 01712345678" });
    phoneE164 = phone.e164;
  }
  const district = findDistrict(input.district);
  if (!district) throw new ValidationError("Choose a district.", { district: "Choose a district" });
  const settings = await getCommerceSettings(db, businessId);
  const zone = await resolveZone(db, businessId, district.code);
  if (!zone) throw new ValidationError(`There is no delivery zone covering ${district.name}. Add one in Settings → Delivery zones.`, { district: "No delivery zone" });
  const cod = input.paymentMethod === "COD";
  if (cod && (!settings.codEnabled || !zone.codEnabled)) throw new ValidationError(`Cash on Delivery is switched off for ${district.name}.`, { paymentMethod: "COD not available" });

  const variants = await loadLineVariants(db, businessId, quote.account.priceListId, quote.quoteItems.map((i) => i.variantId));
  const lines = quote.quoteItems.map((i) => {
    const variant = variants.get(i.variantId);
    if (!variant) throw new ValidationError("A product on this quote is no longer sold. Reject the quote and make a new one.", { items: "A product is unavailable" });
    return { variant, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor };
  });
  if (lines.length === 0) throw new DomainError("This quote has no products.", "EMPTY_QUOTE");

  const pricing = priceWholesale({
    lines: pricingLines(lines),
    pricesIncludeTax: settings.pricesIncludeTax,
    coupon: null,
    zone: input.deliveryFee === null ? zone : agreedFee(zone, input.deliveryFee),
    paymentMethod: cod ? "COD" : null,
  });
  if (cod && settings.codMaxOrderMinor !== null && pricing.totalMinor > settings.codMaxOrderMinor) {
    throw new ValidationError(`Cash on Delivery is limited to ${formatMoney(settings.codMaxOrderMinor)} per order.`, { paymentMethod: "Over the COD limit" });
  }
  const priced = new Map(pricing.lines.map((l) => [l.key, l]));
  const sold = lines.map((l) => ({ variantId: l.variant.id, productId: l.variant.product.id, productTitle: l.variant.product.title, quantity: l.quantity }));
  const blocked = blockedTitles(sold, await getProductRestrictions(businessId, sold.map((l) => l.productId)), district.code);
  if (blocked.length) throw new ValidationError(`These items cannot be delivered to ${district.name}: ${blocked.join(", ")}.`, { district: "Some items cannot be delivered here" });
  const composition = await loadStockComposition(db, businessId, sold.map((l) => l.variantId));
  const stockLines = expandStockLines(sold, composition);
  const warehouseId = await getDefaultWarehouseId(db, businessId);
  const paymentStatus = cod ? "COD_UNPAID" : "PENDING";

  try {
    return await db.$transaction(async (tx) => {
      const account = await lockAccountTx(tx, businessId, quote.account.id);
      if (account.status !== "ACTIVE") throw new DomainError("The account is not active.", "ACCOUNT_NOT_ACTIVE");
      const tooSmall = minOrderError(pricing.subtotalMinor - pricing.discountMinor, account.minOrderMinor);
      if (tooSmall) throw new DomainError(tooSmall, "MIN_ORDER");
      if (!cod) {
        const overLimit = creditLimitError(account.balanceMinor, account.creditLimitMinor, BigInt(pricing.totalMinor));
        if (overLimit) throw new ValidationError(overLimit, { paymentMethod: "Over the credit limit" });
      }

      const dateKey = orderDateKey();
      const number = `ORD-${dateKey}-${String(await nextSequenceValue(tx, businessId, `ORDER:${dateKey}`)).padStart(4, "0")}`;
      const order = await tx.order.create({
        data: {
          businessId,
          number,
          publicToken: randomBytes(24).toString("base64url"),
          source: "WHOLESALE",
          status: "CONFIRMED",
          paymentMethod: input.paymentMethod,
          paymentStatus,
          customerId: account.customerId,
          contactName: input.recipientName,
          contactPhoneE164: phoneE164,
          contactEmail: quote.account.customer.email,
          shippingAddress: { recipientName: input.recipientName, phone: phoneE164, division: district.division, district: district.code, districtName: district.name, upazila: input.upazila, area: input.area || null, addressLine: input.addressLine },
          shippingZoneName: zone.name,
          currency: account.currency,
          subtotalMinor: pricing.subtotalMinor,
          discountMinor: pricing.discountMinor,
          shippingMinor: pricing.shippingMinor ?? 0,
          codFeeMinor: pricing.codFeeMinor,
          taxMinor: pricing.taxMinor,
          pricesIncludeTax: pricing.pricesIncludeTax,
          totalMinor: pricing.totalMinor,
          customerNote: input.note || null,
          idempotencyKey: `quote:${quote.id}`,
          placedByUserId: null,
          confirmedAt: new Date(),
          items: {
            create: lines.map((l) => {
              const p = priced.get(l.variant.id)!;
              return {
                variantId: l.variant.id,
                productId: l.variant.product.id,
                productTitle: l.variant.product.title,
                variantTitle: variantTitle(l.variant),
                sku: l.variant.sku,
                options: Object.fromEntries(l.variant.options.map((o) => [o.attribute.label, o.option.label])),
                unitPriceMinor: l.unitPriceMinor,
                quantity: l.quantity,
                discountMinor: p.discountMinor,
                taxRateBasisPoints: l.variant.taxRateBasisPoints,
                taxMinor: p.taxMinor,
                lineTotalMinor: p.lineTotalMinor,
                unitCostMinor: unitCostOf(composition.get(l.variant.id)!),
              };
            }),
          },
          payments: { create: { method: input.paymentMethod, status: paymentStatus, amountMinor: pricing.totalMinor } },
          history: {
            create: [
              { toStatus: "PENDING_CONFIRMATION", actorType: "STAFF", actorId: actor.userId, note: `From wholesale quote ${quote.number} (${quote.account.companyName})` },
              { fromStatus: "PENDING_CONFIRMATION", toStatus: "CONFIRMED", actorType: "STAFF", actorId: actor.userId, note: "Quote accepted by the customer" },
            ],
          },
        },
        select: { id: true },
      });

      const converted = await tx.quote.updateMany({
        where: { id: quote.id, status: "ACCEPTED", updatedAt: quote.updatedAt },
        data: { status: "CONVERTED", orderId: order.id, subtotalMinor: pricing.subtotalMinor, taxMinor: pricing.taxMinor, shippingMinor: pricing.shippingMinor ?? 0, totalMinor: pricing.totalMinor },
      });
      if (converted.count !== 1) throw new ConflictError("This quote was just changed by someone else. Reload and try again.");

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

      if (!cod) await chargeOrderTx(tx, actor, account, { id: order.id, number, totalMinor: pricing.totalMinor });

      await tx.outboxEvent.create({ data: { businessId, type: "order.placed", payload: { orderId: order.id, number, source: "WHOLESALE" }, idempotencyKey: `order.placed:${order.id}` } });
      await recordAudit(tx, actor, { action: "quote.converted", entityType: "Quote", entityId: quote.id, before: { status: "ACCEPTED", totalMinor: quote.totalMinor }, after: { status: "CONVERTED", orderNumber: number, totalMinor: pricing.totalMinor, paymentMethod: input.paymentMethod } });
      await recordAudit(tx, actor, { action: "order.created_wholesale", entityType: "Order", entityId: order.id, after: { number, source: "WHOLESALE", quote: quote.number, totalMinor: pricing.totalMinor, status: "CONFIRMED", paymentMethod: input.paymentMethod } });
      return { id: order.id, number };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    // The order's idempotency key is the quote: a second conversion at the same moment ends here.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This quote was just converted. Reload the page.");
    throw error;
  }
}
