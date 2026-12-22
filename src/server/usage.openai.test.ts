// lc68-T4a: the OpenAI poller wired into the usage service. Fake clock, fake fetch, fake auth
// file in a temp dir: the real ~/.pi/agent/auth.json is NEVER read and chatgpt.com is NEVER called.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createUsageService } from "./usage.ts";
import type { Usage } from "../shared/usage.ts";

const T0 = 1_767_174_000_000;
const ACCESS = "FAKE-ACCESS-do-not-use-0123456789-abcdef";
const ACCOUNT = "acct_FAKE_do_not_use_0001";
const CAN_RADIUS = "CANARY-RADIUS-DO-NOT-USE-0001-abcdef";
const CAN_OLLAMA = "CANARY-OLLAMA-DO-NOT-USE-0002-abcdef";
const CAN_OPENAI = "CANARY-OPENAI-DO-NOT-USE-0003-abcdef";
const CAN_REFRESH = "CANARY-REFRESH-DO-NOT-USE-0004-abcdef";
const CANARIES = [ACCESS, ACCOUNT, CAN_RADIUS, CAN_OLLAMA, CAN_OPENAI, CAN_REFRESH];
const AUTH = (over: Record<string, unknown> = {}): string => JSON.stringify({
  radius: { type: "api_key", key: CAN_RADIUS },
  "ollama-cloud": { type: "api_key", key: CAN_OLLAMA },
  openai: { type: "api_key", key: CAN_OPENAI },
  "openai-codex": { type: "oauth", access: ACCESS, refresh: CAN_REFRESH, accountId: ACCOUNT, expires: T0 + 30 * 86_400_000, ...over },
});
const BODY = (): string => JSON.stringify({
  plan_type: "plus",
  rate_limit: {
    allowed: true, limit_reached: false,
    primary_window: { used_percent: 37, limit_window_seconds: 18000, reset_after_seconds: 3600, reset_at: Math.floor(T0 / 1000) + 3600 },
    secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_after_seconds: 86400, reset_at: Math.floor(T0 / 1000) + 200_000 },
  },
});
const WINDOWS = [
  { seconds: 18000, usedPercent: 37, resetsAt: (Math.floor(T0 / 1000) + 3600) * 1000 },
  { seconds: 604800, usedPercent: 12, resetsAt: (Math.floor(T0 / 1000) + 200_000) * 1000 },
];
const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(typeof v === "string" ? v : JSON.stringify(v), { status, headers });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("wait timed out");
    await sleep(5);
  }
};
const autoClock = (clock: { t: number }, stepMs = 1000): { stop(): void } => {
  const timer = setInterval(() => { clock.t += stepMs; }, 2);
  return { stop: () => clearInterval(timer) };
};
const mkLog = () => {
  const lines: Array<{ event: string; fields: Record<string, string | number> }> = [];
  return { lines, log: (event: string, fields: Record<string, string | number>) => { lines.push({ event, fields }); } };
};
interface Call { url: string; headers: Record<string, string> }
const makeEnv = (script: Array<() => Response | Promise<Response>>) => {
  const dir = tmpDir("hw-uo-");
  const authFile = join(dir, "auth.json");
  writeFileSync(authFile, AUTH());
  chmodSync(authFile, 0o600);
  const calls: Call[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
    calls.push({ url: u, headers: { ...(init?.headers as Record<string, string>) } });
    return script[Math.min(calls.length - 1, script.length - 1)]!();
  }) as unknown as typeof fetch;
  return { dir, authFile, calls, fetchFn };
};
const park = (): Promise<Response> => new Promise<Response>(() => {});
const windowsOf = (svc: ReturnType<typeof createUsageService>) => { const o = svc.get().openai; return o !== undefined && o.state !== "unconfigured" ? o.windows : undefined; };

