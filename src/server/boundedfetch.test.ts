// Unit tests of the bounded-fetch helper: a LOCAL node:http server on 127.0.0.1 only, plus a
// fake fetch. The token in every test is a FAKE value; the security assertion of this file:
// the token never appears in a thrown error, its cause or any own property.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as httpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { boundedFetch, tlsVerificationDisabled } from "./boundedfetch.ts";

const TOKEN = "FAKE-TOKEN-do-not-use-987654321";
const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });

interface FakeServer { url: string; requests: Array<{ auth?: string }> }
const fakeServer = async (
  handle: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void,
): Promise<FakeServer> => {
  const requests: Array<{ auth?: string }> = [];
  const s = httpServer((req, res) => {
    requests.push({ auth: req.headers.authorization });
    handle(req, res);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, requests };
};

test("returns status, retry-after and the body for a 200", async () => {
  const body = JSON.stringify({ included: {} });
  const s = await fakeServer((_q, res) => { res.writeHead(200, { "retry-after": "30" }); res.end(body); });
  const r = await boundedFetch(`${s.url}/api/balance`, { headers: { authorization: `Bearer ${TOKEN}` }, timeoutMs: 1000, maxBytes: 64 * 1024 });
  assert.deepEqual(r, { status: 200, retryAfter: "30", body });
});

test("a non-200 returns the status without reading the body", async () => {
  const s = await fakeServer((_q, res) => { res.writeHead(503, { "retry-after": "7" }); res.end("SERVICE UNAVAILABLE"); });
  const r = await boundedFetch(s.url, { headers: {}, timeoutMs: 1000, maxBytes: 64 * 1024 });
  assert.deepEqual(r, { status: 503, retryAfter: "7" }, "no body key at all");
  const bare = await fakeServer((_q, res) => { res.writeHead(404); res.end("nope"); });
  assert.deepEqual(await boundedFetch(bare.url, { headers: {}, timeoutMs: 1000, maxBytes: 1024 }), { status: 404, retryAfter: null });
});

test("a body over maxBytes gives body undefined", async () => {
  const s = await fakeServer((_q, res) => { res.writeHead(200); res.end("x".repeat(5000)); });
  const r = await boundedFetch(s.url, { headers: {}, timeoutMs: 1000, maxBytes: 1024 });
  assert.equal(r.status, 200);
  assert.equal(r.retryAfter, null);
  assert.equal(r.body, undefined, "oversize: no body");
});

test("a redirect throws and the target is never requested", async () => {
  const target = await fakeServer((_q, res) => { res.writeHead(200); res.end("{}"); });
  const a = await fakeServer((_q, res) => { res.writeHead(302, { location: target.url }); res.end(); });
  await assert.rejects(boundedFetch(a.url, { headers: { authorization: `Bearer ${TOKEN}` }, timeoutMs: 1000, maxBytes: 1024 }), /fetch failed/);
  assert.equal(target.requests.length, 0, "the redirect target was never requested: no authorization header reached it");
});

test("a timeout throws", async () => {
  const s = await fakeServer((_q, res) => { setTimeout(() => { res.writeHead(200); res.end("{}"); }, 1000); });
  await assert.rejects(boundedFetch(s.url, { headers: {}, timeoutMs: 100, maxBytes: 1024 }), /fetch failed/);
});

test("a stalled body gives body undefined within the timeout", { timeout: 3000 }, async () => {
  let stalled: import("node:http").ServerResponse | undefined;
  const s = await fakeServer((_q, res) => { res.writeHead(200); res.write("x".repeat(10)); stalled = res; }); // never ends
  try {
    const t0 = Date.now();
    const r = await boundedFetch(s.url, { headers: {}, timeoutMs: 100, maxBytes: 1024 });
    assert.equal(r.status, 200);
    assert.equal(r.retryAfter, null);
    assert.equal(r.body, undefined, "a stalled body is not a body");
    assert.ok(Date.now() - t0 < 1_000, "back within about a second, not hung");
  } finally {
    stalled?.destroy(); // never leave the stalled connection open
  }
});

test("boundedFetch rethrows a fixed error without cause", async () => {
  const fetchFn = (async () => {
    throw Object.assign(new Error("secret-" + TOKEN), { cause: new Error(TOKEN) });
  }) as typeof fetch;
  await assert.rejects(boundedFetch("http://127.0.0.1:1/x", { headers: {}, timeoutMs: 1000, maxBytes: 1024, fetchFn }), (e: unknown) => {
    assert.ok(e instanceof Error, "an Error");
    assert.equal(e.message, "fetch failed", "the fixed message, never the original");
    assert.equal((e as { cause?: unknown }).cause, undefined, "no cause chain");
    assert.ok(!JSON.stringify(e, Object.getOwnPropertyNames(e)).includes(TOKEN), "the token never leaks through any own property");
    return true;
  });
});

test("passes redirect: \"error\" and the headers through", async () => {
  const inits: Array<{ url: string; redirect?: RequestRedirect; headers?: unknown; signal?: unknown }> = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    inits.push({ url: String(url), redirect: init?.redirect, headers: init?.headers, signal: init?.signal });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const r = await boundedFetch("http://127.0.0.1:1/api/balance", { headers: { authorization: "Bearer x" }, timeoutMs: 5000, maxBytes: 1024, fetchFn });
  assert.equal(r.body, "{}");
  assert.equal(inits.length, 1);
  assert.equal(inits[0].url, "http://127.0.0.1:1/api/balance");
  assert.equal(inits[0].redirect, "error");
  assert.deepEqual(inits[0].headers, { authorization: "Bearer x" });
  assert.ok(inits[0].signal, "a timeout signal is always passed");
});

test("tlsVerificationDisabled follows the env var", () => {
  const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    assert.equal(tlsVerificationDisabled(), false);
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    assert.equal(tlsVerificationDisabled(), true);
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
    assert.equal(tlsVerificationDisabled(), false);
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "";
    assert.equal(tlsVerificationDisabled(), false);
  } finally {
    if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved;
  }
});
