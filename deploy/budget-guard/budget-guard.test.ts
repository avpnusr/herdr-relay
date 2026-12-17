// Unit tests of the budget guard extension against a stub pi: injected clock, sleep and read, temp
// state files, decoy env. Fixtures are written 0600 through chmod (umask-proof). Nothing here touches
// the real home. The guard waits at turn_start while herdr-webui has the session's budget paused,
// appends the herdr-session marker on session_start, and fails open on anything it does not understand.
import { tmpDir } from "../../src/server/testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import guardDefault, { register, type BudgetCtx, type BudgetPiLike, type BudgetRegisterOpts } from "./budget-guard.ts";
import { STATE_STALE_MS, serializeBudgetStateFile } from "../../src/shared/budgets.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = tmpDir("hw-bg-"); dirs.push(d); return d; };
const me = process.getuid!(); // the uid VALUE, not the function
const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime(); // local noon, like the server's clock
const M = "2026-12";

type Handler = (e: unknown, ctx: BudgetCtx) => Promise<void> | void;
interface Rig2 {
  pi: BudgetPiLike;
  events: () => string[];
  turn: Handler;
  shutdown: Handler;
  sessionStart: Handler;
  appended: Array<{ type: string; data: unknown }>;
}
const stubPi = (): Rig2 => {
  const h = new Map<string, Handler[]>();
  const appended: Array<{ type: string; data: unknown }> = [];
  const rig: Rig2 = {
    pi: {
      on: (ev, fn) => { h.set(ev, [...(h.get(ev) ?? []), fn]); },
      appendEntry: (type, data) => { appended.push({ type, data }); },
    },
    events: () => [...h.keys()].sort(),
    turn: (e, ctx) => h.get("turn_start")![0]!(e, ctx),
    shutdown: (e, ctx) => h.get("session_shutdown")![0]!(e, ctx),
    sessionStart: (e, ctx) => h.get("session_start")![0]!(e, ctx),
    appended,
  };
  return rig;
};

/** the state file content, fresh by default (at = NOW) */
const stateText = (o: { month?: string; paused?: string[]; at?: unknown } = {}): string =>
  serializeBudgetStateFile({ v: 1, at: (o.at ?? NOW) as number, month: o.month ?? M, paused: o.paused ?? ["sess1"], notified: {} });
const putState = (file: string, text: string, mode = 0o600): string => {
  writeFileSync(file, text);
  chmodSync(file, mode);
  return file;
};

interface Rig { state: string; clock: { t: number }; sleeps: number[]; onSleep: { fn: (i: number) => void }; reads: Array<{ path: string; maxBytes: number; uid: number | undefined; mask: number | undefined }>; opts: BudgetRegisterOpts }
const rig = (over: Partial<BudgetRegisterOpts> = {}, name = "sess1"): Rig => {
  const state = join(tmp(), "budget-state.json");
  const clock = { t: NOW };
  const sleeps: number[] = [];
  const reads: Array<{ path: string; maxBytes: number; uid: number | undefined; mask: number | undefined }> = [];
  const onSleep = { fn: (_i: number): void => {} };
  const opts: BudgetRegisterOpts = {
    paths: { state }, env: { HERDR_SESSION: name }, uid: me, now: () => clock.t,
    sleep: async (ms, wake) => {
      const i = sleeps.length;
      sleeps.push(ms);
      // a guard against a spinning mutant (an evaluation that never leaves the loop would
      // otherwise sleep forever): a green run never comes close to 60 slices in one turn
      if (i >= 60) throw new Error("sleep guard: too many slices in one turn");
      onSleep.fn(i);
      if (!wake.aborted) clock.t += ms;
    },
    // the REAL reader by default, but recorded: the mask test flips to the recording fake
    read: (p, mb, u, m) => { reads.push({ path: p as string, maxBytes: mb, uid: u, mask: m }); return mkRealRead()(p, mb, u, m); },
    ...over,
  };
  return { state, clock, sleeps, onSleep, reads, opts };
};
const mkRealRead = (): typeof import("../lib/readbounded.ts").readBounded => {
  // import lazily to keep the recording wrapper simple
  return realRead;
};
import { readBounded as realRead } from "../lib/readbounded.ts";

interface Ui { calls: Array<["set" | "notify", string | undefined]>; ctx: BudgetCtx; ctrl: AbortController }
const mkCtx = (hasUI = true): Ui => {
  const calls: Ui["calls"] = [];
  const ctrl = new AbortController();
  const ctx: BudgetCtx = {
    signal: ctrl.signal, hasUI,
    ui: { setStatus: (_k, t) => { calls.push(["set", t]); }, notify: (m) => { calls.push(["notify", m]); } },
  };
  return { calls, ctx, ctrl };
};
const sleepsOfRig = (r: Rig): number[] => r.sleeps;
const TEXT = "budget: paused (herdr-webui) - open Settings > Quota to continue";

test("session_start appends the marker with the env name", () => {
  const { opts } = rig();
  const { pi, sessionStart, appended } = stubPi();
  register(pi, opts);
  sessionStart({}, mkCtx().ctx);
  assert.deepEqual(appended, [{ type: "herdr-session", data: { name: "sess1" } }]);
});

