import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBudget,
  createNotifier,
  DEBOUNCE_MS,
  COOLDOWN_MS,
  type Alert,
  type Budget,
} from "./notify.ts";
import type { Hub } from "./hub.ts";
import type { AgentStatus, SessionSummary, SessionTree } from "../shared/protocol.ts";

// --- fakes: manual clock, manual hub ----------------------------------------------------------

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

function makeHub(initial: string[] = ["s1"]) {
  const names = [...initial];
  const subs = new Map<string, Array<(t: TreeMsg) => void>>();
  const stored = new Map<string, SessionTree>();
  const instances = new Map<string, string>();
  let listFn: ((l: SessionSummary[]) => void) | undefined;
  const summary = (name: string): SessionSummary => ({
    name, state: "running", directory: "/x",
    counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 },
  });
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
  return {
    hub, fire,
    subCount: (name: string) => (subs.get(name) ?? []).length,
    setInstance: (name: string, i: string) => { instances.set(name, i); },
    setList: (l: string[]) => { names.splice(0, names.length, ...l); listFn?.(names.map(summary)); },
  };
}

interface TestPane { paneId: string; status?: AgentStatus; agentName?: string; tabId?: string }

function tree(instance: string, panes: TestPane[] = []): SessionTree {
  const p: SessionTree["panes"] = {};
  for (const x of panes) {
    p[x.paneId] = {
      paneId: x.paneId, tabId: x.tabId ?? "w1:t1", workspaceId: "w1",
      agentName: x.agentName, status: x.status, cwd: "/x", title: "",
    };
  }
  return { name: "s1", instance, workspaces: [], panes: p };
}

function makeEnv(o: { names?: string[]; budget?: Budget; start?: boolean; finishedDelayMs?: () => number; quiet?: () => "snoozed" | "quiet" | undefined } = {}) {
  const clock = makeClock();
  const h = makeHub(o.names ?? ["s1"]);
  const alerts: Alert[] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const fresh = new Set<string>();
  let notifier: ReturnType<typeof createNotifier> | undefined;
  const start = () => {
    notifier = createNotifier({
      hub: h.hub,
      deliver: (a) => { alerts.push(a); },
      views: { fresh: (session, tab) => fresh.has(`${session}|${tab}`) },
      budget: o.budget ?? createBudget({ now: clock.now }),
      audit: (event, fields) => { audits.push({ event, fields }); },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      finishedDelayMs: o.finishedDelayMs ?? (() => 0),
      quietReason: o.quiet ?? (() => undefined),
    });
    return notifier;
  };
  if (o.start !== false) start();
  return {
    clock, h, alerts, audits, fresh, start,
    questionPushed: (session: string, askedAt: number) => notifier?.questionPushed(session, askedAt),
    close: () => notifier?.close(),
  };
}

const w = (paneId: string, o: { status?: AgentStatus; agentName?: string; tabId?: string } = {}): TestPane =>
  ({ paneId, status: o.status, agentName: o.agentName, tabId: o.tabId });

// --- the notifier ------------------------------------------------------------------------------

test("first sight sets the baseline and never alerts (working, done, blocked first seen)", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("pW", { status: "working" }), w("pD", { status: "done" }), w("pB", { status: "blocked" })]));
  e.clock.advance(60_000);
  assert.equal(e.alerts.length, 0);
  assert.equal(e.audits.length, 0);
});

