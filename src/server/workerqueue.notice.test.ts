// lc58 N3a2: the lead notice part A (facts, clocks, listed bookkeeping, shared firstSeen). Nothing is sent yet.
// Every queue entry is created with the REAL addEntry/appendQueue; the hub is a fake; `now` is a number.
import { tmpDir } from "./testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { createNoticeState } from "./noticestate.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW0 = 1_765_950_000_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

/** A fake project: briefs a/b/c.md + a valid state.json (lead w1:p1, backend w1:p5 ...). `backendPane` moves the backend role. */
const mkProj = (root: string, session: string, tag = "", backendPane = "w1:p5") => {
  const dir = join(root, `proj-${session}${tag}`);
  mkdirSync(join(dir, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b", "c"]) writeFileSync(join(dir, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o664 });
  const state = {
    session, dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: {
      backend: { pane: backendPane, terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" },
      tests: { pane: "w1:p7", terminal: "term_t" }, debugger: { pane: "w1:p8", terminal: "term_d" },
    },
  };
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  return { dir, brief: (task: string) => join(dir, ".herdr-team", "briefs", `${task}.md`), state: join(dir, ".herdr-team", "state.json") };
};

const mk = (sessions: string[] = ["s1"]) => {
  const root = tmpDir("wq-notice-");
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  return {
    root, qdir, now: NOW0, ns: createNoticeState(),
    projs: Object.fromEntries(sessions.map((s) => [s, mkProj(root, s)])) as Record<string, ReturnType<typeof mkProj>>,
    prompts: [] as { name: string; pane: string; text: string }[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    states: new Map<string, string>(sessions.map((s) => [s, "running"])),
    trees: new Map<string, SessionTree | undefined>(),
    containers: new Set<string>(),
    onPrompt: undefined as (() => void) | undefined,
    paused: new Set<string>() as Set<string> | undefined,
  };
};
type Fx = ReturnType<typeof mk>;

const pane = (fx: Fx, id: string, agentName: string, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
  status: "idle", gen: paneGen(terminal), since: fx.now - 120_000, cwd: "/x", title: id, ...over,
});
const treeOf = (fx: Fx, panes: PaneNode[], name = "s1"): SessionTree => ({
  name, instance: "I1", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])),
});
const healthy = (fx: Fx, name = "s1", over: Partial<PaneNode> = {}): SessionTree =>
  treeOf(fx, [pane(fx, "w1:p5", "backend", "term_b", over), pane(fx, "w1:p1", "lead", "term_lead", over)], name);

const depsOf = (fx: Fx, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => {
  const hub: QueueHub = {
    sessions: () => [...fx.states].map(([name, state]) => ({ name, state })),
    tree: (name: string) => (fx.trees.has(name) ? fx.trees.get(name) : healthy(fx, name)),
    screen: async () => "──────────\n\n──────────",
    prompt: async (name, p, _instance, _gen, text) => { fx.prompts.push({ name, pane: p, text }); fx.onPrompt?.(); },
  };
  return {
    dir: fx.qdir, hub, now: () => fx.now, noticeState: fx.ns,
    isContainer: (s: string) => fx.containers.has(s), pausedSessions: () => fx.paused,
    audit: (event, fields) => fx.audits.push({ event, fields }), ...over,
  };
};

const add = (fx: Fx, session: string, task: string, worker = "backend"): string => {
  const r = addEntry({ dir: fx.qdir, session, worker, briefPath: fx.projs[session]!.brief(task), pane: "w1:p1", by: "lead", now: fx.now });
  if (!r.ok) throw new Error(r.why);
  return r.id;
};
const ok = (r: string): void => assert.equal(r, "ok");
const sent = (fx: Fx, session: string, id: string): void => ok(appendQueue(fx.qdir, session, { t: "sent", id, ts: fx.now }));
const done = (fx: Fx, session: string, task: string, worker = "backend"): void =>
  ok(appendQueue(fx.qdir, session, { t: "done", task, worker, by: "worker", ts: fx.now }));
/** an entry that was fed and acked, written directly (no delivery) */
const fed = (fx: Fx, session: string, task: string): string => { const id = add(fx, session, task); sent(fx, session, id); done(fx, session, task); return id; };
const sentKey = (id: string): string => `backend|sent:${id}`;

// ---------------------------------------------------------------- seeding

test("seed: a done last-sent worker with no open entry is listed on the FIRST tick although the tree has no since, and stays so", async () => {
  const fx = mk();
  const id = fed(fx, "s1", "a");
  fx.trees.set("s1", healthy(fx, "s1", { since: undefined }));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.ns.isListed("s1", sentKey(id)), true);
  fx.now += 180_000;
  await q.tick();
  assert.equal(fx.ns.isListed("s1", sentKey(id)), true);
  assert.equal(fx.prompts.length, 0); // nothing is sent
});

