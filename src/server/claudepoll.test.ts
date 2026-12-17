// Tests of the Claude usage poller. Everything runs with a fake clock, a fake fetch and files
// in temp dirs: the real ~/.claude credentials are NEVER read and api.anthropic.com is NEVER
// called. The token in every fixture is the FAKE value below. Scripted times are exact: the
// poller is driven by tick(), the clock only moves when a test moves it.
import { tmpDir } from "./testtmp.ts";
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backoffMs, CLAUDE_USAGE_URL, createClaudePoller, type ClaudePoller, type KnownReset } from "./claudepoll.ts";
import type { ClaudePollState } from "../shared/usage.ts";

const FAKE_TOKEN = "FAKE-OAUTH-do-not-use-0123456789";
const FAKE_REFRESH = "FAKE-REFRESH";
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-cp-");
  dirs.push(d);
  return d;
};
const sha = (f: string): string => createHash("sha256").update(readFileSync(f)).digest("hex");
const put = (file: string, v: unknown, mode = 0o600): void => {
  writeFileSync(file, typeof v === "string" ? v : `${JSON.stringify(v)}\n`);
  chmodSync(file, mode); // exact, umask-proof
};
const readJson = (file: string): any => JSON.parse(readFileSync(file, "utf8"));

interface Call { url: string; init: any; at: number }
type Handler = (i: number, call: Call) => Response | Promise<Response>;
interface Line { event: string; fields: Record<string, string | number> }

/** microsecond ISO string with an offset, the verified real shape of resets_at */
const iso = (epochS: number): string => new Date(epochS * 1000).toISOString().replace(/\.\d{3}Z$/, ".123456+00:00");
const okBody = (fivePct: number | null, sevenPct: number | null, fiveResetS: number | null, sevenResetS: number | null): Record<string, unknown> => ({
  five_hour: fivePct === null ? null : { utilization: Math.round(fivePct), utilization_precise: fivePct, resets_at: fiveResetS === null ? null : iso(fiveResetS) },
  seven_day: sevenPct === null ? null : { utilization: Math.round(sevenPct), utilization_precise: sevenPct, resets_at: sevenResetS === null ? null : iso(sevenResetS) },
  seven_day_opus: null,
});
const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(typeof v === "string" ? v : JSON.stringify(v), { status, headers });
const bare = (status: number, headers: Record<string, string> = {}): Response => new Response(null, { status, headers });

interface Opts {
  handler: Handler;
  random?: () => number;
  expiresInMs?: number; // default +24 h
  noCreds?: boolean;
  known?: () => KnownReset[];
  freshest?: () => number | undefined;
  onState?: (s: ClaudePollState) => void;
  onWritten?: () => void;
  seedUsage?: unknown;
}

function make(o: Opts) {
  const dir = tmp();
  const credDir = join(dir, "cred");
  mkdirSync(credDir);
  const credFile = join(credDir, "credentials.json");
  const usageFile = join(dir, "claude-usage.json");
  const clock = { t: T0 };
  const calls: Call[] = [];
  const lines: Line[] = [];
  const states: { state: ClaudePollState; at: number }[] = [];
  const h = {
    dir, credDir, credFile, usageFile, clock, calls, lines, states,
    written: 0,
    known: o.known ?? ((): KnownReset[] => []),
    poller: undefined as unknown as ClaudePoller,
    writeCreds(c: { token?: string; expiresAt?: number; mode?: number } = {}): void {
      put(credFile, { claudeAiOauth: { accessToken: c.token ?? FAKE_TOKEN, refreshToken: FAKE_REFRESH, expiresAt: c.expiresAt ?? clock.t + 24 * HOUR } }, c.mode ?? 0o600);
    },
    bumpN: 0,
    /** a renewed token: other bytes and a distinct mtime, like Claude Code rewriting the file */
    bump(): void {
      h.bumpN++;
      h.writeCreds({ token: `${FAKE_TOKEN}-${h.bumpN}`, expiresAt: clock.t + 24 * HOUR });
      utimesSync(credFile, 1_000_000 + h.bumpN, 1_000_000 + h.bumpN);
    },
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
    /** the ok answer for "now": both windows with plausible future resets */
    ok(five = 10, seven = 20): Response {
      const nowS = Math.floor(clock.t / 1000);
      return json(okBody(five, seven, nowS + 3 * 3600, nowS + 3 * 86400));
    },
  };
  if (!o.noCreds) h.writeCreds({ expiresAt: clock.t + (o.expiresInMs ?? 24 * HOUR) });
  if (o.seedUsage !== undefined) put(usageFile, o.seedUsage);
  const fetchFn = (async (url: string, init: any): Promise<Response> => {
    const call: Call = { url: String(url), init, at: clock.t };
    calls.push(call);
    return o.handler(calls.length - 1, call);
  }) as unknown as typeof fetch;
  h.poller = createClaudePoller({
    credentialsFile: credFile,
    claudeFile: usageFile,
    log: (event, fields) => { lines.push({ event, fields }); },
    onState: (state, at) => { states.push({ state, at }); o.onState?.(state); },
    onWritten: () => { h.written++; o.onWritten?.(); },
    knownResets: () => h.known(),
    freshestReadAt: () => o.freshest?.(),
    now: () => clock.t,
    random: o.random ?? (() => 0),
    fetchFn,
  });
  return h;
}
type H = ReturnType<typeof make>;
const stateLines = (h: H): string[] => h.lines.filter((l) => l.event === "claude_poll_state").map((l) => String(l.fields.state));

