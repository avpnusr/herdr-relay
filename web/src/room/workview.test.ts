// [lc85 §4] The work overview of the queue page: one row per recorded assignment, grouped by what can be read from the answer and the room's cards; nothing is guessed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { missionsOf, reportRows, workGroups } from "./workview.ts";
import type { Card } from "./roomview.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const card = (role: string, label: string, status: string, state: string = status): Card => ({ paneId: `p-${role}`, session: "s", persona: { file: "milo", name: label }, role, label, status, state, cs: { variant: "idle", line: "available", bucket: "idle" } } as unknown as Card);
const a = (o: Partial<AssignmentView> & { task: string; worker: string }): AssignmentView => ({ from: "lead", by: "lead", kind: "task", title: `T ${o.task}`, dependsOn: [], at: NOW - 10 * MIN, state: "open", recordedFor: false, ...o });
const answer = (o: Partial<QueueAnswer> = {}): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [], ...o });
const cards = [card("lead", "Milo", "idle"), card("backend", "Kit", "working"), { ...card("frontend", "Ada", "idle"), cs: { variant: "idle", line: "next", bucket: "idle", assigned: true } } as Card, card("tests", "Pip", "blocked"), card("reviewer", "Remy", "working"), card("architect", "Vera", "working")];
const groups = (q: QueueAnswer | undefined, c: Card[] = cards) => Object.fromEntries(workGroups(q, c, NOW).map((g) => [g.key, g]));
const ids = (g: { rows: { id: string }[] } | undefined) => (g?.rows ?? []).map((r) => r.id);

test("running: open and the agent works; the source says queued or direct", () => {
  const g = groups(answer({ assignments: [a({ task: "one", worker: "backend", sentAt: NOW - 5 * MIN }), a({ task: "two", worker: "reviewer" })] }));
  assert.deepEqual(ids(g.running), ["work-row-backend-one", "work-row-reviewer-two"]);
  assert.deepEqual(g.running!.rows.map((r) => [r.name, r.title, r.source, r.verb, r.at, r.pane]), [["Kit", "T one", "Worker queue", "assigned", NOW - 5 * MIN, "p-backend"], ["Remy", "T two", "Direct assignment", "assigned", NOW - 10 * MIN, "p-reviewer"]]);
});

test("waiting: queued, a declared wait, an open dependency, an approval", () => {
  const g = groups(answer({
    waits: [{ worker: "reviewer", on: "backend", text: "the endpoint", by: "worker", since: NOW - 2 * MIN }],
    assignments: [
      a({ task: "q", worker: "frontend", state: "queued" }),
      a({ task: "dep", worker: "backend", dependsOn: ["free"] }),
      a({ task: "free", worker: "architect" }),
      a({ task: "rev", worker: "reviewer" }),
      a({ task: "appr", worker: "tests" }),
    ],
  }));
  assert.deepEqual(g.waiting!.rows.map((r) => [r.id, r.note, r.source]), [
    ["work-row-frontend-q", undefined, "Worker queue"],
    ["work-row-backend-dep", "Waiting for Vera: “\u2068T free\u2069”", "Direct assignment"],
    ["work-row-reviewer-rev", "Waiting for Kit: “\u2068the endpoint\u2069”", "Direct assignment"],
    ["work-row-tests-appr", "Needs your approval", "Direct assignment"],
  ]);
  assert.equal(g.waiting!.rows[0]!.verb, "queued");
});

test("assigned but not working: never called running; a restart or a gone agent is said", () => {
  const g = groups(answer({
    roles: [{ role: "reviewer", started: NOW - 5 * MIN }],
    assignments: [a({ task: "idle", worker: "frontend" }), a({ task: "old", worker: "reviewer" }), a({ task: "gone", worker: "debugger" })],
  }));
  assert.equal(g.running, undefined);
  assert.deepEqual(g.idle!.rows.map((r) => [r.id, r.note, r.pane]), [
    ["work-row-frontend-idle", "Assigned, not started", "p-frontend"],
    ["work-row-reviewer-old", "Remy was restarted after this was assigned", "p-reviewer"],
    ["work-row-debugger-gone", "Agent not running", undefined],
  ]);
  assert.equal(g.idle!.label, "Assigned, agent not working");
});

test("working without a recorded assignment: Vera is listed; done, queued and restarted records do not count", () => {
  const g = groups(answer({ roles: [{ role: "reviewer", started: NOW - 5 * MIN }], assignments: [a({ task: "one", worker: "backend" }), a({ task: "d", worker: "architect", state: "done", doneAt: NOW - MIN }), a({ task: "old", worker: "reviewer" })] }));
  assert.deepEqual(ids(g.unrecorded), ["work-row-reviewer-unrecorded", "work-row-architect-unrecorded"]);
  assert.deepEqual(ids(groups({ state: "none", holdAll: false, skipped: 0, workers: [] }).unrecorded), ["work-row-backend-unrecorded", "work-row-reviewer-unrecorded", "work-row-architect-unrecorded"]);
});

