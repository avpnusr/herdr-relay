// The delivery service tests (workerqueue part 2). Every queue entry is created with the REAL addEntry; the hub is a
// fake whose prompt can be held, rejected or made to throw; `now` is a controllable number. The real home is never touched.
import { tmpDir } from "./testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { paneGen } from "./hub.ts";
import { goText } from "../shared/queue.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW0 = 1_765_950_000_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

interface Proj { dir: string; brief: (task: string) => string }

/** A fake project: briefs a.md/b.md/c.md + a valid state.json for `session` (lead w1:p1, backend w1:p5, frontend w1:p6). */
const mkProj = (root: string, session: string): Proj => {
  const dir = join(root, `proj-${session}`);
  mkdirSync(join(dir, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b", "c"]) writeFileSync(join(dir, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o664 });
  const state = {
    session, dir, prefix: "team",
    lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: {
      backend: { pane: "w1:p5", terminal: "term_b" },
      frontend: { pane: "w1:p6", terminal: "term_f" },
      tests: { pane: "w1:p7", terminal: "term_t" },
      debugger: { pane: "w1:p8", terminal: "term_d" },
    },
  };
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  return { dir, brief: (task: string) => join(dir, ".herdr-team", "briefs", `${task}.md`) };
};

const mk = (sessions: string[] = ["s1"]) => {
  const root = tmpDir("wq-svc-");
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  const fx = {
    root, qdir,
    now: NOW0,
    projs: Object.fromEntries(sessions.map((s) => [s, mkProj(root, s)])) as Record<string, Proj>,
    prompts: [] as { name: string; pane: string; instance: string; gen: string; text: string }[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    states: new Map<string, string>(sessions.map((s) => [s, "running"])),
    trees: new Map<string, SessionTree | undefined>(),
    treeThrows: new Set<string>(),
    promptReject: undefined as Error | string | undefined,
    promptHold: undefined as Promise<void> | undefined,
    onPrompt: undefined as (() => void) | undefined,
    inPrompt: false,
    treeDuringPrompt: false,
    treeCalls: 0,
    containers: new Set<string>(),
    paused: new Set<string>() as Set<string> | undefined,
  };
  fx.trees.set("s1", defaultTree(fx, "s1"));
  return fx;
};

const paneNode = (fx: ReturnType<typeof mk>, pane: string, agentName: string, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
  paneId: pane, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
  status: "idle", gen: paneGen(terminal), since: fx.now - 120_000, cwd: "/x", title: pane, ...over,
});

const defaultTree = (fx: ReturnType<typeof mk>, name: string): SessionTree => ({
  name, instance: "I1", workspaces: [],
  panes: Object.fromEntries([paneNode(fx, "w1:p5", "backend", "term_b"), paneNode(fx, "w1:p6", "frontend", "term_f")].map((p) => [p.paneId, p])),
});

const hubOf = (fx: ReturnType<typeof mk>): QueueHub => ({
  sessions: () => [...fx.states].map(([name, state]) => ({ name, state })),
  tree: (name: string) => {
    fx.treeCalls++;
    if (fx.treeThrows.has(name)) throw new Error("boom");
    fx.treeDuringPrompt = fx.treeDuringPrompt || fx.inPrompt; // a tree read while a prompt is in flight = concurrent ticks
    return fx.trees.get(name);
  },
  screen: async () => "──────────\n\n──────────",
  prompt: async (name: string, pane: string, instance: string, gen: string, text: string) => {
    fx.inPrompt = true;
    try {
      fx.prompts.push({ name, pane, instance, gen, text });
      fx.onPrompt?.(); // runs AFTER the push: length-based guards inside see this prompt counted
      const err = fx.promptReject;
      if (err !== undefined) throw err;
      if (fx.promptHold !== undefined) await fx.promptHold;
    } finally {
      fx.inPrompt = false; // the whole in-flight window counts, not just the synchronous prefix
    }
  },
});

const depsOf = (fx: ReturnType<typeof mk>, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => ({
  dir: fx.qdir,
  hub: hubOf(fx),
  now: () => fx.now,
  isContainer: (s: string) => fx.containers.has(s),
  pausedSessions: () => fx.paused,
  audit: (event: string, fields: Record<string, string | number>) => fx.audits.push({ event, fields }),
  ...over,
});

const add = (fx: ReturnType<typeof mk>, session: string, task: string, worker = "backend"): string => {
  const r = addEntry({ dir: fx.qdir, session, worker, briefPath: fx.projs[session]!.brief(task), pane: "w1:p1", by: "lead", now: fx.now });
  if (!r.ok) throw new Error(r.why);
  return r.id;
};

const logText = (fx: ReturnType<typeof mk>, session: string): string => {
  try { return readFileSync(`${fx.qdir}/${session}.jsonl`, "utf8"); } catch { return ""; }
};

const logSize = (fx: ReturnType<typeof mk>, session: string): number => statSync(`${fx.qdir}/${session}.jsonl`).size;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Bounded poll: at most 50 iterations of 5 ms, never an unbounded loop. */
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 50 && !cond(); i++) await sleep(5);
};

// ---------------------------------------------------------------- delivery + write-ahead

test("a free worker gets ONE prompt with the exact goText, and the sent line exists BEFORE the prompt ran", async () => {
  const fx = mk();
  const id = add(fx, "s1", "a");
  let sawSentBeforePrompt = false;
  fx.onPrompt = () => { sawSentBeforePrompt = logText(fx, "s1").includes('"t":"sent"'); };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(sawSentBeforePrompt, true);
  const p = fx.prompts[0]!;
  assert.equal(p.name, "s1");
  assert.equal(p.pane, "w1:p5");
  assert.equal(p.instance, "I1");
  assert.equal(p.gen, paneGen("term_b"));
  assert.equal(p.text, goText({ task: "a", brief: fx.projs["s1"]!.brief("a"), prefix: "team" }));
  assert.match(logText(fx, "s1"), new RegExp(`"t":"sent".*"id":"${id}"`));
});

test("restart case P0: since undefined, the clock starts at the first tick (59_999 none, 60_000 prompt)", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", { since: undefined })]));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // t0: idleMs 0
  assert.equal(fx.prompts.length, 0);
  fx.now += 59_999;
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  fx.now += 1;
  await q.tick();
  assert.equal(fx.prompts.length, 1);
});

