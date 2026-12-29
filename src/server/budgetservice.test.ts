// [lc55 T3] the budget service: joins the monthly scanner, the pure evaluator and the
// settings, writes the state file the pi extension obeys, delivers the pushes and
// answers get() for the Quota tab. Fakes for scanner/settings/clock, a REAL temp stateDir.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Budgets, BudgetAnswer, Notified } from "../shared/budgets.ts";
import { parseBudgetStateFile } from "../shared/budgets.ts";
import type { MonthResult } from "./usagemonth.ts";
import { decide, type BudgetEvent } from "./budgets.ts";
import { createBudgetService, FLOOR_FILE, STATE_FILE, BUDGET_CAP_PER_HOUR } from "./budgetservice.ts";

const M = "2026-12";
const M2 = "2027-01";

// ---- fakes ----
interface World {
  t: number;
  spend: Record<string, number>;
  unpricedReplies: number;
  budgets: Budgets;
  partial: boolean;
  reading: boolean;
  month: string;
  scans: number;
  quiet: unknown | undefined;
  pushUp: boolean;
  budgetOk: boolean;
  deliverOk: boolean;
  delivered: BudgetEvent[];
  takes: number;
  audits: Array<{ event: string; fields: Record<string, string | number> }>;
  sessions: { name: string; container: boolean }[];
  listeners: Array<() => void>;
}
const mkWorld = (o?: Partial<World>): World => ({
  t: 1_000_000,
  spend: { a: 150 },
  unpricedReplies: 0,
  budgets: { sessions: { a: { limit: 100 } } },
  partial: false,
  reading: false,
  month: M,
  scans: 0,
  quiet: undefined,
  pushUp: true,
  budgetOk: true,
  deliverOk: true,
  delivered: [],
  takes: 0,
  audits: [],
  sessions: [],
  listeners: [],
  ...o,
});
const mkSvc = (w: World, stateDir: string) =>
  createBudgetService({
    scanner: {
      scan: async (): Promise<MonthResult> => {
        w.scans++;
        return { month: w.month, spend: new Map(Object.entries(w.spend)), unpricedReplies: w.unpricedReplies, partial: w.partial, reading: w.reading, at: w.t };
      },
    },
    settings: {
      get: () => ({ budgets: w.budgets }),
      onChange: (fn: () => void) => {
        w.listeners.push(fn);
        return () => {
          const i = w.listeners.indexOf(fn);
          if (i >= 0) w.listeners.splice(i, 1);
        };
      },
    },
    stateDir,
    sessions: () => w.sessions,
    quietReason: () => w.quiet,
    pushAvailable: () => w.pushUp,
    budget: { take: () => { w.takes++; return w.budgetOk; } },
    deliver: (e: BudgetEvent) => {
      w.delivered.push(e);
      return w.deliverOk;
    },
    audit: (event: string, fields: Record<string, string | number>) => { w.audits.push({ event, fields }); },
    now: () => w.t,
  });
const emitChange = (w: World): void => { for (const fn of [...w.listeners]) fn(); };
const rawState = (dir: string): string => readFileSync(join(dir, STATE_FILE), "utf8");
const stateOf = (dir: string): ReturnType<typeof parseBudgetStateFile> => parseBudgetStateFile(rawState(dir));