test("seed: an unacked last sent entry is NOT seeded", async () => {
  const fx = mk();
  const id = add(fx, "s1", "a");
  sent(fx, "s1", id);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.ns.isListed("s1", sentKey(id)), false);
});

test("seed: a done last sent with an OPEN entry behind it is not seeded", async () => {
  const fx = mk();
  const id = fed(fx, "s1", "a");
  add(fx, "s1", "b");
  fx.trees.set("s1", healthy(fx, "s1", { status: "working" })); // not deliverable: the notice step alone decides
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.ns.isListed("s1", sentKey(id)), false);
});

test("seed: a second session seeds on its OWN first tick, not before", async () => {
  const fx = mk(["s1", "s2"]);
  const i1 = fed(fx, "s1", "a");
  const i2 = fed(fx, "s2", "a");
  fx.states.set("s2", "stopped");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.ns.isListed("s1", sentKey(i1)), true);
  assert.equal(fx.ns.isListed("s2", sentKey(i2)), false);
  fx.states.set("s2", "running");
  await q.tick();
  assert.equal(fx.ns.isListed("s2", sentKey(i2)), true);
});

test("seed: a session with no queued worker is marked seeded (an empty first seed), so a later done is a new episode", async () => {
  const fx = mk();
  await createWorkerQueue(depsOf(fx)).tick(); // empty log
  assert.equal(fx.ns.seed("s1", ["x"]), false);
});

// ---------------------------------------------------------------- forget

test("forget: a down key is forgotten when the pane is healthy on a successful tick", async () => {
  const fx = mk();
  fed(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.ns.list("s1", ["backend|down"]);
  await q.tick();
  assert.equal(fx.ns.isListed("s1", "backend|down"), false);
});

test("forget: a down key stays while the worker is still absent with work", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  fx.trees.set("s1", treeOf(fx, [pane(fx, "w1:p1", "lead", "term_lead")])); // no backend pane
  fx.ns.list("s1", ["backend|down"]);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.ns.isListed("s1", "backend|down"), true);
});

test("forget: a blocked key stays for its head, goes when the recheck passes again and when the head changes", async () => {
  const fx = mk();
  const a = add(fx, "s1", "a");
  const b = add(fx, "s1", "b");
  const q = createWorkerQueue(depsOf(fx));
  fx.trees.set("s1", healthy(fx, "s1", { status: "working" })); // keep the delivery out of the way
  rmSync(fx.projs["s1"]!.brief("a"));
  await q.tick();
  fx.ns.list("s1", [`backend|blocked:${a}`]);
  await q.tick();
  assert.equal(fx.ns.isListed("s1", `backend|blocked:${a}`), true);
  ok(appendQueue(fx.qdir, "s1", { t: "drop", id: a })); // the head is now b, whose brief is fine
  await q.tick();
  assert.equal(fx.ns.isListed("s1", `backend|blocked:${a}`), false);
  fx.ns.list("s1", [`backend|blocked:${b}`]); // b is not blocked: forgotten
  await q.tick();
  assert.equal(fx.ns.isListed("s1", `backend|blocked:${b}`), false);
});