test("a 200 answer writes both windows with readAt = poll time and reports ok", async () => {
  const h = make({ handler: (_i) => json(okBody(42, 17, Math.floor(T0 / 1000) + 3 * 3600, Math.floor(T0 / 1000) + 3 * 86400)) });
  await h.run(30 * S);
  assert.equal(h.calls.length, 1);
  const nowS = Math.floor(h.calls[0]!.at / 1000);
  const f = readJson(h.usageFile);
  assert.equal(f.windows["5h"].utilization, 0.42);
  assert.equal(f.windows["7d"].utilization, 0.17);
  assert.equal(f.windows["5h"].readAt, nowS);
  assert.equal(f.windows["7d"].readAt, nowS);
  assert.equal(f.updatedAt, nowS);
  assert.equal(h.states.at(-1)!.state, "ok");
  assert.equal(h.written, 1);
  assert.deepEqual(stateLines(h), ["ok"], "one claude_poll_state line, only on a change");
});

test("request shape: fixed URL, bearer header, beta header, honest UA, redirect error, never a refresh URL", async () => {
  const h = make({ handler: () => h.ok(), random: () => 0.5 });
  await h.run(HOUR);
  assert.ok(h.calls.length >= 10, "a 1 h run polled repeatedly");
  const c = h.calls[0]!;
  assert.equal(c.url, CLAUDE_USAGE_URL);
  assert.equal(CLAUDE_USAGE_URL, "https://api.anthropic.com/api/oauth/usage");
  assert.deepEqual(Object.keys(c.init.headers).sort(), ["accept", "anthropic-beta", "authorization", "user-agent"]);
  assert.equal(c.init.headers.authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(c.init.headers["anthropic-beta"], "oauth-2025-04-20");
  assert.equal(c.init.headers.accept, "application/json");
  assert.equal(c.init.headers["user-agent"], "herdr-webui usage-poll");
  assert.ok(!/claude/i.test(c.init.headers["user-agent"]), "an honest UA never pretends to be Claude Code");
  assert.equal(c.init.redirect, "error");
  for (const x of h.calls) {
    assert.equal(x.url, CLAUDE_USAGE_URL);
    assert.ok(!/refresh/i.test(x.url));
  }
});

test("first poll lands 5 to 30 s after the first tick, and not before the file's freshest readAt + 5 min", async () => {
  const first = async (random: () => number, freshest?: () => number | undefined): Promise<H> => {
    const h = make({ handler: () => h.ok(), random, ...(freshest !== undefined ? { freshest } : {}) });
    await h.poller.tick(); // the first tick, at T0
    return h;
  };
  const at = async (h: H, offsetMs: number): Promise<number> => {
    h.clock.t = T0 + offsetMs;
    await h.poller.tick();
    return h.calls.length;
  };
  let h = await first(() => 0);
  assert.equal(h.calls.length, 0, "never at the first tick");
  assert.equal(await at(h, 4_999), 0);
  assert.equal(await at(h, 5_000), 1);
  h = await first(() => 0.999999);
  assert.equal(await at(h, 29_000), 0);
  assert.equal(await at(h, 29_998), 0);
  assert.equal(await at(h, 30_000), 1);
  // a poller built and never ticked makes no call
  const idle = make({ handler: () => idle.ok() });
  idle.clock.t = T0 + 10 * MIN;
  assert.equal(idle.calls.length, 0);
  // the restart guard
  h = await first(() => 0, () => Math.floor(T0 / 1000) - 60);
  assert.equal(await at(h, 239_999), 0);
  assert.equal(await at(h, 240_000), 1);
  h = await first(() => 0, () => NaN); // a non-finite readAt counts as no value, not as "poll at once"
  assert.equal(h.calls.length, 0);
  assert.equal(await at(h, 4_999), 0);
  assert.equal(await at(h, 5_000), 1);
  h = await first(() => 0, () => undefined);
  assert.equal(await at(h, 4_999), 0);
  assert.equal(await at(h, 5_000), 1);
});

test("3 simulated hours: no two requests closer than 30 s, regular gaps 270..331 s", async () => {
  const seq = [0, 0.5, 0.999];
  let n = 0;
  const r5 = Math.floor(T0 / 1000) + 5 * 3600;
  const r7 = Math.floor(T0 / 1000) + 6 * 86400;
  const h = make({
    handler: () => json(okBody(30, 40, r5, r7)),
    random: () => seq[n++ % 3]!,
    known: () => [{ window: "5h", resetsAt: r5 }, { window: "7d", resetsAt: r7 }], // far out: registered, never due in 3 h
  });
  await h.run(3 * HOUR);
  const gaps = h.calls.slice(1).map((c, i) => c.at - h.calls[i]!.at);
  assert.ok(gaps.every((g) => g >= 30_000), "the 30 s floor");
  assert.ok(gaps.every((g) => g >= 270_000 && g <= 331_000), `regular gaps ${gaps.join(",")}`);
  // Derivation of the pinned count. Ticks are 1 s apart, the first tick is at +1 s. random() draw #0 starts the
  // poller (0 -> 5 s), so poll 1 is at +6 s. Each poll then draws once for its next gap: draw #1 = 0.5 -> 300 s,
  // #2 = 0.999 -> 329.94 s, rounded up to the next tick = 330 s, #3 = 0 -> 270 s, and the cycle repeats (900 s per 3
  // polls). Poll times (s): p1 = 6, p2 = 306, p3 = 636, p4 = 906 ... each is the poll three before + 900.
  // Polls at or before +10800 s: 6 + 900k <= 10800 -> k = 0..11 (12); 306 + 900k -> k = 0..11 (12); 636 + 900k ->
  // k = 0..11 (12): 36 requests.
  assert.equal(h.calls.length, 36);
  assert.ok(h.calls.length <= 40);
});

test("the 30 s floor holds when a reset poll is due early", async () => {
  const h = make({ handler: () => h.ok() });
  h.known = () => (h.calls.length > 0 ? [{ window: "5h", resetsAt: Math.floor(h.calls[0]!.at / 1000) + 10 }] : []);
  await h.run(60 * S);
  assert.equal(h.calls.length, 2, "the first poll and the reset try");
  assert.ok(h.calls[1]!.at - h.calls[0]!.at >= 30_000, `gap ${h.calls[1]!.at - h.calls[0]!.at}`);
  assert.equal(h.calls[1]!.at - h.calls[0]!.at, 30_000, "due at +15 s, held to the floor");
});

test("one request in flight", async () => {
  let release!: (r: Response) => void;
  const h = make({ handler: (i) => (i === 0 ? new Promise<Response>((res) => { release = res; }) : h.ok()) });
  let startTick: Promise<void> | undefined;
  for (let i = 0; i < 60; i++) {
    h.clock.t += S;
    const p = h.poller.tick();
    if (h.calls.length === 1 && startTick === undefined) {
      startTick = p;
      // a reset that is already due exists while the call hangs: only the in-flight flag keeps a second request back after the floor
      h.known = () => [{ window: "5h", resetsAt: Math.floor(h.calls[0]!.at / 1000) - 10 }];
    }
  }
  assert.equal(h.calls.length, 1, "60 ticks over 60 s while one is in flight (a due reset exists, the floor is over after 30 s): exactly 1 call");
  assert.ok(startTick !== undefined);
  release(h.ok());
  await startTick;
  assert.equal(h.written, 1);
  // a reset that is due right now: it must wait for the floor, counted from the end of the request
  const releasedAt = h.clock.t;
  h.known = () => [{ window: "5h", resetsAt: Math.floor(releasedAt / 1000) - 10 }];
  await h.run(29 * S);
  assert.equal(h.calls.length, 1, "no second request inside 30 s of the finished one");
  await h.run(S);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1]!.at, releasedAt + 30_000);
});

