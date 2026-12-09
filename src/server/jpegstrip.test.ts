// The JPEG stripper (terminal backgrounds spec rev 2 + amendments A1, T2): a byte-level state
// machine with an explicit allowlist. It never decodes pixels; the reason strings are the only
// text that leaves the module. The rows here are adversarial on purpose: a naive scanner that
// stops at the first FF, keeps APPn or trusts lengths must fail at least one of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { JPEG_MAX_BYTES, stripJpeg, type StripResult } from "./jpegstrip.ts";
import { jpeg, jpegSeg } from "./jpegfixture.ts";

const okStrip = (input: Buffer) => {
  const r = stripJpeg(input);
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`);
  return r as Extract<StripResult, { ok: true }>;
};
const refused = (input: Buffer, reason: string, note = "") => {
  const r = stripJpeg(input);
  if (r.ok) assert.fail(`expected the refusal ${reason}${note ? ` (${note})` : ""}, got ok v=${r.v}`);
  assert.equal(r.reason, reason, `${note} ${JSON.stringify(input.subarray(0, 24))}`);
};

/** A tiny test-local marker walk: every marker of a CLEAN stripped file up to the EOI. */
const markersOf = (b: Buffer): number[] => {
  const res: number[] = [];
  let i = 2; // after the SOI
  for (;;) {
    assert.equal(b[i], 0xff, "the walk stays on markers");
    const m = b[i + 1];
    res.push(m);
    if (m === 0xd9) return res;
    if (m === 0xda) {
      const len = b.readUInt16BE(i + 2);
      let j = i + 2 + len;
      while (j < b.length) {
        if (b[j] === 0xff) {
          const n = j + 1 < b.length ? b[j + 1] : -1;
          if (n !== 0x00 && !(n >= 0xd0 && n <= 0xd7)) break;
          j += 2;
          continue;
        }
        j++;
      }
      i = j;
      continue;
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
};
const count = (b: Buffer, pat: Buffer): number => {
  let n = 0;
  let i = b.indexOf(pat);
  while (i !== -1) {
    n++;
    i = b.indexOf(pat, i + 1);
  }
  return n;
};

test("a valid baseline strips to itself: idempotent, v stable, width and height from the SOF", () => {
  assert.equal(JPEG_MAX_BYTES, 512 * 1024, "the cap");
  const file = jpeg();
  const r = okStrip(file);
  assert.equal(r.bytes[0], 0xff);
  assert.equal(r.bytes[1], 0xd8);
  assert.equal(r.bytes[r.bytes.length - 2], 0xff);
  assert.equal(r.bytes[r.bytes.length - 1], 0xd9);
  assert.deepEqual(r.bytes, file, "a clean file is kept byte for byte");
  assert.equal(r.width, 800);
  assert.equal(r.height, 600);
  assert.equal(r.v, createHash("sha256").update(r.bytes).digest("hex").slice(0, 16), "v is sha256 of the stored bytes");
  const again = okStrip(r.bytes);
  assert.deepEqual(again.bytes, r.bytes, "idempotent");
  assert.equal(again.v, r.v, "v is stable across re-feeds");
  // an already clean file plus a JFIF APP0: the output equals the input minus the APP0
  const withApp0 = jpeg({ app: [{ marker: 0xe0, payload: Buffer.from("JFIF\0\x01") }] });
  const r2 = okStrip(withApp0);
  assert.deepEqual(r2.bytes, file, "only the APP0 is gone");
  assert.equal(r2.v, r.v, "content addressing ignores APP0");
});

test("no APPn and no COM survives: Exif+GPS, XMP, ICC, Photoshop, a JFXX thumbnail and a COM are all dropped", () => {
  const hostile = jpeg({
    app: [
      { marker: 0xe1, payload: Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("GPSLATITUDE-47-11")]) },
      { marker: 0xe1, payload: Buffer.from("XMP-PAYLOAD") },
      { marker: 0xe2, payload: Buffer.from("ICC-PROFILE") },
      { marker: 0xed, payload: Buffer.from("PHOTOSHOP-IPTC") },
      { marker: 0xe0, payload: Buffer.concat([Buffer.from("JFXX\0"), Buffer.from([0xff, 0xd8]), Buffer.alloc(12, 7), Buffer.from([0xff, 0xd9])]) },
    ],
    com: Buffer.from("SECRET-COMMENT"),
  });
  const r = okStrip(hostile);
  for (const s of ["GPSLATITUDE", "Exif", "XMP-PAYLOAD", "ICC-PROFILE", "PHOTOSHOP-IPTC", "JFXX", "SECRET-COMMENT"]) {
    assert.ok(!r.bytes.includes(Buffer.from(s)), `${s} must not survive`);
  }
  const ms = markersOf(r.bytes);
  assert.ok(!ms.some((m) => (m >= 0xe0 && m <= 0xef) || m === 0xfe), "no APPn, no COM");
  assert.ok(ms.every((m) => m === 0xdb || m === 0xc4 || m === 0xc0 || m === 0xda || m === 0xd9), `only DQT/DHT/SOF/SOS/EOI: ${ms.map((m) => m.toString(16))}`);
});

test("a polyglot: a second JPEG after the EOI and trailing garbage are dropped; bytes before the EOI inside a scan are kept", () => {
  const second = jpeg({ sof: { w: 64, h: 64 } });
  const r = okStrip(jpeg({ trailer: second }));
  assert.deepEqual(r.bytes, jpeg(), "the second JPEG is gone entirely");
  assert.equal(count(r.bytes, Buffer.from([0xff, 0xd8])), 1, "exactly one SOI");
  assert.equal(count(r.bytes, Buffer.from([0xff, 0xd9])), 1, "exactly one EOI");
  const garbage = okStrip(jpeg({ trailer: Buffer.from("TRAILER-GARBAGE") }));
  assert.ok(!garbage.bytes.includes(Buffer.from("TRAILER-GARBAGE")), "trailing garbage dropped");
  const inScan = okStrip(jpeg({ entropy: Buffer.concat([Buffer.from([0x12]), Buffer.from("GARBAGE-IN-SCAN")]) }));
  assert.ok(inScan.bytes.includes(Buffer.from("GARBAGE-IN-SCAN")), "scan data before the EOI is part of the scan");
});

test("a progressive file with three scans, FF00 stuffing and RST markers: everything kept verbatim", () => {
  const entropy = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd7, 0x78]);
  const file = jpeg({ sof: { marker: 0xc2 }, sos: 3, entropy });
  const r = okStrip(file);
  assert.deepEqual(r.bytes, file, "a scanner that stops at the first FF would cut this file; the walk keeps it whole");
  assert.equal(markersOf(r.bytes).filter((m) => m === 0xda).length, 3, "all three scans survived");
  assert.equal(r.width, 800);
  assert.equal(r.height, 600);
});

test("two SOS in a SOF0 file are accepted: non-interleaved baseline is legal", () => {
  const r = okStrip(jpeg({ sos: 2 }));
  assert.equal(markersOf(r.bytes).filter((m) => m === 0xda).length, 2);
});

test("APPn and COM between two scans are dropped; both scans are kept", () => {
  const file = jpeg({ sos: 2, mid: Buffer.concat([jpegSeg(0xe1, Buffer.from("MID-APPN-DATA")), jpegSeg(0xfe, Buffer.from("MID-COM-DATA"))]) });
  const r = okStrip(file);
  assert.ok(!r.bytes.includes(Buffer.from("MID-APPN-DATA")));
  assert.ok(!r.bytes.includes(Buffer.from("MID-COM-DATA")));
  assert.equal(markersOf(r.bytes).filter((m) => m === 0xda).length, 2, "both scans kept");
});

test("hostile bytes inside entropy data: a second SOI, a fill run, a lone FF, TEM and a SOF are refused", () => {
  refused(jpeg({ entropy: Buffer.from([0x12, 0xff, 0xd8, 0x34]) }), "not_jpeg");
  refused(jpeg({ entropy: Buffer.from([0x12, 0xff, 0xff, 0x34]) }), "fill_bytes");
  refused(jpeg({ entropy: Buffer.from([0x12, 0xff]), omit: ["eoi"] }), "truncated");
  refused(jpeg({ entropy: Buffer.from([0x12, 0xff, 0x01, 0x34]) }), "unsupported", "TEM inside entropy");
  refused(jpeg({ entropy: Buffer.from([0x12, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]) }), "multi_sof", "a whole SOF inside entropy");
});

test("DHT and DQT before the SOF are accepted; a DRI of exactly 4 bytes is kept; SOF1 is accepted", () => {
  okStrip(jpeg()); // the fixture puts the DQT and DHT before the SOF
  okStrip(jpeg({ sof: { marker: 0xc1 } })); // SOF1
  const r = okStrip(jpeg({ rawAfterSof: jpegSeg(0xdd, Buffer.alloc(2)) }));
  assert.ok(markersOf(r.bytes).includes(0xdd), "the DRI survived");
});

test("a DHT and a DQT between two scans are kept; EOI directly after a DHT that follows a scan is a valid end", () => {
  const mid = Buffer.concat([jpegSeg(0xc4, Buffer.alloc(4, 9)), jpegSeg(0xdb, Buffer.alloc(66, 9))]);
  const r = okStrip(jpeg({ sos: 2, mid }));
  const ms = markersOf(r.bytes);
  assert.equal(ms.filter((m) => m === 0xda).length, 2, "both scans kept");
  assert.ok(ms.includes(0xc4) && ms.includes(0xdb), "the mid tables are kept (the walk returned to header state)");
  // a DHT after the last scan, then the EOI: legal end of a progressive file
  const file = Buffer.concat([jpeg({ omit: ["eoi"] }), jpegSeg(0xc4, Buffer.alloc(4, 2)), Buffer.from([0xff, 0xd9])]);
  const r2 = okStrip(file);
  assert.deepEqual(markersOf(r2.bytes).slice(-2), [0xc4, 0xd9], "the walk ends at the EOI after the DHT");
});

test("refusals, each with its fixed reason", () => {
  refused(Buffer.alloc(0), "not_jpeg");
  refused(Buffer.from([0xff, 0xd8]), "truncated"); // SOI and nothing else: no EOI
  refused(jpeg({ omit: ["eoi"] }), "truncated");
  refused(jpeg({ omit: ["sof"] }), "no_sof"); // the SOS arrives before any SOF
  refused(jpeg({ omit: ["sof", "sos"] }), "no_sof"); // EOI with no scan and no SOF
  refused(jpeg({ omit: ["sos"] }), "truncated"); // EOI with no scan after a SOF
  refused(jpeg({ extraSof: true }), "multi_sof");
  for (const marker of [0xc3, 0xc5, 0xc9]) refused(jpeg({ sof: { marker } }), "unsupported");
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xcc, 0x00, 0x02]) }), "unsupported"); // DAC: arithmetic coding
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xdc, 0x00, 0x02]) }), "unsupported"); // DNL
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xde, 0x00, 0x04]) }), "unsupported"); // DHP
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xdf, 0x00, 0x02]) }), "unsupported"); // EXP
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xcd, 0x00, 0x08]) }), "unsupported"); // SOF13
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xf0, 0x00, 0x02]) }), "unsupported"); // JPG0
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xfd, 0x00, 0x02]) }), "unsupported"); // JPG13
  refused(jpeg({ rawHead: Buffer.from([0xff, 0x00]) }), "not_jpeg"); // stuffing in the header area
  refused(jpeg({ rawAfterSof: Buffer.from([0xff, 0xdd, 0x00, 0x05, 0x00, 0x08, 0x00]) }), "unsupported", "a DRI must be exactly 4 bytes long");
  refused(jpeg({ rawAfterSof: Buffer.from([0xff, 0xda, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00]) }), "bad_components", "Ns=0");
  refused(jpeg({ sof: { comps: 1 }, rawAfterSof: Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]) }), "bad_components", "Ns > Nf");
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xc8, 0x00, 0x02]) }), "unsupported"); // JPG
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xe0, 0x27, 0x10]) }), "truncated"); // the segment crosses EOF
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xe0, 0x00, 0x01]) }), "truncated"); // length < 2
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xe0, 0x00, 0x00]) }), "truncated"); // length 0
  const apps65 = Array.from({ length: 61 }, (_, i) => ({ marker: 0xe1, payload: Buffer.from(`a${i}`) }));
  refused(jpeg({ app: apps65 }), "too_many_segments"); // DQT+DHT+61 APP+SOF+SOS = 65
  okStrip(jpeg({ app: apps65.slice(0, 60) })); // 64 segments: accepted
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xff]) }), "fill_bytes"); // fill bytes in the header area
  for (const sof of [{ w: 15 }, { w: 2049 }, { h: 15 }, { h: 2049 }]) refused(jpeg({ sof }), "bad_size");
  refused(jpeg({ sof: { comps: 2 } }), "bad_components");
  refused(jpeg({ sof: { comps: 4 } }), "bad_components");
  refused(jpeg({ sof: { precision: 12 } }), "unsupported");
  okStrip(jpeg({ sof: { w: 16, h: 16 } }));
  okStrip(jpeg({ sof: { w: 2048, h: 2048 } }));
});

test("markers that are not on the allowlist are refused in the header area", () => {
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xd0]) }), "unsupported"); // RST outside a scan
  refused(jpeg({ rawHead: Buffer.from([0xff, 0x01]) }), "unsupported"); // TEM
  refused(jpeg({ rawHead: Buffer.from([0xff, 0x02]) }), "unsupported"); // reserved
});

test("length-vs-component mismatches are refused", () => {
  // a SOF whose length does not match 8 + 3*Nf (declared 11 for Nf=3)
  refused(jpeg({ rawHead: Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03]) }), "bad_components");
  // an SOS whose length does not match 6 + 2*Ns (declared 8 for Ns=3)
  refused(jpeg({ rawAfterSof: Buffer.from([0xff, 0xda, 0x00, 0x08, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00]) }), "bad_components");
});

test("an empty APP segment is dropped; the file stays valid", () => {
  okStrip(jpeg({ rawHead: Buffer.from([0xff, 0xe0, 0x00, 0x02]) }));
});

test("a stripped size over the cap is refused", () => {
  refused(jpeg({ entropy: Buffer.alloc(JPEG_MAX_BYTES - 100, 0x12) }), "too_large");
});

test("two inputs that differ only in APP/COM/trailer give the same v (content addressing survives metadata)", () => {
  const clean = jpeg();
  const a = okStrip(jpeg({ app: [{ marker: 0xe1, payload: Buffer.from("GPSLATITUDE-A") }], com: Buffer.from("C1"), trailer: Buffer.from("JUNK") }));
  const b = okStrip(jpeg({ app: [{ marker: 0xe2, payload: Buffer.from("OTHER-METADATA-B") }] }));
  assert.equal(a.v, b.v, "the metadata never reaches the hash");
  assert.deepEqual(a.bytes, clean);
  assert.deepEqual(b.bytes, clean);
});

// --- the secrev fix: timing and a deterministic mutation fuzz --------------------------------------

test("worst cases at the cap each finish far inside the time budget (single forward pass, no backtracking)", () => {
  // all FF00 pairs: half a mebibyte of stuffing
  const stuffed = Buffer.alloc(500 * 1024);
  for (let i = 0; i < stuffed.length; i += 2) {
    stuffed[i] = 0xff;
    stuffed[i + 1] = 0x00;
  }
  // 64 tiny segments (60 APPs + DQT + DHT + SOF + SOS)
  const apps60 = Array.from({ length: 60 }, (_, i) => ({ marker: 0xe1, payload: Buffer.from([i]) }));
  // one long FF-free entropy run
  const longRun = Buffer.alloc(500 * 1024, 0x12);
  // many RST markers in the scan and FF-filled payloads in the header (the walk must stay length-bounded)
  const rstHeavy = Buffer.alloc(400 * 1024);
  for (let i = 0; i < rstHeavy.length; i += 4) {
    rstHeavy[i] = 0xff;
    rstHeavy[i + 1] = 0xd0 + ((i / 4) % 8);
    rstHeavy[i + 2] = 0x12;
    rstHeavy[i + 3] = 0x34;
  }
  const ffPayload = { marker: 0xe1, payload: Buffer.alloc(32 * 1024, 0xff) }; // a JPEG length field is 16-bit: 64 KiB would wrap
  const cases: [string, Buffer][] = [
    ["all FF00 pairs", jpeg({ entropy: stuffed })],
    ["64 tiny segments", jpeg({ app: apps60 })],
    ["one long entropy run", jpeg({ entropy: longRun })],
    ["RST-heavy scan + FF-filled payloads", jpeg({ entropy: rstHeavy, app: Array.from({ length: 16 }, () => ffPayload) })],
  ];
  for (const [name, input] of cases) {
    const t0 = Date.now();
    const r = stripJpeg(input);
    const ms = Date.now() - t0;
    assert.ok(r.ok, `${name}: accepted`);
    assert.ok(ms < 200, `${name}: ${ms} ms (budget 50 ms, generous bound 200)`);
  }
});

test("a deterministic mutation fuzz: accepted outputs keep every invariant, refusals give a fixed reason, never a throw", () => {
  const mulberry32 = (seed: number): (() => number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const rand = mulberry32(20261206);
  const base = jpeg();
  const prog = jpeg({ sof: { marker: 0xc2 }, sos: 3, entropy: Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd1, 0x56]) });
  const reasons = new Set(["not_jpeg", "truncated", "no_sof", "multi_sof", "unsupported", "too_many_segments", "bad_size", "bad_components", "too_large", "fill_bytes"]);
  let accepted = 0;
  let refused = 0;
  for (let i = 0; i < 2000; i++) {
    let b = Buffer.from(i % 2 === 0 ? base : prog);
    const op = rand();
    if (op < 0.4) { // 1..8 byte flips
      const n = 1 + Math.floor(rand() * 8);
      for (let k = 0; k < n; k++) b[Math.floor(rand() * b.length)] = Math.floor(rand() * 256);
    } else if (op < 0.6) { // truncation
      b = b.subarray(0, Math.max(1, Math.floor(rand() * b.length)));
    } else if (op < 0.8) { // an FF <marker> pair inserted at a random position
      const pos = Math.floor(rand() * b.length);
      b = Buffer.concat([b.subarray(0, pos), Buffer.from([0xff, Math.floor(rand() * 256)]), b.subarray(pos)]);
    } else { // appended junk
      b = Buffer.concat([b, Buffer.from(Buffer.alloc(Math.floor(rand() * 64), Math.floor(rand() * 256)))]);
    }
    let r: ReturnType<typeof stripJpeg>;
    try {
      r = stripJpeg(b);
    } catch (e) {
      assert.fail(`mutation ${i} threw: ${e}`);
    }
    if (r.ok) {
      accepted++;
      assert.equal(r.bytes[0], 0xff, `${i}: starts with SOI`);
      assert.equal(r.bytes[1], 0xd8, `${i}: starts with SOI`);
      assert.equal(r.bytes[r.bytes.length - 1], 0xd9, `${i}: ends with EOI`);
      assert.equal(r.bytes[r.bytes.length - 2], 0xff, `${i}: ends with EOI`);
      const ms = markersOf(r.bytes); // the marker walk ends at the EOI: nothing can follow it
      assert.equal(ms[ms.length - 1], 0xd9, `${i}: the walk's last marker is the EOI`);
      assert.ok(!ms.some((m) => (m >= 0xe0 && m <= 0xef) || m === 0xfe), `${i}: no APPn, no COM in an accepted output`);
      const again = stripJpeg(r.bytes); // idempotence: the accepted output re-validates to itself
      assert.ok(again.ok, `${i}: an accepted output re-validates`);
      if (again.ok) {
        assert.deepEqual(again.bytes, r.bytes, `${i}: idempotent bytes`);
        assert.equal(again.v, r.v, `${i}: idempotent v`);
      }
    } else {
      refused++;
      assert.ok(reasons.has(r.reason), `${i}: a fixed reason string, got ${r.reason}`);
    }
  }
  assert.ok(accepted > 100 && refused > 100, `the fuzz exercised both paths (accepted ${accepted}, refused ${refused})`);
});

