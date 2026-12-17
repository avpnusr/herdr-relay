// Unit tests of the quota guard extension against a stub pi: injected clock and sleep, temp files, decoy env.
// Fixtures are written 0600 through chmod (umask-proof). Nothing here touches the real home or cache.
import { tmpDir } from "../../src/server/testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getEventListeners } from "node:events";
import guardDefault, { defaultSleep, register, type GuardCtx, type GuardPaths, type PiLike, type RegisterOpts } from "./quota-guard.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = tmpDir("hw-qg-");
  dirs.push(d);
  return d;
};
const me = process.getuid!();
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const put = (file: string, v: unknown, mode = 0o600): string => {
  writeFileSync(file, typeof v === "string" ? v : `${JSON.stringify(v)}\n`);
  chmodSync(file, mode);
  return file;
};
/** concrete paths (radius included): assignable to GuardPaths, whose radius is optional (an older install) */
const mkPaths = (): { claude: string; ollama: string; settings: string; radius: string } => {
  const d = tmp();
  return { claude: join(d, "claude-usage.json"), ollama: join(d, "ollama-usage.json"), settings: join(d, "settings.json"), radius: join(d, "radius-usage.json") };
};
/** a Claude file: the 5h window at `u`, resetting `resetInS` seconds after `nowMs` */
const claudeFile = (u: number, resetInS: number, nowMs = NOW, extra: Record<string, unknown> = {}): unknown => ({
  updatedAt: nowMs / 1000, windows: { "5h": { utilization: u, resetsAt: nowMs / 1000 + resetInS } }, ...extra,
});
const ollamaCredits = (balance: number, checkedAt = NOW): unknown => ({
  v: 1, checkedAt, plan: "credits", credits: { balanceUsd: balance, allowanceUsd: 20, purchasedUsd: 0, until: new Date(NOW + 3 * 86_400_000).toISOString() },
});

type Handler = (e: { turnIndex?: unknown; model?: unknown }, ctx: GuardCtx) => Promise<void> | void;
interface Rig2 {
  pi: PiLike;
  events: () => string[];
  turn: Handler;
  shutdown: Handler;
  sessionStart: Handler;
  sessionTree: Handler;
  modelSelect: Handler;
  setModels: unknown[][];
  appended: Array<{ type: string; data: unknown }>;
}
/** a stub pi that records setModel and appendEntry; `fireOwnSelect` makes setModel fire model_select synchronously (the spike shape) */
const stubPi = (o: { setModel?: (m: unknown) => Promise<boolean> | boolean; fireOwnSelect?: boolean } = {}): Rig2 => {
  const h = new Map<string, Handler[]>();
  const setModels: unknown[][] = [];
  const appended: Array<{ type: string; data: unknown }> = [];
  const fireSelect = (m: unknown): void => { for (const fn of h.get("model_select") ?? []) void fn({ model: m }, undefined as unknown as GuardCtx); };
  const rig: Rig2 = {
    pi: {
      on: (ev, fn) => { h.set(ev, [...(h.get(ev) ?? []), fn]); },
      setModel: async (m: unknown) => {
        setModels.push([m]);
        if (o.fireOwnSelect !== false) fireSelect(m); // the spike: model_select fires synchronously inside setModel, carrying the new model
        const r = await o.setModel?.(m);
        return r === undefined ? true : r;
      },
      appendEntry: (type: string, data: unknown) => { appended.push({ type, data }); },
    },
    events: () => [...h.keys()].sort(),
    turn: (e, ctx) => h.get("turn_start")![0]!(e, ctx),
    shutdown: (e, ctx) => h.get("session_shutdown")![0]!(e, ctx),
    sessionStart: (e, ctx) => h.get("session_start")![0]!(e, ctx),
    sessionTree: (e, ctx) => h.get("session_tree")![0]!(e, ctx),
    modelSelect: (e, ctx) => h.get("model_select")![0]!(e, ctx),
    setModels,
    appended,
  };
  return rig;
};
interface Rig {
  paths: ReturnType<typeof mkPaths>;
  clock: { t: number };
  sleeps: number[];
  /** runs inside every fake sleep, before the clock advances; i = 0 based call number */
  onSleep: { fn: (i: number) => void };
  opts: RegisterOpts;
}
const rig = (over: Partial<RegisterOpts> = {}): Rig => {
  const paths = mkPaths();
  const clock = { t: NOW };
  const sleeps: number[] = [];
  const onSleep = { fn: (_i: number): void => {} };
  const opts: RegisterOpts = {
    paths, uid: me, now: () => clock.t,
    sleep: async (ms, wake) => {
      const i = sleeps.length;
      sleeps.push(ms);
      onSleep.fn(i);
      if (!wake.aborted) clock.t += ms;
    },
    ...over,
  };
  return { paths, clock, sleeps, onSleep, opts };
};
interface Ui { calls: Array<["set" | "notify", string | undefined]>; ctx: GuardCtx; ctrl: AbortController }
interface CtxOpts { id?: string; registry?: (provider: string, id: string) => unknown; branch?: unknown[] }
const mkCtx = (provider: string | undefined, hasUI = true, o: CtxOpts = {}): Ui => {
  const calls: Ui["calls"] = [];
  const ctrl = new AbortController();
  const ctx: GuardCtx = {
    model: provider === undefined ? undefined : { provider, id: o.id ?? "claude-opus-5-5" },
    signal: ctrl.signal,
    hasUI,
    ui: { setStatus: (_k, t) => { calls.push(["set", t]); }, notify: (m) => { calls.push(["notify", m]); } },
    ...(o.registry !== undefined ? { modelRegistry: { find: o.registry } } : {}),
    ...(o.branch !== undefined ? { sessionManager: { getBranch: (): unknown[] => o.branch! } } : {}),
  };
  return { calls, ctx, ctrl };
};
const LABEL = /^Waiting for Claude quota until [A-Z][a-z]{2} \d\d [A-Z][a-z]{2} \d\d:\d\d \(guard 97 %\)$/;

test("nothing over: returns at once, no sleep, no status, no notify", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.5, 3600));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx("claude-bridge");
  await turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(u.calls, []);
});

test("no baked paths: nothing registered; the repo default export registers nothing", () => {
  const a = stubPi();
  register(a.pi, { paths: undefined });
  assert.deepEqual(a.events(), []);
  const b = stubPi();
  guardDefault(b.pi); // repo stub paths.ts: PATHS is undefined
  assert.deepEqual(b.events(), []);
});

