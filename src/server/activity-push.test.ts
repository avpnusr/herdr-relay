// The activity hooks in the alert path (activity feed spec, T3): the notifier and the usage
// detector record their fire-point decisions, `seq` rides into the delivered alert and the
// payload, and every existing behaviour without a `record` dep is byte for byte unchanged
// (GUARD rows). The end-to-end rows run over a REAL activityFor store + recorder.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNotifier, type Alert, type Budget } from "./notify.ts";
import { createUsageAlerts } from "./usagealert.ts";
import { activityFor } from "./activityrecorder.ts";
import type { ActivityDraft } from "../shared/activity.ts";
import type { Usage } from "../shared/usage.ts";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";
import type { UsageWindow } from "../shared/push.ts";
import type { QuietReason } from "../shared/quiet.ts";
import type { Hub } from "./hub.ts";
import type { AgentStatus, SessionSummary, SessionTree } from "../shared/protocol.ts";

// --- fakes: manual clock, manual hub (the notify.test.ts shapes) ----------------------------------

function makeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const h = next++;
      timers.set(h, { at: now + ms, fn });
      return h;
    },
    clearTimer: (h: unknown) => {
      if (typeof h === "number") timers.delete(h);
    },
    advance: (ms: number) => {
      const until = now + ms;
      for (;;) {
        let best: number | undefined;
        let bestAt = until + 1;
        for (const [h, e] of timers) if (e.at <= until && e.at < bestAt) { best = h; bestAt = e.at; }
        if (best === undefined) { now = until; return; }
        now = bestAt;
        const e = timers.get(best)!;
        timers.delete(best);
        e.fn();
      }
    },
  };
}

type TreeMsg = SessionTree | { disconnected: true };
type HubPick = Pick<Hub, "sessions" | "onList" | "onTree" | "tree" | "instanceOf">;

