import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appendPath, attachNote, ATT_ERROR_TEXT, ATT_MAX_EDGE, ATT_MAX_BYTES, ATT_MAX_INPUT, attemptsFor, firstFit, pathOk, PICTURE_PREFIX, prepareAttachment, uploadAttachment, type Attempt, type AttError,
} from "./attachment.ts";

const P = "/home/u/.local/share/herdr-webui/uploads/0123456789abcdef.png";
const blob = (n: number): Blob => new Blob([new Uint8Array(n)]);

test("attemptsFor(true): a png at full size, then the 4 jpeg qualities at scale 1 in ladder order, then 4 at 0.75; attemptsFor(false): the 8 jpeg attempts, never a png", () => {
  const a = attemptsFor(true);
  assert.deepEqual(a[0], { scale: 1, type: "image/png" });
  assert.deepEqual(a.slice(1, 5).map((x) => [x.scale, x.type, x.q]), [[1, "image/jpeg", 0.85], [1, "image/jpeg", 0.75], [1, "image/jpeg", 0.65], [1, "image/jpeg", 0.55]]);
  assert.deepEqual(a.slice(5).map((x) => [x.scale, x.q]), [[0.75, 0.85], [0.75, 0.75], [0.75, 0.65], [0.75, 0.55]]);
  const j = attemptsFor(false);
  assert.equal(j.length, 8);
  assert.ok(j.every((x) => x.type === "image/jpeg"));
});

test("firstFit: a PNG that fits is ONE encode call; a PNG over the limit falls to jpeg 0.85 (a decodable PNG is never refused for its format)", async () => {
  const calls: Attempt[] = [];
  const r1 = await firstFit(attemptsFor(true), 100, async (a) => { calls.push(a); return blob(50); });
  assert.equal(calls.length, 1);
  assert.ok(typeof r1 === "object" && r1.attempt.type === "image/png");
  calls.length = 0;
  const r2 = await firstFit(attemptsFor(true), 100, async (a) => { calls.push(a); return blob(a.type === "image/png" ? 500 : 60); });
  assert.deepEqual(calls.map((c) => [c.type, c.q]), [["image/png", undefined], ["image/jpeg", 0.85]]);
  assert.ok(typeof r2 === "object" && r2.attempt.type === "image/jpeg" && r2.attempt.scale === 1);
});

test("firstFit: a non-PNG type never calls png; everything too big -> 8 jpeg calls then too_big; the downscale only follows the full scale-1 ladder; a null blob is failed (not too big)", async () => {
  const calls: Attempt[] = [];
  assert.equal(await firstFit(attemptsFor(false), 100, async (a) => { calls.push(a); return blob(999); }), "too_big");
  assert.equal(calls.length, 8);
  assert.ok(calls.every((c) => c.type === "image/jpeg"));
  assert.deepEqual(calls.map((c) => c.scale), [1, 1, 1, 1, 0.75, 0.75, 0.75, 0.75]);
  const n: Attempt[] = [];
  assert.equal(await firstFit(attemptsFor(true), 100, async (a) => { n.push(a); return n.length === 3 ? null : blob(999); }), "failed");
  assert.equal(n.length, 3);
  const w = await firstFit(attemptsFor(false), 100, async (a) => blob(a.scale === 0.75 && a.q === 0.65 ? 90 : 999));
  assert.ok(typeof w === "object" && w.attempt.scale === 0.75 && w.attempt.q === 0.65);
});