test("a limit reached writes paused, month and at to the state file (mode 0600 in a 0700 dir)", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const stateDir = join(dir, "state"); // a FRESH dir: the service creates it, and it must be private
    const svc = mkSvc(w, stateDir);
    const a: BudgetAnswer = await svc.get();
    assert.equal(a.month, M);
    assert.equal(a.partial, false);
    assert.equal(a.reading, false);
    assert.deepEqual(a.rows[0], { session: "a", spent: 150, limit: 100, state: "paused" });
    const st = statSync(join(stateDir, STATE_FILE));
    assert.equal(st.mode & 0o777, 0o600);
    assert.equal(statSync(stateDir).mode & 0o777, 0o700, "the created dir is private");
    const s = stateOf(stateDir);
    assert.deepEqual(s?.paused, ["a"]);
    assert.equal(s?.month, M);
    assert.equal(s?.at, w.t);
    assert.deepEqual(s?.notified, { a: { month: M, warn: true, reached: true } });
    assert.deepEqual(w.audits, [{ event: "budget_alert", fields: { kind: "reached", session: "a" } }]);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("[lc130-b1] the month answer carries unpricedReplies so a limit can say it cannot see those replies", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ spend: { a: 0 }, unpricedReplies: 9 });
    const a = await mkSvc(w, dir).get();
    assert.equal(a.unpricedReplies, 9);
    assert.deepEqual(a.rows.find((r) => r.session === "a"), { session: "a", spent: 0, limit: 100, state: "ok" });
    const w0 = mkWorld({ spend: { a: 1 }, unpricedReplies: 0 });
    assert.equal((await mkSvc(w0, dir).get()).unpricedReplies, 0, "zero is sent when the month is fully priced");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a push is delivered once and marked notified (also in the file)", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(w.delivered, [{ kind: "reached", session: "a", limit: 100 }]);
    assert.deepEqual(w.audits, [{ event: "budget_alert", fields: { kind: "reached", session: "a" } }]);
    await svc.get(); // the same evaluation again: nothing new to deliver
    assert.equal(w.delivered.length, 1);
    const s = stateOf(dir);
    assert.deepEqual(s?.notified, { a: { month: M, warn: true, reached: true } });
    assert.deepEqual(s?.paused, ["a"]);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("during quiet hours nothing is delivered and nothing is marked, after they end it is delivered once", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ quiet: "quiet hours" });
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(w.delivered, []);
    assert.deepEqual(stateOf(dir)?.notified, {});
    w.quiet = undefined;
    await svc.get();
    assert.equal(w.delivered.length, 1, "delivered exactly once after the quiet hours end");
    assert.ok(stateOf(dir)?.notified.a.reached);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("no push available: nothing delivered, no cap consumed", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ pushUp: false });
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(w.delivered, []);
    assert.equal(w.takes, 0, "the global alert budget was not even asked");
    assert.deepEqual(stateOf(dir)?.paused, ["a"], "the pause still works");
    w.pushUp = true;
    await svc.get();
    assert.equal(w.delivered.length, 1, "the alert stayed pending and goes out later");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("deliver returning false marks nothing and retries on the next evaluation", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ deliverOk: false });
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(stateOf(dir)?.notified, {});
    w.deliverOk = true;
    await svc.get();
    assert.equal(w.delivered.length, 1, "a failed delivery backs off: no retry within 15 minutes");
    w.t += 16 * 60_000;
    await svc.get();
    assert.equal(w.delivered.length, 2, "the event came back after the backoff");
    assert.ok(stateOf(dir)?.notified.a.reached);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("the global budget refusing retries later", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ budgetOk: false });
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(w.delivered, []);
    assert.deepEqual(stateOf(dir)?.notified, {});
    w.budgetOk = true;
    await svc.get();
    assert.equal(w.delivered.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("the seventh push within an hour waits (cap 6)", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const spend: Record<string, number> = {};
    const sessions: Record<string, { limit: number }> = {};
    for (let i = 0; i < 7; i++) {
      const n = `s${i}`;
      spend[n] = 150;
      sessions[n] = { limit: 100 };
    }
    const budgets: Budgets = { sessions };
    const w = mkWorld({ spend, budgets });
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.equal(w.delivered.length, BUDGET_CAP_PER_HOUR, "six go out");
    await svc.get();
    assert.equal(w.delivered.length, BUDGET_CAP_PER_HOUR, "the seventh waits within the hour");
    w.t += 3_600_000; // the hour is over
    await svc.get();
    assert.equal(w.delivered.length, 7, "the last one goes out later");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a restart (new service, same stateDir) does not repeat a delivered push", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w1 = mkWorld();
    await mkSvc(w1, dir).get();
    assert.equal(w1.delivered.length, 1);
    const w2 = mkWorld(); // fresh service, same stateDir
    await mkSvc(w2, dir).get();
    assert.deepEqual(w2.delivered, [], "the delivered push is not repeated");
    assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: true } });
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a restart with last month's notified resends", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const lastMonth: Notified = { a: { month: "2026-11", warn: true, reached: true } };
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, STATE_FILE), JSON.stringify({ v: 1, at: 1, month: "2026-11", paused: [], notified: lastMonth }), { mode: 0o600 });
    const w = mkWorld(); // month M, spend 150, nothing delivered before
    await mkSvc(w, dir).get();
    assert.equal(w.delivered.length, 1, "last month's notification is gone, it sends again");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a restart during a cold read (reading true, spend 0) keeps the old pause in the new state file", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, STATE_FILE), JSON.stringify({ v: 1, at: 1, month: M, paused: ["a"], notified: {} }), { mode: 0o600 });
    const w = mkWorld({ spend: {}, reading: true, deliverOk: false }); // a cold read: spend unknown, incomplete
    const svc = mkSvc(w, dir);
    await svc.get();
    const s = stateOf(dir);
    assert.deepEqual(s?.paused, ["a"], "the old pause survives the restart");
    assert.equal(s?.month, M);
    assert.deepEqual(w.delivered, []);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("raising the limit under a permanently partial scan lifts the pause; raising it to a value still below the spend keeps it", async () => {
  const dir = tmpDir("pi-bsvc-");
  let stop: (() => void) | undefined;
  try {
    const w = mkWorld({ partial: true, deliverOk: false }); // never complete
    const svc = mkSvc(w, dir);
    stop = svc.warm(3_600_000, 3_600_000); // the settings subscription lives in warm()
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stateOf(dir)?.paused, ["a"]);
    w.budgets = { sessions: { a: { limit: 200 } } }; // raised above the spend
    emitChange(w);
    await new Promise((r) => setTimeout(r, 20)); // the change evaluation is async
    const s2 = stateOf(dir);
    assert.deepEqual(s2?.paused, [], "the raise lifts the pause even without a complete snapshot");
    assert.equal(w.scans, 1, "the settings change did not rescan");
    w.budgets = { sessions: { a: { limit: 120 } } }; // still below the spend
    emitChange(w);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stateOf(dir)?.paused, ["a"], "S >= newL still pauses");
  } finally { stop?.(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("continue (until = month) lifts the pause at once from the settings change without a rescan", async () => {
  const dir = tmpDir("pi-bsvc-");
  let stop: (() => void) | undefined;
  try {
    const w = mkWorld({ deliverOk: false });
    const svc = mkSvc(w, dir);
    stop = svc.warm(3_600_000, 3_600_000);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stateOf(dir)?.paused, ["a"]);
    const scans = w.scans;
    w.delivered.length = 0; // the first evaluation's attempt (undelivered, pending) is expected; only a NEW one would be a bug
    w.budgets = { sessions: { a: { limit: 100, until: M } } };
    emitChange(w);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.scans, scans, "no rescan");
    assert.deepEqual(stateOf(dir)?.paused, [], "continued: the pause is lifted at once");
    assert.deepEqual(w.delivered, [], "no new event either: continued emits nothing");
  } finally { stop?.(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("an incomplete snapshot never lifts a pause; a complete one does", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, STATE_FILE), JSON.stringify({ v: 1, at: 1, month: M, paused: ["a"], notified: {} }), { mode: 0o600 });
    const w = mkWorld({ spend: { a: 90 }, partial: true, deliverOk: false }); // below the limit, but incomplete
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(stateOf(dir)?.paused, ["a"], "a partial snapshot may not lift a pause");
    w.partial = false;
    await svc.get();
    assert.deepEqual(stateOf(dir)?.paused, [], "a complete snapshot lifts it");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a month change empties paused and notified", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.equal(w.delivered.length, 1);
    w.month = M2;
    await svc.get();
    const s = stateOf(dir);
    assert.equal(s?.month, M2);
    assert.deepEqual(w.delivered.length, 2, "the notification did not carry over: it sends again");
    assert.deepEqual(s?.notified, { a: { month: M2, warn: true, reached: true } }, "marked for the NEW month");
    assert.deepEqual(s?.paused, ["a"], "still over the limit in the new month");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a write failure is audited once and the service keeps running", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o500); // writes fail
    const w = mkWorld({ deliverOk: false });
    const svc = mkSvc(w, dir);
    await svc.get();
    assert.deepEqual(w.audits, [{ event: "budget_floor_failed", fields: {} }, { event: "budget_state_failed", fields: {} }]);
    await svc.get();
    assert.equal(w.audits.length, 2, "each audited once until the next success");
    chmodSync(dir, 0o700);
    const a = await svc.get(); // and it keeps running
    assert.equal(a.rows.length, 1);
  } finally { try { chmodSync(dir, 0o700); } catch { /* already gone */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("evaluations without a change do not rewrite the file within 30 s, and do after 30 s (at moves)", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    await svc.get();
    const at1 = stateOf(dir)?.at;
    w.t += 5_000;
    await svc.get();
    assert.equal(stateOf(dir)?.at, at1, "no rewrite without a change");
    w.t += 30_000;
    await svc.get();
    assert.equal(stateOf(dir)?.at, w.t, "the heartbeat moved");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("rows: running sessions with spent 0, container sessions flagged, limited rows first, a 201st unlimited row is cut and a limited one never", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    // 1 paused limited session + 205 spend-only unlimited names + 2 running sessions (one container)
    const spend: Record<string, number> = { zeta: 150, alpha: 5 };
    for (let i = 0; i < 204; i++) spend[`u${String(i).padStart(3, "0")}`] = 1;
    const w = mkWorld({
      spend,
      budgets: { sessions: { zeta: { limit: 100 } } },
      deliverOk: false,
      sessions: [{ name: "run1", container: false }, { name: "cont1", container: true }],
    });
    const svc = mkSvc(w, dir);
    const a = await svc.get();
    assert.equal(a.rows.length, 200, "cut to 200");
    assert.equal(a.rows[0].session, "zeta", "the limited row comes first");
    assert.equal(a.rows[0].state, "paused");
    const rest = a.rows.slice(1).map((r) => r.session);
    assert.deepEqual(rest, [...rest].sort(), "the unlimited rows follow by name");
    assert.ok(!rest.includes("u203"), "the last unlimited row was cut");
    const byName = new Map(a.rows.map((r) => [r.session, r]));
    assert.deepEqual(byName.get("cont1"), { session: "cont1", spent: 0, state: "ok", container: true });
    assert.deepEqual(byName.get("run1"), { session: "run1", spent: 0, state: "ok" });
    const alpha = byName.get("alpha");
    assert.equal(alpha?.spent, 5, "rounded to 2 decimals");
    assert.equal(alpha?.limit, undefined, "no limit key on an unlimited row");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("the warm loop scans on its own, switches between the reading and idle delays and stop() ends it (injected small delays like timelineservice.test.ts)", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ reading: true });
    const svc = mkSvc(w, dir);
    const stop = svc.warm(20, 25);
    await new Promise((r) => setTimeout(r, 40));
    const first = w.scans;
    assert.ok(first >= 1, "the first scan ran without anyone asking");
    await new Promise((r) => setTimeout(r, 60)); // reading: the short delay
    const whileReading = w.scans;
    w.reading = false;
    w.t += 6_000;
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(w.scans > whileReading, "it keeps scanning");
    stop();
    await new Promise((r) => setTimeout(r, 30));
    const after = w.scans;
    w.t += 6_000;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(w.scans, after, "stop() ends the loop");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a throwing scanner, settings or audit never throws out of get()/warm()", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const svc = createBudgetService({
      scanner: { scan: async () => { throw new Error("boom"); } },
      settings: { get: () => { throw new Error("boom"); }, onChange: () => () => {} },
      stateDir: dir,
      sessions: () => { throw new Error("boom"); },
      quietReason: () => undefined,
      pushAvailable: () => true,
      budget: { take: () => true },
      deliver: () => true,
      audit: () => { throw new Error("boom"); },
      now: () => 1_000_000,
    });
    const a = await svc.get();
    assert.deepEqual(a, { month: "1970-01", reading: false, partial: true, rows: [] }, "the fallback answer");
    assert.equal((a as { month: string }).month, "1970-01", "monthKey(1_000_000)");
    const stop = svc.warm(10, 10);
    await new Promise((r) => setTimeout(r, 50));
    stop();
    svc.close();
    assert.ok(true, "nothing escaped");
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

// the pure evaluator is imported only to keep the pairing visible in one place (decide is T2's job)
void decide;

test("many concurrent get() calls share one queued evaluation instead of one each", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    await Promise.all(Array.from({ length: 20 }, () => svc.get()));
    assert.ok(w.scans <= 2, `20 asks cost at most 2 scans (${w.scans})`);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a spent total over 1e9 is clamped so the answer stays valid", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld({ spend: { a: 5e10 } });
    const a = await mkSvc(w, dir).get();
    assert.equal(a.rows[0].spent, 1e9);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a notified entry for a session that has no limit any more is not persisted", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    const stop = svc.warm(1_000_000, 1_000_000);
    await svc.get();
    assert.ok(stateOf(dir)?.notified.a, "notified while the limit exists");
    w.budgets = { sessions: {} };
    emitChange(w);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(stateOf(dir)?.notified, {}, "gone with the limit");
    stop();
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

// ---- [lc56-q6a] the pausedSessions getter for the worker queue -----------------------------

test("pausedSessions is undefined before the first evaluation, then the paused set, and a COPY", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    assert.equal(svc.pausedSessions(), undefined); // the queue treats undefined as PAUSED
    await svc.get(); // session a is over its limit -> paused
    const p = svc.pausedSessions();
    assert.deepEqual([...p!], ["a"]);
    p!.add("injected"); // mutating the returned set never changes the service
    assert.deepEqual([...svc.pausedSessions()!], ["a"]);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test("a state file with a paused session and a matching month is reflected after the first evaluation (the seed)", async () => {
  const dir = tmpDir("pi-bsvc-");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, STATE_FILE), JSON.stringify({ v: 1, at: 1, month: M, paused: ["a"], notified: {} }), { mode: 0o600 });
    const w = mkWorld();
    const svc = mkSvc(w, dir);
    assert.equal(svc.pausedSessions(), undefined);
    await svc.get(); // the seed is applied in the first evaluation's synchronous block
    assert.deepEqual([...svc.pausedSessions()!], ["a"]);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

// ---- [lc105] the spend floor ----------------------------------------------------------------

const floorOf = (dir: string): { v: number; month: string; spend: Record<string, number> } => JSON.parse(readFileSync(join(dir, FLOOR_FILE), "utf8"));
const inDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = tmpDir("pi-bsvc-");
  try { await fn(dir); } finally { try { chmodSync(dir, 0o700); } catch { /* gone */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
};
const putFloor = (dir: string, v: unknown, mode = 0o600): void => {
  const file = join(dir, FLOOR_FILE);
  writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v), { mode });
  chmodSync(file, mode);
};

test("[lc105] a restart with a lower cold scan keeps the higher spend and the pause, also when that scan says complete", async () => {
  for (const cold of [{ spend: { a: 3 }, reading: true }, { spend: {} as Record<string, number>, partial: true }, { spend: { a: 3 } }]) {
    await inDir(async (dir) => {
      await mkSvc(mkWorld(), dir).get(); // a spends 150 of 100
      assert.equal(statSync(join(dir, FLOOR_FILE)).mode & 0o777, 0o600);
      assert.deepEqual(floorOf(dir), { v: 1, month: M, spend: { a: 150 } });
      const svc = mkSvc(mkWorld(cold), dir);
      const answer = await svc.get();
      assert.deepEqual(answer.rows, [{ session: "a", spent: 150, limit: 100, state: "paused" }]);
      assert.deepEqual([...svc.pausedSessions()!], ["a"]);
      assert.deepEqual(stateOf(dir)?.paused, ["a"]);
      assert.equal(floorOf(dir).spend.a, 150, "never lowered");
    });
  }
});

test("[lc105] deleted session files: the spend and the row stay, also without a limit", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 150, gone: 7 } });
  const svc = mkSvc(w, dir);
  await svc.get();
  w.spend = {};
  const rows = (await svc.get()).rows;
  assert.deepEqual(rows.map((r) => [r.session, r.spent, r.state]), [["a", 150, "paused"], ["gone", 7, "ok"]]);
  assert.deepEqual((await mkSvc(mkWorld({ spend: {} }), dir).get()).rows.map((r) => [r.session, r.spent]), [["a", 150], ["gone", 7]]);
}));