test("an invalid or missing env name appends nothing", () => {
  for (const name of ["../x", "a..b", "", "a".repeat(65)]) {
    const { opts } = rig({}, name);
    const { pi, sessionStart, appended } = stubPi();
    register(pi, opts);
    sessionStart({}, mkCtx().ctx);
    assert.deepEqual(appended, [], name);
  }
  // a provided env object with no name: NOTHING falls back to the real process env (isolation)
  const { opts } = rig({ env: {} });
  const { pi, sessionStart, appended } = stubPi();
  register(pi, opts);
  sessionStart({}, mkCtx().ctx);
  assert.deepEqual(appended, [], "a missing name in a provided env appends nothing");
});

test("a second session_start appends again", () => {
  const { opts } = rig();
  const { pi, sessionStart, appended } = stubPi();
  register(pi, opts);
  sessionStart({}, mkCtx().ctx);
  sessionStart({}, mkCtx().ctx);
  assert.equal(appended.length, 2, "every time, no dedupe");
});

test("a paused own session waits (status set) and leaves when the file no longer lists it (status cleared)", async () => {
  const r = rig();
  putState(r.state, stateText());
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  r.onSleep.fn = () => { putState(r.state, stateText({ paused: [] })); }; // the pause is lifted while we sleep
  await turn({}, u.ctx);
  assert.ok(r.sleeps.length >= 1, "it waited");
  assert.deepEqual(u.calls, [["set", TEXT], ["notify", TEXT], ["set", undefined]], "the status was set, said once and cleared");
});

test("another session in paused does not wait", async () => {
  const r = rig();
  putState(r.state, stateText({ paused: ["other"] }));
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  await turn({}, u.ctx);
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(u.calls, []);
});

test("no file / corrupt file / 0644 file / 0640 file / foreign uid / file over 64 KiB / stale file (601 s) / at = now + 1 h / at = \"x\" / at missing / a bad month / another month: the turn runs at once", async () => {
  const cases: Array<[string, (r: Rig) => void]> = [
    ["no file", () => {}],
    ["corrupt file", (r) => putState(r.state, "{not json")],
    ["0644 file", (r) => putState(r.state, stateText(), 0o644)],
    ["0640 file", (r) => putState(r.state, stateText(), 0o640)],
    ["file over 64 KiB", (r) => putState(r.state, stateText() + " ".repeat(70_000))],
    ["stale file (601 s)", (r) => putState(r.state, stateText({ at: NOW - (STATE_STALE_MS + 1000) }))],
    ["at = now + 1 h", (r) => putState(r.state, stateText({ at: NOW + 3_600_000 }))],
    ['at = "x"', (r) => putState(r.state, `{"v":1,"at":"x","month":"${M}","paused":["sess1"],"notified":{}}`)],
    ["at missing", (r) => putState(r.state, `{"v":1,"month":"${M}","paused":["sess1"],"notified":{}}`)],
    ["a bad month", (r) => putState(r.state, stateText({ month: "2026-1x" }))],
    ["another month", (r) => putState(r.state, stateText({ month: "2026-11" }))],
  ];
  for (const [name, mk] of cases) {
    const r = rig();
    mk(r);
    const { pi, turn } = stubPi();
    register(pi, r.opts);
    const u = mkCtx();
    await turn({}, u.ctx);
    assert.deepEqual(r.sleeps, [], name);
    assert.deepEqual(u.calls, [], name);
  }
  // the foreign uid is a fake: a private file read with ANOTHER uid is refused
  const r = rig({ uid: me + 1 });
  putState(r.state, stateText());
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  await turn({}, u.ctx);
  assert.deepEqual(r.sleeps, [], "foreign uid");
  assert.deepEqual(u.calls, [], "foreign uid");
});

test("a month change during the wait ends it", async () => {
  const r = rig();
  putState(r.state, stateText());
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  r.onSleep.fn = () => { putState(r.state, stateText({ month: "2026-11" })); }; // the month rolled over while we slept
  await turn({}, u.ctx);
  assert.equal(r.sleeps.length, 1, "exactly one slice, then out");
  assert.deepEqual(u.calls, [["set", TEXT], ["notify", TEXT], ["set", undefined]]);
});

test("an abort of ctx.signal ends the wait and clears the status", async () => {
  const r = rig();
  putState(r.state, stateText());
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  r.onSleep.fn = () => u.ctrl.abort(); // the owner stops the turn while the guard sleeps
  await turn({}, u.ctx);
  assert.equal(r.sleeps.length, 1);
  assert.deepEqual(u.calls, [["set", TEXT], ["notify", TEXT], ["set", undefined]]);
});

test("session_shutdown aborts a live wait", async () => {
  const r = rig();
  putState(r.state, stateText());
  const { pi, turn, shutdown } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  r.onSleep.fn = () => shutdown({}, u.ctx); // the session ends while the guard sleeps
  await turn({}, u.ctx);
  assert.equal(r.sleeps.length, 1);
  assert.deepEqual(u.calls, [["set", TEXT], ["notify", TEXT], ["set", undefined]], "the status is cleared on every exit");
});