// --- prepareAttachment with stubbed browser globals ---
interface Rig { calls: unknown[][]; closes: number; draws: { w: number; h: number; filled: boolean }[]; canvas: { width: number; height: number }; encodes: { type: string; q?: number }[] }
function rig(answers: Array<"ok" | Error>, sizeFor: (type: string, q?: number) => number, bmp = { width: 4000, height: 3000 }, drawThrows = false): Rig {
  const r: Rig = { calls: [], closes: 0, draws: [], canvas: { width: 0, height: 0 }, encodes: [] };
  const g = globalThis as Record<string, unknown>;
  let n = 0;
  g.createImageBitmap = async (...args: unknown[]) => {
    r.calls.push(args);
    const a = answers[n++];
    if (a instanceof Error) throw a;
    return { ...bmp, close: () => { r.closes++; } };
  };
  let filled = false;
  const canvas = Object.assign(r.canvas, {
    getContext: () => ({
      set fillStyle(_v: string) { /* recorded by fillRect */ }, fillRect() { filled = true; },
      drawImage: (_i: unknown, _x: number, _y: number, w: number, h: number) => { if (drawThrows) throw new Error("draw"); r.draws.push({ w, h, filled }); filled = false; },
    }),
    toBlob: (cb: (x: Blob | null) => void, type: string, q?: number) => { r.encodes.push({ type, ...(q !== undefined ? { q } : {}) }); cb(blob(sizeFor(type, q))); },
  });
  g.document = { createElement: () => canvas };
  return r;
}
afterEach(() => { for (const k of ["createImageBitmap", "document"]) Reflect.deleteProperty(globalThis, k); });
const picked = (type = "image/png", size = 10) => new File([new Uint8Array(size)], "p.png", { type });

test("prepareAttachment: a 26 MB input is too_big_input before anything is decoded", async () => {
  const r = rig(["ok"], () => 10);
  assert.equal(await prepareAttachment(new File([new Uint8Array(ATT_MAX_INPUT + 1)], "x.png", { type: "image/png" })), "too_big_input");
  assert.equal(r.calls.length, 0);
});

test("prepareAttachment: a TypeError on the options retries once without them; the bitmap is closed exactly once; a 4000x3000 picture draws 2000x1500; a PNG that fits is returned as png with its size", async () => {
  const r = rig([new TypeError("bad option"), "ok"], () => 1000);
  const p = await prepareAttachment(picked());
  assert.ok(typeof p === "object");
  assert.equal(p.type, "image/png");
  assert.deepEqual([p.w, p.h], [2000, 1500]);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[1].length, 1, "the retry has no options");
  assert.equal(r.closes, 1);
  assert.deepEqual(r.draws.map((d) => [d.w, d.h]), [[2000, 1500]]);
  assert.deepEqual([r.canvas.width, r.canvas.height], [0, 0], "the pixel memory is released");
});

test("prepareAttachment: a PNG over the cap falls to a JPEG (white-filled first, the PNG attempt is not); the returned w/h are the WINNING canvas's", async () => {
  const r = rig(["ok"], (type, q) => (type === "image/png" ? ATT_MAX_BYTES + 1 : q === 0.85 ? ATT_MAX_BYTES + 1 : 1000));
  const p = await prepareAttachment(picked());
  assert.ok(typeof p === "object" && p.type === "image/jpeg");
  assert.deepEqual(r.encodes.map((e) => [e.type, e.q]), [["image/png", undefined], ["image/jpeg", 0.85], ["image/jpeg", 0.75]]);
  assert.deepEqual(r.draws.map((d) => d.filled), [false, true, true], "only the JPEG attempts paint white first");
  assert.equal(r.closes, 1, "closed once for all attempts");
});

test("prepareAttachment: everything too big -> one downscale by 0.75 after the full ladder, then too_big_output; the downscaled size is reported when it wins", async () => {
  const r = rig(["ok"], () => ATT_MAX_BYTES + 1);
  assert.equal(await prepareAttachment(picked("image/heic")), "too_big_output");
  assert.equal(r.encodes.length, 8);
  assert.deepEqual(r.draws.slice(-1).map((d) => [d.w, d.h]), [[1500, 1125]]);
  // only the first DOWNSCALED attempt fits: the returned size is the downscaled canvas, not the full-size one
  let n = 0;
  const w = rig(["ok"], () => (++n === 5 ? 100 : ATT_MAX_BYTES + 1));
  const ok = await prepareAttachment(picked("image/heic"));
  assert.ok(typeof ok === "object" && ok.type === "image/jpeg");
  assert.equal(w.encodes.length, 5);
  assert.deepEqual([ok.w, ok.h], [1500, 1125]);
});