test("[lc105] the higher of scan and floor is kept, per session", () => inDir(async (dir) => {
  putFloor(dir, { v: 1, month: M, spend: { a: 40, b: 90 } });
  const rows = (await mkSvc(mkWorld({ spend: { a: 60, b: 5 } }), dir).get()).rows;
  assert.deepEqual(rows.map((r) => [r.session, r.spent]), [["a", 60], ["b", 90]]);
  assert.deepEqual(floorOf(dir).spend, { a: 60, b: 90 });
}));

test("[lc105] after a restart a raised or cleared limit and continue still lift the pause", async () => {
  for (const budgets of [{ sessions: { a: { limit: 200 } } }, { sessions: {} }, { sessions: { a: { limit: 100, until: M } } }] as Budgets[]) {
    await inDir(async (dir) => {
      await mkSvc(mkWorld(), dir).get();
      const w = mkWorld({ spend: {} });
      const svc = mkSvc(w, dir);
      await svc.get();
      assert.deepEqual([...svc.pausedSessions()!], ["a"]);
      w.budgets = budgets;
      await svc.get();
      assert.deepEqual([...svc.pausedSessions()!], [], JSON.stringify(budgets));
      assert.equal(floorOf(dir).spend.a, 150, "the spend itself stays");
    });
  }
});

