// lc59 Q4a: the shared queue-page view - pure builder buildWorkers and emptyAnswer.
// Pure tests: no fs, no process, no timers; states come from foldQueue on literal log lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldQueue, type QueueState } from "./queue.ts";
import {
  QUEUE_DONE_SHOWN, QUEUE_QUEUED_SHOWN, WAITS_MAX, WAIT_GRACE_MS, WAIT_MAX_AGE_MS, buildWorkers, emptyAnswer, liveWaits,
  parseQueueAnswer, type QueueAnswer, type QueueWaitView, type QueueWorkerView, type WorkerPaneFacts,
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
    addLine(id[2]!, "backend", "t2", 1002), sentLine(id[2]!, 1900), doneLine("t2", "backend", 3000),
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
    ["worker lead", (o) => { o.workers[0].worker = "lead"; return o; }],
    ["worker with a space", (o) => { o.workers[0].worker = "front end"; return o; }],
    ["worker not a string", (o) => { o.workers[0].worker = 1; return o; }],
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

// --- lc62 W1.2: liveWaits (the pure stale rule) -------------------------------------------

type WaitEntry = { on?: string; text?: string; dir?: string; by?: "lead" | "worker"; ts: number };
const waitMap = (...entries: Array<[string, WaitEntry]>): QueueState["waits"] => {
  const m: QueueState["waits"] = new Map();
  for (const [worker, w] of entries) {
    m.set(worker, { on: w.on ?? "lead", text: w.text ?? `wait ${worker}`, dir: w.dir ?? "/p", by: w.by ?? "worker", ts: w.ts });
  }
  return m;
};
const fact = (over: Partial<WorkerPaneFacts> = {}): WorkerPaneFacts => ({ pane: "ok", ...over });

test("[lc62] liveWaits constants: WAITS_MAX = 16, WAIT_GRACE_MS = 30_000", () => {
  assert.equal(WAITS_MAX, 16);
  assert.equal(WAIT_GRACE_MS, 30_000);
});

test("[lc62] liveWaits: workedAt 31 s after the wait drops it; 29 s and before keep it", () => {
  const m = waitMap(["backend", { ts: 100_000 }]);
  assert.deepEqual(liveWaits(m, { backend: fact({ workedAt: 100_000 + 31_000 }) }, 100_000), []);
  assert.equal(liveWaits(m, { backend: fact({ workedAt: 100_000 + 29_000 }) }, 100_000).length, 1);
  assert.equal(liveWaits(m, { backend: fact({ workedAt: 50_000 }) }, 100_000).length, 1);
});

test("[lc62] liveWaits: the exact grace boundary keeps at 30_000 and drops at 30_001", () => {
  const m = waitMap(["backend", { ts: 100_000 }]);
  assert.equal(liveWaits(m, { backend: fact({ workedAt: 100_000 + WAIT_GRACE_MS }) }, 100_000).length, 1);
  assert.deepEqual(liveWaits(m, { backend: fact({ workedAt: 100_000 + WAIT_GRACE_MS + 1 }) }, 100_000), []);
});

test("[lc62] liveWaits: workedAt unknown (or no fact) keeps the wait", () => {
  const m = waitMap(["backend", { ts: 100_000 }]);
  assert.equal(liveWaits(m, { backend: fact() }, 100_000).length, 1);
  assert.equal(liveWaits(m, {}, 100_000).length, 1);
});

test("[lc62] liveWaits: started > ts drops; started === ts and started < ts keep", () => {
  const m = waitMap(["backend", { ts: 100_000 }]);
  assert.deepEqual(liveWaits(m, { backend: fact({ started: 100_001 }) }, 100_000), []);
  assert.equal(liveWaits(m, { backend: fact({ started: 100_000 }) }, 100_000).length, 1);
  assert.equal(liveWaits(m, { backend: fact({ started: 99_999 }) }, 100_000).length, 1);
});

test("[lc62] liveWaits: sorted by worker, plain code-unit order, 17 waits cut to 16", () => {
  const workers = Array.from({ length: 17 }, (_, i) => `w${String(i + 1).padStart(2, "0")}`);
  const m = waitMap(...workers.slice().reverse().map((w) => [w, { ts: 1000 }] as [string, WaitEntry]));
  const out = liveWaits(m, {}, 100_000);
  assert.equal(out.length, 16);
  assert.deepEqual(out.map((x) => x.worker), workers.slice(0, 16));
  assert.equal(out.some((x) => x.worker === "w17"), false);
});

test("[lc62] liveWaits: sorts an unsorted map by worker", () => {
  const m = waitMap(["tests", { ts: 1 }], ["backend", { ts: 1 }], ["frontend", { ts: 1 }]);
  assert.deepEqual(liveWaits(m, {}, 100_000).map((x) => x.worker), ["backend", "frontend", "tests"]);
});

test("[lc62] liveWaits: hostile workers __proto__, constructor, toString do not read inherited facts", () => {
  for (const worker of ["__proto__", "constructor", "toString"]) {
    const m = waitMap([worker, { ts: 1000 }]);
    const out = liveWaits(m, {}, 100_000);
    assert.equal(out.length, 1, worker);
    assert.equal(out[0]!.worker, worker);
  }
  // an inherited fact on the prototype is not read either (Object.hasOwn)
  const proto = { toString: { pane: "ok", workedAt: 1_000_000 } };
  const facts = Object.create(proto) as Record<string, WorkerPaneFacts>;
  const m2 = waitMap(["toString", { ts: 0 }]);
  assert.equal(liveWaits(m2, facts, 0).length, 1, "the inherited fact is ignored");
});

test("[lc62] liveWaits: items have exactly worker/on/text/by/since, never dir", () => {
  const m = waitMap(["backend", { on: "tests", text: "the API", dir: "/secret/dir", by: "lead", ts: 1234 }]);
  const out = liveWaits(m, {}, 100_000);
  assert.deepEqual(out, [{ worker: "backend", on: "tests", text: "the API", by: "lead", since: 1234 }]);
  assert.deepEqual(Object.keys(out[0]!).sort(), ["by", "on", "since", "text", "worker"]);
  assert.equal(JSON.stringify(out).includes("/secret/dir"), false);
});

test("[lc62] liveWaits: an empty map gives []", () => {
  assert.deepEqual(liveWaits(new Map(), {}, 0), []);
});

test("[lc62] liveWaits: a stale worker is dropped while a live one stays", () => {
  const m = waitMap(["backend", { ts: 100_000 }], ["tests", { ts: 100_000 }]);
  const out = liveWaits(m, {
    backend: fact({ workedAt: 100_000 + WAIT_GRACE_MS + 1 }),
    tests: fact({ workedAt: 100_000 + WAIT_GRACE_MS }),
  }, 100_000);
  assert.deepEqual(out.map((x) => x.worker), ["tests"]);
});

// --- lc62 W1.3a: QueueAnswer.waits and its strict parser ---------------------------------

const twoWaits = (): QueueWaitView[] => [
  { worker: "tests", on: "backend", text: "the order API", by: "worker", since: 1_000 },
  { worker: "reviewer", on: "backend", text: "please review", by: "lead", since: 2_000 },
];
const withWaits = (): QueueAnswer => ({ ...sampleAnswer(), waits: twoWaits() });
const waitsOnly = (): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [], waits: twoWaits() });
const withWaitsJson = (): any => JSON.parse(JSON.stringify(withWaits()));

