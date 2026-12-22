// lc76-progress: queue.get roles[].model from state.json through readTeam.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneGen } from "./hub.ts";
import { createQueueView } from "./queueview.ts";
import { parseQueueAnswer } from "../shared/queueview.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const NOW = 1_766_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;
const line = (o: Record<string, unknown>): string => JSON.stringify(o) + "\n";
const pane = (paneId: string, agentName: string, terminal: string): PaneNode => ({
  paneId, tabId: "t", workspaceId: "ws", agent: "pi", agentName, status: "idle", gen: paneGen(terminal),
  since: NOW - 120_000, cwd: "/x", title: paneId,
});

const mk = (roles: Record<string, Record<string, unknown>>) => {
  const root = realpathSync(tmpDir("qvm-"));
  roots.push(root);
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles,
  }), { mode: 0o600 });
  const tree: SessionTree = {
    name: "s1", instance: "I1", workspaces: [],
    panes: Object.fromEntries([
      pane("w1:p1", "lead", "term_lead"),
      pane("w1:p5", "backend", "term_b"),
      pane("w1:p6", "frontend", "term_f"),
      pane("w1:p11", "explorer", "term_e"),
    ].map((p) => [p.paneId, p])),
  };
  const view = createQueueView({
    dir: qdir,
    hub: { sessions: () => [{ name: "s1", state: "running" }], tree: (n) => (n === "s1" ? tree : undefined) },
    isContainer: () => false,
    now: () => NOW,
    uid: uid(),
  });
  const write = (text: string): void => { writeFileSync(join(qdir, "s1.jsonl"), text, { mode: 0o600 }); };
  return { dir, write, view };
};

const assignLine = (dir: string): string =>
  line({ t: "assign", id: "0a000001", task: "lc76-x", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Task", dir, ts: NOW - 1000 });

test("roles[].model: valid configured model appears, answer round-trips parseQueueAnswer, no path/pane leak", () => {
  const fx = mk({
    backend: { pane: "w1:p5", terminal: "term_b", started: NOW - 5000, model: "ollama-cloud/deepseek-v4.1-flash:1214" },
    explorer: { pane: "w1:p11", terminal: "term_e", model: "custom/explorer-model" },
  });
  fx.write(assignLine(fx.dir));
  const a = fx.view("s1");
  assert.equal(a.state, "ok");
  const backend = a.roles?.find((r) => r.role === "backend");
  assert.deepEqual(backend, { role: "backend", started: NOW - 5000, model: "ollama-cloud/deepseek-v4.1-flash:1214" });
  const explorer = a.roles?.find((r) => r.role === "explorer");
  assert.deepEqual(explorer, { role: "explorer", model: "custom/explorer-model" }, "a model-only role is included");
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
  const text = JSON.stringify(a);
  assert.equal(text.includes(fx.dir), false);
  assert.equal(text.includes("w1:p"), false);
});

test("roles[].model: a bad model drops the field only; the role fact and answer stay usable", () => {
  const fx = mk({
    backend: { pane: "w1:p5", terminal: "term_b", started: NOW - 5000, model: "bad model value" },
    frontend: { pane: "w1:p6", terminal: "term_f", started: NOW - 4000, model: 7 },
  });
  fx.write(assignLine(fx.dir));
  const a = fx.view("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.roles, [
    { role: "backend", started: NOW - 5000 },
    { role: "frontend", started: NOW - 4000 },
  ]);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
});