test("[lc105] a new month starts at 0: at run time and from last month's file", () => inDir(async (dir) => {
  const w = mkWorld({ deliverOk: false });
  const svc = mkSvc(w, dir);
  await svc.get();
  w.month = M2;
  w.spend = {};
  assert.deepEqual((await svc.get()).rows, [{ session: "a", spent: 0, limit: 100, state: "ok" }]);
  assert.deepEqual(floorOf(dir), { v: 1, month: M2, spend: {} });
  putFloor(dir, { v: 1, month: M, spend: { a: 150 } });
  const w2 = mkWorld({ spend: {}, month: M2 });
  assert.equal((await mkSvc(w2, dir).get()).rows[0].spent, 0, "another month is discarded");
}));

test("[lc105] a corrupt, foreign-shaped or wrong-mode floor is ignored and replaced", async () => {
  const good = { v: 1, month: M, spend: { a: 150 } };
  for (const [body, mode] of [["not json", 0o600], [{ ...good, extra: 1 }, 0o600], [good, 0o644]] as const) {
    await inDir(async (dir) => {
      putFloor(dir, body, mode);
      const w = mkWorld({ spend: { a: 5 } });
      const svc = mkSvc(w, dir);
      assert.equal((await svc.get()).rows[0].spent, 5, `${mode} ${JSON.stringify(body)}`);
      assert.deepEqual([...svc.pausedSessions()!], []);
      assert.deepEqual(floorOf(dir).spend, { a: 5 });
      assert.equal(statSync(join(dir, FLOOR_FILE)).mode & 0o777, 0o600);
      assert.deepEqual(w.audits, [{ event: "budget_floor_ignored", fields: {} }], "the owner can see that it was thrown away");
    });
  }
});

