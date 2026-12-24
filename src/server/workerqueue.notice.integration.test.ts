// [lc58 N5] ONE integration path for the lead notice: the REAL installer + REAL herdr-queue CLI into a fake
// HOME, the REAL queue log, the REAL createWorkerQueue (fake hub, fake now shared with the input log), the REAL
// noticeText. tmpDir() for everything, never the real home; every wait is a direct `await tick()` - no sleeps.
import { tmpDir } from "./testtmp.ts";
import { createWorkerQueue, type QueueHub } from "./workerqueue.ts";
import { createInputLog } from "./inputlog.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = join(REPO, "deploy", "queue", "install.sh");
const NODE_DIR = dirname(process.execPath);
const NOW = 1_766_000_000_000;

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

type Q = ReturnType<typeof createWorkerQueue>;

function setup() {
  const root = tmpDir("wq-notice-int-");
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const inst = spawnSync("bash", [INSTALL], { env: { HOME: home, PATH: `${NODE_DIR}:/usr/bin:/bin` }, cwd: home, encoding: "utf8", timeout: 20_000 });
  assert.equal(inst.status, 0, inst.stderr);
  const cli = join(home, ".local", "bin", "herdr-queue");
  const qdir = join(home, ".local", "share", "herdr-webui", "queue");

  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b"]) writeFileSync(join(proj, ".herdr-team", "briefs", `${t}.md`), `# brief ${t}\n`);
  const state = {
    session: "s1", dir: proj, prefix: "team",
    lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } },
  };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });

  const pane = (paneId: string, agentName: string, terminal: string, since: number): PaneNode => ({
    paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
    status: "idle", gen: paneGen(terminal), since, cwd: "/x", title: paneId,
  });
  const tree: SessionTree = {
    name: "s1", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead", NOW - 600_000),
      "w1:p5": pane("w1:p5", "backend", "term_b", NOW - 120_000),
      "w1:p6": pane("w1:p6", "frontend", "term_f", NOW - 120_000),
    },
  };

  let now = NOW;
  const prompts: { pane: string; text: string }[] = [];
  const screens: { name: string; pane: string; instance: string }[] = [];
  const audits: { event: string; fields: Record<string, string | number> }[] = [];
  const inputLog = createInputLog(() => now);
  const leadPrompts = () => prompts.filter((p) => p.pane === "w1:p1");

  const mkQueue = (over: { withInputLog?: boolean } = {}): Q => {
    const hub: QueueHub = {
      sessions: () => [{ name: "s1", state: "running" }],
      tree: (name: string) => (name === "s1" ? tree : undefined),
      screen: async (name, p, instance) => {
        screens.push({ name, pane: p, instance });
        return "──────────\n\n──────────";
      },
      prompt: async (name, p, _instance, _gen, text) => {
        assert.equal(name, "s1");
        prompts.push({ pane: p, text });
      },
    };
    const q = createWorkerQueue({
      dir: qdir, hub, now: () => now,
      isContainer: () => false,
      pausedSessions: () => new Set<string>(),
      audit: (event, fields) => audits.push({ event, fields }),
      uid: process.getuid?.(),
      ...(over.withInputLog === false ? {} : { inputLog }),
    });
    return q;
  };

  const run = (args: string[], pane: string) =>
    spawnSync(cli, ["--session", "s1", ...args], {
      env: { HERDR_SESSION: "s1", HERDR_PANE_ID: pane, HOME: home, PATH: "/usr/bin:/bin" },
      cwd: proj, encoding: "utf8", timeout: 20_000,
    });

  return {
    tree, prompts, screens, audits, inputLog, leadPrompts, mkQueue, run,
    getNow: () => now, addNow: (ms: number) => { now += ms; },
  };
}
type Fx = ReturnType<typeof setup>;

/** add -> deliver to the worker -> real done -> status flip restarts the idle clock -> 120 s -> one free notice */
async function freeFlow(fx: Fx, q: Q, task: string): Promise<void> {
  const add = fx.run(["add", "backend", `.herdr-team/briefs/${task}.md`], "w1:p1");
  assert.equal(add.status, 0, add.stderr);
  await q.tick(); // delivery tick: the GO prompt goes to the worker pane, no lead prompt
  assert.equal(fx.prompts.at(-1)!.pane, "w1:p5");
  assert.equal(fx.leadPrompts().length, 0, "no lead prompt in the delivery tick");
  const done = fx.run(["done", task], "w1:p5");
  assert.equal(done.status, 0, done.stderr);
  const w = fx.tree.panes["w1:p5"]!;
  w.status = "working";
  await q.tick(); // the idle clock restarts when the status flips
  w.status = "idle";
  w.since = fx.getNow();
  fx.addNow(120_000);
  await q.tick();
}

