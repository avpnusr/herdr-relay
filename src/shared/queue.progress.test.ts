// lc76-progress: progress label validator, progress event parse/encode/fold and AssignmentView progress.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isProgressLabel } from "./queueassign.ts";
import { encodeQueueEvent, foldQueue, parseQueueLine, type QueueEvent } from "./queue.ts";
import { buildAssignments, parseAssignments, type AssignmentView } from "./assignview.ts";

type Assign = Extract<QueueEvent, { t: "assign" }>;
type Progress = Extract<QueueEvent, { t: "progress" }>;
const id = (n: number): string => n.toString(16).padStart(8, "0");
const assign = (over: Partial<Assign> = {}): Assign => ({
  t: "assign", id: id(1), task: "t1", worker: "backend", from: "lead", by: "lead",
  kind: "task", title: "Title", dir: "/p", ts: 1000, ...over,
});
const progress = (over: Partial<Progress> = {}): Progress => ({
  t: "progress", task: "t1", worker: "backend", done: 1, total: 10, label: "Tests", ts: 2000, ...over,
});
const add = (over: Partial<Extract<QueueEvent, { t: "add" }>> = {}): Extract<QueueEvent, { t: "add" }> => ({
  t: "add", id: id(2), worker: "backend", brief: "/p/.herdr-team/briefs/t1.md", task: "t1",
  dir: "/p", by: "lead", ts: 1000, ...over,
});
const fold = (...es: QueueEvent[]) => foldQueue(es.map(encodeQueueEvent).join(""));
const raw = (o: Record<string, unknown>): QueueEvent | undefined => parseQueueLine(JSON.stringify(o));

test("isProgressLabel: same class as TITLE_RE, 1..60, trim equal, at least one letter or digit, BAD_TEXT", () => {
  for (const ok of ["Tests", "Fixing café & über! #2: (ok)/x+y_z%?;.,'@-", "a", "123", "7/10 done", "a".repeat(60)]) {
    assert.equal(isProgressLabel(ok), true, ok);
  }
  for (const bad of [
    "", " ", "   ", "!!!", "---", "a".repeat(61), " Tests", "Tests ", "a\nb", "a\tb", "a\0b", "a\rb",
    "<x>", "x`y", "$x", "a=b", "a\u115Fb", "a\u3164b", 5, null, undefined,
  ]) assert.equal(isProgressLabel(bad), false, JSON.stringify(bad));
});

test("progress event: encode key order, parse round-trip, unknown keys dropped, lead worker allowed", () => {
  assert.equal(
    encodeQueueEvent(progress()),
    '{"t":"progress","task":"t1","worker":"backend","done":1,"total":10,"label":"Tests","ts":2000}\n',
  );
  const p = progress();
  assert.deepEqual(parseQueueLine(encodeQueueEvent(p)), p);
  assert.deepEqual(raw({ ...p, junk: 1 }), p);
  const lead = progress({ worker: "lead" });
  assert.deepEqual(parseQueueLine(encodeQueueEvent(lead)), lead);
});

test("progress event refusals: missing keys, bad numbers, bad label, bad task/worker/ts", () => {
  const base = progress() as unknown as Record<string, unknown>;
  for (const k of ["t", "task", "worker", "done", "total", "label", "ts"]) {
    const o = { ...base }; delete o[k];
    assert.equal(raw(o), undefined, `missing ${k}`);
  }
  const bad: Array<[string, Record<string, unknown>]> = [
    ["done-neg", { done: -1 }], ["done-float", { done: 1.5 }], ["done-str", { done: "1" }],
    ["done-over", { done: 5, total: 4 }], ["total-zero", { done: 0, total: 0 }],
    ["total-over", { done: 0, total: 1_000_001 }], ["total-float", { total: 2.5 }], ["total-neg", { total: -1 }],
    ["done-null", { done: null }], ["total-null", { total: null }],
    ["label-empty", { label: "" }], ["label-space", { label: " " }], ["label-long", { label: "a".repeat(61) }],
    ["label-newline", { label: "a\nb" }], ["label-tab", { label: "a\tb" }], ["label-lt", { label: "a<b" }],
    ["label-untrimmed", { label: " x" }], ["label-symbols", { label: "!!!" }],
    ["task-bad", { task: "a b" }], ["worker-space", { worker: "a b" }], ["worker-proto", { worker: "__proto__" }],
    ["ts-neg", { ts: -1 }], ["ts-str", { ts: "2000" }],
  ];
  for (const [name, over] of bad) assert.equal(raw(over), undefined, name);
});

test("fold: progress attaches to the open assign, older than assign or last progress ignored, newer wins", () => {
  const s = fold(assign(), progress({ done: 3, total: 10, label: "Build", ts: 2000 }));
  assert.deepEqual(s.assigns[0]!.progress, { done: 3, total: 10, label: "Build", at: 2000 });
  const oldAssign = fold(assign({ ts: 1000 }), progress({ ts: 999 }));
  assert.equal("progress" in oldAssign.assigns[0]!, false, "ts older than the assignment ignored");
  const older = fold(assign({ ts: 1000 }), progress({ done: 5, total: 10, label: "Five", ts: 3000 }), progress({ done: 2, total: 10, label: "Two", ts: 2999 }));
  assert.deepEqual(older.assigns[0]!.progress, { done: 5, total: 10, label: "Five", at: 3000 }, "older than last progress ignored");
  const newer = fold(assign({ ts: 1000 }), progress({ done: 5, total: 10, label: "Five", ts: 3000 }), progress({ done: 6, total: 10, label: "Six", ts: 3001 }));
  assert.deepEqual(newer.assigns[0]!.progress, { done: 6, total: 10, label: "Six", at: 3001 });
});

