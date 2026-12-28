// [w99197bf0-f1] The unlock screen's HTTP side, with a fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claim, confirm, gateInfo, loginWithToken } from "./gate.ts";
import { probeAuth } from "../auth.ts";

const CODE = "ABCDE-FGHIJ-KLMNO-PQRST";
const TOKEN = "a".repeat(43);
type Call = { url: string; init?: RequestInit };
const fake = (answers: (Response | Error)[], calls: Call[] = []) => (async (url: string, init?: RequestInit) => {
  calls.push({ url, ...(init ? { init } : {}) });
  const a = answers.length > 1 ? answers.shift()! : answers[0]!;
  if (a instanceof Error) throw a;
  return a.clone();
}) as unknown as typeof fetch;
const json = (status: number, body?: unknown, headers: Record<string, string> = {}) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers });

test("claim: the code goes in a JSON body, never in the URL; the token comes back", async () => {
  const calls: Call[] = [];
  assert.deepEqual(await claim(CODE, fake([json(200, { token: TOKEN })], calls)), { ok: true, token: TOKEN });
  assert.equal(calls[0]!.url, "/api/setup/claim");
  assert.equal(calls[0]!.init!.method, "POST");
  assert.equal((calls[0]!.init!.headers as Record<string, string>)["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(String(calls[0]!.init!.body)), { code: CODE });
});

test("claim: refused, rate limited with the wait, unreachable, and a body that is not a token", async () => {
  assert.deepEqual(await claim(CODE, fake([json(401)])), { ok: false, why: "refused" });
  assert.deepEqual(await claim(CODE, fake([json(429, undefined, { "Retry-After": "42" })])), { ok: false, why: "limit", wait: 42 });
  assert.deepEqual(await claim(CODE, fake([json(429, undefined, { "Retry-After": "soon" })])), { ok: false, why: "limit" });
  assert.deepEqual(await claim(CODE, fake([new Error("down")])), { ok: false, why: "unreached" });
  for (const s of [403, 421]) assert.deepEqual(await claim(CODE, fake([json(s)])), { ok: false, why: "address" }, "a wrong address is not a wrong code");
  assert.deepEqual(await confirm(CODE, TOKEN, fake([json(403)])), { ok: false, why: "address" });
  assert.deepEqual(await claim(CODE, fake([json(200, { token: "<b>" })])), { ok: false, why: "unreached" });
});

test("confirm: ok, a token already there, refused, limited, unreachable", async () => {
  const calls: Call[] = [];
  assert.deepEqual(await confirm(CODE, TOKEN, fake([json(200, { ok: true })], calls)), { ok: true });
  assert.deepEqual([calls[0]!.url, JSON.parse(String(calls[0]!.init!.body))], ["/api/setup/confirm", { code: CODE, token: TOKEN }]);
  for (const [status, want] of [[409, "exists"], [401, "refused"], [429, "limit"], [500, "unreached"]] as const) {
    assert.deepEqual(await confirm(CODE, TOKEN, fake([json(status)])), { ok: false, why: want }, String(status));
  }
  assert.deepEqual(await confirm(CODE, TOKEN, fake([new Error("down")])), { ok: false, why: "unreached" });
  assert.deepEqual(await confirm(CODE, TOKEN, fake([json(429, undefined, { "Retry-After": "600" })])), { ok: false, why: "limit", wait: 600 }, "rev1-4");
});

test("loginWithToken: waits out the swap (503, 404), stops at a refusal and gives up in the end", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  const calls: Call[] = [];
  assert.equal(await loginWithToken(TOKEN, fake([json(503), json(404), json(200)], calls), sleep), "ok");
  assert.equal(waits.length, 2);
  assert.deepEqual([calls[0]!.url, JSON.parse(String(calls[0]!.init!.body))], ["/api/login", { token: TOKEN }]);
  calls.length = 0;
  assert.equal(await loginWithToken(TOKEN, fake([json(401)], calls), sleep), "refused");
  assert.equal(calls.length, 1);
  calls.length = 0;
  assert.equal(await loginWithToken(TOKEN, fake([json(503)], calls), sleep), "unreached");
  assert.ok(calls.length >= 10 && calls.length <= 60, String(calls.length));
});

test("loginWithToken: after a connection error the token is not sent again (the port may be another process's by then)", async () => {
  const calls: Call[] = [];
  assert.equal(await loginWithToken(TOKEN, fake([json(503), new Error("x"), json(200)], calls), async () => {}), "unreached");
  assert.equal(calls.length, 2);
});

test("gateInfo: gate, normal server (404), anything else is unknown", async () => {
  assert.deepEqual(await gateInfo(fake([json(200, { mode: "gate", expired: true })])), { expired: true });
  assert.equal(await gateInfo(fake([json(404)])), "normal");
  for (const a of [json(503), json(200, { mode: "other" }), new Error("x")]) assert.equal(await gateInfo(fake([a])), "unknown");
});

test("probeAuth: only a 404 from /api/me asks for the gate; a normal server sees no extra request", async () => {
  const calls: Call[] = [];
  assert.deepEqual(await probeAuth(fake([json(404), json(200, { mode: "gate", expired: false })], calls)), { state: "gate", expired: false });
  assert.deepEqual(calls.map((c) => c.url), ["/api/me", "/api/setup"]);
  for (const [status, state] of [[401, "denied"], [200, "authed"], [502, "unknown"], [503, "unknown"]] as const) {
    calls.length = 0;
    assert.equal((await probeAuth(fake([json(status, { browsers: 1 })], calls))).state, state);
    assert.equal(calls.length, 1, String(status));
  }
  assert.equal((await probeAuth(fake([json(404)]))).state, "unknown");
});
