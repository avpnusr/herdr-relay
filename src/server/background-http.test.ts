// The background endpoints (terminal backgrounds spec rev 2 + amendments A1, T3):
// PUT /api/background and GET /api/bg behind the real fixture. The check order is pinned:
// auth first (anonymous probing never burns the limiter), then type, length, size, the
// limiter, the body, the stripper, the store. GC runs through the fixture's
// backgroundStoreFor closure, so a wrong closure would delete the owner's in-use pictures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { connect } from "node:net";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import { cookieOf, login, req, start, until, type F, type Res } from "./http-fixture.ts";
import { jpeg } from "./jpegfixture.ts";
import { stripJpeg } from "./jpegstrip.ts";

const JPEG_TYPE = "image/jpeg";
const vOf = (b: Buffer): string => createHash("sha256").update(b).digest("hex").slice(0, 16);
const bgPath = (f: F, v: string): string => join(f.dir, ".local", "share", "herdr-webui", "backgrounds", `${v}.jpg`);

const upload = (f: F, body: Buffer | string, o: { cookie?: string; headers?: Record<string, string> } = {}): Promise<Res> =>
  req(f, "PUT", "/api/background", {
    cookie: o.cookie,
    headers: { "content-type": JPEG_TYPE, "content-length": String(typeof body === "string" ? Buffer.byteLength(body) : body.length), ...o.headers },
    body,
  });

/** A truly length-less PUT: node auto-sets Content-Length for one end(buffer), so the chunked
 *  framing has to be written on a raw socket (chunked without a length is 411 too). */
const chunkedPut = (f: F, cookie: string, contentType: string = JPEG_TYPE): Promise<number> =>
  new Promise((resolve, reject) => {
    const sock = connect(f.port, "127.0.0.1");
    let seen = "";
    sock.on("data", (d) => {
      seen += d.toString("latin1");
      const m = /^HTTP\/1\.1 (\d{3})/.exec(seen);
      if (m) {
        sock.destroy();
        resolve(Number(m[1]));
      }
    });
    sock.on("error", (e) => { try { sock.destroy(); } catch { /* gone */ } reject(e); });
    sock.on("connect", () => {
      const body = jpeg();
      sock.write(`PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: ${contentType}\r\nTransfer-Encoding: chunked\r\n\r\n`);
      sock.write(`${body.length.toString(16)}\r\n`);
      sock.write(body);
      sock.write(`\r\n0\r\n\r\n`);
    });
  });

/** One raw socket exchange: writes `head` (+ the first bytes of `body`), resolves the first
 *  status line and how long the server took to close the connection. */
const sockExchange = (f: F, head: string, body: Buffer | undefined, o: { destroyAfterMs?: number } = {}): Promise<{ status?: number; closedMs?: number; error?: string }> =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const sock = connect(f.port, "127.0.0.1");
    let seen = "";
    let status: number | undefined;
    let settled = false;
    const timer = setTimeout(() => done({ status, error: "timeout" }), 5000);
    const done = (r: { status?: number; closedMs?: number; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* gone */ }
      resolve(r);
    };
    sock.on("data", (d) => {
      seen += d.toString("latin1");
      let m = /HTTP\/1\.1 (\d{3})/.exec(seen);
      while (m !== null && Number(m[1]) === 100) { // interim 100 Continue responses: skip to the real one (often in the same chunk)
        seen = seen.slice(seen.indexOf("\r\n\r\n") + 4);
        m = /HTTP\/1\.1 (\d{3})/.exec(seen);
      }
      if (m && status === undefined) status = Number(m[1]);
    });
    sock.on("close", () => done({ status, closedMs: Date.now() - t0 }));
    sock.on("error", (e) => done({ status, error: String(e) }));
    sock.on("connect", () => {
      sock.write(head);
      if (body !== undefined) sock.write(body.subarray(0, 10)); // only the first bytes: the body is never completed
      if (o.destroyAfterMs !== undefined) setTimeout(() => { try { sock.destroy(); } catch { /* gone */ } }, o.destroyAfterMs);
    });
  });