test("[lc62] parseQueueAnswer: a valid ok answer with waits round-trips as a NEW object", () => {
  const a = withWaits();
  const copy: QueueAnswer = JSON.parse(JSON.stringify(a));
  const got = parseQueueAnswer(copy);
  assert.deepEqual(got, a);
  assert.notEqual(got, copy);
  assert.notEqual(got!.waits, copy.waits);
  assert.notEqual(got!.waits![0], copy.waits![0]);
  assert.notEqual(got!.waits![1], copy.waits![1]);
});

test("[lc62] parseQueueAnswer: accepts a REAL queue frame the way the store strips t/session", () => {
  const answer = withWaits();
  const raw = JSON.stringify({ t: "queue", session: "s", ...answer });
  const m = JSON.parse(raw);
  const { t: _t, session, ...body } = m;
  assert.equal(_t, "queue");
  assert.equal(session, "s");
  const got = parseQueueAnswer(body);
  assert.deepEqual(got, answer);
  assert.equal(got!.waits!.length, 2);
  assert.ok(got!.waits!.some((w) => w.worker === "reviewer"));
  assert.deepEqual(got!.waits!.map((w) => w.worker), ["tests", "reviewer"]);
});

test("[lc62] parseQueueAnswer: an answer without waits parses unchanged and has no waits key", () => {
  const a = sampleAnswer();
  assert.equal(Object.hasOwn(a, "waits"), false);
  const got = parseQueueAnswer(JSON.parse(JSON.stringify(a)));
  assert.deepEqual(got, a);
  assert.equal(Object.hasOwn(got!, "waits"), false);
});

