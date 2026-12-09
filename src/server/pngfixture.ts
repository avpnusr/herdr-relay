// Crafted PNGs for the stripper tests ([lc32] T1): a NON-test helper, so the *.test.ts glob
// never runs it. Builds PNGs from named chunks with CORRECT CRCs unless badCrc is asked.
// The walker never inflates, so IDAT payloads are arbitrary bytes (no deflate needed).
import { crc32 } from "node:zlib";

export const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One PNG chunk: length(4) type(4) data crc(4); the CRC is flipped when badCrc. */
export const pngChunk = (type: string, data: Buffer, badCrc = false): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(((crc32(body) >>> 0) ^ (badCrc ? 0xffff_ffff : 0)) >>> 0, 0);
  return Buffer.concat([len, body, crc]);
};

export interface PngExtra {
  type: string; // exactly 4 chars
  data: Buffer;
  /** where the extra chunk sits: before the PLTE, before the IDAT run, after the FIRST IDAT ("midIdat", to build a multi_idat), or before IEND */
  before?: "plte" | "idat" | "midIdat" | "iend";
  badCrc?: boolean;
}

export function png(p?: {
  w?: number; // default 800
  h?: number; // default 600
  colorType?: 0 | 2 | 3 | 4 | 6; // default 6 (RGBA)
  depth?: number; // default 8
  interlace?: number;
  compression?: number;
  filter?: number;
  plte?: number; // palette ENTRIES (data = entries x 3 filler bytes)
  trns?: Buffer;
  idats?: number[]; // IDAT payload sizes, default [64]; a 0 builds a zero-length IDAT
  extra?: PngExtra[];
  badCrc?: "ihdr" | "idat" | "idat-last" | "plte" | "trns" | "iend"; // which kept chunk gets its CRC flipped (idat = the first)
  omit?: ("ihdr" | "idat" | "iend")[];
  trailer?: Buffer; // raw bytes AFTER the IEND (garbage, a second PNG)
  ihdrLen?: number; // overrides the IHDR length field (a malformed IHDR row)
}): Buffer {
  const o = p ?? {};
  const omit = new Set(o.omit ?? []);
  const extrasBefore = (where: PngExtra["before"]): Buffer[] =>
    (o.extra ?? []).filter((e) => e.before === where).map((e) => pngChunk(e.type, e.data, e.badCrc === true));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(o.w ?? 800, 0);
  ihdr.writeUInt32BE(o.h ?? 600, 4);
  ihdr[8] = o.depth ?? 8;
  ihdr[9] = o.colorType ?? 6;
  ihdr[10] = o.compression ?? 0;
  ihdr[11] = o.filter ?? 0;
  ihdr[12] = o.interlace ?? 0;
  const parts: Buffer[] = [PNG_SIG];
  if (!omit.has("ihdr")) parts.push(pngChunk("IHDR", o.ihdrLen === undefined ? ihdr : ihdr.subarray(0, o.ihdrLen), o.badCrc === "ihdr"));
  parts.push(...extrasBefore("plte"));
  if (o.plte !== undefined) parts.push(pngChunk("PLTE", Buffer.alloc(o.plte * 3, 0x0f), o.badCrc === "plte"));
  if (o.trns !== undefined) parts.push(pngChunk("tRNS", o.trns, o.badCrc === "trns"));
  parts.push(...extrasBefore("idat"));
  if (!omit.has("idat")) {
    const sizes = o.idats ?? [64];
    for (const [i, size] of sizes.entries()) {
      const flip = o.badCrc === "idat" ? i === 0 : o.badCrc === "idat-last" ? i === sizes.length - 1 : false;
      parts.push(pngChunk("IDAT", Buffer.alloc(Math.max(0, size), 0x12), flip));
      if (i === 0) parts.push(...extrasBefore("midIdat"));
    }
  }
  parts.push(...extrasBefore("iend"));
  if (!omit.has("iend")) parts.push(pngChunk("IEND", Buffer.alloc(0), o.badCrc === "iend"));
  if (o.trailer !== undefined) parts.push(o.trailer);
  return Buffer.concat(parts);
}
