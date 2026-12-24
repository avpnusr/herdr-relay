// [lc94-b29a] shared queue view: the optional waiting field on a worker (only with queued entries).
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldQueue } from "./queue.ts";
import { buildWorkers, parseQueueAnswer, type QueueAnswer } from "./queueview.ts";

const line = (o: Record<string, unknown>): string => JSON.stringify(o) + "\n";
const add = (id: string, worker: string, task: string): string =>
  line({ t: "add", id, worker, brief: `/p/.herdr-team/briefs/${task}.md`, task, dir: "/p", by: "lead", ts: 1000 });
const hold = (worker: string): string => line({ t: "hold", worker });

test("buildWorkers: waitingOf adds draft/no_editor only when the worker has open queued entries", () => {
  const q = foldQueue(add("aaaaaa01", "backend", "a"));
  const ws = buildWorkers(q, { backend: { pane: "ok" } }, ["backend"], () => "draft");
  assert.equal(ws[0]!.waiting, "draft");
  const absent = buildWorkers(q, { backend: { pane: "ok" } }, ["backend"]);
  assert.equal(Object.hasOwn(absent[0]!, "waiting"), false, "no dep: no waiting key");
  const held = foldQueue(hold("frontend"));
  const heldWs = buildWorkers(held, {}, ["frontend"], () => "draft");
  assert.equal(heldWs[0]!.queuedCount, 0);
  assert.equal(Object.hasOwn(heldWs[0]!, "waiting"), false, "no queued entries: no waiting key");
  const weird = buildWorkers(q, {}, ["backend"], () => "other" as unknown as "draft");
  assert.equal(Object.hasOwn(weird[0]!, "waiting"), false, "only draft/no_editor are kept");
});

test("parseQueueAnswer: accepts waiting draft and no_editor, refuses other values and waiting without queued entries", () => {
  const q = foldQueue(add("aaaaaa01", "backend", "a"));
  for (const waiting of ["draft", "no_editor"] as const) {
    const answer: QueueAnswer = {
      state: "ok", holdAll: false, skipped: 0,
      workers: buildWorkers(q, {}, ["backend"], () => waiting),
    };
    assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(answer))), answer, waiting);
  }
  const base = {
    state: "ok", holdAll: false, skipped: 0,
    workers: buildWorkers(q, {}, ["backend"], () => "draft"),
  };
  const badVal = JSON.parse(JSON.stringify(base));
  badVal.workers[0].waiting = "other";
  assert.equal(parseQueueAnswer(badVal), undefined, "refuses another value");
  const noQueued = JSON.parse(JSON.stringify(base));
  noQueued.workers[0].queued = [];
  noQueued.workers[0].queuedCount = 0;
  assert.equal(parseQueueAnswer(noQueued), undefined, "refuses waiting without queued entries");
  const noKey = JSON.parse(JSON.stringify(base));
  delete noKey.workers[0].waiting;
  assert.ok(parseQueueAnswer(noKey) !== undefined, "waiting is optional");
});