const treeWith = (fx: ReturnType<typeof mk>, panes: PaneNode[], name = "s1"): SessionTree => ({
  name, instance: "I1", workspaces: [],
  panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});

test("two sessions with since-undefined panes: neither clock is reset by the other session's prune", async () => {
  const fx = mk(["s1", "s2"]);
  add(fx, "s1", "a");
  add(fx, "s2", "a");
  fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", { since: undefined })]));
  fx.trees.set("s2", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", { since: undefined })], "s2"));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // t0: both clocks start
  assert.equal(fx.prompts.length, 0);
  fx.now += 60_000;
  await q.tick();
  assert.equal(fx.prompts.length, 2); // red while the prune runs inside the session loop
});

test("a status change restarts the clock", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const pane = (status: PaneNode["status"]): PaneNode[] => [paneNode(fx, "w1:p5", "backend", "term_b", { since: undefined, status })];
  fx.trees.set("s1", treeWith(fx, pane("idle")));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // t0: clock starts
  fx.now += 61_000;
  fx.trees.set("s1", treeWith(fx, pane("working")));
  await q.tick(); // clock restarts, status refuses anyway
  fx.now += 10;
  fx.trees.set("s1", treeWith(fx, pane("idle")));
  await q.tick(); // idle again but the clock is ~10 ms old
  assert.equal(fx.prompts.length, 0);
  fx.now += 60_000;
  await q.tick();
  assert.equal(fx.prompts.length, 1);
});

test("the firstSeen map is pruned: a gone pane restarts the clock", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const withPane = (): SessionTree => treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", { since: undefined })]);
  fx.trees.set("s1", withPane());
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // t0: clock starts
  fx.now += 1_000;
  fx.trees.set("s1", treeWith(fx, [])); // the pane is gone for one tick: its key must be pruned
  await q.tick();
  fx.now += 60_000;
  fx.trees.set("s1", withPane());
  await q.tick(); // back, but the clock restarted ~1 tick ago
  assert.equal(fx.prompts.length, 0);
  fx.now += 60_000;
  await q.tick();
  assert.equal(fx.prompts.length, 1);
});

