// lc76-progress: progress label validator, progress event parse/encode/fold and AssignmentView progress.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isProgressLabel, type ProgressStage } from "./queueassign.ts";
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

// ---------------------------------------------------------------- lc85-a1: structured progress
import { parseProgressBody } from "./queueassign.ts";

const body = (over: Record<string, unknown> = {}) => ({ label: "Tests", ...over });
const stages = (...list: Array<[string, string]>) => list.map(([name, state]) => ({ name, state }));

test("lc85 parseProgressBody: old counts report unchanged; count-less, stages, failed, next, by accepted", () => {
  assert.deepEqual(parseProgressBody(body({ done: 1, total: 10 }), "backend"), { label: "Tests", done: 1, total: 10 });
  assert.deepEqual(parseProgressBody(body(), "backend"), { label: "Tests" });
  const st = stages(["Build", "ok"], ["Unit tests", "now"], ["Report", "todo"]);
  assert.deepEqual(parseProgressBody(body({ done: 2, total: 5, failed: 1, stages: st, next: "Fix one test" }), "backend"),
    { label: "Tests", done: 2, total: 5, failed: 1, stages: st, next: "Fix one test" });
  assert.deepEqual(parseProgressBody(body({ by: "lead", stages: stages(["Build", "fail"], ["Fix", "todo"]) }), "backend"),
    { label: "Tests", stages: stages(["Build", "fail"], ["Fix", "todo"]), by: "lead" });
  // stages without counts need no now; with counts exactly one now
  assert.deepEqual(parseProgressBody(body({ stages: stages(["A", "ok"], ["B", "todo"]) }), "backend")?.stages?.length, 2);
  assert.deepEqual(parseProgressBody(body({ done: 0, total: 1, stages: stages(["A", "now"], ["B", "todo"]) }), "backend")?.done, 0);
});

test("lc85 parseProgressBody: refusals are wholesale", () => {
  const twoNow = stages(["A", "now"], ["B", "now"]);
  const noNow = stages(["A", "ok"], ["B", "todo"]);
  const thirteen = Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, state: "todo" }));
  const bad: Array<[string, Record<string, unknown>, string?]> = [
    ["done-only", { done: 1 }], ["total-only", { total: 2 }], ["failed-no-counts", { failed: 0 }],
    ["failed-over-done", { done: 1, total: 2, failed: 2 }], ["failed-neg", { done: 1, total: 2, failed: -1 }],
    ["failed-float", { done: 1, total: 2, failed: 0.5 }], ["failed-str", { done: 1, total: 2, failed: "0" }],
    ["stages-one", { stages: stages(["A", "todo"]) }], ["stages-13", { stages: thirteen }],
    ["stages-dup", { stages: stages(["A", "ok"], ["A", "todo"]) }],
    ["stages-comma", { stages: stages(["A,b", "ok"], ["C", "todo"]) }],
    ["stages-bidi", { stages: stages(["A\u202Eb", "ok"], ["C", "todo"]) }],
    ["stages-empty-name", { stages: stages(["", "ok"], ["C", "todo"]) }],
    ["stages-space-name", { stages: stages([" A", "ok"], ["C", "todo"]) }],
    ["stages-symbol-name", { stages: stages(["!!!", "ok"], ["C", "todo"]) }],
    ["stages-long-name", { stages: stages(["a".repeat(41), "ok"], ["C", "todo"]) }],
    ["stages-bad-state", { stages: stages(["A", "done"], ["C", "todo"]) }],
    ["counts-stages-no-now", { done: 1, total: 2, stages: noNow }],
    ["two-now", { stages: twoNow }],
    ["two-now-counts", { done: 1, total: 2, stages: twoNow }],
    ["next-bad", { next: "x".repeat(61) }], ["next-empty", { next: "" }],
    ["by-worker", { by: "backend" }], ["by-lead-for-lead", { by: "lead" }, "lead"],
    ["extra-key", { junk: 1 }],
  ];
  for (const [name, over, worker] of bad) {
    assert.equal(parseProgressBody(body(over), worker ?? "backend"), undefined, name);
  }
  for (const raw of [null, undefined, [], "x", 5]) assert.equal(parseProgressBody(raw, "backend"), undefined);
  assert.equal(raw({ ...progress(), by: "lead", worker: "lead" }), undefined, "by lead on the lead's own task refused");
  assert.equal(raw({ ...progress(), stages: stages(["A", "ok"], ["B", "todo"]) }), undefined, "counts + stages without now refused");
  assert.equal(raw({ ...progress(), failed: 2, done: 1 }), undefined, "failed > done refused");
});

