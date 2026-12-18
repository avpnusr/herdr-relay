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
import { emptyAnswer, parseQueueAnswer, type QueueAnswer } from "../shared/queueview.ts";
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
  createQueueView({ dir: fx.qdir, hub: hubOf(fx), isContainer: (s) => fx.containers.includes(s), uid: uid() });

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

test("the serialised answer carries no dir, brief, file name, pane id, terminal, gen or started", () => {
  const started = 1_766_000_999_123;
  const fx = mk({ started });
  const brief = `${fx.dir}/.herdr-team/briefs/secretname.md`;
  writeLog(fx, line({ t: "add", id: "aaaaaa01", worker: "backend", brief, task: "t0", dir: fx.dir, by: "lead", ts: 1000 }) + sentLine("aaaaaa01", 2000));
  const text = JSON.stringify(answerWith(fx));
  for (const s of [fx.dir, brief, "secretname.md", "w1:p", "term_", paneGen("term_b")!, String(started)]) {
    assert.equal(text.includes(s), false, `answer leaks ${s}`);
  }
  assert.equal(text.includes("\"started\""), false);
  assert.equal(text.includes("\"gen\""), false);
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
