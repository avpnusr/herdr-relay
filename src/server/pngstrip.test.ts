// The PNG stripper ([lc32] T1): an allowlist chunk walker that never inflates. Chromium
// writes hundreds of IDATs; a flood must cost one pass. Kept: IHDR, PLTE (type 3),
// tRNS, the CONTIGUOUS IDAT run (ONE subarray), IEND. Everything else - and everything
// after IEND - is dropped. The reason words are the only text that leaves the module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { PNG_MAX_BYTES, stripPng, type PngStripResult } from "./pngstrip.ts";
import { png, pngChunk } from "./pngfixture.ts";

const okStrip = (input: Buffer) => {
  const r = stripPng(input);
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`);
  return r as Extract<PngStripResult, { ok: true }>;
};
const refused = (input: Buffer, reason: string, note = "") => {
  const r = stripPng(input);
  if (r.ok) assert.fail(`expected the refusal ${reason}${note ? ` (${note})` : ""}, got ok v=${r.v}`);
  assert.equal(r.reason, reason, `${note} ${JSON.stringify(input.subarray(0, 24))}`);
};
/** A tiny test-local chunk-name walk of a CLEAN PNG (up to IEND). */
const namesOf = (b: Buffer): string[] => {
  assert.equal(b.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "the walk starts at the signature");
  const res: string[] = [];
  let pos = 8;
  for (;;) {
    const type = b.toString("latin1", pos + 4, pos + 8);
    res.push(type);
    if (type === "IEND") return res;
    pos += 12 + b.readUInt32BE(pos);
  }
};

test("valid colour types and depths: kept chunk for chunk, idempotent, v is the content hash", () => {
  const cases = [
    { colorType: 0, depth: 8 }, // grey
    { colorType: 2, depth: 8 }, // RGB
    { colorType: 2, depth: 16 }, // RGB 16-bit
    { colorType: 6, depth: 8 }, // RGBA
    { colorType: 3, depth: 8, plte: 4 }, // palette with PLTE
    { colorType: 4, depth: 16 }, // grey-alpha
  ] as const;
  for (const c of cases) {
    const file = png({ w: 320, h: 200, ...c });
    const r = okStrip(file);
    assert.equal(r.width, 320, JSON.stringify(c));
    assert.equal(r.height, 200, JSON.stringify(c));
    assert.equal(r.bytes[0], 0x89, "starts with the signature");
    assert.deepEqual(r.bytes.subarray(r.bytes.length - 12), pngChunk("IEND", Buffer.alloc(0)), "ends with the canonical IEND");
    assert.equal(r.v, createHash("sha256").update(r.bytes).digest("hex").slice(0, 16), "v is the sha of the stored bytes");
    assert.deepEqual(namesOf(r.bytes), namesOf(file), "nothing dropped: the output holds the same chunks");
    const again = stripPng(r.bytes);
    assert.ok(again.ok, "idempotent: the output re-validates");
    if (again.ok) assert.ok(again.bytes.equals(r.bytes), "identical bytes");
  }
  // a kept PLTE and tRNS ride along for type 3
  const withBoth = okStrip(png({ colorType: 3, plte: 3, trns: Buffer.from([10, 20, 0]) }));
  assert.ok(namesOf(withBoth.bytes).includes("PLTE"));
  assert.ok(namesOf(withBoth.bytes).includes("tRNS"));
});

test("many IDATs: 300 x 8 KB kept byte for byte; 200 000 one-byte IDATs in one pass", () => {
  const many = png({ idats: Array.from({ length: 300 }, () => 8192) });
  const r = okStrip(many);
  assert.ok(r.bytes.equals(many), "nothing dropped, so the output IS the input (headers and CRCs verbatim)");
  const flood = png({ idats: Array.from({ length: 200_000 }, () => 1) });
  const t0 = performance.now();
  const r2 = okStrip(flood);
  const ms = performance.now() - t0;
  assert.ok(r2.bytes.equals(flood), "the flood too is kept whole");
  assert.ok(ms < 3000, `a flood costs one pass: ${Math.round(ms)} ms (budget 3 s)`);
});

test("a zero-length IDAT is refused at the first one, even in a 3 MiB flood", () => {
  const flood = png({ idats: Array.from({ length: 262_000 }, () => 0) });
  assert.ok(flood.length > 3 * 1024 * 1024 - 4096, "the input passes 3 MiB of chunk overhead");
  const t0 = performance.now();
  refused(flood, "unsupported", "a deliberate tightening: no browser encoder writes one");
  assert.ok(performance.now() - t0 < 200, "refused at the first one");
});

test("the real Chromium canvas sample: ok, kept names, idempotent", () => {
  const sample = readFileSync(new URL("./testdata/chromium-canvas.png", import.meta.url));
  const r = okStrip(sample);
  assert.ok(r.bytes.equals(sample), "the sample holds only kept chunks: the output IS the input");
  const names = namesOf(r.bytes);
  assert.equal(names[0], "IHDR");
  assert.equal(names[names.length - 1], "IEND");
  assert.ok(names.slice(1, -1).every((n) => n === "IDAT"), "only IHDR, IDATs, IEND");
  assert.equal(r.width, 320);
  assert.equal(r.height, 200);
});

test("ancillary and private chunks are dropped, before and between the kept ones; everything after IEND too", () => {
  const marker = (s: string): Buffer => Buffer.from(s);
  const file = png({
    colorType: 3, plte: 2,
    extra: [
      { type: "tEXt", data: marker("GPSLATITUDE-47-11"), before: "plte" },
      { type: "eXIf", data: marker("Exif\0\0GPS"), before: "idat" },
      { type: "prIv", data: marker("PRIVATE-DATA-1"), before: "idat" },
      { type: "zTXt", data: marker("ZTXT"), before: "iend" },
      { type: "iTXt", data: marker("ITXT"), before: "iend" },
    ],
    trailer: Buffer.concat([Buffer.from("AFTER-IEND-MARKER"), Buffer.alloc(93, 7), png({ w: 64, h: 64 })]), // a marker, garbage AND a second PNG after IEND
  });
  const r = okStrip(file);
  for (const s of ["GPSLATITUDE", "Exif", "PRIVATE-DATA-1", "ZTXT", "ITXT"]) {
    assert.ok(!r.bytes.includes(marker(s)), `${s} must not survive`);
  }
  assert.ok(!r.bytes.includes(marker("AFTER-IEND-MARKER")), "nothing after IEND survives, not even the marker");
  assert.deepEqual(r.bytes.subarray(-12), pngChunk("IEND", Buffer.alloc(0)), "the output ends with the canonical IEND");
  assert.equal(r.bytes.length, 8 + 25 + 18 + 76 + 12, "exactly the kept chunks' total: sig + IHDR + PLTE(2x3=6 data) + IDAT(64) + IEND");
  const names = namesOf(r.bytes);
  assert.deepEqual(names, ["IHDR", "PLTE", "IDAT", "IEND"], "only the kept chunks");
  // an animated PNG keeps its first frame: acTL/fcTL are ancillary and dropped
  const animated = okStrip(png({
    extra: [
      { type: "acTL", data: marker("ACTL"), before: "idat" },
      { type: "fcTL", data: marker("FCTL"), before: "idat" },
    ],
  }));
  assert.ok(!animated.bytes.includes(marker("ACTL")) && !animated.bytes.includes(marker("FCTL")));
  assert.deepEqual(namesOf(animated.bytes), ["IHDR", "IDAT", "IEND"]);
});

test("dropped metadata set: every named ancillary type is dropped without a CRC check", () => {
  const types = ["tEXt", "zTXt", "iTXt", "eXIf", "tIME", "pHYs", "gAMA", "cHRM", "sRGB", "iCCP", "bKGD", "sBIT", "hIST"];
  const file = png({
    extra: [
      ...types.map((t) => ({ type: t, data: Buffer.from([1, 2, 3]), before: "idat" as const, badCrc: true })), // deliberately bad CRCs: dropped anyway
      { type: "acTL", data: Buffer.from([1]), before: "idat" },
      { type: "fcTL", data: Buffer.from([1]), before: "idat" },
    ],
  });
  const r = okStrip(file);
  assert.deepEqual(namesOf(r.bytes), ["IHDR", "IDAT", "IEND"], "all dropped, CRC unchecked by design");
});

test("refusals, each with its pinned reason", () => {
  refused(Buffer.alloc(0), "not_png");
  refused(Buffer.from([0x89, 0x50, 0x4e, 0x47]), "not_png", "too short");
  const brokenSig = png(); brokenSig[0] = 0x88;
  refused(brokenSig, "not_png", "a broken signature");
  // IHDR rules
  refused(png({ ihdrLen: 12 }), "bad_ihdr", "a 12-byte IHDR");
  refused(png({ omit: ["ihdr"] }), "bad_ihdr", "a missing IHDR (the IDAT comes first)");
  refused(png({ compression: 1 }), "bad_ihdr");
  refused(png({ filter: 1 }), "bad_ihdr");
  refused(png({ colorType: 0, depth: 3 }), "bad_ihdr", "(0, 3)");
  refused(png({ colorType: 2, depth: 4 }), "bad_ihdr", "(2, 4)");
  refused(png({ colorType: 3, depth: 16 }), "bad_ihdr", "(3, 16)");
  refused(png({ colorType: 6, depth: 4 }), "bad_ihdr", "(6, 4)");
  refused(png({ colorType: 7 as unknown as 6, depth: 8 }), "bad_ihdr", "an invalid colour type");
  refused(png({ colorType: 3 }), "bad_ihdr", "type 3 without PLTE (at the IDAT)");
  // sides
  refused(png({ w: 15 }), "bad_size");
  refused(png({ w: 2049 }), "bad_size");
  refused(png({ h: 15 }), "bad_size");
  refused(png({ h: 2049 }), "bad_size");
  // CRC on kept chunks
  refused(png({ badCrc: "ihdr" }), "bad_crc");
  refused(png({ badCrc: "idat" }), "bad_crc");
  refused(png({ badCrc: "iend" }), "bad_crc");
  // interlace and chunk types
  refused(png({ interlace: 1 }), "unsupported", "interlace 1 only");
  refused(png({ extra: [{ type: "ABCD", data: Buffer.alloc(4), before: "idat" }] }), "unsupported", "an unknown critical chunk");
  refused(png({ extra: [{ type: "1EXt", data: Buffer.alloc(4), before: "idat" }] }), "unsupported", "a digit in the type");
  // PLTE rules
  refused(png({ colorType: 3, plte: 0 }), "unsupported", "a zero-entry PLTE");
  refused(png({ extra: [{ type: "PLTE", data: Buffer.alloc(4), before: "idat" }] }), "unsupported", "a 4-byte PLTE");
  refused(png({ colorType: 0, extra: [{ type: "PLTE", data: Buffer.alloc(3), before: "idat" }] }), "unsupported", "PLTE in a grey image");
  refused(png({ colorType: 3, plte: 4, extra: [{ type: "PLTE", data: Buffer.alloc(3), before: "idat" }] }), "unsupported", "a second PLTE");
  refused(png({ colorType: 3, plte: 4, extra: [{ type: "PLTE", data: Buffer.alloc(3), before: "iend" }] }), "unsupported", "PLTE after IDAT");
  // tRNS rules
  refused(png({ colorType: 2, trns: Buffer.alloc(3) }), "unsupported", "3 bytes for type 2");
  refused(png({ colorType: 0, trns: Buffer.alloc(3) }), "unsupported", "3 bytes for type 0");
  refused(png({ colorType: 6, trns: Buffer.alloc(6) }), "unsupported", "tRNS for type 6");
  refused(png({ colorType: 4, trns: Buffer.alloc(2) }), "unsupported", "tRNS for type 4");
  refused(png({ colorType: 3, plte: 2, extra: [{ type: "tRNS", data: Buffer.alloc(1), before: "plte" }] }), "unsupported", "tRNS before PLTE");
  refused(png({ colorType: 3, plte: 2, trns: Buffer.alloc(3) }), "bad_ihdr", "tRNS longer than the palette");
  refused(png({ colorType: 3, plte: 2, trns: Buffer.alloc(1), extra: [{ type: "tRNS", data: Buffer.alloc(1), before: "idat" }] }), "unsupported", "a second tRNS");
  // a second IHDR
  refused(png({ extra: [{ type: "IHDR", data: Buffer.alloc(13), before: "idat" }] }), "unsupported", "a second IHDR");
  // IEND with a payload: never copied
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 6;
  refused(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", Buffer.alloc(16, 1)),
    pngChunk("IEND", Buffer.alloc(4)), // a length-4 IEND: refused
  ]), "unsupported", "IEND must have length 0");
  // truncation
  const cut = png({ extra: [{ type: "tEXt", data: Buffer.alloc(100), before: "idat" }] });
  refused(cut.subarray(0, cut.length - 50), "truncated", "a chunk cut off");
  refused(png().subarray(0, 8 + 25 + 20), "truncated", "cut inside the first IDAT's data");
  refused(png().subarray(0, png().length - 5), "truncated", "cut inside the IEND's CRC");
  // the non-IDAT cap counts dropped chunks
  refused(png({ extra: Array.from({ length: 31 }, (_, i) => ({ type: "tEXt", data: Buffer.from([i]), before: "idat" as const })) }), "too_many_chunks", "33 non-IDAT");
  okStrip(png({ extra: Array.from({ length: 30 }, (_, i) => ({ type: "tEXt", data: Buffer.from([i]), before: "idat" as const })) })); // 32: accepted
  // contiguity
  refused(png({ idats: [64, 64], extra: [{ type: "tEXt", data: Buffer.alloc(4), before: "midIdat" }] }), "multi_idat", "IDAT, tEXt, IDAT");
  // missing pieces
  refused(png({ omit: ["idat"] }), "no_idat");
  refused(png({ omit: ["iend"] }), "no_iend");
});

test("PLTE for colour types 2 and 6 is dropped (a legal suggested palette, nothing visible changes)", () => {
  const file = png({ colorType: 2, plte: 4 });
  const r = okStrip(file);
  assert.ok(!namesOf(r.bytes).includes("PLTE"), "dropped for type 2");
  const file6 = png({ colorType: 6, plte: 2 });
  assert.ok(!namesOf(okStrip(file6).bytes).includes("PLTE"), "dropped for type 6");
  assert.ok(namesOf(okStrip(png({ colorType: 3, plte: 4 })).bytes).includes("PLTE"), "kept for type 3");
});

test("maxBytes: raises and lowers the cap, bad values fall back to the default", () => {
  const overhead = 8 + 25 + 12 + 12; // sig + IHDR + IDAT chunk(64) + IEND
  const sixHundred = png({ idats: [600 * 1024 - overhead] });
  assert.ok(stripPng(sixHundred).ok, "600 KiB is ok under the 3 MiB default");
  const over3 = png({ idats: [PNG_MAX_BYTES - overhead + 1] });
  const over = stripPng(over3);
  assert.ok(!over.ok, "over the default");
  if (!over.ok) assert.equal(over.reason, "too_large");
  const lowered = stripPng(sixHundred, { maxBytes: 100 * 1024 });
  assert.ok(!lowered.ok && lowered.reason === "too_large", "lowered cap refuses with too_large");
  for (const badMax of [NaN, 0, -1, Infinity, "5", null]) {
    assert.ok(stripPng(sixHundred, { maxBytes: badMax as number }).ok, `maxBytes ${String(badMax)} falls back to the default`);
  }
  // a kept-chunk CRC is checked even under an option
  refused(png({ badCrc: "ihdr" }), "bad_crc");
});

test("source rows: no inflate/unzip/deflate, one subarray for the IDAT run, no per-IDAT buffers", () => {
  const src = readFileSync(new URL("./pngstrip.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\binflate\b|\bunzip\b|\bdeflate\b/.test(code), "never inflates");
  assert.ok(/input\.subarray\(idatRunStart, idatRunEnd\)/.test(code), "the IDAT run is ONE subarray (a single pass, no per-IDAT buffers)");
  assert.ok(/import\s*\{\s*crc32\s*\}\s*from\s*"node:zlib"/.test(src), "the only node:zlib import is { crc32 }");
  assert.equal(src.split('from "node:zlib"').length - 1, 1, "no second zlib import");
});


// --- the fix reviews: bad CRCs on EVERY kept chunk, duplicate suggested palettes ---

test("a bad CRC on the LAST of 300 IDATs, on a kept PLTE and on a kept tRNS is refused", () => {
  refused(png({ idats: Array.from({ length: 300 }, () => 64), badCrc: "idat-last" }), "bad_crc", "the last IDAT of 300");
  refused(png({ colorType: 3, plte: 4, badCrc: "plte" }), "bad_crc", "a kept PLTE of a type-3 image");
  refused(png({ colorType: 3, plte: 4, trns: Buffer.alloc(2), badCrc: "trns" }), "bad_crc", "a kept tRNS");
  // and the first IDAT still too (the pre-fix behaviour)
  refused(png({ idats: [64, 64], badCrc: "idat" }), "bad_crc", "the first IDAT");
});

test("a second suggested PLTE in a type 2/6 image is refused like any duplicate", () => {
  refused(png({ colorType: 2, plte: 4, extra: [{ type: "PLTE", data: Buffer.alloc(3), before: "idat" }] }), "unsupported", "two PLTEs in an RGB image");
  refused(png({ colorType: 6, plte: 2, extra: [{ type: "PLTE", data: Buffer.alloc(3), before: "idat" }] }), "unsupported", "two PLTEs in an RGBA image");
  okStrip(png({ colorType: 2, plte: 4 })); // one suggested PLTE is dropped, not refused
});