test("the registered events are exactly turn_start, session_shutdown, session_start, session_tree and model_select", () => {
  const r = rig();
  const { pi, events } = stubPi();
  register(pi, r.opts);
  assert.deepEqual(events(), ["model_select", "session_shutdown", "session_start", "session_tree", "turn_start"]);
});

test("an unknown provider (or none) never reads a file", async () => {
  const reads: string[] = [];
  const r = rig({ read: (p) => { reads.push(p); return undefined; } });
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  for (const p of ["openai", "__proto__", "constructor", "toString", "", undefined]) await turn({ turnIndex: 0 }, mkCtx(p).ctx);
  const noModel = mkCtx("claude-bridge").ctx;
  Object.defineProperty(noModel, "model", { get() { return { provider: 42 }; } });
  await turn({ turnIndex: 0 }, noModel);
  assert.deepEqual(reads, []);
  assert.deepEqual(r.sleeps, []);
});

test("ctx.signal undefined or already aborted: no wait even with an over reading", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx("claude-bridge");
  u.ctx.signal = undefined;
  await turn({ turnIndex: 0 }, u.ctx);
  const v = mkCtx("claude-bridge");
  v.ctrl.abort();
  await turn({ turnIndex: 0 }, v.ctx);
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(u.calls.concat(v.calls), []);
});

test("an over 5h reading waits in 30 s slices, clamps the last, sets the status once and clears it", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 60.5));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx("claude-bridge");
  await turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(r.sleeps, [30_000, 30_000, 1_000]);
  const sets = u.calls.filter((c) => c[0] === "set");
  assert.equal(sets.length, 2, "set once, cleared once");
  assert.match(sets[0]![1]!, LABEL);
  assert.equal(sets[1]![1], undefined);
  assert.equal(u.calls.at(-1)![0], "set", "the status is cleared last");
  const notes = u.calls.filter((c) => c[0] === "notify");
  assert.equal(notes.length, 1, "ONE start notify, no end notify");
  assert.equal(notes[0]![1], sets[0]![1]);
});

test("notify needs hasUI and is rate limited to once per 10 minutes per register()", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 10));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const quiet = mkCtx("claude-bridge", false);
  await turn({ turnIndex: 0 }, quiet.ctx);
  assert.equal(quiet.calls.filter((c) => c[0] === "notify").length, 0);
  assert.equal(quiet.calls.filter((c) => c[0] === "set").length, 2, "the status line still works without hasUI");
  put(r.paths.claude, claudeFile(0.99, 10, r.clock.t));
  const a = mkCtx("claude-bridge");
  await turn({ turnIndex: 0 }, a.ctx);
  r.clock.t += 60_000;
  put(r.paths.claude, claudeFile(0.99, 10, r.clock.t));
  const b = mkCtx("claude-bridge");
  await turn({ turnIndex: 1 }, b.ctx);
  assert.equal(a.calls.filter((c) => c[0] === "notify").length + b.calls.filter((c) => c[0] === "notify").length, 1, "two waits within 10 min: one notify");
  r.clock.t += 11 * 60_000;
  put(r.paths.claude, claudeFile(0.99, 10, r.clock.t));
  const c = mkCtx("claude-bridge");
  await turn({ turnIndex: 1 }, c.ctx);
  assert.equal(c.calls.filter((x) => x[0] === "notify").length, 1, "after 10 min again");
  // a second register() has its own limiter (no module state)
  const r2 = rig();
  put(r2.paths.claude, claudeFile(0.99, 10));
  const other = stubPi();
  register(other.pi, r2.opts);
  const d = mkCtx("claude-bridge");
  await other.turn({ turnIndex: 0 }, d.ctx);
  assert.equal(d.calls.filter((x) => x[0] === "notify").length, 1);
});

test("a flipping file: N over reads are N sleeps, the first under read returns, never faster than one sleep per read", async () => {
  const r = rig();
  const over = (): void => { put(r.paths.claude, claudeFile(0.99, 3600, r.clock.t)); };
  const under = (): void => { put(r.paths.claude, claudeFile(0.1, 3600, r.clock.t)); };
  over();
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  r.onSleep.fn = (i) => { if (i === 6) under(); else over(); };
  await turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
  assert.equal(r.sleeps.length, 7);
  assert.ok(r.sleeps.every((ms) => Number.isFinite(ms) && ms >= 1000 && ms <= 30_000), "no NaN, 0 or negative sleep");
});

test("release by a file change, a passing reset, settings off, a deleted file", async () => {
  for (const how of ["change", "reset", "off", "delete"] as const) {
    const r = rig();
    put(r.paths.claude, claudeFile(0.99, 3600));
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    r.onSleep.fn = (i) => {
      if (i !== 1) return;
      if (how === "change") put(r.paths.claude, claudeFile(0.2, 3600, r.clock.t));
      if (how === "reset") r.clock.t += 3_600_000;
      if (how === "off") put(r.paths.settings, { quotaGuard: { on: false, percent: 97 }, other: 1 });
      if (how === "delete") rmSync(r.paths.claude);
    };
    const u = mkCtx("claude-bridge");
    await turn({ turnIndex: 0 }, u.ctx);
    assert.equal(r.sleeps.length, 2, how);
    assert.equal(u.calls.at(-1)![1], undefined, `${how}: status cleared`);
  }
});

test("a week-long wait survives an old file: a 30 h old 7d reading at 99.5 % waits, 98.5 % does not (max(percent, 99))", async () => {
  const old = (u: number): unknown => ({ updatedAt: NOW / 1000 - 30 * 3600, windows: { "7d": { utilization: u, resetsAt: NOW / 1000 + 3 * 86_400, readAt: NOW / 1000 - 30 * 3600 } } });
  const run = async (u: number): Promise<number> => {
    const r = rig();
    put(r.paths.claude, old(u));
    r.onSleep.fn = (i) => { if (i >= 3) put(r.paths.claude, old(0.1)); }; // the test must end: release after three slices
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    await turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
    return r.sleeps.length;
  };
  assert.equal(await run(0.995), 4);
  assert.equal(await run(0.985), 0);
});