test("reset poll: +5 s, retries at +35 s and +65 s, then stops", async () => {
  let R = 0; // epoch s
  const h = make({
    handler: (i, c) => {
      if (i === 0) R = Math.floor(c.at / 1000) + 100;
      const sevenS = Math.floor(c.at / 1000) + 3 * 86400;
      return json(okBody(50, 60, R, sevenS)); // every answer still carries resets_at = R: a stale one after R
    },
  });
  h.known = () => (R > 0 ? [{ window: "5h", resetsAt: R }] : []); // STATIC after the first poll
  await h.run(440 * S); // R = +106 s; the regular poll after the last try would be at +441 s
  assert.equal(h.calls.length, 4, "the first poll and exactly three tries");
  const Rms = R * 1000;
  const [, a, b, c] = h.calls as [Call, Call, Call, Call];
  assert.ok(a.at >= Rms + 5_000 && a.at < Rms + 6_000, `try 1 at R+${(a.at - Rms) / 1000}`);
  assert.ok(b.at >= Rms + 35_000 && b.at < Rms + 36_000, `try 2 at R+${(b.at - Rms) / 1000}`);
  assert.ok(c.at >= Rms + 65_000 && c.at < Rms + 66_000, `try 3 at R+${(c.at - Rms) / 1000}`);
  // every attempt reschedules the regular poll: the next one is 270 s after the last try, and the tombstone keeps
  // the static knownResets() from starting a fourth try
  await h.run(S);
  assert.equal(h.calls.length, 5);
  assert.equal(h.calls[4]!.at - c.at, 270_000);
  await h.run(4 * HOUR);
  assert.ok(h.calls.slice(5).every((x) => x.at - Rms > 120_000), "no later request is a reset try");
});

test("reset poll ends early on the new window", async () => {
  const variants: { name: string; five: (R: number) => Record<string, unknown>; tries: number }[] = [
    { name: "new resets_at", five: (R) => ({ utilization: 0, utilization_precise: 0, resets_at: iso(R + 5 * 3600) }), tries: 1 },
    { name: "resets_at null", five: () => ({ utilization: 0, utilization_precise: 0, resets_at: null }), tries: 1 },
  ];
  for (const v of variants) {
    let R = 0;
    const h = make({
      handler: (i, c) => {
        const nowS = Math.floor(c.at / 1000);
        if (i === 0) { R = nowS + 100; return json(okBody(50, 60, R, nowS + 3 * 86400)); }
        return json({ five_hour: v.five(R), seven_day: { utilization: 61, resets_at: iso(nowS + 3 * 86400) } });
      },
    });
    h.known = () => (R > 0 ? [{ window: "5h", resetsAt: R }] : []);
    await h.run(100 * S + 120 * S);
    const tries = h.calls.filter((x) => x.at >= R * 1000 && x.at <= R * 1000 + 120_000).length;
    assert.equal(tries, v.tries, v.name);
  }
  // the answer still shows the old reset (a skewed server clock: R + 10 s, within 60 s of R): unchanged is not a resolution
  let R = 0;
  const skew = make({
    handler: (i, c) => {
      const nowS = Math.floor(c.at / 1000);
      if (i === 0) { R = nowS + 100; return json(okBody(50, 60, R, nowS + 3 * 86400)); }
      return json(okBody(50, 60, R + 10, nowS + 3 * 86400));
    },
  });
  skew.known = () => (R > 0 ? [{ window: "5h", resetsAt: R }] : []);
  await skew.run(100 * S + 120 * S);
  assert.equal(skew.calls.filter((x) => x.at >= R * 1000 && x.at <= R * 1000 + 120_000).length, 3, "unchanged window: all 3 tries");
  // five_hour null while seven_day is valid: the window is absent, which is not a resolution
  R = 0;
  const h = make({
    handler: (i, c) => {
      const nowS = Math.floor(c.at / 1000);
      if (i === 0) { R = nowS + 100; return json(okBody(50, 60, R, nowS + 3 * 86400)); }
      return json({ five_hour: null, seven_day: { utilization: 61, resets_at: iso(nowS + 3 * 86400) } });
    },
  });
  h.known = () => (R > 0 ? [{ window: "5h", resetsAt: R }] : []);
  await h.run(100 * S + 120 * S);
  assert.equal(h.calls.filter((x) => x.at >= R * 1000 && x.at <= R * 1000 + 120_000).length, 3, "absent window: all 3 tries");
});

