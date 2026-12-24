// [lc59 F3] The queue sentences (pageView), shared by the room queue view [lc63 T6: the Classic QueuePage.tsx is gone].
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import type { AssignmentView } from "../../src/shared/assignview.ts";
import type { EntryView, QueueAnswer, QueueWorkerView } from "../../src/shared/queueview.ts";
import { pageView } from "./queuepage.ts";

const MIN = 60_000;
const NOW = 10_000_000_000;
const ent = (id: string, task: string, o: Partial<EntryView> = {}): EntryView => ({ id, task, by: "lead", addedAt: NOW - 5 * MIN, ...o });
const worker = (o: Partial<QueueWorkerView> = {}): QueueWorkerView => ({ worker: "backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...o });
const ans = (workers: QueueWorkerView[], o: Partial<QueueAnswer> = {}): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers, ...o });
const assignment = (o: Partial<AssignmentView> = {}): AssignmentView => ({ task: "aaaaaaaa", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Build the API", dependsOn: [], at: NOW - 5 * MIN, state: "open", recordedFor: false, ...o });
const one = (o: Partial<QueueWorkerView> = {}, a: Partial<QueueAnswer> = {}) => pageView(ans([worker(o)], a), "idle", NOW).blocks[0]!;

test("no answer yet: Loading... while waiting or idle, 'No answer from the server.' for noanswer; never blocks", () => {
  assert.deepEqual(pageView(undefined, "waiting", NOW), { notes: [], blocks: [], message: "Loading..." });
  assert.equal(pageView(undefined, "idle", NOW).message, "Loading...");
  assert.deepEqual(pageView(undefined, "noanswer", NOW), { notes: [], blocks: [], message: "No answer from the server." });
});

test("the answer states and an empty list have their own sentence and no blocks", () => {
  const m = (state: QueueAnswer["state"]) => pageView(ans([], { state }), "idle", NOW);
  assert.equal(m("container").message, "The queue is not available for container sessions.");
  assert.equal(m("unknown").message, "This session is not running, so there is no queue to show.");
  assert.equal(m("none").message, "No queue yet.");
  assert.equal(m("too_large").message, "The queue log is too large to show.");
  assert.equal(m("ok").message, "No queue yet.", "ok with no workers");
  for (const s of ["container", "unknown", "none", "too_large", "ok"] as const) assert.deepEqual(m(s).blocks, [], s);
  assert.equal(pageView(ans([worker()]), "idle", NOW).message, undefined, "workers shown: no message");
});

test("notes: skipped and holdAll (for ok and none), literal line(s)", () => {
  assert.deepEqual(pageView(ans([worker()], { skipped: 3, holdAll: true }), "idle", NOW).notes, ["3 unreadable line(s) in the queue log were skipped.", "All workers are held."]);
  assert.deepEqual(pageView(ans([worker()]), "idle", NOW).notes, []);
  assert.deepEqual(pageView(ans([], { state: "none", skipped: 1 }), "idle", NOW).notes, ["1 unreadable line(s) in the queue log were skipped."]);
  assert.deepEqual(pageView(ans([], { state: "none", holdAll: true }), "idle", NOW).notes, ["All workers are held."]);
});

test("noanswer with an answer on screen: the stale note comes FIRST, blocks unchanged; waiting and idle never add it", () => {
  const STALE = "No answer from the server; showing the last answer.";
  const a = ans([worker()], { skipped: 2, holdAll: true });
  const stale = pageView(a, "noanswer", NOW);
  assert.deepEqual(stale.notes, [STALE, "2 unreadable line(s) in the queue log were skipped.", "All workers are held."]);
  assert.deepEqual(stale.blocks, pageView(a, "idle", NOW).blocks);
  assert.equal(stale.message, undefined);
  for (const st of ["waiting", "idle"] as const) assert.ok(!pageView(a, st, NOW).notes.includes(STALE), st);
  assert.deepEqual(pageView(ans([worker()]), "noanswer", NOW).notes, [STALE]);
  assert.deepEqual(pageView(ans([], { state: "none" }), "noanswer", NOW), { notes: [STALE], blocks: [], message: "No queue yet." }, "the state sentence stays under the note");
});

test("the pane sentence and the status word (only with pane ok); the held flag", () => {
  assert.deepEqual(one({ pane: "ok", status: "working" }), { worker: "backend", held: false, pane: "agent running", status: "working", warnings: [], queued: [] });
  assert.equal(one({ pane: "ok" }).status, undefined);
  assert.equal(one({ pane: "absent" }).pane, "agent not running");
  assert.equal(one({ pane: "duplicate" }).pane, "two agent panes");
  assert.equal(one({ pane: "unknown" }).pane, "agent unknown");
  assert.equal(one({ pane: "absent", status: "idle" }).status, undefined, "never a status without an ok pane");
  assert.equal(one({ held: true }).held, true);
});

test("running [lc76 p2]: 'sent N min ago', 'just now' under a minute, dropped, hours; never 'waiting for done'", () => {
  assert.deepEqual(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - 12 * MIN }) }).running, { task: "t1", text: "sent 12 min ago", at: NOW - 12 * MIN });
  assert.equal(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - 20_000 }) }).running?.text, "sent just now");
  assert.equal(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - 125 * MIN }) }).running?.text, "sent 2 h 5 min ago");
  assert.equal(one({ running: ent("aaaaaaaa", "t1", { sentAt: NOW - MIN, dropped: true }) }).running?.text, "dropped; the worker may still have it");
});

