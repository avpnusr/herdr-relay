import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { BG_ERROR_TEXT, BG_MAX_BYTES, BG_MAX_INPUT, BG_QUALITIES, encodeUnder, fitSize, prepareImage, uploadImage, type BgError } from "./bgimage.ts";

test("fitSize: long edge <= 1600, aspect kept, never upscales, each side >= 1", () => {
  assert.deepEqual(fitSize(4000, 3000), { w: 1600, h: 1200 });
  assert.deepEqual(fitSize(3000, 4000), { w: 1200, h: 1600 });
  assert.deepEqual(fitSize(800, 600), { w: 800, h: 600 });
  assert.deepEqual(fitSize(1, 5000), { w: 1, h: 1600 });
  assert.deepEqual(fitSize(5000, 1), { w: 1600, h: 1 });
});

test("fitSize: NaN, 0 and negative sizes give a 1x1 floor (documented behaviour)", () => {
  for (const [w, h] of [[NaN, 10], [10, NaN], [0, 0], [-5, 100], [100, -5], [Infinity, NaN], [Infinity, 10], [10, -Infinity]]) assert.deepEqual(fitSize(w, h), { w: 1, h: 1 }, `${w}x${h}`);
});

const blob = (n: number): Blob => new Blob([new Uint8Array(n)]);

test("encodeUnder: starts at 0.82 and stops at the first blob within the limit", async () => {
  const calls: number[] = [];
  const b = await encodeUnder(100, async (q) => { calls.push(q); return blob(q === 0.82 ? 50 : 10); });
  assert.deepEqual(calls, [0.82]);
  assert.equal(b?.size, 50);
  const calls2: number[] = [];
  const b2 = await encodeUnder(100, async (q) => { calls2.push(q); return blob(q <= 0.6 ? 90 : 500); });
  assert.deepEqual(calls2, [0.82, 0.7, 0.6]);
  assert.equal(b2?.size, 90);
});

test("encodeUnder: falls to 0.5 when only that fits; undefined when even 0.5 is over; a null blob gives undefined without throwing", async () => {
  const calls: number[] = [];
  assert.equal((await encodeUnder(100, async (q) => { calls.push(q); return blob(q === 0.5 ? 100 : 101); }))?.size, 100);
  assert.deepEqual(calls, [...BG_QUALITIES]);
  assert.equal(await encodeUnder(100, async () => blob(101)), undefined);
  assert.equal(await encodeUnder(100, async () => null), undefined);
  assert.equal(await encodeUnder(100, async (q) => (q === 0.82 ? blob(500) : null)), undefined);
  assert.equal(BG_MAX_BYTES, 400 * 1024);
});

const reply = (status: number, body: string): Response => new Response(body, { status });

test("uploadImage sends PUT /api/background as image/jpeg with same-origin credentials and returns v", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const b = blob(3);
  const r = await uploadImage(b, (async (url: string, init: RequestInit) => { seen = { url, init }; return reply(200, '{"v":"0123456789abcdef"}'); }) as never);
  assert.deepEqual(r, { v: "0123456789abcdef" });
  assert.equal(seen?.url, "/api/background");
  assert.equal(seen?.init.method, "PUT");
  assert.deepEqual(seen?.init.headers, { "Content-Type": "image/jpeg" });
  assert.equal(seen?.init.credentials, "same-origin");
  assert.equal(seen?.init.body, b);
});

test("uploadImage: a bad v, non-JSON, 409 / 413 / 429 and a network error are upload_failed; 401 is not_connected", async () => {
  const f = (make: () => Promise<Response>) => uploadImage(blob(1), make as never);
  for (const bad of ['{"v":"../x"}', '{"v":"0123456789ABCDEF"}', '{"v":5}', "null", "not json", ""]) assert.equal(await f(async () => reply(200, bad)), "upload_failed", bad);
  for (const st of [400, 403, 411, 413, 415, 429, 500]) assert.equal(await f(async () => reply(st, '{"v":"0123456789abcdef"}')), "upload_failed", String(st));
  assert.equal(await f(async () => { throw new TypeError("network"); }), "upload_failed");
  assert.equal(await f(async () => reply(401, "{}")), "not_connected");
  assert.equal(await f(async () => reply(409, '{"error":"full"}')), "full", "the picture store is full: its own text");
  assert.match(BG_ERROR_TEXT.full, /store is full.*10 minutes/);
});

test("every BgError has a fixed owner-facing text", () => {
  const keys: BgError[] = ["too_big_input", "cannot_read", "too_big_output", "upload_failed", "full", "not_connected", "not_saved"];
  assert.deepEqual(Object.keys(BG_ERROR_TEXT).sort(), [...keys].sort());
  for (const k of keys) assert.ok(BG_ERROR_TEXT[k].length > 5);
});