test("fold: progress with no open assign, queued assign or done/dropped assign is ignored", () => {
  assert.deepEqual(fold(progress()).assigns, []);
  const wrongWorker = fold(assign(), progress({ worker: "frontend" }));
  assert.equal("progress" in wrongWorker.assigns[0]!, false);
  const queued = fold(add({ title: "Queued" }), progress({ ts: 2000 }));
  assert.equal("progress" in queued.assigns[0]!, false, "queued assignment ignores progress");
  const sent = fold(add({ title: "Queued" }), { t: "sent", id: id(2), ts: 1500 }, progress({ ts: 2000 }));
  assert.deepEqual(sent.assigns[0]!.progress, { done: 1, total: 10, label: "Tests", at: 2000 }, "sent assignment accepts progress");
  const done = fold(assign(), progress({ ts: 2000 }), { t: "done", task: "t1", worker: "backend", by: "worker", ts: 3000 });
  assert.equal(done.assigns[0]!.doneAt, 3000);
  assert.equal("progress" in done.assigns[0]!, false, "done removes the progress");
  const late = fold(assign(), { t: "done", task: "t1", worker: "backend", by: "worker", ts: 3000 }, progress({ ts: 4000 }));
  assert.equal("progress" in late.assigns[0]!, false);
  const dropped = fold(add({ title: "Queued" }), { t: "drop", id: id(2) }, progress({ ts: 4000 }));
  assert.equal(dropped.assigns[0]!.dropped, true);
  assert.equal("progress" in dropped.assigns[0]!, false);
});

test("fold: lead's own open assignment takes progress; a reused task starts with no progress", () => {
  const self = fold(assign({ worker: "lead", from: "lead", by: "lead", task: "lead1" }), progress({ task: "lead1", worker: "lead", done: 2, total: 4, label: "Reading", ts: 2000 }));
  assert.deepEqual(self.assigns[0]!.progress, { done: 2, total: 4, label: "Reading", at: 2000 });
  const reused = fold(
    assign({ ts: 1000 }), progress({ ts: 2000 }), { t: "done", task: "t1", worker: "backend", by: "worker", ts: 3000 },
    assign({ id: id(9), ts: 4000 }),
  );
  assert.equal(reused.assigns.length, 2);
  assert.equal("progress" in reused.assigns[1]!, false);
});

test("buildAssignments: progress only on open assignments and as a fresh object; parseAssignments round-trips and refuses bad shapes", () => {
  const open = fold(assign(), progress({ done: 3, total: 10, label: "Build", ts: 2000 }));
  const built = buildAssignments(open);
  assert.deepEqual(built[0]!.progress, { done: 3, total: 10, label: "Build", at: 2000 });
  const copy = JSON.parse(JSON.stringify(built)) as AssignmentView[];
  const parsed = parseAssignments(copy)!;
  assert.deepEqual(parsed, built);
  assert.notEqual(parsed[0]!.progress, copy[0]!.progress, "fresh progress literal");
  const queued = buildAssignments(fold(add({ title: "Queued" }), progress({ ts: 2000 })));
  assert.equal("progress" in queued[0]!, false);
  const done = buildAssignments(fold(assign(), progress({ ts: 2000 }), { t: "done", task: "t1", worker: "backend", by: "worker", ts: 3000 }));
  assert.equal("progress" in done[0]!, false);

  const validP = validAssign();
  const ok = parseAssignments([JSON.parse(JSON.stringify(validP))]);
  assert.deepEqual(ok, [validP]);
  const bad: Array<[string, Record<string, unknown>]> = [
    ["progress-null", { progress: null }], ["progress-array", { progress: [] }], ["progress-str", { progress: "x" }],
    ["progress-extra", { progress: { done: 1, total: 2, label: "x", at: 1000, extra: 1 } }],
    ["progress-missing", { progress: { done: 1, total: 2, label: "x" } }],
    ["progress-done-neg", { progress: { done: -1, total: 2, label: "x", at: 1000 } }],
    ["progress-done-over", { progress: { done: 3, total: 2, label: "x", at: 1000 } }],
    ["progress-total-zero", { progress: { done: 0, total: 0, label: "x", at: 1000 } }],
    ["progress-total-over", { progress: { done: 0, total: 1_000_001, label: "x", at: 1000 } }],
    ["progress-total-float", { progress: { done: 0, total: 2.5, label: "x", at: 1000 } }],
    ["progress-done-str", { progress: { done: "1", total: 2, label: "x", at: 1000 } }],
    ["progress-label-bad", { progress: { done: 1, total: 2, label: " x", at: 1000 } }],
    ["progress-label-long", { progress: { done: 1, total: 2, label: "a".repeat(61), at: 1000 } }],
    ["progress-at-neg", { progress: { done: 1, total: 2, label: "x", at: -1 } }],
    ["progress-at-float", { progress: { done: 1, total: 2, label: "x", at: 1.5 } }],
    ["progress-at-str", { progress: { done: 1, total: 2, label: "x", at: "1000" } }],
    ["progress-queued", { state: "queued", progress: { done: 1, total: 2, label: "x", at: 1000 } }],
    ["progress-done", { state: "done", doneAt: 2000, progress: { done: 1, total: 2, label: "x", at: 1000 } }],
  ];
  for (const [name, over] of bad) {
    assert.equal(parseAssignments([{ ...base(validP), ...over }]), undefined, name);
  }
});

const validAssign = (): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: 1000, state: "open", recordedFor: false,
  progress: { done: 1, total: 2, label: "Tests", at: 1500 },
});
const base = (v: AssignmentView): Record<string, unknown> => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