test("a model switch to another provider releases; to a provider with a file waits", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx("claude-bridge");
  r.onSleep.fn = () => { u.ctx.model = { provider: "ollama-cloud" }; };
  await turn({ turnIndex: 0 }, u.ctx);
  assert.equal(r.sleeps.length, 1, "no Ollama reading: released after the switch");
  // switch to an unknown provider releases too, and switching to an over Ollama keeps waiting with the new label
  const r2 = rig();
  put(r2.paths.claude, claudeFile(0.99, 3600));
  put(r2.paths.ollama, ollamaCredits(0.5));
  const s2 = stubPi();
  register(s2.pi, r2.opts);
  const v = mkCtx("claude-bridge");
  r2.onSleep.fn = (i) => { if (i === 0) v.ctx.model = { provider: "ollama-cloud" }; if (i === 2) v.ctx.model = { provider: "openai" }; };
  await s2.turn({ turnIndex: 0 }, v.ctx);
  assert.equal(r2.sleeps.length, 3);
  const labels = v.calls.filter((c) => c[0] === "set" && c[1] !== undefined).map((c) => c[1]!);
  assert.match(labels[0]!, /Claude/);
  assert.match(labels.at(-1)!, /Ollama/);
});

test("Ollama: a credits reading at 0.5 USD waits; a fresh top-up releases; a 16 min old reading does not wait", async () => {
  const r = rig();
  put(r.paths.ollama, ollamaCredits(0.5));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  r.onSleep.fn = (i) => { if (i === 1) put(r.paths.ollama, ollamaCredits(20, r.clock.t)); };
  const u = mkCtx("ollama-cloud");
  await turn({ turnIndex: 3 }, u.ctx);
  assert.equal(r.sleeps.length, 2);
  assert.match(u.calls.find((c) => c[0] === "set")![1]!, /^Waiting for Ollama quota until /);
  const r2 = rig();
  put(r2.paths.ollama, ollamaCredits(0, NOW - 16 * 60_000));
  const s2 = stubPi();
  register(s2.pi, r2.opts);
  await s2.turn({ turnIndex: 0 }, mkCtx("ollama-cloud").ctx);
  assert.deepEqual(r2.sleeps, [], "stale Ollama reading: fail open");
  // a Claude model never looks at the Ollama file
  const r3 = rig();
  put(r3.paths.ollama, ollamaCredits(0));
  const s3 = stubPi();
  register(s3.pi, r3.opts);
  await s3.turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
  assert.deepEqual(r3.sleeps, []);
});

test("claudeTurn0Only: Claude waits at turn 0 only, Ollama always", async () => {
  const mk = (turnIndex: unknown, provider: string): Promise<number> => {
    const r = rig({ claudeTurn0Only: true });
    put(r.paths.claude, claudeFile(0.99, 40));
    put(r.paths.ollama, ollamaCredits(0));
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    return Promise.resolve(turn({ turnIndex }, mkCtx(provider).ctx)).then(() => r.sleeps.length);
  };
  assert.ok((await mk(0, "claude-bridge")) > 0);
  assert.equal(await mk(1, "claude-bridge"), 0);
  assert.equal(await mk(undefined, "claude-bridge"), 0);
  assert.ok((await mk(1, "ollama-cloud")) > 0);
  // the default export passes CLAUDE_TURN0_ONLY: its value is false in this build
  const src = readFileSync(new URL("./quota-guard.ts", import.meta.url), "utf8");
  assert.match(src, /register\(pi, \{ paths: PATHS, claudeTurn0Only: CLAUDE_TURN0_ONLY \}\)/);
  assert.match(src, /export const CLAUDE_TURN0_ONLY = (false|true);/);
});

test("exactly one abort listener per wait, added and removed once", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 125));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx("claude-bridge");
  const adds: string[] = [];
  const removes: string[] = [];
  const sig = u.ctx.signal!;
  const add = sig.addEventListener.bind(sig);
  const rem = sig.removeEventListener.bind(sig);
  (sig as { addEventListener: unknown }).addEventListener = (...a: Parameters<typeof add>) => { adds.push(a[0]); return add(...a); };
  (sig as { removeEventListener: unknown }).removeEventListener = (...a: Parameters<typeof rem>) => { removes.push(a[0]); return rem(...a); };
  await turn({ turnIndex: 0 }, u.ctx);
  assert.ok(r.sleeps.length >= 4);
  assert.deepEqual(adds, ["abort"]);
  assert.deepEqual(removes, ["abort"]);
  assert.equal(getEventListeners(sig, "abort").length, 0);
});

test("an abort during sleep returns at once and clears the status", async () => {
  const r = rig({ sleep: (_ms, wake) => new Promise<void>((res) => { wake.addEventListener("abort", () => res(), { once: true }); }) });
  put(r.paths.claude, claudeFile(0.99, 3600));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx("claude-bridge");
  const done = turn({ turnIndex: 0 }, u.ctx);
  await new Promise((res) => setImmediate(res));
  assert.equal(u.calls.filter((c) => c[0] === "set").length, 1, "waiting");
  u.ctrl.abort();
  await done;
  assert.equal(u.calls.at(-1)![1], undefined);
});

test("session_shutdown aborts every active wait", async () => {
  const r = rig({ sleep: (_ms, wake) => new Promise<void>((res) => { wake.addEventListener("abort", () => res(), { once: true }); }) });
  put(r.paths.claude, claudeFile(0.99, 3600));
  const { pi, turn, shutdown } = stubPi();
  register(pi, r.opts);
  const a = mkCtx("claude-bridge");
  const b = mkCtx("claude-bridge");
  const da = turn({ turnIndex: 0 }, a.ctx);
  const db = turn({ turnIndex: 0 }, b.ctx);
  await new Promise((res) => setImmediate(res));
  await shutdown({}, a.ctx);
  await Promise.all([da, db]);
  assert.equal(a.calls.at(-1)![1], undefined);
  assert.equal(b.calls.at(-1)![1], undefined);
});

test("REAL timers: an abort in the middle of a 1 s slice wakes at once, not after the 30 s slice (< 500 ms; default sleep, default uid)", async () => {
  const paths = mkPaths();
  const real = Date.now();
  put(paths.claude, claudeFile(0.99, 3600, real));
  const { pi, turn } = stubPi();
  register(pi, { paths }); // default now, sleep and uid: a 0600 file owned by the test user waits
  const u = mkCtx("claude-bridge");
  const t0 = Date.now();
  const done = turn({ turnIndex: 0 }, u.ctx);
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(u.calls.filter((c) => c[0] === "set").length, 1, "the default path really waits");
  const tAbort = Date.now();
  u.ctrl.abort();
  await done;
  assert.ok(Date.now() - tAbort < 500, `woke in ${Date.now() - tAbort} ms`);
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(getEventListeners(u.ctx.signal!, "abort").length, 0);
});

