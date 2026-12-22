// lc67 fx1 N3: a future role started (relaunchedAt) must not hide assignments; same 60 s slack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardState, type CardStateInput } from "./cardstate.ts";
import type { AssignmentView } from "./assignview.ts";

const NOW = 1_700_000_000_000;
const av = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: NOW - 5000, state: "open", recordedFor: false, ...over,
});
const inp = (over: Partial<CardStateInput> = {}): CardStateInput =>
  ({ status: "working", now: NOW, role: "backend", assigns: [], ...over });

test("future role started (> now + 60 s) is ignored: assignment stays current", () => {
  const s = cardState(inp({ assigns: [av()], relaunchedAt: NOW + 60_001 }));
  assert.equal(s.variant, "working");
  assert.equal(s.line, "current");
  assert.equal(s.task!.task, "t1");
  const far = cardState(inp({ assigns: [av()], relaunchedAt: NOW + 10 * 60_000 }));
  assert.equal(far.task!.task, "t1");
});

test("started boundary: now + 60 s is kept (hides older assignments), +60.001 s is ignored", () => {
  const kept = cardState(inp({ assigns: [av()], relaunchedAt: NOW + 60_000 }));
  assert.equal(kept.line, "unavailable");
  assert.equal("task" in kept, false);
  const ignored = cardState(inp({ assigns: [av()], relaunchedAt: NOW + 60_001 }));
  assert.equal(ignored.line, "current");
  assert.equal(ignored.task!.task, "t1");
});

test("ordinary relaunch still hides older assignments and keeps newer ones", () => {
  const older = av({ task: "old", at: NOW - 5000 });
  const newer = av({ task: "new", at: NOW - 500 });
  const s = cardState(inp({ assigns: [older, newer], relaunchedAt: NOW - 1000 }));
  assert.equal(s.task!.task, "new");
  const none = cardState(inp({ assigns: [older], relaunchedAt: NOW - 1000 }));
  assert.equal(none.line, "unavailable");
});

test("future startedAt (workedAt) is ignored beyond 60 s; boundary now + 60 s is kept", () => {
  const far = cardState(inp({ assigns: [av()], startedAt: NOW + 60_001 }));
  assert.equal(Object.hasOwn(far.task!, "startedAt"), false);
  const edge = cardState(inp({ assigns: [av()], startedAt: NOW + 60_000 }));
  assert.equal(edge.task!.startedAt, NOW + 60_000);
});
