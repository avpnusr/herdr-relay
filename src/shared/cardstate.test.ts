// lc67 B4a: cardState table rows (each row/status/assign shape) + current/last/reported/paused/wait rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardState, type CardState, type CardStateInput, type CardTask } from "./cardstate.ts";
import type { AssignmentView } from "./assignview.ts";
import type { WorkerStatus } from "./queueview.ts";

const NOW = 1_700_000_000_000;
const av = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: NOW - 5000, state: "open", recordedFor: false, ...over,
});
const openA = av();
const doneA = av({ state: "done", doneAt: NOW - 1000, kind: "review", doneSummary: "Done it", report: "r.md", verdict: "approved" });
const inp = (over: Partial<CardStateInput> = {}): CardStateInput => ({ status: "idle", now: NOW, role: "backend", assigns: [], since: NOW, doneWindowMs: 600_000, ...over }); // done: just now
const tv = (a: AssignmentView, more = 0, extra: Partial<CardTask> = {}): CardTask => ({
  task: a.task, title: a.title, assignedBy: a.from, recordedFor: a.recordedFor, since: a.at, kind: a.kind, more,
  ...(a.summary !== undefined ? { summary: a.summary } : {}),
  ...(a.brief !== undefined ? { brief: a.brief } : {}),
  ...(a.report !== undefined ? { report: a.report } : {}),
  ...(a.verdict !== undefined ? { verdict: a.verdict } : {}),
  ...(a.doneSummary !== undefined ? { doneSummary: a.doneSummary } : {}),
  ...(a.doneAt !== undefined ? { doneAt: a.doneAt } : {}),
  workerMade: a.by === "worker",
  ...extra,
});

const rows: Array<{ name: string; input: CardStateInput; want: CardState }> = [
  { name: "blocked + no assign -> needs", input: inp({ status: "blocked" }), want: { variant: "needs", line: "needs", bucket: "needs" } },
  { name: "blocked + open assign -> needs with current task", input: inp({ status: "blocked", assigns: [openA] }), want: { variant: "needs", line: "needs", bucket: "needs", task: tv(openA) } },
  { name: "blocked + done only -> needs no task", input: inp({ status: "blocked", assigns: [doneA] }), want: { variant: "needs", line: "needs", bucket: "needs" } },
  { name: "working + no assign -> unavailable", input: inp({ status: "working" }), want: { variant: "working", line: "unavailable", bucket: "working" } },
  { name: "working + open -> current", input: inp({ status: "working", assigns: [openA] }), want: { variant: "working", line: "current", bucket: "working", task: tv(openA) } },
  { name: "working + done only -> unavailable no task", input: inp({ status: "working", assigns: [doneA] }), want: { variant: "working", line: "unavailable", bucket: "working" } },
  { name: "done + no assign -> finished unavailable", input: inp({ status: "done" }), want: { variant: "finished", line: "unavailable", bucket: "finished" } },
  { name: "done + open -> finished current", input: inp({ status: "done", assigns: [openA] }), want: { variant: "finished", line: "current", bucket: "finished", task: tv(openA) } },
  { name: "done + done only -> finished last", input: inp({ status: "done", assigns: [doneA] }), want: { variant: "finished", line: "last", bucket: "finished", task: tv(doneA) } },
  { name: "idle + no assign -> idle available", input: inp({ status: "idle" }), want: { variant: "idle", line: "available", bucket: "idle" } },
  { name: "idle + open -> idle next", input: inp({ status: "idle", assigns: [openA] }), want: { variant: "idle", line: "next", bucket: "idle", task: tv(openA), assigned: true } },
  { name: "idle + done only fresh -> idle last", input: inp({ status: "idle", assigns: [doneA] }), want: { variant: "idle", line: "last", bucket: "idle", task: tv(doneA), completed: { title: doneA.title, at: doneA.doneAt! } } },
  { name: "unknown + no assign -> unknown available", input: inp({ status: "unknown" }), want: { variant: "unknown", line: "available", bucket: "idle" } },
  { name: "unknown + open -> unknown next", input: inp({ status: "unknown", assigns: [openA] }), want: { variant: "unknown", line: "next", bucket: "idle", task: tv(openA) } },
  { name: "unknown + done only fresh -> unknown last", input: inp({ status: "unknown", assigns: [doneA] }), want: { variant: "unknown", line: "last", bucket: "idle", task: tv(doneA) } },
];
for (const row of rows) test(row.name, () => assert.deepEqual(cardState(row.input), row.want));