/** Like the fixture's req but keeps the body bytes (the GET must serve the stored bytes exactly). */
const rawReq = (f: F, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> =>
  new Promise((resolve, reject) => {
    const r = httpRequest({ host: "127.0.0.1", port: f.port, method, path, headers: { host: "hw.test", ...headers }, agent: false }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    r.end();
  });

test("an anonymous PUT is refused 401 before type or length and never burns the limiter", async () => {
  const f = await start();
  for (let i = 0; i < 20; i++) {
    const r = await req(f, "PUT", "/api/background", { headers: { "content-type": "image/png" } });
    assert.equal(r.status, 401, `anonymous probe ${i}`);
    assert.equal(r.headers.connection, "close", "every pre-body refusal closes the connection");
  }
  // ONE valid authenticated upload still works: no anonymous probe ever took a limiter slot
  const cookie = cookieOf(await login(f));
  const bytes = jpeg();
  const r = await upload(f, bytes, { cookie });
  assert.equal(r.status, 200, "the limiter was untouched by the probes");
  assert.equal(f.auditLines.filter((l) => l.includes("background_refused") && l.includes('"code":"unauthorized"')).length > 0, true, "the probing is visible in the journal");
});

test("a wrong Origin is refused 403 before anything else and the connection closes", async () => {
  const f = await start();
  const bytes = jpeg();
  const r = await req(f, "PUT", "/api/background", { noOrigin: true, headers: { "content-type": JPEG_TYPE, "content-length": String(bytes.length) }, body: bytes });
  assert.equal(r.status, 403);
  assert.equal(r.headers.connection, "close", "the cross-site prober's unread body never drains");
});

test("after auth: 415 type, 411 length, 413 size — none of them takes a limiter slot", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const bytes = jpeg();
  let r = await upload(f, bytes, { cookie, headers: { "content-type": "image/png" } });
  assert.equal(r.status, 415, "wrong type");
  assert.equal(r.headers.connection, "close");
  const chunkedStatus = await chunkedPut(f, cookie); // chunked: no Content-Length at all
  assert.equal(chunkedStatus, 411, "no length");
  const typeFirst = await chunkedPut(f, cookie, "image/png"); // wrong type AND no length
  assert.equal(typeFirst, 415, "the type is checked before the length");
  r = await upload(f, "x", { cookie, headers: { "content-length": "1234567" } });
  assert.equal(r.status, 411, "7 digits");
  assert.equal(r.headers.connection, "close");
  r = await upload(f, "x", { cookie, headers: { "content-length": String(524289) } });
  assert.equal(r.status, 413, "over 512 KiB");
  assert.equal(r.headers.connection, "close");
  assert.equal(r.headers["retry-after"], undefined, "413 is not the limiter");
  // none of the refusals above took a slot: 6 valid uploads pass, the 7th within the minute is 429
  for (let i = 0; i < 6; i++) {
    f.clock.t += 1001; // the per-second budget is 2; the minute budget 6
    r = await upload(f, bytes, { cookie });
    assert.equal(r.status, 200, `valid upload ${i}`);
  }
  f.clock.t += 1001;
  r = await upload(f, bytes, { cookie });
  assert.equal(r.status, 429, "the 7th within the minute");
  assert.equal(r.headers["retry-after"], "60");
  assert.equal(r.headers.connection, "close");
});

test("GUARD: malformed Content-Length values (1e5, +100, CL+TE, duplicate CL) never reach the handler", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  // node's client refuses to send these headers, so each goes out on a raw socket; llhttp
  // answers 400 at the parser (or destroys the socket) before any handler runs
  const raw = async (head: string): Promise<{ status?: number; error?: string }> => {
    const r = await sockExchange(f, head, undefined);
    return r;
  };
  for (const bad of ["1e5", "+100"]) {
    const r = await raw(`PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: image/jpeg\r\nContent-Length: ${bad}\r\n\r\n`);
    assert.ok(r.status === 400 || r.status === undefined, `${bad}: refused at the socket, never the handler`);
  }
  const both = await raw(`PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`);
  assert.ok(both.status === 400 || both.status === undefined, "CL and TE together: smuggling refused at the parser");
  const dup = await raw(`PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\nContent-Length: 6\r\n\r\nhello\r\n`);
  assert.ok(dup.status === 400 || dup.status === undefined, "differing duplicate CL: refused at the parser");
  assert.ok(!f.auditLines.some((l) => l.includes("background_refused")), "none of them reached the app");
});

