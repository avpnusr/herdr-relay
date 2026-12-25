// lc67 B2a: buildAssignments (pure view over QueueState.assigns).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ASSIGN_DONE_SHOWN, ASSIGN_VIEW_MAX, buildAssignments } from "./assignview.ts";
import {
  encodeQueueEvent, foldQueue, type Assign, type QueueBy, type QueueEntry, type QueueEvent, type QueueState,
} from "./queue.ts";

const BASE_KEYS = ["at", "by", "dependsOn", "from", "kind", "recordedFor", "state", "task", "title", "worker"];
const emptyState = (assigns: Assign[] = [], entries: QueueEntry[] = []): QueueState =>
  ({ entries, assigns, holdAll: false, holds: new Set(), waits: new Map(), asks: new Map(), skipped: 0 });
const assign = (over: Partial<Assign> = {}): Assign => ({
  id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task",
  title: "Title", dependsOn: [], dir: "/p", ts: 1000, ...over,
});
const fold = (...es: QueueEvent[]): QueueState => foldQueue(es.map(encodeQueueEvent).join(""));
const assignEv = (over: Partial<Extract<QueueEvent, { t: "assign" }>> = {}): QueueEvent => ({
  t: "assign", id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead",
  kind: "task", title: "Title", dir: "/p", ts: 1000, ...over,
});
const addEv = (over: Partial<Extract<QueueEvent, { t: "add" }>> = {}): QueueEvent => ({
  t: "add", id: "0b000001", worker: "backend", brief: "/p/.herdr-team/briefs/b.md", task: "t1",
  dir: "/p", by: "lead", ts: 1000, title: "Title", ...over,
});

test("empty state -> [] and base keys have no dir/entryId/undefined leaks", () => {
  assert.deepEqual(buildAssignments(emptyState()), []);
  assert.deepEqual(buildAssignments(foldQueue("")), []);
  const v = buildAssignments(emptyState([assign()]));
  assert.equal(v.length, 1);
  assert.deepEqual(Object.keys(v[0]!).sort(), [...BASE_KEYS].sort());
  assert.equal("dir" in v[0]!, false);
  assert.equal("entryId" in v[0]!, false);
  assert.equal(Object.values(v[0]!).every((x) => x !== undefined), true, "no undefined values");
  assert.equal(v[0]!.at, 1000);
  assert.deepEqual(v[0]!.dependsOn, []);
});

test("states: assign event open; add-with-title unsent queued, sent open, unsent queued, dropped absent; done done", () => {
  assert.equal(buildAssignments(fold(assignEv()))[0]!.state, "open");
  const queued = fold(addEv());
  assert.equal(buildAssignments(queued)[0]!.state, "queued");
  const sent = fold(addEv(), { t: "sent", id: "0b000001", ts: 1500 });
  const sentView = buildAssignments(sent)[0]!;
  assert.equal(sentView.state, "open");
  assert.equal(sentView.sentAt, 1500);
  const unsent = fold(addEv(), { t: "sent", id: "0b000001", ts: 1500 }, { t: "unsent", id: "0b000001" });
  assert.equal(buildAssignments(unsent)[0]!.state, "queued");
  assert.equal("sentAt" in buildAssignments(unsent)[0]!, false);
  const dropped = fold(addEv(), { t: "drop", id: "0b000001" });
  assert.deepEqual(buildAssignments(dropped), []);
  const done = fold(assignEv(), { t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000 });
  assert.equal(buildAssignments(done)[0]!.state, "done");
  assert.equal(buildAssignments(done)[0]!.doneAt, 2000);
  const directDropped = buildAssignments(emptyState([assign({ dropped: true }), assign({ id: "0a000002", task: "t2" })]));
  assert.deepEqual(directDropped.map((v) => v.task), ["t2"]);
});

test("queued uses the ENTRY's sent state, not sentAt on the assign", () => {
  const entry = (sentAt?: number): QueueEntry => ({
    id: "0b000001", worker: "backend", brief: "/p/b.md", task: "t1", dir: "/p", by: "lead", ts: 1000,
    ...(sentAt !== undefined ? { sentAt } : {}),
  });
  const entrySentAssignUnsent = emptyState([assign({ entryId: "0b000001" })], [entry(5)]);
  assert.equal(buildAssignments(entrySentAssignUnsent)[0]!.state, "open");
  const entryUnsentAssignSent = emptyState([assign({ entryId: "0b000001" })], [entry()]);
  assert.equal(buildAssignments(entryUnsentAssignSent)[0]!.state, "queued");
  const missingEntry = emptyState([assign({ entryId: "0b000001" })], []);
  assert.equal(buildAssignments(missingEntry)[0]!.state, "open");
});

test("recordedFor is true only when by is lead and from is not lead", () => {
  const rows: Array<[QueueBy, string, boolean]> = [
    ["lead", "architect", true], ["lead", "lead", false], ["worker", "architect", false], ["worker", "lead", false],
  ];
  for (const [by, from, want] of rows) {
    const v = buildAssignments(emptyState([assign({ by, from })]))[0]!;
    assert.equal(v.recordedFor, want, `by=${by} from=${from}`);
  }
});