test("two overlapping tick() calls give ONE prompt and never a concurrent tree read", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  let release!: () => void;
  fx.promptHold = new Promise<void>((r) => { release = r; });
  const q = createWorkerQueue(depsOf(fx));
  const p1 = q.tick();
  const p2 = q.tick(); // joins the one queued tick
  release();
  await Promise.all([p1, p2]);
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.treeDuringPrompt, false);
});

// ---------------------------------------------------------------- prompt outcome

test("an unconfirmed rejection keeps sent: the next tick sends nothing", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = new Error("unconfirmed");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.match(logText(fx, "s1"), /"t":"sent"/);
  assert.doesNotMatch(logText(fx, "s1"), /"t":"unsent"/);
  assert.deepEqual(fx.audits.map((a) => a.event), ["queue_sent"]);
  fx.now += 1_000;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
});

test("a failed rejection keeps sent", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = new Error("failed");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.doesNotMatch(logText(fx, "s1"), /"t":"unsent"/);
  assert.deepEqual(fx.audits.map((a) => a.event), ["queue_sent"]);
});

test("a thrown non-Error keeps sent", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = "boom";
  await createWorkerQueue(depsOf(fx)).tick();
  assert.doesNotMatch(logText(fx, "s1"), /"t":"unsent"/);
  assert.deepEqual(fx.audits.map((a) => a.event), ["queue_sent"]);
});

test("crash simulation: a NEW service on the same files and tree sends nothing", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = new Error("failed");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  fx.promptReject = undefined;
  fx.prompts.length = 0;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0); // the sent entry is not acked: never resent
});

test("not_found refusal -> unsent, audit queue_unsent, and the next tick sends again", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = new Error("not_found");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.match(logText(fx, "s1"), /"t":"unsent"/);
  assert.deepEqual(fx.audits.map((a) => a.event), ["queue_unsent"]);
  fx.promptReject = undefined;
  fx.now += 1_000;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 2);
});

test("blocked refusal -> unsent and retried", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = new Error("blocked");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.match(logText(fx, "s1"), /"t":"unsent"/);
  fx.promptReject = undefined;
  fx.now += 1_000;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 2);
});

test("bad_request refusal -> unsent and retried", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.promptReject = new Error("bad_request");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.match(logText(fx, "s1"), /"t":"unsent"/);
  fx.promptReject = undefined;
  fx.now += 1_000;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 2);
});

// ---------------------------------------------------------------- the recheck

test("the brief deleted before the tick: no prompt and NOTHING appended", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const before = logText(fx, "s1");
  rmSync(fx.projs["s1"]!.brief("a"));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(logText(fx, "s1"), before);
});

