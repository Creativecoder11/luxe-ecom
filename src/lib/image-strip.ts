/**
 * Removes metadata (location, device, comments, embedded previews) from JPEG, PNG and WebP files
 * without re-encoding the pixels (ARCHITECTURE §9). Pure.
 *
 * Containers are rebuilt from an allow-list, so unknown parts and anything after the end of the image
 * (e.g. a second picture appended by a phone) are dropped. Colour profiles and, where browsers read
 * it, the EXIF orientation are kept, so pictures look the same. Null means the file is malformed and
 * must be refused.
 */
import type { ImageFormat } from "./image-meta";

type Bytes = Uint8Array;

function ascii(b: Bytes, start: number, length: number): string {
  return String.fromCharCode(...b.subarray(start, start + length));
}

function fromAscii(text: string): Bytes {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function concat(parts: readonly Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const viewOf = (b: Bytes) => new DataView(b.buffer, b.byteOffset, b.byteLength);

const EXIF_HEADER = fromAscii("Exif\0\0");

const hasExifHeader = (b: Bytes) => EXIF_HEADER.every((v, i) => b[i] === v);

/** Orientation (2 to 8) from a TIFF block; null when absent, normal (1) or unreadable. */
function readOrientation(tiff: Bytes): number | null {
  if (tiff.length < 14) return null;
  const order = ascii(tiff, 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const little = order === "II";
  const view = viewOf(tiff);
  if (view.getUint16(2, little) !== 42) return null;
  const ifd = view.getUint32(4, little);
  if (ifd < 8 || ifd + 2 > tiff.length) return null;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const type = view.getUint16(entry + 2, little);
    const value = type === 3 ? view.getUint16(entry + 8, little) : type === 4 ? view.getUint32(entry + 8, little) : 0;
    return value >= 2 && value <= 8 ? value : null;
  }
  return null;
}

/** A TIFF block that holds only the orientation tag (26 bytes, big endian). */
function orientationTiff(orientation: number): Bytes {
  const tiff = new Uint8Array(26);
  const view = viewOf(tiff);
  tiff.set([0x4d, 0x4d, 0, 42]);
  view.setUint32(4, 8);
  view.setUint16(8, 1);
  view.setUint16(10, 0x0112);
  view.setUint16(12, 3);
  view.setUint32(14, 1);
  view.setUint16(18, orientation);
  return tiff;
}

function stripJpeg(b: Bytes): Bytes | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const jfif: Bytes[] = [];
  const kept: Bytes[] = [];
  let orientation: number | null = null;
  let frame = false;
  let scan = false;
  let at = 2;
  for (;;) {
    if (b[at] !== 0xff) return null;
    while (b[at + 1] === 0xff) at++; // fill bytes
    const marker = b[at + 1];
    if (marker === undefined) return null;
    if (marker === 0xd9) {
      if (!frame || !scan) return null;
      break;
    }
    // Frames, tables and scans (C0–DF without restart/start/end markers), APPn and comments only.
    const app = marker >= 0xe0 && marker <= 0xef;
    const coding = marker >= 0xc0 && marker <= 0xdf && marker !== 0xc8 && (marker < 0xd0 || marker > 0xd8);
    if (!app && !coding && marker !== 0xfe) return null;
    if (at + 4 > b.length) return null;
    const length = (b[at + 2]! << 8) | b[at + 3]!;
    let end = at + 2 + length;
    if (length < 2 || end > b.length) return null;
    const data = b.subarray(at + 4, end);

    if (coding) {
      if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) frame = true;
      if (marker === 0xda) {
        if (!frame) return null;
        scan = true;
        // Entropy-coded data runs until a marker that is neither a stuffed byte nor a restart.
        for (;;) {
          end = b.indexOf(0xff, end);
          if (end === -1 || end + 1 >= b.length) return null;
          const next = b[end + 1]!;
          if (next === 0xff) end += 1;
          else if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) end += 2;
          else break;
        }
      }
      kept.push(b.subarray(at, end));
    } else if (marker === 0xe0) {
      if (jfif.length === 0 && ascii(data, 0, 5) === "JFIF\0") jfif.push(b.subarray(at, end));
    } else if (marker === 0xe1) {
      if (orientation === null && hasExifHeader(data)) orientation = readOrientation(data.subarray(6));
    } else if (marker === 0xe2) {
      if (ascii(data, 0, 12) === "ICC_PROFILE\0") kept.push(b.subarray(at, end));
    } else if (marker === 0xee) {
      if (ascii(data, 0, 5) === "Adobe") kept.push(b.subarray(at, end));
    }
    at = end;
  }
  const exif: Bytes[] = [];
  if (orientation !== null) {
    const tiff = orientationTiff(orientation);
    const length = 2 + EXIF_HEADER.length + tiff.length;
    exif.push(Uint8Array.of(0xff, 0xe1, length >> 8, length & 0xff), EXIF_HEADER, tiff);
  }
  return concat([Uint8Array.of(0xff, 0xd8), ...jfif, ...exif, ...kept, Uint8Array.of(0xff, 0xd9)]);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_CRITICAL = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);