test("done review includes verdict/summary/report/doneSummary/brief/sentAt optional keys only when set; exact key sets", () => {
  const full = buildAssignments(emptyState([assign({
    kind: "review", summary: "S", brief: "b.md", dependsOn: ["d1"], entryId: "0b000001",
    from: "architect", by: "lead", sentAt: 1500, doneAt: 2000, doneSummary: "ok", report: "r.md", verdict: "approved",
  })]))[0]!;
  assert.equal(full.state, "done");
  assert.equal(full.recordedFor, true);
  assert.deepEqual(Object.keys(full).sort(), [
    "at", "brief", "by", "dependsOn", "doneAt", "doneSummary", "from", "kind", "recordedFor",
    "report", "sentAt", "state", "summary", "task", "title", "verdict", "worker",
  ]);
  assert.equal(JSON.stringify(full).includes("\"dir\""), false);
  const noVerdict = buildAssignments(emptyState([assign({ kind: "review", doneAt: 2000 })]))[0]!;
  assert.equal("verdict" in noVerdict, false);
  const taskVerdict = buildAssignments(emptyState([assign({ kind: "task", doneAt: 2000, verdict: "approved" })]))[0]!;
  assert.equal("verdict" in taskVerdict, false, "verdict only on a done review");
  const openVerdict = buildAssignments(emptyState([assign({ kind: "review", verdict: "approved" })]))[0]!;
  assert.equal("verdict" in openVerdict, false, "verdict only when done");
  const minimalDone = buildAssignments(emptyState([assign({ doneAt: 2000 })]))[0]!;
  assert.deepEqual(Object.keys(minimalDone).sort(), [...BASE_KEYS, "doneAt"].sort());
});

test("order: non-done in file order first, then newest done newest-first (ties later file first)", () => {
  const s = emptyState([
    assign({ id: "0a000001", task: "open1" }),
    assign({ id: "0a000002", task: "doneOld", doneAt: 2000 }),
    assign({ id: "0a000003", task: "queued? n/a" }),
    assign({ id: "0a000004", task: "doneNew", doneAt: 3000 }),
    assign({ id: "0a000005", task: "open2" }),
    assign({ id: "0a000006", task: "tieA", doneAt: 3000 }),
    assign({ id: "0a000007", task: "tieB", doneAt: 3000 }),
  ]);
  const v = buildAssignments(s);
  assert.deepEqual(v.map((x) => x.task), ["open1", "queued? n/a", "open2", "tieB", "tieA", "doneNew", "doneOld"]);
});

test("done cap is ASSIGN_DONE_SHOWN=20 newest; total cap 120 gives way to done", () => {
  assert.equal(ASSIGN_DONE_SHOWN, 20);
  assert.equal(ASSIGN_VIEW_MAX, 120);
  const done: Assign[] = [];
  for (let i = 0; i < 25; i++) done.push(assign({ id: i.toString(16).padStart(8, "0"), task: `d${i}`, doneAt: 1000 + i }));
  const v = buildAssignments(emptyState(done));
  assert.equal(v.length, 20);
  assert.deepEqual(v.map((x) => x.task), Array.from({ length: 20 }, (_, i) => `d${24 - i}`));
  const open: Assign[] = [];
  for (let i = 0; i < 130; i++) open.push(assign({ id: i.toString(16).padStart(8, "0"), task: `o${i}` }));
  const openV = buildAssignments(emptyState(open));
  assert.equal(openV.length, 120);
  assert.deepEqual(openV.map((x) => x.task), Array.from({ length: 120 }, (_, i) => `o${i}`), "first 120 open in file order");
  const mixed = [...Array.from({ length: 119 }, (_, i) => assign({ id: i.toString(16).padStart(8, "0"), task: `m${i}` })), ...done];
  const mixedV = buildAssignments(emptyState(mixed));
  assert.equal(mixedV.length, 120);
  assert.equal(mixedV.filter((x) => x.state === "done").length, 1, "done gives way first");
  assert.equal(mixedV.at(-1)!.task, "d24", "newest done kept");
  const fullOpen = mixedV.filter((x) => x.state !== "done");
  assert.deepEqual(fullOpen.map((x) => x.task), Array.from({ length: 119 }, (_, i) => `m${i}`), "open ones never dropped below 120");
});

test("does not mutate q or its dependsOn arrays", () => {
  const q = fold(
    assignEv({ id: "0a000001", task: "t1" }),
    assignEv({ id: "0a000002", task: "t2", dependsOn: ["d1"] }),
    { t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000 },
  );
  const snapshot = () => ({
    entries: q.entries.map((e) => ({ ...e })),
    assigns: q.assigns.map((a) => ({ ...a, dependsOn: [...a.dependsOn] })),
    holds: [...q.holds], waits: [...q.waits], skipped: q.skipped, holdAll: q.holdAll,
  });
  const before = snapshot();
  const v = buildAssignments(q);
  assert.deepEqual(snapshot(), before);
  assert.equal(v.length, 2);
  const depView = v.find((x) => x.task === "t2")!;
  depView.dependsOn.push("mutated");
  assert.deepEqual(q.assigns[1]!.dependsOn, ["d1"], "view dependsOn is a copy");
});

test("[lc98-w3a] a final-cancelled assignment is not listed open or queued; a done one stays done", () => {
  const cancelled = fold(addEv(), { t: "cancel", id: "0b000001", ts: 1500, final: true });
  assert.equal(cancelled.entries[0]!.cancelFinal, true);
  assert.deepEqual(buildAssignments(cancelled), []);
  const doneFirst = fold(
    addEv(), { t: "sent", id: "0b000001", ts: 1500 }, { t: "done", task: "t1", worker: "backend", by: "worker", ts: 1600 },
    { t: "cancel", id: "0b000001", ts: 1700, final: true },
  );
  assert.equal(buildAssignments(doneFirst)[0]!.state, "done");
});
