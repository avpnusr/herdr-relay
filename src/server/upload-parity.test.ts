// The upload endpoint's parity matrix ([lc32] T4): /api/upload is a SIBLING of
// /api/background, so the SAME refusal battery runs against both routes from ONE
// table. The /api/background half is a GUARD (it passes on the old code); the
// /api/upload half failed before the route existed (404).
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { cookieOf, login, req, start, type F, type Res } from "./http-fixture.ts";
import { jpeg } from "./jpegfixture.ts";
import { png } from "./pngfixture.ts";

interface Route {
  path: string;
  method: "PUT" | "POST";
  good: string;
  max: number;
  digits: number; // the Content-Length digit cap
  body: () => Buffer;
  label: string;
}
const MATRIX: readonly Route[] = [
  { path: "/api/background", method: "PUT", good: "image/jpeg", max: 512 * 1024, digits: 6, body: () => jpeg(), label: "background" },
  { path: "/api/upload", method: "POST", good: "image/png", max: 3 * 1024 * 1024, digits: 8, body: () => png(), label: "upload" },
];

const attempt = (f: F, r: Route, o: { cookie?: string; headers?: Record<string, string>; body?: Buffer | string } = {}): Promise<Res> =>
  req(f, r.method, r.path, {
    cookie: o.cookie,
    headers: { "content-type": r.good, "content-length": String(typeof o.body === "string" ? Buffer.byteLength(o.body) : (o.body ?? r.body()).length), ...o.headers },
    body: o.body ?? r.body(),
  });

/** A raw socket that writes `head` and stalls after 10 body bytes (for the in-flight rows and the chunked/1e5 rows). */
const rawSock = (f: F, head: string, body: Buffer | undefined): Promise<{ status?: number; headers: Record<string, string | string[] | undefined>; closedMs?: number; error?: string }> =>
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
      resolve({ status, headers: headersOf(seen), ...r });
    };
    const headersOf = (raw: string): Record<string, string | string[] | undefined> => {
      const out: Record<string, string | string[]> = {};
      const head = raw.slice(0, raw.indexOf("\r\n\r\n") === -1 ? raw.length : raw.indexOf("\r\n\r\n"));
      for (const line of head.split("\r\n").slice(1)) {
        const i = line.indexOf(":");
        if (i > 0) out[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
      }
      return out;
    };
    sock.on("data", (d) => {
      seen += d.toString("latin1");
      if (/HTTP\/1\.1 100 Continue/.test(seen)) seen = seen.slice(seen.indexOf("\r\n\r\n") + 4);
      const m = /HTTP\/1\.1 (\d{3})/.exec(seen);
      if (m && status === undefined) status = Number(m[1]);
    });
    sock.on("close", () => done({ status, closedMs: Date.now() - t0 }));
    sock.on("error", (e) => done({ status, error: String(e) }));
    sock.on("connect", () => {
      sock.write(head);
      if (body !== undefined) sock.write(body.subarray(0, 10)); // never completed: the body stalls
    });
  });