test("REAL timers: session_shutdown wakes a default-sleep wait at once (< 500 ms)", async () => {
  const paths = mkPaths();
  put(paths.claude, claudeFile(0.99, 3600, Date.now()));
  const { pi, turn, shutdown } = stubPi();
  register(pi, { paths });
  const u = mkCtx("claude-bridge");
  const done = turn({ turnIndex: 0 }, u.ctx);
  await new Promise((res) => setTimeout(res, 100));
  const t = Date.now();
  await shutdown({}, u.ctx);
  await done;
  assert.ok(Date.now() - t < 500);
});

test("defaultSleep: 100 slices of 1 ms leave no abort listener and emit no process warning", async () => {
  const warnings: unknown[] = [];
  const onWarn = (w: unknown): void => { warnings.push(w); };
  process.on("warning", onWarn);
  const ctrl = new AbortController();
  for (let i = 0; i < 100; i++) await defaultSleep(1, ctrl.signal);
  await new Promise((res) => setImmediate(res));
  process.off("warning", onWarn);
  assert.equal(getEventListeners(ctrl.signal, "abort").length, 0);
  assert.deepEqual(warnings, []);
  // an already aborted wake returns at once
  const a = new AbortController();
  a.abort();
  const t = Date.now();
  await defaultSleep(60_000, a.signal);
  assert.ok(Date.now() - t < 500);
});

test("errors never escape: a stale ctx (throwing model getter), a throwing setStatus, a throwing reader", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const stale = mkCtx("claude-bridge").ctx;
  Object.defineProperty(stale, "model", { get() { throw new Error("stale ctx"); } });
  await turn({ turnIndex: 0 }, stale);
  const u = mkCtx("claude-bridge");
  u.ctx.ui = { setStatus() { throw new Error("boom"); }, notify() { throw new Error("boom"); } };
  await turn({ turnIndex: 0 }, u.ctx);
  assert.equal(getEventListeners(u.ctx.signal!, "abort").length, 0, "no listener leak after an error");
  const r2 = rig({ read: () => { throw new Error("reader"); } });
  const s2 = stubPi();
  register(s2.pi, r2.opts);
  await s2.turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
  // a /reload stale ctx that starts throwing in the middle of a wait: the loop returns, the status clear is swallowed
  const r3 = rig();
  put(r3.paths.claude, claudeFile(0.99, 3600));
  const s3 = stubPi();
  register(s3.pi, r3.opts);
  const w = mkCtx("claude-bridge");
  r3.onSleep.fn = () => { Object.defineProperty(w.ctx, "model", { get() { throw new Error("stale ctx"); } }); (w.ctx.ui as { setStatus: unknown }).setStatus = () => { throw new Error("stale"); }; };
  await s3.turn({ turnIndex: 0 }, w.ctx);
  assert.equal(r3.sleeps.length, 1);
});

test("hostile files are ignored: FIFO, symlink, directory, foreign owner, loose mode, oversize", async () => {
  const wait = async (prep: (p: GuardPaths) => void, uid = me): Promise<number> => {
    const r = rig({ uid });
    prep(r.paths);
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    await turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
    return r.sleeps.length;
  };
  const over = claudeFile(0.99, 40);
  assert.ok((await wait((p) => put(p.claude, over))) > 0, "control: the good file waits");
  assert.equal(await wait((p) => execFileSync("mkfifo", [p.claude])), 0, "FIFO");
  assert.equal(await wait((p) => { put(`${p.claude}.real`, over); symlinkSync(`${p.claude}.real`, p.claude); }), 0, "symlink");
  assert.equal(await wait((p) => mkdirSync(p.claude)), 0, "directory");
  assert.equal(await wait((p) => put(p.claude, over), me + 1), 0, "foreign owner");
  assert.equal(await wait((p) => put(p.claude, over, 0o666)), 0, "world writable");
  assert.equal(await wait((p) => put(p.claude, over, 0o620)), 0, "group writable");
  assert.equal(await wait((p) => put(p.claude, `${JSON.stringify(over)}${" ".repeat(9 * 1024)}`)), 0, "9 KiB usage file");
  // Ollama likewise
  const r = rig();
  put(r.paths.ollama, ollamaCredits(0), 0o666);
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  await turn({ turnIndex: 0 }, mkCtx("ollama-cloud").ctx);
  assert.deepEqual(r.sleeps, []);
});

test("settings: an oversize, loose, planted or odd settings file means the default (on, 97)", async () => {
  const run = async (prep: (p: GuardPaths) => void, u = 0.96): Promise<number> => {
    const r = rig();
    put(r.paths.claude, claudeFile(u, 40));
    prep(r.paths);
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    await turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
    return r.sleeps.length;
  };
  assert.equal(await run((p) => put(p.settings, { quotaGuard: { on: true, percent: 1 } })), 0, "percent 1 is invalid: default 97, 0.96 does not wait");
  assert.ok((await run((p) => put(p.settings, { quotaGuard: { on: true, percent: 95 } }))) > 0, "percent 95 applies");
  assert.ok((await run((p) => put(p.settings, { quotaGuard: { on: false, percent: 90 } }), 0.99)) === 0, "off");
  assert.ok((await run((p) => put(p.settings, `{"quotaGuard":{"on":false,"percent":97},"pad":"${"x".repeat(65 * 1024)}"}`), 0.99)) > 0, "65 KiB settings: default (on)");
  assert.ok((await run((p) => put(p.settings, { quotaGuard: { on: false, percent: 97 } }, 0o666), 0.99)) > 0, "loose settings: default (on)");
  assert.ok((await run((p) => put(p.settings, "not json"), 0.99)) > 0, "garbage settings: default (on)");
  assert.ok((await run((p) => mkdirSync(p.settings), 0.99)) > 0, "a directory as settings: default (on)");
});

