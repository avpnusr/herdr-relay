// lc67 e1: Handoff model rows 1-9 and 12 (pure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHandoffModel, STALE_OPEN_MS, RESULT_WINDOW_MS, DONE_PER_WORKER } from "./handoffmodel.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { QueueAnswer, QueueWaitView, QueueWorkerView, EntryView } from "../../../src/shared/queueview.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";

const NOW = 1_700_000_000_000;
const asg = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Fix login",
  dependsOn: [], at: NOW - 20_000, state: "open", recordedFor: false, ...over,
});
const wait = (worker: string, on: string, text: string, since: number): QueueWaitView => ({ worker, on, text, by: "worker", since });
const entry = (id: string, task: string, over: Partial<EntryView> = {}): EntryView => ({ id, task, by: "lead", addedAt: NOW - 50_000, ...over });
const wv = (worker: string, over: Partial<QueueWorkerView> = {}): QueueWorkerView =>
  ({ worker, held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...over });
const qa = (workers: QueueWorkerView[]): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers });
const feed = (over: Partial<FeedEntry> = {}): FeedEntry => ({
  id: "m1", at: NOW - 5000, from: "herdr-relay.backend", to: "herdr-relay.lead", fromPane: "w1:p5", toPane: "w1:p1",
  text: "DONE t1", state: "confirmed", ...over,
});
const base = (over: Record<string, unknown> = {}) => ({ session: "acme", now: NOW, waits: [] as QueueWaitView[], ...over });

test("constants", () => {
  assert.equal(STALE_OPEN_MS, 24 * 3_600_000);
  assert.equal(RESULT_WINDOW_MS, 24 * 3_600_000);
  assert.equal(DONE_PER_WORKER, 3);
});

test("row 1: open assignment -> assigned (sentAt ?? at); title fallback task; review flag; empty/title defaults", () => {
  const a = asg({ at: NOW - 5000, sentAt: NOW - 4000 });
  const out = buildHandoffModel(base({ assignments: [a] }));
  assert.deepEqual(out, [{
    id: `a|backend|t1|${a.at}`, from: "lead", to: "backend", subject: "Fix login", state: "assigned", at: NOW - 4000,
    ref: { t: "assign", worker: "backend", task: "t1", review: false },
  }]);
  const noSent = buildHandoffModel(base({ assignments: [asg({ task: "t2", title: "", kind: "review" })] }));
  assert.equal(noSent[0]!.subject, "t2");
  assert.equal(noSent[0]!.at, NOW - 20_000);
  assert.deepEqual(noSent[0]!.ref, { t: "assign", worker: "backend", task: "t2", review: true });
});

test("lead's own task (worker lead, from lead) makes no handoff row; open or done", () => {
  const openSelf = asg({ worker: "lead", from: "lead", task: "lc76-lead", title: "Running the team" });
  assert.deepEqual(buildHandoffModel(base({ assignments: [openSelf] })), []);
  const doneSelf = asg({ worker: "lead", from: "lead", task: "lc76-lead", title: "Running the team", state: "done", doneAt: NOW - 1000 });
  assert.deepEqual(buildHandoffModel(base({ assignments: [doneSelf] })), []);
  // a lead record for another role is still a handoff row (recordedFor)
  const forRole = asg({ worker: "backend", from: "architect", task: "rev", title: "Review it" });
  const out = buildHandoffModel(base({ assignments: [forRole] }));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.from, "architect");
  assert.equal(out[0]!.to, "backend");
});

test("row 2: queued assignment produces NO row (and blocks queue fallback for the same worker/task)", () => {
  const q = qa([wv("backend", { running: entry("a1", "t1", { sentAt: NOW - 1000 }) })]);
  assert.deepEqual(buildHandoffModel(base({ queue: q, assignments: [asg({ state: "queued" })] })), []);
});

test("row 3/4: dependsOn existing open/done/unknown; first valid dependency wins; done/unknown -> assigned", () => {
  const depOpen = asg({ task: "dep1", worker: "frontend", title: "Dep task" });
  const a = asg({ task: "t1", worker: "backend", dependsOn: ["missing", "dep1"] });
  const waiting = buildHandoffModel(base({ assignments: [a, depOpen] }));
  const wr = waiting.find((h) => h.state === "waiting")!;
  assert.ok(wr);
  assert.equal(waiting.length, 2, "one row per assignment: waiting row + dependency assigned row");
  assert.equal(wr.from, "frontend");
  assert.equal(wr.to, "backend");
  assert.equal(wr.subject, "Dep task", "dependency row subject is the dependency title");
  assert.equal(wr.at, a.at);
  assert.equal(wr.id, `a|backend|t1|${a.at}`);
  assert.deepEqual(wr.ref, { t: "assign", worker: "backend", task: "t1", review: false });
  const depDone = asg({ task: "dep1", worker: "frontend", state: "done", doneAt: NOW - 1000 });
  const doneCase = buildHandoffModel(base({ assignments: [asg({ dependsOn: ["dep1"] }), depDone] }));
  assert.equal(doneCase.find((h) => h.ref.t === "assign" && h.ref.task === "t1")!.state, "assigned");
  assert.equal(buildHandoffModel(base({ assignments: [asg({ dependsOn: ["nope"] })] }))[0]!.state, "assigned");
});