test("parity: the anonymous 401, the no-burn proof, the Origin, the type, the length and the size refusals", async () => {
  for (const r of MATRIX) {
    // no cookie: 401, connection closed
    let f = await start();
    let cookie = cookieOf(await login(f));
    let res = await attempt(f, r, { headers: { "content-type": "text/plain" } }); // no cookie, wrong type too: auth first
    assert.equal(res.status, 401, `${r.label}: the cookie comes first`);
    assert.equal(res.headers.connection, "close", `${r.label}: closed`);
    // 20 cookie-less probes never burn the limiter: ONE valid upload still answers 200
    for (let i = 0; i < 20; i++) await attempt(f, r, { headers: { "content-type": "text/plain" } });
    f.clock.t += 1001;
    res = await attempt(f, r, { cookie });
    assert.equal(res.status, 200, `${r.label}: the limiter was untouched by the probes`);
    // a wrong Origin: 403
    res = await req(f, r.method, r.path, { noOrigin: true, headers: { "content-type": r.good, "content-length": "10" }, body: "x" });
    assert.equal(res.status, 403, `${r.label}: origin`);
    assert.equal(res.headers.connection, "close", `${r.label}: closed`);
    // the REAL no-burn proof (A1): after auth, 415/411/413 leave the limiter alone; 6 valid uploads pass, the 7th is 429
    f = await start();
    cookie = cookieOf(await login(f));
    res = await attempt(f, r, { cookie, headers: { "content-type": "text/plain" } });
    assert.equal(res.status, 415, `${r.label}: type`);
    res = await attempt(f, r, { cookie, headers: { "content-length": "1" + "0".repeat(r.digits) }, body: "x" });
    assert.equal(res.status, 411, `${r.label}: length`);
    res = await attempt(f, r, { cookie, headers: { "content-length": String(r.max + 1) }, body: "x" });
    assert.equal(res.status, 413, `${r.label}: size`);
    assert.equal(res.headers.connection, "close", `${r.label}: closed`);
    for (let i = 0; i < 6; i++) {
      f.clock.t += 1001;
      res = await attempt(f, r, { cookie });
      assert.equal(res.status, 200, `${r.label}: valid ${i}`);
    }
    f.clock.t += 1001;
    res = await attempt(f, r, { cookie });
    assert.equal(res.status, 429, `${r.label}: the 7th within the minute`);
    assert.equal(res.headers["retry-after"], "60", `${r.label}: retry-after`);
    assert.equal(res.headers.connection, "close", `${r.label}: closed`);
  }
});

test("parity: the length refusals - chunked 411, too many digits 411, the parser-level 1e5/+100 GUARD, the method 405", async () => {
  for (const r of MATRIX) {
    const f = await start();
    const cookie = cookieOf(await login(f));
    // chunked without a Content-Length: 411 (node auto-sets CL for end(body), so a raw socket)
    const chunked = await rawSock(f, `${r.method} ${r.path} HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: ${r.good}\r\nTransfer-Encoding: chunked\r\n\r\n`, undefined);
    assert.equal(chunked.status, 411, `${r.label}: chunked`);
    assert.equal(chunked.headers.connection, "close", `${r.label}: closed`);
    // one digit over the route's cap: 411
    const long = "1" + "0".repeat(r.digits);
    const res = await attempt(f, r, { cookie, headers: { "content-length": long }, body: "x" });
    assert.equal(res.status, 411, `${r.label}: ${r.digits + 1} digits`);
    assert.equal(res.headers.connection, "close", `${r.label}: closed`);
    // 1e5 and +100: Node's parser refuses them at the socket before the app (GUARD on both routes)
    for (const bad of ["1e5", "+100"]) {
      const out = await rawSock(f, `${r.method} ${r.path} HTTP/1.1\r\nHost: hw.test\r\nOrigin: https://hw.test\r\nCookie: ${cookie}\r\nContent-Type: ${r.good}\r\nContent-Length: ${bad}\r\n\r\n`, undefined);
      assert.ok(out.status === 400 || out.status === undefined, `${r.label}: ${bad} refused at the parser, never the handler`);
    }
    // the method mismatch: 405 with Allow (status + Allow only)
    const wrong = r.method === "PUT" ? "POST" : "PUT";
    const m1 = await req(f, wrong, r.path, { cookie, headers: { "content-type": r.good, "content-length": "2" }, body: "xx" });
    assert.equal(m1.status, 405, `${r.label}: ${wrong}`);
    assert.equal(m1.headers.allow, r.method, `${r.label}: Allow`);
    const get = await req(f, "GET", r.path, { cookie });
    assert.equal(get.status, 405, `${r.label}: GET`);
    assert.equal(get.headers.allow, r.method, `${r.label}: Allow`);
    const head = await req(f, "HEAD", r.path, { cookie });
    assert.equal(head.status, 405, `${r.label}: HEAD`);
  }
});