test("working -> blocked alerts blocked only after 3000 ms (nothing at 2999)", () => {
  assert.equal(DEBOUNCE_MS, 3000);
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  e.clock.advance(2999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1);
  assert.deepEqual(e.alerts, [{ kind: "blocked", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("working -> done and working -> idle alert finished", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" }), w("p2", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" }), w("p2", { status: "idle" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts.map((a) => [a.pane, a.kind]), [["p1", "finished"], ["p2", "finished"]]);
});

test("focus flips never alert: done -> idle and idle -> done", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1); // the real finish
  e.h.fire("s1", tree("i1", [w("p1", { status: "idle" })])); // focus: done -> idle
  e.clock.advance(3000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // idle -> done
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
  assert.equal(e.audits.length, 0); // no hidden timer was even dropped by cooldown
});

test("done then idle within 3 s alerts finished exactly once", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "idle" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("blocked -> working alerts nothing; blocked -> done alerts finished (coalescing)", () => {
  const eA = makeEnv();
  eA.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  eA.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  eA.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  eA.clock.advance(3000);
  assert.equal(eA.alerts.length, 0);
  assert.equal(eA.audits.length, 0);

  const eB = makeEnv();
  eB.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  eB.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  eB.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  eB.clock.advance(3000);
  assert.deepEqual(eB.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("working -> blocked -> working inside the debounce alerts nothing", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.clock.advance(10_000);
  assert.equal(e.alerts.length, 0);
  assert.equal(e.audits.length, 0);
});

test("working -> unknown -> done still alerts finished; unknown is never stored", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "unknown" })]));
  e.clock.advance(1000);
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("an agent that exits is forgotten: pane gone then done again is a baseline, no alert", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // pending finished timer
  e.h.fire("s1", tree("i1", [])); // pane gone: key and timer are dropped
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // new agent, first seen done
  e.clock.advance(10_000);
  assert.equal(e.alerts.length, 0);
  assert.equal(e.audits.length, 0);
});

test("a pane losing its status or becoming a worker is forgotten and never alerts", () => {
  const eA = makeEnv();
  eA.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  eA.h.fire("s1", tree("i1", [w("p1", { status: undefined })])); // shell: status gone
  eA.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  eA.clock.advance(10_000);
  assert.equal(eA.alerts.length, 0);

  const eB = makeEnv();
  eB.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  eB.h.fire("s1", tree("i1", [w("p1", { status: "done", agentName: "w1" })])); // became a worker
  eB.clock.advance(10_000);
  assert.equal(eB.alerts.length, 0);
});

test("no name and name 'lead' both alert; 'worker' never", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [
    w("pA", { status: "working" }),
    w("pB", { status: "working", agentName: "lead" }),
    w("pC", { status: "working", agentName: "worker" }),
  ]));
  e.h.fire("s1", tree("i1", [
    w("pA", { status: "done" }),
    w("pB", { status: "done", agentName: "lead" }),
    w("pC", { status: "done", agentName: "worker" }),
  ]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts.map((a) => a.pane).sort(), ["pA", "pB"]);
});

test("disconnected cancels pending timers and the next tree is a baseline", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // pending finished timer
  e.h.fire("s1", { disconnected: true });
  e.clock.advance(10_000);
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // baseline
  e.clock.advance(10_000);
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1); // works normally again
});

test("an instance change cancels pending timers and re-baselines", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // pending timer for i1
  e.h.fire("s1", tree("i2", [w("p1", { status: "done" })])); // instance change: re-baseline
  e.clock.advance(10_000);
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i2", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i2", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
});

test("fire-time instance check: instanceOf differs -> no alert", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.h.setInstance("s1", "i9"); // hub reconnected to a new instance without a tree yet
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 0);
  assert.equal(e.audits.length, 0);
});

test("cooldown: 30 s per (pane, class), blocked/finished and panes independent", () => {
  assert.equal(COOLDOWN_MS, 30_000);
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000); // t=3000: alert #1, finished cooldown until 33000
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000); // t=6000: dropped by cooldown
  e.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })])); // done -> blocked
  e.clock.advance(3000); // t=9000: blocked alert (independent class)
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  e.clock.advance(3000); // t=12000: blocked dropped by its own cooldown
  e.clock.advance(18_000); // t=30000
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" }), w("p2", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" }), w("p2", { status: "done" })]));
  e.clock.advance(3000); // t=33000: p1 allowed again (exactly 30 s), p2 never alerted
  assert.deepEqual(e.alerts.map((a) => [a.pane, a.kind, a.tab]), [
    ["p1", "finished", "w1:t1"], ["p1", "blocked", "w1:t1"], ["p1", "finished", "w1:t1"], ["p2", "finished", "w1:t1"],
  ]);
  assert.deepEqual(e.audits, [
    { event: "push_dropped", fields: { why: "cooldown" } },
    { event: "push_dropped", fields: { why: "cooldown" } },
  ]);
});

