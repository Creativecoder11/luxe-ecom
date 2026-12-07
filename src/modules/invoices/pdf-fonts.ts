import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PdfFonts } from "@/lib/pdf";
import { embeddedFont } from "@/lib/pdf-font";

/**
 * Noto Sans Bengali, regular and bold (SIL Open Font License 1.1, assets/fonts/noto-sans-bengali/OFL.txt), for
 * Bangla names and addresses in invoice PDFs (D-083). Loaded once per process.
 */
export const BANGLA_FONT_DIR = join(process.cwd(), "assets", "fonts", "noto-sans-bengali");

let loading: Promise<PdfFonts> | null = null;

export function invoicePdfFonts(): Promise<PdfFonts> {
  loading ??= (async () => {
    const hb = await import("harfbuzzjs");
    const [regular, bold] = await Promise.all(["Regular", "Bold"].map((w) => readFile(join(BANGLA_FONT_DIR, `NotoSansBengali-${w}.ttf`))));
    return { regular: embeddedFont(hb, new Uint8Array(regular!), "NotoSansBengali-Regular"), bold: embeddedFont(hb, new Uint8Array(bold!), "NotoSansBengali-Bold") };
  })().catch((error: unknown) => {
    // Let the next request try again instead of caching a failure.
    loading = null;
    throw error;
  });
  return loading;
}
