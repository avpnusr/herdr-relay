// lc67 D1: lead-made assigns stay current; workerMade flag on CardTask.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardState, type CardStateInput } from "./cardstate.ts";
import type { AssignmentView } from "./assignview.ts";

const NOW = 1_700_000_000_000;
const av = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: NOW - 1000, state: "open", recordedFor: false, ...over,
});
const inp = (over: Partial<CardStateInput> = {}): CardStateInput =>
  ({ status: "working", now: NOW, role: "backend", assigns: [], ...over });

test("(a) lead-made older assign beats newer worker-made; workerMade false, more counts all open", () => {
  const lead = av({ task: "lead", by: "lead", at: NOW - 2000 });
  const worker = av({ task: "worker", by: "worker", at: NOW - 1000 });
  const s = cardState(inp({ assigns: [lead, worker] }));
  assert.equal(s.variant, "working");
  assert.equal(s.line, "current");
  assert.equal(s.task!.task, "lead");
  assert.equal(s.task!.workerMade, false);
  assert.equal(s.task!.more, 1);
});

test("(b) only worker-made open assign is current with workerMade true", () => {
  const worker = av({ task: "w", by: "worker", at: NOW - 1000 });
  const s = cardState(inp({ status: "idle", assigns: [worker] }));
  assert.equal(s.task!.task, "w");
  assert.equal(s.task!.workerMade, true);
  assert.equal(s.task!.more, 0);
});

test("(c) running task is worker-made while a lead-made open assign exists -> lead-made stays current", () => {
  const lead = av({ task: "lead", by: "lead", at: NOW - 2000 });
  const worker = av({ task: "wr", by: "worker", at: NOW - 1000 });
  const s = cardState(inp({ assigns: [lead, worker], runningTask: "wr" }));
  assert.equal(s.task!.task, "lead");
  assert.equal(s.task!.workerMade, false);
  assert.equal(s.task!.more, 1);
});

test("(d) running lead-made assign is not blocked by a newer worker-made open assign (same-class check)", () => {
  const run = av({ task: "run", by: "lead", at: NOW - 2000 });
  const worker = av({ task: "new", by: "worker", at: NOW - 1000 });
  const s = cardState(inp({ assigns: [run, worker], runningTask: "run" }));
  assert.equal(s.task!.task, "run");
  assert.equal(s.task!.workerMade, false);
  assert.equal(s.task!.more, 1);
  // tie with another lead later in the list: running still wins a tie, and the newer worker does not block it
  const otherLead = av({ task: "other", by: "lead", at: NOW - 2000 });
  const tie = cardState(inp({ assigns: [run, otherLead, worker], runningTask: "run" }));
  assert.equal(tie.task!.task, "run");
  assert.equal(tie.task!.workerMade, false);
  assert.equal(tie.task!.more, 2);
});

test("(e) deep-frozen input does not throw and yields the lead-preferred current", () => {
  const lead = Object.freeze({ ...av({ task: "lead", by: "lead", at: NOW - 2000 }) });
  const worker = Object.freeze({ ...av({ task: "worker", by: "worker", at: NOW - 1000 }) });
  const assigns = Object.freeze([lead, worker]);
  const input = Object.freeze({ status: "working" as const, now: NOW, role: "backend", assigns });
  let s!: ReturnType<typeof cardState>;
  assert.doesNotThrow(() => { s = cardState(input); });
  assert.equal(s.task!.task, "lead");
  assert.equal(s.task!.workerMade, false);
});

test("(f) an assign with at: NaN is ignored as before; only it -> no task", () => {
  const nanLead = av({ task: "bad", by: "lead", at: NaN as never });
  const worker = av({ task: "good", by: "worker", at: NOW - 1000 });
  const s = cardState(inp({ assigns: [nanLead, worker] }));
  assert.equal(s.task!.task, "good");
  assert.equal(s.task!.workerMade, true);
  const onlyNan = cardState(inp({ status: "idle", assigns: [nanLead] }));
  assert.equal("task" in onlyNan, false);
  assert.equal(onlyNan.line, "available");
});

test("(g) last is unchanged: done worker-made assign appears with workerMade true", () => {
  const leadDone = av({ task: "leadDone", by: "lead", state: "done", doneAt: NOW - 5000, at: NOW - 6000 });
  const workerDone = av({ task: "workerDone", by: "worker", state: "done", doneAt: NOW - 100, at: NOW - 200 });
  const idle = cardState(inp({ status: "idle", assigns: [leadDone, workerDone] }));
  assert.equal(idle.line, "last");
  assert.equal(idle.task!.task, "workerDone");
  assert.equal(idle.task!.workerMade, true);
  assert.equal(idle.task!.doneAt, NOW - 100);
  const finished = cardState(inp({ status: "done", assigns: [workerDone] }));
  assert.equal(finished.task!.workerMade, true);
});
