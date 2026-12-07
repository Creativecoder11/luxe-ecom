import { describe, expect, it } from "vitest";
import { unsupportedCharacters, wrapText, textWidth, PdfDocument } from "@/lib/pdf";
import { buildSale, type SaleFacts } from "@/modules/accounting/posting-rules";
import { MAX_TAG_LENGTH, normalizeTag, parseTags, tagLabel } from "@/modules/catalog/tags";
import { buildInvoicePdf, pdfMoney } from "@/modules/invoices/invoice-pdf";
import type { InvoiceSnapshot } from "@/modules/invoices/snapshot";
import { advanceBlockedReason, advancesPaidMinor, maxAdvanceMinor, readAdvanceConfig, type AdvanceOrder } from "@/modules/payments/advance.rules";
import { onlinePaymentError } from "@/modules/payments/gateway.rules";

describe("advance payments", () => {
  const on = { enabled: true, maxPercent: 50 };
  const order = (over: Partial<AdvanceOrder> = {}): AdvanceOrder => ({
    status: "CONFIRMED",
    paymentMethod: "COD",
    paymentStatus: "COD_UNPAID",
    totalMinor: 100_000,
    payments: [{ id: "cod", method: "COD", status: "COD_UNPAID", amountMinor: 100_000 }],
    hasLiveShipment: false,
    ...over,
  });
  const advance = (amountMinor: number, status: "PAID" | "VOID" = "PAID") => ({ id: "adv_1", method: "CASH" as const, status, amountMinor });

  it("is off unless it is switched on with a valid limit", () => {
    expect(readAdvanceConfig({})).toEqual({ enabled: false, maxPercent: 90 });
    expect(readAdvanceConfig({ ADVANCE_PAYMENTS_ENABLED: "yes" }).enabled).toBe(false);
    expect(readAdvanceConfig({ ADVANCE_PAYMENTS_ENABLED: "true", ADVANCE_PAYMENT_MAX_PERCENT: "40" })).toEqual({ enabled: true, maxPercent: 40 });
    for (const bad of ["100", "-5", "1e2", "0", "abc"]) expect(readAdvanceConfig({ ADVANCE_PAYMENTS_ENABLED: "true", ADVANCE_PAYMENT_MAX_PERCENT: bad }).enabled, bad).toBe(false);
  });

  it("never takes more than the limit and always leaves something to collect", () => {
    expect(maxAdvanceMinor(order(), on)).toBe(50_000);
    expect(maxAdvanceMinor(order({ payments: [{ id: "cod", method: "COD", status: "COD_UNPAID", amountMinor: 70_000 }, advance(30_000)] }), on)).toBe(20_000);
    expect(maxAdvanceMinor(order({ totalMinor: 100, payments: [{ id: "cod", method: "COD", status: "COD_UNPAID", amountMinor: 10 }] }), { enabled: true, maxPercent: 99 })).toBe(9);
  });

  it("does not count a voided advance", () => {
    expect(advancesPaidMinor([advance(30_000, "VOID")], "COD")).toBe(0);
  });

  it("is refused once the parcel is booked, paid, closed or an online payment started", () => {
    expect(advanceBlockedReason(order(), on)).toBeNull();
    expect(advanceBlockedReason(order(), { enabled: false, maxPercent: 50 })).not.toBeNull();
    expect(advanceBlockedReason(order({ hasLiveShipment: true }), on)).not.toBeNull();
    for (const status of ["SHIPPED", "DELIVERED", "CANCELLED"] as const) expect(advanceBlockedReason(order({ status }), on), status).not.toBeNull();
    expect(advanceBlockedReason(order({ paymentMethod: "CREDIT" }), on)).not.toBeNull();
    expect(advanceBlockedReason(order({ paymentStatus: "PAID" }), on)).not.toBeNull();
    expect(advanceBlockedReason(order({ payments: [...order().payments, { id: "g", method: "GATEWAY", status: "PENDING", amountMinor: 100_000 }] }), on)).not.toBeNull();
  });

  it("blocks an online payment of the whole order", () => {
    const payable = { source: "WEBSITE", status: "CONFIRMED", paymentMethod: "COD", paymentStatus: "COD_UNPAID", currency: "BDT", totalMinor: 100_000, hasLiveShipment: false } as const;
    expect(onlinePaymentError(payable)).toBeNull();
    expect(onlinePaymentError({ ...payable, hasAdvance: true })).not.toBeNull();
  });

  it("posts the advance to cash and only the rest to COD receivable", () => {
    const sale: SaleFacts = { currency: "BDT", paymentMethod: "COD", subtotalMinor: 100_000, discountMinor: 0, shippingMinor: 0, codFeeMinor: 0, taxMinor: 0, pricesIncludeTax: true, totalMinor: 100_000, payments: [{ method: "COD", status: "COD_UNPAID", amountMinor: 70_000 }, { method: "CASH", status: "PAID", amountMinor: 30_000 }] };
    const draft = buildSale(sale);
    if (!("lines" in draft)) throw new Error("expected lines");
    const debits = draft.lines!.filter((l) => l.debitMinor > 0n).map((l) => l.debitMinor);
    expect([...debits].sort()).toEqual([30_000n, 70_000n]);
    const tooMuch = buildSale({ ...sale, payments: [{ method: "CASH", status: "PAID", amountMinor: 100_001 }] });
    expect(JSON.stringify(tooMuch, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).toContain("more than the order total");
  });
});

describe("product tags", () => {
  it("normalizes to one form", () => {
    expect(normalizeTag("  #New  Arrival ")).toBe("new-arrival");
    expect(normalizeTag("Eid_2026")).toBe("eid-2026");
    expect(normalizeTag("শীতের পোশাক")).toBe("শীতের-পোশাক".normalize("NFC"));
    expect(tagLabel("new-arrival")).toBe("New arrival");
  });
  it("refuses markup, separators and long text", () => {
    for (const bad of ["<b>", "a/b", "a&b", "", "---", "x".repeat(MAX_TAG_LENGTH + 1)]) expect(normalizeTag(bad), bad).toBeNull();
  });
  it("merges duplicates and reports what it cannot use", () => {
    expect(parseTags("Silk, silk\nEid, <x>")).toEqual({ tags: ["silk", "eid"], invalid: ["<x>"] });
  });
});

describe("invoice PDF", () => {
  const snapshot: InvoiceSnapshot = {
    version: 1,
    orderNumber: "ORD-1",
    placedAt: "2026-11-01T00:00:00.000Z",
    currency: "BDT",
    seller: { name: "Luxe (Test)", vatRegistrationNumber: null, phone: "01700000000", email: null },
    buyer: { name: "Karim", phone: "01900000000", email: null, address: "House 9\\B, Dhaka" },
    lines: Array.from({ length: 60 }, (_, i) => ({ description: `Item ${i}`, sku: `SKU-${i}`, quantity: 1, unitPriceMinor: 1000, discountMinor: 0, taxRateBasisPoints: 0, taxMinor: 0, lineTotalMinor: 1000 })),
    subtotalMinor: 60_000,
    discountMinor: 0,
    shippingMinor: 0,
    codFeeMinor: 0,
    taxMinor: 0,
    pricesIncludeTax: true,
    totalMinor: 60_000,
    paymentMethod: "COD",
  };
  const input = { number: "INV-1", issuedAt: new Date("2026-11-01T00:00:00Z"), snapshot, creditNotes: [] };

  it("builds a valid multi-page file with correct cross references", () => {
    const result = buildInvoicePdf(input);
    if (!result.ok) throw new Error("expected a PDF");
    const text = Buffer.from(result.bytes).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(Number(/\/Count (\d+)/.exec(text)![1])).toBeGreaterThan(1);
    expect(text).toContain("Luxe \\(Test\\)");
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
    offsets.forEach((at, i) => expect(text.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });

  it("refuses letters the fonts cannot show instead of printing them wrongly", () => {
    const result = buildInvoicePdf({ ...input, snapshot: { ...snapshot, buyer: { ...snapshot.buyer, name: "করিম" } } });
    expect(result.ok).toBe(false);
    expect(unsupportedCharacters("Café – 5€")).toEqual([]);
  });

  it("formats money without floating point", () => {
    expect(pdfMoney(123_456_789, "BDT")).toBe("BDT 12,34,567.89");
    expect(pdfMoney(-5, "BDT")).toBe("-BDT 0.05");
  });

  it("wraps text, also one long word", () => {
    for (const line of wrapText("W".repeat(200), 10, 100)) expect(textWidth(line, 10)).toBeLessThanOrEqual(100);
    const pdf = new PdfDocument();
    expect(() => pdf.text(0, 0, "x")).toThrow();
  });
});
