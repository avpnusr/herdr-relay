// lc67 B2b: strict parseAssignments (accepts exactly what buildAssignments produces).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ASSIGN_VIEW_MAX, buildAssignments, parseAssignments, type AssignmentView } from "./assignview.ts";
import { encodeQueueEvent, foldQueue, type QueueEvent } from "./queue.ts";

const valid = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: 1000, state: "open", recordedFor: false, ...over,
});
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const refused = (raw: unknown): void => assert.equal(parseAssignments(raw), undefined, JSON.stringify(raw));

const assignEv = (over: Partial<Extract<QueueEvent, { t: "assign" }>> = {}): QueueEvent => ({
  t: "assign", id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead",
  kind: "task", title: "Title", dir: "/p", ts: 1000, ...over,
});
const builtList = (): AssignmentView[] => {
  const q = foldQueue([
    encodeQueueEvent({
      t: "add", id: "0b000001", worker: "backend", brief: "/p/.herdr-team/briefs/b.md", task: "tq",
      dir: "/p", by: "lead", ts: 1000, title: "Queued",
    }),
    encodeQueueEvent(assignEv({ id: "0a000001", task: "to", kind: "task" })),
    encodeQueueEvent(assignEv({ id: "0a000002", task: "tr", kind: "review", from: "architect", by: "lead" })),
    encodeQueueEvent({ t: "done", task: "tr", worker: "backend", by: "worker", ts: 2000, summary: "Looks good", report: "r.md", verdict: "approved" }),
  ].join(""));
  return buildAssignments(q);
};

test("a built list (queued/open/done review+verdict) round-trips deep-equal as fresh objects", () => {
  const built = builtList();
  assert.deepEqual(built.map((x) => x.state).sort(), ["done", "open", "queued"]);
  const copy = json(built);
  const got = parseAssignments(copy)!;
  assert.deepEqual(got, built);
  assert.notEqual(got, copy);
  assert.notEqual(got[0], (copy as AssignmentView[])[0]);
  assert.notEqual(got[0]!.dependsOn, (copy as AssignmentView[])[0]!.dependsOn);
  const done = got.find((x) => x.state === "done")!;
  assert.equal(done.verdict, "approved");
  assert.equal(done.doneSummary, "Looks good");
  assert.equal(done.report, "r.md");
  assert.equal(done.recordedFor, true);
});

test("raw array rules: empty accepted by parser; 120 accepted; 121 refused; non-arrays/holes refused", () => {
  assert.equal(ASSIGN_VIEW_MAX, 120);
  assert.deepEqual(parseAssignments([]), []);
  const one = valid();
  const max = Array.from({ length: 120 }, () => json(one));
  assert.equal(parseAssignments(max)?.length, 120);
  refused(Array.from({ length: 121 }, () => json(one)));
  for (const raw of [null, undefined, "x", 5, true, {}, { 0: one }, new Set([one])]) refused(raw);
  const sparse: unknown[] = [];
  sparse[1] = json(one);
  refused(sparse);
  refused([json(one), null]);
  refused([json(one), "x"]);
  refused([json(one), 5]);
  refused([json(one), []]);
});

test("required fields and value classes: missing/bad fields refused", () => {
  const base = valid() as unknown as Record<string, unknown>;
  for (const k of ["task", "worker", "from", "by", "kind", "title", "dependsOn", "at", "state", "recordedFor"]) {
    const o = { ...base }; delete o[k];
    refused([o]);
  }
  const bad: Array<[string, Record<string, unknown>]> = [
    ["worker-lead-from", { worker: "lead", from: "architect" }], ["worker-lead-by", { worker: "lead", by: "worker" }],
    ["worker-space", { worker: "a b" }], ["worker-proto", { worker: "__proto__" }],
    ["from-space", { from: "a b" }], ["by-server", { by: "server" }], ["kind-x", { kind: "x" }],
    ["title-81", { title: "a".repeat(81) }], ["title-newline", { title: "a\nb" }], ["title-lt", { title: "a<b" }],
    ["title-empty", { title: "" }], ["title-null", { title: null }],
    ["depends-6", { dependsOn: ["a", "b", "c", "d", "e", "f"] }],
    ["depends-dup", { dependsOn: ["a", "a"] }], ["depends-bad", { dependsOn: ["bad task"] }],
    ["depends-str", { dependsOn: "a" }], ["depends-null", { dependsOn: null }],
    ["at-neg", { at: -1 }], ["at-float", { at: 1.5 }], ["at-over", { at: 8_640_000_000_000_001 }],
    ["at-str", { at: "1" }], ["state-x", { state: "other" }],
    ["recordedFor-str", { recordedFor: "false" }],
    ["summary-bad", { summary: "a\nb" }], ["summary-long", { summary: "a".repeat(201) }], ["summary-null", { summary: null }],
    ["brief-path", { brief: "../x.md" }], ["brief-null", { brief: null }],
    ["sentAt-neg", { sentAt: -1 }], ["sentAt-float", { sentAt: 1.5 }],
    ["unknown-key", { extra: 1 }],
  ];
  for (const [name, over] of bad) refused([{ ...base, ...over }]);
  assert.ok(parseAssignments([json(valid({ title: "Fix café & über! #2: (ok)/x+y_z%?;.,'@-" }))]));
});

