// lc67 B1b: the assignment fold in queue.ts (pure log fixtures).
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeQueueEvent, foldQueue, type QueueEvent } from "./queue.ts";

type Assign = Extract<QueueEvent, { t: "assign" }>;
type Add = Extract<QueueEvent, { t: "add" }>;
type Done = Extract<QueueEvent, { t: "done" }>;
const id = (n: number): string => n.toString(16).padStart(8, "0");
const assign = (over: Partial<Assign> = {}): Assign => ({
  t: "assign", id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead",
  kind: "task", title: "Title", dir: "/p", ts: 1000, ...over,
});
const add = (over: Partial<Add> = {}): Add => ({
  t: "add", id: "0b000001", worker: "backend", brief: "/home/k/proj/.herdr-team/briefs/lc67-x.md",
  task: "t1", dir: "/home/k/proj", by: "lead", ts: 1000, ...over,
});
const doneEv = (over: Partial<Done> = {}): Done =>
  ({ t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000, ...over });
const fold = (...es: QueueEvent[]) => foldQueue(es.map(encodeQueueEvent).join(""));

test("plain assign creates one Assign in file order; optional keys absent; dependsOn defaults []", () => {
  const s = fold(assign());
  assert.equal(s.assigns.length, 1);
  assert.deepEqual(s.assigns[0], {
    id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task",
    title: "Title", dependsOn: [], dir: "/p", ts: 1000,
  });
  for (const k of ["summary", "brief", "entryId", "sentAt", "doneAt", "doneSummary", "report", "verdict", "dropped"]) {
    assert.equal(k in s.assigns[0]!, false, `no ${k} key`);
  }
  const order = fold(
    assign({ id: id(1), task: "t1" }),
    assign({ id: id(2), task: "t2", worker: "tests" }),
    assign({ id: id(3), task: "t3", worker: "frontend" }),
  );
  assert.deepEqual(order.assigns.map((a) => a.id), [id(1), id(2), id(3)], "file order");
});

test("second assign same worker+task merges only unset summary/brief/dependsOn; title/kind/from/by/ts stay", () => {
  const s = fold(
    assign({ id: id(1), title: "First", kind: "task", summary: "S1", brief: "b1.md", dependsOn: ["d1"], from: "architect", by: "worker", ts: 10 }),
    assign({ id: id(2), title: "Second", kind: "review", summary: "S2", brief: "b2.md", dependsOn: ["d2"], from: "lead", by: "lead", ts: 20 }),
  );
  assert.equal(s.assigns.length, 1);
  const a = s.assigns[0]!;
  assert.equal(a.id, id(1));
  assert.equal(a.title, "First");
  assert.equal(a.kind, "task");
  assert.equal(a.from, "architect");
  assert.equal(a.by, "worker");
  assert.equal(a.ts, 10);
  assert.equal(a.summary, "S1");
  assert.equal(a.brief, "b1.md");
  assert.deepEqual(a.dependsOn, ["d1"]);
  const filled = fold(
    assign({ id: id(1), title: "First" }),
    assign({ id: id(2), title: "Second", summary: "S2", brief: "b2.md", dependsOn: ["d2"], ts: 20 }),
  );
  assert.equal(filled.assigns.length, 1);
  assert.equal(filled.assigns[0]!.title, "First");
  assert.equal(filled.assigns[0]!.summary, "S2");
  assert.equal(filled.assigns[0]!.brief, "b2.md");
  assert.deepEqual(filled.assigns[0]!.dependsOn, ["d2"]);
  assert.equal(filled.assigns[0]!.ts, 1000);
});

test("duplicate assign id ignored (first wins); another worker same task is a separate assign", () => {
  const s = fold(
    assign({ id: id(1), title: "First" }),
    assign({ id: id(1), worker: "tests", task: "t2", title: "Second" }),
  );
  assert.equal(s.assigns.length, 1);
  assert.equal(s.assigns[0]!.title, "First");
  const sep = fold(assign({ worker: "backend" }), assign({ id: id(2), worker: "tests" }));
  assert.deepEqual(sep.assigns.map((a) => a.worker), ["backend", "tests"]);
});

