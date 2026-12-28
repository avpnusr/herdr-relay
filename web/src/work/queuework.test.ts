// lc98-f6: the queue page's work list: the records decide the state, the queue's own facts stay beside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WORK_STATES, type WorkStateName } from "../../../src/shared/workstate.ts";
import type { WorkGroup } from "../room/workview.ts";
import { drawerRows, queueGroups } from "./queuework.ts";
import type { AssignmentView } from "./types.ts";

const row = (id: string, task: string, state: WorkStateName, name = "Kit"): AssignmentView => ({
  id, title: task, state, parts: [{ id, member: { name, avatar: "kit" }, task, state }],
  buildsOn: [], handoffs: [], reviews: [], decisions: [], messages: [], conversations: [], deliverables: [],
});
const keyOf = (name: string): string => ({ Kit: "backend", Ada: "frontend" })[name] ?? name.toLowerCase();
const old = (id: string, over: Partial<WorkGroup["rows"][number]> = {}) => ({ id, task: id.replace(/^work-row-[a-z]+-/, "").replace(/-\d+$/, ""), worker: "backend", name: "Kit", title: "t", ...over });
const shape = (g: ReturnType<typeof queueGroups>) => g.map((x) => [x.key, x.items.map((i) => i.testid)]);

test("every state has one group, and the group comes from the record, not from the queue", () => {
  const rows = WORK_STATES.map((s, n) => row(`0000000${n.toString(16)}`, s, s));
  const g = queueGroups([{ key: "running", label: "Running", rows: [old("work-row-backend-done")] }], rows, keyOf);
  assert.equal(g.flatMap((x) => x.items).length, WORK_STATES.length, "each once: the queue's row of a recorded task is not shown again");
  assert.deepEqual(shape(g).map(([k, ids]) => [k, (ids as string[]).map((i) => i.replace("work-row-backend-", ""))]), [
    ["running", ["delivered", "working", "stopping", "in_review"]],
    ["waiting", ["queued", "ready_for_review", "changes_requested"]],
    ["idle", ["open", "no_result"]],
    ["done", ["done", "cancelled"]],
  ]);
});

test("the queue's note, source and age stay with the recorded row; rows without a record stay as they are", () => {
  const legacy: WorkGroup[] = [
    { key: "waiting", label: "Waiting", rows: [old("work-row-backend-a", { source: "Worker queue", note: "Waiting for Ada", verb: "queued", at: 5, pane: "p2" }), old("work-row-backend-wait", { note: "Waiting for Ada: x" })] },
    { key: "done", label: "Recently completed", rows: [old("work-row-backend-b-7", { note: "Approved", verb: "finished", at: 7 }), old("work-row-backend-review-1", { task: "review-1" })] },
    { key: "unrecorded", label: "Working without a recorded assignment", rows: [old("work-row-frontend-unrecorded")] },
  ];
  const g = queueGroups(legacy, [row("aaaaaaaa", "a", "queued"), row("bbbbbbbb", "b", "done")], keyOf);
  assert.deepEqual(shape(g), [
    ["waiting", ["work-row-backend-a", "work-row-backend-wait"]],
    ["done", ["work-row-backend-b", "work-row-backend-review-1"]],
    ["unrecorded", ["work-row-frontend-unrecorded"]],
  ]);
  const a = g[0]!.items[0]!;
  assert.deepEqual([a.kind, a.legacy?.note, a.legacy?.at, a.legacy?.pane], ["record", "Waiting for Ada", 5, "p2"]);
  assert.equal(g[0]!.items[1]!.kind, "queue");
  assert.equal(g[1]!.items[0]!.legacy?.note, "Approved");
});

test("a rework takes the place of the finished task it redoes", () => {
  const g = queueGroups([{ key: "done", label: "Recently completed", rows: [old("work-row-backend-x-7")] }], [row("aaaaaaaa", "x-r1", "working")], keyOf);
  assert.deepEqual(shape(g), [["running", ["work-row-backend-x-r1"]]]);
});