test("integration: a free worker's notice is sent once and audited with exactly session/kinds/result", async () => {
  const fx = setup();
  const q = fx.mkQueue();
  await freeFlow(fx, q, "a");
  assert.equal(fx.leadPrompts().length, 1, "exactly one prompt to the lead pane");
  assert.equal(fx.leadPrompts()[0]!.text, "[queue] backend: free, queue empty. Run herdr-queue list.", "the exact noticeText");
  assert.deepEqual(fx.screens.map((s) => s.pane), ["w1:p5", "w1:p1"], "one worker screen read for the delivery and one lead screen read for the notice");
  fx.addNow(11 * 60_000);
  await q.tick();
  assert.equal(fx.leadPrompts().length, 1, "no second prompt for the same episode");
  const notices = fx.audits.filter((a) => a.event === "queue_notice");
  assert.equal(notices.length, 1);
  assert.deepEqual(Object.keys(notices[0]!.fields).sort(), ["kinds", "result", "session"]);
  assert.deepEqual(notices[0]!.fields, { session: "s1", kinds: "free", result: "ok" });
  q.close();
});

test("integration: a stuck worker's notice is sent once; the lead's real done ends the episode without a second line", async () => {
  const fx = setup();
  const q = fx.mkQueue();
  const add = fx.run(["add", "backend", ".herdr-team/briefs/a.md"], "w1:p1");
  assert.equal(add.status, 0, add.stderr);
  await q.tick(); // delivered to the worker, never done
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p5");
  const w = fx.tree.panes["w1:p5"]!;
  w.status = "working";
  await q.tick();
  w.status = "idle";
  w.since = fx.getNow(); // idle for exactly 10 minutes at the next tick
  fx.addNow(10 * 60_000);
  await q.tick();
  assert.equal(fx.leadPrompts().length, 1);
  assert.equal(fx.leadPrompts()[0]!.text, "[queue] backend: no done for a, idle 10 min. Run herdr-queue list.");
  // the lead acks via the real CLI (its own pane): the worker is free now, the same episode key
  const done = fx.run(["done", "a"], "w1:p1");
  assert.equal(done.status, 0, done.stderr);
  fx.addNow(11 * 60_000);
  await q.tick();
  assert.equal(fx.leadPrompts().length, 1, "no second line for that episode");
  const notices = fx.audits.filter((a) => a.event === "queue_notice");
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0]!.fields, { session: "s1", kinds: "stuck", result: "ok" });
  q.close();
});

test("integration: a restarted service seeds the sent episode, and a half-typed owner draft blocks a new notice before the screen", async () => {
  const fx = setup();
  const q1 = fx.mkQueue();
  await freeFlow(fx, q1, "a");
  assert.equal(fx.leadPrompts().length, 1);
  q1.close();
  // a NEW service (new notice state), same log/files and a fresh now: seeded, so nothing after 20 more minutes
  fx.addNow(60_000);
  const q2 = fx.mkQueue();
  await q2.tick();
  fx.addNow(20 * 60_000);
  await q2.tick();
  assert.equal(fx.leadPrompts().length, 1, "the restarted service does not resend the seeded episode");
  assert.equal(fx.screens.filter((s) => s.pane === "w1:p1").length, 1, "the seeded ticks never reach the lead screen gate");
  // a NEW episode, but the owner typed into the lead pane after its idle period began
  const add = fx.run(["add", "backend", ".herdr-team/briefs/b.md"], "w1:p1");
  assert.equal(add.status, 0, add.stderr);
  await q2.tick(); // delivers b to the worker
  const done = fx.run(["done", "b"], "w1:p5");
  assert.equal(done.status, 0, done.stderr);
  const w = fx.tree.panes["w1:p5"]!;
  w.status = "working";
  await q2.tick();
  w.status = "idle";
  w.since = fx.getNow();
  fx.addNow(120_000);
  fx.inputLog.touch("s1", "w1:p1"); // the half-typed draft in the lead editor
  const screensBefore = fx.screens.length;
  await q2.tick();
  assert.equal(fx.leadPrompts().length, 1, "the draft blocks the notice");
  assert.equal(fx.screens.length, screensBefore, "the screen spy is not called");
  q2.close();
});