function makeHub(initial = ["s1"]) {
  const names = [...initial];
  const subs = new Map<string, Array<(t: TreeMsg) => void>>();
  const stored = new Map<string, SessionTree>();
  const instances = new Map<string, string>();
  let listFn: ((l: SessionSummary[]) => void) | undefined;
  const summary = (name: string): SessionSummary => ({ name, state: "running", directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
  const hub: HubPick = {
    sessions: () => names.map(summary),
    onList: (fn) => { listFn = fn; return () => { listFn = undefined; }; },
    onTree: (name, fn) => {
      const arr = subs.get(name) ?? [];
      arr.push(fn);
      subs.set(name, arr);
      return () => { subs.set(name, (subs.get(name) ?? []).filter((f) => f !== fn)); };
    },
    tree: (name) => stored.get(name),
    instanceOf: (name) => instances.get(name),
  };
  const fire = (name: string, t: TreeMsg) => {
    if ("panes" in t) { stored.set(name, t); instances.set(name, t.instance); }
    for (const fn of subs.get(name) ?? []) fn(t);
  };
  return { hub, fire };
}

interface TestPane { paneId: string; status?: AgentStatus; agentName?: string; tabId?: string }
function tree(instance: string, panes: TestPane[] = []): SessionTree {
  const p: SessionTree["panes"] = {};
  for (const x of panes) {
    p[x.paneId] = { paneId: x.paneId, tabId: x.tabId ?? "w1:t1", workspaceId: "w1", agentName: x.agentName, status: x.status, cwd: "/x", title: "" };
  }
  return { name: "s1", instance, workspaces: [], panes: p };
}
const w = (paneId: string, o: { status?: AgentStatus; tabId?: string } = {}): TestPane => ({ paneId, status: o.status, tabId: o.tabId });

/** The notifier env with a `record` dep and a global call-order array ("record:..." / "deliver"). */
function makeEnv(o: { record?: (d: ActivityDraft) => number | undefined; quiet?: () => QuietReason | undefined } = {}) {
  const clock = makeClock();
  const h = makeHub();
  const alerts: Alert[] = [];
  const order: string[] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const fresh = new Set<string>();
  let budgetTaken = 0;
  const budget: Budget = { take: () => { budgetTaken++; return true; } };
  const notifier = createNotifier({
    hub: h.hub,
    deliver: (a) => { order.push(`deliver:${a.seq ?? "-"}`); alerts.push(a); },
    views: { fresh: (session, tab) => fresh.has(`${session}|${tab}`) },
    budget,
    audit: (event, fields) => void audits.push({ event, fields }),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: o.quiet ?? (() => undefined),
    record: o.record === undefined ? undefined : (d) => { const seq = o.record!(d); order.push(`record:${d.outcome}:${seq ?? "-"}`); return seq; },
  });
  return { clock, h, alerts, order, audits, fresh, budgetTaken: () => budgetTaken, close: () => notifier.close() };
}

const block = (h: ReturnType<typeof makeHub>, paneId: string, status: AgentStatus): void =>
  h.fire("s1", tree("i1", [w(paneId, { status })]));

// --- GUARD: no record dep = today's behaviour byte for byte ---------------------------------------

test("GUARD: without a record dep the delivered alert carries EXACTLY the four keys and the usage deliver sees two arguments", () => {
  const e = makeEnv(); // no record
  block(e.h, "w1:p1", "working");
  block(e.h, "w1:p1", "blocked");
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
  assert.deepEqual(e.alerts[0], { kind: "blocked", session: "s1", tab: "w1:t1", pane: "w1:p1" }, "no seq key, not even an undefined one");
  assert.deepEqual(e.order, ["deliver:-"]);
  // the usage detector: deliver called with EXACTLY two args
  const argCounts: number[] = [];
  const delivered: unknown[][] = [];
  const none: Usage = { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } };
  const crossing: Usage = { ollama: { state: "unconfigured" }, claude: { state: "ok", updatedAt: 1_800_000_000_000 / 1000, windows: { "5h": { utilization: 0.95, resetsAt: (1_800_000_000_000 + 5 * 3600_000) / 1000 } } } };
  let cur = none;
  const uCbs = new Set<(u: Usage) => void>();
  const clock = { t: 1_800_000_000_000 };
  const alerts = createUsageAlerts({
    usage: { get: () => cur, onChange: (cb) => { uCbs.add(cb); return () => void uCbs.delete(cb); } },
    settings: { get: () => ({ ...DEFAULT_SETTINGS, usageAlert: { on: true } }) as Settings, onChange: () => () => {} },
    deliver: (...a: unknown[]) => { argCounts.push(a.length); delivered.push(a); },
    quietReason: () => undefined,
    budget: { take: () => true },
    now: () => clock.t,
    audit: () => {},
  });
  cur = crossing;
  for (const cb of [...uCbs]) cb(crossing);
  assert.deepEqual(argCounts, [2], "arguments.length === 2 when there is no record dep");
  assert.deepEqual(delivered[0], ["claude5h", 95]);
  alerts.close();
});

// --- the record rows -------------------------------------------------------------------------------

test("a delivered alert records pushed with the ids BEFORE the deliver, and the alert carries the returned seq", () => {
  const e = makeEnv({ record: () => 7 });
  block(e.h, "w1:p1", "working");
  block(e.h, "w1:p1", "blocked");
  e.clock.advance(3000);
  assert.deepEqual(e.order, ["record:pushed:7", "deliver:7"], "record first, deliver second");
  assert.deepEqual(e.alerts[0], { kind: "blocked", session: "s1", tab: "w1:t1", pane: "w1:p1", seq: 7 });
});

test("a record returning undefined still delivers, without a seq key; a THROWING record is swallowed the same way", () => {
  const e = makeEnv({ record: () => undefined });
  block(e.h, "w1:p1", "working");
  block(e.h, "w1:p1", "blocked");
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
  assert.deepEqual(e.alerts[0], { kind: "blocked", session: "s1", tab: "w1:t1", pane: "w1:p1" }, "no seq key");
  const t = makeEnv({ record: () => { throw new Error("record bug"); } });
  block(t.h, "w1:p1", "working");
  block(t.h, "w1:p1", "blocked");
  t.clock.advance(3000);
  assert.equal(t.alerts.length, 1, "deliver still called");
  assert.deepEqual(t.alerts[0], { kind: "blocked", session: "s1", tab: "w1:t1", pane: "w1:p1" }, "without seq, no uncaught exception");
});

test("quiet rows: snoozed records once with outcome snooze, quiet hours with quiet_hours; viewing, cooldown and budget drops record nothing", () => {
  let quiet: QuietReason | undefined = "snoozed";
  const drafts: ActivityDraft[] = [];
  const e = makeEnv({ quiet: () => quiet, record: (d) => { drafts.push(d); return drafts.length; } });
  // snoozed: recorded, no deliver, no budget take
  block(e.h, "w1:p1", "working");
  block(e.h, "w1:p1", "blocked");
  e.clock.advance(3000);
  assert.equal(drafts.length, 1);
  assert.deepEqual(drafts[0], { kind: "blocked", outcome: "snooze", session: "s1", tab: "w1:t1", pane: "w1:p1" });
  assert.equal(e.alerts.length, 0);
  assert.equal(e.budgetTaken(), 0, "a held-back row consumes no push budget");
  // quiet hours
  quiet = "quiet";
  block(e.h, "w1:p2", "working");
  block(e.h, "w1:p2", "blocked");
  e.clock.advance(3000);
  assert.equal(drafts[1]!.outcome, "quiet_hours");
  // viewing: no record at all
  quiet = undefined;
  e.fresh.add("s1|w1:t1");
  block(e.h, "w1:p3", "working");
  block(e.h, "w1:p3", "blocked");
  e.clock.advance(3000);
  assert.equal(drafts.length, 2, "viewing records nothing");
  // cooldown: the p1 re-block fires inside its... p1 never delivered, so use a fresh delivered pane first
  e.fresh.clear();
  block(e.h, "w1:p4", "working");
  block(e.h, "w1:p4", "blocked");
  e.clock.advance(3000);
  assert.equal(drafts.length, 3, "delivered: recorded pushed");
  assert.equal(e.alerts.length, 1);
  block(e.h, "w1:p4", "working");
  block(e.h, "w1:p4", "blocked"); // inside the 30 s cooldown
  e.clock.advance(3000);
  assert.equal(drafts.length, 3, "a cooldown drop records nothing");
  assert.equal(e.alerts.length, 1);
});

test("GUARD: quietLogged is separate from s.cooldown - a held-back row never starts the 30 s push cooldown", () => {
  let quiet: QuietReason | undefined = "snoozed";
  const e = makeEnv({ quiet: () => quiet });
  block(e.h, "w1:p1", "working");
  block(e.h, "w1:p1", "blocked");
  e.clock.advance(3000); // held back by the snooze: NO cooldown is set
  assert.equal(e.alerts.length, 0);
  quiet = undefined; // the snooze ends 10 s later
  e.clock.advance(10_000);
  block(e.h, "w1:p1", "working"); // answered...
  block(e.h, "w1:p1", "blocked"); // ...and blocked again
  e.clock.advance(3000); // fires 10 s after the snoozed row: the push must still go out
  assert.equal(e.alerts.length, 1, "the held-back row did not consume the push cooldown");
  assert.equal(e.audits.filter((a) => a.fields.why === "cooldown").length, 0);
});

test("a budget drop records nothing (the existing audit line stays)", () => {
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const clock = makeClock();
  const h = makeHub();
  const full: Budget = { take: () => false };
  const notifier = createNotifier({
    hub: h.hub,
    deliver: () => { throw new Error("never"); },
    views: { fresh: () => false },
    budget: full,
    audit: (event, fields) => void audits.push({ event, fields }),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: () => undefined,
    record: () => { throw new Error("a budget drop must not record"); },
  });
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000);
  assert.deepEqual(audits, [{ event: "push_dropped", fields: { why: "budget" } }]);
  notifier.close();
});