test("[lc105] the floor is read once and written only when a value or the month changed", () => inDir(async (dir) => {
  const w = mkWorld();
  const svc = mkSvc(w, dir);
  await svc.get();
  const file = join(dir, FLOOR_FILE);
  const ino = statSync(file).ino;
  putFloor(dir, { v: 1, month: M, spend: { a: 999 } }); // same inode
  assert.equal((await svc.get()).rows[0].spent, 150, "not read again");
  assert.equal(statSync(file).ino, ino);
  assert.equal(floorOf(dir).spend.a, 999, "nothing changed: not written");
  w.spend = { a: 151 };
  await svc.get();
  assert.notEqual(statSync(file).ino, ino);
  assert.equal(floorOf(dir).spend.a, 151);
}));

test("[lc105] a failed floor write is audited once, the floor holds in memory and is written later", () => inDir(async (dir) => {
  chmodSync(dir, 0o500);
  const w = mkWorld({ deliverOk: false });
  const svc = mkSvc(w, dir);
  await svc.get();
  w.spend = {};
  assert.equal((await svc.get()).rows[0].spent, 150);
  assert.deepEqual([...svc.pausedSessions()!], ["a"]);
  assert.deepEqual(w.audits.filter((x) => x.event === "budget_floor_failed"), [{ event: "budget_floor_failed", fields: {} }]);
  chmodSync(dir, 0o700);
  await svc.get();
  assert.deepEqual(floorOf(dir).spend, { a: 150 });
}));