// --- prepareImage with stubbed browser globals ---
interface Rig { calls: unknown[][]; closes: number; draws: number[][]; args: number[][]; canvas: { width: number; height: number } }
/** createImageBitmap answers come from `answers` in order; `blobs` are what toBlob gives per quality step; `drawThrows` makes drawImage throw. */
function rig(answers: Array<"ok" | Error>, blobs: Array<Blob | null>, drawThrows = false): Rig {
  const r: Rig = { calls: [], closes: 0, draws: [], args: [], canvas: { width: 0, height: 0 } };
  const g = globalThis as Record<string, unknown>;
  let n = 0;
  g.createImageBitmap = async (...args: unknown[]) => {
    r.calls.push(args);
    const a = answers[n++];
    if (a instanceof Error) throw a;
    return { width: 4000, height: 3000, close: () => { r.closes++; } };
  };
  let b = 0;
  const canvas = Object.assign(r.canvas, {
    getContext: () => ({ fillStyle: "", fillRect() {}, drawImage: (_i: unknown, ...a: number[]) => { if (drawThrows) throw new Error("draw"); r.args.push(a); r.draws.push(a.slice(-2)); } }),
    toBlob: (cb: (x: Blob | null) => void) => cb(blobs[b++] ?? null),
  });
  g.document = { createElement: () => canvas, documentElement: {} };
  g.getComputedStyle = () => ({ getPropertyValue: () => " #0a1418 " });
  return r;
}
afterEach(() => { for (const k of ["createImageBitmap", "document", "getComputedStyle"]) Reflect.deleteProperty(globalThis, k); });
const picked = new File([new Uint8Array(10)], "p.jpg");

test("prepareImage: an input over 25 MB is too_big_input before anything is decoded", async () => {
  const r = rig(["ok"], []);
  assert.equal(await prepareImage(new File([new Uint8Array(BG_MAX_INPUT + 1)], "x.jpg")), "too_big_input");
  assert.equal(r.calls.length, 0);
});

test("prepareImage: a TypeError on the options is retried ONCE without them; the bitmap is closed exactly once; the canvas is scaled to the long edge", async () => {
  const small = new Blob([new Uint8Array(10)]);
  const r = rig([new TypeError("bad option"), "ok"], [small]);
  assert.equal(await prepareImage(picked), small);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.calls[0][1], { imageOrientation: "from-image" });
  assert.equal(r.calls[1].length, 1, "the retry has no options");
  assert.equal(r.closes, 1);
  assert.deepEqual(r.draws, [[1600, 1200]]);
  assert.deepEqual([r.canvas.width, r.canvas.height], [0, 0], "the pixel memory is released");
});

test("prepareImage: a DOMException (cannot decode, e.g. HEIC) is cannot_read after ONE call, nothing to close", async () => {
  const r = rig([new DOMException("no", "InvalidStateError")], []);
  assert.equal(await prepareImage(picked), "cannot_read");
  assert.equal(r.calls.length, 1);
  assert.equal(r.closes, 0);
});

test("prepareImage: when drawImage throws the bitmap is still closed exactly once and the answer is cannot_read", async () => {
  const r = rig(["ok"], [], true);
  assert.equal(await prepareImage(picked), "cannot_read");
  assert.equal(r.closes, 1);
});

test("prepareImage: a null blob (the engine failed to encode) is cannot_read; a picture that stays over the limit is too_big_output; the ladder is tried in order", async () => {
  rig(["ok"], [null]);
  assert.equal(await prepareImage(picked), "cannot_read");
  const r = rig(["ok"], BG_QUALITIES.map(() => new Blob([new Uint8Array(BG_MAX_BYTES + 1)])));
  assert.equal(await prepareImage(picked), "too_big_output");
  assert.equal(r.closes, 1);
});

test("the upload-failed text says a few minutes (the 409 and 429 refusals last that long)", () => {
  assert.match(BG_ERROR_TEXT.upload_failed, /few minutes/);
});

test("prepareImage square [lc90 t7]: a centre crop to 512 px, never upscaled, within the given byte limit", async () => {
  const opts = { square: true, edge: 512, maxBytes: 100 };
  const fits = new Blob([new Uint8Array(100)]);
  let r = rig(["ok"], [new Blob([new Uint8Array(101)]), fits]);
  assert.equal(await prepareImage(picked, opts), fits);
  assert.deepEqual(r.args, [[500, 0, 3000, 3000, 0, 0, 512, 512]]);
  r = rig(["ok"], [fits]);
  (globalThis as Record<string, unknown>).createImageBitmap = async () => ({ width: 200, height: 300, close() {} });
  await prepareImage(picked, opts);
  assert.deepEqual(r.args, [[0, 50, 200, 200, 0, 0, 200, 200]]);
});

test("prepareImage refuses SVG by type and by name before decoding [lc90 t7]", async () => {
  for (const f of [new File(["<svg/>"], "a.png", { type: "image/svg+xml" }), new File(["<svg/>"], "A.SVG"), new File(["x"], "a.svgz", { type: "image/png" })]) {
    const r = rig(["ok"], []);
    assert.equal(await prepareImage(f), "cannot_read", f.name);
    assert.equal(r.calls.length, 0, f.name);
  }
});
