// lc59 Q4a: the shared queue-page view - pure builder buildWorkers and emptyAnswer.
// Pure tests: no fs, no process, no timers; states come from foldQueue on literal log lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldQueue, type QueueState } from "./queue.ts";
import {
  QUEUE_DONE_SHOWN, QUEUE_QUEUED_SHOWN, buildWorkers, emptyAnswer, parseQueueAnswer,
  type QueueAnswer, type QueueWorkerView, type WorkerPaneFacts,
} from "./queueview.ts";

const line = (o: Record<string, unknown>): string => JSON.stringify(o) + "\n";
const addLine = (id: string, worker: string, task: string, ts: number): string =>
  line({ t: "add", id, worker, brief: `/p/.herdr-team/briefs/${task}.md`, task, dir: "/p", by: "lead", ts });
const sentLine = (id: string, ts: number): string => line({ t: "sent", id, ts });
const doneLine = (task: string, worker: string, ts: number): string => line({ t: "done", task, worker, by: "worker", ts });
const dropLine = (id: string): string => line({ t: "drop", id });
const unsentLine = (id: string): string => line({ t: "unsent", id });
const holdLine = (worker: string): string => line({ t: "hold", worker });
const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(8, "0"));

const fold = (...lines: string[]): QueueState => foldQueue(lines.join(""));
const only = (ws: QueueWorkerView[], worker: string): QueueWorkerView => {
  const w = ws.find((x) => x.worker === worker);
  assert.ok(w, `worker ${worker} listed`);
  return w;
};

test("constants: QUEUE_QUEUED_SHOWN = 20, QUEUE_DONE_SHOWN = 3", () => {
  assert.equal(QUEUE_QUEUED_SHOWN, 20);
  assert.equal(QUEUE_DONE_SHOWN, 3);
});

test("buildWorkers: only QUEUE_WORKERS, in that order, only those with an entry or a specific hold", () => {
  const q = fold(
    addLine("aaaaaa01", "tests", "t1", 1000),
    addLine("aaaaaa02", "backend", "t2", 1000),
    holdLine("frontend"),
    addLine("aaaaaa03", "architect", "t3", 1000), // parses (ROLE_RE) but is not a QUEUE_WORKER
  );
  const ws = buildWorkers(q, {});
  assert.deepEqual(ws.map((w) => w.worker), ["backend", "frontend", "tests"]);
  assert.equal(ws.some((w) => w.worker === "architect"), false);
});

test("buildWorkers: hold * alone lists nobody; with an entry it makes that worker held", () => {
  const empty = fold(holdLine("*"));
  assert.deepEqual(buildWorkers(empty, {}), []);
  const q = fold(addLine("aaaaaa01", "backend", "t1", 1000), holdLine("*"));
  const ws = buildWorkers(q, {});
  assert.deepEqual(ws.map((w) => w.worker), ["backend"]);
  assert.equal(ws[0]!.held, true);
});

test("buildWorkers: a specific hold lists the worker even without an entry; release lifts it", () => {
  const held = fold(holdLine("debugger"));
  assert.equal(buildWorkers(held, {}).length, 1);
  const lifted = fold(holdLine("debugger"), line({ t: "release", worker: "debugger" }));
  assert.deepEqual(buildWorkers(lifted, {}), []);
});

test("buildWorkers: running = the last sent entry when not done", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t1", 1000),
    addLine("aaaaaa02", "backend", "t2", 1000),
    sentLine("aaaaaa01", 2000),
    sentLine("aaaaaa02", 3000),
  );
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal(w.running?.id, "aaaaaa02");
  assert.equal(w.running?.sentAt, 3000);
  assert.equal(w.running?.addedAt, 1000);
});