test("no openaiAuthFile: no request, no read, no log, no openai/openaiPoll keys", async () => {
  const env = makeEnv([() => json(BODY())]);
  const clock = { t: T0 };
  const { lines, log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const frames: Usage[] = [];
  svc.onChange((u) => frames.push(u));
  const ac = autoClock(clock);
  try {
    svc.start();
    svc.poke();
    await sleep(100);
    assert.equal(env.calls.length, 0, "no request");
    assert.equal(lines.length, 0, "no log lines");
    assert.equal(frames.length, 0, "no push");
    assert.equal("openai" in svc.get(), false);
    assert.equal("openaiPoll" in svc.get(), false);
    assert.equal(JSON.stringify(svc.get()).includes("openai"), false, "the payload has no openai key");
  } finally { ac.stop(); svc.stop(); }
});

test("openaiAuthFile set, before the first poll: openai is unconfigured, no openaiPoll key, no request", async () => {
  const env = makeEnv([() => json(BODY())]);
  const clock = { t: T0 };
  const { log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 3_600_000 } });
  try {
    svc.start();
    await sleep(30);
    assert.deepEqual(svc.get().openai, { state: "unconfigured" });
    assert.equal("openaiPoll" in svc.get(), false, "no poller callback yet");
    assert.equal(env.calls.length, 0);
  } finally { svc.stop(); }
});

test("a good poll: last frame has the fixture windows + openaiPoll ok; request URI/headers; memory only", async () => {
  const env = makeEnv([() => json(BODY())]);
  const clock = { t: T0 };
  const { lines, log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const frames: Usage[] = [];
  svc.onChange((u) => frames.push(u));
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    const u = svc.get();
    assert.deepEqual(u.openai, { state: "ok", checkedAt: u.openai!.state !== "unconfigured" ? u.openai!.checkedAt : 0, windows: WINDOWS, plan: "plus" });
    assert.equal(u.openaiPoll?.state, "ok");
    assert.equal(typeof u.openaiPoll?.checkedAt, "number");
    const last = frames.at(-1)!;
    assert.equal(last.openai?.state, "ok");
    assert.deepEqual(last.openai?.windows, WINDOWS);
    assert.equal(last.openaiPoll?.state, "ok");
    assert.equal(env.calls[0]!.url, "https://chatgpt.com/backend-api/wham/usage");
    assert.equal(env.calls[0]!.headers.authorization, `Bearer ${ACCESS}`);
    assert.equal(env.calls[0]!.headers["chatgpt-account-id"], ACCOUNT);
    assert.equal(env.calls[0]!.headers["user-agent"], "herdr-webui usage-poll");
    assert.deepEqual(readdirSync(env.dir), ["auth.json"], "memory only: no file is written");
    const dump = JSON.stringify({ frames, get: svc.get(), lines });
    for (const c of CANARIES) assert.ok(!dump.includes(c), `leaked ${c.slice(0, 12)}`);
  } finally { ac.stop(); svc.stop(); }
});

test("RF5: a failed poll never replaces the last good windows; openaiPoll.state follows (429 then garbage)", async () => {
  const env = makeEnv([() => json(BODY()), () => json({}, 429), () => json("<html>")]);
  const clock = { t: T0 };
  const { log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    assert.deepEqual(windowsOf(svc), WINDOWS);
    clock.t += 300_000; // past the 270 s cadence
    await waitFor(() => svc.get().openaiPoll?.state === "rate_limited");
    assert.deepEqual(windowsOf(svc), WINDOWS, "windows unchanged after 429");
    assert.equal(svc.get().openai?.state, "ok");
    clock.t += 300_000; // past the cadence and the 60 s back-off
    await waitFor(() => svc.get().openaiPoll?.state === "unavailable");
    assert.deepEqual(windowsOf(svc), WINDOWS, "windows unchanged after garbage");
    assert.equal(svc.get().openai?.state, "ok");
  } finally { ac.stop(); svc.stop(); }
});