test("the newest 20 finished ones are listed; the one the address names is listed however old it is", () => {
  const rows = Array.from({ length: 25 }, (_, n) => row((n + 1).toString(16).padStart(8, "0"), `t${n}`, "done"));
  assert.deepEqual([queueGroups([], rows, keyOf)[0]!.items.length, queueGroups([], rows, keyOf)[0]!.more], [20, "newest 20"]);
  const named = queueGroups([], rows, keyOf, "00000019")[0]!.items;
  assert.equal(named.length, 21);
  assert.equal(named.at(-1)!.testid, "work-row-backend-t24");
});

test("an agent that is gone: the queue row's key is named as the server names it, so the task is not listed twice", () => {
  const legacy: WorkGroup[] = [
    { key: "idle", label: "Assigned, not working", rows: [{ id: "work-row-backend-a", task: "a", worker: "backend", name: "Backend", title: "t" }] },
    { key: "done", label: "Recently completed", rows: [{ id: "work-row-builder-b-7", task: "b", worker: "builder", name: "Builder", title: "t" }, { id: "work-row-tests-a", task: "a", worker: "tests", name: "Pip", title: "t" }] },
  ];
  const nameOf = (key: string): string => ({ backend: "Kit", builder: "Kit", tests: "Pip" })[key] ?? key;
  // no card and no team record: the name alone does not say the key ("kit")
  const g = queueGroups(legacy, [row("aaaaaaaa", "a", "open"), row("bbbbbbbb", "b", "done")], (n) => n, undefined, nameOf);
  assert.deepEqual(shape(g), [
    ["idle", ["work-row-backend-a"]],
    ["done", ["work-row-builder-b", "work-row-tests-a"]], // Pip's task "a" is another one than Kit's
  ]);
});

test("finished ones are listed by when they finished, not by when they were created (the server's order)", () => {
  const legacy: WorkGroup[] = [{ key: "done", label: "Recently completed", rows: [old("work-row-backend-new-early", { at: 10 }), old("work-row-backend-old-late", { at: 30 }), old("work-row-backend-queue-only", { at: 20 })] }];
  const g = queueGroups(legacy, [row("aaaaaaaa", "new-early", "done"), row("bbbbbbbb", "old-late", "done")], keyOf);
  assert.deepEqual(shape(g), [["done", ["work-row-backend-old-late", "work-row-backend-queue-only", "work-row-backend-new-early"]]]);
  const many = Array.from({ length: 21 }, (_, n) => row((n + 1).toString(16).padStart(8, "0"), `t${n}`, "done"));
  const last: WorkGroup[] = [{ key: "done", label: "Recently completed", rows: [old("work-row-backend-t20", { at: 99 })] }];
  assert.equal(queueGroups(last, many, keyOf)[0]!.items[0]!.testid, "work-row-backend-t20", "the last one created, just finished, is not cut");
});

test("drawer: open ones, the newest finished ones, and cancelled ones apart: a cancelled task is no accomplishment", () => {
  const rows = [row("aaaaaaaa", "open", "queued"), row("bbbbbbbb", "gone", "cancelled"), row("cccccccc", "early", "done"), row("dddddddd", "late", "done"), row("eeeeeeee", "no-time", "done")];
  const at: Record<string, number> = { cccccccc: 10, dddddddd: 30 };
  const s = drawerRows(rows, (r) => at[r.id], 2);
  assert.deepEqual([s.open, s.done, s.cancelled].map((x) => x.map((r) => r.id)), [["aaaaaaaa"], ["dddddddd", "cccccccc"], ["bbbbbbbb"]]);
});

test("[af2 A5-3] task `fix-2` is not the finished-twice row of task `fix`: its queue row stays its own", () => {
  const legacy: WorkGroup[] = [{ key: "running", label: "Running", rows: [old("work-row-backend-fix", { note: "one", at: 1 }), old("work-row-backend-fix-2", { task: "fix-2", note: "two", at: 9 })] }];
  const g = queueGroups(legacy, [row("aaaaaaaa", "fix", "working")], keyOf);
  assert.deepEqual(shape(g), [["running", ["work-row-backend-fix", "work-row-backend-fix-2"]]]);
  assert.equal(g[0]!.items[0]!.legacy?.note, "one");
});