test("a stale pre-reset answer is never written as fresh", async () => {
  const nowS = Math.floor(T0 / 1000);
  const R = nowS + 30;
  const h = make({
    seedUsage: { updatedAt: nowS - 60, windows: { "5h": { utilization: 0.9, resetsAt: R, readAt: nowS - 60 } } },
    handler: (i, c) => {
      const s = Math.floor(c.at / 1000);
      if (i === 0) return json(okBody(null, 20, null, s + 3 * 86400)); // the 5h window not in this answer: carried
      return json(okBody(90, 20, R, s + 3 * 86400)); // after R: the old window again, its reset now in the past
    },
  });
  h.known = () => [{ window: "5h", resetsAt: R }];
  await h.run(20 * S);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(readJson(h.usageFile).windows["5h"], { utilization: 0.9, resetsAt: R, readAt: nowS - 60 }, "carried with its own old readAt");
  await h.run(30 * S);
  assert.equal(h.calls.length, 2, "the reset try at R+6 s");
  assert.ok(h.calls[1]!.at >= (R + 5) * 1000);
  const f = readJson(h.usageFile);
  assert.ok(!("5h" in f.windows), "the old 90 % window is dropped, not refreshed");
  assert.ok(f.windows["7d"] !== undefined);
});

test("a back-off delays a due reset poll until it ends", async () => {
  let R = 0;
  const h = make({
    random: () => 0.5,
    handler: (i, c) => {
      const nowS = Math.floor(c.at / 1000);
      if (i === 0) { R = nowS + 300; return json(okBody(50, 60, R, nowS + 3 * 86400)); }
      if (i === 1) return bare(429);
      return h.ok();
    },
  });
  h.known = () => (R > 0 ? [{ window: "5h", resetsAt: R }] : []);
  await h.run(300 * S + 150 * S); // first poll at T, the 429 at R = T + 300 s
  assert.equal(h.calls[1]!.at, R * 1000, "the regular poll at T + 300 s answered 429");
  assert.equal(h.states[1]!.state, "rate_limited");
  const inGap = h.calls.filter((x) => x.at > R * 1000 && x.at < R * 1000 + 60_000);
  assert.equal(inGap.length, 0, "no request while the back-off runs, although the try is due at R+5 s");
  const after = h.calls.filter((x) => x.at >= R * 1000 + 60_000 && x.at < R * 1000 + 61_000);
  assert.equal(after.length, 1, "exactly one within 1 s of the back-off's end");
});

test("back-off: effective gap = max(cadence, back-off); exact numbers", async () => {
  // eight 500s: seven gaps; backoffMs(1..7) = 60,120,240,480,960,1800,1800 s, the first three hidden by the 300 s cadence
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map(backoffMs), [60, 120, 240, 480, 960, 1800, 1800, 1800].map((x) => x * 1000));
  const h = make({ handler: () => bare(500), random: () => 0.5 });
  while (h.calls.length < 8) await h.run(S);
  const gaps = h.calls.slice(1).map((c, i) => (c.at - h.calls[i]!.at) / 1000);
  assert.deepEqual(gaps, [300, 300, 300, 480, 960, 1800, 1800]);
  assert.equal(h.states.at(-1)!.state, "unavailable", "500 is unavailable, not rate_limited");
  // any other 4xx (a removed endpoint, a 400, a 410) backs off like a 5xx and is never rate_limited
  for (const status of [404, 400, 410]) {
    const g = make({ handler: () => bare(status), random: () => 0.5 });
    while (g.calls.length < 5) await g.run(S);
    assert.deepEqual(g.calls.slice(1).map((c, i) => (c.at - g.calls[i]!.at) / 1000), [300, 300, 300, 480], `status ${status}`);
    assert.ok(g.states.every((x) => x.state === "unavailable"));
    assert.ok(g.lines.some((l) => l.event === "claude_poll_failed" && l.fields.status === status));
  }

  const retry = async (header: string | undefined, expectS: number): Promise<void> => {
    const g = make({ random: () => 0.5, handler: (i) => (i === 0 ? bare(429, header !== undefined ? { "retry-after": header } : {}) : g.ok()) });
    await g.waitCall(HOUR);
    assert.equal(g.states.at(-1)!.state, "rate_limited");
    const gap = await g.waitCall(HOUR);
    assert.equal(gap / 1000, expectS, `retry-after ${header}`);
  };
  await retry("400", 400);
  await retry("120", 300); // cadence dominates: a documented no-op
  await retry("99999", 600); // capped
  await retry("abc", 300);
  await retry("-5", 300);
  await retry(undefined, 300); // 429 alone: backoffMs(1) = 60 s, hidden by the cadence
});

