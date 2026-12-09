// The JPEG stripper (terminal backgrounds spec rev 2 + amendments A1, T2): a byte-level state
// machine over the WHOLE input with an explicit allowlist. Never decodes pixels; never keeps
// client-controlled bytes except the validated image segments themselves. Output = SOI + kept
// segments + EOI, so nothing after the first EOI and no APPn/COM ever reaches storage.
// The reason strings below are the ONLY text that leaves this module.
// Residual (lead's call, documented for T9): DQT/DHT/entropy bytes are copied verbatim and may
// hold any bytes (libjpeg bounds table parsing by the segment length); SOF component
// ids/sampling and SOS selectors are not checked (a browser refuses such a file: a broken
// picture, nothing more).
import { createHash } from "node:crypto";

export const JPEG_MAX_BYTES = 512 * 1024;

export type StripReason =
  | "not_jpeg" // no SOI, a second SOI, a stray non-marker byte
  | "truncated" // no EOI, a lone FF, a missing/lying segment length, a segment crossing EOF, no scan
  | "no_sof" // SOS before any SOF, or an EOI with neither SOF nor scan
  | "multi_sof" // a second SOF
  | "unsupported" // SOF3/5-15, DAC, DNL, JPG, DHP, EXP, RST outside a scan, TEM, reserved, bad precision
  | "too_many_segments" // more than 64 length-bearing segments
  | "bad_size" // a side outside 16..2048
  | "bad_components" // components not 1 or 3, a SOF/SOS length that does not match its component count
  | "too_large" // the stripped output is over maxBytes (default JPEG_MAX_BYTES)
  | "fill_bytes"; // FF FF fill runs

export type StripResult =
  | { ok: true; bytes: Buffer; v: string; width: number; height: number }
  | { ok: false; reason: StripReason };

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const DHT = 0xc4;
const DQT = 0xdb;
const DRI = 0xdd;
const COM = 0xfe;
const MAX_SEGMENTS = 64;
const MIN_SIDE = 16;
const MAX_SIDE = 2048;

const isSof = (m: number): boolean => m === 0xc0 || m === 0xc1 || m === 0xc2;

/**
 * Walk and strip one JPEG. Kept verbatim: DQT, DHT, DRI, exactly ONE SOF0/SOF1/SOF2 (8-bit,
 * 1 or 3 components, each side 16..2048), SOS plus its entropy data (FF00 and RST0-7 stay in
 * the scan; the next allowed marker ends it, so progressive files with several scans work).
 * Dropped: every APPn, COM, and EVERYTHING after the first EOI. Everything else is refused.
 * `maxBytes` ([lc32], the upload route's 3 MiB cap): overrides the size cap of the STRIPPED
 * output; a non-finite or <= 0 value means the JPEG_MAX_BYTES default. The side cap, the
 * segment cap and every other rule are NOT options. `v` = the first 16 hex chars of the
 * sha256 of the STORED (stripped) bytes.
 */
