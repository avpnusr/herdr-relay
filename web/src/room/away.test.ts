// lc76 "While you were away": the mark per device and session, and the lines from recorded queue facts only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { AWAY_MIN_MS, awayUpdates, cameBack, leftAway, markRead, provenEmpty, readAway } from "./away.ts";

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

test("first visit shows nothing; under 10 minutes away shows nothing; after that `from` is the time of leaving and stays until read", () => {
  const s = store();
  assert.equal(cameBack(s, "a", NOW), undefined);
  leftAway(s, "a", NOW);
  assert.equal(cameBack(s, "a", NOW + AWAY_MIN_MS - 1), undefined);
  assert.equal(cameBack(s, "a", NOW + AWAY_MIN_MS), NOW);
  leftAway(s, "a", NOW + 30 * MIN);
  assert.equal(cameBack(s, "a", NOW + 90 * MIN), NOW, "not read yet: the older mark wins");
  assert.equal(readAway(s, "b").from, undefined, "per session");
  markRead(s, "a");
  assert.deepEqual(readAway(s, "a"), {});
  assert.equal(cameBack(s, "a", NOW + 120 * MIN), undefined, "read: nothing comes back");
});

test("a broken or blocked store is not an error", () => {
  const bad = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
  assert.doesNotThrow(() => { leftAway(bad, "a", NOW); cameBack(bad, "a", NOW); markRead(bad, "a"); });
  const junk = { getItem: () => '{"leftAt":"x","from":-1}', setItem: () => {} };
  assert.deepEqual(readAway(junk, "a"), {});
  assert.deepEqual(readAway({ getItem: () => "null" }, "a"), {});
});

const asg = (o: Partial<AssignmentView>): AssignmentView => ({ task: "t1", worker: "tests", from: "lead", by: "lead", kind: "task", title: "Run the tests", dependsOn: [], at: NOW - 60 * MIN, state: "open", recordedFor: true, ...o });
const names: Record<string, string> = { lead: "Milo", tests: "Pip", backend: "Kit", frontend: "Ada" };
const base = { from: NOW - 30 * MIN, to: NOW, nameOf: (r: string) => names[r] ?? r };

test("only events after `from` and up to the return; decisions, blockers, results, assignments; one line per agent with the rest counted", () => {
  const u = awayUpdates({
    ...base,
    asks: [{ id: "q1", text: "Keep **both** layouts?", since: NOW - 20 * MIN }, { id: "q0", text: "old", since: NOW - 50 * MIN }],
    waits: [{ worker: "frontend", on: "backend", text: "the api", by: "worker", since: NOW - 10 * MIN }],
    assignments: [
      asg({ task: "a", state: "done", doneAt: NOW - 5 * MIN, doneSummary: "109 tests passed" }),
      asg({ task: "b", at: NOW - 4 * MIN, title: "Next round" }),
      asg({ task: "c", worker: "backend", at: NOW - 3 * MIN, title: "Fix the api" }),
      asg({ task: "d", state: "done", doneAt: NOW - 45 * MIN }),
      asg({ task: "e", state: "done", doneAt: NOW + 5 * MIN }),
    ],
  });
  assert.equal(u.count, 5);
  assert.equal(u.hidden, 0);
  assert.deepEqual(u.lines.map((l) => [l.role, l.text, l.more]), [
    ["lead", "asks you: “\u2068Keep both layouts?\u2069”", 0],
    ["frontend", "is waiting for Kit: \u2068the api\u2069", 0],
    ["tests", "finished “\u2068Run the tests\u2069”: \u2068109 tests passed\u2069", 1],
    ["backend", "got the task “\u2068Fix the api\u2069”", 0],
  ]);
});

test("review verdicts, a queued task, a result without a summary; more than six agents are cut and counted", () => {
  const u = awayUpdates({
    ...base,
    assignments: [
      asg({ worker: "a1", state: "done", kind: "review", verdict: "approved", doneAt: NOW - MIN }),
      asg({ worker: "a2", state: "done", kind: "review", verdict: "changes", doneAt: NOW - 2 * MIN }),
      asg({ worker: "a3", state: "done", doneAt: NOW - 3 * MIN }),
      asg({ worker: "a4", state: "queued", at: NOW - 4 * MIN }),
      ...[5, 6, 7, 8].map((n) => asg({ worker: `a${n}`, at: NOW - n * MIN })),
    ],
  });
  assert.deepEqual(u.lines.map((l) => l.text).slice(0, 4), ["approved “\u2068Run the tests\u2069”", "asked for changes on “\u2068Run the tests\u2069”", "finished “\u2068Run the tests\u2069”", "has a new task waiting: “\u2068Run the tests\u2069”"]);
  assert.equal(u.lines.length, 6);
  assert.equal(u.hidden, 2);
});

test("nothing recorded: no updates", () => assert.deepEqual(awayUpdates(base), { count: 0, lines: [], hidden: 0 }));

test("'nothing happened' is proven only by a readable answer that came after the return", () => {
  assert.equal(provenEmpty(0, "ok", NOW, NOW), true);
  assert.equal(provenEmpty(0, "none", NOW + 1, NOW), true, "no queue log: nothing can be recorded");
  assert.equal(provenEmpty(0, "ok", NOW - 1, NOW), false, "stale: the poll paused while the page was hidden");
  for (const state of ["too_large", "unknown", "container", undefined]) assert.equal(provenEmpty(0, state, NOW + 1, NOW), false, String(state));
  assert.equal(provenEmpty(0, "ok", undefined, NOW), false);
  assert.equal(provenEmpty(2, "ok", NOW + 1, NOW), false);
  assert.equal(provenEmpty(undefined, "ok", NOW + 1, NOW), false);
});