test("budget: 31 panes inside a minute deliver 30, one budget audit line, the window slides", () => {
  const e = makeEnv();
  const panes = Array.from({ length: 31 }, (_, i) => w(`p${i}`, { status: "working" as AgentStatus }));
  e.h.fire("s1", tree("i1", panes));
  e.h.fire("s1", tree("i1", panes.map((p) => ({ ...p, status: "done" as AgentStatus }))));
  e.clock.advance(3000); // t=3000: 30 deliver, the 31st is budget-dropped with ONE audit line
  assert.equal(e.alerts.length, 30);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "budget" } }]);
  e.clock.advance(60_000); // t=63000: the 30 takes at t=3000 have slid out
  e.h.fire("s1", tree("i1", [w("p0", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p0", { status: "done" })]));
  e.clock.advance(3000); // t=66000: past p0's cooldown (33000) and past the window
  assert.equal(e.alerts.length, 31);
  assert.equal(e.audits.length, 1);
});

test("suppression: a fresh view drops with why viewing and sets no cooldown; another tab delivers", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.fresh.add("s1|w1:t1");
  e.clock.advance(3000); // dropped: the owner is looking at that tab
  assert.equal(e.alerts.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "viewing" } }]);
  e.fresh.delete("s1|w1:t1");
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000); // t=6000: delivers, proving the viewing drop set no cooldown
  assert.equal(e.alerts.length, 1);
  e.fresh.add("s1|w9:t9"); // a view on another tab does not suppress
  e.h.fire("s1", tree("i1", [w("p2", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p2", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 2);
  assert.equal(e.audits.length, 1);
});

test("the alert carries the pane id and the tab id of the latest tree", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working", tabId: "w1:t1" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done", tabId: "w2:t2" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w2:t2", pane: "p1" }]);
});

test("subscriptions: start list, onList adds and baselines, vanished unsubscribes, close cleans up", () => {
  const e = makeEnv({ names: ["s1", "s2"], start: false });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })])); // stored before subscribe: the baseline tree
  e.start();
  assert.equal(e.h.subCount("s1"), 1);
  assert.equal(e.h.subCount("s2"), 1);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);

  e.h.fire("s3", tree("i1", [w("pX", { status: "working" })])); // not subscribed yet, only stored
  e.h.setList(["s1", "s2", "s3"]);
  assert.equal(e.h.subCount("s3"), 1);
  e.h.fire("s3", tree("i1", [w("pX", { status: "done" })])); // baseline working came from hub.tree
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 2);

  e.h.setList(["s1"]); // s2 vanishes
  assert.equal(e.h.subCount("s2"), 0);
  e.h.fire("s2", tree("i1", [w("pY", { status: "working" })]));
  e.h.fire("s2", tree("i1", [w("pY", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 2); // late trees of a vanished session are ignored

  e.h.fire("s1", tree("i1", [w("p2", { status: "working" })])); // p2 has no cooldown
  e.h.fire("s1", tree("i1", [w("p2", { status: "done" })]));
  e.close();
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 2); // the pending timer was cleared
  assert.equal(e.h.subCount("s1"), 0);
  e.h.setList(["s1", "s4"]);
  assert.equal(e.h.subCount("s4"), 0); // onList was unsubscribed too
});

