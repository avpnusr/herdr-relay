// lc58 N3b: the screen gate of the lead notice: dialog footers, fail-closed reads, the re-check after the await. Fake hub with a
// fake `screen`, fake input log, ONE fake clock. The real home and herdr are never touched.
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
const MIN = 60_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const PANES: Record<string, [string, string]> = {
  backend: ["w1:p5", "term_b"], frontend: ["w1:p6", "term_f"], tests: ["w1:p7", "term_t"], debugger: ["w1:p8", "term_d"],
};

/** A fake project: briefs a-d.md (+ `extra`) and a valid state.json (lead w1:p1). */
const mkProj = (root: string, session: string, extra: string[] = []) => {
  const dir = join(root, `proj-${session}`);
  mkdirSync(join(dir, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b", "c", "d", ...extra]) writeFileSync(join(dir, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o664 });
  const roles = Object.fromEntries(Object.entries(PANES).map(([w, [pane, terminal]]) => [w, { pane, terminal }]));
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({ session, dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  return { dir, brief: (task: string) => join(dir, ".herdr-team", "briefs", `${task}.md`) };
};

/** ONE fake clock (`now`) serves the service AND the fake input log. */
const mk = (sessions: string[] = ["s1"], extra: string[] = []) => {
  const root = tmpDir("wq-nsend-");
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  return {
    root, qdir, now: NOW0, ns: createNoticeState(),
    projs: Object.fromEntries(sessions.map((s) => [s, mkProj(root, s, extra)])) as Record<string, ReturnType<typeof mkProj>>,
    prompts: [] as { name: string; pane: string; instance: string; gen: string; text: string }[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    states: new Map<string, string>(sessions.map((s) => [s, "running"])),
    trees: new Map<string, SessionTree | undefined>(), // an explicit entry (even undefined) wins over the built tree
    containers: new Set<string>(),
    paused: new Set<string>() as Set<string> | undefined,
    inputs: new Map<string, number>(),
    inputLog: true,
    instance: "I1",
    leadOver: {} as Partial<PaneNode>,
    workerOver: {} as Record<string, Partial<PaneNode>>,
    screenText: "──────────\n\n──────────" as unknown,
    screenThrows: false,
    screenCalls: [] as { name: string; pane: string; instance: string }[],
    onScreen: undefined as (() => void) | undefined,
    onPrompt: undefined as (() => void) | undefined,
    promptReject: undefined as unknown,
    promptHold: undefined as Promise<void> | undefined,
    closeQueue: undefined as (() => void) | undefined,
  };
};
type Fx = ReturnType<typeof mk>;

const pane = (id: string, agentName: string, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
  status: "idle", gen: paneGen(terminal), since: NOW0 - 700_000, cwd: "/x", title: id, ...over,
});
/** the lead is idle since NOW0 - 120 000 (exactly the threshold at NOW0); workers are idle since NOW0 - 700 000 */
const build = (fx: Fx, name: string): SessionTree => {
  const panes = [
    pane("w1:p1", "lead", "term_lead", { since: NOW0 - 120_000, ...fx.leadOver }),
    ...Object.entries(PANES).map(([w, [p, t]]) => pane(p, w, t, fx.workerOver[w] ?? {})),
  ];
  return { name, instance: fx.instance, workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) };
};

const depsOf = (fx: Fx, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => {
  const hub: QueueHub = {
    sessions: () => [...fx.states].map(([name, state]) => ({ name, state })),
    tree: (name: string) => (fx.trees.has(name) ? fx.trees.get(name) : build(fx, name)),
    prompt: async (name, p, instance, gen, text) => {
      fx.prompts.push({ name, pane: p, instance, gen, text });
      fx.onPrompt?.();
      if (fx.promptReject !== undefined) throw fx.promptReject;
      if (fx.promptHold !== undefined) await fx.promptHold;
    },
    screen: async (name, p, instance) => {
      fx.screenCalls.push({ name, pane: p, instance });
      fx.onScreen?.();
      if (fx.screenThrows) throw new Error("failed");
      return fx.screenText as string;
    },
  };
  return {
    dir: fx.qdir, hub, now: () => fx.now, noticeState: fx.ns,
    ...(fx.inputLog ? { inputLog: { at: (s: string, p: string) => fx.inputs.get(`${s}|${p}`) ?? -Infinity } } : {}),
    isContainer: (s: string) => fx.containers.has(s), pausedSessions: () => fx.paused,
    audit: (event, fields) => fx.audits.push({ event, fields }), ...over,
  };
};

const ok = (r: string): void => assert.equal(r, "ok");
const add = (fx: Fx, session: string, task: string, worker = "backend"): string => {
  const r = addEntry({ dir: fx.qdir, session, worker, briefPath: fx.projs[session]!.brief(task), pane: "w1:p1", by: "lead", now: fx.now });
  if (!r.ok) throw new Error(r.why);
  return r.id;
};
const sent = (fx: Fx, session: string, id: string): void => ok(appendQueue(fx.qdir, session, { t: "sent", id, ts: fx.now }));
const done = (fx: Fx, session: string, task: string, worker = "backend"): void =>
  ok(appendQueue(fx.qdir, session, { t: "done", task, worker, by: "worker", ts: fx.now }));
/** an entry that was sent and never acked: the worker is `stuck` once idle >= 10 min (the workers are idle since NOW0 - 700 000) */
const stuck = (fx: Fx, session = "s1", worker = "backend", task = "a"): string => { const id = add(fx, session, task, worker); sent(fx, session, id); return id; };
const notices = (fx: Fx) => fx.prompts.filter((p) => p.text.startsWith("[queue]"));
const NOTICE_A = "[queue] backend: no done for a, idle 11 min. Run herdr-queue list.";

const screenOf = (footer: string): string => `${"conversation line\n".repeat(20)}──────────\n\n──────────\n  ${footer}\n\n`;
// [lc94-b29a] a real selector replaces the editor content (draft), with its hint line below
const selectorOf = (footer: string): string => `${"conversation line\n".repeat(20)}──────────\n  model: one\n──────────\n  ${footer}\n\n`;
const gateStays = (fx: Fx, id: string): void => {
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.ns.lastAttempt("s1"), undefined); // NOT an attempt
  assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), false);
  assert.deepEqual(fx.audits, []);
};

// ---------------------------------------------------------------- the dialog gate

const footers = [
  "Esc to cancel",
  "escape/ctrl+c to go back",
  "Message 3 of 12",
  "Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel",
  "(escape/ctrl+c to close)",
  "(escape to cancel)",
];
for (const footer of footers) {
  test(`dialog footer ${JSON.stringify(footer)}: no prompt, no attempt, nothing listed, no audit; a later normal screen sends`, async () => {
    const fx = mk();
    const id = stuck(fx);
    fx.screenText = selectorOf(footer);
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    assert.equal(fx.screenCalls.length, 1);
    gateStays(fx, id);
    fx.screenText = screenOf("escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more");
    await q.tick();
    assert.equal(notices(fx).length, 1);
  });
}

test("the idle pi header (escape interrupt ...) does not close the gate", async () => {
  const fx = mk();
  stuck(fx);
  fx.screenText = screenOf("escape to interrupt");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
});

test("screen throws: gate closed, not an attempt, retried next tick", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.screenThrows = true;
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  gateStays(fx, id);
  fx.screenThrows = false;
  await q.tick();
  assert.equal(notices(fx).length, 1);
});

