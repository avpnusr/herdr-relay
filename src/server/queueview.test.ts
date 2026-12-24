// lc59 Q5: the read-only server queue view - every state, every pane value, relaunched,
// the 20/3 caps and the small answer for a large log. Temp dirs only (tmpDir), never
// the real home; no HERDR_* env. Isolation/leak cases live in queueview.safety.test.ts.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneGen } from "./hub.ts";
import { createQueueView } from "./queueview.ts";
import { WAIT_MAX_AGE_MS, emptyAnswer, parseQueueAnswer, type QueueAnswer } from "../shared/queueview.ts";
import { IDEAS_READ_CAP } from "../shared/ideas.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const roots: string[] = [];
after(() => { for (const r of roots) { try { chmodSync(r, 0o700); } catch { /* gone */ } } });

const NOW = 1_766_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;

type Role = { pane: string; terminal: string; started?: number };
type Fx = ReturnType<typeof mk>;

const mk = (o: { session?: string; roles?: Record<string, Role>; started?: number; noState?: boolean; stateMode?: number } = {}) => {
  const session = o.session ?? "s1";
  const root = tmpDir("qv-");
  roots.push(root);
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  const roles: Record<string, Role> = o.roles ?? {
    backend: { pane: "w1:p5", terminal: "term_b", ...(o.started !== undefined ? { started: o.started } : {}) },
    frontend: { pane: "w1:p6", terminal: "term_f" },
  };
  const state = { session, dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles };
  const statePath = join(dir, ".herdr-team", "state.json");
  if (o.noState !== true) {
    writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });
    if (o.stateMode !== undefined) chmodSync(statePath, o.stateMode);
  }
  const pane = (paneId: string, agentName: string, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
    paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
    status: "idle", gen: paneGen(terminal), since: NOW - 120_000, cwd: "/x", title: paneId, ...over,
  });
  const tree: SessionTree = {
    name: session, instance: "I1", workspaces: [],
    panes: Object.fromEntries([
      pane("w1:p1", "lead", "term_lead"),
      pane("w1:p5", "backend", "term_b"),
      pane("w1:p6", "frontend", "term_f"),
    ].map((p) => [p.paneId, p])),
  };
  const fx = {
    root, qdir, dir, session,
    sessions: [{ name: session, state: "running" }] as { name: string; state: string }[],
    trees: { [session]: tree } as Record<string, SessionTree | undefined>,
    containers: [] as string[],
  };
  return fx;
};

const hubOf = (fx: Pick<Fx, "sessions" | "trees">) => ({
  sessions: () => fx.sessions,
  tree: (name: string) => fx.trees[name],
});

const viewOf = (fx: Fx) =>
  createQueueView({ dir: fx.qdir, hub: hubOf(fx), isContainer: (s) => fx.containers.includes(s), now: () => NOW, uid: uid() });

const line = (o: Record<string, unknown>): string => JSON.stringify(o) + "\n";
const addLine = (id: string, worker: string, task: string, ts: number, dir: string, by = "lead"): string =>
  line({ t: "add", id, worker, brief: `${dir}/.herdr-team/briefs/${task}.md`, task, dir, by, ts });
const sentLine = (id: string, ts: number): string => line({ t: "sent", id, ts });
const doneLine = (task: string, worker: string, ts: number): string => line({ t: "done", task, worker, by: "worker", ts });
const holdLine = (worker: string): string => line({ t: "hold", worker });

const writeLog = (fx: Fx, text: string): void => {
  writeFileSync(join(fx.qdir, `${fx.session}.jsonl`), text, { mode: 0o600 });
};
const hex = (i: number): string => i.toString(16).padStart(8, "0");

// --- states ---------------------------------------------------------------------------------

test("state unknown: invalid name, unknown session, stopped session", () => {
  const fx = mk();
  const view = viewOf(fx);
  assert.deepEqual(view("../x"), emptyAnswer("unknown"));
  assert.deepEqual(view("nope"), emptyAnswer("unknown"));
  fx.sessions = [{ name: "s1", state: "stopped" }];
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  assert.deepEqual(view("s1"), emptyAnswer("unknown"));
});

test("state container: a container session answers container before the tree/log", () => {
  const fx = mk();
  fx.containers = ["s1"];
  assert.deepEqual(viewOf(fx)("s1"), emptyAnswer("container"));
});

test("state unknown: no tree", () => {
  const fx = mk();
  fx.trees = {};
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  assert.deepEqual(viewOf(fx)("s1"), emptyAnswer("unknown"));
});