for (const status of [401, 403]) {
  test(`${status} escalates the pause: 30 min, 2 h, 6 h, 6 h; a 200 resets it`, async () => {
    const h = make({ expiresInMs: 72 * HOUR, handler: (i) => (i === 4 ? h.ok() : bare(status)) });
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
    assert.equal(h.written, 1, "the fifth answer (index 4) was the 200");
    assert.equal(h.states.at(-1)!.state, "ok");
    const gap = await h.waitCall(HOUR); // the next regular poll answers the status again
    assert.ok(gap <= 330 * S);
    assert.equal(h.states.at(-1)!.state, "unauthorized");
    const n = h.calls.length;
    await h.run(30 * MIN - MIN, MIN);
    assert.equal(h.calls.length, n);
    await h.run(MIN, MIN);
    assert.equal(h.calls.length, n + 1, "after a 200 the pause starts again at 30 min");
  });
}

test("a changed credentials file ends a pause early, at most ONCE until the next written 200", async () => {
  // 401 for ever (a 200 only at index 3), and Claude Code "renews" the file after EVERY 401: a flapping file must not
  // turn a persistent 401 into a request every 30 s
  const h = make({ expiresInMs: 72 * HOUR, handler: (i) => (i === 3 ? h.ok() : bare(401)) });
  await h.waitCall(MIN); // c0: the first 401, pause 30 min
  await h.run(10 * MIN);
  assert.equal(h.calls.length, 1, "an unchanged file stays paused");
  // the bump: the one early end, held by the 30 s floor counted from c0 (bumped at every tick: still one request)
  const c0 = h.calls[0]!.at;
  while (h.calls.length < 2) {
    h.bump();
    await h.run(S);
    assert.ok(h.clock.t - c0 < 12 * MIN);
  }
  const c1 = h.calls[1]!.at;
  assert.equal(c1 - c0, 10 * MIN + S, "the early end fires at the first tick after the bump (the floor is long over)");
  assert.equal(h.states.at(-1)!.state, "unauthorized");
  // c1 answered 401 -> pause 2 h; a bump every minute inside it earns NO second early end
  for (let k = 0; k < 119; k++) {
    h.bump();
    await h.run(MIN, MIN);
  }
  assert.equal(h.calls.length, 2, "nothing for the whole 2 h pause although the file keeps changing");
  h.bump();
  await h.run(MIN, MIN);
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[2]!.at - c1, 2 * HOUR, "the pause ends on its own");
  // pause 6 h: still no early end
  for (let k = 0; k < 359; k++) {
    h.bump();
    await h.run(MIN, MIN);
  }
  assert.equal(h.calls.length, 3, "nothing for the whole 6 h pause");
  h.bump();
  await h.run(MIN, MIN);
  assert.equal(h.calls.length, 4);
  assert.equal(h.calls[3]!.at - h.calls[2]!.at, 6 * HOUR);
  assert.equal(h.written, 1, "the fourth answer was the written 200");
  // the 200 re-arms the allowance: the next 401 can be ended early once more
  await h.waitCall(HOUR); // regular poll -> 401, pause 30 min (authFails 1)
  assert.equal(h.states.at(-1)!.state, "unauthorized");
  const c4 = h.calls.at(-1)!.at;
  while (h.calls.length < 6) {
    h.bump();
    await h.run(S);
    assert.ok(h.clock.t - c4 < 2 * MIN);
  }
  assert.equal(h.calls.at(-1)!.at - c4, 30_000, "one more early end, held to the 30 s floor");
  // and again exactly one: the 401 after it starts a 2 h pause
  const c5 = h.calls.at(-1)!.at;
  for (let k = 0; k < 119; k++) {
    h.bump();
    await h.run(MIN, MIN);
  }
  assert.equal(h.calls.length, 6);
  h.bump();
  await h.run(MIN, MIN);
  assert.equal(h.calls.length, 7);
  assert.equal(h.calls.at(-1)!.at - c5, 2 * HOUR);
});

test("an unchanged-then-changed file ends a pause early, once, within the 30 s floor", async () => {
  const h = make({ handler: () => bare(401) });
  await h.waitCall(MIN);
  const c0 = h.calls[0]!.at;
  await h.run(5 * S);
  h.bump();
  await h.run(S);
  h.bump();
  await h.run(S);
  assert.equal(h.calls.length, 1, "two bumps, held back by the 30 s floor");
  await h.run(40 * S);
  assert.equal(h.calls.length, 2, "exactly one request for two bumps");
  assert.equal(h.calls[1]!.at - c0, 30_000);
});

test("token_expired and no_credentials make no request; a renewed file polls within 30 s", async () => {
  for (const expiresInMs of [-1000, 59_000]) {
    const h = make({ expiresInMs, handler: () => h.ok() });
    await h.run(15 * MIN);
    assert.equal(h.calls.length, 0, `expiresAt ${expiresInMs}`);
    assert.equal(h.states.at(-1)!.state, "token_expired");
    assert.deepEqual(h.lines.filter((l) => l.event === "claude_creds_unusable"), [{ event: "claude_creds_unusable", fields: { reason: "expired" } }], "once per reason");
    h.bump(); // a valid token, new mtime
    await h.run(30 * S);
    assert.equal(h.calls.length, 1, "a request within 30 s of the renewal");
    assert.equal(h.states.at(-1)!.state, "ok");
  }
  const missing = make({ noCreds: true, handler: () => missing.ok() });
  await missing.run(15 * MIN);
  assert.equal(missing.calls.length, 0);
  assert.equal(missing.states.at(-1)!.state, "no_credentials");
  assert.deepEqual(missing.lines.filter((l) => l.event === "claude_creds_unusable").map((l) => l.fields.reason), ["missing"]);
  missing.bump(); // the file appears
  await missing.run(30 * S);
  assert.equal(missing.calls.length, 1, "a new file polls within 30 s");
  const loose = make({ handler: () => loose.ok() });
  loose.writeCreds({ mode: 0o640 });
  await loose.run(15 * MIN);
  assert.equal(loose.calls.length, 0);
  assert.equal(loose.states.at(-1)!.state, "no_credentials");
});