for (const bad of [undefined, null, 42, { text: "x" }, ["a"]]) {
  test(`screen returns ${JSON.stringify(bad) ?? "undefined"}: same as an error`, async () => {
    const fx = mk();
    const id = stuck(fx);
    fx.screenText = bad;
    await createWorkerQueue(depsOf(fx)).tick();
    gateStays(fx, id);
  });
}

for (const blank of ["", "   \n\t\n  \n"]) {
  test(`blank screen ${JSON.stringify(blank)}: no prompt, no attempt`, async () => {
    const fx = mk();
    const id = stuck(fx);
    fx.screenText = blank;
    await createWorkerQueue(depsOf(fx)).tick();
    gateStays(fx, id);
  });
}

// ---------------------------------------------------------------- the re-check after the await

test("the lead starts working DURING the screen read: no prompt", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.onScreen = () => { fx.leadOver = { status: "working" }; };
  await createWorkerQueue(depsOf(fx)).tick();
  gateStays(fx, id);
});

test("the owner types DURING the screen read: no prompt", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.onScreen = () => { fx.inputs.set("s1|w1:p1", fx.now); };
  await createWorkerQueue(depsOf(fx)).tick();
  gateStays(fx, id);
});

test("the lead pane's instance changes DURING the read: no prompt (the screen was read from another pane)", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.onScreen = () => { fx.instance = "I2"; };
  await createWorkerQueue(depsOf(fx)).tick();
  gateStays(fx, id);
});