test("done closes the last matching open assign with summary/report; verdict only for review; done twice first wins", () => {
  const r = fold(assign({ kind: "review" }), doneEv({ summary: "looks good", report: "r.md", verdict: "approved", ts: 2000 }));
  assert.equal(r.assigns.length, 1);
  assert.equal(r.assigns[0]!.doneAt, 2000);
  assert.equal(r.assigns[0]!.doneSummary, "looks good");
  assert.equal(r.assigns[0]!.report, "r.md");
  assert.equal(r.assigns[0]!.verdict, "approved");
  const task = fold(assign({ kind: "task" }), doneEv({ summary: "done", report: "r.md", verdict: "approved" }));
  assert.equal(task.assigns[0]!.doneAt, 2000);
  assert.equal(task.assigns[0]!.doneSummary, "done");
  assert.equal(task.assigns[0]!.report, "r.md");
  assert.equal("verdict" in task.assigns[0]!, false, "task kind ignores verdict");
  const twice = fold(assign(), doneEv({ summary: "first", ts: 2000 }), doneEv({ summary: "second", ts: 3000 }));
  assert.equal(twice.assigns[0]!.doneAt, 2000);
  assert.equal(twice.assigns[0]!.doneSummary, "first");
  const multiple = fold(
    assign({ id: id(1), task: "same" }), doneEv({ task: "same", ts: 2500 }),
    assign({ id: id(2), task: "same" }), doneEv({ task: "same", ts: 3000 }),
  );
  assert.equal(multiple.assigns.length, 2);
  assert.equal(multiple.assigns[0]!.doneAt, 2500);
  assert.equal(multiple.assigns[1]!.doneAt, 3000, "a reused task's NEW open assign closes");
});

test("done without an assign changes nothing for assigns; reuse after done starts a new assign", () => {
  const none = fold(doneEv());
  assert.deepEqual(none.assigns, []);
  assert.deepEqual(fold(add(), { t: "sent", id: "0b000001", ts: 1500 }, doneEv({ ts: 2000 })).assigns, [], "entry without title creates no assign");
  const r = fold(
    assign({ id: id(1), title: "One" }),
    doneEv({ ts: 2000 }),
    assign({ id: id(2), title: "Two", ts: 3000 }),
    assign({ id: id(3), title: "Three", ts: 4000 }),
  );
  assert.deepEqual(r.assigns.map((a) => [a.id, a.title, a.doneAt]), [
    [id(1), "One", 2000],
    [id(2), "Two", undefined],
  ], "reuse after done starts a new assign; open pair merges");
});

test("add with title creates Assign(from lead, entryId, brief basename, kind default task); assign+add merge sets entryId", () => {
  const a = fold(add({ title: "Added", summary: "S", kind: "review", dependsOn: ["d1"] }));
  assert.equal(a.assigns.length, 1);
  assert.deepEqual(a.assigns[0], {
    id: "0b000001", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "review",
    title: "Added", summary: "S", brief: "lc67-x.md", dependsOn: ["d1"], dir: "/home/k/proj", ts: 1000, entryId: "0b000001",
  });
  const plain = fold(add({ title: "Added" }));
  assert.equal(plain.assigns[0]!.kind, "task");
  assert.equal(plain.assigns[0]!.brief, "lc67-x.md");
  const weird = fold(add({ id: "0b000002", title: "Added", brief: "/p/a+b.md" }));
  assert.equal("brief" in weird.assigns[0]!, false, "basename not passing BRIEF_NAME_RE is omitted");
  const noTitle = fold(add());
  assert.deepEqual(noTitle.assigns, []);
  assert.equal(noTitle.entries.length, 1);
  const merged = fold(
    assign({ id: id(1), worker: "backend", task: "t1", title: "Assigned", kind: "task" }),
    add({ id: "0b000001", worker: "backend", task: "t1", title: "Added", summary: "FromAdd" }),
  );
  assert.equal(merged.assigns.length, 1);
  assert.equal(merged.assigns[0]!.id, id(1));
  assert.equal(merged.assigns[0]!.title, "Assigned");
  assert.equal(merged.assigns[0]!.entryId, "0b000001");
  assert.equal(merged.assigns[0]!.brief, "lc67-x.md");
  assert.equal(merged.assigns[0]!.summary, "FromAdd");
  const reverse = fold(
    add({ id: "0b000001", worker: "backend", task: "t1", title: "Added" }),
    assign({ id: id(9), worker: "backend", task: "t1", title: "Assigned", summary: "Late" }),
  );
  assert.equal(reverse.assigns.length, 1);
  assert.equal(reverse.assigns[0]!.entryId, "0b000001");
  assert.equal(reverse.assigns[0]!.summary, "Late");
});