test("createBudget: sliding window", () => {
  let t = 0;
  const b = createBudget({ now: () => t, max: 2, windowMs: 100 });
  assert.equal(b.take(), true); // t=0
  t = 10; assert.equal(b.take(), true);
  t = 50; assert.equal(b.take(), false); // 0 and 10 still in the window
  t = 101; assert.equal(b.take(), true); // 0 slid out
  t = 130; assert.equal(b.take(), true); // 10 slid out
  t = 140; assert.equal(b.take(), false); // 101 and 130 in the window
  t = 231; assert.equal(b.take(), true); // both slid out

  const d = createBudget({ now: () => 0 }); // defaults: 30 per 60 s
  for (let i = 0; i < 30; i++) assert.equal(d.take(), true);
  assert.equal(d.take(), false);
});

// --- alert delay (alert delay spec): the finished alert waits, the blocked stays immediate ---

test("a finished alert waits the full delay: 2 min, nothing at 119 s", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1);
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("answering the lead inside the delay cancels the wait: -> working at 60 s, no alert at 120 s", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(60_000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })])); // the owner answered
  e.clock.advance(60_000);
  assert.equal(e.alerts.length, 0);
  assert.equal(e.audits.length, 0); // cancelled, not dropped: no audit either
});

test("a new finish restarts the full delay: alert only at 90 s + delay", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(60_000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })])); // cancelled
  e.clock.advance(30_000); // t=90 s
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // restart: due at 210 s
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0, "not before the full delay from the SECOND finish");
  e.clock.advance(1); // t=210 s
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("a blocked alert stays at 3 s even with a 15 min delay", () => {
  const e = makeEnv({ finishedDelayMs: () => 900_000 });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  e.clock.advance(2999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1);
  assert.deepEqual(e.alerts, [{ kind: "blocked", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("the delay is read at transition time: a later change moves the next finish, not the pending timer", () => {
  let delay = 120_000;
  const e = makeEnv({ finishedDelayMs: () => delay });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // due at 120 s (the old delay)
  delay = 300_000;
  e.clock.advance(120_000);
  assert.equal(e.alerts.length, 1, "the pending timer kept its time"); // fired at 120 s
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // due at 120 s + 300 s = 420 s
  e.clock.advance(299_999);
  assert.equal(e.alerts.length, 1, "the new finish uses the NEW delay");
  e.clock.advance(1);
  assert.equal(e.alerts.length, 2);
});

test("done -> idle (focus) inside the wait neither cancels nor restarts it", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // due at 120 s
  e.clock.advance(60_000);
  assert.equal(e.alerts.length, 0, "nothing inside the wait");
  e.h.fire("s1", tree("i1", [w("p1", { status: "idle" })])); // focus flip inside the finished class
  e.clock.advance(59_999);
  assert.equal(e.alerts.length, 0, "the flip neither cancels nor restarts");
  e.clock.advance(1); // 120 s from the FIRST finish, not 180 from the flip
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "p1" }]);
});

test("a fresh view still drops the delayed alert at expiry with why viewing", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.fresh.add("s1|w1:t1");
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0, "nothing inside the wait");
  assert.equal(e.audits.length, 0, "no drop before expiry");
  e.clock.advance(1);
  assert.equal(e.alerts.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "viewing" } }]);
});

// --- team-quiet (addendum): the finished alert fires only when the whole team is quiet ---------

test("a lead finish while a worker works holds; the alert comes one full delay after quiet", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "working", agentName: "w" })]));
  e.clock.advance(120_000); // the lead is done, but the worker still runs
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })])); // quiet at t=120s
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1); // t=240s: one full delay after the team became quiet
  assert.deepEqual(e.alerts, [{ kind: "finished", session: "s1", tab: "w1:t1", pane: "pL" }]);
});

test("a worker that stopped before the lead finishes does not hold the alert", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })]));
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1);
  assert.equal(e.alerts.length, 1); // one delay after the finish itself
});

test("a worker starting during the wait cancels it; quiet again starts a FULL delay", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })])); // timer due at 120s
  e.clock.advance(60_000);
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "working", agentName: "w" })])); // hold
  e.clock.advance(60_000); // t=120s: the original timer would have fired here
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })])); // quiet at t=120s
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1);
  assert.equal(e.alerts.length, 1); // 120s after quiet, not 120s after the finish
});

