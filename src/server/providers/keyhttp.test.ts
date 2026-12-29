// [lc130-p3] POST/GET /api/provider-key: auth, Origin transport, limits, size, strict body,
// one-at-a-time, fixed answers, and no key in audit/answers. Uses the HTTP fixture's fake service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, login, req, start, until, type F } from "../http-fixture.ts";
import { providerKeyTransportAllowed } from "../http.ts";
import type { KeyLoginService } from "./keylogin.ts";
import type { ProviderKeyReason } from "../../shared/providers.ts";

const SENTINEL = "sk-SENTINEL-lc130";
const BODY_HEADERS = (json: unknown) => { const body = JSON.stringify(json); return { body, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } }; };

function fakeKeyService(over: Partial<KeyLoginService> = {}): KeyLoginService & { calls: any[]; audits: string[] } {
  const calls: any[] = [];
  return {
    calls, audits: [],
    async state(provider) { calls.push(["state", provider]); return over.state ? over.state(provider) : { available: true }; },
    async save(input) { calls.push(["save", input]); return over.save ? over.save(input) : { ok: true }; },
    async logout(id) { calls.push(["logout", id]); return over.logout ? over.logout(id) : { ok: true }; },
    async keyLeft() { return false; },
    async addressClass() { return "public"; },
  };
}

test("[lc130-p3] transport M3 rule", () => {
  assert.equal(providerKeyTransportAllowed("https://hw.test", "127.0.0.1"), true);
  assert.equal(providerKeyTransportAllowed("https://hw.test", "::1"), true);
  assert.equal(providerKeyTransportAllowed("https://hw.test", "192.168.1.5"), false, "https with non-loopback peer");
  assert.equal(providerKeyTransportAllowed("http://localhost:8080", "127.0.0.1"), true);
  assert.equal(providerKeyTransportAllowed("http://127.0.0.1:8080", "127.0.0.1"), true);
  assert.equal(providerKeyTransportAllowed("http://lan.test:8080", "127.0.0.1"), false, "http LAN origin");
  assert.equal(providerKeyTransportAllowed(undefined, "127.0.0.1"), false);
  assert.equal(providerKeyTransportAllowed("ftp://localhost", "127.0.0.1"), false);
});

