/**
 * A small PDF 1.4 writer: pages of text and lines. Pure apart from compressing embedded fonts.
 *
 * Western (WinAnsi) text is drawn in the built-in Helvetica. Other text, such as Bangla, needs an embedded
 * TrueType font with a shaper (P12.1, D-083): runs the built-in fonts cannot show are drawn glyph by glyph from
 * the shaped result, so conjuncts, reordered vowel signs and stacked marks come out as the font designs them.
 * A ToUnicode map keeps that text searchable and copyable. Without such a font, `unsupportedCharacters` says which
 * characters cannot be drawn, and callers refuse instead of printing the wrong letters.
 */
import { deflateSync } from "node:zlib";

export const A4 = { width: 595.28, height: 841.89 } as const;

/** One glyph of shaped text, in font units. `cluster` is the UTF-16 index of the text it came from. */
export interface ShapedGlyph {
  glyph: number;
  cluster: number;
  advance: number;
  dx: number;
  dy: number;
}

/** A TrueType font to embed, with the shaper of its script. Metrics are in font units. */
export interface EmbeddedFont {
  postScriptName: string;
  file: Uint8Array;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  capHeight: number;
  bbox: readonly [number, number, number, number];
  covers(codePoint: number): boolean;
  shape(text: string): ShapedGlyph[];
  /** Unshaped advance of a glyph (for the PDF width table). */
  glyphAdvance(glyph: number): number;
}

export interface PdfFonts {
  regular: EmbeddedFont;
  bold: EmbeddedFont;
}

/** Characters of Windows-1252 above ASCII that are not at their Unicode position. */
const WIN_ANSI: Readonly<Record<string, number>> = {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e,
  "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
};

function byteOf(char: string): number | null {
  const code = char.codePointAt(0)!;
  if (code >= 0x20 && code <= 0x7e) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  return WIN_ANSI[char] ?? null;
}

const clean = (text: string) => text.replace(/[\r\n\t]/g, " ");

/** Characters neither Helvetica nor (when given) both embedded fonts can show. */
export function unsupportedCharacters(text: string, fonts?: PdfFonts): string[] {
  const shown = (c: string) => byteOf(c) !== null || (fonts !== undefined && fonts.regular.covers(c.codePointAt(0)!) && fonts.bold.covers(c.codePointAt(0)!));
  return [...new Set([...clean(text)])].filter((c) => !shown(c));
}

/** Helvetica advance widths (1/1000 em) for 0x20 to 0x7e; other characters use an average. */
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

export function textWidth(text: string, size: number): number {
  let units = 0;
  for (const c of text) units += WIDTHS[c.codePointAt(0)! - 0x20] ?? 600;
  return (units * size) / 1000;
}

/** Splits text into runs Helvetica can draw and runs that need the embedded font. */
export function textRuns(text: string): { embedded: boolean; text: string }[] {
  const runs: { embedded: boolean; text: string }[] = [];
  for (const c of clean(text)) {
    const embedded = byteOf(c) === null;
    const last = runs.at(-1);
    if (last && last.embedded === embedded) last.text += c;
    else runs.push({ embedded, text: c });
  }
  return runs;
}

const graphemes = (text: string) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].map((s) => s.segment);

/**
 * Breaks text into lines that fit; a single long word is cut between graphemes (never inside a conjunct or before
 * a vowel sign). `measure` is the width of a string at `size`.
 */
export function wrapText(text: string, size: number, maxWidth: number, measure: (text: string, size: number) => number = textWidth): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while (measure(word, size) > maxWidth && graphemes(word).length > 1) {
        const parts = graphemes(word);
        let cut = parts.length - 1;
        while (cut > 1 && measure(parts.slice(0, cut).join(""), size) > maxWidth) cut--;
        if (line) lines.push(line);
        line = "";
        lines.push(parts.slice(0, cut).join(""));
        word = parts.slice(cut).join("");
      }
      const next = line ? `${line} ${word}` : word;
      if (measure(next, size) <= maxWidth) line = next;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

function literal(text: string): string {
  let out = "";
  for (const c of clean(text)) {
    const b = byteOf(c);
    if (b === null) throw new RangeError("Text cannot be written with the built-in PDF fonts.");
    if (c === "\\" || c === "(" || c === ")") out += `\\${c}`;
    else out += b < 0x7f ? c : `\\${b.toString(8).padStart(3, "0")}`;
  }
  return out;
}