test("add entry mirrors sent/unsent/drop onto its linked assign", () => {
  const sent = fold(add({ title: "Added" }), { t: "sent", id: "0b000001", ts: 1500 });
  assert.equal(sent.assigns[0]!.sentAt, 1500);
  const unsent = fold(add({ title: "Added" }), { t: "sent", id: "0b000001", ts: 1500 }, { t: "unsent", id: "0b000001" });
  assert.equal(unsent.assigns[0]!.sentAt, undefined);
  assert.equal("sentAt" in unsent.assigns[0]!, false, "unsent clears assign sentAt");
  const droppedBefore = fold(add({ title: "Added" }), { t: "drop", id: "0b000001" });
  assert.equal(droppedBefore.assigns[0]!.dropped, true);
  const droppedAfter = fold(add({ title: "Added" }), { t: "sent", id: "0b000001", ts: 1500 }, { t: "drop", id: "0b000001" });
  assert.equal(droppedAfter.assigns[0]!.dropped, undefined, "drop after sent leaves the assign not dropped");
  assert.equal("dropped" in droppedAfter.assigns[0]!, false);
  const sentFirstWins = fold(add({ title: "Added" }), { t: "sent", id: "0b000001", ts: 1500 }, { t: "sent", id: "0b000001", ts: 1800 });
  assert.equal(sentFirstWins.assigns[0]!.sentAt, 1500);
});

test("lead own assignment: assign lead folds open and a done closes it with summary", () => {
  const s = fold(
    assign({ id: id(1), worker: "lead", from: "lead", by: "lead", task: "lc76-lead", title: "Running the team" }),
    doneEv({ worker: "lead", by: "lead", task: "lc76-lead", ts: 2000, summary: "Wrapped up" }),
  );
  assert.equal(s.assigns.length, 1);
  const a = s.assigns[0]!;
  assert.equal(a.worker, "lead");
  assert.equal(a.from, "lead");
  assert.equal(a.by, "lead");
  assert.equal(a.doneAt, 2000);
  assert.equal(a.doneSummary, "Wrapped up");
  const open = fold(assign({ id: id(2), worker: "lead", task: "lc76-active", title: "Working" }));
  assert.equal(open.assigns[0]!.worker, "lead");
  assert.equal(open.assigns[0]!.doneAt, undefined);
});

test("an invalid assign line is skipped and counted; an unterminated assign line is ignored, not counted", () => {
  const bad = JSON.stringify({ ...assign({ id: id(9) }), title: "bad\nline" });
  const s = foldQueue(bad + "\n" + encodeQueueEvent(assign({ id: id(1) })));
  assert.equal(s.assigns.length, 1);
  assert.equal(s.assigns[0]!.id, id(1));
  assert.equal(s.skipped, 1);
  const unterminated = foldQueue(encodeQueueEvent(assign()).trimEnd());
  assert.deepEqual(unterminated.assigns, []);
  assert.equal(unterminated.skipped, 0);
});

test("an older log without assigns yields assigns: [] and the same entries", () => {
  const s = fold(add(), { t: "sent", id: "0b000001", ts: 1500 }, doneEv({ ts: 2000 }), { t: "hold", worker: "backend" });
  assert.deepEqual(s.assigns, []);
  assert.equal(s.entries.length, 1);
  assert.equal(s.entries[0]!.id, "0b000001");
  assert.equal(s.entries[0]!.sentAt, 1500);
  assert.equal(s.entries[0]!.doneAt, 2000);
  assert.equal(s.holdAll, false);
  assert.equal(s.holds.has("backend"), true);
  assert.equal(s.skipped, 0);
});

test("cap 400: drop oldest done/dropped first, never an open assign, keep file order", () => {
  const events: QueueEvent[] = [];
  for (let i = 0; i < 402; i++) {
    events.push(assign({ id: id(i + 1), task: `t${i + 1}`, ts: 1000 + i }));
  }
  events.push(doneEv({ task: "t1", ts: 5000 }));
  events.push(doneEv({ task: "t2", ts: 5001 }));
  const s = fold(...events);
  assert.equal(s.assigns.length, 400);
  assert.equal(s.assigns.some((a) => a.id === id(1) || a.id === id(2)), false, "oldest done ones dropped");
  assert.deepEqual(s.assigns.slice(0, 2).map((a) => a.id), [id(3), id(4)], "file order kept");
  assert.equal(s.assigns.at(-1)!.id, id(402));
  const allOpen: QueueEvent[] = [];
  for (let i = 0; i < 401; i++) allOpen.push(assign({ id: id(i + 1), task: `o${i + 1}` }));
  const opens = fold(...allOpen);
  assert.equal(opens.assigns.length, 401, "never drops an open assign");
});

test("drop of an unsent titled entry whose assign is DONE keeps the assign not dropped", () => {
  const s = fold(add({ id: "0b000001", title: "Added" }), doneEv({ task: "t1", worker: "backend", ts: 2000 }), { t: "drop", id: "0b000001" });
  assert.equal(s.entries[0]!.dropped, true);
  assert.equal(s.assigns.length, 1);
  assert.equal(s.assigns[0]!.doneAt, 2000);
  assert.equal(s.assigns[0]!.dropped, undefined);
  assert.equal("dropped" in s.assigns[0]!, false);
});