test("state none: a missing log is an empty ok fold", () => {
  const fx = mk();
  assert.deepEqual(viewOf(fx)("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] });
});

test("state none: an unreadable log (a directory or a symlink at the path)", () => {
  const fx1 = mk();
  mkdirSync(join(fx1.qdir, "s1.jsonl"));
  assert.deepEqual(viewOf(fx1)("s1"), emptyAnswer("none"));
  const fx2 = mk();
  const real = join(fx2.root, "real.jsonl");
  writeFileSync(real, addLine("aaaaaa01", "backend", "t0", 1000, fx2.dir));
  symlinkSync(real, join(fx2.qdir, "s1.jsonl"));
  assert.deepEqual(viewOf(fx2)("s1"), emptyAnswer("none"));
});

test("state none: bad lines only -> none with skipped counted", () => {
  const fx = mk();
  writeLog(fx, "{nope\n" + line({ t: "add", id: "bad" }));
  assert.deepEqual(viewOf(fx)("s1"), { state: "none", holdAll: false, skipped: 2, workers: [] });
});

test("state too_large: a log over the read cap", () => {
  const fx = mk();
  const p = join(fx.qdir, "s1.jsonl");
  writeFileSync(p, "", { mode: 0o600 });
  truncateSync(p, IDEAS_READ_CAP + 1); // sparse: only the fstat size matters
  assert.deepEqual(viewOf(fx)("s1"), emptyAnswer("too_large"));
});

test("state ok: entries -> ok with holdAll, skipped and the built worker", () => {
  const fx = mk();
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir) + "bad\n");
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.equal(a.holdAll, false);
  assert.equal(a.skipped, 1);
  assert.equal(a.workers.length, 1);
  assert.equal(a.workers[0]!.worker, "backend");
  assert.equal(a.workers[0]!.pane, "ok");
  assert.equal(a.workers[0]!.status, "idle");
  assert.equal(a.workers[0]!.queued.length, 1);
});

// --- pane values ----------------------------------------------------------------------------

const answerWith = (fx: Fx): QueueAnswer => viewOf(fx)("s1");

test("pane ok with status, and relaunched=false without sent/started", () => {
  const fx = mk();
  const tree = fx.trees["s1"]!;
  tree.panes["w1:p5"] = { ...tree.panes["w1:p5"]!, status: "working" };
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  const w = answerWith(fx).workers[0]!;
  assert.equal(w.pane, "ok");
  assert.equal(w.status, "working");
  assert.equal(w.relaunched, false);
});

test("pane absent: role missing in state.json", () => {
  const fx = mk({ roles: { frontend: { pane: "w1:p6", terminal: "term_f" } } });
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  const w = answerWith(fx).workers.find((x) => x.worker === "backend")!;
  assert.equal(w.pane, "absent");
});

test("pane absent: pane missing in the tree", () => {
  const fx = mk();
  delete fx.trees["s1"]!.panes["w1:p5"];
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  assert.equal(answerWith(fx).workers[0]!.pane, "absent");
});

test("pane absent: wrong gen", () => {
  const fx = mk();
  fx.trees["s1"]!.panes["w1:p5"]!.gen = paneGen("term_other");
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  assert.equal(answerWith(fx).workers[0]!.pane, "absent");
});

test("pane absent: wrong agentName", () => {
  const fx = mk();
  fx.trees["s1"]!.panes["w1:p5"]!.agentName = "frontend";
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  assert.equal(answerWith(fx).workers[0]!.pane, "absent");
});

test("pane duplicate: a second pi pane carrying the same agentName", () => {
  const fx = mk();
  const p5 = fx.trees["s1"]!.panes["w1:p5"]!;
  fx.trees["s1"]!.panes["w1:p7"] = { ...p5, paneId: "w1:p7", gen: paneGen("term_x") };
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  const w = answerWith(fx).workers[0]!;
  assert.equal(w.pane, "duplicate");
  assert.equal(Object.hasOwn(w, "status"), false);
});