test("only the three baked paths are read, whatever HOME, XDG_* or the cwd say", async () => {
  const decoy = tmp();
  const saved = { HOME: process.env.HOME, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
  mkdirSync(join(decoy, ".cache", "herdr-webui"), { recursive: true });
  put(join(decoy, ".cache", "herdr-webui", "claude-usage.json"), claudeFile(0.99, 3600));
  put(join(decoy, ".cache", "herdr-webui", "ollama-usage.json"), ollamaCredits(0));
  mkdirSync(join(decoy, ".config", "herdr-webui"), { recursive: true });
  put(join(decoy, ".config", "herdr-webui", "settings.json"), { quotaGuard: { on: true, percent: 90 } });
  Object.assign(process.env, { HOME: decoy, XDG_CACHE_HOME: join(decoy, ".cache"), XDG_CONFIG_HOME: join(decoy, ".config"), PI_CODING_AGENT_DIR: decoy });
  try {
    const reads: string[] = [];
    const r = rig();
    put(r.paths.claude, claudeFile(0.1, 3600));
    const real = (await import("../lib/readbounded.ts")).readBounded;
    r.opts.read = (p, m, u) => { reads.push(p); return real(p, m, u); };
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    await turn({ turnIndex: 0 }, mkCtx("claude-bridge").ctx);
    await turn({ turnIndex: 0 }, mkCtx("ollama-cloud").ctx);
    assert.deepEqual(r.sleeps, [], "the decoy files (all over) were never read");
    assert.ok(reads.length > 0 && reads.every((p) => Object.values(r.paths).includes(p)), reads.join(","));
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("the source: allowed imports, no env/home/exec/network/write, no herdr:blocked, no status or model id in text", () => {
  const here = dirname(new URL(import.meta.url).pathname);
  const read = (p: string): string => readFileSync(p, "utf8");
  const allowed = new Set(["node:timers/promises"]);
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = read(file);
    for (const m of src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gms)) {
      const spec = m[2]!;
      if (spec.startsWith("node:")) { assert.ok(allowed.has(spec) || spec === "node:fs", `${file} imports ${spec}`); continue; }
      assert.ok(spec.startsWith("."), `${file}: only relative imports, got ${spec}`);
      walk(resolve(dirname(file), spec));
    }
    assert.ok(!/^\s*import\s+(?!type\b)[^;]*from "(?!node:|\.)/m.test(src), `${file}: no bare imports`);
  };
  walk(join(here, "quota-guard.ts"));
  const names = [...seen].map((f) => f.slice(resolve(here, "..", "..").length + 1)).sort();
  assert.deepEqual(names, ["deploy/lib/readbounded.ts", "deploy/quota-guard/paths.ts", "deploy/quota-guard/quota-guard.ts", "src/shared/quotaguard.ts", "src/shared/usage.ts"]);
  for (const f of seen) {
    // shared modules and the reader carry their own source tests; here: the guard and its path stub
    if (!/quota-guard\.ts$|paths\.ts$/.test(f)) continue;
    const code = read(f).replace(/\/\/.*$/gm, "");
    // NOTE [lc42]: `model?.id` is read for the twin lookup now, so it is NOT on the forbidden list;
    // the text safety is pinned by the setStatus/notify calls assertions below (only STATUS_KEY + a label)
    for (const bad of [/process\.env/, /homedir/, /child_process/, /\bfetch\(/, /writeFile/, /\bnode:net\b/, /herdr:blocked/, /\.status\b/, /\.overageStatus\b/, /\bunref\b/]) {
      assert.ok(!bad.test(code), `${f}: ${bad}`);
    }
  }
  const guard = read(join(here, "quota-guard.ts"));
  const calls = (name: string): string[] => [...guard.matchAll(new RegExp(`\\.${name}\\(([^)]*)\\)`, "g"))].map((m) => m[1]!);
  assert.ok(calls("setStatus").every((a) => a === "STATUS_KEY, label" || a === "STATUS_KEY, undefined"), `the status is a label or cleared, nothing else: ${calls("setStatus").join(" | ")}`);
  assert.deepEqual([...new Set(calls("notify"))], ['label, "warning"'], "notify carries the label only");
  // the guard calls setModel only behind a typeof guard and appendEntry only optional-chained (a load-time fake without either is fine)
  assert.ok(/typeof pi\.setModel !== "function"/.test(guard.replace(/\/\/.*$/gm, "")), "setModel is behind a typeof guard");
  assert.ok(/pi\.appendEntry\?\./.test(guard.replace(/\/\/.*$/gm, "")), "appendEntry is optional-chained");
});

// ---- [lc42] the failover: routes, switches, the home marker ---------------------------------------

const D = 86_400_000;
/** a radius file: `over` true = the plan credit spent, `stale` shifts checkedAt 16 min back */
const radiusReading = (over = false, opts: { checkedAt?: number; available?: number; overflow?: boolean } = {}): unknown => ({
  checkedAt: opts.checkedAt ?? NOW, periodEnd: NOW + 20 * D,
  allowance: 114, used: over ? 114 : 0, overflow: opts.overflow ?? false, available: opts.available ?? 0,
  tierModels: ["claude-opus-5-5", "glm-5.3"],
});
const twinOf = (p: string, id: string): { provider: string; id: string } => ({ provider: p, id });
/** the registry catalogue: which provider carries which model id (twins are matched by the EXACT id) */
const CATALOG: Record<string, readonly string[]> = {
  "claude-bridge": ["claude-opus-5-5", "claude-sonnet-5-5"],
  "ollama-cloud": ["glm-5.3", "glm-5.3-flash"],
  radius: ["claude-opus-5-5", "claude-sonnet-5-5", "glm-5.3", "glm-5.3-flash"],
};
const twinRegistry = (providers: readonly string[] = ["claude-bridge", "ollama-cloud", "radius"]): (p: string, id: string) => unknown =>
  (p, id) => providers.includes(p) && (CATALOG[p] ?? []).includes(id) ? twinOf(p, id) : undefined;
const markerEntry = (provider: string, modelId: string): unknown => ({ type: "custom", customType: "quota-guard-home", data: { provider, modelId } });
const clearedEntry = (): unknown => ({ type: "custom", customType: "quota-guard-home", data: { cleared: true } });
const SWITCHED = /^Switched to Radius until [A-Z][a-z]{2} \d\d [A-Z][a-z]{2} \d\d:\d\d \(guard 97 %\)$/;

test("[lc42] rule 1: a Claude session over its limit switches to the radius twin at once: setModel once, no sleep, marker appended", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  register(s.pi, r.opts);
  const u = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [[twinOf("radius", "claude-opus-5-5")]], "setModel once, with the exact twin");
  assert.deepEqual(r.sleeps, [], "no sleep: the switch IS the resume");
  assert.deepEqual(s.appended, [{ type: "quota-guard-home", data: { provider: "claude-bridge", modelId: "claude-opus-5-5" } }], "the home marker names the provider we came from");
  const sets = u.calls.filter((c) => c[0] === "set");
  assert.equal(sets.length, 1, "the switch status stays (not cleared)");
  assert.match(sets[0]![1]!, SWITCHED);
  const notes = u.calls.filter((c) => c[0] === "notify");
  assert.equal(notes.length, 1, "one notify per switch, no limiter");
  assert.equal(notes[0]![1], sets[0]![1]);
});

test("[lc42] rule 1 at any turnIndex; an Ollama primary switches the same way", async () => {
  const r = rig();
  put(r.paths.ollama, ollamaCredits(0));
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  register(s.pi, r.opts);
  const u = mkCtx("ollama-cloud", true, { id: "glm-5.3", registry: twinRegistry() });
  await s.turn({ turnIndex: 4 }, u.ctx);
  assert.deepEqual(s.setModels, [[twinOf("radius", "glm-5.3")]], "turn 4: the switch is the safe direction");
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(s.appended, [{ type: "quota-guard-home", data: { provider: "ollama-cloud", modelId: "glm-5.3" } }]);
});

test("[lc42] no radius reading (missing or stale) or no twin: waits exactly as today, no setModel", async () => {
  const mk = async (prep: (r2: Rig) => void, registry?: (p: string, id: string) => unknown): Promise<{ sleeps: number[]; models: unknown[][] }> => {
    const r = rig();
    put(r.paths.claude, claudeFile(0.99, 3600));
    prep(r);
    const s = stubPi();
    register(s.pi, r.opts);
    r.onSleep.fn = () => { put(r.paths.claude, claudeFile(0.1, 3600, r.clock.t)); }; // the test must end
    const u = mkCtx("claude-bridge", true, ...(registry !== undefined ? [{ registry }] : []));
    await s.turn({ turnIndex: 0 }, u.ctx);
    return { sleeps: r.sleeps, models: s.setModels };
  };
  let out = await mk(() => {}, twinRegistry()); // no radius file at all
  assert.ok(out.sleeps.length > 0, "missing radius file: wait as today");
  assert.deepEqual(out.models, [], "never a switch");
  out = await mk((r) => put(r.paths.radius, radiusReading(false, { checkedAt: NOW - 16 * 60_000 })), twinRegistry()); // stale
  assert.ok(out.sleeps.length > 0, "stale radius: unknown never counts as room");
  assert.deepEqual(out.models, []);
  out = await mk((r) => put(r.paths.radius, radiusReading(true)), twinRegistry()); // radius over
  assert.ok(out.sleeps.length > 0, "radius over: wait as today");
  assert.deepEqual(out.models, []);
  out = await mk((r) => put(r.paths.radius, radiusReading()), twinRegistry([])); // no radius twin in the registry
  assert.ok(out.sleeps.length > 0, "no twin: wait as today");
  assert.deepEqual(out.models, [], "the twin is looked up, never assumed");
});

test("[lc42] rule 7: setModel false or a throwing setModel -> stay put and wait as today (one attempt only)", async () => {
  const mk = async (bad: (m: unknown) => Promise<boolean> | boolean): Promise<{ sleeps: number[]; models: unknown[][] }> => {
    const r = rig();
    put(r.paths.claude, claudeFile(0.99, 3600));
    put(r.paths.radius, radiusReading());
    const s = stubPi({ setModel: bad });
    register(s.pi, r.opts);
    r.onSleep.fn = () => { put(r.paths.claude, claudeFile(0.1, 3600, r.clock.t)); };
    await s.turn({ turnIndex: 0 }, mkCtx("claude-bridge", true, { registry: twinRegistry() }).ctx);
    return { sleeps: r.sleeps, models: s.setModels };
  };
  let out = await mk(async () => false);
  assert.equal(out.models.length, 1, "one attempt");
  assert.ok(out.sleeps.length > 0, "false -> wait as today");
  out = await mk(async () => { throw new Error("nope"); });
  assert.equal(out.models.length, 1);
  assert.ok(out.sleeps.length > 0, "a throw -> wait as today");
  // a pi WITHOUT setModel (an old host): stay put, wait, never a throw
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  const piOnOnly = { on: s.pi.on } as unknown as typeof s.pi;
  register(piOnOnly, r.opts);
  r.onSleep.fn = () => { put(r.paths.claude, claudeFile(0.1, 3600, r.clock.t)); };
  await s.turn({ turnIndex: 0 }, mkCtx("claude-bridge", true, { registry: twinRegistry() }).ctx);
  assert.deepEqual(s.setModels, [], "no setModel on the pi: no attempt");
  assert.ok(r.sleeps.length > 0, "waits as today");
});

test("[lc42] rule 3: return at turn 0 with home room switches home and appends the cleared marker; turn 1 only runs", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.5, 3600)); // home has room
  put(r.paths.radius, radiusReading()); // radius has room too
  const s = stubPi();
  register(s.pi, r.opts);
  // the marker was written by an earlier session (rebuilt from the branch at session_start)
  const branch: unknown[] = [markerEntry("claude-bridge", "claude-opus-5-5")];
  const u = mkCtx("radius", true, { registry: twinRegistry(), branch });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [[twinOf("claude-bridge", "claude-opus-5-5")]], "back home at turn 0");
  assert.deepEqual(r.sleeps, [], "no wait");
  assert.deepEqual(s.appended, [{ type: "quota-guard-home", data: { cleared: true } }], "the marker is cleared");
  const sets = u.calls.filter((c) => c[0] === "set");
  assert.equal(sets.length, 1);
  assert.equal(sets[0]![1], "Back on Claude");
  // turn 1: the next prompt's turn 0 switches; this turn runs
  const v = mkCtx("radius", true, { registry: twinRegistry(), branch });
  await s.turn({ turnIndex: 1 }, v.ctx);
  assert.deepEqual(s.setModels.length, 1, "no second switch at turn 1");
  assert.deepEqual(r.sleeps, [], "runs, no wait");
});