test("[lc105] nonsense sums never enter the floor or lower it; a huge one is capped", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 150, "a..b": 4, huge: 5e10, nan: NaN, inf: Infinity, zero: 0 } });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.deepEqual(floorOf(dir).spend, { a: 150, huge: 1e9 });
  w.spend = { a: NaN };
  assert.equal((await svc.get()).rows[0].spent, 150);
  assert.deepEqual([...svc.pausedSessions()!], ["a"]);
}));

test("[lc105] more than 1000 names: the file stays readable and keeps the limited sessions, then the largest", () => inDir(async (dir) => {
  const spend: Record<string, number> = { a: 0.5 };
  for (let i = 0; i < 1000; i++) spend[`s${i}`] = 10 + i;
  await mkSvc(mkWorld({ spend }), dir).get();
  const kept = floorOf(dir).spend;
  assert.equal(Object.keys(kept).length, 1000);
  assert.equal(kept.a, 0.5, "it has a limit");
  assert.equal(kept.s0, undefined, "the smallest unlimited one went");
  assert.equal((await mkSvc(mkWorld({ spend: {} }), dir).get()).rows.find((r) => r.session === "a")?.spent, 0.5);
}));

test("[lc105 s1] the floor in memory is capped like the file, not only the file", () => inDir(async (dir) => {
  const spend: Record<string, number> = { a: 0.5, small: 10 };
  for (let i = 0; i < 999; i++) spend[`s${i}`] = 20 + i; // 1001 names, "small" is the smallest without a limit
  const w = mkWorld({ spend });
  const svc = mkSvc(w, dir);
  await svc.get();
  w.spend = {};
  w.budgets = { sessions: { a: { limit: 100 }, small: { limit: 1 } } };
  await svc.get();
  assert.deepEqual([...svc.pausedSessions()!], [], "a name that was cut is not kept in memory either");
}));