test("pane unknown: no state.json, a refused state.json (0666), and holds-only logs", () => {
  const fx1 = mk({ noState: true });
  writeLog(fx1, addLine("aaaaaa01", "backend", "t0", 1000, fx1.dir));
  assert.equal(answerWith(fx1).workers[0]!.pane, "unknown");

  const fx2 = mk({ stateMode: 0o666 });
  writeLog(fx2, addLine("aaaaaa01", "backend", "t0", 1000, fx2.dir));
  assert.equal(answerWith(fx2).workers[0]!.pane, "unknown");

  const fx3 = mk();
  writeLog(fx3, holdLine("backend")); // no add: no latest dir -> no team
  const a = answerWith(fx3);
  assert.equal(a.state, "ok");
  assert.equal(a.workers.find((w) => w.worker === "backend")!.pane, "unknown");
  assert.equal(a.workers.find((w) => w.worker === "backend")!.held, true);
});

// --- relaunched end to end ------------------------------------------------------------------

const sentAt = 2000;

test("relaunched: sentAt < started -> true (T+1000)", () => {
  const fx = mk({ started: sentAt + 1000 });
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir) + sentLine("aaaaaa01", sentAt));
  const w = answerWith(fx).workers[0]!;
  assert.equal(w.relaunched, true);
  assert.equal(w.running?.id, "aaaaaa01");
});

test("relaunched: started before/at sentAt and no started -> false", () => {
  const fx1 = mk({ started: sentAt - 1000 });
  writeLog(fx1, addLine("aaaaaa01", "backend", "t0", 1000, fx1.dir) + sentLine("aaaaaa01", sentAt));
  assert.equal(answerWith(fx1).workers[0]!.relaunched, false);
  const fx2 = mk();
  writeLog(fx2, addLine("aaaaaa01", "backend", "t0", 1000, fx2.dir) + sentLine("aaaaaa01", sentAt));
  assert.equal(answerWith(fx2).workers[0]!.relaunched, false);
  const fx3 = mk({ started: sentAt });
  writeLog(fx3, addLine("aaaaaa01", "backend", "t0", 1000, fx3.dir) + sentLine("aaaaaa01", sentAt));
  assert.equal(answerWith(fx3).workers[0]!.relaunched, false, "equal is false");
});

test("relaunched: pane absent with a late started -> false", () => {
  const fx = mk({ roles: { frontend: { pane: "w1:p6", terminal: "term_f" } }, started: sentAt + 1000 });
  // backend entry but role missing in state.json -> pane absent
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir) + sentLine("aaaaaa01", sentAt));
  const w = answerWith(fx).workers.find((x) => x.worker === "backend")!;
  assert.equal(w.pane, "absent");
  assert.equal(w.relaunched, false);
});

// --- caps, large log, leak, hostile ---------------------------------------------------------

test("25 queued entries: 20 shown, queuedCount 25, FIFO", () => {
  const fx = mk();
  const ids = Array.from({ length: 25 }, (_, i) => hex(i + 1));
  writeLog(fx, ids.map((id, i) => addLine(id, "backend", `q${i}`, 1000 + i, fx.dir)).join(""));
  const w = answerWith(fx).workers[0]!;
  assert.equal(w.queued.length, 20);
  assert.equal(w.queuedCount, 25);
  assert.deepEqual(w.queued.map((e) => e.id), ids.slice(0, 20));
  assert.deepEqual(w.queued.map((e) => e.task), Array.from({ length: 20 }, (_, i) => `q${i}`));
});

test("a log with 3000 done entries plus 25 queued keeps the answer small", () => {
  const fx = mk();
  const parts: string[] = [];
  for (let i = 0; i < 3000; i++) {
    const id = hex(i + 1);
    const task = `d${i}`;
    parts.push(addLine(id, "backend", task, 1000 + i, fx.dir), sentLine(id, 2000 + i), doneLine(task, "backend", 3000 + i));
  }
  for (let i = 0; i < 25; i++) parts.push(addLine(hex(3001 + i), "backend", `q${i}`, 4000 + i, fx.dir));
  const text = parts.join("");
  assert.ok(Buffer.byteLength(text) <= IDEAS_READ_CAP, "the fixture log fits the read cap");
  writeLog(fx, text);
  const a = answerWith(fx);
  assert.equal(a.state, "ok");
  const w = a.workers[0]!;
  assert.equal(w.doneCount, 3000);
  assert.equal(w.done.length, 3);
  assert.deepEqual(w.done.map((e) => e.task), ["d2999", "d2998", "d2997"]);
  assert.equal(w.queued.length, 20);
  assert.equal(w.queuedCount, 25);
  const size = JSON.stringify(a).length;
  assert.ok(size < 8 * 1024, `answer JSON is ${size} bytes (< 8 KiB)`);
});