test("a happy upload: stored stripped and content-addressed, audited with size and v, idempotent", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const withGps = jpeg({ app: [{ marker: 0xe1, payload: Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("GPSLATITUDE-47-11")]) }] });
  const r1 = await upload(f, withGps, { cookie });
  assert.equal(r1.status, 200);
  const v = JSON.parse(r1.body).v;
  const stripped = stripJpeg(withGps);
  assert.ok(stripped.ok);
  assert.equal(v, stripped.v, "the answer's v is the stripped content hash");
  const stored = readFileSync(bgPath(f, v));
  assert.equal(v, vOf(stored), "the stored file's hash is the v");
  assert.ok(!stored.includes(Buffer.from("GPSLATITUDE")), "no EXIF reaches storage");
  assert.equal(statSync(bgPath(f, v)).mode & 0o777, 0o600, "file 0600");
  f.clock.t += 1001;
  const r2 = await upload(f, withGps, { cookie });
  assert.equal(r2.status, 200);
  assert.equal(JSON.parse(r2.body).v, v, "the same picture gives the same v");
  const lines = f.auditLines.filter((l) => l.includes("background_upload"));
  assert.equal(lines.length, 2, "one audit line per upload");
  assert.ok(lines[0].includes(`"size":${stored.length}`), `size in the line: ${lines[0]}`);
  assert.ok(lines[0].includes(`"v":"${v}"`), "v in the line");
  assert.ok(!f.auditLines.some((l) => l.includes("GPSLATITUDE")), "never any client bytes in the journal");
  // a hostile body: 400 + background_refused { code: "invalid" }, once per second
  f.clock.t += 1001;
  const bad = await upload(f, Buffer.alloc(64, 0x41), { cookie });
  assert.equal(bad.status, 400);
  const refusedLines = f.auditLines.filter((l) => l.includes("background_refused"));
  assert.ok(refusedLines.some((l) => l.includes('"code":"invalid"')), "the fixed code is audited");
  f.clock.t += 1; // still the same second: the code limiter holds the second line back
  await upload(f, Buffer.alloc(64, 0x42), { cookie });
  assert.equal(f.auditLines.filter((l) => l.includes("background_refused")).length, refusedLines.length, "once per second per code");
});

test("GET /api/bg serves the stored bytes with the exact header set; every wrong ask is refused", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const bytes = jpeg({ sof: { w: 128, h: 96 } });
  const up = await upload(f, bytes, { cookie });
  assert.equal(up.status, 200);
  const v = JSON.parse(up.body).v;
  const stored = readFileSync(bgPath(f, v));
  const path = `/api/bg?v=${v}`;
  const r = await rawReq(f, "GET", path, { Cookie: cookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], JPEG_TYPE);
  assert.equal(r.headers["content-length"], String(stored.length));
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["content-security-policy"], "default-src 'none'; sandbox");
  assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(r.headers["cache-control"], "private, max-age=31536000, immutable", "the global no-store is overridden for this response");
  assert.equal(r.headers["accept-ranges"], undefined, "no range support");
  assert.deepEqual(r.body, stored, "the bytes served equal the stored file");
  // the override is per-response: /api/me still says no-store
  const me = await req(f, "GET", "/api/me", { cookie });
  assert.equal(me.headers["cache-control"], "no-store");
  // a Range header is ignored: 200 with the full body
  const ranged = await rawReq(f, "GET", path, { Cookie: cookie, Range: "bytes=0-9" });
  assert.equal(ranged.status, 200);
  assert.deepEqual(ranged.body, stored, "the range is ignored, the full file is served");
  // refusals
  assert.equal((await rawReq(f, "GET", path)).status, 401, "no cookie");
  assert.equal((await req(f, "GET", "/api/bg?v=../x", { cookie })).status, 404, "an invalid v");
  assert.equal((await req(f, "GET", "/api/bg?v=zz", { cookie })).status, 404, "not hex");
  assert.equal((await req(f, "GET", "/api/bg", { cookie })).status, 404, "no v");
  assert.equal((await req(f, "GET", "/api/bg?v=0123456789abcdef", { cookie })).status, 404, "a valid but unknown v");
  assert.equal((await req(f, "HEAD", "/api/bg", { cookie })).status, 405, "HEAD like /api/me");
  assert.equal((await req(f, "PUT", "/api/bg", { cookie, headers: { "content-type": JPEG_TYPE, "content-length": "2" }, body: "xx" })).status, 405);
  assert.equal((await req(f, "GET", "/api/background", { cookie })).status, 405);
  assert.equal((await req(f, "GET", "/api/bg/x", { cookie })).status, 404, "no prefix matching");
  assert.equal((await req(f, "GET", "/api/background/x", { cookie })).status, 404, "no prefix matching");
});

