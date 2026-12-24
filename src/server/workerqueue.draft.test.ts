// [lc94-b29a] Package A: the worker queue never sends into a terminal holding unsent text/dialog,
// reads the screen before the write-ahead, tracks waiting reasons for the queue view, and still
// lets the lead notice through while a worker brief waits. Fake hub, fake clock, temp dirs only.
import { tmpDir } from "./testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { createNoticeState } from "./noticestate.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW = 1_766_000_000_000;
const E = "──────────";
const EMPTY = `${E}\n\n${E}`;
const DRAFT = `${E}\nhello world\n${E}`;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const mk = () => {
  const root = tmpDir("wq-draft-");
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b", "c"]) writeFileSync(join(proj, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o600 });
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } },
  }), { mode: 0o600 });
  const fx = {
    root, qdir, proj, now: NOW, ns: createNoticeState(),
    prompts: [] as { name: string; pane: string; instance: string; gen: string; text: string }[],
    promptOpts: [] as ({ requireEmpty?: boolean } | undefined)[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    screens: [] as string[],
    screenFn: async (_pane: string): Promise<string> => EMPTY,
    onScreen: undefined as ((pane: string) => void | Promise<void>) | undefined,
    promptReject: undefined as unknown,
    leadDraft: false,
    treeOf: undefined as ((name: string) => SessionTree | undefined) | undefined,
  };
  return fx;
};
type Fx = ReturnType<typeof mk>;

const paneNode = (fx: Fx, id: string, agentName: string, terminal: string): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
  status: "idle", gen: paneGen(terminal), since: fx.now - 120_000, cwd: "/x", title: id,
});

const buildTree = (fx: Fx, name: string): SessionTree => ({
  name, instance: "I1", workspaces: [],
  panes: Object.fromEntries([
    paneNode(fx, "w1:p1", "lead", "term_lead"),
    paneNode(fx, "w1:p5", "backend", "term_b"),
    paneNode(fx, "w1:p6", "frontend", "term_f"),
  ].map((p) => [p.paneId, p])),
});

const depsOf = (fx: Fx): WorkerQueueDeps => {
  const hub: QueueHub = {
    sessions: () => [{ name: "s1", state: "running" }],
    tree: (name) => (fx.treeOf !== undefined ? fx.treeOf(name) : name === "s1" ? buildTree(fx, name) : undefined),
    screen: async (_name, pane) => {
      fx.screens.push(pane);
      if (fx.onScreen !== undefined) await fx.onScreen(pane);
      if (pane === "w1:p1" && fx.leadDraft) return DRAFT;
      return fx.screenFn(pane);
    },
    prompt: async (name, pane, instance, gen, text, opts) => {
      fx.prompts.push({ name, pane, instance, gen, text });
      fx.promptOpts.push(opts);
      if (fx.promptReject !== undefined) throw fx.promptReject;
    },
  };
  return {
    dir: fx.qdir, hub, now: () => fx.now, noticeState: fx.ns,
    isContainer: () => false, pausedSessions: () => new Set<string>(),
    audit: (event, fields) => fx.audits.push({ event, fields }),
    inputLog: { at: () => -Infinity },
    uid: process.getuid?.(),
  };
};

const add = (fx: Fx, worker: string, task: string): string => {
  const r = addEntry({ dir: fx.qdir, session: "s1", worker, briefPath: join(fx.proj, ".herdr-team", "briefs", `${task}.md`), pane: "w1:p1", by: "lead", now: fx.now });
  if (!r.ok) throw new Error(r.why);
  return r.id;
};
const sent = (fx: Fx, id: string): void => { assert.equal(appendQueue(fx.qdir, "s1", { t: "sent", id, ts: fx.now }), "ok"); };
const logText = (fx: Fx): string => readFileSync(join(fx.qdir, "s1.jsonl"), "utf8");

