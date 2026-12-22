// lc67 e1: Handoff model caps, stable sort, frozen input, junk table and source word pin.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildHandoffModel } from "./handoffmodel.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { QueueAnswer, QueueWaitView } from "../../../src/shared/queueview.ts";

const NOW = 1_700_000_000_000;
const asg = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: NOW - 20_000, state: "open", recordedFor: false, ...over,
});
const wait = (worker: string, on: string, text: string, since: number): QueueWaitView => ({ worker, on, text, by: "worker", since });
const base = (over: Record<string, unknown> = {}) => ({ session: "acme", now: NOW, waits: [] as QueueWaitView[], ...over });

test("200-row input -> at most 20 rows, newest first", () => {
  const waits = Array.from({ length: 200 }, (_, i) => wait(`w${String(i).padStart(3, "0")}`, "lead", "x", NOW - 1000 * (i + 1)));
  const out = buildHandoffModel(base({ waits }));
  assert.equal(out.length, 20);
  assert.deepEqual(out.map((h) => h.at), Array.from({ length: 20 }, (_, i) => NOW - 1000 * (i + 1)));
});

test("done results beyond 3 per worker are dropped (newest 3 kept)", () => {
  const assignments = Array.from({ length: 5 }, (_, i) => asg({ task: `d${i}`, state: "done", doneAt: NOW - (i + 1) * 1000 }));
  const out = buildHandoffModel(base({ assignments }));
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((h) => (h.ref.t === "assign" ? h.ref.task : "")), ["d0", "d1", "d2"]);
});

test("stable sort: at desc, state rank assigned<waiting<reported<result<message, then to/from/subject", () => {
  const at = NOW - 5000;
  const assigns: AssignmentView[] = [
    asg({ task: "b", worker: "zeta", at, from: "lead" }),
    asg({ task: "a", worker: "alpha", at, from: "lead" }),
    asg({ task: "done", worker: "alpha", at: at - 1000, state: "done", doneAt: at, from: "lead" }),
    asg({ task: "done2", worker: "beta", at: at - 1000, state: "done", doneAt: at, from: "lead" }),
    asg({ task: "rep", worker: "backend", at: at - 1000, from: "lead" }),
  ];
  const feed = [{ id: "m1", at, from: "x", to: "y", fromPane: "w1:p5", toPane: "w1:p1", text: "DONE rep", state: "confirmed" as const }];
  const waits = [wait("reviewer", "backend", "w", at)];
  const paneOf = new Map([["backend", "w1:p5"]]);
  const out = buildHandoffModel(base({ assignments: assigns, waits, feed, leadPane: "w1:p1", paneOf }));
  const keys = out.map((h) => `${h.at}|${h.state}|${h.to}|${h.from}`);
  // same `at`: assigned first (alpha, zeta sorted by to), waiting, reported, then result (alpha then beta)
  assert.equal(out[0]!.state, "assigned");
  assert.equal(out[0]!.to, "alpha");
  assert.equal(out[1]!.to, "zeta");
  assert.equal(out[2]!.state, "waiting");
  assert.equal(out[3]!.state, "reported");
  assert.equal(out[4]!.state, "result");
  assert.equal(out[4]!.to, "lead");
  assert.equal(out[5]!.state, "result");
  assert.equal(keys.length, 6);
});

test("frozen input is not mutated and does not throw; returned rows are independent", () => {
  const deep = <T,>(o: T): T => {
    if (o !== null && typeof o === "object") {
      for (const v of Object.values(o)) deep(v);
      Object.freeze(o);
    }
    return o;
  };
  const assignments = deep([asg({ task: "t2" }), asg({ task: "t1", worker: "frontend", from: "architect" })]);
  const waits = deep([wait("reviewer", "backend", "x", NOW - 1000)]);
  const paneOf = deep(new Map([["backend", "w1:p5"]]));
  const input = deep({ session: "acme", now: NOW, waits, assignments, leadPane: "w1:p1", paneOf, feed: [], queue: undefined });
  let out: ReturnType<typeof buildHandoffModel> = [];
  assert.doesNotThrow(() => { out = buildHandoffModel(input); });
  assert.equal(out.length, 3);
  assert.deepEqual(assignments.map((a) => a.task), ["t2", "t1"]);
  assert.equal(waits.length, 1);
  out[0]!.subject = "mutated";
  assert.equal(assignments.some((a) => a.title === "mutated"), false);
});

test("junk shapes never throw and produce no rows (or only the valid ones)", () => {
  const junkCalls: Array<Record<string, unknown>> = [
    {},
    { session: "acme" },
    { session: "acme", now: NOW, waits: undefined },
    { session: "acme", now: NOW, waits: null },
    { session: "acme", now: NOW, waits: [null, 5, "x", { worker: "a" }] },
    { session: "acme", now: NOW, waits: [], assignments: [null, 5, "x", { worker: "b" }, { worker: "b", task: "t" }] },
    { session: "acme", now: NOW, waits: [], assignments: undefined, queue: { workers: [null, { worker: "b" }, { worker: "b", running: null, done: 5 }] } as unknown as QueueAnswer },
    { session: "acme", now: NOW, waits: [], feed: [null, { state: "confirmed" }] as unknown as never[], leadPane: "w1:p1", paneOf: new Map([["backend", "w1:p5"]]) },
    { session: "acme", now: NOW, waits: [], paneOf: { get: () => { throw new Error("boom"); } } as unknown as Map<string, string> },
  ];
  for (const c of junkCalls) {
    let out: unknown;
    assert.doesNotThrow(() => { out = buildHandoffModel(c as never); }, JSON.stringify(c));
    assert.equal(Array.isArray(out), true);
  }
});

test("source: no forbidden words and no Date.now; pure (no DOM/DOM timers)", () => {
  const src = readFileSync(new URL("./handoffmodel.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /stuck|acknowledged/i);
  assert.doesNotMatch(src, /Date\.now|document\.|window\.|setTimeout|setInterval/);
});