test("the notify happens once per 10 minutes", async () => {
  const r = rig();
  putState(r.state, stateText());
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  // wait 1: notify once; the pause is lifted during the sleep
  r.onSleep.fn = () => putState(r.state, stateText({ paused: [] }));
  await turn({}, u.ctx);
  // wait 2 five minutes later: still inside the spacing, no second notify
  r.clock.t += 5 * 60_000;
  r.onSleep.fn = () => { putState(r.state, stateText({ at: r.clock.t, paused: ["sess1"] })); r.onSleep.fn = () => putState(r.state, stateText({ at: r.clock.t, paused: [] })); };
  putState(r.state, stateText({ at: r.clock.t })); // fresh: 5 min is inside the 10 min staleness
  await turn({}, u.ctx);
  // wait 3 eleven minutes after the first: the spacing is over, it notifies again
  r.clock.t += 11 * 60_000;
  r.onSleep.fn = () => putState(r.state, stateText({ at: r.clock.t, paused: [] }));
  putState(r.state, stateText({ at: r.clock.t })); // fresh again: only the notify SPACING is over
  await turn({}, u.ctx);
  assert.deepEqual(u.calls.filter((c) => c[0] === "notify").length, 2, "5 min: silent; 11 min: said again");
  assert.ok(u.calls.every((c) => c[0] !== "notify" || c[1] === TEXT));
});

test("no paths: nothing registered (and the repo default export registers nothing)", () => {
  const a = stubPi();
  register(a.pi, { paths: undefined });
  assert.deepEqual(a.events(), []);
  const b = stubPi();
  guardDefault(b.pi); // the repo stub paths.ts: PATHS is undefined
  assert.deepEqual(b.events(), []);
});

test("a throwing read or sleep never throws into pi", async () => {
  const r = rig({ read: (() => { throw new Error("boom"); }) as typeof realRead });
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  await assert.doesNotReject(Promise.resolve(turn({}, mkCtx().ctx)));
  const r2 = rig();
  putState(r2.state, stateText());
  const { pi: pi2, turn: turn2 } = stubPi();
  register(pi2, { ...r2.opts, sleep: async () => { throw new Error("boom"); } });
  await assert.doesNotReject(Promise.resolve(turn2({}, mkCtx().ctx)));
});

test("P2-1 env isolation: a provided env {} never falls back to the real process env", async () => {
  const real = process.env.HERDR_SESSION; // this process may run inside a herdr pane
  process.env.HERDR_SESSION = "real-pane";
  try {
    // session_start: no append from the REAL pane's name ...
    const r = rig({ env: {} });
    const { pi, sessionStart, turn, appended } = stubPi();
    register(pi, r.opts);
    sessionStart({}, mkCtx().ctx);
    assert.deepEqual(appended, [], "the process env is not consulted when an env object is provided");
    // ... and turn_start: no wait either (an invalid/missing own name always runs, and does not even read)
    const u = mkCtx();
    await turn({}, u.ctx);
    assert.deepEqual(r.sleeps, []);
    assert.deepEqual(u.calls, []);
  } finally {
    if (real === undefined) delete process.env.HERDR_SESSION;
    else process.env.HERDR_SESSION = real;
  }
});

test("P2-2 the slice ends when the file goes stale: 595 s old sleeps <= 5 s, a fresh file sleeps 30 s", async () => {
  const r = rig();
  putState(r.state, stateText({ at: NOW - 595_000 })); // stale in 5 s
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  const u = mkCtx();
  r.onSleep.fn = () => putState(r.state, stateText({ paused: [] })); // the pause is lifted meanwhile
  await turn({}, u.ctx);
  assert.ok(r.sleeps.length >= 1);
  assert.ok(r.sleeps[0]! <= 5000, `the first slice ends at the staleness boundary, got ${r.sleeps[0]}`);
  // a fresh file sleeps the full 30 s
  const r2 = rig();
  putState(r2.state, stateText()); // at = NOW
  const { pi: pi2, turn: turn2 } = stubPi();
  register(pi2, r2.opts);
  const u2 = mkCtx();
  r2.onSleep.fn = () => putState(r2.state, stateText({ paused: [] }));
  await turn2({}, u2.ctx);
  assert.equal(r2.sleeps[0], 30_000, `a fresh file sleeps the full slice, got ${r2.sleeps[0]}`);
});

test("the file is read with mask 0o077, the cap 64 KiB and the own uid", async () => {
  const r = rig();
  putState(r.state, stateText({ paused: [] })); // run at once, but read once
  const { pi, turn } = stubPi();
  register(pi, r.opts);
  await turn({}, mkCtx().ctx);
  assert.equal(r.reads.length, 1);
  assert.equal(r.reads[0]!.path, r.state);
  assert.equal(r.reads[0]!.maxBytes, 65_536);
  assert.equal(r.reads[0]!.uid, me);
  assert.equal(r.reads[0]!.mask, 0o077);
});