test("queue: a draft waits for 100 ticks with byte-identical log and no audit; cleared -> delivered next tick once", async () => {
  const fx = mk();
  add(fx, "backend", "a");
  fx.screenFn = async () => DRAFT;
  const before = readFileSync(join(fx.qdir, "s1.jsonl"));
  const q = createWorkerQueue(depsOf(fx));
  for (let i = 0; i < 100; i++) await q.tick();
  assert.deepEqual(readFileSync(join(fx.qdir, "s1.jsonl")), before, "waiting writes nothing to the log");
  assert.equal(fx.prompts.length, 0);
  assert.deepEqual(fx.audits, [], "no audit line for waiting");
  assert.equal(q.waitingOf("s1", "backend"), "draft");
  fx.screenFn = async () => EMPTY;
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
  assert.deepEqual(fx.promptOpts, [{ requireEmpty: true }], "queue delivery asks for positive empty at the last step");
  assert.deepEqual(fx.audits, [{ event: "queue_sent", fields: { session: "s1", worker: "backend", task: "a", result: "ok" } }]);
  assert.equal(q.waitingOf("s1", "backend"), undefined);
  await q.tick();
  assert.equal(fx.prompts.length, 1, "sent but unacked: never sent twice");
  q.close();
});

test("queue: none, a dialog without rules, and a screen error wait with the right reason", async () => {
  for (const [label, text, why] of [
    ["none", "conversation line\n", "no_editor"],
    ["dialog", "conversation\nEsc to cancel\n", "draft"],
    ["draft", DRAFT, "draft"],
  ] as const) {
    const fx = mk();
    add(fx, "backend", "a");
    fx.screenFn = async () => text;
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    assert.equal(fx.prompts.length, 0, `${label}: no prompt`);
    assert.equal(q.waitingOf("s1", "backend"), why, `${label}: why`);
    assert.deepEqual(fx.audits, [], `${label}: no audit`);
    fx.screenFn = async () => EMPTY;
    await q.tick();
    assert.equal(fx.prompts.length, 1, `${label}: delivered after clearing`);
    assert.equal(q.waitingOf("s1", "backend"), undefined, `${label}: cleared`);
    q.close();
  }
  const fx = mk();
  add(fx, "backend", "a");
  fx.screenFn = async () => { throw new Error("failed"); };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(q.waitingOf("s1", "backend"), "no_editor");
  assert.deepEqual(fx.audits, []);
  q.close();
});

test("queue: an empty editor wins over a dialog hint in the footer and still delivers", async () => {
  const fx = mk();
  add(fx, "backend", "a");
  fx.screenFn = async () => `${EMPTY}\nEsc to cancel\n`;
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
  assert.equal(q.waitingOf("s1", "backend"), undefined);
  q.close();
});

test("queue: another worker still gets its brief while one waits", async () => {
  const fx = mk();
  add(fx, "backend", "a");
  add(fx, "frontend", "c");
  fx.screenFn = async (pane) => (pane === "w1:p5" ? DRAFT : EMPTY);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.deepEqual(fx.prompts.map((p) => p.pane), ["w1:p6"]);
  assert.equal(q.waitingOf("s1", "backend"), "draft");
  assert.equal(q.waitingOf("s1", "frontend"), undefined);
  q.close();
});

test("queue: a hold or drop written during the screen read is honoured (no sent, no prompt)", async () => {
  {
    const fx = mk();
    add(fx, "backend", "a");
    fx.onScreen = async (pane) => { if (pane === "w1:p5") assert.equal(appendQueue(fx.qdir, "s1", { t: "hold", worker: "backend" }), "ok"); };
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    assert.equal(fx.prompts.length, 0);
    assert.ok(!logText(fx).includes('"t":"sent"'), "hold honoured before the write-ahead");
    assert.deepEqual(fx.audits, []);
    q.close();
  }
  {
    const fx = mk();
    const id = add(fx, "backend", "a");
    fx.onScreen = async (pane) => { if (pane === "w1:p5") assert.equal(appendQueue(fx.qdir, "s1", { t: "drop", id }), "ok"); };
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    assert.equal(fx.prompts.length, 0);
    assert.ok(!logText(fx).includes('"t":"sent"'), "drop honoured before the write-ahead");
    assert.deepEqual(fx.audits, []);
    q.close();
  }
});