test("warnings: relaunched only when true; absent + running adds the lost warning; neither without a running entry", () => {
  const run = ent("aaaaaaaa", "t1", { sentAt: NOW - MIN });
  const R = "This worker was restarted after this brief was sent; it may not have it.";
  const L = "worker not running; this brief may be lost";
  assert.deepEqual(one({ running: run, relaunched: true }).warnings, [R]);
  assert.deepEqual(one({ running: run, relaunched: false }).warnings, []);
  assert.deepEqual(one({ running: run, pane: "absent" }).warnings, [L]);
  assert.deepEqual(one({ running: run, pane: "absent", relaunched: true }).warnings, [L, R]);
  assert.deepEqual(one({ pane: "absent" }).warnings, [], "absent but nothing running");
  assert.deepEqual(one({ running: run, pane: "duplicate" }).warnings, []);
});

test("queued lines: 'added N min ago' / 'added just now'; more only when queuedCount > shown; no more at equal", () => {
  const q = [ent("aaaaaaaa", "t1", { addedAt: NOW - 5 * MIN }), ent("bbbbbbbb", "t2", { addedAt: NOW - 1000 })];
  assert.deepEqual(one({ queued: q, queuedCount: 2 }).queued, [{ id: "aaaaaaaa", task: "t1", text: "added 5 min ago", at: NOW - 5 * MIN }, { id: "bbbbbbbb", task: "t2", text: "added just now", at: NOW - 1000 }]);
  assert.equal(one({ queued: q, queuedCount: 2 }).more, undefined);
  assert.equal(one({ queued: q, queuedCount: 1 }).more, undefined);
  const twenty = Array.from({ length: 20 }, (_, i) => ent(`${String(i).padStart(8, "0")}`, `t${i}`));
  assert.equal(one({ queued: twenty, queuedCount: 25 }).more, "and 5 more");
  assert.equal(one({ queued: twenty, queuedCount: 20 }).more, undefined);
});

test("[lc76 3c] done: a count line, then recently finished items with title, summary and age", () => {
  assert.equal(one({ doneCount: 0 }).done, undefined);
  assert.equal(one({ doneCount: 4 }).done, "finished 4");
  assert.equal(one({ doneCount: 4 }).recent, undefined);
  const d = [ent("aaaaaaaa", "newest", { doneAt: NOW - 3 * MIN }), ent("bbbbbbbb", "older", { doneAt: NOW - 90 * MIN })];
  const b = one({ doneCount: 7, done: d }, { assignments: [assignment({ task: "newest", title: "Build the API", state: "done", doneAt: NOW - 3 * MIN, doneSummary: "API is ready" }), assignment({ task: "older", title: "Fix the login bug", state: "done", doneAt: NOW - 90 * MIN, summary: "The form rejects tokens" })] });
  assert.equal(b.done, "finished 7");
  assert.deepEqual(b.recent, [{ title: "Build the API", summary: "API is ready", text: "3 min ago", at: NOW - 3 * MIN }, { title: "Fix the login bug", summary: "The form rejects tokens", text: "1 h 30 min ago", at: NOW - 90 * MIN }]);
  assert.deepEqual(one({ doneCount: 1, done: [ent("aaaaaaaa", "x", { doneAt: NOW - 5 })] }).recent, [{ title: "x", text: "just now", at: NOW - 5 }]);
});