test("the lead pane's gen changes DURING the read: no prompt", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.onScreen = () => { fx.leadOver = { gen: paneGen("term_lead2") }; };
  await createWorkerQueue(depsOf(fx)).tick();
  gateStays(fx, id);
});

test("the service is closed DURING the read: no prompt", async () => {
  const fx = mk();
  const id = stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  fx.onScreen = () => { q.close(); };
  await q.tick();
  gateStays(fx, id);
});

test("pause starts / the session becomes a container DURING the read: no prompt", async () => {
  for (const hit of [(fx: Fx) => { fx.paused = new Set(["s1"]); }, (fx: Fx) => { fx.containers.add("s1"); }]) {
    const fx = mk();
    const id = stuck(fx);
    fx.onScreen = () => hit(fx);
    await createWorkerQueue(depsOf(fx)).tick();
    gateStays(fx, id);
  }
});

test("the pause state becomes unknown DURING the read: no prompt (unknown = paused)", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.onScreen = () => { fx.paused = undefined; };
  await createWorkerQueue(depsOf(fx)).tick();
  gateStays(fx, id);
});

test("the lead's status changes DURING the read to a pane key that firstSeen does not know: no prompt (a missing key is idle 0)", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.leadOver = { since: undefined, status: "idle" };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // t0: the idle|since-less key is registered
  fx.now += 120_000;
  fx.onScreen = () => { fx.leadOver = { since: undefined, status: "done" }; };
  await q.tick();
  gateStays(fx, id);
});

test("a delivery tick or a gap that opens only after the read: the second check sees the gap", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.onScreen = () => { fx.ns.setAttempt("s1", fx.now); }; // another attempt landed during the read
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), false);
});

// ---------------------------------------------------------------- the read itself

test("screen is read ONCE per tick, only for the lead pane, with the lead pane's instance", async () => {
  const fx = mk(["s1", "s2"]);
  stuck(fx, "s1");
  stuck(fx, "s2");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.screenCalls, [
    { name: "s1", pane: "w1:p1", instance: "I1" },
    { name: "s2", pane: "w1:p1", instance: "I1" },
  ]);
});

test("screen is not read while an earlier gate is closed (each gate alone); a delivery tick reads only the worker screen; the lead screen on the next tick", async () => {
  const fx = mk();
  stuck(fx);
  fx.leadOver = { status: "working" };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.leadOver = {};
  fx.inputs.set("s1|w1:p1", fx.now);
  await q.tick();
  fx.inputs.clear();
  add(fx, "s1", "b", "frontend"); // a delivery happens this tick
  await q.tick();
  assert.deepEqual(fx.screenCalls, [{ name: "s1", pane: "w1:p6", instance: "I1" }], "only the worker's screen for the delivery gate");
  await q.tick(); // no delivery this tick (frontend has an unacked sent entry): the notice may go now
  assert.equal(fx.screenCalls.length, 2);
  assert.deepEqual(fx.screenCalls[1], { name: "s1", pane: "w1:p1", instance: "I1" });
});

test("a read screen with a dialog and a full tick afterwards: the gap was never started", async () => {
  const fx = mk();
  stuck(fx);
  fx.screenText = selectorOf("Esc to cancel");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  await q.tick(); // retried at once: not rate-limited by the gap, it was no attempt
  assert.equal(fx.screenCalls.length, 2);
  assert.equal(fx.prompts.length, 0);
});

test("an empty editor wins over a dialog hint in the footer: the notice is sent", async () => {
  const fx = mk();
  stuck(fx);
  fx.screenText = screenOf("Esc to cancel");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
});
