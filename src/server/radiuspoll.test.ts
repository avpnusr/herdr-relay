// Tests of the Radius usage poller. Everything runs with a fake clock, a fake fetch and
// files in temp dirs: the real key file is NEVER read and radius.pi.dev is NEVER called.
// The key in every fixture is the FAKE value below. Scripted times are exact: the poller
// is driven by tick(), the clock only moves when a test moves it.
import { tmpDir } from "./testtmp.ts";
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RADIUS_BASE_URL, createRadiusPoller, type RadiusPoller } from "./radiuspoll.ts";
import type { RadiusPollState } from "../shared/usage.ts";

const FAKE_KEY = "FAKE-RADIUS-KEY-do-not-use-0123456789";
const T0 = Date.UTC(2026, 11, 12, 12, 0, 0);
const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-rp-");
  dirs.push(d);
  return d;
};
const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(typeof v === "string" ? v : JSON.stringify(v), { status, headers });
const bare = (status: number, headers: Record<string, string> = {}): Response => new Response(null, { status, headers });

// the three bodies (the fixture's redacted shapes, plain fake ids)
const CTX = { ok: true, actor: { principal_id: "usr_FAKE", principal_kind: "user" }, organization: { id: "org_FAKE" }, scopes: ["gateway"] };
const MEMBERSHIP = (periodEndMs: number): unknown => ({
  ok: true, currency: "USD", plan_overflow_enabled: false,
  tiers: [{ id: "tier_3", label: "Heavy", monthly_price: 95, monthly_allowance: 114, model_ids: ["claude-opus-5-5", "glm-5.3", "glm-5.3-flash"], purchasable: true }],
  membership: { id: "org_FAKE", status: "active", current_period_start: new Date(T0 - 30 * 86_400_000).toISOString(), current_period_end: new Date(periodEndMs).toISOString(), cancel_at_period_end: false },
  seats: [{ principal_id: "usr_FAKE", tier: "tier_3", pending_tier: null, cancel_at_period_end: false, allowance: 114, used: 0 }],
  capabilities: { manage: true },
});
const BALANCE = { ok: true, currency: "USD", balance: { credit_balance: 0, reserved: 0, available: 0, updated_at: new Date(T0).toISOString() } };
const PERIOD_END = T0 + 20 * 86_400_000;

interface Call { url: string; init: any; at: number }
type Handler = (i: number, call: Call) => Response | Promise<Response>;
interface Line { event: string; fields: Record<string, string | number> }

/** the scripted good answer, keyed by the request PATH (never by the call index: a failed poll stops early and shifts every index) */
const goodHandler: Handler = (_i, c) => {
  const p = new URL(c.url).pathname;
  return p === "/v1/context" ? json(CTX) : p.endsWith("/billing/membership") ? json(MEMBERSHIP(PERIOD_END)) : json(BALANCE);
};

interface Opts {
  handler: Handler;
  random?: () => number;
  near?: () => boolean;
  keyMode?: number; // 0o600 by default
  noKey?: boolean;
  onState?: (s: RadiusPollState) => void;
  onWritten?: () => void;
  url?: string;
}

function make(o: Opts) {
  const dir = tmp();
  const keyFile = join(dir, "radius.key");
  const radiusFile = join(dir, "radius-usage.json");
  const clock = { t: T0 };
  const calls: Call[] = [];
  const lines: Line[] = [];
  const states: { state: RadiusPollState; at: number }[] = [];
  const h = {
    dir, keyFile, radiusFile, clock, calls, lines, states,
    written: 0,
    poller: undefined as unknown as RadiusPoller,
    /** advance the fake clock by `ms` in `step` ticks, awaiting every tick */
    async run(ms: number, step = S): Promise<void> {
      for (let e = 0; e < ms; e += step) {
        clock.t += step;
        await h.poller.tick();
      }
    },
    /** advance until one more call exists; returns the elapsed ms (asserts a bound) */
    async waitCall(maxMs: number, step = S): Promise<number> {
      const n = calls.length;
      let e = 0;
      while (calls.length === n) {
        assert.ok(e < maxMs, `no call within ${maxMs} ms (still ${calls.length})`);
        clock.t += step;
        e += step;
        await h.poller.tick();
      }
      return e;
    },
  };
  if (!o.noKey) {
    writeFileSync(keyFile, `${FAKE_KEY}\n`);
    chmodSync(keyFile, o.keyMode ?? 0o600); // exact, umask-proof
  }
  const fetchFn = (async (url: string, init: any): Promise<Response> => {
    const call: Call = { url: String(url), init, at: clock.t };
    calls.push(call);
    return o.handler(calls.length - 1, call);
  }) as unknown as typeof fetch;
  h.poller = createRadiusPoller({
    keyFile,
    radiusFile,
    log: (event, fields) => { lines.push({ event, fields }); },
    onState: (state, at) => { states.push({ state, at }); o.onState?.(state); },
    onWritten: () => { h.written++; o.onWritten?.(); },
    ...(o.near !== undefined ? { near: () => o.near!() } : {}),
    now: () => clock.t,
    random: o.random ?? (() => 0),
    ...(o.url !== undefined ? { url: o.url } : {}),
    fetchFn,
  });
  return h;
}
type H = ReturnType<typeof make>;