test("the lead answering during a held wait clears it: no alert even after quiet", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "working", agentName: "w" })])); // held
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "working", agentName: "w" })])); // answered
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })])); // quiet
  e.clock.advance(240_000);
  assert.equal(e.alerts.length, 0);
});

test("a worker flapping working/idle inside the delay restarts the timer each time it stops", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })])); // timer due at 120s
  e.clock.advance(30_000);
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "working", agentName: "w" })]));
  e.clock.advance(30_000); // t=60s
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })])); // fresh timer due at 180s
  e.clock.advance(119_999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1); // t=180s
  assert.equal(e.alerts.length, 1);
});

test("a blocked or unknown worker does not hold the finished alert", () => {
  const eA = makeEnv({ finishedDelayMs: () => 120_000 });
  eA.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  eA.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "blocked", agentName: "w" })]));
  eA.clock.advance(120_000);
  assert.equal(eA.alerts.length, 1, "a blocked worker means the team is stalled: no hold");

  const eB = makeEnv({ finishedDelayMs: () => 120_000 });
  eB.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  eB.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "unknown", agentName: "w" })]));
  eB.clock.advance(120_000);
  assert.equal(eB.alerts.length, 1, "unknown never holds");
});

test("a lead first seen done while a worker runs never alerts, even after quiet", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "working", agentName: "w" })])); // baseline: NOT awaiting
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })])); // quiet
  e.clock.advance(240_000);
  assert.equal(e.alerts.length, 0);
});

test("two lead-like panes are both held by one working worker and both alert after quiet", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000 });
  e.h.fire("s1", tree("i1", [w("pA", { status: "working" }), w("pB", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pA", { status: "done" }), w("pB", { status: "done" }), w("pW", { status: "working", agentName: "w" })]));
  e.clock.advance(120_000);
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("pA", { status: "done" }), w("pB", { status: "done" }), w("pW", { status: "idle", agentName: "w" })]));
  e.clock.advance(120_000);
  assert.deepEqual(e.alerts.map((a) => a.pane).sort(), ["pA", "pB"]);
});

test("delay 0 keeps the 3 s debounce under the same quiet condition", () => {
  const e = makeEnv({ finishedDelayMs: () => 0 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "idle", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "working", agentName: "w" })]));
  e.clock.advance(10_000);
  assert.equal(e.alerts.length, 0);
  e.h.fire("s1", tree("i1", [w("pL", { status: "done" }), w("pW", { status: "idle", agentName: "w" })]));
  e.clock.advance(2999);
  assert.equal(e.alerts.length, 0);
  e.clock.advance(1);
  assert.equal(e.alerts.length, 1);
});

test("a blocked lead alert stays immediate while a worker runs", () => {
  const e = makeEnv({ finishedDelayMs: () => 900_000 });
  e.h.fire("s1", tree("i1", [w("pL", { status: "working" }), w("pW", { status: "working", agentName: "w" })]));
  e.h.fire("s1", tree("i1", [w("pL", { status: "blocked" }), w("pW", { status: "working", agentName: "w" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.alerts, [{ kind: "blocked", session: "s1", tab: "w1:t1", pane: "pL" }]);
});

// --- snooze / quiet hours (snooze spec, N1) ------------------------------------------------------

test("a snoozed finished alert is dropped with push_dropped snoozed; no cooldown, no budget, and it alerts right after the snooze ends", () => {
  let quiet: "snoozed" | undefined = "snoozed";
  const e = makeEnv({ finishedDelayMs: () => 120_000, quiet: () => quiet });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(120_000);
  assert.equal(e.alerts.length, 0, "dropped");
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "snoozed" } }]);
  quiet = undefined; // the snooze ends
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // a NEW finish
  e.clock.advance(120_000);
  assert.equal(e.alerts.length, 1, "the same pane alerts normally right after, no cooldown was set");
});

