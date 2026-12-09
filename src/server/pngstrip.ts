// The PNG stripper ([lc32] T1): an allowlist chunk walker over the whole input, never
// decoding a pixel. Kept verbatim: IHDR (13 bytes, sides 16..2048, the valid (colour type,
// depth) pairs, compression 0, filter 0, interlace 0 only), PLTE (type 3 only, 1..256
// entries), tRNS (per-type lengths), the CONTIGUOUS IDAT run copied as ONE subarray
// (IDAT count unbounded, a flood costs one pass), IEND (length 0 only). Every other chunk
// is dropped - tEXt/zTXt/iTXt/eXIf carry metadata that must never reach the disk, and an
// animated PNG keeps its first frame (acTL/fcTL/fdAT are ancillary). A DROPPED chunk's CRC
// is deliberately NOT checked (decoders discard bad ancillary chunks too; the positions
// come only from the length fields) - do not "fix" this: a bad ancillary chunk must not
// make a browser-valid picture refused. A kept chunk's CRC is verified (node:zlib crc32).
// Residual: the verbatim IDAT/PLTE/tRNS bytes can carry arbitrary bytes inside the zlib
// stream (bounded, never served, never executed). The reason words below are the ONLY
// text that leaves this module.
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

export const PNG_MAX_BYTES = 3 * 1024 * 1024;

export type PngReason =
  | "not_png" // a broken signature or too short
  | "truncated" // a chunk running past EOF, a lone tail, a file cut mid-chunk
  | "bad_ihdr" // IHDR missing/not first/wrong length, bad (colour type, depth) pair, compression/filter != 0, type 3 without PLTE, tRNS over the palette
  | "bad_size" // a side outside 16..2048
  | "bad_crc" // a KEPT chunk's CRC mismatch
  | "unsupported" // interlace, a non-letter type, an unknown critical chunk, a second IHDR/PLTE/tRNS, a zero-length IDAT (a deliberate tightening: no browser encoder writes one), IEND with a payload, PLTE/tRNS rule violations
  | "too_many_chunks" // more than 32 NON-IDAT chunks (dropped ones count)
  | "multi_idat" // the IDATs are not contiguous
  | "no_idat"
  | "no_iend"
  | "too_large"; // the stripped output is over maxBytes

export type PngStripResult =
  | { ok: true; bytes: Buffer; v: string; width: number; height: number }
  | { ok: false; reason: PngReason };

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRITICAL = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]); // everything else critical is refused
const DEPTH_PAIRS: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const MIN_SIDE = 16;
const MAX_SIDE = 2048;
const MAX_NON_IDAT = 32; // dropped chunks count too

const isLetter = (b: number): boolean => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);