test("a good poll: three GETs in order, the org id flows into the billing URLs, the file is written once, ok", async () => {
  const h = make({ handler: goodHandler });
  await h.run(30 * S);
  assert.equal(h.calls.length, 3, "one poll, three requests");
  assert.deepEqual(h.calls.map((c) => new URL(c.url).pathname), ["/v1/context", "/v1/organizations/org_FAKE/billing/membership", "/v1/organizations/org_FAKE/billing/balance"]);
  assert.equal(h.states.at(-1)!.state, "ok");
  assert.equal(h.written, 1, "the file is written once per good poll");
  const f = JSON.parse(readFileSync(h.radiusFile, "utf8"));
  assert.equal(f.allowance, 114);
  assert.equal(f.used, 0);
  assert.equal(f.overflow, false);
  assert.equal(f.available, 0);
  assert.equal(f.periodEnd, PERIOD_END);
  assert.deepEqual(f.tierModels, ["claude-opus-5-5", "glm-5.3", "glm-5.3-flash"]);
});

test("request shape: the base URL is fixed, Bearer only, an honest UA, only GET, redirect error", async () => {
  const h = make({ handler: goodHandler, random: () => 0.5 });
  await h.run(HOUR);
  assert.ok(h.calls.length >= 9, "a 1 h run polled repeatedly");
  assert.equal(RADIUS_BASE_URL, "https://radius.pi.dev");
  for (const c of h.calls) {
    assert.ok(c.url.startsWith(`${RADIUS_BASE_URL}/`), `only ${RADIUS_BASE_URL}: ${c.url}`);
    assert.equal(c.init.redirect, "error");
    assert.equal(c.init.method, undefined, "only GET: the default method, never a verb");
    assert.equal(c.init.headers.authorization, `Bearer ${FAKE_KEY}`);
    assert.equal(c.init.headers.accept, "application/json");
    assert.equal(c.init.headers["user-agent"], "herdr-webui usage-poll");
  }
  // a custom url seam (tests only) decides the origin
  const g = make({ handler: goodHandler, url: "http://127.0.0.1:1" });
  await g.run(30 * S);
  assert.ok(g.calls[0]!.url.startsWith("http://127.0.0.1:1/"));
});

test("first poll 5..30 s after the first tick, regular gaps 270..331 s, 60 s while near, never two attempts under 30 s", async () => {
  const h = make({ handler: goodHandler, random: () => 0 });
  await h.poller.tick();
  assert.equal(h.calls.length, 0, "never at the first tick");
  h.clock.t = T0 + 4_999;
  await h.poller.tick();
  assert.equal(h.calls.length, 0, "not before +5 s");
  h.clock.t = T0 + 5_000;
  await h.poller.tick();
  assert.equal(h.calls.length, 3, "the first poll at +5 s (random 0)");
  const late = make({ handler: goodHandler, random: () => 0.999999 });
  await late.poller.tick();
  late.clock.t = T0 + 29_998;
  await late.poller.tick();
  assert.equal(late.calls.length, 0, "still not due");
  late.clock.t = T0 + 30_000;
  await late.poller.tick();
  assert.equal(late.calls.length, 3, "the first poll at +30 s (random ~1)");
  // regular gaps for the following polls: each poll draws once for its own next gap
  const seq = [0.5, 0.999, 0];
  let n = 0;
  const r = make({ handler: goodHandler, random: () => seq[n++ % 3]! });
  await r.run(30 * S); // first poll at +5..30 s (one draw)
  for (let k = 0; k < 3; k++) {
    const before = r.calls.length;
    const start = r.clock.t;
    while (r.calls.length === before) {
      r.clock.t += S;
      await r.poller.tick();
    }
    const gap = r.clock.t - start;
    assert.ok(gap >= 270_000 && gap <= 331_000, `regular gap ${gap} (270..331 s)`);
  }
  // near(): the next poll is 60 s out, not 5 min
  const near = make({ handler: goodHandler, near: () => true, random: () => 0 });
  await near.run(30 * S);
  assert.equal(near.calls.length, 3, "the first poll");
  await near.run(60 * S);
  assert.equal(near.calls.length, 6, "the second poll lands 60 s after the first");
  assert.equal(near.calls[3]!.at - near.calls[0]!.at, 60_000, "the 60 s near cadence");
});