test("completed: the verdict or the result, no source without a queue delivery; 'newest 20' when full", () => {
  const done = (n: number, o: Partial<AssignmentView> = {}) => a({ task: `d${n}`, worker: "backend", state: "done", doneAt: NOW - n * MIN, ...o });
  const g = groups(answer({ assignments: [done(1, { kind: "review", verdict: "approved" }), done(2, { kind: "review", verdict: "changes", doneSummary: "two findings" }), done(3, { doneSummary: "shipped", sentAt: NOW - 9 * MIN })] }));
  assert.deepEqual(g.done!.rows.map((r) => [r.note, r.source, r.verb, r.at]), [["Approved", undefined, "finished", NOW - MIN], ["Changes requested: “\u2068two findings\u2069”", undefined, "finished", NOW - 2 * MIN], ["“\u2068shipped\u2069”", "Worker queue", "finished", NOW - 3 * MIN]]);
  assert.equal(g.done!.more, undefined);
  assert.equal(groups(answer({ assignments: Array.from({ length: 20 }, (_, i) => done(i)) })).done!.more, "newest 20");
});

test("a queue entry with no assignment record still counts; the lead's own day-old task does not", () => {
  const g = groups(answer({
    workers: [{ worker: "backend", held: false, pane: "ok", running: { id: "e1", task: "raw", by: "lead", addedAt: NOW - 9 * MIN, sentAt: NOW - 8 * MIN }, relaunched: false, queued: [{ id: "e2", task: "next", by: "lead", addedAt: NOW - MIN }], queuedCount: 1, doneCount: 0, done: [] }],
    assignments: [a({ task: "self", worker: "lead", at: NOW - 25 * 3_600_000 })],
  }));
  assert.deepEqual(ids(g.running), ["work-row-backend-raw"]);
  assert.deepEqual(ids(g.waiting), ["work-row-backend-next"]);
  assert.equal(g.idle, undefined);
  assert.deepEqual(ids(g.unrecorded), ["work-row-reviewer-unrecorded", "work-row-architect-unrecorded"]);
});

test("no groups without a readable answer or without the room's cards: nothing is claimed", () => {
  assert.deepEqual(workGroups(undefined, cards, NOW), []);
  for (const state of ["container", "unknown", "too_large"] as const) assert.deepEqual(workGroups(answer({ state }), cards, NOW), [], state);
  assert.deepEqual(workGroups(answer({ assignments: [a({ task: "one", worker: "backend" })] }), [], NOW), []);
});

test("missions: recorded assignments grouped by their exact label, a done count and no percent [lc85 e1]", () => {
  const qa = answer({ assignments: [
    a({ task: "one", worker: "backend", mission: "Checkout" }),
    a({ task: "two", worker: "frontend", state: "queued", mission: "Checkout" }),
    a({ task: "d", worker: "architect", state: "done", doneAt: NOW - MIN, mission: "Checkout" }),
    a({ task: "p", worker: "reviewer", mission: "__proto__" }),
    a({ task: "none", worker: "tests" }),
  ] });
  const m = missionsOf(workGroups(qa, cards, NOW));
  assert.deepEqual(m.map((x) => [x.label, x.done, x.rows.map((r) => [r.title, r.state])]), [
    ["Checkout", 1, [["T one", "Running"], ["T two", "Waiting"], ["T d", "Done"]]],
    ["__proto__", 0, [["T p", "Running"]]],
  ]);
  assert.equal(m[0]!.capped, false);
});

test("reports: finished assignments with a recorded report file, newest first, names only [lc85 e1]", () => {
  const done = (task: string, at: number, o: Partial<AssignmentView> = {}) => a({ task, worker: "backend", state: "done", doneAt: at, ...o });
  const r = reportRows(answer({ assignments: [done("old", NOW - 9 * MIN, { report: "old.md" }), done("new", NOW - MIN, { report: "new.md", kind: "review", verdict: "changes" }), done("bare", NOW), a({ task: "open", worker: "backend", report: "x.md" })] }), cards);
  assert.deepEqual(r.rows.map((x) => [x.name, x.title, x.file, x.verdict, x.at]), [["Kit", "T new", "new.md", "Changes requested", NOW - MIN], ["Kit", "T old", "old.md", undefined, NOW - 9 * MIN]]);
  assert.equal(r.capped, false);
  assert.deepEqual(reportRows(undefined, cards).rows, []);
});

test("[lc85 e2f] the report list only shows while the queue answer is readable: without the filter buttons the work must stay visible", () => {
  assert.match(readFileSync(new URL("RoomQueue.tsx", import.meta.url), "utf8"), /const onReports = a\?\.state === "ok" && reportsOf === session;/);
});
