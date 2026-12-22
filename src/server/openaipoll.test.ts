// Tests of the OpenAI usage poller (lc68-T3): fake clock, fake fetch, fake auth file in temp dirs.
// The real ~/.pi/agent/auth.json is NEVER read and chatgpt.com is NEVER called.
import { tmpDir } from "./testtmp.ts";
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPENAI_USAGE_URL, createOpenAiPoller, type OpenAiPoller } from "./openaipoll.ts";
import { backoffMs, PAUSE_MS } from "./claudepoll.ts";
import type { OpenAiReading } from "../shared/openaiusage.ts";
import type { OpenAiPollState } from "../shared/usage.ts";

const FAKE_ACCESS = "FAKE-ACCESS-do-not-use-0123456789";
const FAKE_ACCOUNT = "acct_FAKE_do_not_use_0001";
const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const authJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ "openai-codex": { type: "oauth", access: FAKE_ACCESS, accountId: FAKE_ACCOUNT, expires: T0 + 30 * DAY, ...over } });
const goodBody = (): Record<string, unknown> => ({
  plan_type: "plus",
  rate_limit: {
    allowed: true, limit_reached: false,
    primary_window: { used_percent: 37, limit_window_seconds: 18000, reset_after_seconds: 3600, reset_at: Math.floor(T0 / 1000) + 3600 },
    secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_after_seconds: 86400, reset_at: Math.floor(T0 / 1000) + 200_000 },
  },
});
const EXPECTED_WINDOWS = [
  { seconds: 18000, usedPercent: 37, resetsAt: (Math.floor(T0 / 1000) + 3600) * 1000 },
  { seconds: 604800, usedPercent: 12, resetsAt: (Math.floor(T0 / 1000) + 200_000) * 1000 },
];
const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(typeof v === "string" ? v : JSON.stringify(v), { status, headers });
const bare = (status: number, headers: Record<string, string> = {}): Response => new Response(null, { status, headers });

interface Call { url: string; init: any; at: number }
type Handler = (i: number, call: Call) => Response | Promise<Response>;
interface Line { event: string; fields: Record<string, string | number> }
interface Opts {
  handler: Handler; random?: () => number;
  auth?: string | null; // undefined = valid authJson(); null = no file
  mode?: number; onState?: (s: OpenAiPollState) => void; url?: string;
}

function make(o: Opts) {
  const authFile = join(tmpDir("hw-op-"), "auth.json");
  const clock = { t: T0 };
  const calls: Call[] = [];
  const lines: Line[] = [];
  const states: { state: OpenAiPollState; at: number }[] = [];
  const readings: { r: OpenAiReading; at: number }[] = [];
  const putAuth = (text: string, mode = 0o600): void => { writeFileSync(authFile, text); chmodSync(authFile, mode); };
  if (o.auth !== null) putAuth(o.auth ?? authJson(), o.mode ?? 0o600);
  const fetchFn = (async (url: string, init: any): Promise<Response> => {
    const call: Call = { url: String(url), init, at: clock.t };
    calls.push(call);
    return o.handler(calls.length - 1, call);
  }) as unknown as typeof fetch;
  const h = {
    authFile, clock, calls, lines, states, readings, putAuth,
    poller: undefined as unknown as OpenAiPoller,
    async run(ms: number, step = S): Promise<void> {
      for (let e = 0; e < ms; e += step) { clock.t += step; await h.poller.tick(); }
    },
    async waitCall(maxMs: number, step = S): Promise<void> {
      const n = calls.length;
      let e = 0;
      while (calls.length === n) { assert.ok(e < maxMs, `no call within ${maxMs} ms`); clock.t += step; e += step; await h.poller.tick(); }
    },
  };
  h.poller = createOpenAiPoller({
    authFile, now: () => clock.t, random: o.random ?? (() => 0),
    log: (event, fields) => { lines.push({ event, fields }); },
    onState: (state, at) => { states.push({ state, at }); o.onState?.(state); },
    onReading: (r) => { readings.push({ r, at: clock.t }); },
    ...(o.url !== undefined ? { url: o.url } : {}),
    fetchFn,
  });
  return h;
}