export function stripPng(input: Buffer, opts?: { maxBytes?: number }): PngStripResult {
  const maxBytes = typeof opts?.maxBytes === "number" && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : PNG_MAX_BYTES;
  const bad = (reason: PngReason): PngStripResult => ({ ok: false, reason });
  if (input.length < 8 || input[0] !== 0x89 || input[1] !== 0x50 || input[2] !== 0x4e || input[3] !== 0x47
    || input[4] !== 0x0d || input[5] !== 0x0a || input[6] !== 0x1a || input[7] !== 0x0a) return bad("not_png");

  // the CRC of one chunk: crc32 over a VIEW of the input (type + data), nothing is copied
  const crcOk = (pos: number, len: number): boolean =>
    ((crc32(input.subarray(pos + 4, pos + 8 + len)) >>> 0) === input.readUInt32BE(pos + 8 + len));

  const keep: Buffer[] = [SIG];
  let pos = 8;
  let nonIdat = 0;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let plteEntries = 0;
  let ihdrSeen = false;
  let plteSeen = false;
  let trnsSeen = false;
  let idatSeen = false;
  let idatClosed = false; // a non-IDAT chunk came after the IDAT run: a later IDAT is multi_idat
  let idatRunStart = 0;
  let idatRunEnd = 0;
  let iend: Buffer | undefined;

  for (;;) {
    if (pos >= input.length) return bad("no_iend"); // the file ends without IEND
    if (pos + 12 > input.length) return bad("truncated"); // a lone tail
    const len = input.readUInt32BE(pos);
    const typeOff = pos + 4;
    if (!isLetter(input[typeOff]) || !isLetter(input[typeOff + 1]) || !isLetter(input[typeOff + 2]) || !isLetter(input[typeOff + 3])) {
      return bad("unsupported"); // a chunk type must be ASCII letters
    }
    const type = input.toString("latin1", typeOff, typeOff + 4);
    const end = pos + 12 + len;
    if (end > input.length) return bad("truncated"); // a length past EOF
    if ((input[typeOff] & 0x20) === 0 && !CRITICAL.has(type)) return bad("unsupported"); // an unknown critical chunk
    if (!ihdrSeen && type !== "IHDR") return bad("bad_ihdr"); // IHDR must be the first chunk

    if (type === "IDAT") {
      if (len === 0) return bad("unsupported"); // a deliberate tightening: no browser encoder writes one
      if (idatClosed) return bad("multi_idat"); // the IDATs must be contiguous
      if (!crcOk(pos, len)) return bad("bad_crc");
      if (!idatSeen) {
        if (colorType === 3 && !plteSeen) return bad("bad_ihdr"); // a palette image needs its PLTE before the data
        idatSeen = true;
        idatRunStart = pos;
      }
      idatRunEnd = end;
      pos = end;
      continue; // IDATs are unbounded and never counted against the non-IDAT cap
    }
    if (++nonIdat > MAX_NON_IDAT) return bad("too_many_chunks"); // dropped chunks count too

    if (type === "IHDR") {
      if (ihdrSeen) return bad("unsupported"); // a second IHDR
      if (len !== 13) return bad("bad_ihdr");
      if (!crcOk(pos, len)) return bad("bad_crc");
      width = input.readUInt32BE(pos + 8);
      height = input.readUInt32BE(pos + 12);
      const depth = input[pos + 16];
      colorType = input[pos + 17];
      if (input[pos + 18] !== 0 || input[pos + 19] !== 0) return bad("bad_ihdr"); // compression and filter must be 0
      if (DEPTH_PAIRS[colorType] === undefined || !(DEPTH_PAIRS[colorType] as readonly number[]).includes(depth)) return bad("bad_ihdr");
      if (input[pos + 20] !== 0) return bad("unsupported"); // interlace 0 only
      if (width < MIN_SIDE || width > MAX_SIDE || height < MIN_SIDE || height > MAX_SIDE) return bad("bad_size");
      ihdrSeen = true;
      keep.push(input.subarray(pos, end));
      pos = end;
      continue;
    }
    if (type === "PLTE") {
      if (plteSeen) return bad("unsupported"); // a second PLTE
      if (idatSeen) return bad("unsupported"); // after IDAT
      if (colorType === 0 || colorType === 4) return bad("unsupported"); // no palette in grey types
      if (len === 0 || len % 3 !== 0 || len / 3 > 256) return bad("unsupported"); // 1..256 entries
      plteSeen = true; // every ACCEPTED PLTE counts: a second suggested palette is refused like any duplicate
      if (colorType === 3) {
        if (!crcOk(pos, len)) return bad("bad_crc");
        plteEntries = len / 3;
        keep.push(input.subarray(pos, end));
      } // types 2/6: a legal "suggested palette" - DROPPED (nothing visible changes); its CRC is unchecked like any dropped chunk
      pos = end;
      continue;
    }
    if (type === "tRNS") {
      if (trnsSeen) return bad("unsupported"); // a second tRNS
      if (idatSeen) return bad("unsupported"); // after IDAT
      if (colorType === 4 || colorType === 6) return bad("unsupported"); // alpha types carry it in the data
      if (colorType === 3) {
        if (!plteSeen) return bad("unsupported"); // tRNS must follow its PLTE
        if (len > plteEntries) return bad("bad_ihdr"); // at most one sample per palette entry
      } else if (len !== (colorType === 0 ? 2 : 6)) return bad("unsupported"); // one 16-bit sample (grey) or three (RGB)
      if (!crcOk(pos, len)) return bad("bad_crc");
      trnsSeen = true;
      keep.push(input.subarray(pos, end));
      pos = end;
      continue;
    }
    if (type === "IEND") {
      if (len !== 0) return bad("unsupported"); // IEND holds nothing: never copy a payload
      if (!crcOk(pos, len)) return bad("bad_crc");
      if (!idatSeen) return bad("no_idat");
      iend = input.subarray(pos, end);
      break; // everything after IEND is dropped (a second PNG, trailing garbage)
    }
    // an ancillary chunk: DROPPED, its CRC deliberately unchecked (see the header comment)
    idatClosed = idatSeen; // a chunk after the IDAT run closes it: a later IDAT is multi_idat
    pos = end;
  }

  if (!ihdrSeen || iend === undefined) return bad("bad_ihdr"); // unreachable, TypeScript narrowing
  // the IDAT run is copied as ONE subarray: chunk headers and CRCs verbatim, a single pass
  const bytes = Buffer.concat([...keep, input.subarray(idatRunStart, idatRunEnd), iend]);
  if (bytes.length > maxBytes) return bad("too_large");
  const v = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return { ok: true, bytes, v, width, height };
}
