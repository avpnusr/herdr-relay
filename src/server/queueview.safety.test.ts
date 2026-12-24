// lc59 Q5 safety: the view never writes, never creates the queue dir, leaves the queue
// log byte-identical, and calling it between two ticks of a real createWorkerQueue leaves
// deliveries, lead notices (queue_notice audits) and firstSeen-driven timing unchanged.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneGen } from "./hub.ts";
import { createQueueView } from "./queueview.ts";
import { createWorkerQueue, type QueueHub } from "./workerqueue.ts";
import { createInputLog } from "./inputlog.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;
const line = (o: Record<string, unknown>): string => JSON.stringify(o) + "\n";

const setup = (o: { withLog?: boolean; noQueueDir?: boolean } = {}) => {
  const root = tmpDir("qv-safe-");
  const qdir = o.noQueueDir === true ? join(root, "queue") : join(root, "queue");
  if (o.noQueueDir !== true) mkdirSync(qdir, { mode: 0o700 });
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(proj, ".herdr-team", "briefs", "a.md"), "# a\n", { mode: 0o600 });
  const dir = realpathSync(proj);
  const brief = `${dir}/.herdr-team/briefs/a.md`;
  const state = {
    session: "s1", dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } },
  };
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  const pane = (paneId: string, agentName: string, terminal: string, since: number): PaneNode => ({
    paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
    status: "idle", gen: paneGen(terminal), since, cwd: "/x", title: paneId,
  });
  const tree: SessionTree = {
    name: "s1", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead", NOW - 200_000),
      "w1:p5": pane("w1:p5", "backend", "term_b", NOW - 700_000),
      "w1:p6": pane("w1:p6", "frontend", "term_f", NOW - 700_000),
    },
  };
  const logText = line({ t: "add", id: "aaaaaa01", worker: "backend", brief, task: "a", dir, by: "lead", ts: NOW });
  if (o.withLog === true) writeFileSync(join(qdir, "s1.jsonl"), logText, { mode: 0o600 });
  return { root, qdir, dir, brief, tree, logText };
};

test("the view does not create the queue dir when it does not exist", () => {
  const fx = setup({ noQueueDir: true });
  assert.equal(existsSync(fx.qdir), false);
  const view = createQueueView({
    dir: fx.qdir,
    hub: { sessions: () => [{ name: "s1", state: "running" }], tree: () => fx.tree },
    isContainer: () => false,
    uid: uid(),
  });
  assert.deepEqual(view("s1"), { state: "none", holdAll: false, skipped: 0, workers: [] });
  assert.equal(existsSync(fx.qdir), false, "the view created the queue dir");
});

test("the view leaves the queue log byte-identical and never throws", () => {
  const fx = setup({ withLog: true });
  const logPath = join(fx.qdir, "s1.jsonl");
  const before = readFileSync(logPath);
  const view = createQueueView({
    dir: fx.qdir,
    hub: { sessions: () => [{ name: "s1", state: "running" }], tree: () => fx.tree },
    isContainer: () => false,
    uid: uid(),
  });
  for (let i = 0; i < 5; i++) {
    assert.equal(view("s1").state, "ok");
    view("bad/name");
    view("nope");
  }
  assert.deepEqual(readFileSync(logPath), before, "the log bytes changed");
});

const runTwiceTicks = async (fx: ReturnType<typeof setup>, withView: boolean) => {
  writeFileSync(join(fx.qdir, "s1.jsonl"), fx.logText, { mode: 0o600 }); // reset the SAME fixture for both runs
  let now = NOW;
  const prompts: { name: string; pane: string; instance: string; gen: string; text: string }[] = [];
  const audits: { event: string; fields: Record<string, string | number> }[] = [];
  const hub: QueueHub = {
    sessions: () => [{ name: "s1", state: "running" }],
    tree: (name: string) => (name === "s1" ? fx.tree : undefined),
    screen: async () => "──────────\n\n──────────",
    prompt: async (name, pane, instance, gen, text) => { prompts.push({ name, pane, instance, gen, text }); },
  };
  const inputLog = createInputLog(() => now);
  const q = createWorkerQueue({
    dir: fx.qdir, hub, now: () => now, isContainer: () => false,
    pausedSessions: () => new Set<string>(), audit: (event, fields) => audits.push({ event, fields }),
    uid: uid(), inputLog,
  });
  const view = createQueueView({ dir: fx.qdir, hub, isContainer: () => false, uid: uid() });
  await q.tick(); // tick 1: delivers a to backend (prompt to w1:p5), no notice
  if (withView) { view("s1"); view("s1"); view("s1"); view("nope"); }
  now += 1_000;
  await q.tick(); // tick 2: backend stuck -> lead notice (prompt to w1:p1 + queue_notice audit)
  if (withView) { view("s1"); view("s1"); view("s1"); }
  const bytes = readFileSync(join(fx.qdir, "s1.jsonl"));
  q.close();
  return { prompts, audits, bytes };
};

test("isolation: view calls between two ticks leave deliveries, notices, audits and log bytes identical", async () => {
  const fx = setup({ withLog: true });
  const without = await runTwiceTicks(fx, false);
  const withView = await runTwiceTicks(fx, true);
  assert.equal(without.prompts.length, 2, "one worker GO + one lead notice");
  assert.equal(without.prompts[0]!.pane, "w1:p5");
  assert.equal(without.prompts[1]!.pane, "w1:p1");
  assert.ok(without.audits.some((a) => a.event === "queue_notice"), "a queue_notice audit fired");
  assert.deepEqual(withView.prompts, without.prompts);
  assert.deepEqual(withView.audits, without.audits);
  assert.deepEqual(withView.bytes, without.bytes);
});