test("GC through the server: a picture referenced by backgrounds.default survives even when old; unreferenced it is collected", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const bytes = jpeg({ sof: { w: 200, h: 100 } });
  const up = await upload(f, bytes, { cookie });
  const v = JSON.parse(up.body).v;
  const path = bgPath(f, v);
  assert.equal(f.settings.put("backgrounds", { default: { kind: "image", v, dim: "medium" }, sessions: {} }), "ok", "referenced through the settings");
  const old = (f.clock.t - 11 * 60_000) / 1000;
  utimesSync(path, old, old); // 11 minutes old
  f.clock.t += 1001;
  const other = jpeg({ sof: { w: 210, h: 110 } });
  assert.equal((await upload(f, other, { cookie })).status, 200, "an upload triggers GC");
  assert.ok(existsSync(path), "referenced: survives");
  // drop the reference: the next upload collects it
  assert.equal(f.settings.put("backgrounds", { default: { kind: "none" }, sessions: {} }), "ok");
  f.clock.t += 1001;
  assert.equal((await upload(f, jpeg({ sof: { w: 220, h: 120 } }), { cookie })).status, 200);
  await until(() => !existsSync(path), "the unreferenced old file is collected");
  assert.ok(!existsSync(path), "unreferenced and old: collected");
});

test("login still works after readBody became a Buffer: the 4096 cap stays", async () => {
  const f = await start();
  const r = await req(f, "POST", "/api/login", { headers: { "content-type": "application/json" }, body: "x".repeat(4097) });
  assert.equal(r.status, 413, "the running size cap survives the Buffer change");
  const okLogin = await login(f);
  assert.equal(okLogin.status, 200);
  assert.match(String((okLogin.headers["set-cookie"] as string[])[0]), /hw_session/);
});

test("the route strings appear exactly once each in http.ts (the route map, no prefix matching anywhere)", async () => {
  const src = readFileSync(new URL("./http.ts", import.meta.url), "utf8");
  assert.equal(src.split('"/api/background"').length - 1, 1, "the PUT route key is the only literal");
  assert.equal(src.split('"/api/bg"').length - 1, 1, "the GET route key is the only literal");
  assert.ok(src.includes("check order"), "the check order is pinned in a source comment");
});

// --- the fix reviews: the drain, the abort, the store's full/failed, the session-referenced GC ---

test("Connection: close really stops the drain: a refusal with a huge declared body closes the socket promptly", async () => {
  const f = await start();
  const head = "PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nContent-Type: image/jpeg\r\nContent-Length: 500000\r\n\r\n";
  // anonymous: 401, only 10 of 500000 bytes ever sent
  const anon = await sockExchange(f, head, Buffer.alloc(20, 1));
  assert.equal(anon.status, 401);
  assert.ok(anon.closedMs !== undefined && anon.closedMs < 5000, `the socket closed in ${anon.closedMs} ms, not after the 500000-byte drain`);
  // with Expect: 100-continue the answer still comes and the socket still closes
  const expect100 = await sockExchange(f, head.replace("\r\n\r\n", "\r\nExpect: 100-continue\r\n\r\n"), Buffer.alloc(20, 1));
  assert.equal(expect100.status, 401);
  assert.ok(expect100.closedMs !== undefined && expect100.closedMs < 5000, `with 100-continue: closed in ${expect100.closedMs} ms`);
  // cross-origin: 403 (after the fix with Connection: close) and the socket closes too
  const cross = await sockExchange(f, "PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://evil.example\r\nContent-Type: image/jpeg\r\nContent-Length: 500000\r\n\r\n", Buffer.alloc(20, 1));
  assert.equal(cross.status, 403);
  assert.ok(cross.closedMs !== undefined && cross.closedMs < 5000, `cross-origin: closed in ${cross.closedMs} ms`);
});