// --- the usage detector rows ------------------------------------------------------------------------

const NOW = 1_800_000_000_000;
const H = 3600_000;
const none: Usage = { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } };
const crossing = (pct = 0.95): Usage => ({ ollama: { state: "unconfigured" }, claude: { state: "ok", updatedAt: NOW / 1000, windows: { "5h": { utilization: pct, resetsAt: (NOW + 5 * H) / 1000 } } } });

function usageRig(o: { record?: (d: ActivityDraft) => number | undefined; quiet?: () => QuietReason | undefined; budgetOk?: () => boolean } = {}) {
  let cur: Usage = none;
  const uCbs = new Set<(u: Usage) => void>();
  const clock = { t: NOW };
  const delivered: Array<{ args: unknown[]; count: number }> = [];
  const drafts: ActivityDraft[] = [];
  const order: string[] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const alerts = createUsageAlerts({
    usage: { get: () => cur, onChange: (cb) => { uCbs.add(cb); return () => void uCbs.delete(cb); } },
    settings: { get: () => ({ ...DEFAULT_SETTINGS, usageAlert: { on: true } }) as Settings, onChange: () => () => {} },
    deliver: (...a: unknown[]) => { delivered.push({ args: a, count: a.length }); order.push(`deliver:${a[2] ?? "-"}`); },
    quietReason: o.quiet ?? (() => undefined),
    budget: { take: () => o.budgetOk?.() ?? true },
    now: () => clock.t,
    audit: (event, fields) => void audits.push({ event, fields }),
    record: o.record === undefined ? undefined : (d) => { drafts.push(d); const seq = o.record!(d); order.push(`record:${d.outcome}:${seq ?? "-"}`); return seq; },
  });
  return {
    clock, delivered, drafts, order, audits, close: () => alerts.close(),
    set: (u: Usage) => { cur = u; for (const cb of [...uCbs]) cb(u); },
  };
}