// ---- [lc115] F1: alert marks after a raised or cleared limit --------------------------------

test("[lc115] F1: a raised limit alerts again at the new limit, exactly once", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 10 }, budgets: { sessions: { a: { limit: 10 } } } });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.deepEqual(w.delivered, [{ kind: "reached", session: "a", limit: 10 }]);
  w.budgets = { sessions: { a: { limit: 20 } } };
  await svc.get();
  w.spend = { a: 20 };
  await svc.get();
  assert.deepEqual(w.delivered.slice(1), [{ kind: "reached", session: "a", limit: 20 }], "one new reached event");
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: true } });
  await svc.get();
  assert.equal(w.delivered.length, 2, "and no repeat");
}));

test("[lc115] F1: a limit still below the spend keeps the pause and sends no new event", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 150 }, budgets: { sessions: { a: { limit: 100 } } } });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.equal(w.delivered.length, 1);
  w.budgets = { sessions: { a: { limit: 120 } } };
  await svc.get();
  assert.deepEqual(w.delivered.length, 1, "no new event");
  assert.deepEqual([...svc.pausedSessions()!], ["a"], "still paused");
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: true } }, "marks stay");
}));

test("[lc115] F1: a raise past 80% sends no warn at once, then alerts at the new limit", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 17 }, budgets: { sessions: { a: { limit: 10 } } } });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.deepEqual(w.delivered, [{ kind: "reached", session: "a", limit: 10 }]);
  w.budgets = { sessions: { a: { limit: 20 } } }; // 80% is 16: already passed
  await svc.get();
  assert.equal(w.delivered.length, 1, "no warn at once");
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: false } });
  w.spend = { a: 20 };
  await svc.get();
  assert.deepEqual(w.delivered.slice(1), [{ kind: "reached", session: "a", limit: 20 }]);
  assert.equal(w.delivered.length, 2);
}));

test("[lc115] F1: cleared and set again alerts again, and the old backoff goes with it", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 150 }, budgets: { sessions: { a: { limit: 100 } } }, deliverOk: false });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.equal(w.delivered.length, 1, "the first attempt failed");
  w.budgets = { sessions: {} };
  await svc.get();
  assert.deepEqual(stateOf(dir)?.notified, {});
  w.deliverOk = true;
  w.budgets = { sessions: { a: { limit: 100 } } };
  await svc.get();
  assert.equal(w.delivered.length, 2, "alerts again within the backoff window");
  assert.equal(w.delivered[1].kind, "reached");
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: true } });
}));

test("[lc115] F1: a restart with a lower cold spend and unchanged limit does not repeat the alert", () => inDir(async (dir) => {
  await mkSvc(mkWorld({ spend: { a: 150 } }), dir).get(); // reached at 100, floor written
  rmSync(join(dir, FLOOR_FILE), { force: true });
  const w = mkWorld({ spend: { a: 50 }, reading: true }); // cold read below the limit, no floor
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.deepEqual(w.delivered, [], "the persisted mark survives the cold read");
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: true } });
  w.reading = false;
  w.spend = { a: 150 };
  await svc.get();
  assert.deepEqual(w.delivered, [], "no second alert after the full spend");
  assert.deepEqual([...svc.pausedSessions()!], ["a"], "still paused");
}));