test("the serialised answer carries no dir, brief, file name, pane id, terminal or gen", () => {
  const started = 1_766_000_999_123;
  const fx = mk({ started });
  const brief = `${fx.dir}/.herdr-team/briefs/secretname.md`;
  writeLog(fx, line({ t: "add", id: "aaaaaa01", worker: "backend", brief, task: "t0", dir: fx.dir, by: "lead", ts: 1000 }) + sentLine("aaaaaa01", 2000));
  const text = JSON.stringify(answerWith(fx));
  for (const s of [fx.dir, brief, "secretname.md", "w1:p", "term_", paneGen("term_b")!]) {
    assert.equal(text.includes(s), false, `answer leaks ${s}`);
  }
  assert.equal(text.includes("\"gen\""), false);
  assert.equal(answerWith(fx).roles?.[0]?.started, started, "started is the additive RoleFact wire field now");
});

test("hostile task text cannot exist: the bad line is counted in skipped", () => {
  const fx = mk();
  const bad = line({ t: "add", id: "aaaaaa02", worker: "backend", brief: `${fx.dir}/.herdr-team/briefs/b.md`, task: "<b>x</b>", dir: fx.dir, by: "lead", ts: 1001 });
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir) + bad);
  const a = answerWith(fx);
  assert.equal(a.state, "ok");
  assert.equal(a.skipped, 1);
  assert.equal(a.workers[0]!.queued.length, 1);
  assert.equal(JSON.stringify(a).includes("<b>"), false);
});

// --- lc59 R1 fixes: skipped clamp and the non-creating queue dir check ---------------------

test("skipped is clamped to 1_000_000 and the answer still parses (none and ok branches)", () => {
  const fx = mk();
  writeLog(fx, "x\n".repeat(1_080_000));
  const a = answerWith(fx);
  assert.equal(a.state, "none");
  assert.equal(a.skipped, 1_000_000);
  assert.notEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), undefined, "the clamped none answer parses");

  const fx2 = mk();
  const text = addLine("aaaaaa01", "backend", "t0", 1000, fx2.dir) + "x\n".repeat(1_080_000);
  assert.ok(Buffer.byteLength(text) <= IDEAS_READ_CAP, "the fixture log fits the read cap");
  writeLog(fx2, text);
  const b = answerWith(fx2);
  assert.equal(b.state, "ok");
  assert.equal(b.skipped, 1_000_000);
  assert.notEqual(parseQueueAnswer(JSON.parse(JSON.stringify(b))), undefined, "the clamped ok answer parses");
});

test("queue dir check: a leaf symlink or a symlinked ancestor answers none", () => {
  const fx = mk();
  const realLeaf = join(fx.root, "realq");
  mkdirSync(realLeaf, { mode: 0o700 });
  writeFileSync(join(realLeaf, "s1.jsonl"), addLine("aaaaaa01", "backend", "t0", 1000, fx.dir), { mode: 0o600 });
  rmSync(fx.qdir, { recursive: true });
  symlinkSync(realLeaf, fx.qdir);
  assert.deepEqual(viewOf(fx)("s1"), emptyAnswer("none"), "leaf symlink");

  const root2 = tmpDir("qv-link-");
  roots.push(root2);
  const real = join(root2, "real");
  mkdirSync(join(real, "queue"), { recursive: true, mode: 0o700 });
  const fx2 = mk();
  writeFileSync(join(real, "queue", "s1.jsonl"), addLine("aaaaaa01", "backend", "t0", 1000, fx2.dir), { mode: 0o600 });
  symlinkSync(real, join(root2, "link"));
  const v = createQueueView({
    dir: join(root2, "link", "queue"), hub: hubOf(fx2), isContainer: () => false, uid: uid(),
  });
  assert.deepEqual(v("s1"), emptyAnswer("none"), "symlinked ancestor");
});

test("queue dir check: mode 0770 -> none, mode 0700 -> ok, wrong uid -> none", () => {
  const fx = mk();
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  assert.equal(answerWith(fx).state, "ok", "0700 with the log is ok");
  chmodSync(fx.qdir, 0o770);
  assert.deepEqual(viewOf(fx)("s1"), emptyAnswer("none"), "0770");
  chmodSync(fx.qdir, 0o700);
  assert.equal(answerWith(fx).state, "ok", "0700 again is ok");
  const wrong = createQueueView({ dir: fx.qdir, hub: hubOf(fx), isContainer: () => false, uid: uid() + 1 });
  assert.deepEqual(wrong("s1"), emptyAnswer("none"), "wrong uid");
});