export function stripJpeg(input: Buffer, opts?: { maxBytes?: number }): StripResult {
  const maxBytes = typeof opts?.maxBytes === "number" && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : JPEG_MAX_BYTES;
  const bad = (reason: StripReason): StripResult => ({ ok: false, reason });
  if (input.length < 2 || input[0] !== 0xff || input[1] !== SOI) return bad("not_jpeg");
  const out: Buffer[] = [input.subarray(0, 2)]; // SOI
  let i = 2;
  let mode: "header" | "entropy" = "header";
  let scanStart = 0; // where the current scan's entropy data begins
  let segments = 0;
  let scans = 0;
  let sof: { w: number; h: number; nf: number } | undefined;

  for (;;) {
    if (i >= input.length) return bad("truncated"); // the file ran out without an EOI
    if (mode === "entropy") {
      if (input[i] !== 0xff) {
        i++; // entropy data
        continue;
      }
    } else if (input[i] !== 0xff) return bad("not_jpeg"); // a marker must start here
    if (i + 1 >= input.length) return bad("truncated"); // a lone FF as the last byte
    const m = input[i + 1];
    if (mode === "entropy" && (m === 0x00 || (m >= 0xd0 && m <= 0xd7))) {
      i += 2; // FF00 stuffing and RST markers stay inside the scan
      continue;
    }
    if (m === 0xff) return bad("fill_bytes"); // FF FF fill run, in either state
    if (m === SOI) return bad("not_jpeg"); // a second SOI
    if (m === EOI) {
      if (scans === 0) return bad(sof === undefined ? "no_sof" : "truncated"); // EOI before any scan
      if (mode === "entropy") out.push(input.subarray(scanStart, i)); // the last scan's data
      out.push(input.subarray(i, i + 2));
      break; // everything after the first EOI is dropped
    }
    if (m === 0x00) return bad("not_jpeg"); // stuffing outside a scan
    if (m === 0x01 || (m >= 0x02 && m <= 0xbf) || (m >= 0xf0 && m <= 0xfd)) return bad("unsupported"); // TEM, reserved
    if (m >= 0xd0 && m <= 0xd7) return bad("unsupported"); // RST outside a scan
    if ((m >= 0xc3 && m <= 0xcf && m !== DHT) || m === 0xdc || m === 0xde || m === 0xdf) return bad("unsupported"); // SOF3/5-15, DAC, DNL, DHP, EXP
    if (++segments > MAX_SEGMENTS) return bad("too_many_segments");
    if (i + 4 > input.length) return bad("truncated"); // no length bytes
    const len = input.readUInt16BE(i + 2);
    if (len < 2) return bad("truncated");
    const end = i + 2 + len;
    if (end > input.length) return bad("truncated"); // the segment crosses EOF
    if (mode === "entropy") {
      out.push(input.subarray(scanStart, i)); // the scan ended at this marker
      mode = "header";
    }
    if (isSof(m)) {
      if (sof !== undefined) return bad("multi_sof");
      const p = input.subarray(i + 4, end);
      if (p.length < 6) return bad("bad_components");
      const nf = p[5];
      if (len !== 8 + 3 * nf) return bad("bad_components");
      if (p[0] !== 8) return bad("unsupported"); // only 8-bit precision
      if (nf !== 1 && nf !== 3) return bad("bad_components");
      const h = p.readUInt16BE(1);
      const w = p.readUInt16BE(3);
      if (h < MIN_SIDE || h > MAX_SIDE || w < MIN_SIDE || w > MAX_SIDE) return bad("bad_size");
      sof = { w, h, nf };
      out.push(input.subarray(i, end));
    } else if (m === SOS) {
      if (sof === undefined) return bad("no_sof"); // SOS before any SOF
      const p = input.subarray(i + 4, end);
      if (p.length < 1) return bad("bad_components");
      const ns = p[0];
      if (len !== 6 + 2 * ns || ns < 1 || ns > sof.nf) return bad("bad_components");
      out.push(input.subarray(i, end));
      scans++;
      scanStart = end;
      mode = "entropy";
      i = end;
      continue;
    } else if (m === DHT || m === DQT || m === DRI) {
      if (m === DRI && len !== 4) return bad("unsupported"); // a DRI holds exactly one 2-byte restart interval
      out.push(input.subarray(i, end)); // tables and restart intervals are kept
    } else if ((m >= 0xe0 && m <= 0xef) || m === COM) {
      // APPn (Exif, XMP, ICC, MPF, JFXX thumbnails, Photoshop) and COM are dropped
    } else {
      return bad("unsupported");
    }
    i = end;
  }

  const bytes = Buffer.concat(out);
  if (bytes.length > maxBytes) return bad("too_large");
  const v = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return { ok: true, bytes, v, width: sof!.w, height: sof!.h };
}
