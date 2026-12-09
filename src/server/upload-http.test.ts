// The upload endpoint ([lc32] T4): POST /api/upload, the check order pinned, the magic
// handled by the stripper of the DECLARED type (no sniff step per A1), the in-flight cap
// released on every path, the store-full 429, the audit words, the exact route rows.
// The fixture clock is fixed (1e6): ages <= 15 min stay positive for utimesSync plants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { cookieOf, login, req, start, until, type F, type Res } from "./http-fixture.ts";
import { DEFAULT_LIMITS } from "./ws-handler.ts";
import { uploadStoreFor, uploadsDir, type UploadStore } from "./uploadstore.ts";
import { stripPng } from "./pngstrip.ts";
import { jpeg } from "./jpegfixture.ts";
import { png, pngChunk } from "./pngfixture.ts";

const goodPng = png({ w: 320, h: 200, extra: [{ type: "tEXt", data: Buffer.from("GPSLATITUDE-47-11"), before: "idat" }] });
const goodJpg = jpeg({ app: [{ marker: 0xe1, payload: Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("GPSLATITUDE")]) }] });
const upload = (f: F, o: { body?: Buffer; cookie?: string; headers?: Record<string, string> } = {}): Promise<Res> =>
  req(f, "POST", "/api/upload", {
    cookie: o.cookie,
    headers: { "content-type": "image/png", "content-length": String((o.body ?? goodPng).length), ...o.headers },
    body: o.body ?? goodPng,
  });
const dirOf = (f: F): string => join(realpathSync(f.dir), ".local", "share", "herdr-webui", "uploads");
const matching = (f: F): string[] => (existsSync(dirOf(f)) ? readdirSync(dirOf(f)) : []).filter((n) => /^[0-9a-f]{16}\.(png|jpg)$/.test(n));

/** A raw socket that writes `head` and (optionally) stalls after the first 10 body bytes. */
const sockHold = (f: F, head: string, body: Buffer | undefined): { done: Promise<{ status?: number; headers: Record<string, string | string[] | undefined> }>; finish: (rest: Buffer) => void; destroy: () => void } => {
  const sock = connect(f.port, "127.0.0.1");
  let seen = "";
  let status: number | undefined;
  const hdrs = (): Record<string, string | string[] | undefined> => {
    const out: Record<string, string | string[]> = {};
    const h = seen.slice(0, seen.indexOf("\r\n\r\n") === -1 ? seen.length : seen.indexOf("\r\n\r\n"));
    for (const line of h.split("\r\n").slice(1)) {
      const i = line.indexOf(":");
      if (i > 0) out[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
    }
    return out;
  };
  const done = new Promise<{ status?: number; headers: Record<string, string | string[] | undefined> }>((resolve) => {
    sock.on("data", (d) => {
      seen += d.toString("latin1");
      if (/HTTP\/1\.1 100 Continue/.test(seen)) seen = seen.slice(seen.indexOf("\r\n\r\n") + 4);
      const m = /HTTP\/1\.1 (\d{3})/.exec(seen);
      if (m && status === undefined) status = Number(m[1]);
      if (status !== undefined && status !== 100) { try { sock.destroy(); } catch { /* gone */ } resolve({ status, headers: hdrs() }); }
    });
    sock.on("close", () => resolve({ status, headers: hdrs() }));
    sock.on("error", () => resolve({ status, headers: hdrs() }));
    sock.on("connect", () => {
      sock.write(head);
      if (body !== undefined) sock.write(body.subarray(0, 10)); // stall: the declared body never completes
    });
  });
  return {
    done,
    finish: (rest: Buffer) => { sock.write(rest); sock.end(); },
    destroy: () => { try { sock.destroy(); } catch { /* gone */ } },
  };
};

test("the happy path: stored stripped and content-addressed, PNG and JPEG, idempotent, the response holds only the path", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const r = await upload(f, { cookie });
  assert.equal(r.status, 200, r.body);
  const body = JSON.parse(r.body);
  assert.deepEqual(Object.keys(body).sort(), ["path"], "no other key");
  const strippedPng = stripPng(goodPng);
  assert.ok(strippedPng.ok, "the fixture PNG is valid");
  const v = (strippedPng as { v: string }).v;
  assert.ok(body.path === join(dirOf(f), `${v}.png`), `the realpath'd path: ${body.path}`);
  const stored = readFileSync(join(dirOf(f), `${v}.png`));
  assert.ok(!stored.includes(Buffer.from("GPSLATITUDE")), "no tEXt in storage");
  assert.deepEqual((strippedPng as { bytes: Buffer }).bytes, stored, "the exact stripped bytes");
  assert.equal(lstatSync(join(dirOf(f), `${v}.png`)).mode & 0o777, 0o600);
  assert.ok(stored.subarray(stored.length - 12).equals(pngChunk("IEND", Buffer.alloc(0))), "ends at IEND, nothing after");
  // a JPEG with APP1/GPS -> .jpg, no APPn
  f.clock.t += 1001;
  const r2 = await upload(f, { body: goodJpg, cookie, headers: { "content-type": "image/jpeg" } });
  assert.equal(r2.status, 200);
  const jpgPath = JSON.parse(r2.body).path as string;
  assert.ok(jpgPath.endsWith(".jpg"), jpgPath);
  const storedJpg = readFileSync(jpgPath);
  assert.ok(!storedJpg.includes(Buffer.from("GPSLATITUDE")) && !storedJpg.includes(Buffer.from("Exif")), "no APPn in storage");
  // the same upload twice: the same path, ONE file (the mtime refresh)
  f.clock.t += 1001;
  const r3 = await upload(f, { cookie });
  assert.equal(JSON.parse(r3.body).path, body.path);
  assert.equal(matching(f).length, 2, "png + jpg, no duplicates");
});