test("the key file rules: a loose mode or a missing file -> no_key, no request, logged once per reason", async () => {
  for (const mode of [0o644, 0o601]) {
    const h = make({ handler: goodHandler, keyMode: mode });
    await h.run(MIN);
    assert.equal(h.calls.length, 0, `mode ${mode.toString(8)}: no request`);
    assert.equal(h.states.at(-1)!.state, "no_key");
    assert.deepEqual(h.lines.filter((l) => l.event === "radius_key_unusable").map((l) => l.fields.reason), ["unsafe"], "logged once per reason");
  }
  const missing = make({ handler: goodHandler, noKey: true });
  await missing.run(MIN);
  assert.equal(missing.calls.length, 0);
  assert.equal(missing.states.at(-1)!.state, "no_key");
  assert.deepEqual(missing.lines.filter((l) => l.event === "radius_key_unusable").map((l) => l.fields.reason), ["missing"]);
  assert.equal(existsSync(missing.radiusFile), false, "nothing is written without a key");
});

test("NODE_TLS_REJECT_UNAUTHORIZED=0: no key read, no request", async () => {
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    const h = make({ handler: goodHandler, noKey: true }); // a missing key file: the reader must not be reached
    await h.run(MIN);
    assert.equal(h.calls.length, 0);
    assert.equal(h.states.at(-1)!.state, "unavailable");
    assert.deepEqual(h.lines.filter((l) => l.event === "radius_poll_failed"), [{ event: "radius_poll_failed", fields: { reason: "tls-verification-disabled" } }], "exactly one");
    assert.equal(h.lines.filter((l) => l.event === "radius_key_unusable").length, 0, "the key reader was not reached");
  } finally {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
  }
});

test("per-request failures: 401/403 on any of the three calls pauses; a non-200 backs off; a bad body is unavailable", async () => {
  for (const status of [401, 403]) {
    for (const at of [0, 1, 2] as const) {
      const h = make({ handler: (i) => (i === at ? bare(status) : goodHandler(i, h.calls[i]!) ) });
      await h.run(30 * S);
      assert.equal(h.states.at(-1)!.state, "unauthorized", `${status} on call ${at}`);
      assert.equal(h.calls.length, at + 1, "the poll stops at the failing call");
      assert.equal(existsSync(h.radiusFile), false, "no file without a full good poll");
    }
  }
  for (const [status, state] of [[429, "rate_limited"], [500, "unavailable"], [404, "unavailable"]] as const) {
    const h = make({ handler: (i) => (i === 1 ? bare(status) : goodHandler(i, h.calls[i]!)) });
    await h.run(30 * S);
    assert.equal(h.states.at(-1)!.state, state, `status ${status}`);
    assert.equal(h.written, 0);
    assert.equal(existsSync(h.radiusFile), false);
    assert.ok(h.lines.some((l) => l.event === "radius_poll_failed" && (l.fields.status === status || l.fields.reason === "bad_body")), "the failure was logged");
  }
  // a 200 with an unparsable body on the balance call: unavailable, reason bad_body
  const bad = make({ handler: (i) => (i === 2 ? json("<html>") : goodHandler(i, bad.calls[i]!)) });
  await bad.run(30 * S);
  assert.equal(bad.states.at(-1)!.state, "unavailable");
  assert.deepEqual(bad.lines.filter((l) => l.event === "radius_poll_failed").map((l) => l.fields), [{ reason: "bad_body" }]);
  // a network error on the context call: unavailable, reason network, no throw
  const net = make({ handler: (i) => { if (i % 3 === 0) throw new TypeError("fetch failed"); return goodHandler(i, net.calls[i]!); } });
  await net.run(30 * S);
  assert.equal(net.states.at(-1)!.state, "unavailable");
  assert.deepEqual(net.lines.filter((l) => l.event === "radius_poll_failed").map((l) => l.fields), [{ reason: "network" }]);
});