test("the brief replaced by a symlink: no prompt", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const real = join(fx.root, "elsewhere.md");
  writeFileSync(real, "x");
  rmSync(fx.projs["s1"]!.brief("a"));
  symlinkSync(real, fx.projs["s1"]!.brief("a"));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("the brief made world-writable: no prompt", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  chmodSync(fx.projs["s1"]!.brief("a"), 0o666);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a log add line whose dir differs: no prompt", async () => {
  const fx = mk();
  assert.equal(appendQueue(fx.qdir, "s1", { t: "add", id: "00000001", worker: "backend", brief: fx.projs["s1"]!.brief("a"), task: "a", dir: "/opt/other-project", by: "lead", ts: NOW0 }), "ok");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a state.json changed between two ticks: the NEW pane is prompted (fresh read)", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // delivers a to w1:p5
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
  assert.equal(appendQueue(fx.qdir, "s1", { t: "done", task: "a", worker: "backend", by: "worker", ts: fx.now }), "ok");
  // move the backend role to pane w1:p7 (terminal unchanged so the gen still matches)
  const state = JSON.parse(readFileSync(join(fx.projs["s1"]!.dir, ".herdr-team", "state.json"), "utf8")) as { roles: Record<string, { pane: string }> };
  state.roles.backend.pane = "w1:p7";
  writeFileSync(join(fx.projs["s1"]!.dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  add(fx, "s1", "b");
  fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p7", "backend", "term_b"), paneNode(fx, "w1:p5", "shell" as unknown as string, "term_b", { agent: undefined, agentName: undefined, gen: undefined })]));
  fx.now += 1_000;
  await q.tick();
  assert.equal(fx.prompts.length, 2);
  assert.equal(fx.prompts[1]!.pane, "w1:p7");
});

test("a renamed team (roles lacking backend): none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const state = JSON.parse(readFileSync(join(fx.projs["s1"]!.dir, ".herdr-team", "state.json"), "utf8")) as Record<string, unknown>;
  const roles = state.roles as Record<string, unknown>;
  delete roles.backend;
  writeFileSync(join(fx.projs["s1"]!.dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a task mismatch (the log says zzz for brief a.md): none", async () => {
  const fx = mk();
  assert.equal(appendQueue(fx.qdir, "s1", { t: "add", id: "00000001", worker: "backend", brief: fx.projs["s1"]!.brief("a"), task: "zzz", dir: fx.projs["s1"]!.dir, by: "lead", ts: NOW0 }), "ok");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

// ---------------------------------------------------------------- gates

test("container true: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.containers.add("s1");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("pausedSessions() undefined (= not known = paused): none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.paused = undefined;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("pausedSessions() containing s1: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.paused = new Set(["s1"]);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("the session not running: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.states.set("s1", "stopped");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("tree() undefined: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.trees.set("s1", undefined);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a gen mismatch: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", { gen: "deadbeef" })]));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("two panes named backend: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b"), paneNode(fx, "w1:p9", "backend", "term_b")]));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("status working: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", { status: "working" })]));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a queue dir that is a symlink: none", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const real = join(fx.root, "real-queue");
  mkdirSync(real);
  appendFileSync(join(real, "s1.jsonl"), logText(fx, "s1"));
  rmSync(fx.qdir, { recursive: true });
  symlinkSync(real, fx.qdir);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a queue log too large: skipped without a throw", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  appendFileSync(`${fx.qdir}/s1.jsonl`, " ".repeat(2_200_000));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a second session s2 is delivered independently even when tree('s1') throws", async () => {
  const fx = mk(["s1", "s2"]);
  add(fx, "s1", "a");
  add(fx, "s2", "a");
  fx.trees.set("s2", defaultTree(fx, "s2"));
  fx.treeThrows.add("s1");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.name, "s2");
});

// ---------------------------------------------------------------- audit + start/close

test("source check: the role match uses Object.hasOwn (mutant l is behaviorally equivalent: QUEUE_WORKERS names are never prototype keys)", () => {
  const src = readFileSync(new URL("./workerqueue.ts", import.meta.url), "utf8");
  assert.match(src, /Object\.hasOwn\(team\.roles, w\)/);
});

test("the queue_sent audit fields are exactly session, worker, task, result (no path, no text)", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.audits.length, 1);
  assert.equal(fx.audits[0]!.event, "queue_sent");
  assert.deepEqual(Object.keys(fx.audits[0]!.fields), ["session", "worker", "task", "result"]);
  assert.deepEqual(fx.audits[0]!.fields, { session: "s1", worker: "backend", task: "a", result: "ok" });
  assert.doesNotMatch(JSON.stringify(fx.audits[0]!.fields), /[/\\]/);
});

test("no prompt without the sent write succeeding (a full log: nothing written, nothing prompted)", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  // fill the log to exactly one sent-line short of the 2 MiB hard cap: the sent append must fail
  const target = 2 * 1024 * 1024;
  const size = logSize(fx, "s1");
  appendFileSync(`${fx.qdir}/s1.jsonl`, `${"x".repeat(target - 27 - size)}\n`);
  // [af2] without this the tick rotates the full log first and the write succeeds
  await createWorkerQueue(depsOf(fx, { rotate: () => ({ result: "below" }) })).tick();
  assert.equal(fx.prompts.length, 0);
  assert.doesNotMatch(logText(fx, "s1"), /"t":"sent"/);
});