test("lead card (role lead): its own open task is ALWAYS current (also idle/unknown), never next", () => {
  const own = av({ task: "lc76-lead", worker: "lead", from: "lead", title: "Running the team" });
  for (const status of ["working", "idle", "unknown"] as const) {
    const cs = cardState(inp({ status, role: "lead", assigns: [own] }));
    assert.equal(cs.line, "current", status);
    assert.equal(cs.task!.title, "Running the team");
    assert.equal(cs.task!.assignedBy, "lead");
    assert.equal(cs.task!.leadSelf, true);
    assert.equal(cs.task!.workerMade, false);
  }
  const idle = cardState(inp({ status: "idle", role: "lead", assigns: [own] }));
  assert.equal(idle.variant, "idle");
  assert.equal(idle.bucket, "idle");
  const doneOwn = av({ task: "lc76-lead", worker: "lead", from: "lead", title: "Running the team", state: "done", doneAt: NOW - 1000 });
  const finished = cardState(inp({ status: "done", role: "lead", assigns: [doneOwn] }));
  assert.equal(finished.variant, "finished");
  assert.equal(finished.line, "last");
});

test("an open lead self task older than 24 h is ignored by the card (the lead has no relaunch fact)", () => {
  const DAY = 24 * 3_600_000;
  const old = av({ task: "old", worker: "lead", from: "lead", at: NOW - DAY - 1 });
  assert.deepEqual(cardState(inp({ status: "idle", role: "lead", assigns: [old] })), { variant: "idle", line: "available", bucket: "idle" });
  assert.deepEqual(cardState(inp({ status: "working", role: "lead", assigns: [old] })), { variant: "working", line: "unavailable", bucket: "working" });
  const edge = av({ task: "edge", worker: "lead", from: "lead", at: NOW - DAY });
  assert.equal(cardState(inp({ status: "idle", role: "lead", assigns: [edge] })).line, "current", "exactly 24 h is still shown");
});

test("running task preference vs strictly newer open; ties and more", () => {
  const run = av({ task: "run", at: NOW - 5000 });
  const newer = av({ task: "newer", at: NOW - 4000 });
  const sameAtLater = av({ task: "other", at: NOW - 5000 });
  const a = cardState(inp({ status: "working", assigns: [run, newer], runningTask: "run" }));
  assert.equal(a.task!.task, "newer", "a strictly newer open beats runningTask");
  assert.equal(a.task!.more, 1);
  const b = cardState(inp({ status: "working", assigns: [run, sameAtLater], runningTask: "run" }));
  assert.equal(b.task!.task, "run", "running wins a tie at the same at");
  assert.equal(b.task!.more, 1);
  const c = cardState(inp({ status: "idle", assigns: [av({ task: "a", at: NOW - 3 }), av({ task: "b", at: NOW - 2 }), av({ task: "c", at: NOW - 1 })], runningTask: "a" }));
  assert.equal(c.task!.task, "c");
  assert.equal(c.task!.more, 2);
});

test("relaunch hides open and done assignments", () => {
  const oldOpen = av({ task: "old", at: NOW - 5000 });
  const oldDone = av({ task: "oldD", state: "done", at: NOW - 5000, doneAt: NOW - 1000 });
  const fresh = av({ task: "fresh", at: NOW - 1000 });
  const out = cardState(inp({ status: "idle", assigns: [oldOpen, oldDone, fresh], relaunchedAt: NOW - 2000 }));
  assert.equal(out.task!.task, "fresh");
  assert.equal(out.line, "next");
  const hiddenDone = cardState(inp({ status: "idle", assigns: [oldDone], relaunchedAt: NOW - 2000 }));
  assert.deepEqual(hiddenDone, { variant: "idle", line: "available", bucket: "idle" });
});

test("reportedDone matches task and at >= assign.at only", () => {
  const base = { status: "working" as WorkerStatus, assigns: [openA] };
  const yes = cardState(inp({ ...base, reportedDone: { task: "t1", at: openA.at } }));
  assert.equal(yes.reportedDone, true);
  assert.deepEqual(cardState(inp({ ...base, reportedDone: { task: "other", at: NOW } })).reportedDone, undefined);
  assert.equal("reportedDone" in cardState(inp({ ...base, reportedDone: { task: "t1", at: openA.at - 1 } })), false);
  const idleDone = cardState(inp({ status: "idle", assigns: [doneA], reportedDone: { task: "t1", at: doneA.at } }));
  assert.equal(idleDone.reportedDone, true, "chosen last assign too");
});