test("[lc76 3c] task titles: an assignment title replaces a bare id in running, queued and recently finished; unknown ids pass through", () => {
  const b = one({
    running: ent("dddddddd", "aaaaaaaa", { sentAt: NOW - MIN }),
    queued: [ent("eeeeeeee", "cccccccc")], queuedCount: 1,
    doneCount: 1, done: [ent("ffffffff", "bbbbbbbb", { doneAt: NOW - 3 * MIN })],
  }, { assignments: [assignment({ task: "aaaaaaaa", title: "Build the API" }), assignment({ task: "cccccccc", title: "Write the docs" }), assignment({ task: "bbbbbbbb", title: "Fix the login bug", state: "done", doneAt: NOW - 3 * MIN, doneSummary: "Login fixed" })] });
  assert.equal(b.running?.task, "Build the API");
  assert.deepEqual(b.queued, [{ id: "eeeeeeee", task: "Write the docs", text: "added 5 min ago", at: NOW - 5 * MIN }]);
  assert.deepEqual(b.recent, [{ title: "Fix the login bug", summary: "Login fixed", text: "3 min ago", at: NOW - 3 * MIN }]);
  assert.equal(one({ running: ent("aaaaaaaa", "a.b-c_1", { sentAt: NOW }), queued: [ent("bbbbbbbb", "X.9_z")], queuedCount: 1, doneCount: 1, done: [ent("cccccccc", "q-1", { doneAt: NOW })] }).recent?.[0]?.title, "q-1");
});

test("[lc76 3c] waiting: declared waits and open dependencies say 'waiting for <role>: <what>'; done dependencies do not", () => {
  const a = ans([worker({ worker: "backend" })], {
    assignments: [
      assignment({ task: "aaaaaaaa", worker: "backend", title: "Build the API", dependsOn: ["bbbbbbbb"] }),
      assignment({ task: "bbbbbbbb", worker: "tests", title: "Test the API" }),
      assignment({ task: "cccccccc", worker: "tests", title: "Already done", state: "done" }),
    ],
    waits: [{ worker: "tests", on: "lead", text: "need the api shape", by: "lead", since: NOW - MIN }],
  });
  const blocks = pageView(a, "idle", NOW).blocks;
  assert.deepEqual(blocks.map((b) => b.worker), ["backend", "tests"]);
  assert.deepEqual(blocks[0]?.waiting, ["waiting for Tester: Test the API"]);
  assert.deepEqual(blocks[1]?.waiting, ["waiting for Lead: need the api shape"]);
  const none = one({}, { assignments: [assignment({ task: "aaaaaaaa", worker: "backend", dependsOn: ["done"] }), assignment({ task: "done", worker: "tests", title: "Done", state: "done" })] });
  assert.equal(none.waiting, undefined);
  const only = pageView(ans([], { assignments: [assignment({ task: "aaaaaaaa", worker: "backend", title: "Build the API", dependsOn: ["bbbbbbbb"] }), assignment({ task: "bbbbbbbb", worker: "tests", title: "Test the API" })] }), "idle", NOW);
  assert.equal(only.message, undefined, "a waiting worker is shown instead of 'No queue yet.'");
  assert.deepEqual(only.blocks.map((b) => b.worker), ["backend"]);
  assert.deepEqual(only.blocks[0]?.waiting, ["waiting for Tester: Test the API"]);
});

test("the answer is not mutated and blocks keep the worker order", () => {
  const a = ans([worker({ worker: "backend" }), worker({ worker: "tests", held: true })]);
  const before = JSON.stringify(a);
  assert.deepEqual(pageView(a, "idle", NOW).blocks.map((b) => b.worker), ["backend", "tests"]);
  assert.equal(JSON.stringify(a), before);
});

test("[lc76 fx5] block looks assignments up by worker and task: a shared task id keeps each worker's own title", () => {
  // backend first, tests second: the old task-only Map let the other worker's assignment win
  const a = ans([worker({ worker: "backend", running: ent("rrrrrrrr", "shared", { sentAt: NOW - MIN }), queued: [ent("qqqqqqqq", "shared", { addedAt: NOW - 4 * MIN })], queuedCount: 1 })], {
    assignments: [
      assignment({ task: "shared", worker: "backend", title: "Backend build" }),
      assignment({ task: "shared", worker: "tests", title: "Tests verify" }),
    ],
  });
  const b = pageView(a, "idle", NOW).blocks[0]!;
  assert.equal(b.running?.task, "Backend build");
  assert.deepEqual(b.queued, [{ id: "qqqqqqqq", task: "Backend build", text: "added 4 min ago", at: NOW - 4 * MIN }]);
});