test("[lc62] parseQueueAnswer: waits refusals (shape, class, roles, times, state)", () => {
  const deny = (label: string, mutate: (o: any) => unknown): void => {
    assert.equal(parseQueueAnswer(mutate(withWaitsJson())), undefined, label);
  };
  const TIME_MAX = 8_640_000_000_000_000;
  deny("empty waits array", (o) => { o.waits = []; return o; });
  deny("17 waits", (o) => {
    o.waits = Array.from({ length: 17 }, (_, i) => ({ worker: `w${String(i + 1).padStart(2, "0")}`, on: "backend", text: "ok", by: "worker", since: 1 }));
    return o;
  });
  deny("duplicate worker", (o) => { o.waits[1].worker = "tests"; return o; });
  deny("on === worker", (o) => { o.waits[0].on = "tests"; return o; });
  for (const text of ["<b>x</b>", "a".repeat(81), "a\nb", "ok\n", "$(x)"]) deny(`text ${JSON.stringify(text)}`, (o) => { o.waits[0].text = text; return o; });
  for (const role of ["a b", "*"]) {
    deny(`worker ${role}`, (o) => { o.waits[0].worker = role; return o; });
    deny(`on ${role}`, (o) => { o.waits[0].on = role; return o; });
  }
  deny("by server", (o) => { o.waits[0].by = "server"; return o; });
  for (const since of [-1, 1.5, 2 ** 53, TIME_MAX + 1, "123"]) deny(`since ${String(since)}`, (o) => { o.waits[0].since = since; return o; });
  deny("extra item key dir", (o) => { o.waits[0].dir = "/p"; return o; });
  deny("item missing since", (o) => { delete o.waits[0].since; return o; });
  deny("item is an array", (o) => { o.waits[0] = []; return o; });
  deny("item is null", (o) => { o.waits[0] = null; return o; });
  deny("waits is an object", (o) => { o.waits = {}; return o; });
  deny("waits is a string", (o) => { o.waits = "nope"; return o; });
  deny("waits on state none", (o) => { o.state = "none"; o.workers = []; return o; });
  deny("extra top-level key", (o) => { o.extra = 1; return o; });
});

test("[lc62] parseQueueAnswer: parsed wait items have exactly worker/on/text/by/since", () => {
  const got = parseQueueAnswer(JSON.parse(JSON.stringify(waitsOnly())))!;
  assert.deepEqual(Object.keys(got.waits![0]!).sort(), ["by", "on", "since", "text", "worker"]);
  assert.deepEqual(got.waits, twoWaits());
});

