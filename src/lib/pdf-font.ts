/**
 * TrueType fonts for the PDF writer (P12.1, D-083): metrics from the font's own tables, shaping by HarfBuzz
 * (`harfbuzzjs`, WebAssembly; kept outside the server bundle in next.config.ts so it finds its .wasm file).
 */
import type { EmbeddedFont, ShapedGlyph } from "./pdf";

type HarfBuzz = typeof import("harfbuzzjs");

const int16 = (table: Uint8Array | undefined, offset: number) => (table ? new DataView(table.buffer, table.byteOffset, table.byteLength).getInt16(offset) : 0);

export function embeddedFont(hb: HarfBuzz, file: Uint8Array, postScriptName: string): EmbeddedFont {
  const face = new hb.Face(new hb.Blob(file), 0);
  const font = new hb.Font(face);
  const unicodes = new Set(face.collectUnicodes());
  const head = face.referenceTable("head");
  const hhea = face.referenceTable("hhea");
  const os2 = face.referenceTable("OS/2");
  if (!head || !hhea) throw new Error(`${postScriptName} is not a usable TrueType font.`);
  const ascent = int16(hhea, 4);
  const os2Version = os2 ? new DataView(os2.buffer, os2.byteOffset, os2.byteLength).getUint16(0) : 0;
  const cache = new Map<string, ShapedGlyph[]>();
  return {
    postScriptName,
    file,
    unitsPerEm: face.upem,
    ascent,
    descent: int16(hhea, 6),
    capHeight: os2 && os2Version >= 2 ? int16(os2, 88) : Math.round(ascent * 0.7),
    bbox: [int16(head, 36), int16(head, 38), int16(head, 40), int16(head, 42)],
    covers: (codePoint) => unicodes.has(codePoint),
    glyphAdvance: (glyph) => font.glyphHAdvance(glyph),
    shape(text) {
      const known = cache.get(text);
      if (known) return known;
      const buffer = new hb.Buffer();
      buffer.addText(text);
      buffer.guessSegmentProperties();
      hb.shape(font, buffer);
      const glyphs = buffer.getGlyphInfosAndPositions().map((g) => ({ glyph: g.codepoint, cluster: g.cluster, advance: g.xAdvance ?? 0, dx: g.xOffset ?? 0, dy: g.yOffset ?? 0 }));
      if (cache.size < 2000) cache.set(text, glyphs);
      return glyphs;
    },
  };
}