test("forget: the sent key survives working/idle flaps and goes only when the last sent id changes", async () => {
  const fx = mk();
  const id = fed(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  for (const status of ["working", "idle", "working", "idle"] as const) {
    fx.trees.set("s1", healthy(fx, "s1", { status }));
    fx.now += 1000;
    await q.tick();
    assert.equal(fx.ns.isListed("s1", sentKey(id)), true, status);
  }
  const b = add(fx, "s1", "b");
  fx.trees.set("s1", healthy(fx, "s1"));
  await q.tick(); // delivers b: the last sent id is now b (unacked)
  assert.equal(fx.prompts.length, 1);
  await q.tick();
  assert.equal(fx.ns.isListed("s1", sentKey(id)), false);
  assert.ok(b !== id);
});

test("the facts are built BEFORE the delivery awaits (a clock started in a tick uses the tick's start time)", async () => {
  const fx = mk();
  add(fx, "s1", "a"); // backend: delivered first, the prompt takes 5 s on the fake clock
  add(fx, "s1", "b", "frontend"); // frontend: no pane, its absent clock starts in the same tick
  fx.trees.set("s1", treeOf(fx, [pane(fx, "w1:p5", "backend", "term_b"), pane(fx, "w1:p1", "lead", "term_lead")]));
  fx.onPrompt = () => { fx.now += 5000; };
  const t0 = fx.now;
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.ns.absent("s1", "frontend", true, t0 + 20_000), 20_000);
});

test("forget: a worker role missing from state.json keeps its sent key", async () => {
  const fx = mk();
  const id = fed(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  writeFileSync(fx.projs["s1"]!.state, JSON.stringify({
    session: "s1", dir: fx.projs["s1"]!.dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { frontend: { pane: "w1:p6", terminal: "term_f" } },
  }), { mode: 0o600 });
  await q.tick();
  assert.equal(fx.ns.isListed("s1", sentKey(id)), true);
});

/** each way a tick is NOT successfully evaluated: forgets nothing, seeds nothing, starts no clock */
const failures: [string, (fx: Fx) => void][] = [
  ["tree undefined", (fx) => { fx.trees.set("s1", undefined); }],
  ["queue log unreadable", (fx) => { rmSync(`${fx.qdir}/s1.jsonl`); mkdirSync(`${fx.qdir}/s1.jsonl`); }],
  ["team unreadable", (fx) => { writeFileSync(fx.projs["s1"]!.state, "garbage", { mode: 0o600 }); }],
  ["paused", (fx) => { fx.paused = new Set(["s1"]); }],
  ["budget state unknown", (fx) => { fx.paused = undefined; }],
  ["container", (fx) => { fx.containers.add("s1"); }],
  ["not running", (fx) => { fx.states.set("s1", "stopped"); }],
];
for (const [name, breakIt] of failures) {
  test(`failed tick (${name}): forgets nothing`, async () => {
    const fx = mk();
    const id = fed(fx, "s1", "a");
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    fx.ns.list("s1", ["backend|down", "backend|blocked:zz"]);
    breakIt(fx);
    fx.now += 5000;
    await q.tick();
    assert.deepEqual(["backend|down", "backend|blocked:zz", sentKey(id)].map((k) => fx.ns.isListed("s1", k)), [true, true, true]);
  });
  test(`failed first tick (${name}): seeds nothing and starts no clock`, async () => {
    const fx = mk();
    add(fx, "s1", "a");
    breakIt(fx);
    fx.trees.set("s1", fx.trees.has("s1") ? fx.trees.get("s1") : treeOf(fx, [pane(fx, "w1:p1", "lead", "term_lead")]));
    await createWorkerQueue(depsOf(fx)).tick();
    assert.equal(fx.ns.seed("s1", []), true); // not seeded before
    assert.equal(fx.ns.absent("s1", "backend", true, fx.now), 0); // no clock was started earlier
  });
}

// ---------------------------------------------------------------- clocks

test("absent clock: an open entry without a pane counts the ms between ticks; a healthy pane clears it", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const q = createWorkerQueue(depsOf(fx));
  fx.trees.set("s1", treeOf(fx, [pane(fx, "w1:p1", "lead", "term_lead")]));
  await q.tick();
  fx.now += 60_000;
  await q.tick();
  assert.equal(fx.ns.absent("s1", "backend", true, fx.now), 60_000);
  fx.trees.set("s1", healthy(fx));
  fx.prompts.length = 0;
  await q.tick(); // delivered; the pane is healthy
  assert.equal(fx.ns.absent("s1", "backend", true, fx.now + 5000), 0);
});