test("queue dir check: a missing dir answers none and is not created", () => {
  const fx = mk();
  rmSync(fx.qdir, { recursive: true });
  assert.deepEqual(viewOf(fx)("s1"), emptyAnswer("none"));
  assert.equal(existsSync(fx.qdir), false, "the view must not create the queue dir");
});

// --- lc62 W1.3b: waits in the server view -------------------------------------------------

const waitLine = (worker: string, on: string, text: string, ts: number, dir: string, by = "worker"): string =>
  line({ t: "wait", worker, on, text, dir, by, ts });

const plantTeamAt = (baseRoot: string, fx: Fx, name: string, o: { started?: number; roles?: Record<string, Role> } = {}): string => {
  const proj = join(baseRoot, name);
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  const roles = o.roles ?? {
    backend: { pane: "w1:p5", terminal: "term_b", ...(o.started !== undefined ? { started: o.started } : {}) },
    frontend: { pane: "w1:p6", terminal: "term_f" },
  };
  const state = { session: fx.session, dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles };
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  return dir;
};

const viewWithWorkedAt = (fx: Fx, workedAt: (name: string, pane: string) => number | undefined) =>
  createQueueView({
    dir: fx.qdir,
    hub: { ...hubOf(fx), workedAt },
    isContainer: (s) => fx.containers.includes(s),
    now: () => NOW,
    uid: uid(),
  });

const viewAt = (fx: Fx, now: number) =>
  createQueueView({
    dir: fx.qdir, hub: hubOf(fx), isContainer: (s) => fx.containers.includes(s), now: () => now, uid: uid(),
  });

test("[lc62] waits: a log with only a wait gives ok, empty workers and the wait", () => {
  const fx = mk();
  writeLog(fx, waitLine("backend", "tests", "the API", NOW, fx.dir));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.workers, [], "buildWorkers lists nobody without entries or holds");
  assert.deepEqual(a.waits, [{ worker: "backend", on: "tests", text: "the API", by: "worker", since: NOW }]);
});

