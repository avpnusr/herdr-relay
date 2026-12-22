// lc68-T3 secret tests (RF1 / RF3 / RF4): TLS refusal before any read, the exact request, the
// body cap, and no secret in any log line or state. Fake auth files in temp dirs only.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPENAI_USAGE_URL, createOpenAiPoller, type OpenAiPoller } from "./openaipoll.ts";
import type { OpenAiReading } from "../shared/openaiusage.ts";
import type { OpenAiPollState } from "../shared/usage.ts";

const FAKE_ACCESS = "FAKE-ACCESS-do-not-use-0123456789-abcdef";
const CANARY_ACCOUNT = "acct_CANARY_ACCOUNT_DO_NOT_USE_0006";
const CANARY_RADIUS = "CANARY-RADIUS-DO-NOT-USE-0001-abcdef";
const CANARY_OLLAMA = "CANARY-OLLAMA-DO-NOT-USE-0002-abcdef";
const CANARY_OPENAI = "CANARY-OPENAI-DO-NOT-USE-0003-abcdef";
const CANARY_REFRESH = "CANARY-REFRESH-DO-NOT-USE-0004-abcdef";
const CANARIES = [FAKE_ACCESS, CANARY_ACCOUNT, CANARY_RADIUS, CANARY_OLLAMA, CANARY_OPENAI, CANARY_REFRESH];
const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const S = 1000;
const MIN = 60 * S;

const AUTH = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    radius: { type: "api_key", key: CANARY_RADIUS },
    "ollama-cloud": { type: "api_key", key: CANARY_OLLAMA },
    openai: { type: "api_key", key: CANARY_OPENAI },
    "openai-codex": { type: "oauth", access: FAKE_ACCESS, refresh: CANARY_REFRESH, accountId: CANARY_ACCOUNT, expires: T0 + 30 * 86_400_000, ...over },
  });
const GOOD = {
  plan_type: "plus",
  rate_limit: {
    allowed: true, limit_reached: false,
    primary_window: { used_percent: 37, limit_window_seconds: 18000, reset_after_seconds: 3600, reset_at: Math.floor(T0 / 1000) + 3600 },
    secondary_window: null,
  },
};
const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(typeof v === "string" ? v : JSON.stringify(v), { status, headers });
const bare = (status: number, headers: Record<string, string> = {}): Response => new Response(null, { status, headers });

interface Call { url: string; init: any; at: number }
interface Line { event: string; fields: Record<string, string | number> }

function make(o: { handler: (i: number) => Response | Promise<Response>; auth?: string | null }) {
  const dir = tmpDir("hw-ops-");
  const authFile = join(dir, "auth.json");
  if (o.auth !== null) {
    writeFileSync(authFile, o.auth ?? AUTH());
    chmodSync(authFile, 0o600);
  }
  const clock = { t: T0 };
  const calls: Call[] = [];
  const lines: Line[] = [];
  const states: { state: OpenAiPollState; at: number }[] = [];
  const readings: { r: OpenAiReading; at: number }[] = [];
  const fetchFn = (async (url: string, init: any): Promise<Response> => {
    calls.push({ url: String(url), init, at: clock.t });
    return o.handler(calls.length - 1);
  }) as unknown as typeof fetch;
  const poller: OpenAiPoller = createOpenAiPoller({
    authFile,
    log: (event, fields) => { lines.push({ event, fields }); },
    onState: (state, at) => { states.push({ state, at }); },
    onReading: (r) => { readings.push({ r, at: clock.t }); },
    now: () => clock.t,
    random: () => 0,
    fetchFn,
  });
  return {
    authFile, clock, calls, lines, states, readings, poller,
    async run(ms: number, step = S): Promise<void> {
      for (let e = 0; e < ms; e += step) { clock.t += step; await poller.tick(); }
    },
  };
}

test("NODE_TLS_REJECT_UNAUTHORIZED=0: no auth read, no request, one fixed log line", async () => {
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    for (const auth of [AUTH(), null]) {
      const h = make({ auth, handler: () => json(GOOD) });
      await h.run(MIN);
      assert.equal(h.calls.length, 0, "no request with TLS verification off");
      assert.equal(h.states.at(-1)!.state, "unavailable");
      assert.equal(h.readings.length, 0);
      assert.equal(h.lines.filter((l) => l.event === "openai_poll_failed").length, 1, "exactly one");
      assert.deepEqual(h.lines.filter((l) => l.event === "openai_poll_failed").map((l) => l.fields), [{ reason: "tls-verification-disabled" }]);
      assert.equal(h.lines.filter((l) => l.event === "openai_auth_unusable").length, 0, "the auth reader was NOT reached (even with a missing file)");
    }
  } finally {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
  }
});

