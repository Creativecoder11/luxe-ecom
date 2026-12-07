/** Invoice PDF (FR-INVOC-01), drawn from the stored snapshot only. Pure. */
import { A4, PdfDocument, unsupportedCharacters, type PdfFonts } from "@/lib/pdf";
import { PAYMENT_METHOD_LABEL } from "@/modules/orders/labels";
import type { InvoiceSnapshot } from "./snapshot";

export interface InvoicePdfInput {
  number: string;
  issuedAt: Date;
  snapshot: InvoiceSnapshot;
  creditNotes: readonly { number: string; issuedAt: Date; amountMinor: number }[];
}

export type InvoicePdfResult = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; characters: string[] };

const day = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Dhaka" });
const LEFT = 48;
const RIGHT = A4.width - 48;
const BOTTOM = A4.height - 64;

/** "BDT 1,234.50": the taka sign is not in the built-in fonts. */
export function pdfMoney(minor: number, currency: string): string {
  const abs = Math.abs(minor);
  return `${minor < 0 ? "-" : ""}${currency} ${new Intl.NumberFormat("en-IN").format(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, "0")}`;
}

function everyText({ number, snapshot: s, creditNotes }: InvoicePdfInput): string {
  return [number, s.orderNumber, s.seller.name, s.seller.vatRegistrationNumber, s.seller.phone, s.seller.email, s.buyer.name, s.buyer.phone, s.buyer.email, s.buyer.address, ...s.lines.flatMap((l) => [l.description, l.sku]), ...creditNotes.map((c) => c.number)].filter(Boolean).join(" ");
}

/**
 * Bangla (names, addresses, product names) is drawn with the embedded Noto Sans Bengali when `fonts` is given
 * (D-083). Text neither font can show is refused instead of printed wrongly.
 */
export function buildInvoicePdf(input: InvoicePdfInput, fonts?: PdfFonts): InvoicePdfResult {
  const characters = unsupportedCharacters(everyText(input), fonts);
  if (characters.length) return { ok: false, characters };
  const s = input.snapshot;
  const money = (minor: number) => pdfMoney(minor, s.currency);
  const pdf = new PdfDocument(fonts);
  let y = 0;
  const page = () => {
    pdf.addPage();
    y = 56;
  };
  const room = (height: number) => {
    if (y + height > BOTTOM) page();
  };
  page();

  const title = s.seller.vatRegistrationNumber ? "Tax invoice" : "Invoice";
  pdf.text(LEFT, y, s.seller.name || "Invoice", { size: 16, bold: true });
  pdf.text(RIGHT, y, title, { size: 14, bold: true, align: "right" });
  y += 18;
  const seller = [s.seller.vatRegistrationNumber ? `BIN ${s.seller.vatRegistrationNumber}` : null, s.seller.phone, s.seller.email].filter((v): v is string => Boolean(v));
  const facts = [input.number, `Issued ${day.format(input.issuedAt)}`, `Order ${s.orderNumber}, ${day.format(new Date(s.placedAt))}`];
  for (let i = 0; i < Math.max(seller.length, facts.length); i++) {
    if (seller[i]) pdf.text(LEFT, y, seller[i]!, { size: 9 });
    if (facts[i]) pdf.text(RIGHT, y, facts[i]!, { size: 9, align: "right" });
    y += 13;
  }
  y += 8;
  pdf.line(LEFT, y, RIGHT, y);
  y += 18;
  pdf.text(LEFT, y, "Bill to", { size: 9, bold: true });
  y += 13;
  for (const line of [s.buyer.name, s.buyer.phone, ...(s.buyer.email ? [s.buyer.email] : []), ...pdf.wrap(s.buyer.address, 9, 300)].filter(Boolean)) {
    pdf.text(LEFT, y, line, { size: 9 });
    y += 12;
  }
  y += 10;

  const columns = { qty: 330, unit: 420, total: RIGHT };
  const head = () => {
    pdf.text(LEFT, y, "Item", { size: 9, bold: true });
    pdf.text(columns.qty, y, "Qty", { size: 9, bold: true, align: "right" });
    pdf.text(columns.unit, y, "Unit price", { size: 9, bold: true, align: "right" });
    pdf.text(columns.total, y, "Amount", { size: 9, bold: true, align: "right" });
    y += 6;
    pdf.line(LEFT, y, RIGHT, y);
    y += 14;
  };
  head();
  for (const l of s.lines) {
    const lines = pdf.wrap(l.description, 9, 240);
    const height = lines.length * 12 + 14;
    if (y + height > BOTTOM) {
      page();
      head();
    }
    pdf.text(columns.qty, y, String(l.quantity), { size: 9, align: "right" });
    pdf.text(columns.unit, y, money(l.unitPriceMinor), { size: 9, align: "right" });
    pdf.text(columns.total, y, money(l.unitPriceMinor * l.quantity), { size: 9, align: "right" });
    for (const line of lines) {
      pdf.text(LEFT, y, line, { size: 9 });
      y += 12;
    }
    pdf.text(LEFT, y, l.sku, { size: 7 });
    y += 14;
  }
  room(150);
  pdf.line(LEFT, y, RIGHT, y);
  y += 16;
  const total = (label: string, value: string, bold = false) => {
    room(16);
    pdf.text(columns.unit, y, label, { size: bold ? 11 : 9, bold, align: "right" });
    pdf.text(columns.total, y, value, { size: bold ? 11 : 9, bold, align: "right" });
    y += bold ? 18 : 14;
  };
  total("Subtotal", money(s.subtotalMinor));
  if (s.discountMinor) total("Discount", money(-s.discountMinor));
  total("Delivery", money(s.shippingMinor));
  if (s.codFeeMinor) total("COD charge", money(s.codFeeMinor));
  if (s.taxMinor) total(s.pricesIncludeTax ? "VAT included" : "VAT", money(s.taxMinor));
  total("Total", money(s.totalMinor), true);
  total("Payment", PAYMENT_METHOD_LABEL[s.paymentMethod as keyof typeof PAYMENT_METHOD_LABEL] ?? s.paymentMethod);
  for (const c of input.creditNotes) total(`Credit note ${c.number}, ${day.format(c.issuedAt)}`, money(-c.amountMinor));
  return { ok: true, bytes: pdf.build(`${title} ${input.number}`) };
}