test("row 5: confirmed DONE -> reported for any assigner when at >= at; unconfirmed/old/other task ignored", () => {
  const a = asg({ at: NOW - 10_000 });
  const opts = { assignments: [a], leadPane: "w1:p1", paneOf: new Map([["backend", "w1:p5"]]) };
  const rep = buildHandoffModel(base({ ...opts, feed: [feed()] }));
  assert.deepEqual(rep, [{
    id: `a|backend|t1|${a.at}`, from: "backend", to: "lead", subject: "Fix login", state: "reported", at: NOW - 5000,
    ref: { t: "assign", worker: "backend", task: "t1", review: false },
  }]);
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed({ state: "unconfirmed" })] }))[0]!.state, "assigned");
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed({ at: a.at - 1 })] }))[0]!.state, "assigned");
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed({ text: "DONE other" })] }))[0]!.state, "assigned");
  const roleAssigned = asg({ from: "architect", at: NOW - 10_000 });
  const roleRep = buildHandoffModel(base({ assignments: [roleAssigned], leadPane: "w1:p1", paneOf: new Map([["backend", "w1:p5"]]), feed: [feed()] }));
  assert.equal(roleRep[0]!.state, "reported", "N7: from need not be lead");
  assert.equal(roleRep[0]!.to, "lead");
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed()], leadPane: undefined }))[0]!.state, "assigned");
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed()], paneOf: undefined }))[0]!.state, "assigned");
  const ambiguous = new Map<string, unknown>([["backend", ["w1:p5", "w1:p6"]]]);
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed()], paneOf: ambiguous }))[0]!.state, "assigned");
});

test("precedence: done > reported > waiting > assigned", () => {
  const dep = asg({ task: "dep1", worker: "frontend" });
  const done = asg({ state: "done", doneAt: NOW - 1000, at: NOW - 10_000 });
  const outDone = buildHandoffModel(base({
    assignments: [done, dep], leadPane: "w1:p1", paneOf: new Map([["backend", "w1:p5"]]), feed: [feed({ at: NOW - 500 })],
  }));
  assert.equal(outDone.find((h) => h.ref.t === "assign" && h.ref.task === "t1")!.state, "result");
  const open = asg({ at: NOW - 10_000, dependsOn: ["dep1"] });
  const outRep = buildHandoffModel(base({
    assignments: [open, dep], leadPane: "w1:p1", paneOf: new Map([["backend", "w1:p5"]]), feed: [feed({ at: NOW - 500 })],
  }));
  assert.equal(outRep.find((h) => h.ref.t === "assign" && h.ref.task === "t1")!.state, "reported");
});

test("row 6: done -> result worker -> assigner at doneAt; review verdicts exposed, never guessed; task ignores verdict", () => {
  const a = asg({ task: "r1", state: "done", kind: "review", doneAt: NOW - 2000 });
  const none = buildHandoffModel(base({ assignments: [a] }));
  assert.deepEqual(none, [{
    id: `a|backend|r1|${a.at}`, from: "backend", to: "lead", subject: "Fix login", state: "result", at: NOW - 2000,
    ref: { t: "assign", worker: "backend", task: "r1", review: true },
  }]);
  assert.equal(Object.hasOwn((none[0]!.ref as { verdict?: string }), "verdict"), false);
  for (const verdict of ["approved", "changes"] as const) {
    const out = buildHandoffModel(base({ assignments: [asg({ task: "r1", state: "done", kind: "review", verdict, doneAt: NOW - 2000 })] }));
    assert.deepEqual(out[0]!.ref, { t: "assign", worker: "backend", task: "r1", review: true, verdict });
  }
  const taskVerdict = buildHandoffModel(base({ assignments: [asg({ kind: "task", state: "done", doneAt: NOW - 2000, verdict: "approved" as never })] }));
  assert.equal(Object.hasOwn((taskVerdict[0]!.ref as { verdict?: string }), "verdict"), false);
  const roleFrom = buildHandoffModel(base({ assignments: [asg({ from: "architect", state: "done", doneAt: NOW - 2000 })] }));
  assert.equal(roleFrom[0]!.from, "backend");
  assert.equal(roleFrom[0]!.to, "architect");
});

