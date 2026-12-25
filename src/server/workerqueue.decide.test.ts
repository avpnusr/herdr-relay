// decide() tests: the PURE delivery decision. Every queue is built with the real foldQueue over encodeQueueEvent
// lines, so the hold/unsent/drop semantics are the production fold's, never hand-built state.
import { decide, FREE_IDLE_MS, type DecideInput, type Delivery, type WorkerFacts } from "./workerqueue.ts";
import { encodeQueueEvent, foldQueue, type QueueEvent, type QueueState } from "../shared/queue.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const line = (e: QueueEvent): string => encodeQueueEvent(e) + "\n";
const add = (id: string, worker: string, task: string): string => line({ t: "add", id, worker, brief: `/x/${task}.md`, task, dir: "/p", by: "lead", ts: 1000 });
const sent = (id: string, ts = 2000): string => line({ t: "sent", id, ts });
const done = (task: string, worker: string, ts = 3000): string => line({ t: "done", task, worker, by: "worker", ts });
const hold = (worker: string): string => line({ t: "hold", worker });
const release = (worker: string): string => line({ t: "release", worker });
const drop = (id: string): string => line({ t: "drop", id });
const unsent = (id: string): string => line({ t: "unsent", id });
const fold = (...lines: string[]): QueueState => foldQueue(lines.join(""));

const facts = (over: Partial<WorkerFacts> = {}): WorkerFacts => ({ panes: 1, status: "idle", idleMs: FREE_IDLE_MS, ...over });

/** The base input delivers one entry to backend; every other condition is true. */
const base = (over: Partial<DecideInput> = {}): DecideInput => ({
  queue: fold(add("00000001", "backend", "a")),
  roles: ["backend", "frontend", "tests", "debugger"],
  workers: { backend: facts(), frontend: facts(), tests: facts(), debugger: facts() },
  container: false,
  budgetPaused: false,
  ...over,
});

const ids = (r: { deliveries: Delivery[] }): string[] => r.deliveries.map((d) => d.entry.id);
const workersOf = (r: { deliveries: Delivery[] }): string[] => r.deliveries.map((d) => d.worker);

test("free + queued: exactly one delivery, the FIRST open entry", () => {
  const r = decide(base({ queue: fold(add("00000001", "backend", "a"), add("00000002", "backend", "b")) }));
  assert.deepEqual(ids(r), ["00000001"]);
  assert.equal(r.deliveries[0]!.worker, "backend");
  assert.equal(r.deliveries[0]!.entry.task, "a");
});

test("status working, blocked, unknown and undefined deliver none; done counts as idle", () => {
  for (const status of ["working", "blocked", "unknown", undefined] as const) {
    assert.deepEqual(ids(decide(base({ workers: { backend: facts({ status }) } }))), [], `status ${String(status)}`);
  }
  assert.deepEqual(ids(decide(base({ workers: { backend: facts({ status: "done" }) } }))), ["00000001"]);
});

test("idleMs 59_999 delivers none, 60_000 delivers (literal boundary: the constant must not move)", () => {
  assert.deepEqual(ids(decide(base({ workers: { backend: facts({ idleMs: 59_999 }) } }))), []);
  assert.deepEqual(ids(decide(base({ workers: { backend: facts({ idleMs: 60_000 }) } }))), ["00000001"]);
});

test("panes 0 and panes 2 deliver none", () => {
  assert.deepEqual(ids(decide(base({ workers: { backend: facts({ panes: 0 }) } }))), []);
  assert.deepEqual(ids(decide(base({ workers: { backend: facts({ panes: 2 }) } }))), []);
});

test("missing facts for the worker deliver none", () => {
  const workers = { frontend: facts(), tests: facts(), debugger: facts() };
  assert.deepEqual(ids(decide(base({ workers }))), []);
});

test("roles missing the worker deliver none", () => {
  assert.deepEqual(ids(decide(base({ roles: ["frontend", "tests", "debugger"] }))), []);
});

test("container true delivers none", () => {
  assert.deepEqual(ids(decide(base({ container: true }))), []);
});

test("budgetPaused true delivers none", () => {
  assert.deepEqual(ids(decide(base({ budgetPaused: true }))), []);
});

test("hold on the worker delivers none", () => {
  assert.deepEqual(ids(decide(base({ queue: fold(add("00000001", "backend", "a"), hold("backend")) }))), []);
});

test("hold * delivers none", () => {
  assert.deepEqual(ids(decide(base({ queue: fold(add("00000001", "backend", "a"), hold("*")) }))), []);
});

test("hold * then release w is STILL held (release never lifts holdAll)", () => {
  const q = fold(add("00000001", "backend", "a"), hold("*"), release("backend"));
  assert.deepEqual(ids(decide(base({ queue: q }))), []);
});