test("[lc76 fx5] done rows match the exact recorded done assignment (worker, task, doneAt); a mismatch falls back to the id", () => {
  const a = ans([
    worker({ worker: "backend", doneCount: 2, done: [ent("d1", "shared", { doneAt: NOW - 3 * MIN }), ent("d2", "shared", { doneAt: NOW - 90 * MIN })] }),
    worker({ worker: "tests", doneCount: 1, done: [ent("d3", "shared", { doneAt: NOW - 5 * MIN })] }),
  ], {
    assignments: [
      assignment({ task: "shared", worker: "backend", title: "Backend newest", state: "done", doneAt: NOW - 3 * MIN, doneSummary: "new summary" }),
      assignment({ task: "shared", worker: "tests", title: "Tests only", state: "done", doneAt: NOW - 5 * MIN, doneSummary: "tests summary" }),
      assignment({ task: "shared", worker: "backend", title: "Backend oldest", state: "done", doneAt: NOW - 90 * MIN, doneSummary: "old summary" }),
    ],
  });
  const blocks = pageView(a, "idle", NOW).blocks;
  assert.deepEqual(blocks[0]?.recent, [
    { title: "Backend newest", summary: "new summary", text: "3 min ago", at: NOW - 3 * MIN },
    { title: "Backend oldest", summary: "old summary", text: "1 h 30 min ago", at: NOW - 90 * MIN },
  ]);
  assert.deepEqual(blocks[1]?.recent, [{ title: "Tests only", summary: "tests summary", text: "5 min ago", at: NOW - 5 * MIN }]);

  const mismatch = one({ doneCount: 2, done: [ent("d4", "x", { doneAt: NOW - 3 * MIN }), ent("d5", "open", { doneAt: NOW - 4 * MIN })] }, {
    assignments: [
      assignment({ task: "x", worker: "backend", title: "Other done time", state: "done", doneAt: NOW - 8 * MIN, doneSummary: "wrong" }),
      assignment({ task: "open", worker: "backend", title: "Not done" }),
    ],
  });
  assert.deepEqual(mismatch.recent, [{ title: "x", text: "3 min ago", at: NOW - 3 * MIN }, { title: "open", text: "4 min ago", at: NOW - 4 * MIN }], "no exact done record: the id stays");
});

test("[lc76 fx5] waiting uses an open dependency of another worker with the same task id; queued assignments are not waiting", () => {
  const shared = ans([worker({ worker: "backend" })], {
    assignments: [
      assignment({ task: "shared", worker: "tests", title: "Tests verify" }),
      assignment({ task: "main", worker: "backend", title: "Backend build", dependsOn: ["shared"] }),
      assignment({ task: "shared", worker: "backend", title: "Backend own" }),
    ],
  });
  assert.deepEqual(pageView(shared, "idle", NOW).blocks[0]?.waiting, ["waiting for Tester: Tests verify"]);

  const selfOnly = one({}, {
    assignments: [
      assignment({ task: "main", worker: "backend", title: "Backend build", dependsOn: ["shared"] }),
      assignment({ task: "shared", worker: "backend", title: "Backend own" }),
    ],
  });
  assert.equal(selfOnly.waiting, undefined, "never waits for its own task");

  const queued = one({}, {
    assignments: [
      assignment({ task: "main", worker: "backend", title: "Backend build", state: "queued", dependsOn: ["dep"] }),
      assignment({ task: "dep", worker: "tests", title: "Tests verify" }),
    ],
  });
  assert.equal(queued.waiting, undefined, "a queued brief is not waiting yet");
});

test("[lc94 b29b] why a queued brief is not sent: one warning for unsent text, one for a hidden input box", () => {
  const queued = { queued: [ent("bbbbbbbb", "t2")], queuedCount: 1 };
  assert.deepEqual(one({ ...queued, waiting: "draft" }).warnings, ["Waiting: unsent text or an open dialog in this agent's terminal."]);
  assert.deepEqual(one({ ...queued, waiting: "no_editor" }).warnings, ["Waiting: this agent's input box is not visible (scrolled, or something is open)."]);
  assert.deepEqual(one(queued).warnings, []);
  assert.match(readFileSync(new URL("room/RoomQueue.tsx", import.meta.url), "utf8"), /room-queue-unsent-\$\{w\.worker\}/);
});