test("lc85 progress event: new fields encode/parse round-trip, old call byte-identical", () => {
  const old = progress();
  assert.equal(encodeQueueEvent(old), '{"t":"progress","task":"t1","worker":"backend","done":1,"total":10,"label":"Tests","ts":2000}\n');
  const full: Progress = {
    t: "progress", task: "t1", worker: "backend", label: "Tests", ts: 3000,
    done: 2, total: 5, failed: 1, stages: stages(["Build", "ok"], ["Unit tests", "now"], ["Report", "todo"]) as ProgressStage[],
    next: "Fix one test", by: "lead",
  };
  assert.deepEqual(parseQueueLine(encodeQueueEvent(full)), full);
  const noCounts: Progress = { t: "progress", task: "t1", worker: "backend", label: "Implementing the phone sheet", ts: 3000 };
  assert.deepEqual(parseQueueLine(encodeQueueEvent(noCounts)), noCounts);
  const junk = raw({ ...noCounts, junk: 1 });
  assert.deepEqual(junk, noCounts);
});

test("lc85 fold: full snapshot replaces the old report; count-less report clears counts and stages; done==total trap", () => {
  const withStages = progress({ done: 2, total: 5, failed: 1, stages: stages(["A", "ok"], ["B", "now"]) as ProgressStage[], next: "Next thing", ts: 2000 });
  const s1 = fold(assign(), withStages);
  assert.deepEqual(s1.assigns[0]!.progress, {
    label: "Tests", done: 2, total: 5, failed: 1, stages: stages(["A", "ok"], ["B", "now"]), next: "Next thing", at: 2000,
  });
  // a later report without stages clears the earlier stages
  const s2 = fold(assign(), withStages, progress({ done: 3, total: 5, label: "Tests", ts: 3000 }));
  assert.deepEqual(s2.assigns[0]!.progress, { done: 3, total: 5, label: "Tests", at: 3000 });
  // a count-less report: done/total undefined must NOT set progressComplete (was true by undefined === undefined)
  const s3 = fold(assign(), progress({ done: undefined, total: undefined, label: "Implementing", ts: 2000 } as unknown as Progress));
  assert.equal(s3.assigns[0]!.progressComplete, undefined);
  assert.equal("done" in (s3.assigns[0]!.progress ?? {}), false);
  // by:"lead" recorded when the lead reported for a worker
  const s4 = fold(assign(), progress({ by: "lead", ts: 2000 }));
  assert.equal(s4.assigns[0]!.progress?.by, "lead");
  // stored stages are fresh objects (mutating the event does not change the fold)
});

test("lc85 buildAssignments -> parseAssignments round-trips structured progress; bad shapes refused", () => {
  const st = stages(["Build", "ok"], ["Unit tests", "now"]) as ProgressStage[];
  const s = fold(assign(), progress({ done: 2, total: 5, failed: 1, stages: st, next: "Fix one", by: "lead", ts: 2000 }));
  const built = buildAssignments(s);
  assert.deepEqual(built[0]!.progress, { label: "Tests", at: 2000, done: 2, total: 5, failed: 1, stages: st, next: "Fix one", by: "lead" });
  const copy = JSON.parse(JSON.stringify(built)) as AssignmentView[];
  assert.deepEqual(parseAssignments(copy), built);
  assert.notEqual(parseAssignments(copy)![0]!.progress!.stages, copy[0]!.progress!.stages, "fresh stages array");
  // count-less round-trip
  const bare = fold(assign(), progress({ done: undefined, total: undefined, label: "Implementing", ts: 2000 } as unknown as Progress));
  const b2 = buildAssignments(bare);
  assert.deepEqual(parseAssignments(JSON.parse(JSON.stringify(b2))), b2);
  // refusals: allowed-key + parseProgressBody
  const okP = validAssign();
  const bad: Array<[string, Record<string, unknown>]> = [
    ["extra", { progress: { label: "x", at: 1000, extra: 1 } }],
    ["done-only", { progress: { label: "x", at: 1000, done: 1 } }],
    ["total-only", { progress: { label: "x", at: 1000, total: 2 } }],
    ["failed-no-counts", { progress: { label: "x", at: 1000, failed: 0 } }],
    ["stages-13", { progress: { label: "x", at: 1000, stages: Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, state: "todo" })) } }],
    ["comma-name", { progress: { label: "x", at: 1000, stages: [{ name: "A,b", state: "ok" }, { name: "C", state: "todo" }] } }],
    ["no-now", { progress: { label: "x", at: 1000, done: 1, total: 2, stages: [{ name: "A", state: "ok" }, { name: "B", state: "todo" }] } }],
    ["by-lead-lead-worker", { worker: "lead", from: "lead", by: "lead", recordedFor: false, progress: { label: "x", at: 1000, by: "lead" } }],
    ["missing-at", { progress: { label: "x" } }],
  ];
  for (const [name, over] of bad) assert.equal(parseAssignments([{ ...base(okP), ...over }]), undefined, name);
});

test("lc85: the parser stays at 4096, so an encoded progress line just over 1024 still parses", () => {
  const names = Array.from({ length: 12 }, (_, i) => "é".repeat(39) + "abcdefghijkl"[i]);
  const long: Progress = { t: "progress", task: "t1", worker: "backend", label: "Big", ts: 2000, stages: names.map((name) => ({ name, state: "todo" as const })) };
  const line = encodeQueueEvent(long).trimEnd();
  assert.ok(new TextEncoder().encode(line).length > 1024);
  assert.ok(new TextEncoder().encode(line).length <= 4096);
  assert.deepEqual(parseQueueLine(line), long);
});