test("buildWorkers: an older sent-but-unacked entry is NOT running when the last sent is done", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t1", 1000),
    addLine("aaaaaa02", "backend", "t2", 1000),
    sentLine("aaaaaa01", 2000),
    sentLine("aaaaaa02", 3000),
    doneLine("t2", "backend", 4000),
  );
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal(w.running, undefined);
  assert.equal(Object.hasOwn(w, "running"), false);
  assert.equal(w.doneCount, 1);
});

test("buildWorkers: a dropped running entry is running with dropped: true", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t1", 1000),
    sentLine("aaaaaa01", 2000),
    dropLine("aaaaaa01"),
  );
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal(w.running?.dropped, true);
  assert.deepEqual(w.queued, []);
});

test("buildWorkers: queued is FIFO, first 20 of 25, queuedCount 25", () => {
  const id = ids(25);
  const q = fold(...id.map((x, i) => addLine(x, "backend", `t${i}`, 1000 + i)));
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal(w.queued.length, 20);
  assert.equal(w.queuedCount, 25);
  assert.deepEqual(w.queued.map((e) => e.id), id.slice(0, 20));
});

test("buildWorkers: done = last 3 newest first by doneAt (ties later-in-log first), doneCount real", () => {
  const id = ids(5);
  const q = fold(
    ...id.flatMap((x, i) => [addLine(x, "backend", `t${i}`, 1000), sentLine(x, 1100)]),
    doneLine("t0", "backend", 10),
    doneLine("t1", "backend", 20),
    doneLine("t2", "backend", 30),
    doneLine("t3", "backend", 30), // tie with t2, later in q.entries -> first
    doneLine("t4", "backend", 25),
  );
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal(w.doneCount, 5);
  assert.deepEqual(w.done.map((e) => e.task), ["t3", "t2", "t4"]);
  assert.deepEqual(w.done.map((e) => e.doneAt), [30, 30, 25]);
});

test("buildWorkers: status is present only when pane is ok and the fact has a status", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t0", 1000),
    addLine("aaaaaa02", "frontend", "t1", 1000),
    addLine("aaaaaa03", "tests", "t2", 1000),
    addLine("aaaaaa04", "debugger", "t3", 1000),
  );
  const facts: Record<string, WorkerPaneFacts> = {
    backend: { pane: "ok", status: "working" },
    frontend: { pane: "absent", status: "working" },
    tests: { pane: "duplicate", status: "idle" },
    debugger: { pane: "ok" },
  };
  const ws = buildWorkers(q, facts);
  const backend = only(ws, "backend");
  assert.equal(backend.status, "working");
  for (const [worker, pane] of [["frontend", "absent"], ["tests", "duplicate"], ["debugger", "ok"]] as const) {
    const w = only(ws, worker);
    assert.equal(w.pane, pane);
    assert.equal(Object.hasOwn(w, "status"), false, worker);
  }
});

test("buildWorkers: no fact gives pane: unknown; facts for unlisted roles are ignored", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t0", 1000),
    addLine("aaaaaa02", "architect", "t1", 1000), // a non-worker role with an entry and a fact: still not listed
  );
  const ws = buildWorkers(q, { architect: { pane: "ok", status: "idle" } });
  assert.equal(ws.length, 1);
  assert.equal(ws[0]!.worker, "backend");
  assert.equal(ws[0]!.pane, "unknown");
});

test("buildWorkers: relaunched is true only when pane ok, running sentAt < started (strict)", () => {
  const base = fold(addLine("aaaaaa01", "backend", "t0", 1000), sentLine("aaaaaa01", 2000));
  const rel = (facts: Record<string, WorkerPaneFacts>): boolean => only(buildWorkers(base, facts), "backend").relaunched;
  assert.equal(rel({ backend: { pane: "ok", started: 2001 } }), true, "sentAt < started");
  assert.equal(rel({ backend: { pane: "ok", started: 2000 } }), false, "equal is false");
  assert.equal(rel({ backend: { pane: "ok", started: 1999 } }), false, "after is false");
  assert.equal(rel({ backend: { pane: "ok" } }), false, "no started");
  assert.equal(rel({ backend: { pane: "absent", started: 5000 } }), false, "pane absent");
  assert.equal(rel({ backend: { pane: "duplicate", started: 5000 } }), false, "pane duplicate");
  assert.equal(rel({ backend: { pane: "unknown", started: 5000 } }), false, "pane unknown");
  // no running entry
  const idle = fold(addLine("aaaaaa01", "backend", "t0", 1000));
  assert.equal(only(buildWorkers(idle, { backend: { pane: "ok", started: 5000 } }), "backend").relaunched, false, "no running");
});