const n = (value: number) => (Math.round(value * 100) / 100).toString();
const hex4 = (value: number) => value.toString(16).padStart(4, "0");
const utf16Hex = (text: string) => [...text].flatMap((c) => { const cp = c.codePointAt(0)!; return cp > 0xffff ? [0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff)] : [cp]; }).map(hex4).join("");
/** Bold Helvetica is a little wider than the table above; 6% keeps text and right-aligned amounts apart. */
const BOLD_FACTOR = 1.06;

type FontSlot = "regular" | "bold";

/** Glyphs drawn with one embedded font: what the width table and ToUnicode map need. */
class GlyphUse {
  readonly text = new Map<number, string>();
  add(glyph: number, text: string) {
    if (!this.text.has(glyph) || (this.text.get(glyph) === "" && text)) this.text.set(glyph, text);
  }
}

type PdfObject = string | { dict: string; data: Uint8Array };

export class PdfDocument {
  private readonly pages: string[][] = [];
  private readonly used: Record<FontSlot, GlyphUse> = { regular: new GlyphUse(), bold: new GlyphUse() };

  /** `fonts`: an embedded font for text Helvetica cannot show; without it such text throws. */
  constructor(private readonly fonts?: PdfFonts) {}

  addPage(): void {
    this.pages.push([]);
  }

  private get page(): string[] {
    const page = this.pages.at(-1);
    if (!page) throw new Error("Add a page first.");
    return page;
  }

  private embedded(slot: FontSlot): EmbeddedFont {
    const font = this.fonts?.[slot];
    if (!font) throw new RangeError("Text cannot be written with the built-in PDF fonts.");
    return font;
  }

  /** Width of mixed text at `size`, as it will be drawn. */
  width(text: string, size: number, bold = false): number {
    return textRuns(text).reduce((w, run) => {
      if (!run.embedded) return w + textWidth(run.text, size) * (bold ? BOLD_FACTOR : 1);
      const font = this.embedded(bold ? "bold" : "regular");
      return w + (font.shape(run.text).reduce((a, g) => a + g.advance, 0) * size) / font.unitsPerEm;
    }, 0);
  }

  /** wrapText measured as this document draws (embedded runs included). */
  wrap(text: string, size: number, maxWidth: number, bold = false): string[] {
    return wrapText(text, size, maxWidth, (t, s) => this.width(t, s, bold));
  }

  /** `y` is the distance of the baseline from the top of the page. */
  text(x: number, y: number, value: string, options: { size?: number; bold?: boolean; align?: "left" | "right" } = {}): void {
    const size = options.size ?? 10;
    const bold = options.bold ?? false;
    const baseline = A4.height - y;
    let pen = options.align === "right" ? x - this.width(value, size, bold) : x;
    for (const run of textRuns(value)) {
      if (!run.embedded) {
        this.page.push(`BT /${bold ? "F2" : "F1"} ${n(size)} Tf ${n(pen)} ${n(baseline)} Td (${literal(run.text)}) Tj ET`);
        pen += textWidth(run.text, size) * (bold ? BOLD_FACTOR : 1);
        continue;
      }
      const slot: FontSlot = bold ? "bold" : "regular";
      const font = this.embedded(slot);
      const scale = size / font.unitsPerEm;
      const glyphs = font.shape(run.text);
      // Each cluster's text goes to its first glyph, so copying the PDF gives back the original letters.
      const starts = [...new Set(glyphs.map((g) => g.cluster))].sort((a, b) => a - b);
      const textOf = (cluster: number) => run.text.slice(cluster, starts[starts.indexOf(cluster) + 1] ?? run.text.length);
      const seen = new Set<number>();
      // ActualText gives copy, search and screen readers the exact source text: shaped glyphs are reordered and
      // merged (a vowel sign drawn before its consonant, conjuncts as one glyph), which ToUnicode alone cannot say.
      const ops = [`/Span << /ActualText <FEFF${utf16Hex(run.text)}> >> BDC BT /${bold ? "F4" : "F3"} ${n(size)} Tf`];
      for (const g of glyphs) {
        ops.push(`1 0 0 1 ${n(pen + g.dx * scale)} ${n(baseline + g.dy * scale)} Tm <${hex4(g.glyph)}> Tj`);
        this.used[slot].add(g.glyph, seen.has(g.cluster) ? "" : textOf(g.cluster));
        seen.add(g.cluster);
        pen += g.advance * scale;
      }
      ops.push("ET EMC");
      this.page.push(ops.join(" "));
    }
  }