test("hold * then release * is free", () => {
  const q = fold(add("00000001", "backend", "a"), hold("*"), release("*"));
  assert.deepEqual(ids(decide(base({ queue: q }))), ["00000001"]);
});

test("hold w then release w is free", () => {
  const q = fold(add("00000001", "backend", "a"), hold("backend"), release("backend"));
  assert.deepEqual(ids(decide(base({ queue: q }))), ["00000001"]);
});

test("a sent entry without done delivers none", () => {
  const q = fold(add("00000001", "backend", "a"), sent("00000001"));
  assert.deepEqual(ids(decide(base({ queue: q }))), []);
});

test("a DROPPED sent entry still counts: no delivery until done", () => {
  const q = fold(add("00000001", "backend", "a"), sent("00000001"), drop("00000001"));
  assert.deepEqual(ids(decide(base({ queue: q }))), []);
});

test("sent + done frees the worker: the NEXT open entry is delivered", () => {
  const q = fold(add("00000001", "backend", "a"), sent("00000001"), done("a", "backend"), add("00000002", "backend", "b"));
  const r = decide(base({ queue: q }));
  assert.deepEqual(ids(r), ["00000002"]);
});

test("a stale done of an earlier task does not free the worker (a done, b sent, c queued -> none)", () => {
  const q = fold(add("00000001", "backend", "a"), sent("00000001"), done("a", "backend"), add("00000002", "backend", "b"), sent("00000002"), add("00000003", "backend", "c"));
  assert.deepEqual(ids(decide(base({ queue: q }))), []);
});

test("a re-run of the SAME task id (sent+done, added again, sent) is not free: the second send has no done", () => {
  const q = fold(add("00000001", "backend", "a"), sent("00000001"), done("a", "backend"), add("00000002", "backend", "a"), sent("00000002"));
  assert.deepEqual(ids(decide(base({ queue: q }))), []);
});

test("a worker with no history is free", () => {
  assert.deepEqual(ids(decide(base())), ["00000001"]);
});

test("an unsent entry is open again and delivered (lastSent ignores it too)", () => {
  const q = fold(add("00000001", "backend", "a"), sent("00000001"), unsent("00000001"));
  assert.deepEqual(ids(decide(base({ queue: q }))), ["00000001"]);
});

test("two free workers deliver in QUEUE_WORKERS order", () => {
  const q = fold(add("00000001", "frontend", "f"), add("00000002", "backend", "b"));
  const r = decide(base({ queue: q }));
  assert.deepEqual(workersOf(r), ["backend", "frontend"]);
  assert.deepEqual(ids(r), ["00000002", "00000001"]);
});

test("a worker outside QUEUE_WORKERS (architect, hand-built state) is never delivered", () => {
  const q = fold(add("00000001", "architect", "x"));
  const r = decide(base({ queue: q, roles: ["architect"], workers: { architect: facts() } }));
  assert.deepEqual(ids(r), []);
});

test("decide does not mutate its input", () => {
  const inp = base({ queue: fold(add("00000001", "backend", "a"), hold("*")) });
  const before = structuredClone(inp);
  decide(inp);
  assert.deepEqual(inp, before);
});

// ---- [lc98-w3a] now entries settle in 5 s instead of 60 s -----------------------------------
test("[lc98-w3a] an immediate entry settles in 5 s; a normal entry still needs 60 s; every other condition stays", () => {
  const imm = (id: string, worker = "backend"): string => line({
    t: "add", id, worker, brief: `/x/${id}.md`, task: id, dir: "/p", by: "lead", ts: 1000, title: "Now", now: true,
  });
  const q = fold(imm("00000001"));
  assert.deepEqual(ids(decide(base({ queue: q, workers: { backend: facts({ idleMs: 4_999 }) } }))), []);
  assert.deepEqual(ids(decide(base({ queue: q, workers: { backend: facts({ idleMs: 5_000 }) } }))), ["00000001"]);
  // other gates still hold for a now entry
  const q2 = fold(imm("00000001"), hold("backend"));
  assert.deepEqual(ids(decide(base({ queue: q2, workers: { backend: facts({ idleMs: 5_000 }) } }))), []);
  const q3 = fold(imm("00000001"), sent("00000001"));
  assert.deepEqual(ids(decide(base({ queue: q3, workers: { backend: facts({ idleMs: 5_000 }) } }))), []);
  // normal entry at 5 s is not enough, at 60 s it is
  const q4 = fold(add("00000002", "backend", "b"));
  assert.deepEqual(ids(decide(base({ queue: q4, workers: { backend: facts({ idleMs: 5_000 }) } }))), []);
  assert.deepEqual(ids(decide(base({ queue: q4, workers: { backend: facts({ idleMs: 60_000 }) } }))), ["00000002"]);
});