test("the declared type picks the stripper: a mismatch in either direction and a text body are 400, nothing stored", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const cases: Array<[Buffer, string]> = [
    [goodJpg, "image/png"], // a JPEG body declared PNG: stripPng says not_png
    [goodPng, "image/jpeg"], // a PNG body declared JPEG: stripJpeg says not_jpeg
    [Buffer.from("not an image at all, just text bytes padding padding"), "image/png"],
  ];
  for (const [i, [body, type]] of cases.entries()) {
    f.clock.t += i === 0 ? 0 : 1001;
    const r = await upload(f, { body, cookie, headers: { "content-type": type } });
    assert.equal(r.status, 400, `case ${i}`);
  }
  assert.deepEqual(matching(f), [], "nothing stored for any of them");
});

test("the in-flight cap: 4 stalls hold it, the 5th is 503, and every release path works", async () => {
  const f = await start({ limits: { uploadPerSec: 100, uploadPerMin: 1000, uploadInflight: 4 } });
  const cookie = cookieOf(await login(f));
  const head = (cl: number): string => `POST /api/upload HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: image/png\r\nContent-Length: ${cl}\r\n\r\n`;
  // 4 stalled uploads hold the cap
  const holds = Array.from({ length: 4 }, () => sockHold(f, head(1000), Buffer.alloc(1000, 1)));
  await until(() => f.uploadsInFlight() === 4, "4 slots taken");
  const fifth = await upload(f, { cookie, headers: { "content-length": String(goodPng.length) } });
  assert.equal(fifth.status, 503, "the server-wide cap");
  assert.equal(fifth.headers.connection, "close");
  assert.equal(fifth.headers["retry-after"], "5");
  assert.ok(f.auditLines.some((l) => l.includes("upload_refused") && l.includes('"code":"busy"')), "the busy audit");
  // destroying one stalled socket releases its slot
  holds[0]!.destroy();
  await until(() => f.uploadsInFlight() === 3, "released on the abort");
  let r = await upload(f, { cookie });
  assert.equal(r.status, 200, "a slot is free again");
  // completing a stalled socket with a valid small body releases it too
  const small = png({ w: 64, h: 64 });
  const stall = sockHold(f, head(small.length), small);
  await until(() => f.uploadsInFlight() === 4, "the stall holds the freed slot");
  stall.finish(small.subarray(10));
  const done = await stall.done;
  assert.equal(done.status, 200, "the completed stall stored its picture");
  await until(() => f.uploadsInFlight() === 3, "released on completion");
  for (const h of holds.slice(1)) h.destroy();
  await until(() => f.uploadsInFlight() === 0, "all released");
});