  line(x1: number, y1: number, x2: number, y2: number): void {
    this.page.push(`0.5 w ${n(x1)} ${n(A4.height - y1)} m ${n(x2)} ${n(A4.height - y2)} l S`);
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** Type0 font (Identity-H, glyph ids as character codes) with its descendant, descriptor, file and ToUnicode map. */
  private fontObjects(font: EmbeddedFont, use: GlyphUse, first: number): PdfObject[] {
    const k = 1000 / font.unitsPerEm;
    const glyphs = [...use.text.keys()].sort((a, b) => a - b);
    const widths = glyphs.map((g) => `${g} [${Math.round(font.glyphAdvance(g) * k)}]`).join(" ");
    const mapped = glyphs.filter((g) => use.text.get(g));
    const chunks: string[] = [];
    for (let i = 0; i < mapped.length; i += 100) {
      const part = mapped.slice(i, i + 100);
      chunks.push(`${part.length} beginbfchar\n${part.map((g) => `<${hex4(g)}> <${utf16Hex(use.text.get(g)!)}>`).join("\n")}\nendbfchar`);
    }
    const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${chunks.join("\n")}\nendcmap\nCMapName currentdict /CMapResource defineresource pop\nend\nend`;
    const [cid, descriptor, file, toUnicode] = [first + 1, first + 2, first + 3, first + 4];
    const compressed = deflateSync(font.file);
    const name = font.postScriptName.replace(/[^A-Za-z0-9-]/g, "");
    return [
      `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUnicode} 0 R >>`,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 1000 /W [${widths}] /CIDToGIDMap /Identity >>`,
      `<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [${font.bbox.map((v) => Math.round(v * k)).join(" ")}] /ItalicAngle 0 /Ascent ${Math.round(font.ascent * k)} /Descent ${Math.round(font.descent * k)} /CapHeight ${Math.round(font.capHeight * k)} /StemV 80 /FontFile2 ${file} 0 R >>`,
      { dict: `<< /Length ${compressed.length} /Length1 ${font.file.length} /Filter /FlateDecode >>`, data: compressed },
      `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
    ];
  }

  build(title: string): Uint8Array<ArrayBuffer> {
    const objects: PdfObject[] = [];
    // 1 catalog, 2 pages, 3–4 Helvetica, 5 info; embedded fonts (5 objects each) only when used; then the pages.
    const resources = ["/F1 3 0 R", "/F2 4 0 R"];
    const fontObjects: PdfObject[] = [];
    for (const [slot, key] of [["regular", "F3"], ["bold", "F4"]] as const) {
      if (this.used[slot].text.size === 0) continue;
      const first = 6 + fontObjects.length;
      resources.push(`/${key} ${first} 0 R`);
      fontObjects.push(...this.fontObjects(this.embedded(slot), this.used[slot], first));
    }
    const pageStart = 6 + fontObjects.length;
    const kids = this.pages.map((_, i) => `${pageStart + i * 2} 0 R`).join(" ");
    objects.push("<< /Type /Catalog /Pages 2 0 R >>");
    objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${this.pages.length} >>`);
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    objects.push(`<< /Title (${literal(title)}) >>`);
    objects.push(...fontObjects);
    this.pages.forEach((ops, i) => {
      const content = ops.join("\n");
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /Font << ${resources.join(" ")} >> >> /Contents ${pageStart + i * 2 + 1} 0 R >>`);
      objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    });
    // Everything but compressed font files is ASCII, so characters and bytes are the same there.
    const chunks: Uint8Array[] = [];
    let length = 0;
    const ascii = (s: string) => {
      const bytes = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
      chunks.push(bytes);
      length += bytes.length;
    };
    ascii("%PDF-1.4\n");
    const offsets = objects.map((body, i) => {
      const at = length;
      if (typeof body === "string") ascii(`${i + 1} 0 obj\n${body}\nendobj\n`);
      else {
        ascii(`${i + 1} 0 obj\n${body.dict}\nstream\n`);
        chunks.push(body.data);
        length += body.data.length;
        ascii("\nendstream\nendobj\n");
      }
      return at;
    });
    const xref = length;
    ascii(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
    ascii(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(new ArrayBuffer(length));
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}