test("[lc130-p3] GET state and POST pre-body checks", async () => {
  const svc = fakeKeyService({ async state(p) { return p === "ollama-cloud" ? { available: false, reason: "moved" as const } : { available: true }; } });
  const f = await start({ providerKey: svc, allowedOrigins: ["https://hw.test", "http://lan.test"] });
  // GET: no cookie 401; cookie -> state; query provider
  assert.equal((await req(f, "GET", "/api/provider-key")).status, 401);
  const cookie = cookieOf(await login(f));
  const get = async (path: string) => { f.clock.t += 1001; return req(f, "GET", path, { cookie }); };
  let r = await get("/api/provider-key");
  assert.equal(r.status, 200); assert.deepEqual(JSON.parse(r.body), { available: true });
  r = await get("/api/provider-key?provider=openai");
  assert.deepEqual(JSON.parse(r.body), { available: true });
  r = await get("/api/provider-key?provider=bad%20id!");
  assert.deepEqual(JSON.parse(r.body), { available: false, reason: "unknown_provider" });
  r = await get("/api/provider-key?provider=ollama-cloud");
  assert.deepEqual(JSON.parse(r.body), { available: false, reason: "moved" });
  // route absent when no providerKey dependency
  const f0 = await start();
  const c0 = cookieOf(await login(f0));
  assert.equal((await req(f0, "GET", "/api/provider-key", { cookie: c0 })).status, 404);
  assert.equal((await req(f0, "POST", "/api/provider-key", { cookie: c0, ...BODY_HEADERS({ provider: "openai", key: "sk-x", confirm: true }) })).status, 404);
  // POST: no cookie 401; other origin generic 403; LAN http origin transport 403
  const bh = BODY_HEADERS({ provider: "openai", key: SENTINEL, confirm: true });
  assert.equal((await req(f, "POST", "/api/provider-key", bh)).status, 401);
  assert.equal((await req(f, "POST", "/api/provider-key", { ...bh, cookie, headers: { ...bh.headers, origin: "https://evil.test" } })).status, 403);
  const lan = await req(f, "POST", "/api/provider-key", { ...bh, cookie, headers: { ...bh.headers, origin: "http://lan.test" } });
  assert.equal(lan.status, 403, "LAN http origin refused by transport");
  assert.ok(f.auditLines.some((l) => l.includes("provider_key_refused") && l.includes('"code":"transport"')));
  // content type / length / size
  r = await req(f, "POST", "/api/provider-key", { cookie, body: JSON.stringify({ provider: "openai", key: SENTINEL, confirm: true }), headers: { "content-type": "text/plain", "content-length": "90" } });
  assert.equal(r.status, 415);
  const noLen = Buffer.from(JSON.stringify({ provider: "openai", key: SENTINEL, confirm: true }));
  r = await req(f, "POST", "/api/provider-key", { cookie, body: noLen, headers: { "content-type": "application/json", "transfer-encoding": "chunked" } });
  assert.equal(r.status, 411);
  const big = JSON.stringify({ provider: "openai", key: "x".repeat(4200), confirm: true });
  r = await req(f, "POST", "/api/provider-key", { cookie, body: big, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(big)) } });
  assert.equal(r.status, 413);
  // strict body: confirm, unknown field, bad types
  for (const bad of [
    { provider: "openai", key: "sk-x", confirm: false },
    { provider: "openai", key: "sk-x" },
    { provider: "openai", key: "sk-x", confirm: true, extra: 1 },
    { provider: 5, key: "sk-x", confirm: true },
    { provider: "../openai", key: "sk-x", confirm: true },
    { provider: "openai", key: "sk-x", confirm: true, replace: false },
  ]) {
    f.clock.t += 1001;
    const h = BODY_HEADERS(bad);
    r = await req(f, "POST", "/api/provider-key", { cookie, body: h.body, headers: h.headers });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(svc.calls.filter((c) => c[0] === "save").length, 0, "bad bodies never reach save");
  const svcV = fakeKeyService();
  const fv = await start({ providerKey: svcV });
  const cv = cookieOf(await login(fv));
  for (const bad of [true, "oauth", ""] as const) {
    fv.clock.t += 1001;
    const h = BODY_HEADERS({ provider: "openai", key: SENTINEL, replace: bad, confirm: true });
    r = await req(fv, "POST", "/api/provider-key", { cookie: cv, body: h.body, headers: h.headers });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(svcV.calls.filter((c) => c[0] === "save").length, 0, "bad replace values never reach save");
  for (const replace of ["key", "subscription"] as const) {
    fv.clock.t += 1001;
    const h = BODY_HEADERS({ provider: "openai", key: SENTINEL, replace, confirm: true });
    r = await req(fv, "POST", "/api/provider-key", { cookie: cv, body: h.body, headers: h.headers });
    assert.equal(r.status, 200, replace);
    assert.deepEqual(svcV.calls.filter((c) => c[0] === "save").at(-1)![1], { provider: "openai", key: SENTINEL, replace });
  }
});