test("usage: a crossing while snoozed records once with the usage shape and no deliver; delivered records pushed then deliver(window, pct, seq)", () => {
  let quiet: QuietReason | undefined = "snoozed";
  const r = usageRig({ quiet: () => quiet, record: (d) => (d.outcome === "pushed" ? 12 : 40) });
  r.set(crossing()); // above 90 while snoozed
  assert.deepEqual(r.drafts, [{ kind: "usage", outcome: "snooze", window: "claude5h", pct: 95 }], "recorded once, held back");
  assert.equal(r.delivered.length, 0);
  // a delivered crossing on the same window, a NEW period past the 10-minute re-arm floor
  quiet = undefined;
  r.clock.t += 11 * 60_000;
  r.set({ ollama: { state: "unconfigured" }, claude: { state: "ok", updatedAt: r.clock.t / 1000, windows: { "5h": { utilization: 0.97, resetsAt: (r.clock.t + 5 * H) / 1000 } } } });
  assert.deepEqual(r.drafts[1], { kind: "usage", outcome: "pushed", window: "claude5h", pct: 97 }, "recorded pushed");
  assert.deepEqual(r.order.slice(-2), ["record:pushed:12", "deliver:12"], "record before deliver");
  assert.deepEqual(r.delivered[0]!.args, ["claude5h", 97, 12]);
  assert.equal(r.delivered[0]!.count, 3, "three arguments when a seq exists");
});

test("usage: a record returning undefined delivers with EXACTLY two arguments; a throwing record is swallowed", () => {
  const r = usageRig({ record: () => undefined });
  r.set(crossing());
  assert.equal(r.delivered.length, 1);
  assert.equal(r.delivered[0]!.count, 2, "arguments.length === 2 when no seq came back");
  assert.deepEqual(r.delivered[0]!.args, ["claude5h", 95]);
  const t = usageRig({ record: () => { throw new Error("record bug"); } });
  t.set(crossing(0.96));
  assert.equal(t.delivered.length, 1, "deliver still called");
  assert.equal(t.delivered[0]!.count, 2, "without a seq, no uncaught exception");
});

test("usage: the cap and budget drops record nothing; the handled marking before the filters is unchanged", () => {
  // the internal cap is 3 per hour: FOUR crossings in one check -> 3 delivered, 1 usage_cap drop
  const r = usageRig({ record: (d) => (d.outcome === "pushed" ? 1 : 2) });
  const four: Usage = {
    ollama: { state: "ok", plan: "legacy", checkedAt: NOW, purchasedUsd: 0, session: { remainingPercent: 2, resetsAt: new Date(NOW + H).toISOString() }, weekly: { remainingPercent: 2, resetsAt: new Date(NOW + 24 * H).toISOString() } },
    claude: { state: "ok", updatedAt: NOW / 1000, windows: { "5h": { utilization: 0.95, resetsAt: (NOW + 5 * H) / 1000 }, "7d": { utilization: 0.95, resetsAt: (NOW + 8 * 24 * H) / 1000 } } },
  };
  r.set(four);
  assert.equal(r.delivered.length, 3, "three windows delivered");
  assert.equal(r.drafts.length, 3, "the capped window records nothing");
  assert.ok(r.audits.some((a) => a.fields.why === "usage_cap"), "the cap drop is audited as before");
  // GUARD: every crossing was marked BEFORE the filters: the same periods never retry
  const before = r.delivered.length;
  r.set(four);
  assert.equal(r.delivered.length, before, "a dropped crossing is not retried");
  assert.equal(r.drafts.length, 3);
  // the budget drop records nothing
  const b = usageRig({ budgetOk: () => false, record: () => { throw new Error("a budget drop must not record"); } });
  b.set(crossing());
  assert.equal(b.delivered.length, 0);
  assert.ok(b.audits.some((a) => a.fields.why === "budget"));
  assert.equal(b.drafts.length, 0);
});

// --- the end-to-end row: a REAL store, no second source of truth -----------------------------------

const homes: string[] = [];
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });

test("end to end over a real activityFor: 5 fires -> 3 events, the delivered alerts carry exactly the pushed seqs in order", () => {
  const home = mkdtempSync(join(tmpdir(), "hw-actpush-"));
  homes.push(home);
  const audits: string[] = [];
  const audit = { log: (event: string, fields?: Record<string, string | number>) => void audits.push(JSON.stringify({ event, ...fields })) };
  const { store, record } = activityFor(home, audit, () => 1_000);
  let quiet: QuietReason | undefined = undefined;
  const clock = makeClock();
  const h = makeHub();
  const alerts: Alert[] = [];
  const fresh = new Set<string>();
  const notifier = createNotifier({
    hub: h.hub,
    deliver: (a) => void alerts.push(a),
    views: { fresh: (session, tab) => fresh.has(`${session}|${tab}`) },
    budget: { take: () => true },
    audit: (event, fields) => void audit.log(event, fields),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: () => quiet,
    record,
  });
  // fire 1: delivered (seq 1)
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000);
  // fire 2: delivered (seq 2), a different pane
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" }), w("w1:p2", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" }), w("w1:p2", { status: "blocked" })]));
  clock.advance(3000);
  // fire 3: snoozed (seq 3)
  quiet = "snoozed";
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" }), w("w1:p2", { status: "working" }), w("w1:p3", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" }), w("w1:p2", { status: "working" }), w("w1:p3", { status: "blocked" })]));
  clock.advance(3000);
  // fire 4: viewing -> nothing
  quiet = undefined;
  fresh.add("s1|w1:t1");
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" }), w("w1:p2", { status: "working" }), w("w1:p3", { status: "working" }), w("w1:p4", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" }), w("w1:p2", { status: "working" }), w("w1:p3", { status: "working" }), w("w1:p4", { status: "blocked" })]));
  clock.advance(3000);
  // fire 5: p2 inside its cooldown -> nothing
  fresh.clear();
  h.fire("s1", tree("i1", [w("w1:p2", { status: "blocked" })]));
  clock.advance(3000);
  notifier.close();
  const snap = store.snapshot();
  assert.equal(snap.events.length, 3, "exactly 3 events");
  assert.deepEqual(snap.events.map((x) => [x.outcome, x.seq]), [["pushed", 1], ["pushed", 2], ["snooze", 3]]);
  assert.deepEqual(alerts.map((a) => a.seq), [1, 2], "the sent alerts carry exactly the pushed seqs, in order");
  assert.equal(snap.newest, 3);
});

test("over a REAL activityFor: a snoozed hold stores one snooze row, the re-block 10 s later delivers with a NEW pushed seq, no cooldown line", () => {
  const home = mkdtempSync(join(tmpdir(), "hw-actpush-"));
  homes.push(home);
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const audit = { log: (event: string, fields?: Record<string, string | number>) => void audits.push({ event, fields: fields ?? {} }) };
  const { store, record } = activityFor(home, audit, () => 1_000);
  let quiet: QuietReason | undefined = "snoozed";
  const clock = makeClock();
  const h = makeHub();
  const alerts: Alert[] = [];
  const notifier = createNotifier({
    hub: h.hub,
    deliver: (a) => void alerts.push(a),
    views: { fresh: () => false },
    budget: { take: () => true },
    audit: (event, fields) => void audit.log(event, fields),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: () => quiet,
    record,
  });
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000); // held back by the snooze: one snooze row, no cooldown started
  const mid = store.snapshot();
  assert.equal(mid.events.length, 1);
  assert.equal(mid.events[0]!.outcome, "snooze");
  quiet = undefined; // the snooze ends 10 s later
  clock.advance(10_000);
  h.fire("s1", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("s1", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000); // the push goes out: the recorder and the cooldown agree
  assert.equal(alerts.length, 1, "the held-back row did not start the push cooldown");
  assert.ok(alerts[0]!.seq !== undefined && alerts[0]!.seq! > mid.events[0]!.seq, "a NEW pushed row's seq");
  const snap = store.snapshot();
  assert.deepEqual(snap.events.map((x) => x.outcome), ["snooze", "pushed"]);
  assert.equal(snap.events[1]!.seq, alerts[0]!.seq, "the alert carries exactly the pushed row's seq");
  assert.ok(!audits.some((a) => a.event === "push_dropped" && a.fields.why === "cooldown"), "no cooldown line");
  notifier.close();
});

test("the ONE wiring: activityFor appears exactly once in main.ts and once in http-fixture.ts (source pin)", () => {
  for (const file of ["./main.ts", "./http-fixture.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.equal(src.split("activityFor(").length - 1, 1, `${file}: ONE helper call - a second store on one HOME would duplicate seqs`);
  }
});