test("[lc62] waits: team dir comes from the wait when there are no entries", () => {
  const fx = mk();
  const dirA = plantTeamAt(fx.root, fx, "proj2", { started: NOW + 1 });
  writeLog(fx, waitLine("backend", "tests", "the API", NOW, dirA));
  // dirA's started > ts drops the backend wait: the team was read from the wait's dir
  assert.deepEqual(viewOf(fx)("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] });
});

test("[lc62] waits: team dir is the newer of add and wait; a tie goes to the add", () => {
  {
    const fx = mk();
    const dirA = plantTeamAt(fx.root, fx, "proj2", { started: NOW + 1 });
    writeLog(fx, addLine("aaaaaa01", "tests", "t0", NOW + 10, fx.dir) + waitLine("backend", "tests", "the API", NOW, dirA));
    const a = viewOf(fx)("s1");
    assert.equal(a.state, "ok");
    assert.equal(a.waits?.length, 1, "the newer add dir wins (wait kept)");
  }
  {
    const fx = mk();
    const dirA = plantTeamAt(fx.root, fx, "proj2", { started: NOW + 11 });
    writeLog(fx, addLine("aaaaaa01", "tests", "t0", NOW, fx.dir) + waitLine("backend", "tests", "the API", NOW + 10, dirA));
    const a = viewOf(fx)("s1");
    assert.equal(a.state, "ok");
    assert.equal(Object.hasOwn(a, "waits"), false, "the newer wait dir wins (backend wait dropped)");
  }
  {
    const fx = mk();
    const dirA = plantTeamAt(fx.root, fx, "proj2", { started: NOW + 1 });
    writeLog(fx, addLine("aaaaaa01", "tests", "t0", NOW, fx.dir) + waitLine("backend", "tests", "the API", NOW, dirA));
    const a = viewOf(fx)("s1");
    assert.equal(a.waits?.length, 1, "a tie goes to the add dir");
  }
});

test("[lc62] waits: reviewer, lead and builder waits arrive (not only QUEUE_WORKERS)", () => {
  const fx = mk();
  writeLog(fx, [
    waitLine("reviewer", "backend", "review me", NOW, fx.dir),
    waitLine("lead", "tests", "waiting", NOW + 1, fx.dir),
    waitLine("builder", "backend", "build it", NOW + 2, fx.dir),
  ].join(""));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.waits?.map((w) => w.worker), ["builder", "lead", "reviewer"]);
  assert.deepEqual(a.waits?.find((w) => w.worker === "reviewer"), { worker: "reviewer", on: "backend", text: "review me", by: "worker", since: NOW });
});

test("[lc62] waits: workedAt > ts + 30 s drops; <= 30 s and undefined keep (stub args pinned per role)", () => {
  const fx = mk();
  writeLog(fx, waitLine("backend", "tests", "the API", NOW, fx.dir) + waitLine("frontend", "tests", "the UI", NOW, fx.dir));
  const calls: Array<[string, string]> = [];
  const drop = viewWithWorkedAt(fx, (name, pane) => { calls.push([name, pane]); return NOW + 30_001; })("s1");
  assert.deepEqual(drop, { state: "none", holdAll: false, skipped: 0, workers: [] });
  assert.equal(Object.hasOwn(drop, "waits"), false);
  assert.deepEqual(calls, [["s1", "w1:p5"], ["s1", "w1:p6"]], "workedAt is called with the session and each role's real pane id");
  const keepEq = viewWithWorkedAt(fx, () => NOW + 30_000)("s1");
  assert.equal(keepEq.waits?.length, 2);
  const keepUndef = viewWithWorkedAt(fx, () => undefined)("s1");
  assert.equal(keepUndef.waits?.length, 2);
});

test("[lc62] waits: team started > ts drops the wait (relaunched); started <= ts keeps", () => {
  const fx = mk({ started: NOW + 1 });
  writeLog(fx, waitLine("backend", "tests", "the API", NOW, fx.dir));
  assert.deepEqual(viewOf(fx)("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] });
  const fx2 = mk({ started: NOW });
  writeLog(fx2, waitLine("backend", "tests", "the API", NOW, fx2.dir));
  assert.equal(viewOf(fx2)("s1").waits?.length, 1);
  const fx3 = mk({ started: NOW - 1 });
  writeLog(fx3, waitLine("backend", "tests", "the API", NOW, fx3.dir));
  assert.equal(viewOf(fx3)("s1").waits?.length, 1);
});

test("[lc62] waits: an unreadable team still shows the wait and never throws", () => {
  const fx = mk();
  const noTeam = join(fx.root, "no-team");
  mkdirSync(noTeam, { mode: 0o700 });
  writeLog(fx, waitLine("backend", "tests", "the API", NOW, realpathSync(noTeam)));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.waits, [{ worker: "backend", on: "tests", text: "the API", by: "worker", since: NOW }]);
});

test("[lc62] waits: 17 waits in the log give at most 16, sorted by worker", () => {
  const fx = mk();
  const lines: string[] = [];
  for (let i = 17; i >= 1; i--) {
    lines.push(waitLine(`w${String(i).padStart(2, "0")}`, "lead", "waiting", NOW + i, fx.dir));
  }
  writeLog(fx, lines.join(""));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.equal(a.waits?.length, 16);
  assert.deepEqual(a.waits?.map((x) => x.worker), Array.from({ length: 16 }, (_, i) => `w${String(i + 1).padStart(2, "0")}`));
});

test("[lc62] waits: real frame round-trips through parseQueueAnswer and leaks no path/pane/terminal", () => {
  const fx = mk();
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", NOW, fx.dir) + waitLine("backend", "tests", "the API", NOW + 1, fx.dir));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.equal(a.waits?.length, 1);
  const frame = JSON.parse(JSON.stringify({ t: "queue", session: "s1", ...a }));
  const { t: _t, session, ...body } = frame;
  assert.equal(_t, "queue");
  assert.equal(session, "s1");
  assert.deepEqual(parseQueueAnswer(body), a);
  const text = JSON.stringify(a);
  assert.equal(text.includes(fx.dir), false, "no dir path");
  assert.equal(text.includes("w1:p"), false, "no pane id");
  assert.equal(text.includes("term_"), false, "no terminal id");
});

test("[lc62] waits: an answer without waits has no waits key", () => {
  const fx = mk();
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", NOW, fx.dir));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.equal(Object.hasOwn(a, "waits"), false);
});

// --- lc62 W1.R: the server-side 6 h bound (liveWaits now) -----------------------------------

test("[lc62] waits: 6 h bound — exactly 6 h kept, 6 h + 1 ms dropped, future ts kept", () => {
  const fx = mk();
  writeLog(fx, waitLine("backend", "tests", "the API", NOW, fx.dir));
  assert.equal(viewAt(fx, NOW + WAIT_MAX_AGE_MS)("s1").waits?.length, 1, "exactly 6 h is kept");
  assert.deepEqual(viewAt(fx, NOW + WAIT_MAX_AGE_MS + 1)("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] }, "6 h + 1 ms drops the only wait");
  assert.equal(viewAt(fx, NOW - 1_000)("s1").waits?.length, 1, "a future ts is kept");
});

test("[lc62] waits: a stale wait is dropped even with an unknown or absent fact (early none still none)", () => {
  const fx = mk();
  const noTeam = join(fx.root, "no-team");
  mkdirSync(noTeam, { mode: 0o700 });
  writeLog(fx, waitLine("backend", "tests", "old", NOW, realpathSync(noTeam)));
  assert.deepEqual(viewAt(fx, NOW + WAIT_MAX_AGE_MS + 1)("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] });
  const fx2 = mk();
  writeLog(fx2, waitLine("builder", "lead", "old", NOW, fx2.dir)); // absent from the team roles
  assert.deepEqual(viewAt(fx2, NOW + WAIT_MAX_AGE_MS + 1)("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] });
});

test("[lc62] waits: stale waits do not crowd out live ones (age filter before cap of 16)", () => {
  const fx = mk();
  const lines: string[] = [];
  for (const w of ["aaa", "bbb", "ccc"]) lines.push(waitLine(w, "lead", "stale", NOW - WAIT_MAX_AGE_MS - 1, fx.dir));
  for (let i = 1; i <= 16; i++) lines.push(waitLine(`live${String(i).padStart(2, "0")}`, "lead", "live", NOW, fx.dir));
  writeLog(fx, lines.join(""));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.equal(a.waits?.length, 16);
  assert.deepEqual(a.waits?.map((x) => x.worker), Array.from({ length: 16 }, (_, i) => `live${String(i + 1).padStart(2, "0")}`));
});

// --- lc67 B2c: assignments in the server queue view ---------------------------------------------
const assignLine = (id: string, task: string, over: Record<string, unknown> = {}): string =>
  line({ t: "assign", id, task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title", dir: "/p", ts: 1000, ...over });
const addWithTitle = (id: string, task: string, ts: number, dir: string, title: string): string =>
  line({ t: "add", id, worker: "backend", brief: `${dir}/.herdr-team/briefs/${task}.md`, task, dir, by: "lead", ts, title });
test("[lc67] assign-only log: state ok, empty workers, one assignment, round-trips parseQueueAnswer", () => {
  const fx = mk();
  writeLog(fx, assignLine(hex(1), "t1"));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.workers, []);
  assert.equal(a.assignments?.length, 1);
  assert.equal(a.assignments![0]!.task, "t1");
  assert.equal(a.assignments![0]!.state, "open");
  assert.equal(a.assignments![0]!.recordedFor, false);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
  assert.equal(JSON.stringify(a).includes('"dir"'), false);
});
test("[lc67] lead own task: worker lead assignment appears in assignments (open then done), workers unchanged, round-trips", () => {
  const fx = mk();
  writeLog(fx, assignLine(hex(1), "lc76-lead", { worker: "lead", title: "Running the team" }) +
    line({ t: "done", task: "lc76-lead", worker: "lead", by: "lead", ts: 2000, summary: "Wrapped up" }));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.workers, []);
  assert.equal(a.assignments?.length, 1);
  const v = a.assignments![0]!;
  assert.equal(v.worker, "lead");
  assert.equal(v.from, "lead");
  assert.equal(v.by, "lead");
  assert.equal(v.state, "done");
  assert.equal(v.doneAt, 2000);
  assert.equal(v.doneSummary, "Wrapped up");
  assert.equal(v.recordedFor, false);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
});
test("[lc67] add+title: queued before sent, open with running worker and sentAt after sent", () => {
  const fx1 = mk();
  writeLog(fx1, addWithTitle(hex(1), "t1", 1000, fx1.dir, "Title"));
  const a1 = viewOf(fx1)("s1");
  assert.equal(a1.state, "ok");
  assert.equal(a1.workers[0]!.queued.length, 1);
  assert.equal(a1.assignments![0]!.state, "queued");
  const fx2 = mk();
  writeLog(fx2, addWithTitle(hex(1), "t1", 1000, fx2.dir, "Title") + sentLine(hex(1), 2000));
  const a2 = viewOf(fx2)("s1");
  assert.equal(a2.workers[0]!.running?.id, hex(1));
  assert.equal(a2.assignments![0]!.state, "open");
  assert.equal(a2.assignments![0]!.sentAt, 2000);
});
test("[lc67] done+summary: assignment is done with doneSummary/doneAt", () => {
  const fx = mk();
  writeLog(fx, assignLine(hex(1), "t1", { kind: "review" }) +
    line({ t: "done", task: "t1", worker: "backend", by: "worker", ts: 2000, summary: "Looks good", verdict: "approved" }));
  const a = viewOf(fx)("s1");
  assert.equal(a.assignments![0]!.state, "done");
  assert.equal(a.assignments![0]!.doneSummary, "Looks good");
  assert.equal(a.assignments![0]!.doneAt, 2000);
  assert.equal(a.assignments![0]!.verdict, "approved");
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
});
test("[lc67] a log without any assign is byte-identical to today (no assignments key)", () => {
  const fx = mk();
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  const a = viewOf(fx)("s1");
  assert.equal(Object.hasOwn(a, "assignments"), false);
  assert.equal(JSON.stringify(a),
    '{"state":"ok","holdAll":false,"skipped":0,"workers":[{"worker":"backend","held":false,"pane":"ok","status":"idle","relaunched":false,"queued":[{"id":"aaaaaa01","task":"t0","by":"lead","addedAt":1000}],"queuedCount":1,"doneCount":0,"done":[]}]}');
});
test("[lc67] empty/none cases unchanged: empty log none, holds only ok, waits only ok (no assignments key)", () => {
  const fx0 = mk();
  writeLog(fx0, "");
  const a0 = viewOf(fx0)("s1");
  assert.deepEqual(a0, { state: "none", holdAll: false, skipped: 0, workers: [] });
  const fx1 = mk();
  writeLog(fx1, holdLine("backend"));
  const a1 = viewOf(fx1)("s1");
  assert.equal(a1.state, "ok");
  assert.equal(a1.workers.find((w) => w.worker === "backend")!.held, true);
  assert.equal(Object.hasOwn(a1, "assignments"), false);
  const fx2 = mk();
  writeLog(fx2, waitLine("backend", "tests", "the API", NOW, fx2.dir));
  const a2 = viewOf(fx2)("s1");
  assert.equal(a2.state, "ok");
  assert.equal(a2.waits?.length, 1);
  assert.equal(Object.hasOwn(a2, "assignments"), false);
});
test("[lc67] hostile: an invalid assign line is skipped/counted, the rest of the log still answers", () => {
  const fx = mk();
  writeLog(fx, assignLine(hex(1), "bad", { title: "bad\nline" }) + assignLine(hex(2), "good"));
  const a = viewOf(fx)("s1");
  assert.equal(a.state, "ok");
  assert.equal(a.skipped, 1);
  assert.deepEqual(a.assignments?.map((x) => x.task), ["good"]);
  assert.equal(a.assignments![0]!.state, "open");
});
// [lc94-b29a] waiting reason from the delivery service
test("waitingOf: adds waiting only on workers with queued entries and round-trips through the parser", () => {
  const fx = mk();
  writeLog(fx, addLine("aaaaaa01", "backend", "t0", 1000, fx.dir));
  const view = createQueueView({
    dir: fx.qdir, hub: hubOf(fx), isContainer: (s) => fx.containers.includes(s), now: () => NOW, uid: uid(),
    waitingOf: (session, worker) => (session === "s1" && worker === "backend" ? "draft" : undefined),
  });
  const a = view("s1");
  assert.equal(a.state, "ok");
  assert.equal(a.workers.find((w) => w.worker === "backend")!.waiting, "draft");
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
  const plain = viewOf(fx)("s1");
  assert.equal(Object.hasOwn(plain.workers.find((w) => w.worker === "backend")!, "waiting"), false, "no dep: no key");

  const fx2 = mk();
  writeLog(fx2, holdLine("frontend"));
  const view2 = createQueueView({
    dir: fx2.qdir, hub: hubOf(fx2), isContainer: (s) => fx2.containers.includes(s), now: () => NOW, uid: uid(),
    waitingOf: () => "no_editor",
  });
  const b = view2("s1");
  const frontend = b.workers.find((w) => w.worker === "frontend")!;
  assert.equal(frontend.queuedCount, 0);
  assert.equal(Object.hasOwn(frontend, "waiting"), false, "held worker without queued entries has no waiting");
});