test("[lc115] F1: a raise after a failed reached at the old limit resets the marks even with no alert delivered yet", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 17 }, budgets: { sessions: { a: { limit: 10 } } }, deliverOk: false });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.deepEqual(w.delivered, [{ kind: "reached", session: "a", limit: 10 }], "the reached attempt failed");
  assert.deepEqual(stateOf(dir)?.notified, {}, "no alert delivered yet, no mark");
  w.deliverOk = true;
  w.budgets = { sessions: { a: { limit: 20 } } }; // 80% is 16: already passed at 17
  await svc.get();
  assert.equal(w.delivered.length, 1, "no warn right after the raise");
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: false } });
  w.spend = { a: 20 };
  await svc.get();
  assert.deepEqual(w.delivered.slice(1), [{ kind: "reached", session: "a", limit: 20 }], "reached at the new limit goes at once");
  assert.equal(w.delivered.length, 2);
}));

test("[lc115] F1: a raise above 80% clears the old reached backoff even when the warn mark stays", () => inDir(async (dir) => {
  const w = mkWorld({ spend: { a: 8 }, budgets: { sessions: { a: { limit: 10 } } }, deliverOk: true });
  const svc = mkSvc(w, dir);
  await svc.get(); // warn sent and marked
  assert.deepEqual(stateOf(dir)?.notified, { a: { month: M, warn: true, reached: false } });
  w.deliverOk = false;
  w.spend = { a: 17 };
  await svc.get(); // reached at 10 fails: backoff key set
  assert.deepEqual(w.delivered.slice(1), [{ kind: "reached", session: "a", limit: 10 }]);
  w.deliverOk = true;
  w.budgets = { sessions: { a: { limit: 20 } } };
  await svc.get();
  assert.equal(w.delivered.length, 2, "no new event at the raise");
  w.spend = { a: 20 };
  await svc.get();
  assert.deepEqual(w.delivered.slice(2), [{ kind: "reached", session: "a", limit: 20 }], "not delayed by the old backoff");
  assert.equal(w.delivered.length, 3);
}));

test("[lc115] P2-3: re-enabling a continued limit above the spend pauses and lists the session at once", () => inDir(async (dir) => {
  writeFileSync(join(dir, STATE_FILE), JSON.stringify({ v: 1, at: 1, month: M, paused: ["a"], notified: {} }), { mode: 0o600 });
  const w = mkWorld({ spend: { a: 150 }, budgets: { sessions: { a: { limit: 100, until: M } } }, deliverOk: false });
  const svc = mkSvc(w, dir);
  const c = await svc.get();
  assert.deepEqual(c.rows[0], { session: "a", spent: 150, limit: 100, state: "continued" });
  assert.deepEqual(stateOf(dir)?.paused, [], "until lifted the old pause");
  w.budgets = { sessions: { a: { limit: 100 } } };
  const r = await svc.get();
  assert.deepEqual(r.rows[0], { session: "a", spent: 150, limit: 100, state: "paused" });
  assert.deepEqual(stateOf(dir)?.paused, ["a"], "listed at once");
}));

test("[lc115] P2-3: re-enabled under a partial read below the limit is not paused", () => inDir(async (dir) => {
  writeFileSync(join(dir, STATE_FILE), JSON.stringify({ v: 1, at: 1, month: M, paused: ["a"], notified: {} }), { mode: 0o600 });
  const w = mkWorld({ spend: { a: 50 }, partial: true, budgets: { sessions: { a: { limit: 100, until: M } } }, deliverOk: false });
  const svc = mkSvc(w, dir);
  await svc.get();
  assert.deepEqual(stateOf(dir)?.paused, [], "until lifted the old pause even under a partial read");
  w.budgets = { sessions: { a: { limit: 100 } } };
  const r = await svc.get();
  assert.deepEqual(r.rows[0], { session: "a", spent: 50, limit: 100, state: "ok" });
  assert.deepEqual(stateOf(dir)?.paused, [], "a partial read below the limit does not pause again after continue");
}));