test("[lc42] rule 3: home unknown or the hysteresis gap -> stays on radius (run); radius over + home over -> waits until the earlier end", async () => {
  const r = rig();
  put(r.paths.radius, radiusReading()); // radius has room
  const s = stubPi();
  register(s.pi, r.opts);
  const branch: unknown[] = [markerEntry("claude-bridge", "claude-opus-5-5")];
  // no Claude file at all: home unknown
  const u = mkCtx("radius", true, { registry: twinRegistry(), branch });
  await s.sessionStart({}, u.ctx); // the marker from the branch enters the closure
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "an unknown home never counts as room");
  assert.deepEqual(r.sleeps, [], "keeps running on radius");
  // the hysteresis gap: home at 96 % (under 97, over 95) while radius has room
  put(r.paths.claude, claudeFile(0.96, 3600));
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "one point short of the guard is not room");
  assert.deepEqual(r.sleeps, []);
  // radius over + home over: wait until the earlier end (the 5h end wins over the period end)
  put(r.paths.claude, claudeFile(0.99, 3600));
  put(r.paths.radius, radiusReading(true));
  r.onSleep.fn = () => { put(r.paths.radius, radiusReading(false)); }; // the test must end
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "no switch while both are over");
  assert.ok(r.sleeps.length > 0, "waits");
  assert.match(u.calls.find((c) => c[0] === "set")![1]!, /^Waiting for Claude and Radius quota until /);
});

