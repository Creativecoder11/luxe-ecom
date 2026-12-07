import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import * as hb from "harfbuzzjs";
import { describe, expect, it } from "vitest";
import { PdfDocument, textRuns, unsupportedCharacters, wrapText, type PdfFonts } from "@/lib/pdf";
import { embeddedFont } from "@/lib/pdf-font";
import { buildInvoicePdf } from "@/modules/invoices/invoice-pdf";
import type { InvoiceSnapshot } from "@/modules/invoices/snapshot";

/**
 * P12.1 (D-083): Bangla in invoice PDFs, shaped by HarfBuzz with the embedded Noto Sans Bengali. The rendering
 * was checked visually with MuPDF on 2026-12-02 (conjuncts, reordered vowel signs, ya-phala, Bangla digits,
 * bold title); these tests pin what that check relied on.
 */
const dir = join(import.meta.dirname, "..", "..", "assets", "fonts", "noto-sans-bengali");
const file = (w: string) => new Uint8Array(readFileSync(join(dir, `NotoSansBengali-${w}.ttf`)));
const fonts: PdfFonts = { regular: embeddedFont(hb, file("Regular"), "NotoSansBengali-Regular"), bold: embeddedFont(hb, file("Bold"), "NotoSansBengali-Bold") };
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

const snapshot = (over: Partial<InvoiceSnapshot> = {}): InvoiceSnapshot => ({
  version: 1,
  orderNumber: "ORD-1",
  placedAt: "2026-12-01T00:00:00.000Z",
  currency: "BDT",
  seller: { name: "লাক্স ফ্যাশন", vatRegistrationNumber: null, phone: "01700000000", email: null },
  buyer: { name: "মোঃ রহিম উদ্দিন", phone: "01900000000", email: null, address: "বাড়ি ১২, ধানমন্ডি, ঢাকা-১২০৫" },
  lines: [{ description: "ক্ষুদ্র স্ত্রী পাঞ্জাবি", sku: "P-1", quantity: 1, unitPriceMinor: 1000, discountMinor: 0, taxRateBasisPoints: 0, taxMinor: 0, lineTotalMinor: 1000 }],
  subtotalMinor: 1000, discountMinor: 0, shippingMinor: 0, codFeeMinor: 0, taxMinor: 0, pricesIncludeTax: true, totalMinor: 1000, paymentMethod: "COD",
  ...over,
});
const input = (s: InvoiceSnapshot) => ({ number: "INV-1", issuedAt: new Date("2026-12-02T00:00:00Z"), snapshot: s, creditNotes: [] });

describe("shaping", () => {
  it("joins conjuncts, reorders vowel signs and places marks", () => {
    expect(fonts.regular.shape("ক্ষ")).toHaveLength(1);
    const ki = fonts.regular.shape("কি");
    const ka = fonts.regular.shape("ক")[0]!.glyph;
    expect(ki.map((g) => g.glyph)[1]).toBe(ka); // the i-sign is drawn before its consonant
    expect(fonts.regular.shape("স্ত্র").some((g) => g.dy !== 0 || g.dx !== 0)).toBe(true);
  });
  it("splits mixed text into Helvetica and embedded runs", () => {
    expect(textRuns("ঢাকা-১২০৫ (House 12)")).toEqual([{ embedded: true, text: "ঢাকা" }, { embedded: false, text: "-" }, { embedded: true, text: "১২০৫" }, { embedded: false, text: " (House 12)" }]);
  });
  it("cuts a long word between graphemes only", () => {
    const word = "স্ত্রীক্ষুদ্রকৃষ্ণচূড়া".repeat(3);
    const pdf = new PdfDocument(fonts);
    const lines = wrapText(word, 9, 40, (t, s) => pdf.width(t, s));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("")).toBe(word);
    for (const l of lines) expect(l, l).not.toMatch(/^[়-্ৗঁ-ঃ]/);
  });
});

describe("invoice PDF", () => {
  it("draws Bangla with the embedded fonts, searchable through ActualText and ToUnicode", () => {
    const result = buildInvoicePdf(input(snapshot()), fonts);
    expect(result.ok).toBe(true);
    const text = latin1((result as { bytes: Uint8Array }).bytes);
    for (const part of ["/Subtype /Type0", "/Encoding /Identity-H", "/CIDFontType2", "/FontFile2", "/ToUnicode", "/BaseFont /NotoSansBengali-Regular", "/BaseFont /NotoSansBengali-Bold", "/F3 ", "/F4 "]) expect(text, part).toContain(part);
    const actual = "মোঃ".split("").map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
    expect(text).toContain(`/ActualText <FEFF${actual}>`);
  });
  it("embeds the whole font file, compressed, byte for byte", () => {
    const bytes = (buildInvoicePdf(input(snapshot()), fonts) as { bytes: Uint8Array }).bytes;
    const text = latin1(bytes);
    const at = text.indexOf(`/Length1 ${file("Regular").length}`);
    expect(at).toBeGreaterThan(0);
    const length = Number(/\/Length (\d+) \/Length1/.exec(text.slice(at - 40, at + 30))![1]);
    const start = text.indexOf("stream\n", at) + "stream\n".length;
    expect(Buffer.from(inflateSync(bytes.subarray(start, start + length)))).toEqual(Buffer.from(file("Regular")));
  });
  it("adds no embedded font to an invoice in English", () => {
    const english = snapshot({ seller: { name: "Luxe", vatRegistrationNumber: null, phone: null, email: null }, buyer: { name: "Karim", phone: "01900000000", email: null, address: "House 9, Dhaka" }, lines: [{ ...snapshot().lines[0]!, description: "Panjabi" }] });
    const text = latin1((buildInvoicePdf(input(english), fonts) as { bytes: Uint8Array }).bytes);
    expect(text).not.toContain("FontFile2");
    expect(text).toContain("/F1 3 0 R /F2 4 0 R >>");
  });
  it("still refuses letters neither font has, and Bangla without the embedded fonts", () => {
    expect(buildInvoicePdf(input(snapshot({ buyer: { ...snapshot().buyer, name: "王小明" } })), fonts)).toEqual({ ok: false, characters: ["王", "小", "明"] });
    expect(buildInvoicePdf(input(snapshot())).ok).toBe(false);
    expect(unsupportedCharacters("ঢাকা Dhaka", fonts)).toEqual([]);
  });
});