test("start() runs a tick at once and then on the timer; stop() stops it", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx, { everyMs: 5 }));
  const stop = q.start();
  await until(() => fx.prompts.length >= 1);
  assert.equal(fx.prompts.length, 1);
  assert.equal(appendQueue(fx.qdir, "s1", { t: "done", task: "a", worker: "backend", by: "worker", ts: fx.now }), "ok");
  add(fx, "s1", "b");
  await until(() => fx.prompts.length >= 2); // the timer delivered the second entry
  assert.equal(fx.prompts.length, 2);
  stop();
  assert.equal(appendQueue(fx.qdir, "s1", { t: "done", task: "b", worker: "backend", by: "worker", ts: fx.now }), "ok");
  add(fx, "s1", "c");
  for (let i = 0; i < 10; i++) { await sleep(5); }
  assert.equal(fx.prompts.length, 2); // bounded absence window: no tick after stop
});

test("close() makes later tick() calls no-ops", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx));
  q.close();
  await q.tick();
  assert.equal(fx.prompts.length, 0);
});

// ---- [lc56-q5f] reviewer/secrev fixes ------------------------------------------------------

test("a hold frontend written during backend's prompt: frontend is NOT prompted and gets no sent line", async () => {
  const fx = mk();
  const bid = add(fx, "s1", "a", "backend");
  const fid = add(fx, "s1", "b", "frontend");
  fx.onPrompt = () => { if (fx.prompts.length === 1) appendQueue(fx.qdir, "s1", { t: "hold", worker: "frontend" }); };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p5"]);
  const lines = logText(fx, "s1").split("\n");
  assert.ok(lines.some((l) => l.includes('"t":"sent"') && l.includes(bid)), "backend sent");
  assert.ok(!lines.some((l) => l.includes('"t":"sent"') && l.includes(fid)), "frontend never sent");
});

test("a drop of frontend's entry written during backend's prompt: frontend is not delivered", async () => {
  const fx = mk();
  add(fx, "s1", "a", "backend");
  const fid = add(fx, "s1", "b", "frontend");
  fx.onPrompt = () => { if (fx.prompts.length === 1) appendQueue(fx.qdir, "s1", { t: "drop", id: fid }); };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p5"]);
  assert.ok(!logText(fx, "s1").split("\n").some((l) => l.includes('"t":"sent"') && l.includes(fid)));
});

test("pausedSessions switching to contain the session during backend's prompt: frontend is not delivered", async () => {
  const fx = mk();
  add(fx, "s1", "a", "backend");
  const fid = add(fx, "s1", "b", "frontend");
  fx.onPrompt = () => { if (fx.prompts.length === 1) fx.paused = new Set(["s1"]); };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p5"]);
  assert.ok(!logText(fx, "s1").split("\n").some((l) => l.includes('"t":"sent"') && l.includes(fid)));
});

test("close() during backend's prompt: frontend is not delivered", async () => {
  const fx = mk();
  add(fx, "s1", "a", "backend");
  const fid = add(fx, "s1", "b", "frontend");
  const q = createWorkerQueue(depsOf(fx));
  fx.onPrompt = () => { if (fx.prompts.length === 1) q.close(); };
  await q.tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p5"]);
  assert.ok(!logText(fx, "s1").split("\n").some((l) => l.includes('"t":"sent"') && l.includes(fid)));
});

test("the happy path: backend and frontend both queued and free get TWO prompts with the right panes and goTexts", async () => {
  const fx = mk();
  add(fx, "s1", "a", "backend");
  add(fx, "s1", "b", "frontend");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p5", "w1:p6"]);
  assert.equal(fx.prompts[0]!.text, goText({ task: "a", brief: fx.projs["s1"]!.brief("a"), prefix: "team" }));
  assert.equal(fx.prompts[1]!.text, goText({ task: "b", brief: fx.projs["s1"]!.brief("b"), prefix: "team" }));
});