test("stale flip: fake clock +15 min +1 ms and one 10 s service tick -> openai stale pushed once, windows kept", { timeout: 30_000 }, async () => {
  let n = 0;
  const env = makeEnv([() => (++n === 1 ? json(BODY()) : park())]);
  const clock = { t: T0 };
  const { log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const frames: Usage[] = [];
  svc.onChange((u) => frames.push(u));
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    const nFrames = frames.length;
    clock.t += 15 * 60_000 + 1;
    await waitFor(() => svc.get().openai?.state === "stale", 16_000);
    assert.deepEqual(windowsOf(svc), WINDOWS, "the windows are kept");
    assert.equal(frames.length, nFrames + 1, "pushed once");
    assert.equal(frames.at(-1)!.openai?.state, "stale");
  } finally { ac.stop(); svc.stop(); }
});

test("RF6: a change of only openai pushes to onChange; get() has both keys", async () => {
  let n = 0;
  const env = makeEnv([() => (++n === 1 ? json(BODY()) : park())]);
  const clock = { t: T0 };
  const { log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const frames: Usage[] = [];
  svc.onChange((u) => frames.push(u));
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    const nFrames = frames.length;
    clock.t += 15 * 60_000 + 1;
    svc.poke(); // refreshOpenAi only: no fetch, no Claude/Radius change
    assert.equal(frames.length, nFrames + 1, "the subscriber was called for openai alone");
    assert.equal(frames.at(-1)!.openai?.state, "stale");
    assert.equal(frames.at(-1)!.openaiPoll?.state, "ok");
    assert.equal("openai" in svc.get() && "openaiPoll" in svc.get(), true);
  } finally { ac.stop(); svc.stop(); }
});

test("token_expired: openaiPoll says token_expired, openai stays the last reading, no new request", async () => {
  const env = makeEnv([() => json(BODY())]);
  const clock = { t: T0 };
  const { log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    const before = svc.get().openai;
    const callsBefore = env.calls.length;
    writeFileSync(env.authFile, AUTH({ expires: T0 - 1000, accountId: `${ACCOUNT}-expired-longer` }));
    chmodSync(env.authFile, 0o600);
    clock.t += 400_000; // past the cadence
    await waitFor(() => svc.get().openaiPoll?.state === "token_expired");
    assert.deepEqual(svc.get().openai, before, "openai stays what it was");
    assert.equal(env.calls.length, callsBefore, "no request with an expired token");
  } finally { ac.stop(); svc.stop(); }
});

test("canary: no secret in frames, get(), log lines or files across a good poll and a 401", async () => {
  const env = makeEnv([() => json(BODY()), () => json({ error: ACCESS }, 401)]);
  const clock = { t: T0 };
  const { lines, log } = mkLog();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 2 } });
  const frames: Usage[] = [];
  svc.onChange((u) => frames.push(u));
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    clock.t += 300_000;
    await waitFor(() => svc.get().openaiPoll?.state === "unauthorized");
    const dump = JSON.stringify({ frames, get: svc.get(), lines });
    for (const c of CANARIES) assert.ok(!dump.includes(c), `leaked ${c.slice(0, 12)}`);
    assert.deepEqual(readdirSync(env.dir), ["auth.json"], "only the fake auth file exists: memory only");
    for (const l of lines) for (const k of Object.keys(l.fields)) assert.ok(["state", "status", "reason"].includes(k), `log key ${k}`);
  } finally { ac.stop(); svc.stop(); }
});

test("openaiPollSeams extra keys cannot override authFile or onReading", async () => {
  const env = makeEnv([() => json(BODY())]);
  const clock = { t: T0 };
  const { log } = mkLog();
  let hijack = 0;
  const seams = { fetchFn: env.fetchFn, random: () => 0, tickMs: 2, authFile: join(env.dir, "nope.json"), onReading: () => { hijack++; } };
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), ollamaUsageFile: undefined, log, now: () => clock.t, openaiAuthFile: env.authFile, openaiPollSeams: seams as never });
  const ac = autoClock(clock, 1000);
  try {
    svc.start();
    await waitFor(() => svc.get().openai?.state === "ok");
    ac.stop();
    assert.equal(hijack, 0, "the extra onReading was never wired");
    assert.deepEqual(windowsOf(svc), WINDOWS, "the real authFile was read");
  } finally { ac.stop(); svc.stop(); }
});