test("back-off: 429/5xx gaps are max(cadence, backoffMs(n)); Retry-After is honoured and capped", async () => {
  // 500 for ever: gaps 300, 300, 300, 480, 960, 1800, 1800 s (backoffMs doubles, capped 30 min)
  const h = make({ handler: () => bare(500), random: () => 0.5 });
  while (h.calls.length < 8) await h.run(S);
  const gaps = h.calls.slice(1).map((c, i) => (c.at - h.calls[i]!.at) / 1000);
  assert.deepEqual(gaps, [300, 300, 300, 480, 960, 1800, 1800]);
  // Retry-After: honoured up to the 600 s cap, and never under the cadence
  const retry = async (header: string | undefined, expectS: number): Promise<void> => {
    const g = make({ random: () => 0.5, handler: (i) => (i === 0 ? bare(429, header !== undefined ? { "retry-after": header } : {}) : bare(500)) });
    await g.waitCall(HOUR);
    assert.equal(g.states.at(-1)!.state, "rate_limited");
    const gap = await g.waitCall(HOUR);
    assert.equal(gap / 1000, expectS, `retry-after ${header}`);
  };
  await retry("400", 400);
  await retry("120", 300); // the cadence dominates: a documented no-op
  await retry("99999", 600); // capped
  await retry("abc", 300);
  await retry(undefined, 300); // 429 alone: backoffMs(1) = 60 s, hidden by the cadence
});

for (const status of [401, 403]) {
  test(`${status} escalates the pause: 30 min, 2 h, 6 h, 6 h; a 200 resets it`, async () => {
    const h = make({ handler: () => bare(status) });
    await h.waitCall(MIN);
    assert.equal(h.states.at(-1)!.state, "unauthorized");
    const pauses = [30 * MIN, 2 * HOUR, 6 * HOUR, 6 * HOUR];
    for (let k = 0; k < 4; k++) {
      const n = h.calls.length;
      await h.run(pauses[k]! - MIN, MIN);
      assert.equal(h.calls.length, n, `paused one minute before the end of pause ${k + 1}`);
      await h.run(MIN, MIN);
      assert.equal(h.calls.length, n + 1, `one request after ${pauses[k]! / MIN} min`);
      assert.equal(h.calls.at(-1)!.at - h.calls[n - 1]!.at, pauses[k], `gap ${k + 1}`);
    }
  });
}

test("a good poll resets the pause escalation: the next 401 pauses 30 min again", async () => {
  // poll 1 answers 401; poll 2 is good; poll 3 answers 401 again (tracked per poll, not per call index)
  let pollN = 0;
  const handler: Handler = (_i, c) => {
    if (new URL(c.url).pathname === "/v1/context") pollN++;
    return pollN === 1 || pollN === 3 ? bare(401) : goodHandler(_i, c);
  };
  const g = make({ random: () => 0, handler });
  await g.run(30 * S);
  assert.equal(g.calls.length, 1, "poll 1: one call, 401");
  await g.run(1800 * S, S); // the 30 min pause, 1 s steps so the gaps stay exact
  assert.equal(g.calls.length, 4, "poll 2 (three calls) exactly 30 min after poll 1");
  assert.equal(g.calls[1]!.at - g.calls[0]!.at, 30 * MIN);
  assert.equal(g.states.at(-1)!.state, "ok");
  await g.run(300 * S, S); // the regular cadence after a good poll (random 0: 270 s)
  assert.equal(g.calls.length, 5, "poll 3 lands one cadence later, NOT after a 2 h pause");
  assert.equal(g.calls[4]!.at - g.calls[3]!.at, 270_000, "the 0-draw cadence is 270 s");
  assert.equal(g.states.at(-1)!.state, "unauthorized");
  const n = g.calls.length;
  await g.run(29 * MIN, MIN);
  assert.equal(g.calls.length, n, "the pause after the reset 401 is 30 min again");
});