test("prepareAttachment: a side under 16 px (a 10x600 picture) is cannot_read; a draw failure is cannot_read and the bitmap is still closed once; a DOMException on decode is cannot_read", async () => {
  const a = rig(["ok"], () => 10, { width: 10, height: 600 });
  assert.equal(await prepareAttachment(picked()), "cannot_read");
  assert.equal(a.closes, 1);
  const b = rig(["ok"], () => 10, { width: 800, height: 600 }, true);
  assert.equal(await prepareAttachment(picked()), "cannot_read");
  assert.equal(b.closes, 1);
  const c = rig([new DOMException("no", "InvalidStateError")], () => 10);
  assert.equal(await prepareAttachment(picked()), "cannot_read");
  assert.equal(c.calls.length, 1);
  assert.equal(c.closes, 0);
});

// --- uploadAttachment ---
const reply = (status: number, body: string, headers: Record<string, string> = {}): Response => new Response(body, { status, headers });
test("uploadAttachment sends POST /api/upload with the type as Content-Type and same-origin credentials; a valid path is returned", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const b = blob(3);
  const r = await uploadAttachment(b, "image/jpeg", (async (url: string, init: RequestInit) => { seen = { url, init }; return reply(200, JSON.stringify({ path: P.replace("png", "jpg") })); }) as never);
  assert.deepEqual(r, { path: P.replace("png", "jpg") });
  assert.equal(seen?.url, "/api/upload");
  assert.equal(seen?.init.method, "POST");
  assert.deepEqual(seen?.init.headers, { "Content-Type": "image/jpeg" });
  assert.equal(seen?.init.credentials, "same-origin");
  assert.equal(seen?.init.body, b);
});

test("uploadAttachment: an odd path, non-JSON, 413/503/500/400 and a network error are upload_failed; 401 is not_connected; 429 is too_many, with Retry-After 900 store_full", async () => {
  const f = (make: () => Promise<Response>) => uploadAttachment(blob(1), "image/png", make as never);
  const bad = ["/etc/passwd", "/home/a b/uploads/0123456789abcdef.png", "@/x/uploads/0123456789abcdef.png", `/${"a".repeat(600)}/uploads/0123456789abcdef.png`, "relative/uploads/0123456789abcdef.png",
    "/x/uploads/0123456789ABCDEF.png", "/x/uploads/0123456789abcdef.gif", "/x/uploads/0123456789abcdef.png\n", "/x/\u202euploads/0123456789abcdef.png", "/x/up\u200bloads/uploads/0123456789abcdef.png", "/x/\x7f/uploads/0123456789abcdef.png", "/x/\u0085/uploads/0123456789abcdef.png"];
  for (const p of bad) assert.equal(await f(async () => reply(200, JSON.stringify({ path: p }))), "upload_failed", JSON.stringify(p));
  for (const body of ['{"path":5}', "null", "not json", ""]) assert.equal(await f(async () => reply(200, body)), "upload_failed", body);
  for (const st of [400, 411, 413, 415, 500, 502, 504]) assert.equal(await f(async () => reply(st, "{}")), "upload_failed", String(st));
  assert.equal(await f(async () => { throw new TypeError("network"); }), "upload_failed");
  assert.equal(await f(async () => reply(401, "{}")), "not_connected");
  assert.equal(await f(async () => reply(503, "{}", { "Retry-After": "5" })), "busy", "the in-flight cap is a busy server, not a bad connection");
  assert.equal(await f(async () => reply(503, "{}")), "busy");
  assert.equal(await f(async () => reply(429, "{}", { "Retry-After": "60" })), "too_many");
  assert.equal(await f(async () => reply(429, "{}")), "too_many");
  assert.equal(await f(async () => reply(429, "{}", { "Retry-After": "900" })), "store_full");
  assert.match(ATT_ERROR_TEXT.store_full, /store is full of recent pictures.*15 minutes/);
});

test("the busy text is fixed and does not blame the connection", () => {
  assert.equal(ATT_ERROR_TEXT.busy, "The server is busy with other uploads. Try again in a few seconds.");
});