test("buildWorkers: an unsent-cancelled entry is open again (queued, not running)", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t0", 1000),
    sentLine("aaaaaa01", 2000),
    unsentLine("aaaaaa01"),
  );
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal(w.running, undefined);
  assert.deepEqual(w.queued.map((e) => e.id), ["aaaaaa01"]);
  assert.equal(w.queuedCount, 1);
});

test("buildWorkers: the view carries no brief path or dir, and no undefined-valued key", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t0", 1000),
    sentLine("aaaaaa01", 2000),
    addLine("aaaaaa02", "frontend", "t1", 1000),
    sentLine("aaaaaa02", 1500),
    doneLine("t1", "frontend", 1600),
  );
  const ws = buildWorkers(q, { backend: { pane: "ok", status: "idle", started: 3000 } });
  const text = JSON.stringify(ws);
  assert.equal(text.includes("/p/"), false);
  assert.equal(text.includes(".herdr-team"), false);
  assert.deepEqual(ws.map((w) => Object.hasOwn(w, "brief") || Object.hasOwn(w, "dir")), [false, false]);
  // JSON round trip equal: no key has the value undefined at any depth
  assert.deepEqual(JSON.parse(JSON.stringify(ws)), ws);
});

test("emptyAnswer: the fixed empty shape", () => {
  const want = (state: QueueAnswer["state"]): QueueAnswer => ({ state, holdAll: false, skipped: 0, workers: [] });
  assert.deepEqual(emptyAnswer("none"), { state: "none", holdAll: false, skipped: 0, workers: [] });
  for (const s of ["ok", "too_large", "unknown", "container"] as const) assert.deepEqual(emptyAnswer(s), want(s));
});

// --- lc59 Q4b: the strict parser parseQueueAnswer ---------------------------------------------

const sampleAnswer = (): QueueAnswer => {
  const id = ids(5);
  const q = fold(
    addLine(id[0]!, "backend", "t0", 1000), // queued
    addLine(id[2]!, "backend", "t2", 1002), sentLine(id[2]!, 2100), doneLine("t2", "backend", 3000),
    addLine(id[1]!, "backend", "t1", 1001), sentLine(id[1]!, 2000), // last sent -> running, relaunched
    addLine(id[3]!, "frontend", "t3", 1003), sentLine(id[3]!, 2200), dropLine(id[3]!), // dropped running
    addLine(id[4]!, "tests", "t4", 1004), sentLine(id[4]!, 2300), doneLine("t4", "tests", 3100),
  );
  return {
    state: "ok", holdAll: false, skipped: 0,
    workers: buildWorkers(q, {
      backend: { pane: "ok", status: "working", started: 2500 },
      frontend: { pane: "absent" },
      tests: { pane: "ok" },
    }),
  };
};

test("parseQueueAnswer: round-trips a built answer as a NEW object", () => {
  const a = sampleAnswer();
  const backend = a.workers.find((w) => w.worker === "backend")!;
  assert.equal(backend.relaunched, true);
  assert.equal(backend.running?.sentAt, 2000);
  assert.equal(backend.queued.length, 1);
  assert.equal(backend.doneCount, 1);
  assert.equal(a.workers.find((w) => w.worker === "frontend")!.running?.dropped, true);
  const copy = JSON.parse(JSON.stringify(a));
  const got = parseQueueAnswer(copy);
  assert.deepEqual(got, a);
  assert.notEqual(got, copy);
  assert.notEqual(got!.workers, copy.workers);
});

