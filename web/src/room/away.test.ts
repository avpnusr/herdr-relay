// lc76 "While you were away": the mark per device and session, and the lines from recorded queue facts only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { AWAY_MIN_MS, awayUpdates, cameBack, leftAway, markRead, provenEmpty, readAway, visitSince } from "./away.ts";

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
  assert.equal(u.summary, "1 assignment finished, 2 new tasks, 1 new question for you, 1 agent waiting");
  assert.deepEqual(u.lines.map((l) => l.ask), [true, undefined, undefined, undefined], "the lead's question line opens the conversation");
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
  assert.equal(u.summary, "1 assignment finished, 1 review approved, 1 review asked for changes, 5 new tasks");
});

test("lc85: 'at least' when every done record the server shows falls inside the absence", () => {
  const list = (n: number, verdict?: "approved") => Array.from({ length: n }, (_, k) => asg({ task: `t${k}`, state: "done", doneAt: NOW - (k + 1) * 1000, ...(verdict !== undefined ? { verdict } : {}) }));
  assert.equal(awayUpdates({ ...base, assignments: list(20) }).summary, "at least 20 assignments finished");
  assert.equal(awayUpdates({ ...base, assignments: list(20, "approved") }).summary, "at least 20 reviews approved");
  assert.equal(awayUpdates({ ...base, assignments: list(19) }).summary, "19 assignments finished");
  assert.equal(awayUpdates({ ...base, assignments: [...list(19), asg({ task: "old", state: "done", doneAt: NOW - 45 * MIN })] }).summary, "19 assignments finished", "an older record is in view: nothing is missing");
  assert.doesNotMatch(JSON.stringify(awayUpdates({ ...base, assignments: list(20) })), /finding|resolved/i);
});

test("nothing recorded: no updates", () => assert.deepEqual(awayUpdates(base), { count: 0, results: 0, summary: "", lines: [], hidden: 0 }));

test("'nothing happened' is proven only by a readable answer that came after the return", () => {
  assert.equal(provenEmpty(0, "ok", NOW, NOW), true);
  assert.equal(provenEmpty(0, "none", NOW + 1, NOW), true, "no queue log: nothing can be recorded");
  assert.equal(provenEmpty(0, "ok", NOW - 1, NOW), false, "stale: the poll paused while the page was hidden");
  for (const state of ["too_large", "unknown", "container", undefined]) assert.equal(provenEmpty(0, state, NOW + 1, NOW), false, String(state));
  assert.equal(provenEmpty(0, "ok", undefined, NOW), false);
  assert.equal(provenEmpty(2, "ok", NOW + 1, NOW), false);
  assert.equal(provenEmpty(undefined, "ok", NOW + 1, NOW), false);
});

test("lc85 F4: `results` counts the finished records of the absence", () => {
  const base = { from: 0, to: 100, nameOf: String };
  assert.equal(awayUpdates(base).results, 0);
  assert.equal(awayUpdates({ ...base, assignments: [{ task: "t", worker: "w", from: "lead", title: "x", state: "done", at: 1, doneAt: 5 }, { task: "u", worker: "w", from: "lead", title: "y", state: "running", at: 6 }] as never }).results, 1);
});

test("visitSince [lc98-f7]: per key; a short absence keeps the mark the last visit counted from", () => {
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  assert.equal(visitSince(store, "@activity:a", 1_000_000), undefined, "a first visit");
  leftAway(store, "@activity:a", 1_000_000);
  assert.equal(visitSince(store, "@activity:a", 1_000_000 + 5_000), undefined, "a reload: still the first visit");
  leftAway(store, "@activity:a", 1_010_000);
  const later = 1_010_000 + AWAY_MIN_MS;
  assert.equal(visitSince(store, "@activity:a", later), 1_010_000);
  leftAway(store, "@activity:a", later + 3_000);
  assert.equal(visitSince(store, "@activity:a", later + 4_000), 1_010_000, "the older mark stays");
  assert.equal(visitSince(store, "@activity:b", later), undefined, "another session has its own");
});