test("[lc42] rule 5: a hand-picked radius session (no marker) is untouched while radius has room; an exhausted one escapes to the first roomy primary at turn 0", async () => {
  const r = rig();
  put(r.paths.radius, radiusReading()); // room
  const s = stubPi();
  register(s.pi, r.opts);
  const u = mkCtx("radius", true, { registry: twinRegistry(), branch: [] });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "a hand-picked radius model stays");
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(s.appended, [], "no marker, no cleared entry");
  // exhausted: escape to the first primary with room, in PRIMARIES order
  put(r.paths.claude, claudeFile(0.5, 3600));
  put(r.paths.ollama, ollamaCredits(30));
  put(r.paths.radius, radiusReading(true));
  const v = mkCtx("radius", true, { registry: twinRegistry(), branch: [] });
  await s.turn({ turnIndex: 0 }, v.ctx);
  assert.deepEqual(s.setModels, [[twinOf("claude-bridge", "claude-opus-5-5")]], "claude-bridge is first in PRIMARIES");
  assert.deepEqual(s.appended, [{ type: "quota-guard-home", data: { cleared: true } }], "the escape clears nothing (there was no marker) but records the hand-over");
  assert.deepEqual(r.sleeps, []);
  // none has room: wait until the radius period end (re-decided every slice)
  put(r.paths.claude, claudeFile(0.99, 3600));
  const w = mkCtx("radius", true, { registry: twinRegistry(), branch: [] });
  r.onSleep.fn = () => { put(r.paths.radius, radiusReading(false)); };
  await s.turn({ turnIndex: 0 }, w.ctx);
  assert.ok(r.sleeps.length > 0, "waits until the period end");
  assert.match(w.calls.find((c) => c[0] === "set")![1]!, /^Waiting for Radius quota until /);
});

test("[lc42] a marker of another model id, another branch or a non-primary provider is ignored", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.5, 3600)); // home would have room
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  register(s.pi, r.opts);
  // another model id: not THIS session's marker
  let u = mkCtx("radius", true, { registry: twinRegistry(), branch: [markerEntry("claude-bridge", "claude-sonnet-5-5")] });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "the marker of another model id is not ours");
  assert.deepEqual(r.sleeps, [], "radius has room: runs");
  // a non-primary marker provider is not a home
  u = mkCtx("radius", true, { registry: twinRegistry(), branch: [markerEntry("openai", "claude-opus-5-5")] });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "openai is no primary: no home");
  // garbage on the branch: nothing, never a throw
  u = mkCtx("radius", true, { registry: twinRegistry(), branch: [null, 5, "x", { customType: "quota-guard-home", data: "x" }, { customType: "other", data: { provider: "claude-bridge", modelId: "claude-opus-5-5" } }] });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, []);
  // the latest entry wins: a cleared marker after a set one
  u = mkCtx("radius", true, { registry: twinRegistry(), branch: [markerEntry("claude-bridge", "claude-opus-5-5"), clearedEntry()] });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "cleared wins: hand-picked rules; radius has room -> run");
});

test("[lc42] a foreign model_select clears the marker (the owner moved the session by hand); the own one inside setModel does not", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  register(s.pi, r.opts);
  const u = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, u.ctx); // switches to radius, marker appended
  assert.deepEqual(s.appended, [{ type: "quota-guard-home", data: { provider: "claude-bridge", modelId: "claude-opus-5-5" } }]);
  assert.deepEqual(s.setModels.length, 1);
  // the owner picks another model by hand: the marker is released
  s.modelSelect({ model: { provider: "radius", id: "glm-5.3" } }, u.ctx);
  assert.deepEqual(s.appended[1], { type: "quota-guard-home", data: { cleared: true } }, "the cleared entry is appended");
  // a radius session with home room now does NOT switch home (no marker): runs
  put(r.paths.claude, claudeFile(0.5, 3600));
  const v = mkCtx("radius", true, { registry: twinRegistry(), id: "glm-5.3" });
  await s.turn({ turnIndex: 0 }, v.ctx);
  assert.deepEqual(s.setModels.length, 1, "no switch home: the session was released");
  assert.deepEqual(r.sleeps, [], "and no wait: radius has room");
  // [lc42 fix 7] the SAME model id as the (old) marker, home room, turn 0: STILL no switch.
  // This row fails if the `home = undefined` release in the foreign model_select branch
  // is removed: the matching id would resurrect the home switch.
  const w = mkCtx("radius", true, { registry: twinRegistry(), id: "claude-opus-5-5" });
  await s.turn({ turnIndex: 0 }, w.ctx);
  assert.equal(s.setModels.length, 1, "the marker's own model id does not resurrect the home switch");
  assert.deepEqual(r.sleeps, [], "and no wait");
});

test("[lc42 fix] a live switch status line is cleared at the next turn that routes run, and by a foreign model_select", async () => {
  // row 1: the switch stays for ITS turn (rule 1), the NEXT turn that routes run clears it
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  register(s.pi, r.opts);
  const u = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, u.ctx); // switches: the status line stays for the turn
  assert.match(u.calls.find((c) => c[0] === "set")![1]!, SWITCHED);
  put(r.paths.claude, claudeFile(0.5, 3600, r.clock.t)); // home has room again
  const v = mkCtx("radius", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 1 }, v.ctx); // routes run (a return switch waits for turn 0)
  assert.equal(s.setModels.length, 1, "no second switch");
  assert.deepEqual(v.calls.filter((c) => c[0] === "set"), [["set", undefined]], "the leftover switch status is cleared at the run turn");
  // row 2: a foreign model_select clears it too
  const r2 = rig();
  put(r2.paths.claude, claudeFile(0.99, 3600));
  put(r2.paths.radius, radiusReading());
  const s2 = stubPi();
  register(s2.pi, r2.opts);
  const u2 = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s2.turn({ turnIndex: 0 }, u2.ctx); // switches: a live status line
  const u3 = mkCtx("radius", true, { registry: twinRegistry() });
  s2.modelSelect({ model: { provider: "radius", id: "glm-5.3" } }, u3.ctx); // the owner moves by hand
  assert.deepEqual(u3.calls.filter((c) => c[0] === "set"), [["set", undefined]], "the foreign select clears the switch status");
});