test("FOUR overlapping tick calls (the last while the QUEUED tick runs): never two ticks at once", async () => {
  const fx = mk(["s1", "s2"]);
  fx.trees.set("s2", defaultTree(fx, "s2"));
  add(fx, "s1", "a");
  add(fx, "s2", "a");
  // s2's FIRST tree read (tick 1) reports busy, every later read (tick 2+) reports idle: only tick 2 may deliver it
  const busy = { ...defaultTree(fx, "s2"), panes: { ...defaultTree(fx, "s2").panes, "w1:p5": { ...paneNode(fx, "w1:p5", "backend", "term_b"), status: "working" as const } } };
  const reads = new Map<string, number>();
  const hub = hubOf(fx);
  const innerTree = hub.tree.bind(hub);
  hub.tree = (name: string) => {
    const n = (reads.get(name) ?? 0) + 1;
    reads.set(name, n);
    return name === "s2" && n === 1 ? busy : innerTree(name);
  };
  let r1!: () => void;
  let r2!: () => void;
  fx.promptHold = new Promise<void>((r) => { r1 = r; });
  const q = createWorkerQueue(depsOf(fx, { hub }));
  const c1 = q.tick(); // tick 1 runs, delivers s1, holds at the prompt
  await until(() => fx.prompts.length >= 1);
  const c2 = q.tick(); // queues tick 2
  const c3 = q.tick(); // joins tick 2
  fx.promptHold = new Promise<void>((r) => { r2 = r; }); // tick 2's prompt (s2) holds on the new promise
  r1(); // tick 1 finishes (s2 is busy in ITS tree read), then the queued tick 2 runs and delivers s2
  await until(() => fx.prompts.length >= 2); // tick 2 is now suspended at s2's prompt
  const c4 = q.tick(); // arrives while the QUEUED tick (tick 2) is running: must wait for it, never run concurrent
  r2();
  await Promise.all([c1, c2, c3, c4]);
  assert.equal(fx.prompts.length, 2);
  assert.equal(fx.treeDuringPrompt, false); // no tick ever ran while another tick's prompt was in flight
});

test("start() twice does not start a second loop", async () => {
  const fx = mk();
  const q = createWorkerQueue(depsOf(fx, { everyMs: 60_000 })); // the timer never fires during the test
  const stop1 = q.start();
  await until(() => fx.treeCalls >= 1);
  const n = fx.treeCalls;
  const stop2 = q.start(); // must return a stop for the SAME loop, not tick again
  await sleep(20);
  assert.equal(fx.treeCalls, n);
  stop1();
  stop2();
  q.close();
});

test("70 stopped-session logs sorting before s1 do not stop s1 from being delivered", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  for (let i = 1; i <= 70; i++) writeFileSync(`${fx.qdir}/a${String(i).padStart(2, "0")}.jsonl`, "\n");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
});

test("a running session without a log file costs nothing and delivers nothing", async () => {
  const fx = mk();
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("an audit that throws after a SUCCESSFUL prompt writes NO unsent", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx, { audit: (event: string) => { if (event === "queue_sent") throw new Error("not_found"); } }));
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.doesNotMatch(logText(fx, "s1"), /"t":"unsent"/);
});

test("result is unconfirmed / failed for the matching rejections", async () => {
  for (const [code, result] of [["unconfirmed", "unconfirmed"], ["failed", "failed"]] as const) {
    const fx = mk();
    add(fx, "s1", "a");
    fx.promptReject = new Error(code);
    await createWorkerQueue(depsOf(fx)).tick();
    assert.deepEqual(fx.audits[0]!.fields, { session: "s1", worker: "backend", task: "a", result });
  }
});

test("a deleted brief audits queue_skipped ONCE over three ticks, with fixed field names", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  rmSync(fx.projs["s1"]!.brief("a"));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  await q.tick();
  await q.tick();
  assert.equal(fx.audits.length, 1);
  assert.equal(fx.audits[0]!.event, "queue_skipped");
  assert.deepEqual(Object.keys(fx.audits[0]!.fields), ["session", "worker", "task", "reason"]);
  assert.deepEqual(fx.audits[0]!.fields, { session: "s1", worker: "backend", task: "a", reason: "brief" });
});

test("a new head after the first is dropped gets its own queue_skipped", async () => {
  const fx = mk();
  const idA = add(fx, "s1", "a");
  add(fx, "s1", "b");
  rmSync(fx.projs["s1"]!.brief("a"));
  rmSync(fx.projs["s1"]!.brief("b"));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.audits.length, 1);
  assert.equal(appendQueue(fx.qdir, "s1", { t: "drop", id: idA }), "ok");
  await q.tick();
  assert.equal(fx.audits.length, 2);
  assert.deepEqual(fx.audits.map((a) => (a.fields as { task: string }).task), ["a", "b"]);
});