test("a client destroying the socket mid-body is a non-event: no response, no audit line, no temp file, no rejection", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const rejections: unknown[] = [];
  const onRej = (r: unknown) => rejections.push(r);
  process.on("unhandledRejection", onRej);
  try {
    const before = f.auditLines.filter((l) => l.includes("background_")).length;
    const head = `PUT /api/background HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: image/jpeg\r\nContent-Length: 200000\r\n\r\n`;
    const r = await sockExchange(f, head, Buffer.alloc(200_000, 7), { destroyAfterMs: 60 });
    assert.equal(r.status, undefined, "no response was ever produced");
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(f.auditLines.filter((l) => l.includes("background_")).length, before, "no audit line for the aborted upload");
    assert.ok(!f.auditLines.some((l) => l.includes("internal_error")), "no internal error");
    const dir = join(f.dir, ".local", "share", "herdr-webui", "backgrounds");
    assert.ok(!existsSync(dir) || readdirSync(dir).filter((n) => n.endsWith(".tmp")).length === 0, "no temp file left behind");
    assert.equal(rejections.length, 0, "no unhandled rejection");
    const me = await req(f, "GET", "/api/me", { cookie }); // the server is still alive
    assert.equal(me.status, 200);
  } finally {
    process.removeListener("unhandledRejection", onRej);
  }
});

test("the store's full and failed answers map to 409 and 500 with the fixed audit codes", async () => {
  const fullF = await start({ backgrounds: { put: () => "full", read: () => undefined } });
  const c1 = cookieOf(await login(fullF));
  const r1 = await upload(fullF, jpeg(), { cookie: c1 });
  assert.equal(r1.status, 409);
  assert.deepEqual(JSON.parse(r1.body), { error: "full" });
  assert.ok(fullF.auditLines.some((l) => l.includes("background_refused") && l.includes('"code":"full"')), "audited with the fixed code");
  const failF = await start({ backgrounds: { put: () => "failed", read: () => undefined } });
  const c2 = cookieOf(await login(failF));
  const r2 = await upload(failF, jpeg(), { cookie: c2 });
  assert.equal(r2.status, 500);
  assert.ok(failF.auditLines.some((l) => l.includes("background_refused") && l.includes('"code":"failed"')), "audited with the fixed code");
});

test("a picture referenced ONLY by a session entry survives GC through the server", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const bytes = jpeg({ sof: { w: 230, h: 130 } });
  const up = await upload(f, bytes, { cookie });
  const v = JSON.parse(up.body).v;
  const path = bgPath(f, v);
  assert.equal(f.settings.put("backgrounds", { default: { kind: "none" }, sessions: { "sess-a": { kind: "image", v, dim: "subtle" } } }), "ok");
  const old = (f.clock.t - 11 * 60_000) / 1000;
  utimesSync(path, old, old); // 11 minutes old
  f.clock.t += 1001;
  assert.equal((await upload(f, jpeg({ sof: { w: 240, h: 140 } }), { cookie })).status, 200, "an upload triggers GC");
  assert.ok(existsSync(path), "referenced only by a session entry: survives");
});

test("lc126: a picture referenced ONLY by sessionIcons survives GC through the server", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const bytes = jpeg({ sof: { w: 230, h: 130 } });
  const up = await upload(f, bytes, { cookie });
  const v = JSON.parse(up.body).v;
  const path = bgPath(f, v);
  assert.equal(f.settings.put("sessionIcons", { "shop-api": v }), "ok", "referenced through the setting");
  const old = (f.clock.t - 11 * 60_000) / 1000;
  utimesSync(path, old, old); // 11 minutes old
  f.clock.t += 1001;
  assert.equal((await upload(f, jpeg({ sof: { w: 240, h: 140 } }), { cookie })).status, 200, "an upload triggers GC");
  assert.ok(existsSync(path), "referenced only by sessionIcons: survives");
});