test("[lc62] parseQueueAnswer: __proto__ keys in JSON do not pollute and are refused", () => {
  const base = JSON.stringify(withWaits());
  const itemProto = base.replace('"worker":"tests"', '"__proto__":{"polluted":true},"worker":"tests"');
  assert.equal(parseQueueAnswer(JSON.parse(itemProto)), undefined);
  const topProto = base.replace(/^\{/, '{"__proto__":{"polluted":true},');
  assert.equal(parseQueueAnswer(JSON.parse(topProto)), undefined);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("[lc62] parseQueueAnswer: serialised parsed answer has none of dir/brief/terminal/pane/gen as keys", () => {
  const got = parseQueueAnswer(JSON.parse(JSON.stringify(waitsOnly())))!;
  const text = JSON.stringify(got);
  assert.equal(/"(dir|brief|terminal|pane|gen)"/.test(text), false, text);
});

// --- lc62 W1.R: the server 6 h bound in liveWaits (now passed by the caller) -----------------

test("[lc62] liveWaits: WAIT_MAX_AGE_MS is 6 h in ms", () => {
  assert.equal(WAIT_MAX_AGE_MS, 6 * 3_600_000);
  assert.equal(WAIT_MAX_AGE_MS, 21_600_000);
});

test("[lc62] liveWaits: 6 h bound — exactly 6 h kept, 6 h + 1 ms dropped, future kept, unknown/absent facts dropped", () => {
  const ts = 1_000_000;
  const m = waitMap(["backend", { ts }]);
  assert.equal(liveWaits(m, {}, ts + WAIT_MAX_AGE_MS).length, 1, "exactly 6 h is kept");
  assert.deepEqual(liveWaits(m, {}, ts + WAIT_MAX_AGE_MS + 1), [], "6 h + 1 ms is dropped");
  assert.equal(liveWaits(m, {}, ts - 1_000).length, 1, "a future ts is kept");
  assert.equal(liveWaits(m, { backend: fact({ pane: "unknown" }) }, ts + WAIT_MAX_AGE_MS).length, 1);
  assert.deepEqual(liveWaits(m, { backend: fact({ pane: "unknown" }) }, ts + WAIT_MAX_AGE_MS + 1), []);
  assert.deepEqual(liveWaits(m, { backend: fact({ pane: "absent" }) }, ts + WAIT_MAX_AGE_MS + 1), [], "old wait with an absent pane is dropped");
});

test("[lc62] liveWaits: the age filter runs BEFORE the cap of 16 (stale waits never crowd out live ones)", () => {
  const now = 2_000_000;
  const staleTs = now - WAIT_MAX_AGE_MS - 1;
  const liveTs = now;
  const entries: Array<[string, WaitEntry]> = [
    ["aaa", { ts: staleTs }], ["bbb", { ts: staleTs }], ["ccc", { ts: staleTs }],
    ...Array.from({ length: 16 }, (_, i) => [`live${String(i + 1).padStart(2, "0")}`, { ts: liveTs }] as [string, WaitEntry]),
  ];
  const out = liveWaits(waitMap(...entries), {}, now);
  assert.equal(out.length, 16);
  assert.deepEqual(out.map((x) => x.worker), Array.from({ length: 16 }, (_, i) => `live${String(i + 1).padStart(2, "0")}`));
  assert.equal(out.some((x) => x.worker === "aaa" || x.worker === "bbb" || x.worker === "ccc"), false);
});

// --- lc67 B2b: QueueAnswer.assignments and parseQueueAnswer ---------------------------------------
import { buildAssignments } from "./assignview.ts";
const sampleAssignment = () => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: 1000, state: "open", recordedFor: false,
}) as ReturnType<typeof buildAssignments>[number];
test("[lc67] parseQueueAnswer: assignments on an ok answer round-trip as new objects", () => {
  const a = { ...sampleAnswer(), assignments: [sampleAssignment()] };
  const copy = JSON.parse(JSON.stringify(a));
  const got = parseQueueAnswer(copy)!;
  assert.deepEqual(got, a);
  assert.notEqual(got, copy);
  assert.notEqual(got.assignments, copy.assignments);
  assert.notEqual(got.assignments![0], copy.assignments![0]);
});
test("[lc67] parseQueueAnswer: an assignment for the lead (worker lead, from/by lead) is accepted", () => {
  const leadA = { ...sampleAssignment(), worker: "lead", task: "lc76-lead", title: "Running the team" };
  const a = { ...sampleAnswer(), assignments: [leadA] };
  const got = parseQueueAnswer(JSON.parse(JSON.stringify(a)))!;
  assert.deepEqual(got, a);
  assert.equal(got.assignments![0]!.worker, "lead");
  assert.equal(got.assignments![0]!.recordedFor, false);
});
test("[lc67] parseQueueAnswer: assignments refusals (empty, state none, bad item, unknown key)", () => {
  const fresh = (): any => JSON.parse(JSON.stringify({ ...sampleAnswer(), assignments: [sampleAssignment()] }));
  assert.equal(parseQueueAnswer({ ...fresh(), assignments: [] }), undefined, "empty assignments");
  assert.equal(parseQueueAnswer({ ...fresh(), state: "none", workers: [], assignments: [sampleAssignment()] }), undefined, "state none");
  const badItem = fresh(); badItem.assignments[0].worker = "a b";
  assert.equal(parseQueueAnswer(badItem), undefined, "invalid item");
  const extra = fresh(); extra.extra = 1;
  assert.equal(parseQueueAnswer(extra), undefined, "unknown top-level key");
  const noKey = parseQueueAnswer(JSON.parse(JSON.stringify(sampleAnswer())))!;
  assert.equal(Object.hasOwn(noKey, "assignments"), false, "old answer has no assignments key");
});

test("[lc94] buildWorkers lists the given workers in the given order", () => {
  const q = fold(addLine("aaaaaa01", "backend", "t1", 1000), addLine("aaaaaa02", "frontend2", "t2", 1000));
  assert.deepEqual(buildWorkers(q, {}).map((w) => w.worker), ["backend"], "default: today's four");
  assert.deepEqual(buildWorkers(q, {}, ["frontend2", "backend"]).map((w) => w.worker), ["frontend2", "backend"]);
});

test("[lc94] parseQueueAnswer: up to 24 workers and 25 roles, any role name", () => {
  const names = Array.from({ length: 25 }, (_, i) => `m${i}`);
  const answer = (n: number): unknown => ({
    state: "ok", holdAll: false, skipped: 0,
    workers: names.slice(0, n).map((worker) => ({ worker, held: true, pane: "unknown", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [] })),
  });
  assert.equal(parseQueueAnswer(answer(24))?.workers.length, 24);
  assert.equal(parseQueueAnswer(answer(25)), undefined);
  const roles = (n: number): unknown => ({ state: "ok", holdAll: false, skipped: 0, workers: [], roles: Array.from({ length: n }, (_, i) => ({ role: `r${i}`, started: 1 })) });
  assert.equal(parseQueueAnswer(roles(25))?.roles?.length, 25);
  assert.equal(parseQueueAnswer(roles(26)), undefined);
});

test("[lc98-w3a] a final-cancelled sent entry is neither running nor queued", () => {
  const q = fold(
    addLine("aaaaaa01", "backend", "t1", 1000),
    sentLine("aaaaaa01", 1500),
    line({ t: "cancel", id: "aaaaaa01", ts: 1600, final: true }),
  );
  const w = only(buildWorkers(q, {}), "backend");
  assert.equal("running" in w, false);
  assert.deepEqual(w.queued, []);
  assert.equal(w.queuedCount, 0);
  assert.equal(w.doneCount, 0);
  assert.deepEqual(w.done, []);
});