test("a snoozed blocked alert is dropped too, without consuming cooldown or budget", () => {
  const e = makeEnv({ quiet: () => "snoozed" });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "blocked" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "snoozed" } }]);
});

test("quiet hours drop with why quiet; a viewing drop still comes first", () => {
  let quiet: "quiet" | undefined = "quiet";
  const e = makeEnv({ quiet: () => quiet });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "quiet" } }]);
  // viewing beats quiet
  const e2 = makeEnv({ quiet: () => "quiet" });
  e2.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e2.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e2.fresh.add("s1|w1:t1");
  e2.clock.advance(3000);
  assert.deepEqual(e2.audits, [{ event: "push_dropped", fields: { why: "viewing" } }], "viewing comes first");
});

test("a snooze set after the wait started drops it at fire time; cleared before it delivers", () => {
  let quiet: "snoozed" | undefined = undefined;
  const e = makeEnv({ finishedDelayMs: () => 120_000, quiet: () => quiet });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  quiet = "snoozed"; // set after the wait started, read at fire time
  e.clock.advance(120_000);
  assert.equal(e.alerts.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "snoozed" } }]);

  const e2 = makeEnv({ finishedDelayMs: () => 120_000, quiet: () => quiet }); // quiet still set at transition
  e2.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  quiet = undefined; // cleared before it fires
  e2.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e2.clock.advance(120_000);
  assert.equal(e2.alerts.length, 1, "cleared before fire: it delivers");
});

test("a dropped alert never fires later by itself", () => {
  const e = makeEnv({ finishedDelayMs: () => 120_000, quiet: () => "snoozed" });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(120_000);
  assert.equal(e.audits.length, 1);
  e.clock.advance(3600_000);
  assert.equal(e.alerts.length, 0, "nothing re-arms a dropped alert");
  assert.equal(e.audits.length, 1, "no extra audit lines");
});