test("first poll 5..30 s after the first tick; one GET with the exact headers, URL and honest UA", async () => {
  const h = make({ handler: () => json(goodBody()), random: () => 0 });
  await h.poller.tick();
  assert.equal(h.calls.length, 0, "never at the first tick");
  h.clock.t = T0 + 4_999; await h.poller.tick();
  assert.equal(h.calls.length, 0, "not before +5 s");
  h.clock.t = T0 + 5_000; await h.poller.tick();
  assert.equal(h.calls.length, 1, "exactly ONE GET per attempt");
  const c = h.calls[0]!;
  assert.equal(OPENAI_USAGE_URL, "https://chatgpt.com/backend-api/wham/usage");
  assert.equal(c.url, OPENAI_USAGE_URL);
  assert.equal(c.init.redirect, "error");
  assert.equal(c.init.method, undefined, "only GET");
  assert.equal(c.init.headers.authorization, `Bearer ${FAKE_ACCESS}`);
  assert.equal(c.init.headers["chatgpt-account-id"], FAKE_ACCOUNT);
  assert.equal(c.init.headers.accept, "application/json");
  assert.equal(c.init.headers["user-agent"], "herdr-webui usage-poll");
  assert.deepEqual(h.states, [{ state: "ok", at: h.clock.t }]);
  assert.deepEqual(h.readings.map((x) => x.r), [{ checkedAt: h.clock.t, windows: EXPECTED_WINDOWS, plan: "plus" }]);
  assert.deepEqual(h.lines.filter((l) => l.event === "openai_poll_state").map((l) => l.fields), [{ state: "ok" }]);
  const late = make({ handler: () => json(goodBody()), random: () => 0.999999, url: "http://127.0.0.1:1/usage" });
  await late.poller.tick();
  late.clock.t = T0 + 29_998; await late.poller.tick();
  assert.equal(late.calls.length, 0, "still not due");
  late.clock.t = T0 + 30_000; await late.poller.tick();
  assert.equal(late.calls.length, 1, "the first poll at +30 s (random ~1)");
  assert.equal(late.calls[0]!.url, "http://127.0.0.1:1/usage", "the url seam decides the origin");
});
test("regular cadence 5 min +-10 % jitter", async () => {
  const h = make({ handler: () => json(goodBody()), random: () => 0.5 });
  await h.run(30 * S);
  assert.equal(h.calls.length, 1);
  for (let k = 0; k < 3; k++) {
    const before: number = h.calls.length;
    const start: number = h.clock.t;
    while (h.calls.length === before) { h.clock.t += S; await h.poller.tick(); }
    const gap = h.clock.t - start;
    assert.ok(gap >= 270_000 && gap <= 331_000, `regular gap ${gap} (270..331 s)`);
  }
  const fast = make({ handler: () => json(goodBody()), random: () => 0 });
  await fast.poller.tick();
  fast.clock.t = T0 + 5_000; await fast.poller.tick();
  await fast.waitCall(HOUR);
  assert.equal(fast.calls[1]!.at - fast.calls[0]!.at, 270_000, "the 0-draw cadence is 270 s");
});
test("401 is unauthorized and pauses 30 min, 2 h, 6 h, 6 h; a good poll resets the escalation", async () => {
  const h = make({ handler: () => bare(401), random: () => 0 });
  await h.waitCall(MIN);
  assert.equal(h.states.at(-1)!.state, "unauthorized");
  const pauses = [30 * MIN, 2 * HOUR, 6 * HOUR, 6 * HOUR];
  assert.deepEqual(PAUSE_MS, pauses.slice(0, 3));
  for (let k = 0; k < 4; k++) {
    const n = h.calls.length;
    await h.run(pauses[k]! - MIN, MIN);
    assert.equal(h.calls.length, n, `paused one minute before pause ${k + 1} ends`);
    await h.run(MIN, MIN);
    assert.equal(h.calls.length, n + 1, `one request after ${pauses[k]! / MIN} min`);
    assert.equal(h.calls.at(-1)!.at - h.calls[n - 1]!.at, pauses[k], `gap ${k + 1}`);
    assert.equal(h.states.at(-1)!.state, "unauthorized", "every outcome calls onState");
  }
  let pollN = 0;
  const g = make({ random: () => 0, handler: () => (++pollN === 1 || pollN === 3 ? bare(401) : json(goodBody())) });
  await g.run(30 * S);
  assert.equal(g.calls.length, 1);
  await g.run(1800 * S, S);
  assert.equal(g.calls.length, 2, "poll 2 exactly 30 min after poll 1");
  assert.equal(g.states.at(-1)!.state, "ok");
  await g.run(270 * S, S);
  assert.equal(g.states.at(-1)!.state, "unauthorized", "poll 3 one cadence later, not after a 2 h pause");
  const n = g.calls.length;
  await g.run(29 * MIN, MIN);
  assert.equal(g.calls.length, n, "the pause after the reset 401 is 30 min again");
});
test("403 is unavailable with the ordinary back-off, NOT an auth pause", async () => {
  let pollN = 0;
  const h = make({ random: () => 0, handler: () => (++pollN <= 2 ? bare(403) : json(goodBody())) });
  await h.run(30 * S);
  assert.equal(h.calls.length, 1);
  assert.equal(h.states.at(-1)!.state, "unavailable", "403 is not unauthorized");
  await h.run(270 * S, S);
  assert.equal(h.calls.length, 2, "one cadence away, not a 30 min pause");
  assert.equal(h.calls[1]!.at - h.calls[0]!.at, 270_000);
  assert.equal(h.states.at(-1)!.state, "unavailable");
  await h.run(270 * S, S);
  assert.equal(h.states.at(-1)!.state, "ok", "a good poll after two 403s");
});
test("429 honours a capped Retry-After; 500 back-off is max(cadence, backoffMs(n))", async () => {
  const retry = async (header: string | undefined, expectS: number): Promise<void> => {
    const g = make({ random: () => 0, handler: (i) => (i === 0 ? bare(429, header !== undefined ? { "retry-after": header } : {}) : bare(500)) });
    await g.waitCall(HOUR);
    assert.equal(g.states.at(-1)!.state, "rate_limited");
    while (g.calls.length < 2) { g.clock.t += S; await g.poller.tick(); }
    assert.equal((g.calls[1]!.at - g.calls[0]!.at) / 1000, expectS, `retry-after ${header}`);
  };
  await retry("9999", 600); // capped at 600 s
  await retry("400", 400);
  await retry("120", 270); // the cadence dominates
  await retry("abc", 270);
  await retry(undefined, 270); // 429 alone: backoffMs(1) = 60 s, hidden by the cadence
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map(backoffMs), [60, 120, 240, 480, 960, 1800, 1800, 1800].map((x) => x * 1000));
  const h = make({ handler: () => bare(500), random: () => 0 });
  while (h.calls.length < 8) await h.run(S);
  const gaps = h.calls.slice(1).map((c, i) => (c.at - h.calls[i]!.at) / 1000);
  assert.deepEqual(gaps, [270, 270, 270, 480, 960, 1800, 1800]);
  assert.equal(h.states.at(-1)!.state, "unavailable", "500 is unavailable, not rate_limited");
});
test("a 200 with garbage JSON or {} is bad_body -> unavailable, no onReading; network -> back-off", async () => {
  for (const body of ["<html>", "{}", JSON.stringify({ rate_limit: [] })]) {
    const h = make({ handler: () => json(body), random: () => 0 });
    await h.run(30 * S);
    assert.equal(h.states.at(-1)!.state, "unavailable", body.slice(0, 12));
    assert.equal(h.readings.length, 0, "onReading is only called with a parsed 200");
    assert.deepEqual(h.lines.filter((l) => l.event === "openai_poll_failed").map((l) => l.fields), [{ reason: "bad_body" }]);
  }
  const net = make({ handler: () => { throw new TypeError("fetch failed"); }, random: () => 0 });
  await net.run(30 * S);
  assert.equal(net.states.at(-1)!.state, "unavailable");
  assert.deepEqual(net.lines.filter((l) => l.event === "openai_poll_failed").map((l) => l.fields), [{ reason: "network" }]);
  assert.equal(net.readings.length, 0);
});
test("auth failures: expired -> token_expired; missing/unsafe/no_entry/unparsable -> no_credentials; no request, logged once", async () => {
  const expired = make({ handler: () => json(goodBody()), auth: authJson({ expires: T0 - 1_000 }) });
  await expired.run(MIN);
  assert.equal(expired.calls.length, 0, "no request with an expired token");
  assert.equal(expired.states.at(-1)!.state, "token_expired");
  assert.deepEqual(expired.lines.filter((l) => l.event === "openai_auth_unusable").map((l) => l.fields), [{ reason: "expired" }]);
  const rows: Array<[string, Opts, string]> = [
    ["missing", { handler: () => json(goodBody()), auth: null }, "missing"],
    ["unsafe", { handler: () => json(goodBody()), mode: 0o644 }, "unsafe"],
    ["no_entry", { handler: () => json(goodBody()), auth: JSON.stringify({ radius: { type: "api_key", key: "FAKE" } }) }, "no_entry"],
    ["unparsable", { handler: () => json(goodBody()), auth: "not json" }, "unparsable"],
  ];
  for (const [label, opts, reason] of rows) {
    const h = make({ random: () => 0, ...opts });
    await h.run(600 * S); // several polls
    assert.equal(h.calls.length, 0, `${label}: no request`);
    assert.equal(h.states.at(-1)!.state, "no_credentials", label);
    assert.equal(h.readings.length, 0);
    assert.deepEqual(h.lines.filter((l) => l.event === "openai_auth_unusable").map((l) => l.fields), [{ reason }], `${label}: logged once per reason`);
  }
});
test("early re-poll after token_expired/no_credentials when the auth file changes; the floor still applies", async () => {
  const h = make({ random: () => 0, auth: authJson({ expires: T0 - 1_000 }), handler: () => json(goodBody()) });
  await h.poller.tick(); // T0: schedule the first poll at T0 + 5 s
  h.clock.t = T0 + 5_000; await h.poller.tick();
  assert.equal(h.states.at(-1)!.state, "token_expired");
  assert.equal(h.calls.length, 0);
  h.clock.t = T0 + 36_000; await h.poller.tick();
  assert.equal(h.calls.length, 0, "untouched file: still waiting the 5 min cadence");
  h.putAuth(authJson({ expires: T0 + 30 * DAY, accountId: `${FAKE_ACCOUNT}-longer` })); // new size: signature changes
  h.clock.t = T0 + 37_000; // floor (until +35 s) is over
  await h.poller.tick();
  assert.equal(h.calls.length, 1, "the rewrite ends the wait early");
  assert.equal(h.states.at(-1)!.state, "ok");
  const m = make({ random: () => 0, auth: null, handler: () => json(goodBody()) });
  await m.poller.tick();
  m.clock.t = T0 + 5_000; await m.poller.tick();
  assert.equal(m.states.at(-1)!.state, "no_credentials");
  m.putAuth(authJson()); // the file appears
  m.clock.t = T0 + 10_000; await m.poller.tick();
  assert.equal(m.calls.length, 0, "the 30 s floor still holds");
  m.clock.t = T0 + 35_000; await m.poller.tick();
  assert.equal(m.calls.length, 1, "polled as soon as the floor allows");
  assert.equal(m.states.at(-1)!.state, "ok");
});
test("a throwing onState/onReading never wedges; one poll in flight; state changes logged once; start/stop", async () => {
  const g = make({ handler: () => json(goodBody()), random: () => 0, onState: () => { throw new Error("subscriber broke"); } });
  await g.run(500 * S);
  assert.equal(g.calls.length, 2, "the second poll still happened");
  assert.equal(g.readings.length, 2);
  assert.deepEqual(g.lines.filter((l) => l.event === "openai_poll_state").map((l) => l.fields), [{ state: "ok" }], "one line per CHANGE");
  let release!: (r: Response) => void;
  const h = make({ handler: () => new Promise<Response>((res) => { release = res; }), random: () => 0 });
  let startTick: Promise<void> | undefined;
  for (let i = 0; i < 60; i++) {
    h.clock.t += S;
    const p = h.poller.tick();
    if (h.calls.length === 1 && startTick === undefined) startTick = p;
  }
  assert.equal(h.calls.length, 1, "no second request while one poll is in flight");
  release(json(goodBody()));
  await startTick;
  assert.equal(h.calls.length, 1, "one GET per attempt");
  assert.equal(h.readings.length, 1);
  for (const l of [...g.lines, ...h.lines]) for (const k of Object.keys(l.fields)) assert.ok(["state", "status", "reason"].includes(k), `log key ${k}`);
  const spy = mock.method(globalThis, "setInterval");
  try {
    const idle = make({ handler: () => json(goodBody()) });
    idle.poller.start(); idle.poller.start();
    assert.equal(spy.mock.callCount(), 1, "the second start() adds no timer");
    idle.poller.stop(); idle.poller.stop();
  } finally { spy.mock.restore(); }
});
