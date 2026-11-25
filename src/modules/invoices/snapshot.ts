/**
 * Invoice snapshot (stored in invoices.snapshot). Built once at issue time from the order's own
 * immutable snapshots and the seller settings, so editing the catalog, the order contact or the
 * business name later never changes an issued invoice (FR-INVOC-01, MVP criterion 8).
 */
import { z } from "zod";

export const INVOICE_SNAPSHOT_VERSION = 1;

export const invoiceSnapshotSchema = z.object({
  version: z.literal(INVOICE_SNAPSHOT_VERSION),
  orderNumber: z.string(),
  placedAt: z.string(),
  currency: z.string(),
  seller: z.object({ name: z.string(), vatRegistrationNumber: z.string().nullable(), phone: z.string().nullable(), email: z.string().nullable() }),
  buyer: z.object({ name: z.string(), phone: z.string(), email: z.string().nullable(), address: z.string() }),
  lines: z.array(
    z.object({
      description: z.string(),
      sku: z.string(),
      quantity: z.number().int(),
      unitPriceMinor: z.number().int(),
      discountMinor: z.number().int(),
      taxRateBasisPoints: z.number().int(),
      taxMinor: z.number().int(),
      lineTotalMinor: z.number().int(),
    }),
  ),
  subtotalMinor: z.number().int(),
  discountMinor: z.number().int(),
  shippingMinor: z.number().int(),
  codFeeMinor: z.number().int(),
  taxMinor: z.number().int(),
  pricesIncludeTax: z.boolean(),
  totalMinor: z.number().int(),
  paymentMethod: z.string(),
});

export type InvoiceSnapshot = z.infer<typeof invoiceSnapshotSchema>;

export interface SnapshotOrder {
  number: string;
  placedAt: Date;
  currency: string;
  contactName: string;
  contactPhoneE164: string;
  contactEmail: string | null;
  shippingAddress: unknown;
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  codFeeMinor: number;
  taxMinor: number;
  pricesIncludeTax: boolean;
  totalMinor: number;
  paymentMethod: string;
  items: {
    productTitle: string;
    variantTitle: string;
    sku: string;
    quantity: number;
    unitPriceMinor: number;
    discountMinor: number;
    taxRateBasisPoints: number;
    taxMinor: number;
    lineTotalMinor: number;
  }[];
}

export interface SnapshotSeller {
  storeName: string;
  vatRegistrationNumber: string | null;
  supportPhone: string | null;
  supportEmail: string | null;
}

function addressLine(address: unknown): string {
  const a = (address ?? {}) as Record<string, unknown>;
  return [a.addressLine, a.area, a.upazila, a.districtName ?? a.district]
    .filter((p): p is string => typeof p === "string" && p.trim() !== "")
    .join(", ");
}

export function buildInvoiceSnapshot(order: SnapshotOrder, seller: SnapshotSeller): InvoiceSnapshot {
  return {
    version: INVOICE_SNAPSHOT_VERSION,
    orderNumber: order.number,
    placedAt: order.placedAt.toISOString(),
    currency: order.currency,
    seller: { name: seller.storeName, vatRegistrationNumber: seller.vatRegistrationNumber, phone: seller.supportPhone, email: seller.supportEmail },
    buyer: { name: order.contactName, phone: order.contactPhoneE164, email: order.contactEmail, address: addressLine(order.shippingAddress) },
    lines: order.items.map((i) => ({
      description: i.variantTitle ? `${i.productTitle} (${i.variantTitle})` : i.productTitle,
      sku: i.sku,
      quantity: i.quantity,
      unitPriceMinor: i.unitPriceMinor,
      discountMinor: i.discountMinor,
      taxRateBasisPoints: i.taxRateBasisPoints,
      taxMinor: i.taxMinor,
      lineTotalMinor: i.lineTotalMinor,
    })),
    subtotalMinor: order.subtotalMinor,
    discountMinor: order.discountMinor,
    shippingMinor: order.shippingMinor,
    codFeeMinor: order.codFeeMinor,
    taxMinor: order.taxMinor,
    pricesIncludeTax: order.pricesIncludeTax,
    totalMinor: order.totalMinor,
    paymentMethod: order.paymentMethod,
  };
}

/**
 * Totals check: the invoice must add up the same way the order did (pricing.ts definitions).
 * Returns the problems found; empty when consistent.
 */
export function invoiceTotalsProblems(s: InvoiceSnapshot): string[] {
  const problems: string[] = [];
  const lineSum = s.lines.reduce((n, l) => n + l.unitPriceMinor * l.quantity, 0);
  if (lineSum !== s.subtotalMinor) problems.push(`line subtotal ${lineSum} ≠ subtotal ${s.subtotalMinor}`);
  const expected = s.subtotalMinor - s.discountMinor + s.shippingMinor + s.codFeeMinor + (s.pricesIncludeTax ? 0 : s.taxMinor);
  if (expected !== s.totalMinor) problems.push(`computed total ${expected} ≠ total ${s.totalMinor}`);
  return problems;
}

/** Reads a stored snapshot; null when it is missing or of an unknown shape. */
export function readInvoiceSnapshot(raw: unknown): InvoiceSnapshot | null {
  const parsed = invoiceSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