test("pathOk accepts the stored shapes only", () => {
  assert.equal(pathOk(P), true);
  assert.equal(pathOk("/x/uploads/0123456789abcdef.jpg"), true);
  assert.equal(pathOk(5), false);
  assert.equal(pathOk(undefined), false);
});

// --- appendPath ---
test("appendPath: `picture: ` prefix; no leading space on an empty draft; one space after text; no extra after ANY trailing whitespace; never starts with / or @", () => {
  assert.deepEqual(appendPath("", P), { ok: true, text: PICTURE_PREFIX + P });
  assert.deepEqual(appendPath("see", P), { ok: true, text: `see picture: ${P}` });
  assert.deepEqual(appendPath("see ", P), { ok: true, text: `see picture: ${P}` });
  assert.deepEqual(appendPath("see\n", P), { ok: true, text: `see\npicture: ${P}` });
  assert.deepEqual(appendPath("see\t", P), { ok: true, text: `see\tpicture: ${P}` });
  for (const t of ["", "x", " "]) { const r = appendPath(t, P); assert.ok(r.ok && !/^[/@]/.test(r.text)); }
});

test("appendPath: the result must fit the 4000-character prompt cap: exactly 4000 fits, 4001 is { ok: false } and the caller's text is untouched", () => {
  const room = 4000 - (PICTURE_PREFIX + P).length - 1; // one separating space
  const fits = "a".repeat(room);
  const r = appendPath(fits, P);
  assert.ok(r.ok);
  assert.equal(r.text.length, 4000);
  const big = "a".repeat(room + 1);
  assert.deepEqual(appendPath(big, P), { ok: false });
  assert.equal(big.length, room + 1);
  assert.deepEqual(appendPath("a".repeat(3980), P), { ok: false });
});

test("source: attachment.ts imports fitSize (no copy) and has no style=, innerHTML, localStorage or createObjectURL", () => {
  const src = readFileSync(new URL("attachment.ts", import.meta.url), "utf8");
  assert.match(src, /import \{ fitSize \} from "\.\/bgimage\.ts";/);
  assert.doesNotMatch(src, /function fitSize/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|localStorage|createObjectURL/);
});

test("every AttError has a fixed text", () => {
  const keys: AttError[] = ["too_big_input", "cannot_read", "too_big_output", "upload_failed", "too_many", "store_full", "busy", "not_connected"];
  assert.deepEqual(Object.keys(ATT_ERROR_TEXT).sort(), [...keys].sort());
  assert.match(ATT_ERROR_TEXT.upload_failed, /Try again on a better connection\.$/);
});

test("attachNote: the limits are COMPUTED from the constants (25 MB in, 2000 px out), pictures only, no promise about HEIC/WebP/GIF", () => {
  const n = attachNote();
  assert.ok(n.includes(`${ATT_MAX_INPUT / (1024 * 1024)} MB`), n);
  assert.ok(n.includes(`${ATT_MAX_EDGE} px`), n);
  assert.match(n, /^Pictures only/);
  assert.doesNotMatch(n, /heic|webp|gif|jpeg|png/i);
  assert.equal(n, "Pictures only, up to 25 MB. Shrunk to at most 2000 px.");
  assert.equal(ATT_ERROR_TEXT.too_big_input, "That picture is too large (25 MB at most).");
  assert.ok(ATT_ERROR_TEXT.too_big_input.includes(`${ATT_MAX_INPUT / (1024 * 1024)} MB`), "the refusal text uses the same limit as the note");
  const src = readFileSync(new URL("attachment.ts", import.meta.url), "utf8");
  assert.match(src, /attachNote = \(\): string => `Pictures only, up to \$\{MAX_INPUT_MB\} MB\. Shrunk to at most \$\{ATT_MAX_EDGE\} px\.`/, "built from the constants, no literal numbers");
  assert.match(src, /const MAX_INPUT_MB = ATT_MAX_INPUT \/ \(1024 \* 1024\);/);
  assert.match(src, /too_big_input: `That picture is too large \(\$\{MAX_INPUT_MB\} MB at most\)\.`/, "the refusal text and the note share one limit expression");
});