test("lead's own assignment (worker lead, from lead, by lead, recordedFor false) is accepted", () => {
  const self = valid({ worker: "lead", from: "lead", by: "lead", recordedFor: false });
  assert.deepEqual(parseAssignments([json(self)]), [json(self)]);
  const doneSelf = valid({ worker: "lead", from: "lead", by: "lead", recordedFor: false, state: "done", doneAt: 2000, doneSummary: "Wrapped up" });
  assert.deepEqual(parseAssignments([json(doneSelf)]), [json(doneSelf)]);
  refused([json(valid({ worker: "lead", from: "lead", by: "lead", recordedFor: true }))]);
});

test("recordedFor must equal by=lead && from!=lead (both lie directions refused)", () => {
  assert.ok(parseAssignments([json(valid({ by: "lead", from: "architect", recordedFor: true }))]));
  assert.ok(parseAssignments([json(valid({ by: "lead", from: "lead", recordedFor: false }))]));
  refused([json(valid({ by: "lead", from: "architect", recordedFor: false }))]);
  refused([json(valid({ by: "lead", from: "lead", recordedFor: true }))]);
  refused([json(valid({ by: "worker", from: "architect", recordedFor: true }))]);
  refused([json(valid({ by: "worker", from: "lead", recordedFor: true }))]);
});

test("consistency rules: done needs doneAt; non-done forbids done fields; queued forbids sentAt; verdict only done review", () => {
  const fullDone = valid({
    state: "done", doneAt: 2000, doneSummary: "ok", report: "r.md", kind: "review", verdict: "approved",
    sentAt: 1500, summary: "S", brief: "b.md", dependsOn: ["d1"], by: "lead", from: "architect", recordedFor: true,
  });
  assert.deepEqual(parseAssignments([json(fullDone)]), [json(fullDone)]);
  for (const over of [
    { state: "done" }, // done without doneAt
    { state: "open", doneAt: 2000 }, { state: "queued", doneAt: 2000 },
    { state: "open", doneSummary: "x" }, { state: "open", report: "r.md" },
    { state: "done", doneAt: 2000, kind: "task", verdict: "approved" },
    { state: "open", verdict: "approved" },
    { state: "queued", sentAt: 5 },
    { state: "queued", doneSummary: "x" }, { state: "queued", report: "r.md" }, { state: "queued", verdict: "approved" },
    { state: "done", doneAt: 2000, verdict: "x" },
    { state: "done", doneAt: 2000, kind: "review", verdict: "changes" }, // valid control kept below
  ] as Array<Partial<AssignmentView>>) {
    if (over.state === "done" && over.doneAt === 2000 && over.kind === "review" && over.verdict === "changes") {
      assert.ok(parseAssignments([json(valid(over))]));
    } else {
      refused([json(valid(over))]);
    }
  }
  for (const ok of [
    valid({ state: "queued" }),
    valid({ state: "open", sentAt: 5 }),
    valid({ state: "done", doneAt: 2000 }),
    valid({ state: "done", doneAt: 2000, kind: "review", verdict: "changes" }),
    valid({ state: "done", doneAt: 2000, kind: "review", doneSummary: "s", report: "r.md", verdict: "approved" }),
  ]) assert.deepEqual(parseAssignments([json(ok)]), [json(ok)]);
});

test("prototype pollution: own __proto__ key, null prototype, custom prototype, throwing getter all refused safely", () => {
  const one = JSON.stringify(valid());
  const protoItem = JSON.parse("[" + one.slice(0, -1) + ',"__proto__":{}}]');
  refused(protoItem);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const nullProto = Object.assign(Object.create(null), json(valid()));
  refused([nullProto]);
  const customProto = Object.assign(Object.create({ inherited: true }), json(valid()));
  refused([customProto]);
  const getter = json(valid()) as Record<string, unknown>;
  Object.defineProperty(getter, "task", { enumerable: true, get() { throw new Error("boom"); } });
  assert.doesNotThrow(() => parseAssignments([getter]));
  assert.equal(parseAssignments([getter]), undefined);
  assert.equal(({} as Record<string, unknown>).task, undefined);
});

test("lc85-f2 mission: parser accepts optional mission, refuses bad ones (whole list); builder copies it", () => {
  const got = parseAssignments([json(valid({ mission: "Ship release" }))])!;
  assert.equal(got[0]!.mission, "Ship release");
  const none = parseAssignments([json(valid())])!;
  assert.equal("mission" in none[0]!, false);
  const base = json(valid()) as Record<string, unknown>;
  for (const bad of ["", "a".repeat(61), "<bad>", 5, null]) refused([{ ...base, mission: bad }]);
  const q = foldQueue(encodeQueueEvent({
    t: "assign", id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead",
    kind: "task", title: "Title", mission: "Ship release", dir: "/p", ts: 1000,
  }));
  const built = buildAssignments(q);
  assert.equal(built[0]!.mission, "Ship release");
  assert.deepEqual(parseAssignments(json(built)), built);
});