test("[lc130-p3] POST success, refusals, audit, limiter and one-at-a-time", async () => {
  const svc = fakeKeyService();
  const f = await start({ providerKey: svc });
  const cookie = cookieOf(await login(f));
  const send = async (body: unknown, c = cookie) => { const h = BODY_HEADERS(body); return req(f, "POST", "/api/provider-key", { cookie: c, body: h.body, headers: h.headers }); };
  let r = await send({ provider: "openai", key: SENTINEL, confirm: true });
  assert.equal(r.status, 200); assert.deepEqual(JSON.parse(r.body), { ok: true });
  assert.deepEqual(svc.calls.find((c) => c[0] === "save")[1], { provider: "openai", key: SENTINEL });
  assert.ok(!r.body.includes(SENTINEL));
  assert.ok(f.auditLines.some((l) => l.includes("provider_key_saved") && l.includes('"provider":"openai"') && l.includes('"address":"public"') && l.includes('"result":"ok"')));
  assert.ok(f.auditLines.every((l) => !l.includes(SENTINEL)), "no key in audit");
  // exists with existing type
  const svcExists = fakeKeyService({ async save() { return { ok: false as const, reason: "exists" as const, existing: "subscription" as const }; } });
  const f2 = await start({ providerKey: svcExists });
  const c2 = cookieOf(await login(f2));
  r = await req(f2, "POST", "/api/provider-key", { cookie: c2, ...BODY_HEADERS({ provider: "openai", key: SENTINEL, replace: "subscription", confirm: true }) });
  assert.equal(r.status, 200); assert.deepEqual(JSON.parse(r.body), { ok: false, reason: "exists", existing: "subscription" });
  assert.deepEqual(svcExists.calls.find((c) => c[0] === "save")[1], { provider: "openai", key: SENTINEL, replace: "subscription" });
  assert.ok(r.body.indexOf(SENTINEL) === -1);
  // limiter: own budget (2/sec, 10/min); three rapid requests from one login -> 429
  f2.clock.t += 1;
  for (let i = 0; i < 2; i++) await req(f2, "POST", "/api/provider-key", { cookie: c2, ...BODY_HEADERS({ provider: "openai", key: "sk-x", confirm: true }) });
  r = await req(f2, "POST", "/api/provider-key", { cookie: c2, ...BODY_HEADERS({ provider: "openai", key: "sk-x", confirm: true }) });
  assert.equal(r.status, 429); assert.equal(r.headers["retry-after"], "60");
  // busy: one at a time (two logins so limiter is separate)
  let release!: () => void;
  const hold = new Promise<void>((res) => { release = res; });
  const svcHold = fakeKeyService({ async save() { await hold; return { ok: true as const }; } });
  const f3 = await start({ providerKey: svcHold });
  const ca = cookieOf(await login(f3)); const cb = cookieOf(await login(f3));
  const first = req(f3, "POST", "/api/provider-key", { cookie: ca, ...BODY_HEADERS({ provider: "openai", key: "sk-x", confirm: true }) });
  await until(() => svcHold.calls.length === 1, "first save entered");
  const second = await req(f3, "POST", "/api/provider-key", { cookie: cb, ...BODY_HEADERS({ provider: "openai", key: "sk-x", confirm: true }) });
  assert.equal(second.status, 503); assert.equal(second.headers["retry-after"], "5");
  release();
  const done = await first;
  assert.equal(done.status, 200);
  // slot released: a later request from another login works
  const cc = cookieOf(await login(f3));
  assert.equal((await req(f3, "POST", "/api/provider-key", { cookie: cc, ...BODY_HEADERS({ provider: "openai", key: "sk-x", confirm: true }) })).status, 200);
});


test("[lc130-s4b] P2-3: GET shares the provider-key limiter", async () => {
  const svc = fakeKeyService();
  const f = await start({ providerKey: svc });
  const cookie = cookieOf(await login(f));
  assert.equal((await req(f, "GET", "/api/provider-key", { cookie })).status, 200);
  assert.equal((await req(f, "GET", "/api/provider-key", { cookie })).status, 200);
  const r = await req(f, "GET", "/api/provider-key", { cookie });
  assert.equal(r.status, 429);
  assert.equal(r.headers["retry-after"], "60");
  assert.equal(svc.calls.filter((c) => c[0] === "state").length, 2, "a limited GET never starts a state check");
  f.clock.t += 1001;
  assert.equal((await req(f, "GET", "/api/provider-key", { cookie })).status, 200);
  assert.equal(svc.calls.filter((c) => c[0] === "state").length, 3);
});

test("[lc130-s4b] P2-4: refused POSTs without a login share one audit line per reason per second", async () => {
  const svc = fakeKeyService();
  const f = await start({ providerKey: svc });
  const body = BODY_HEADERS({ provider: "openai", key: SENTINEL, confirm: true });
  for (let i = 0; i < 5; i++) assert.equal((await req(f, "POST", "/api/provider-key", body)).status, 401);
  const refused = f.auditLines.filter((l) => l.includes("provider_key_refused"));
  assert.equal(refused.length, 1, "five anonymous refusals in one second write one audit line");
  assert.ok(refused[0]!.includes('"code":"unauthorized"'));
  assert.ok(!refused[0]!.includes(SENTINEL));
  f.clock.t += 1001;
  assert.equal((await req(f, "POST", "/api/provider-key", body)).status, 401);
  assert.equal(f.auditLines.filter((l) => l.includes("provider_key_refused")).length, 2);
});