test("a broken state.json audits queue_skipped with reason team", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  writeFileSync(join(fx.projs["s1"]!.dir, ".herdr-team", "state.json"), "garbage", { mode: 0o600 });
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.audits[0]!.fields, { session: "s1", worker: "backend", task: "a", reason: "team" });
});

test("a recorded pane with a matching gen but another agentName: no prompt; agent !== pi: no prompt", async () => {
  for (const over of [{ agentName: "frontend" }, { agent: "claude" }]) {
    const fx = mk();
    add(fx, "s1", "a");
    fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", over)]));
    await createWorkerQueue(depsOf(fx)).tick();
    assert.equal(fx.prompts.length, 0, JSON.stringify(over));
  }
  // the facts count can still be 1 via a SECOND pane carrying the name: the recorded pane itself must match
  for (const over of [{ agentName: "frontend" }, { agent: "claude" }]) {
    const fx = mk();
    add(fx, "s1", "a");
    fx.trees.set("s1", treeWith(fx, [paneNode(fx, "w1:p5", "backend", "term_b", over), paneNode(fx, "w1:p9", "backend", "term_b")]));
    await createWorkerQueue(depsOf(fx)).tick();
    assert.equal(fx.prompts.length, 0, JSON.stringify(over));
  }
});

test("close() during session 1's slow prompt: session 2 is not delivered", async () => {
  const fx = mk(["s1", "s2"]);
  add(fx, "s1", "a");
  add(fx, "s2", "a");
  fx.trees.set("s2", defaultTree(fx, "s2"));
  const q = createWorkerQueue(depsOf(fx));
  fx.onPrompt = () => { if (fx.prompts.length === 1) q.close(); };
  await q.tick();
  assert.deepEqual(fx.prompts.map((p) => p.name), ["s1"]);
});

test("a hand-written sent line (crash without a prompt): a new service sends nothing", async () => {
  const fx = mk();
  const id = add(fx, "s1", "a");
  assert.equal(appendQueue(fx.qdir, "s1", { t: "sent", id, ts: fx.now }), "ok");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("a too-large s1 log does not stop s2 from delivering in the same tick", async () => {
  const fx = mk(["s1", "s2"]);
  add(fx, "s1", "a");
  add(fx, "s2", "a");
  fx.trees.set("s2", defaultTree(fx, "s2"));
  appendFileSync(`${fx.qdir}/s1.jsonl`, " ".repeat(2_200_000));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.prompts.map((p) => p.name), ["s2"]);
});

// [lc94-r10fix] P2-7 / N2: ticks stay non-blocking on removal and re-check the removal pause inside the hub prompt.
test("[lc94-r10fix P2-7] tick does not await a hanging settleLeaving", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  let calls = 0;
  const q = createWorkerQueue(depsOf(fx, {
    settleLeaving: () => { calls++; return new Promise<void>(() => {}); },
  }));
  const returned = await Promise.race([
    q.tick().then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 200)),
  ]);
  assert.equal(returned, true, "tick returned although settleLeaving never resolves");
  assert.equal(calls, 1);
  assert.equal(fx.prompts.length, 1);
});

test("[lc94-r10fix N2] a pause starting during the hub screen read refuses the delivery as busy and keeps the brief open", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  let calls = 0;
  const hub = hubOf(fx);
  const pausing = depsOf(fx, {
    paused: () => { calls++; return calls >= 2; },
    hub: {
      ...hub,
      prompt: async (_name, _pane, _instance, _gen, text, opts) => {
        if (opts?.paused?.() === true) throw new Error("busy");
        fx.prompts.push({ name: "s1", pane: "w1:p5", instance: "I1", gen: "", text });
      },
    },
  });
  await createWorkerQueue(pausing).tick();
  assert.equal(fx.prompts.length, 0, "nothing was typed while paused");
  assert.equal(logText(fx, "s1").includes('"t":"unsent"'), true, "the sent line was rolled back");
  await createWorkerQueue(depsOf(fx, { paused: () => false })).tick();
  assert.equal(fx.prompts.length, 1, "the brief is delivered on a later tick");
});