test("the request: exact host and headers, redirect refused, oversize body -> unavailable", async () => {
  assert.equal(OPENAI_USAGE_URL, "https://chatgpt.com/backend-api/wham/usage");
  const h = make({ handler: () => json(GOOD) });
  await h.run(30 * S);
  assert.equal(h.calls.length, 1);
  const c = h.calls[0]!;
  assert.equal(c.url, OPENAI_USAGE_URL);
  assert.equal(c.init.redirect, "error");
  assert.equal(c.init.method, undefined);
  assert.deepEqual(c.init.headers, {
    authorization: `Bearer ${FAKE_ACCESS}`,
    "chatgpt-account-id": CANARY_ACCOUNT,
    accept: "application/json",
    "user-agent": "herdr-webui usage-poll",
  });
  // a redirect-like rejection from the fetch: fixed unavailable, nothing leaks
  const redirect = make({ handler: () => { throw new TypeError(`redirect refused ${FAKE_ACCESS}`); } });
  await redirect.run(30 * S);
  assert.equal(redirect.states.at(-1)!.state, "unavailable");
  assert.deepEqual(redirect.lines.filter((l) => l.event === "openai_poll_failed").map((l) => l.fields), [{ reason: "network" }]);
  // a body over the 64 KiB cap -> unavailable, no reading
  const big = make({ handler: () => json("x".repeat(64 * 1024 + 1)) });
  await big.run(30 * S);
  assert.equal(big.states.at(-1)!.state, "unavailable");
  assert.equal(big.readings.length, 0);
  assert.deepEqual(big.lines.filter((l) => l.event === "openai_poll_failed").map((l) => l.fields), [{ reason: "bad_body" }]);
});

test("no secret in any log line, state or reading across every outcome; log keys only state/status/reason", async () => {
  const pollN = { n: 0 };
  const h = make({
    handler: () => {
      pollN.n++;
      if (pollN.n === 1) return bare(401);
      if (pollN.n === 2) throw new Error(`boom ${FAKE_ACCESS} ${CANARY_REFRESH}`);
      if (pollN.n === 3) return json(`{"error":"${FAKE_ACCESS}","rate_limit":"${CANARY_ACCOUNT}"}`, 500);
      if (pollN.n === 4) return json(`{"echo":"${FAKE_ACCESS}","rate_limit":{"echo":"${CANARY_ACCOUNT}"}}`);
      return json(`{"echo":"${FAKE_ACCESS} ${CANARY_REFRESH} ${CANARY_RADIUS} ${CANARY_OLLAMA} ${CANARY_OPENAI}","rate_limit":{"echo":"${CANARY_ACCOUNT}"}}`);
    },
  });
  await h.run(3000 * S, S); // 401 + pause 30 min, then network, 500, bad body, garbage
  assert.ok(h.lines.length > 0, "lines were collected");
  const dump = JSON.stringify({ lines: h.lines, states: h.states, readings: h.readings });
  for (const canary of CANARIES) assert.ok(!dump.includes(canary), `leaked ${canary.slice(0, 14)}`);
  for (const l of h.lines) for (const k of Object.keys(l.fields)) assert.ok(["state", "status", "reason"].includes(k), `log key ${k}`);
});

test("source pins: no catch binding, no console, no writeFile, no process.env, one host constant", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("./openaipoll.ts", import.meta.url), "utf8");
  assert.ok(!/catch\s*\(/.test(src), "no catch binding: an error object can quote the token");
  assert.ok(!/console/.test(src), "no console");
  assert.ok(!/writeFile/.test(src), "nothing written");
  assert.ok(!/process\.env/.test(src), "TLS check lives in boundedfetch.ts");
  assert.equal(src.split("https://chatgpt.com").length - 1, 1, "the host is hard-coded once");
  assert.ok(!/from "\.\/config/.test(src), "the url seam never reads config");
});