test("the quiet drop audit is rate-limited to one per minute per why", () => {
  const e = makeEnv({ quiet: () => "snoozed" });
  for (const pane of ["p1", "p2", "p3"]) {
    e.h.fire("s1", tree("i1", [w(pane, { status: "working" })]));
    e.h.fire("s1", tree("i1", [w(pane, { status: "done" })]));
    e.clock.advance(3000); // a blocked-style short wait keeps this inside a minute
  }
  assert.equal(e.audits.filter((a) => a.fields.why === "snoozed").length, 1, "one snoozed line per minute");
  e.clock.advance(60_000); // the next minute gets one more
  e.h.fire("s1", tree("i1", [w("p4", { status: "working" })]));
  e.h.fire("s1", tree("i1", [w("p4", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.audits.filter((a) => a.fields.why === "snoozed").length, 2, "the window slid");
});

// --- watch() [lc30-fix]: throwaway test sessions are never subscribed ------------------------------

test("watch: a session the dep ignores is never subscribed - no state, no timers, no deliver, no record; a watched one still alerts", () => {
  const clock = makeClock();
  const h = makeHub(["webui-test-abc", "real-session"]);
  const alerts: Alert[] = [];
  const records: unknown[] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const budgets = { taken: 0 };
  const notifier = createNotifier({
    hub: h.hub,
    deliver: (a) => void alerts.push(a),
    views: { fresh: () => false },
    budget: { take: () => { budgets.taken++; return true; } },
    audit: (event, fields) => void audits.push({ event, fields }),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: () => undefined,
    watch: (n) => !n.startsWith("webui-test-"),
    record: (d) => { records.push(d); return 1; },
  });
  // the ignored throwaway session: blocked and done, NOTHING happens
  h.fire("webui-test-abc", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("webui-test-abc", tree("i1", [w("w1:p1", { status: "blocked" })]));
  h.fire("webui-test-abc", tree("i1", [w("w1:p1", { status: "done" })]));
  clock.advance(60_000);
  assert.equal(alerts.length, 0, "no deliver");
  assert.equal(records.length, 0, "no record, no activity row");
  assert.equal(budgets.taken, 0, "no budget use");
  assert.deepEqual(audits, [], "no audit line");
  // a later list update that drops it stays a no-op; a watched session still alerts
  h.fire("real-session", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("real-session", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000);
  assert.equal(alerts.length, 1, "the watched session alerts");
  assert.equal(alerts[0]!.session, "real-session");
  assert.equal(records.length, 1, "and records");
  notifier.close();
});

test("watch: a session appearing LATER in the list is ignored too (the onList loop honours it)", () => {
  const clock = makeClock();
  const h = makeHub(["kept"]);
  const alerts: Alert[] = [];
  const notifier = createNotifier({
    hub: h.hub,
    deliver: (a) => void alerts.push(a),
    views: { fresh: () => false },
    budget: { take: () => true },
    audit: () => {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: () => undefined,
    watch: (n) => n !== "webui-test-late",
  });
  h.setList(["kept", "webui-test-late"]); // appears after startup: the loop must skip it
  h.fire("webui-test-late", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("webui-test-late", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000);
  assert.equal(alerts.length, 0, "never subscribed, never a timer");
  assert.equal(h.subCount("webui-test-late"), 0, "no tree subscription either");
  notifier.close();
});

test("GUARD: without a watch dep every session is watched (today's behaviour)", () => {
  const clock = makeClock();
  const h = makeHub(["webui-test-abc"]);
  const alerts: Alert[] = [];
  const notifier = createNotifier({
    hub: h.hub,
    deliver: (a) => void alerts.push(a),
    views: { fresh: () => false },
    budget: { take: () => true },
    audit: () => {},
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    finishedDelayMs: () => 0,
    quietReason: () => undefined,
  });
  h.fire("webui-test-abc", tree("i1", [w("w1:p1", { status: "working" })]));
  h.fire("webui-test-abc", tree("i1", [w("w1:p1", { status: "blocked" })]));
  clock.advance(3000);
  assert.equal(alerts.length, 1, "no watch dep: everything alerts");
  notifier.close();
});


// --- lc113-a2: redundant Finished alert after a pushed question --------------------------------

test("[lc113-a2] finished is dropped with why asked when a question alert was pushed for a question asked within 60 s before the stop; a later finish alerts", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.clock.advance(1000);
  const stopAt = e.clock.now();
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.questionPushed("s1", stopAt - 60_000); // exactly 60 s before the stop: still drops
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 0);
  assert.deepEqual(e.audits, [{ event: "push_dropped", fields: { why: "asked" } }]);
  // a later finish (more than 60 s after the old question was asked) still alerts
  e.clock.advance(120_000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.clock.advance(1000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
  assert.equal(e.alerts[0]!.kind, "finished");
});

test("[lc113-a2] finished still alerts when the pushed question was asked more than 60 s before the stop, or for another session", () => {
  const e = makeEnv({ names: ["s1", "s2"] });
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.clock.advance(1000);
  const stopAt = e.clock.now();
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })]));
  e.questionPushed("s1", stopAt - 60_001);
  e.questionPushed("s2", stopAt);
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
  assert.equal(e.alerts[0]!.kind, "finished");
  assert.equal(e.audits.length, 0);
});


test("[lc113-a2fix] a finish after the lead worked again alerts even within 60 s of the old pushed question", () => {
  const e = makeEnv();
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })]));
  e.clock.advance(1000);
  e.questionPushed("s1", e.clock.now());
  e.clock.advance(10_000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // first stop, finished timer pending
  e.clock.advance(1000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "working" })])); // owner answered; lead works again
  e.clock.advance(30_000);
  e.h.fire("s1", tree("i1", [w("p1", { status: "done" })])); // new stop, 42 s after the old question
  e.clock.advance(3000);
  assert.equal(e.alerts.length, 1);
  assert.equal(e.alerts[0]!.kind, "finished");
});