/** Colour, transparency, size and animation; every other ancillary chunk is dropped. */
const PNG_ANCILLARY = new Set(["gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "cICP", "mDCV", "cLLI", "tRNS", "bKGD", "hIST", "sPLT", "pHYs", "acTL", "fcTL", "fdAT"]);

function stripPng(b: Bytes): Bytes | null {
  if (!PNG_SIGNATURE.every((v, i) => b[i] === v)) return null;
  const view = viewOf(b);
  const kept: Bytes[] = [b.subarray(0, 8)];
  let at = 8;
  let data = false;
  for (;;) {
    if (at + 12 > b.length) return null;
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (length > 0x7fffffff || end > b.length) return null;
    const type = ascii(b, at + 4, 4);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    if ((at === 8) !== (type === "IHDR") || (type === "IHDR" && length !== 13)) return null;
    const critical = type.charCodeAt(0) < 0x60;
    if (critical && !PNG_CRITICAL.has(type)) return null;
    if (critical || PNG_ANCILLARY.has(type)) kept.push(b.subarray(at, end));
    if (type === "IDAT") data = true;
    if (type === "IEND") return data ? concat(kept) : null;
    at = end;
  }
}

interface RiffChunk {
  type: string;
  data: Bytes;
}

function readRiffChunks(b: Bytes): RiffChunk[] | null {
  const view = viewOf(b);
  const chunks: RiffChunk[] = [];
  let at = 0;
  while (at < b.length) {
    if (at + 8 > b.length) return null;
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size;
    if (end > b.length) return null;
    chunks.push({ type: ascii(b, at, 4), data: b.subarray(at + 8, end) });
    at = end + (size % 2);
  }
  return chunks;
}

function writeRiffChunk({ type, data }: RiffChunk): Bytes {
  const out = new Uint8Array(8 + data.length + (data.length % 2));
  out.set(fromAscii(type));
  viewOf(out).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

const WEBP_KEPT = new Set(["VP8X", "ICCP", "ANIM", "ANMF", "ALPH", "VP8 ", "VP8L"]);
const WEBP_FRAME_KEPT = new Set(["ALPH", "VP8 ", "VP8L"]);
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(b: Bytes): Bytes | null {
  if (b.length < 20 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const total = 8 + viewOf(b).getUint32(4, true);
  if (total < 20 || total > b.length) return null;
  const chunks = readRiffChunks(b.subarray(12, total));
  const first = chunks?.[0];
  if (!chunks || !first || !["VP8X", "VP8 ", "VP8L"].includes(first.type)) return null;
  const extended = first.type === "VP8X";
  if (extended && first.data.length < 10) return null;
  if (chunks.slice(1).some((c) => c.type === "VP8X")) return null;
  if (!chunks.some((c) => c.type === "VP8 " || c.type === "VP8L" || c.type === "ANMF")) return null;

  let orientation: number | null = null;
  const kept: RiffChunk[] = [];
  for (const chunk of chunks) {
    if (chunk.type === "EXIF") {
      // Read only where decoders honour it: in the extended format.
      if (extended && orientation === null) orientation = readOrientation(hasExifHeader(chunk.data) ? chunk.data.subarray(6) : chunk.data);
    } else if (chunk.type === "ANMF") {
      const frame = chunk.data.length >= 16 ? readRiffChunks(chunk.data.subarray(16)) : null;
      if (!frame) return null;
      kept.push({ type: "ANMF", data: concat([chunk.data.subarray(0, 16), ...frame.filter((c) => WEBP_FRAME_KEPT.has(c.type)).map(writeRiffChunk)]) });
    } else if (WEBP_KEPT.has(chunk.type)) {
      kept.push(chunk);
    }
  }
  if (extended) {
    const header = Uint8Array.from(kept[0]!.data);
    header[0] = (header[0]! & ~(VP8X_EXIF | VP8X_XMP)) | (orientation !== null ? VP8X_EXIF : 0);
    kept[0] = { type: "VP8X", data: header };
    if (orientation !== null) kept.push({ type: "EXIF", data: orientationTiff(orientation) });
  }
  const body = concat([fromAscii("WEBP"), ...kept.map(writeRiffChunk)]);
  return writeRiffChunk({ type: "RIFF", data: body });
}

/** The same picture without metadata, or null when the file is malformed. */
export function stripImageMetadata(bytes: Uint8Array, format: ImageFormat): Uint8Array | null {
  if (format === "jpeg") return stripJpeg(bytes);
  if (format === "png") return stripPng(bytes);
  return stripWebp(bytes);
}