test("parseQueueAnswer: round-trips emptyAnswer of every state", () => {
  for (const s of ["ok", "none", "too_large", "unknown", "container"] as const) {
    const a = emptyAnswer(s);
    assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a, s);
  }
});

test("parseQueueAnswer: refuses every shape violation", () => {
  const fresh = (): any => JSON.parse(JSON.stringify(sampleAnswer()));
  const entry = (task: string): Record<string, unknown> => ({ id: "aaaaaa01", task, by: "lead", addedAt: 1 });
  const cases: [string, (o: any) => unknown][] = [
    ["unknown state", (o) => { o.state = "paused"; return o; }],
    ["extra top-level key", (o) => { o.extra = 1; return o; }],
    ["extra worker key", (o) => { o.workers[0].extra = 1; return o; }],
    ["extra entry key", (o) => { o.workers[0].running.extra = 1; return o; }],
    ["full frame with t and session", (o) => ({ t: "queue", session: "s1", ...o })],
    ["missing required key", (o) => { delete o.skipped; return o; }],
    ["worker architect", (o) => { o.workers[0].worker = "architect"; return o; }],
    ["duplicate worker", (o) => { o.workers[1] = JSON.parse(JSON.stringify(o.workers[0])); return o; }],
    ["bad task <b>x</b>", (o) => { o.workers[0].running.task = "<b>x</b>"; return o; }],
    ["bad task -x", (o) => { o.workers[0].running.task = "-x"; return o; }],
    ["bad task 61 chars", (o) => { o.workers[0].running.task = "a".repeat(61); return o; }],
    ["bad id ZZZZZZZZ", (o) => { o.workers[0].running.id = "ZZZZZZZZ"; return o; }],
    ["bad id 7 hex", (o) => { o.workers[0].running.id = "aaaaaaa"; return o; }],
    ["by server", (o) => { o.workers[0].running.by = "server"; return o; }],
    ["addedAt -1", (o) => { o.workers[0].running.addedAt = -1; return o; }],
    ["addedAt 1.5", (o) => { o.workers[0].running.addedAt = 1.5; return o; }],
    ["addedAt string", (o) => { o.workers[0].running.addedAt = "1"; return o; }],
    ["addedAt 1e300", (o) => { o.workers[0].running.addedAt = 1e300; return o; }],
    ["sentAt string", (o) => { o.workers[0].running.sentAt = "1"; return o; }],
    ["doneAt negative", (o) => { o.workers[2].done[0].doneAt = -1; return o; }],
    ["dropped false", (o) => { o.workers[1].running.dropped = false; return o; }],
    ["21 queued", (o) => { o.workers[0].queued = Array.from({ length: 21 }, () => entry("t0")); o.workers[0].queuedCount = 21; return o; }],
    ["4 done", (o) => { o.workers[0].done = Array.from({ length: 4 }, () => entry("t0")); o.workers[0].doneCount = 4; return o; }],
    ["5 workers", (o) => { o.workers = Array.from({ length: 5 }, () => JSON.parse(JSON.stringify(o.workers[0]))); return o; }],
    ["queuedCount < queued.length", (o) => { o.workers[0].queuedCount = 0; return o; }],
    ["doneCount < done.length", (o) => { o.workers[2].doneCount = 0; return o; }],
    ["status on a pane that is not ok", (o) => { o.workers[1].pane = "absent"; o.workers[1].status = "idle"; return o; }],
    ["non-boolean held", (o) => { o.workers[0].held = 1; return o; }],
    ["non-boolean holdAll", (o) => { o.holdAll = "no"; return o; }],
    ["skipped -1", (o) => { o.skipped = -1; return o; }],
    ["skipped 1e300", (o) => { o.skipped = 1e300; return o; }],
  ];
  for (const [label, mutate] of cases) {
    assert.equal(parseQueueAnswer(mutate(fresh())), undefined, label);
  }
});