// --- [lc32] the maxBytes option: the upload route's 3 MiB cap; the backgrounds keep the default ---

test("GUARD: without opts the background cap stays exactly JPEG_MAX_BYTES", () => {
  const overhead = 115; // SOI + DQT + DHT + SOF + SOS + EOI of the fixture
  const atCap = jpeg({ entropy: Buffer.alloc(JPEG_MAX_BYTES - overhead, 0x12) });
  assert.equal(stripJpeg(atCap).ok, true, "exactly at the cap is ok");
  const overCap = jpeg({ entropy: Buffer.alloc(JPEG_MAX_BYTES - overhead + 1, 0x12) });
  const over = stripJpeg(overCap);
  assert.ok(!over.ok, "one byte over the cap");
  if (!over.ok) assert.equal(over.reason, "too_large");
  assert.equal(stripJpeg(jpeg({ sof: { w: 2049 } })).ok, false, "the side cap is not an option");
});

test("maxBytes: raises the cap for the upload route, lowers it, and falls back on bad values", () => {
  const overhead = 115;
  // 600 KiB: too_large under the 512 KiB default, ok under the 3 MiB upload cap (fails on the old code)
  const sixHundred = jpeg({ entropy: Buffer.alloc(600 * 1024 - overhead, 0x12) });
  assert.equal(stripJpeg(sixHundred).ok, false, "the default still refuses it");
  const raised = stripJpeg(sixHundred, { maxBytes: 3 * 1024 * 1024 });
  assert.ok(raised.ok, "ok under the 3 MiB option");
  // 3 MiB + 1 is too_large under the upload cap too
  const over3MiB = jpeg({ entropy: Buffer.alloc(3 * 1024 * 1024 + 1 - overhead, 0x12) });
  const over = stripJpeg(over3MiB, { maxBytes: 3 * 1024 * 1024 });
  assert.ok(!over.ok && over.reason === "too_large", "3 MiB + 1 refused");
  // the side cap is NOT an option
  const side = stripJpeg(jpeg({ sof: { w: 2049 } }), { maxBytes: 3 * 1024 * 1024 });
  assert.ok(!side.ok && side.reason === "bad_size", "bad_size stays with the option");
  // lower the cap: a 2 KB file is too_large under 1000
  const twoK = jpeg({ entropy: Buffer.alloc(2048, 0x12) });
  assert.ok(!stripJpeg(twoK, { maxBytes: 1000 }).ok, "the lowered cap refuses");
  // bad option values behave as no option
  for (const bad of [NaN, 0, -5, Infinity, "5", null]) {
    const r = stripJpeg(sixHundred, { maxBytes: bad as number });
    assert.ok(!r.ok && r.reason === "too_large", `maxBytes ${String(bad)} falls back to the default`);
  }
  // the 2000 px client long edge is inside the side cap
  assert.ok(stripJpeg(jpeg({ sof: { w: 2000, h: 1000 } }), { maxBytes: 3 * 1024 * 1024 }).ok, "a 2000 px file");
  // v is the sha of the stripped bytes: unchanged by the option
  const noOpts = stripJpeg(jpeg({ sof: { w: 2000, h: 1000 } }));
  const withOpts = stripJpeg(jpeg({ sof: { w: 2000, h: 1000 } }), { maxBytes: 3 * 1024 * 1024 });
  assert.ok(noOpts.ok && withOpts.ok);
  assert.equal((noOpts as { v: string }).v, (withOpts as { v: string }).v, "v is the content hash, not the cap");
});