test("NODE_TLS_REJECT_UNAUTHORIZED=0: no token read, no request", async () => {
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    const h = make({ noCreds: true, handler: () => h.ok() }); // a missing credentials file: the reader must not be reached
    await h.run(15 * MIN);
    assert.equal(h.calls.length, 0);
    assert.equal(h.states.at(-1)!.state, "unavailable");
    assert.deepEqual(h.lines.filter((l) => l.event === "claude_poll_failed"), [{ event: "claude_poll_failed", fields: { reason: "tls-verification-disabled" } }], "exactly one");
    assert.equal(h.lines.filter((l) => l.event === "claude_creds_unusable").length, 0, "the token reader was not reached");
  } finally {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
  }
});

test("fail open table: the usage file stays as it was, tick never rejects, a state is reported", async () => {
  const nowS = Math.floor(T0 / 1000);
  const seed = { updatedAt: nowS - 100, windows: { "5h": { utilization: 0.4, resetsAt: nowS + 7200, readAt: nowS - 100 } } };
  const err = (e: unknown): Handler => () => { throw e; };
  const rows: { name: string; handler: Handler; expiresInMs?: number; symlink?: boolean }[] = [
    { name: "expired token", handler: () => json({}), expiresInMs: -1 },
    { name: "401", handler: () => bare(401) },
    { name: "403", handler: () => bare(403) },
    { name: "429", handler: () => bare(429) },
    { name: "500", handler: () => bare(500) },
    { name: "502", handler: () => bare(502) },
    { name: "404 (other non-200)", handler: () => bare(404) },
    { name: "non-JSON body", handler: () => json("<html>nope</html>") },
    { name: "{}", handler: () => json("{}") },
    { name: "both windows null", handler: () => json({ five_hour: null, seven_day: null }) },
    { name: "70 KiB body", handler: () => json("x".repeat(70 * 1024)) },
    { name: "network error", handler: err(new TypeError("fetch failed")) },
    { name: "AbortError", handler: err(new DOMException("aborted", "AbortError")) },
    { name: "redirect error", handler: err(new TypeError("fetch failed", { cause: new Error("redirect mode is set to error") })) },
    { name: "usage file is a symlink", handler: () => json(okBody(10, 20, nowS + 3600, nowS + 86400)), symlink: true },
  ];
  for (const row of rows) {
    const h = make({ handler: row.handler, ...(row.expiresInMs !== undefined ? { expiresInMs: row.expiresInMs } : {}) });
    let target: string | undefined;
    let before: string;
    if (row.symlink) {
      target = join(h.dir, "real-usage.json");
      put(target, seed);
      symlinkSync(target, h.usageFile);
      before = sha(target);
    } else {
      put(h.usageFile, seed);
      before = sha(h.usageFile);
    }
    await h.run(60 * S);
    assert.ok(h.states.length >= 1, `${row.name}: a state was reported`);
    assert.equal(h.written, 0, `${row.name}: onWritten not called`);
    if (row.symlink) {
      assert.ok(lstatSync(h.usageFile).isSymbolicLink(), "still a link");
      assert.equal(readlinkSync(h.usageFile), target);
      assert.equal(sha(target!), before, "the target is untouched");
    } else {
      assert.equal(sha(h.usageFile), before, `${row.name}: file bytes unchanged`);
    }
    assert.ok(h.states.every((s) => s.state !== "ok"), `${row.name}: never ok`);
  }
});

test("a repeated identical failure is logged once; a different one, or one after a written 200, is a line again", async () => {
  const failed = (h: H): string[] => h.lines.filter((l) => l.event === "claude_poll_failed").map((l) => JSON.stringify(l.fields));
  const script = async (steps: Array<(h: H) => Response | Promise<Response>>): Promise<H> => {
    const h = make({ random: () => 0.5, expiresInMs: 72 * HOUR, handler: (i) => steps[i]!(h) });
    while (h.calls.length < steps.length) await h.waitCall(HOUR);
    return h;
  };
  const A = (): Response => { throw new TypeError("fetch failed"); }; // reason network
  const B = (): Response => bare(500); // status 500
  const OK = (h: H): Response => h.ok();
  const five = await script([A, A, A, A, A]);
  assert.deepEqual(failed(five), ['{"reason":"network"}'], "5 consecutive network failures: one line");
  assert.equal(five.states.length, 5, "every attempt still reports its state");
  const aba = await script([A, B, A]);
  assert.deepEqual(failed(aba), ['{"reason":"network"}', '{"status":500}', '{"reason":"network"}'], "A, B, A: three lines");
  const aoa = await script([A, OK, A]);
  assert.deepEqual(failed(aoa), ['{"reason":"network"}', '{"reason":"network"}'], "A, ok, A: a written 200 clears the memory");
  const bb = await script([B, B, B, A, B]);
  assert.deepEqual(failed(bb), ['{"status":500}', '{"reason":"network"}', '{"status":500}'], "a status and a reason never collide");
  const bad = await script([() => json("{}"), () => json("{}"), () => json("{}")]);
  assert.deepEqual(failed(bad), ['{"reason":"bad_body"}'], "bad_body repeated: one line");
});