test("queue: a draft that appears after the pre-check logs sent + unsent once and no queue_sent", async () => {
  const fx = mk();
  add(fx, "backend", "a");
  fx.promptReject = new Error("draft");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.deepEqual(fx.promptOpts, [{ requireEmpty: true }], "the last-step prompt itself carries requireEmpty");
  const lines = logText(fx).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.t).filter((t) => t === "sent" || t === "unsent"), ["sent", "unsent"]);
  assert.deepEqual(fx.audits.map((a) => a.event), ["queue_unsent"]);
  assert.equal(q.waitingOf("s1", "backend"), undefined);
  q.close();
});

test("queue: the lead notice still goes out while a brief waits (deliveries.length is not the gate)", async () => {
  const fx = mk();
  fx.treeOf = (name) => {
    const t = name === "s1" ? buildTree(fx, name) : undefined;
    if (t !== undefined) t.panes["w1:p5"]!.since = fx.now - 700_000; // backend idle > 10 min
    return t;
  };
  const stuckId = add(fx, "backend", "a");
  sent(fx, stuckId); // unacked and idle > 10 min -> stuck notice
  add(fx, "frontend", "c");
  fx.screenFn = async (pane) => (pane === "w1:p6" ? DRAFT : EMPTY);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(q.waitingOf("s1", "frontend"), "draft");
  assert.equal(fx.prompts.some((p) => p.pane === "w1:p6"), false, "frontend brief waits");
  const noticeIndex = fx.prompts.findIndex((p) => p.pane === "w1:p1");
  assert.ok(noticeIndex >= 0 && fx.prompts[noticeIndex]!.text.startsWith("[queue] backend: no done for a"), "lead notice sent");
  assert.deepEqual(fx.promptOpts[noticeIndex], { requireEmpty: true }, "lead notice carries requireEmpty");
  q.close();
});

test("queue: a worker waiting for its head gets the blocked notice after 2 min", async () => {
  const fx = mk();
  add(fx, "backend", "a");
  fx.screenFn = async (pane) => (pane === "w1:p5" ? DRAFT : EMPTY);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // this tick records the waiting entry
  assert.equal(q.waitingOf("s1", "backend"), "draft");
  assert.equal(fx.prompts.length, 0, "waiting first tick is not yet 2 min");
  await q.tick(); // first blocked tick starts the 2 min clock
  assert.equal(fx.prompts.length, 0);
  fx.now += 120_000;
  await q.tick();
  assert.equal(q.waitingOf("s1", "backend"), "draft");
  const notice = fx.prompts.find((p) => p.pane === "w1:p1");
  assert.ok(notice !== undefined && notice.text.includes("backend: next brief cannot be delivered"), "blocked notice after 2 min");
  assert.deepEqual(fx.promptOpts[fx.prompts.indexOf(notice)], { requireEmpty: true }, "blocked notice carries requireEmpty");
  q.close();
});

test("[lc94-r5fix P2] a waiting worker that becomes busy drops waiting and gets no stale blocked notice", async () => {
  const fx = mk();
  add(fx, "backend", "a");
  fx.screenFn = async (pane) => (pane === "w1:p5" ? DRAFT : EMPTY);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(q.waitingOf("s1", "backend"), "draft");
  // the worker starts a turn for 3 minutes: it is not a delivery candidate, so its stale waiting entry clears
  fx.treeOf = (name) => {
    const t = name === "s1" ? buildTree(fx, name) : undefined;
    if (t !== undefined) t.panes["w1:p5"]!.status = "working";
    return t;
  };
  fx.now += 180_000;
  await q.tick();
  assert.equal(q.waitingOf("s1", "backend"), undefined, "waiting cleared while busy");
  assert.equal(fx.prompts.length, 0, "no false cannot-be-delivered notice");
  fx.now += 120_000;
  await q.tick();
  assert.equal(q.waitingOf("s1", "backend"), undefined);
  assert.equal(fx.prompts.length, 0, "still no notice after another 2 min");
  q.close();
});

test("queue: a lead pane with a draft gets no notice and no gap set", async () => {
  const fx = mk();
  const id = add(fx, "backend", "a");
  sent(fx, id);
  fx.leadDraft = true;
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.ns.lastAttempt("s1"), undefined, "not an attempt");
  assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), false);
  assert.deepEqual(fx.audits, []);
  q.close();
});
