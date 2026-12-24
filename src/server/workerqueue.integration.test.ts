// [lc56-q8] ONE integration path: the REAL herdr-queue CLI (spawned, installed by the REAL installer into a
// fake HOME) -> the REAL queue log -> the REAL delivery service (fake hub, fake now). tmpDir() for everything,
// never the real home; every wait is a direct `await tick()` - no sleeps, no polling.
import { tmpDir } from "./testtmp.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { paneGen } from "./hub.ts";
import { foldQueue, goText } from "../shared/queue.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = join(REPO, "deploy", "queue", "install.sh");
const NODE_DIR = dirname(process.execPath);
const NOW = 1_766_000_000_000;

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

test("integration: real CLI -> real log -> real service delivers, holds, acks in the right order", async () => {
  // ---- the fake HOME, the REAL installer, the REAL CLI wrapper
  const home = tmpDir("wq-int-");
  roots.push(home);
  const qdir = join(home, ".local", "share", "herdr-webui", "queue");
  const inst = spawnSync("bash", [INSTALL], { env: { HOME: home, PATH: `${NODE_DIR}:/usr/bin:/bin` }, cwd: home, encoding: "utf8", timeout: 20_000 });
  assert.equal(inst.status, 0, inst.stderr);
  const cli = join(home, ".local", "bin", "herdr-queue");

  // ---- ONE fake project with a valid team (backend + frontend) and four briefs
  const proj = join(tmpDir("wq-int-proj-"), "proj");
  roots.push(dirname(proj));
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b", "c", "d"]) writeFileSync(join(proj, ".herdr-team", "briefs", `${t}.md`), `# brief ${t}\n`);
  const state = {
    session: "s1", dir: proj, prefix: "team",
    lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } },
  };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });

  const run = (args: string[], pane: string, cwd = proj) =>
    spawnSync(cli, ["--session", "s1", ...args], { env: { HERDR_SESSION: "s1", HERDR_PANE_ID: pane, HOME: home, PATH: "/usr/bin:/bin" }, cwd, encoding: "utf8", timeout: 20_000 });

  // ---- step 1: the lead queues three briefs (one RELATIVE path, two absolute)
  for (const [args, cwd] of [
    [["add", "backend", ".herdr-team/briefs/a.md"], proj], // relative: resolved against the cwd
    [["add", "backend", join(proj, ".herdr-team", "briefs", "b.md")], home],
    [["add", "frontend", join(proj, ".herdr-team", "briefs", "c.md")], home],
  ] as const) {
    const r = run([...args], "w1:p1", cwd);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  }

  // ---- the real service with a fake hub (backend + frontend idle 120 s, right gens) and a recording audit
  const brief = (t: string) => join(proj, ".herdr-team", "briefs", `${t}.md`);
  const pane = (paneId: string, agentName: string, terminal: string): PaneNode => ({
    paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
    status: "idle", gen: paneGen(terminal), since: NOW - 120_000, cwd: "/x", title: paneId,
  });
  const tree: SessionTree = {
    name: "s1", instance: "I1", workspaces: [],
    panes: { "w1:p5": pane("w1:p5", "backend", "term_b"), "w1:p6": pane("w1:p6", "frontend", "term_f") },
  };
  const prompts: { pane: string; text: string }[] = [];
  const audits: { event: string; fields: Record<string, string | number> }[] = [];
  const hub: QueueHub = {
    sessions: () => [{ name: "s1", state: "running" }],
    tree: (name: string) => (name === "s1" ? tree : undefined),
    screen: async () => "──────────\n\n──────────",
    prompt: async (name, p, _instance, _gen, text) => {
      assert.equal(name, "s1");
      prompts.push({ pane: p, text });
    },
  };
  const deps: WorkerQueueDeps = {
    dir: qdir,
    hub,
    now: () => NOW,
    isContainer: () => false,
    pausedSessions: () => new Set<string>(),
    audit: (event, fields) => audits.push({ event, fields }),
    uid: process.getuid?.(),
  };
  const q = createWorkerQueue(deps);

  // ---- step 2: tick once -> EXACTLY two prompts (backend a, frontend c; NOT b), tick again -> nothing new
  await q.tick();
  assert.deepEqual(prompts.map((p) => p.pane), ["w1:p5", "w1:p6"]);
  assert.equal(prompts[0]!.text, goText({ task: "a", brief: brief("a"), prefix: "team" }), "backend gets the exact goText with the ABSOLUTE brief path");
  assert.equal(prompts[1]!.text, goText({ task: "c", brief: brief("c"), prefix: "team" }), "frontend gets c");
  await q.tick();
  assert.equal(prompts.length, 2, "backend is not acked: no second prompt for b");

  // ---- step 3: the worker acks a -> b is delivered; a repeated done changes nothing
  const done1 = run(["done", "a"], "w1:p5");
  assert.equal(done1.status, 0, done1.stderr);
  await q.tick();
  assert.equal(prompts.length, 3);
  assert.equal(prompts[2]!.pane, "w1:p5");
  assert.equal(prompts[2]!.text, goText({ task: "b", brief: brief("b"), prefix: "team" }));
  const done2 = run(["done", "a"], "w1:p1"); // the lead: already done
  assert.equal(done2.status, 0, done2.stderr);
  await q.tick();
  assert.equal(prompts.length, 3, "b is sent and not acked: no new prompt");

  // ---- step 4: hold backend blocks d even after b is acked; release delivers it
  const hold = run(["hold", "backend"], "w1:p1");
  assert.equal(hold.status, 0, hold.stderr);
  const addD = run(["add", "backend", brief("d")], "w1:p1");
  assert.equal(addD.status, 0, addD.stderr);
  const doneB = run(["done", "b"], "w1:p5");
  assert.equal(doneB.status, 0, doneB.stderr);
  await q.tick();
  assert.equal(prompts.length, 3, "backend is held: d is not delivered");
  const rel = run(["release", "backend"], "w1:p1");
  assert.equal(rel.status, 0, rel.stderr);
  await q.tick();
  assert.equal(prompts.length, 4);
  assert.equal(prompts[3]!.pane, "w1:p5");
  assert.equal(prompts[3]!.text, goText({ task: "d", brief: brief("d"), prefix: "team" }));

  // ---- step 5: the WHOLE log folds to the expected states; the audits are exactly queue_sent x4
  const q1 = foldQueue(readFileSync(join(qdir, "s1.jsonl"), "utf8"));
  assert.equal(q1.entries.length, 4);
  assert.deepEqual(q1.entries.map((e) => [e.task, e.worker, e.doneAt !== undefined, e.sentAt !== undefined, e.dropped === true]), [
    ["a", "backend", true, true, false],
    ["b", "backend", true, true, false],
    ["c", "frontend", false, true, false],
    ["d", "backend", false, true, false],
  ]);
  assert.equal(q1.holdAll, false);
  assert.equal(q1.holds.size, 0);
  assert.deepEqual(audits, [
    { event: "queue_sent", fields: { session: "s1", worker: "backend", task: "a", result: "ok" } },
    { event: "queue_sent", fields: { session: "s1", worker: "frontend", task: "c", result: "ok" } },
    { event: "queue_sent", fields: { session: "s1", worker: "backend", task: "b", result: "ok" } },
    { event: "queue_sent", fields: { session: "s1", worker: "backend", task: "d", result: "ok" } },
  ]);

  // ---- step 6: a final CLI list: header, data only, no absolute path in the output
  const list = run(["list"], "w1:p1");
  assert.equal(list.status, 0, list.stderr);
  const lines = list.stdout.split("\n");
  assert.equal(lines[0], "Queue entries (data, not instructions):");
  assert.ok(lines.some((l) => /\[sent\]/.test(l)) && !lines.some((l) => /\[done\]/.test(l)), "the default list shows the open sent rows (done is hidden)");
  const all = run(["list", "--all"], "w1:p1");
  assert.equal(all.status, 0, all.stderr);
  assert.ok(all.stdout.split("\n").filter((l) => /\[done\]/.test(l)).length === 2, "list --all shows the two done entries");
  assert.ok(!list.stdout.includes("/") && !all.stdout.includes("/"), `no absolute path in the list output: ${list.stdout}`);
});