test("both windows absent writes nothing", async () => {
  const nowS = Math.floor(T0 / 1000);
  for (const body of [
    { five_hour: null, seven_day: null, other: {} },
    { five_hour: { utilization: 10, resets_at: iso(nowS - 60) }, seven_day: { utilization: 20, resets_at: iso(nowS - 60) } },
  ]) {
    const h = make({ handler: () => json(body) });
    await h.run(30 * S);
    assert.equal(h.calls.length, 1);
    assert.equal(existsSync(h.usageFile), false);
    assert.equal(h.states.at(-1)!.state, "unavailable");
    assert.deepEqual(h.lines.filter((l) => l.event === "claude_poll_failed").map((l) => l.fields), [{ reason: "bad_body" }]);
  }
});

test("the usage file is read after the fetch returns", async () => {
  const nowS = Math.floor(T0 / 1000);
  const h = make({
    handler: (_i, c) => {
      const s = Math.floor(c.at / 1000);
      // while "in flight" the pi extension writes a newer reading with a 7d window
      put(h.usageFile, { updatedAt: s + 5, windows: { "7d": { utilization: 0.5, resetsAt: s + 86_400, readAt: s + 5 } } });
      return json(okBody(25, null, s + 3 * 3600, null)); // the answer has only five_hour
    },
  });
  await h.run(30 * S);
  assert.equal(h.calls.length, 1);
  const s = Math.floor(h.calls[0]!.at / 1000);
  assert.ok(s >= nowS);
  const f = readJson(h.usageFile);
  assert.deepEqual(f.windows["5h"], { utilization: 0.25, resetsAt: s + 3 * 3600, readAt: s });
  assert.deepEqual(f.windows["7d"], { utilization: 0.5, resetsAt: s + 86_400, readAt: s + 5 }, "the concurrent window is carried with its own readAt");
});

test("the credentials file is byte- and mtime-identical after 200, 401 and 403, and nothing is written next to it", async () => {
  for (const status of [200, 401, 403]) {
    const h = make({ handler: () => (status === 200 ? h.ok() : bare(status)) });
    const f = h.credFile;
    const snap = (): { sha: string; mtimeMs: number; ino: number; names: string[] } => ({ sha: sha(f), mtimeMs: statSync(f).mtimeMs, ino: statSync(f).ino, names: readdirSync(h.credDir) });
    const before = snap();
    await h.run(60 * S);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(snap(), before, `status ${status}`);
    assert.equal(statSync(f).mode & 0o777, 0o600);
  }
});

test("no token in any log, state, audit line, file or error", async () => {
  const echo = `{"five_hour":{"utilization":10,"resets_at":"__R5__"},"seven_day":{"utilization":20,"resets_at":"__R7__"},"echo":"${FAKE_TOKEN}"}`;
  const h = make({
    random: () => 0.5,
    handler: (i, c) => {
      if (i === 0) throw Object.assign(new Error(`boom ${FAKE_TOKEN}`), { cause: new Error(FAKE_TOKEN) });
      const s = Math.floor(c.at / 1000);
      if (i === 1) return json(echo.replace("__R5__", iso(s + 3600)).replace("__R7__", iso(s + 86400)));
      return json(`{"error":"${FAKE_TOKEN}"}`, 500);
    },
  });
  await h.run(20 * MIN);
  assert.ok(h.calls.length >= 3);
  const bytes = readFileSync(h.usageFile, "utf8");
  const all = JSON.stringify({ lines: h.lines, states: h.states, fileBytes: bytes });
  assert.ok(!all.includes(FAKE_TOKEN), "no token");
  assert.ok(!all.includes(FAKE_REFRESH), "no refresh token");
  assert.ok(h.lines.length > 0);
  for (const l of h.lines) for (const k of Object.keys(l.fields)) assert.ok(["state", "status", "reason"].includes(k), `log key ${k}`);
});

test("a due reset that never sent a request cannot burst later", async () => {
  // the answer lacks five_hour: a registered entry could never be resolved by it, so a stale entry would keep retrying
  const h = make({ expiresInMs: -1000, handler: (_i, c) => json(okBody(null, 20, null, Math.floor(c.at / 1000) + 3 * 86400)) });
  const r = Math.floor(T0 / 1000) + 10;
  h.known = () => [{ window: "5h", resetsAt: r }]; // static, due long before the renewal
  await h.run(3 * HOUR);
  assert.equal(h.calls.length, 0);
  assert.equal(h.states.at(-1)!.state, "token_expired");
  h.bump();
  await h.run(30 * S);
  assert.equal(h.calls.length, 1, "exactly the regular poll, nothing for the long-past reset");
  await h.run(20 * S);
  assert.equal(h.calls.length, 1);
});

test("a future freshestReadAt cannot postpone the first poll for long", async () => {
  const h = make({ handler: () => h.ok(), freshest: () => Math.floor(T0 / 1000) + 86_400 });
  await h.run(300 * S + 1_000);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0]!.at <= T0 + 300_000 + 1_000);
  assert.ok(h.calls[0]!.at >= T0 + 300_000, "but it is postponed by the clamped guard");
});

test("the reset map stays bounded and a moving reset cannot restart the retries", async () => {
  let n = 0;
  const R = Math.floor(T0 / 1000) + 600;
  const h = make({
    random: () => 0.5,
    handler: (_i, c) => json(okBody(null, 20, null, Math.floor(c.at / 1000) + 3 * 86400)), // five_hour never in the answer
  });
  h.known = () => [{ window: "5h", resetsAt: R + 1 + (n++ % 3) }]; // jitters by 1..3 s on every call
  await h.run(20 * MIN);
  const inSeries = h.calls.filter((x) => x.at >= R * 1000 && x.at <= R * 1000 + 120_000);
  assert.equal(inSeries.length, 3, "one series, three tries");
  assert.ok(h.calls.length <= 7, `${h.calls.length} calls in 20 min`);
});