test("absent clock: an unacked sent entry counts like an open one; a done one does not", async () => {
  const fx = mk();
  const id = add(fx, "s1", "a");
  sent(fx, "s1", id);
  fx.trees.set("s1", treeOf(fx, [pane(fx, "w1:p1", "lead", "term_lead")]));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.now += 30_000;
  await q.tick();
  assert.equal(fx.ns.absent("s1", "backend", true, fx.now), 30_000);
  done(fx, "s1", "a");
  await q.tick();
  assert.equal(fx.ns.absent("s1", "backend", true, fx.now + 7000), 0);
});

test("blocked clock: counts from the first refused tick; a new head id restarts it", async () => {
  const fx = mk();
  const a = add(fx, "s1", "a");
  const b = add(fx, "s1", "b");
  rmSync(fx.projs["s1"]!.brief("a"));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.now += 60_000;
  await q.tick();
  assert.equal(fx.ns.blocked("s1", "backend", a, true, fx.now), 60_000);
  ok(appendQueue(fx.qdir, "s1", { t: "drop", id: a }));
  rmSync(fx.projs["s1"]!.brief("b"));
  fx.now += 30_000;
  await q.tick(); // head b: first refused tick
  assert.equal(fx.ns.blocked("s1", "backend", b, true, fx.now + 10_000), 10_000);
});

// ---------------------------------------------------------------- shared firstSeen and delivery

test("shared firstSeen: an idle worker pane seen without an entry is delivered one minute later, not restarted by the add", async () => {
  const fx = mk();
  fed(fx, "s1", "a"); // the team is known from the log
  fx.trees.set("s1", healthy(fx, "s1", { since: undefined }));
  const q = createWorkerQueue(depsOf(fx)); // a "restarted" service: no firstSeen yet
  await q.tick(); // t0: the pane is registered although nothing is open
  fx.now += 60_000;
  add(fx, "s1", "b");
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
});

test("shared firstSeen: the clock is not restarted every tick (59 999 ms is not enough, 60 000 is)", async () => {
  const fx = mk();
  fed(fx, "s1", "a");
  fx.trees.set("s1", healthy(fx, "s1", { since: undefined }));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.now += 30_000;
  await q.tick(); // the prune must keep the key
  fx.now += 29_999;
  add(fx, "s1", "b");
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  fx.now += 1;
  await q.tick();
  assert.equal(fx.prompts.length, 1);
});

test("delivery unchanged: a head that fails the recheck gets no prompt, one queue_skipped, and no throw", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  rmSync(fx.projs["s1"]!.brief("a"));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.audits.filter((a) => a.event === "queue_skipped").length, 1);
});

test("a throwing notice step does not stop a delivery in the same tick", async () => {
  const fx = mk();
  add(fx, "s1", "a");
  const t = treeOf(fx, [pane(fx, "w1:p5", "backend", "term_b")]);
  // asking for the LEAD pane throws; the delivery loop never asks for it (and the pane is not an own key)
  t.panes = new Proxy(t.panes, {
    getOwnPropertyDescriptor(target, k) {
      if (k === "w1:p1") throw new Error("boom");
      return Reflect.getOwnPropertyDescriptor(target, k);
    },
  });
  fx.trees.set("s1", t);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 1);
});

test("readTeam dir comes from the LATEST add entry", async () => {
  const fx = mk();
  const b = mkProj(fx.root, "s1", "-b", "w1:p9"); // a second project dir of the same session: backend lives on w1:p9
  fed(fx, "s1", "a");
  const r = addEntry({ dir: fx.qdir, session: "s1", worker: "backend", briefPath: b.brief("a"), pane: "w1:p1", by: "lead", now: fx.now });
  assert.ok(r.ok);
  fx.trees.set("s1", healthy(fx)); // only w1:p5 exists: the latest dir says p9, so the worker is absent
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.now += 40_000;
  await q.tick();
  assert.equal(fx.ns.absent("s1", "backend", true, fx.now), 40_000);
});

// ---------------------------------------------------------------- prune

test("prune: a vanished session loses its state, a not-running blip keeps it", async () => {
  const fx = mk(["s1", "s2"]);
  const i1 = fed(fx, "s1", "a");
  const i2 = fed(fx, "s2", "a");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.states.set("s1", "stopped"); // a blip: still reported by the hub
  fx.states.delete("s2"); // gone
  await q.tick();
  assert.equal(fx.ns.isListed("s1", sentKey(i1)), true);
  assert.equal(fx.ns.isListed("s2", sentKey(i2)), false);
});