test("no key in any log, state, file or thrown error; a repeated identical failure logs once", async () => {
  let pollN = 0;
  const h = make({
    random: () => 0,
    handler: (_i, c) => {
      const p = new URL(c.url).pathname;
      if (p === "/v1/context") pollN++; // a new poll starts at its context call
      if (pollN === 1) throw Object.assign(new Error(`boom ${FAKE_KEY}`), { cause: new Error(FAKE_KEY) }); // poll 1: network
      if (pollN === 2) return json({ ...CTX, echo: FAKE_KEY }); // poll 2: unusable bodies that echo the key
      if (pollN === 3) return json(`{"error":"${FAKE_KEY}"}`, 500); // poll 3: a 500
      return goodHandler(_i, c); // poll 4: good
    },
  });
  await h.run(900 * S); // polls at +6 (network), +276 (bad body), +546 (500), +816 (good)
  assert.equal(h.calls.length, 8, "the four scripted polls made 1 + 3 + 1 + 3 calls (a bad body only fails at the parse, after all three fetches)");
  assert.equal(h.written, 1, "the last poll was good and wrote once");
  const dump = JSON.stringify({ lines: h.lines, states: h.states, file: existsSync(h.radiusFile) ? readFileSync(h.radiusFile, "utf8") : "" });
  assert.ok(!dump.includes(FAKE_KEY), "the key never appears in a log line, a state, an error or the file");
  for (const l of h.lines) for (const k of Object.keys(l.fields)) assert.ok(["state", "status", "reason"].includes(k), `log key ${k}`);
  // a repeated identical failure is one line; a different failure is a line again
  const failed = (g: H): string[] => g.lines.filter((l) => l.event === "radius_poll_failed").map((l) => JSON.stringify(l.fields));
  const A = (): Response => { throw new TypeError("fetch failed"); };
  const B = (): Response => bare(500);
  const script = async (steps: Array<() => Response | Promise<Response>>): Promise<H> => {
    let i = 0;
    const g = make({ random: () => 0.5, handler: () => steps[Math.min(i++, steps.length - 1)]!() });
    while (g.calls.length < steps.length) await g.waitCall(HOUR);
    return g;
  };
  const net = await script([A, A, A, A]);
  assert.deepEqual(failed(net), ['{"reason":"network"}'], "repeated network failures: one line");
  const mix = await script([A, B, A]);
  assert.deepEqual(failed(mix), ['{"reason":"network"}', '{"status":500}', '{"reason":"network"}'], "a different failure is a line again");
});

test("one poll in flight; tick never rejects; a throwing onState does not break the bookkeeping", async () => {
  let release!: (r: Response) => void;
  const h = make({
    handler: (i) => (i === 0 ? new Promise<Response>((res) => { release = res; }) : goodHandler(i, h.calls[i]!)),
  });
  let startTick: Promise<void> | undefined;
  for (let i = 0; i < 60; i++) {
    h.clock.t += S;
    const p = h.poller.tick();
    if (h.calls.length === 1 && startTick === undefined) startTick = p; // the tick that hangs on the first call
  }
  assert.equal(h.calls.length, 1, "no second request while one poll is in flight (a due poll exists, the floor is long over)");
  release(json(CTX));
  await startTick; // the suspended poll finishes its other two calls
  assert.equal(h.calls.length, 3);
  assert.equal(h.written, 1);
  // a throwing onState: the state still advances and the file is still written
  const g = make({ handler: goodHandler, onState: () => { throw new Error("subscriber broke"); } });
  await g.run(30 * S);
  assert.equal(g.written, 1, "the write happened although onState threw");
  assert.deepEqual(g.lines.filter((l) => l.event === "radius_poll_state").map((l) => l.fields), [{ state: "ok" }], "the state change was logged");
});

test("state changes are logged once each; start/stop manage the timer", async () => {
  let pollN = 0;
  const h = make({
    random: () => 0,
    handler: (_i, c) => {
      if (new URL(c.url).pathname === "/v1/context") pollN++;
      return pollN % 2 === 1 ? goodHandler(_i, c) : bare(500); // good, 500, good, 500 ...
    },
  });
  await h.run(600 * S); // three polls at the 270 s cadence
  const states = h.lines.filter((l) => l.event === "radius_poll_state").map((l) => String(l.fields.state));
  assert.deepEqual(states, ["ok", "unavailable", "ok"], "one line per CHANGE, not per poll");
  const spy = mock.method(globalThis, "setInterval");
  try {
    const idle = make({ handler: goodHandler });
    idle.poller.start();
    idle.poller.start();
    assert.equal(spy.mock.callCount(), 1, "the second start() adds no timer");
    idle.poller.stop();
    idle.poller.stop();
  } finally {
    spy.mock.restore();
  }
});