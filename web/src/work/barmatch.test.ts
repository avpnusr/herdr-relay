import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkJournalEvent } from "../../../src/shared/workproto.ts";
import { matchBar, spansOf } from "./barmatch.ts";

const ev = (ts: number, kind: WorkJournalEvent["kind"], actor: string, more: Partial<WorkJournalEvent> = {}): WorkJournalEvent => ({ ts, kind, actor, ...more });

test("barmatch: a span runs from the assignment to the worker's result, newest first input", () => {
  const spans = spansOf([
    ev(50, "completed", "Ada", { assignment: "aaaaaaaa" }),
    ev(30, "assigned", "Milo", { to: "Kit", assignment: "bbbbbbbb" }),
    ev(10, "assigned", "Milo", { to: "Ada", assignment: "aaaaaaaa" }),
    ev(5, "assigned", "Milo", { to: "Kit", text: "no id: no span" }),
  ]);
  assert.deepEqual(spans, [{ id: "aaaaaaaa", worker: "Ada", from: 10, to: 50 }, { id: "bbbbbbbb", worker: "Kit", from: 30 }]);
});

test("barmatch: one, several, none (design 4.5)", () => {
  const spans = [{ id: "a", worker: "Ada", from: 10, to: 50 }, { id: "b", worker: "Kit", from: 10 }, { id: "c", worker: "Kit", from: 30, to: 60 }];
  assert.deepEqual(matchBar(spans, "Ada", { s: 20, e: 40 }, 100), { id: "a" });
  assert.equal(matchBar(spans, "Ada", { s: 5, e: 40 }, 100), "unknown", "began before the assignment and ran into it: never 'without one'");
  assert.equal(matchBar(spans, "Ada", { s: 60, e: 70 }, 100), "none");
  assert.equal(matchBar(spans, "Kit", { s: 40, e: 45 }, 100), "several", "two open during the bar");
  assert.deepEqual(matchBar(spans, "Kit", { s: 70, e: 80 }, 100), { id: "b" }, "the open one");
  assert.equal(matchBar(spans, "Kit", { s: 12, e: 35 }, 100), "several", "another one opens during the bar");
});

test("barmatch: work of an assignment whose start is not loaded is unknown, never 'without an assignment'", () => {
  const spans = spansOf([ev(50, "completed", "Ada", { assignment: "aaaaaaaa" }), ev(80, "started", "Kit", { assignment: "bbbbbbbb" })]);
  assert.equal(matchBar(spans, "Ada", { s: 20, e: 40 }, 100), "unknown");
  assert.equal(matchBar(spans, "Ada", { s: 60, e: 70 }, 100), "none", "after its result");
  assert.equal(matchBar(spans, "Kit", { s: 90, e: 95 }, 100), "unknown");
  const both = [...spans, { id: "c", worker: "Kit", from: 85, to: 99 }];
  assert.equal(matchBar(both, "Kit", { s: 90, e: 95 }, 100), "unknown", "not 'one of several' either");
});

test("barmatch: a span begins when the assignment was sent, and a queued one is no open work [lc98-f7]", () => {
  const spans = spansOf([
    ev(10, "assigned", "Milo", { to: "Kit", assignment: "aaaaaaaa", sentAt: 12 }),
    ev(14, "assigned", "Milo", { to: "Kit", assignment: "bbbbbbbb", sentAt: 60 }),
    ev(16, "assigned", "Milo", { to: "Kit", assignment: "cccccccc" }),
  ], new Set(["cccccccc"]));
  assert.deepEqual(spans, [{ id: "aaaaaaaa", worker: "Kit", from: 12 }, { id: "bbbbbbbb", worker: "Kit", from: 60 }]);
  assert.deepEqual(matchBar(spans, "Kit", { s: 20, e: 40 }, 100), { id: "aaaaaaaa" }, "not 'one of several' because of the queued ones");
});

test("barmatch: a moved assignment ends where its replacement starts; one that never ran leaves no span [lc98-f7]", () => {
  const moved = spansOf([
    ev(10, "assigned", "You", { to: "Kit", assignment: "aaaaaaaa", sentAt: 10 }),
    ev(30, "assigned", "You", { to: "Ada", assignment: "bbbbbbbb", replaces: "aaaaaaaa", sentAt: 31 }),
  ]);
  assert.deepEqual(moved, [{ id: "aaaaaaaa", worker: "Kit", from: 10, to: 30 }, { id: "bbbbbbbb", worker: "Ada", from: 31 }]);
  const never = spansOf([
    ev(10, "assigned", "You", { to: "Kit", assignment: "aaaaaaaa" }),
    ev(30, "assigned", "You", { to: "Ada", assignment: "bbbbbbbb", replaces: "aaaaaaaa" }),
  ]);
  assert.deepEqual(never.map((s) => s.id), ["bbbbbbbb"]);
  const headless = spansOf([ev(5, "started", "Kit", { assignment: "aaaaaaaa" }), ev(30, "assigned", "You", { to: "Ada", assignment: "bbbbbbbb", replaces: "aaaaaaaa" })]);
  assert.deepEqual(headless[0], { id: "aaaaaaaa", worker: "Kit", from: 0, headless: true, to: 30 });
});

test("barmatch: the owner's close ends the span like a result, and names the role, not You [lc109]", () => {
  const spans = spansOf([ev(10, "assigned", "Milo", { to: "Ada", assignment: "aaaaaaaa" }), ev(50, "closed", "You", { to: "Ada", assignment: "aaaaaaaa" })]);
  assert.equal(matchBar(spans, "Ada", { s: 60, e: 70 }, 100), "none", "after the close");
  assert.deepEqual(matchBar(spans, "Ada", { s: 20, e: 40 }, 100), { id: "aaaaaaaa" });
  const headless = spansOf([ev(50, "closed", "You", { to: "Ada", assignment: "aaaaaaaa" })]);
  assert.equal(matchBar(headless, "Ada", { s: 20, e: 40 }, 100), "unknown", "its start is not loaded");
  assert.deepEqual(spansOf([ev(50, "closed", "You", { assignment: "aaaaaaaa" })]), [], "no role named: no span");
});