test("refusals inside the try release the slot: 10 stripper refusals against a cap of 1, then a valid upload", async () => {
  const f = await start({ limits: { uploadPerSec: 100, uploadPerMin: 1000, uploadInflight: 1 } });
  const cookie = cookieOf(await login(f));
  for (let i = 0; i < 10; i++) {
    const r = await upload(f, { body: Buffer.from(`garbage number ${i} that is not a png at all`), cookie });
    assert.equal(r.status, 400, `refusal ${i}`);
    assert.equal(f.uploadsInFlight(), 0, `released after ${i}`);
  }
  const ok = await upload(f, { cookie });
  assert.equal(ok.status, 200, "the cap was never stuck");
});

test("a store-full 429 and the injected-store failure paths release the slot and audit", async () => {
  // pre-fill the cap with young files (real mtimes are 'in the future' for the fixed clock: young)
  const f = await start();
  const cookie = cookieOf(await login(f));
  mkdirSync(dirOf(f), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 64; i++) {
    const p = join(dirOf(f), `${(i + 1).toString(16).padStart(16, "0")}.png`);
    writeFileSync(p, Buffer.alloc(5, 1), { mode: 0o600 });
    utimesSync(p, f.clock.t / 1000, f.clock.t / 1000); // YOUNG under the fixture clock (a real mtime is future-dated here: eligible for eviction, so the store would evict instead of answering full)
  }
  const full = await upload(f, { cookie });
  assert.equal(full.status, 429, "the store is full of young files");
  assert.equal(full.headers["retry-after"], "900", "the keep window");
  assert.ok(f.auditLines.some((l) => l.includes("upload_refused") && l.includes('"code":"full"')), "the full audit");
  assert.equal(f.uploadsInFlight(), 0, "released");
  // age ONE file past 15 minutes: the next upload evicts it and succeeds
  const oldest = join(dirOf(f), `${(1).toString(16).padStart(16, "0")}.png`);
  const s = (f.clock.t - 16 * 60_000) / 1000;
  utimesSync(oldest, s, s);
  const r = await upload(f, { cookie });
  assert.equal(r.status, 200, "the aged file made room");
  assert.ok(!existsSync(oldest), "evicted");
  // the injected store: failed, and a THROW, each followed by a released slot and a valid upload
  const real = uploadStoreFor(f.dir, () => f.clock.t);
  for (const mode of ["failed", "throw"] as const) {
    let broken = true;
    const inject: UploadStore = {
      put: (bytes, v, type) => {
        if (broken) {
          broken = false;
          if (mode === "throw") throw new Error("store bug");
          return { ok: false, why: "failed" };
        }
        return real.put(bytes, v, type);
      },
    };
    const f2 = await start({ uploads: inject, limits: { uploadPerSec: 100, uploadPerMin: 1000 } });
    const c2 = cookieOf(await login(f2));
    const bad = await upload(f2, { cookie: c2 });
    assert.equal(bad.status, 500, `${mode}: internal`);
    assert.equal(f2.uploadsInFlight(), 0, `${mode}: released`);
    const good = await upload(f2, { cookie: c2 });
    assert.equal(good.status, 200, `${mode}: the next upload works`);
    assert.ok(f2.auditLines.some((l) => l.includes("upload_refused") && l.includes('"code":"failed"')), `${mode}: the fixed audit word`);
  }
});