test("[lc42] session_tree rebuilds the home marker from the branch", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.5, 3600));
  put(r.paths.radius, radiusReading());
  const s = stubPi();
  register(s.pi, r.opts);
  const u = mkCtx("radius", true, { registry: twinRegistry() });
  // nothing on the branch: no home, radius has room -> run
  await s.sessionTree({}, mkCtx("radius", true, { registry: twinRegistry(), branch: [] }).ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "no marker: a hand-picked session is untouched");
  // the branch gains a marker (e.g. a compaction rewrite): session_tree picks it up
  const withMarker = mkCtx("radius", true, { registry: twinRegistry(), branch: [markerEntry("claude-bridge", "claude-opus-5-5")] });
  await s.sessionTree({}, withMarker.ctx);
  const v = mkCtx("radius", true, { registry: twinRegistry(), branch: [markerEntry("claude-bridge", "claude-opus-5-5")] });
  await s.turn({ turnIndex: 0 }, v.ctx);
  assert.deepEqual(s.setModels, [[twinOf("claude-bridge", "claude-opus-5-5")]], "the marker counts after the tree change");
});

test("[lc42] failover off: exactly today (no switch) and a radius session is NOT guarded", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600));
  put(r.paths.radius, radiusReading());
  put(r.paths.settings, { quotaGuard: { on: true, percent: 97 }, quotaFailover: "off" });
  const s = stubPi();
  register(s.pi, r.opts);
  r.onSleep.fn = () => { put(r.paths.claude, claudeFile(0.1, 3600, r.clock.t)); };
  await s.turn({ turnIndex: 0 }, mkCtx("claude-bridge", true, { registry: twinRegistry() }).ctx);
  assert.deepEqual(s.setModels, [], "off: never a switch");
  assert.ok(r.sleeps.length > 0, "off: the wait is today's");
  // a radius session is not guarded at all: even an exhausted radius runs
  put(r.paths.radius, radiusReading(true));
  const slept = r.sleeps.length;
  const u = mkCtx("radius", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "no switch either way");
  assert.equal(r.sleeps.length, slept, "no NEW wait for the radius session");
  // quotaGuard.on = false overrides everything: no switch, no wait
  put(r.paths.settings, { quotaGuard: { on: false, percent: 97 }, quotaFailover: "return" });
  const v = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, v.ctx);
  assert.deepEqual(s.setModels, []);
  assert.equal(r.sleeps.length, slept, "the guard off: run");
});

test("[lc42] a switch notify is never dropped by the 10-minute wait limiter", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.99, 3600)); // over: waits
  // no radius file yet: the first decision waits (and notifies)
  const s = stubPi();
  register(s.pi, r.opts);
  r.onSleep.fn = () => { put(r.paths.radius, radiusReading()); }; // the file appears mid-wait
  const u = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.ok(r.sleeps.length >= 1, "waited at least one slice");
  assert.deepEqual(s.setModels, [[twinOf("radius", "claude-opus-5-5")]], "the re-decided switch was executed once");
  const notes = u.calls.filter((c) => c[0] === "notify").map((c) => c[1]!);
  assert.equal(notes.length, 2, "the wait notify AND the switch notify");
  assert.match(notes[0]!, /^Waiting for Claude quota until /);
  assert.match(notes[1]!, SWITCHED);
});

test("[lc42] stay mode: on radius with home room, the switch waits for turn 0; at turn 1 it runs", async () => {
  const r = rig();
  put(r.paths.claude, claudeFile(0.5, 3600));
  put(r.paths.radius, radiusReading(true)); // radius over
  put(r.paths.settings, { quotaGuard: { on: true, percent: 97 }, quotaFailover: "stay" });
  const s = stubPi();
  register(s.pi, r.opts);
  const branch: unknown[] = [markerEntry("claude-bridge", "claude-opus-5-5")];
  const u = mkCtx("radius", true, { registry: twinRegistry(), branch });
  await s.sessionStart({}, u.ctx);
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [[twinOf("claude-bridge", "claude-opus-5-5")]], "radius over + home room + turn 0: home");
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(s.appended, [{ type: "quota-guard-home", data: { cleared: true } }]);
  const v = mkCtx("radius", true, { registry: twinRegistry(), branch });
  await s.turn({ turnIndex: 2 }, v.ctx);
  assert.equal(s.setModels.length, 1, "turn 2: no second switch");
  assert.deepEqual(r.sleeps.slice(-1), [], "and no wait: the next prompt's turn 0 switches");
});

test("[lc42] registering with paths lacking radius behaves like today; a pi without setModel/appendEntry registers fine", async () => {
  const d = tmp();
  const paths: GuardPaths = { claude: join(d, "claude-usage.json"), ollama: join(d, "ollama-usage.json"), settings: join(d, "settings.json") };
  put(paths.claude, claudeFile(0.99, 3600));
  put(paths.settings, { quotaGuard: { on: true, percent: 97 }, quotaFailover: "return" });
  const clock = { t: NOW };
  const sleeps: number[] = [];
  const s = stubPi();
  register(s.pi, {
    paths, uid: me, now: () => clock.t,
    sleep: async (ms, wake) => { sleeps.push(ms); if (!wake.aborted) clock.t += ms; put(paths.claude, claudeFile(0.1, 3600, clock.t)); },
  });
  const u = mkCtx("claude-bridge", true, { registry: twinRegistry() });
  await s.turn({ turnIndex: 0 }, u.ctx);
  assert.deepEqual(s.setModels, [], "no radius path: never a switch");
  assert.ok(sleeps.length > 0, "waits exactly as today");
  // a pi with only `on` (the installer's load check shape) registers without a throw
  const load = { on: (_e: string, _f: unknown) => { void 0; } } as unknown as PiLike;
  register(load, { paths, uid: me, now: () => clock.t });
  // appendEntry throwing at load: never called at load, so no throw
  const boom = { on: () => { void 0; }, appendEntry: () => { throw new Error("boom"); } } as unknown as PiLike;
  register(boom, { paths, uid: me, now: () => clock.t });
});