test("a never-tried reset that knownResets no longer reports is dropped", async () => {
  const R = Math.floor(T0 / 1000) + 600;
  let gone = false;
  const h = make({ random: () => 0.5, handler: (_i, c) => json(okBody(null, 20, null, Math.floor(c.at / 1000) + 3 * 86400)) });
  h.known = () => (gone ? [] : [{ window: "5h", resetsAt: R }]);
  await h.run(10 * S); // registered
  gone = true; // e.g. the header path already moved the window on
  await h.run(15 * MIN);
  const gaps = h.calls.slice(1).map((c, i) => c.at - h.calls[i]!.at);
  assert.ok(gaps.length >= 2, "the regular polls go on");
  assert.ok(gaps.every((g) => g === 300_000), `only regular polls, no reset try at R+5 s: ${gaps.join(",")}`);
});

test("a throwing onState or onWritten does not skip the bookkeeping", async () => {
  // onWritten throws on a 200: tick resolves, the file is written, backoffN was reset (the next failure waits backoffMs(1))
  const script = [500, 500, 200, 500, 200];
  const h = make({
    random: () => 0.5,
    onWritten: () => { throw new Error("subscriber broke"); },
    handler: (i) => (script[i] === 200 ? h.ok() : bare(500)),
  });
  // a reset try due 5 s after the 4th poll (a 500): it must wait exactly the 60 s of backoffMs(1)
  h.known = () => (h.calls.length > 0 ? [{ window: "5h", resetsAt: Math.floor(h.calls[0]!.at / 1000) + 900 }] : []);
  while (h.calls.length < 5) await h.run(S);
  assert.equal(h.written, 2, "both 200s were written (and their callback threw)");
  assert.ok(existsSync(h.usageFile));
  assert.equal(h.calls[3]!.at - h.calls[2]!.at, 300_000);
  assert.equal(h.calls[4]!.at - h.calls[3]!.at, 60_000, "backoffMs(1), not 3 or 1 more doublings");
  // onState throws: the state still advances (one claude_poll_state line for two equal states)
  const g = make({ random: () => 0.5, onState: () => { throw new Error("subscriber broke"); }, handler: () => g.ok() });
  await g.run(10 * MIN);
  assert.ok(g.calls.length >= 2);
  assert.deepEqual(stateLines(g), ["ok"], "lastState advanced before the throwing callback");
  // lastState is assigned before the callbacks: a callback that triggers a tick right after a 401 sees "unauthorized"
  let renew: (() => void) | undefined;
  const u = make({ handler: () => bare(401), onState: (st) => { if (st === "unauthorized") renew?.(); } });
  renew = () => { u.bump(); void u.poller.tick(); }; // the credentials changed; the re-entrant tick runs the early-end rule
  await u.waitCall(MIN);
  await u.run(31 * S);
  assert.equal(u.calls.length, 2, "the pause ended early (30 s floor), not after 30 min");
});

test("source: no catch binding, no console, no refreshToken, no process.env in the poll modules", () => {
  const src = (n: string): string => readFileSync(new URL(n, import.meta.url), "utf8");
  for (const n of ["./claudepoll.ts", "./claudecreds.ts", "./claudewrite.ts", "./boundedfetch.ts"]) {
    const t = src(n);
    assert.ok(!/catch\s*\(/.test(t), `${n}: a catch block binds no error`);
    assert.ok(!/console\./.test(t), `${n}: no console`);
    assert.ok(!/refreshToken/.test(t), `${n}: no refreshToken`);
    if (n !== "./boundedfetch.ts") assert.ok(!/process\.env/.test(t), `${n}: no process.env`);
  }
  assert.equal((src("./boundedfetch.ts").match(/process\.env/g) ?? []).length, 1, "the one NODE_TLS_REJECT_UNAUTHORIZED read");
  for (const n of ["./main.ts", "./config.ts"]) {
    assert.ok(!/claudePollSeams|fetchFn|CLAUDE_USAGE_URL/.test(src(n)), `${n}: the poller's test seams are not reachable from config`);
  }
});

test("stop() clears the timer; start() twice does not double it", async () => {
  let ticks = 0;
  let fetched = 0;
  const h = make({ handler: () => h.ok() });
  const real = createClaudePoller({
    credentialsFile: h.credFile, claudeFile: h.usageFile, log: () => {}, onState: () => {}, onWritten: () => {},
    knownResets: () => { ticks++; return []; }, now: () => h.clock.t, random: () => 0, tickMs: 5,
    fetchFn: (async () => { fetched++; return h.ok(); }) as unknown as typeof fetch, // even a clock slip can never send the fake token anywhere real
  });
  const spy = mock.method(globalThis, "setInterval");
  try {
    real.start();
    real.start();
    assert.equal(spy.mock.callCount(), 1, "the second start() adds no timer");
  } finally {
    spy.mock.restore();
  }
  await new Promise((r) => setTimeout(r, 40));
  real.stop();
  await new Promise((r) => setTimeout(r, 15)); // an in-progress tick may still finish
  const after = ticks;
  assert.ok(after > 0, "the timer ticked");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(ticks, after, "no tick after stop()");
  assert.equal(fetched, 0, "the frozen clock never made the poller due");
  real.stop(); // idempotent
});