test("the audit vocabulary: numbers and fixed words only, never a path, a name or client bytes", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  await upload(f, { cookie });
  const line = f.auditLines.find((l) => l.includes("upload_stored"));
  assert.ok(line, "one upload_stored line");
  assert.ok(line!.includes('"size":'), "the size is a number");
  assert.ok(line!.includes('"w":320') && line!.includes('"h":200'), "the dimensions");
  assert.ok(line!.includes('"browser"'), "the caller's fingerprint");
  const storedV = stripPng(goodPng);
  assert.ok(storedV.ok);
  const v = (storedV as { v: string }).v;
  for (const l of f.auditLines) {
    assert.ok(!l.includes("/uploads/"), "never a path");
    assert.ok(!l.includes(v), `never the stored name ${v}`);
    assert.ok(!l.includes('"bytes"'), "never the denied key");
    assert.ok(!l.includes("GPSLATITUDE"), "never client bytes");
  }
  // refusals go through the code audit limiter: one line per second per code
  await upload(f, { cookie, headers: { "content-type": "text/plain" } });
  const refused = f.auditLines.filter((l) => l.includes("upload_refused"));
  assert.ok(refused.some((l) => l.includes('"code":"type"')), "the fixed word");
  await upload(f, { cookie, headers: { "content-type": "text/plain" } });
  assert.equal(f.auditLines.filter((l) => l.includes("upload_refused")).length, refused.length, "once per second per code");
});

test("the exact route rows: 405 + Allow on the path itself, 404 under a sub-path, nothing serves an upload back", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  for (const path of ["/api/upload", "/api/upload?x=1"]) {
    const get = await req(f, "GET", path, { cookie });
    assert.equal(get.status, 405, `GET ${path}`);
    assert.equal(get.headers.allow, "POST", "Allow");
    const anon = await req(f, "GET", path);
    assert.equal(anon.status, 405, `GET ${path} without a cookie: the method mismatch first`);
  }
  assert.equal((await req(f, "GET", "/api/upload/x", { cookie })).status, 404);
  assert.equal((await req(f, "GET", "/api/uploads/x", { cookie })).status, 404);
  assert.equal((await req(f, "GET", "/api/uploads", { cookie })).status, 404);
  // nothing serves an upload back: the stored file is only reachable by the agents on the host
  const strippedPng = stripPng(goodPng);
  assert.ok(strippedPng.ok, "the fixture PNG is valid");
  const v = (strippedPng as { v: string }).v;
  await upload(f, { cookie });
  for (const guess of [`/api/upload/${v}.png`, `/api/uploads/${v}.png`, `/${v}.png`, `/uploads/${v}.png`]) {
    const r = await req(f, "GET", guess, { cookie });
    assert.ok(r.status === 404 || r.status === 405, `${guess} never serves the picture`);
  }
});

test("GUARD: the Limits constants, the fixture wiring and the unchanged login rows", async () => {
  assert.equal(DEFAULT_LIMITS.uploadPerSec, 2);
  assert.equal(DEFAULT_LIMITS.uploadPerMin, 6);
  assert.equal(DEFAULT_LIMITS.uploadInflight, 4);
  const f = await start();
  assert.ok(f.uploads, "the fixture returns the store");
  assert.equal(f.uploadsInFlight(), 0, "read-only in the fixture");
  const injected: UploadStore = { put: () => ({ ok: false, why: "failed" }) };
  const f2 = await start({ uploads: injected });
  assert.equal(f2.uploads, injected, "start({ uploads }) injects");
  const login1 = await login(f);
  assert.equal(login1.status, 200, "login unchanged");
  const big = await req(f, "POST", "/api/login", { headers: { "content-type": "application/json" }, body: "x".repeat(4097) });
  assert.equal(big.status, 413, "the login cap is untouched");
});

test("the type comes from the matched token: image/jpeg; x=png routes a JPEG body to the JPEG stripper", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const r = await upload(f, { body: goodJpg, cookie, headers: { "content-type": "image/jpeg; x=png" } });
  assert.equal(r.status, 200, "the parameter never steers the type");
  assert.ok((JSON.parse(r.body).path as string).endsWith(".jpg"), "stored as a JPEG");
});