test("paused: waiting for non-working, neutral for working, ignored blocked gets needs + neutral", () => {
  const until = NOW + 60_000;
  const idle = cardState(inp({ status: "idle", providerPausedUntil: until }));
  assert.deepEqual(idle, { variant: "paused", line: "available", bucket: "waiting", paused: { until, kind: "waiting" } });
  const idleOpen = cardState(inp({ status: "idle", assigns: [openA], providerPausedUntil: until }));
  assert.deepEqual(idleOpen, { variant: "paused", line: "next", bucket: "waiting", task: tv(openA), paused: { until, kind: "waiting" } });
  const working = cardState(inp({ status: "working", assigns: [openA], providerPausedUntil: until }));
  assert.deepEqual(working, { variant: "working", line: "current", bucket: "working", task: tv(openA), paused: { until, kind: "neutral" } });
  const blocked = cardState(inp({ status: "blocked", assigns: [openA], providerPausedUntil: until }));
  assert.deepEqual(blocked, { variant: "needs", line: "needs", bucket: "needs", task: tv(openA), paused: { until, kind: "neutral" } });
  const expired = cardState(inp({ status: "idle", providerPausedUntil: NOW }));
  assert.deepEqual(expired, { variant: "idle", line: "available", bucket: "idle" });
  const pausedDone = cardState(inp({ status: "done", assigns: [doneA], providerPausedUntil: until }));
  assert.deepEqual(pausedDone, { variant: "paused", line: "last", bucket: "waiting", task: tv(doneA), paused: { until, kind: "waiting" } });
});

test("waiting: declared wait wins over dependsOn; unknown/done/self dependencies are not open", () => {
  const cur = av({ task: "cur", dependsOn: ["d1"], at: NOW - 3000 });
  const dep = av({ task: "d1", worker: "frontend", at: NOW - 2000 });
  const wait = { on: "lead", text: "need info", since: NOW - 4000 };
  const byDep = cardState(inp({ status: "idle", assigns: [cur, dep] }));
  assert.deepEqual(byDep, { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor: { role: "frontend", since: cur.at, via: "dependsOn" } });
  const byWait = cardState(inp({ status: "idle", assigns: [cur, dep], wait }));
  assert.deepEqual(byWait, { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor: { role: "lead", text: "need info", since: wait.since, via: "wait" } });
  const waitOnly = cardState(inp({ status: "idle", wait }));
  assert.equal(waitOnly.variant, "waiting");
  const unknown = cardState(inp({ status: "idle", assigns: [av({ dependsOn: ["nope"] })] }));
  assert.equal(unknown.variant, "idle");
  assert.equal(unknown.line, "next");
  const doneDep = cardState(inp({ status: "idle", assigns: [av({ dependsOn: ["d1"] }), av({ task: "d1", state: "done", doneAt: NOW - 10, worker: "frontend" })] }));
  assert.equal(doneDep.variant, "idle");
  const selfDep = cardState(inp({ status: "idle", assigns: [av({ dependsOn: ["d1"], at: NOW - 3000 }), av({ task: "d1", worker: "backend", at: NOW - 6000 })] }));
  assert.equal(selfDep.variant, "idle");
});

test("startedAt copied only to the Current task and only when >= since; task carries optional view fields", () => {
  const a = av({ summary: "Sum", brief: "b.md" });
  const at = cardState(inp({ status: "working", assigns: [a], startedAt: a.at }));
  assert.equal(at.task!.startedAt, a.at);
  assert.equal(at.task!.summary, "Sum");
  assert.equal(at.task!.brief, "b.md");
  for (const bad of [a.at - 1, NaN, -1]) {
    const out = cardState(inp({ status: "working", assigns: [a], startedAt: bad }));
    assert.equal(Object.hasOwn(out.task!, "startedAt"), false);
  }
  const last = cardState(inp({ status: "done", assigns: [doneA], startedAt: doneA.at + 10 }));
  assert.equal("startedAt" in last.task!, false, "Last never carries startedAt");
  assert.equal("dir" in last.task!, false);
  assert.equal("entryId" in last.task!, false);
});