test("parseQueueAnswer: non-object inputs return undefined", () => {
  for (const x of [null, [], "x", 42, true, undefined]) {
    assert.equal(parseQueueAnswer(x), undefined, String(x));
  }
});

test("parseQueueAnswer: a throwing getter returns undefined and never throws", () => {
  const o = freshWithGetter();
  assert.equal(parseQueueAnswer(o), undefined);
});

const freshWithGetter = (): object => {
  const o: Record<string, unknown> = JSON.parse(JSON.stringify(sampleAnswer()));
  Object.defineProperty(o, "state", { get() { throw new Error("x"); }, enumerable: true });
  return o;
};

// --- lc59 R1 fixes: time cap and parser consistency -----------------------------------------

test("parseQueueAnswer: times are capped at 8.64e15 (the JS Date max)", () => {
  const MAXT = 8_640_000_000_000_000;
  const fresh = (): any => JSON.parse(JSON.stringify(sampleAnswer()));
  const targets: [string, (o: any) => { holder: any; key: string }][] = [
    ["addedAt", (o) => ({ holder: o.workers[0].running, key: "addedAt" })],
    ["sentAt", (o) => ({ holder: o.workers[0].running, key: "sentAt" })],
    ["doneAt", (o) => ({ holder: o.workers[2].done[0], key: "doneAt" })],
  ];
  for (const [name, pick] of targets) {
    const o1 = fresh();
    const t1 = pick(o1);
    t1.holder[t1.key] = MAXT;
    assert.notEqual(parseQueueAnswer(o1), undefined, `${name} at 8.64e15 passes`);
    const o2 = fresh();
    const t2 = pick(o2);
    t2.holder[t2.key] = MAXT + 1;
    assert.equal(parseQueueAnswer(o2), undefined, `${name} at 8.64e15+1 is refused`);
  }
});

test("parseQueueAnswer: consistency rules (relaunched, non-ok workers, running/queued entry shapes)", () => {
  const fresh = (): any => JSON.parse(JSON.stringify(sampleAnswer()));
  const deny = (label: string, mutate: (o: any) => unknown): void => {
    assert.equal(parseQueueAnswer(mutate(fresh())), undefined, label);
  };
  deny("relaunched true with pane absent", (o) => { o.workers[0].pane = "absent"; delete o.workers[0].status; return o; });
  deny("relaunched true with no running", (o) => { delete o.workers[0].running; return o; });
  deny("relaunched true with running.sentAt absent", (o) => { delete o.workers[0].running.sentAt; return o; });
  deny("state none with workers", (o) => { o.state = "none"; return o; });
  deny("state too_large with workers", (o) => { o.state = "too_large"; return o; });
  deny("running with doneAt", (o) => { o.workers[0].running.doneAt = 3000; return o; });
  deny("running without sentAt", (o) => { delete o.workers[0].running.sentAt; o.workers[0].relaunched = false; return o; });
  deny("queued entry with dropped", (o) => { o.workers[0].queued[0].dropped = true; return o; });
  deny("queued entry with sentAt", (o) => { o.workers[0].queued[0].sentAt = 2000; return o; });
  deny("queued entry with doneAt", (o) => { o.workers[0].queued[0].doneAt = 3000; return o; });
});

test("parseQueueAnswer: a done entry that was dropped still parses (buildWorkers can make one)", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t0", 1000),
    sentLine("aaaaaa01", 2000),
    dropLine("aaaaaa01"),
    doneLine("t0", "backend", 3000),
  );
  const a: QueueAnswer = { state: "ok", holdAll: false, skipped: 0, workers: buildWorkers(q, {}) };
  assert.equal(a.workers[0]!.done[0]!.dropped, true);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
});
