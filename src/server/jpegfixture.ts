// Crafted JPEGs for the stripper tests (terminal backgrounds spec, T2): a NON-test helper, so
// the *.test.ts glob never runs it. Builds a structurally valid baseline or progressive file
// from named parts; the raw* parts let a test craft refusals (lying lengths, hostile markers)
// without weakening the named ones. No pixels are ever decoded.
export interface JpegSofPart {
  marker?: number; // SOF0 (0xc0, default), SOF1 (0xc1) or SOF2 (0xc2, progressive)
  w?: number; // default 800
  h?: number; // default 600
  comps?: number; // Nf, default 3
  precision?: number; // default 8
}
export interface JpegAppPart {
  marker: number; // E0..EF
  payload: Buffer;
}
export interface JpegParts {
  sof?: JpegSofPart;
  app?: JpegAppPart[];
  com?: Buffer;
  extraSof?: boolean; // a second SOF (multi_sof)
  sos?: number; // scans, default 1
  entropy?: Buffer; // per-scan entropy data, default a few FF-free bytes
  mid?: Buffer; // raw bytes between the first and the second scan (e.g. an APPn between scans)
  rawHead?: Buffer; // raw bytes in the header area, before the SOF (crafted refusals)
  rawAfterSof?: Buffer; // raw bytes right after the SOF, before the first scan
  trailer?: Buffer; // raw bytes after the EOI (a second JPEG, garbage)
  omit?: ("soi" | "eoi" | "sof" | "sos")[];
}

const u16 = (n: number): Buffer => Buffer.from([(n >> 8) & 0xff, n & 0xff]);

/** One length-bearing segment: FF, marker, length, payload. */
export const jpegSeg = (marker: number, payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from([0xff, marker]), u16(payload.length + 2), payload]);

export function jpeg(parts: JpegParts = {}): Buffer {
  const omit = new Set(parts.omit ?? []);
  const p = parts.sof ?? {};
  const marker = p.marker ?? 0xc0;
  const w = p.w ?? 800;
  const h = p.h ?? 600;
  const comps = p.comps ?? 3;
  const precision = p.precision ?? 8;
  const entropy = parts.entropy ?? Buffer.from([0x12, 0x34, 0x56, 0x78, 0x9a]);
  const scans = Math.max(1, parts.sos ?? 1);
  const sofPayload = Buffer.alloc(6 + 3 * comps); // precision, h, w, Nf, then 3 bytes per component
  sofPayload[0] = precision;
  sofPayload.writeUInt16BE(h, 1);
  sofPayload.writeUInt16BE(w, 3);
  sofPayload[5] = comps;
  const sosPayload = Buffer.alloc(4 + 2 * comps); // Ns, then 2 bytes per component, then Ss, Se, AhAl (segment length 6 + 2*Ns)
  sosPayload[0] = comps;
  sosPayload[sosPayload.length - 2] = 63; // Se
  const out: Buffer[] = [];
  if (!omit.has("soi")) out.push(Buffer.from([0xff, 0xd8]));
  out.push(jpegSeg(0xdb, Buffer.alloc(66, 1))); // DQT
  out.push(jpegSeg(0xc4, Buffer.alloc(4, 2))); // DHT
  if (parts.rawHead) out.push(parts.rawHead);
  for (const a of parts.app ?? []) out.push(jpegSeg(a.marker, a.payload));
  if (parts.com !== undefined) out.push(jpegSeg(0xfe, parts.com));
  if (!omit.has("sof")) {
    out.push(jpegSeg(marker, sofPayload));
    if (parts.rawAfterSof) out.push(parts.rawAfterSof);
    if (parts.extraSof) out.push(jpegSeg(marker, sofPayload));
  }
  if (!omit.has("sos")) {
    for (let i = 0; i < scans; i++) {
      if (i === 1 && parts.mid) out.push(parts.mid);
      out.push(jpegSeg(0xda, sosPayload));
      out.push(entropy);
    }
  }
  if (!omit.has("eoi")) out.push(Buffer.from([0xff, 0xd9]));
  if (parts.trailer) out.push(parts.trailer);
  return Buffer.concat(out);
}