test("row 7 & 6 windows: open older than 24 h dropped; done older than 24 h dropped; exact 24 h kept", () => {
  assert.deepEqual(buildHandoffModel(base({ assignments: [asg({ at: NOW - STALE_OPEN_MS - 1 })] })), []);
  assert.equal(buildHandoffModel(base({ assignments: [asg({ at: NOW - STALE_OPEN_MS })] })).length, 1);
  assert.deepEqual(buildHandoffModel(base({ assignments: [asg({ state: "done", doneAt: NOW - RESULT_WINDOW_MS - 1 })] })), []);
  assert.equal(buildHandoffModel(base({ assignments: [asg({ state: "done", doneAt: NOW - RESULT_WINDOW_MS })] })).length, 1);
});

test("row 8: queue fallback only when NO AssignmentView for that worker+task; assigned/result data as today", () => {
  const q = qa([wv("backend", {
    running: entry("a1", "Q", { sentAt: NOW - 1000 }),
    queued: [entry("q1", "Queued")],
    done: [
      entry("d1", "D1", { sentAt: NOW - 9000, doneAt: NOW - 8000 }),
      entry("d2", "D2", { addedAt: NOW - 7000 }),
    ],
  })]);
  const out = buildHandoffModel(base({ queue: q }));
  assert.deepEqual(out, [
    { id: `q|backend|Q|${NOW - 1000}`, from: "lead", to: "backend", subject: "Q", state: "assigned", at: NOW - 1000, ref: { t: "queue", worker: "backend", task: "Q" } },
    { id: `q|backend|D2|${NOW - 7000}`, from: "lead", to: "backend", subject: "D2", state: "result", at: NOW - 7000, ref: { t: "queue", worker: "backend", task: "D2" } },
    { id: `q|backend|D1|${NOW - 8000}`, from: "lead", to: "backend", subject: "D1", state: "result", at: NOW - 8000, ref: { t: "queue", worker: "backend", task: "D1" } },
  ]);
  const withAsg = buildHandoffModel(base({ queue: q, assignments: [asg({ task: "Q" })] }));
  assert.equal(withAsg.some((h) => h.ref.t === "queue" && h.ref.task === "Q"), false, "assignment suppresses fallback for Q");
});

test("row 9: declared wait live -> waiting; merge with dependency waiting on same (to,from): wait form wins", () => {
  const w = wait("reviewer", "backend", "needs the API", NOW - 4000);
  const out = buildHandoffModel(base({ waits: [w] }));
  assert.deepEqual(out, [{
    id: `w|reviewer|backend|${w.since}`, from: "backend", to: "reviewer", subject: "needs the API", state: "waiting", at: w.since,
    ref: { t: "wait", worker: "reviewer", on: "backend" },
  }]);
  assert.deepEqual(buildHandoffModel(base({ waits: [wait("a", "b", "old", NOW - 6 * 3_600_000 - 1)] })), []);
  const dep = asg({ task: "dep1", worker: "backend", title: "Dep" });
  const cur = asg({ task: "my1", worker: "reviewer", title: "Mine", dependsOn: ["dep1"], at: NOW - 8000 });
  const merged = buildHandoffModel(base({
    assignments: [cur, dep],
    waits: [wait("reviewer", "backend", "wait text", NOW - 3000)],
  }));
  assert.equal(merged.filter((h) => h.state === "waiting").length, 1, "one waiting row for the same pair");
  assert.equal(merged.filter((h) => h.ref.t === "wait").length, 1, "wait form wins (ref/id wait)");
  assert.deepEqual(merged.find((h) => h.state === "waiting"), {
    id: `w|reviewer|backend|${NOW - 3000}`, from: "backend", to: "reviewer", subject: "wait text", state: "waiting", at: NOW - 3000,
    ref: { t: "wait", worker: "reviewer", on: "backend" },
  });
  const otherPair = buildHandoffModel(base({
    assignments: [cur, dep],
    waits: [wait("tests", "backend", "other", NOW - 3000)],
  }));
  assert.equal(otherPair.filter((h) => h.state === "waiting").length, 2, "different pair is a separate waiting row");
});

test("row 12: future > 60 s dropped, <= 60 s kept; NaN/negative/oversized at skipped", () => {
  assert.equal(buildHandoffModel(base({ assignments: [asg({ at: NOW + 60_000 })] })).length, 1);
  assert.deepEqual(buildHandoffModel(base({ assignments: [asg({ at: NOW + 60_001 })] })), []);
  assert.deepEqual(buildHandoffModel(base({ assignments: [asg({ at: Number.NaN })] })), []);
  assert.deepEqual(buildHandoffModel(base({ assignments: [asg({ at: -1 })] })), []);
  assert.deepEqual(buildHandoffModel(base({ assignments: [asg({ at: 8_640_000_000_000_001 })] })), []);
  assert.equal(buildHandoffModel(base({ waits: [wait("a", "b", "near", NOW + 60_000)] })).length, 1);
  assert.deepEqual(buildHandoffModel(base({ waits: [wait("a", "b", "far", NOW + 60_001)] })), []);
  assert.deepEqual(buildHandoffModel(base({ waits: [wait("a", "b", "neg", -1)] })), []);
});
