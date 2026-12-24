// lc94 p9: "Finished" is a recent event, then "Available"; a long declared wait is stuck; the last accomplishment stays for 7 days.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WAITING_STUCK_MS, cardState, type CardStateInput } from "./cardstate.ts";
import type { AssignmentView } from "./assignview.ts";

const NOW = 1_700_000_000_000;
const WIN = 10 * 60_000;
const DAY = 24 * 3_600_000;
const av = (over: Partial<AssignmentView> = {}): AssignmentView => ({ task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title", dependsOn: [], at: NOW - 30 * DAY, state: "open", recordedFor: false, ...over });
const done = (ago: number, over: Partial<AssignmentView> = {}) => av({ task: "d1", title: "Responsive layout", state: "done", doneAt: NOW - ago, ...over });
const st = (over: Partial<CardStateInput> = {}) => cardState({ status: "done", now: NOW, role: "backend", assigns: [], doneWindowMs: WIN, ...over });

test("done is Finished only within the window after `since`", () => {
  for (const since of [NOW, NOW - WIN, NOW + 30_000]) assert.equal(st({ since }).variant, "finished", `since ${since - NOW}`);
  for (const since of [NOW - WIN - 1, NOW + 61_000, -1, Number.NaN, undefined]) assert.equal(st({ ...(since !== undefined ? { since } : {}) }).variant, "idle", `since ${since}`);
});

test("after the window an open assignment is assigned, never available; unknown is never either", () => {
  const open = st({ since: NOW - DAY, assigns: [av()] });
  assert.deepEqual([open.variant, open.line, open.assigned], ["idle", "next", true]);
  assert.equal(st({ status: "idle", assigns: [av()] }).assigned, true);
  assert.equal(st({ status: "idle", role: "lead", assigns: [av({ worker: "lead", at: NOW - 1000 })] }).assigned, true);
  assert.equal(st({ status: "idle" }).assigned, undefined);
  const unknown = st({ status: "unknown", assigns: [av(), done(1000)] });
  assert.deepEqual([unknown.variant, unknown.assigned, unknown.completed], ["unknown", undefined, undefined]);
});

test("completed: the newest queue record of an available worker, up to 7 days old", () => {
  const two = [done(3 * DAY, { task: "old", title: "Older" }), done(2 * DAY)];
  assert.deepEqual(st({ status: "idle", assigns: two }).completed, { title: "Responsive layout", at: NOW - 2 * DAY });
  assert.deepEqual(st({ since: NOW - DAY, assigns: two }).completed, { title: "Responsive layout", at: NOW - 2 * DAY });
  assert.deepEqual(st({ status: "idle", assigns: [done(7 * DAY)] }).completed, { title: "Responsive layout", at: NOW - 7 * DAY });
  assert.equal(st({ status: "idle", assigns: [done(7 * DAY + 1)] }).completed, undefined);
  assert.equal(st({ status: "idle" }).completed, undefined, "no record, no line");
  assert.equal(st({ status: "idle", assigns: [av(), done(1000)] }).completed, undefined, "not available");
  assert.equal(st({ since: NOW, assigns: two }).completed, undefined, "Finished says it already");
  assert.equal(st({ status: "working", assigns: two }).completed, undefined);
  assert.equal(st({ status: "idle", assigns: [done(DAY)], relaunchedAt: NOW - 1000 }).completed, undefined, "hidden by a relaunch like every assignment");
});

test("a declared wait of 15 minutes or more is stuck; a dependency never is", () => {
  const wait = (ago: number) => st({ status: "idle", wait: { on: "frontend", text: "x", since: NOW - ago } });
  assert.equal(wait(WAITING_STUCK_MS - 1).stuck, undefined);
  assert.equal(wait(WAITING_STUCK_MS).stuck, true);
  const dep = st({ status: "idle", assigns: [av({ dependsOn: ["d"] }), av({ task: "d", worker: "frontend" })] });
  assert.deepEqual([dep.variant, dep.stuck], ["waiting", undefined]);
});
