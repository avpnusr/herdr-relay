// lc67 fx1 S1: queue answer facts stay parseable for boundary started/workedAt values.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneGen } from "./hub.ts";
import { createQueueView } from "./queueview.ts";
import { parseQueueAnswer } from "../shared/queueview.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_700_000_000_000;
const TIME_MAX = 8_640_000_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;
const mk = (started: number | undefined, workedAt: number | undefined) => {
  const root = realpathSync(tmpDir("qvfx1-"));
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  const roles = { backend: { pane: "w1:p5", terminal: "term_b", ...(started !== undefined ? { started } : {}) } };
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  writeFileSync(join(qdir, "s1.jsonl"), JSON.stringify({ t: "assign", id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "T", dir, ts: NOW - 1000 }) + "\n", { mode: 0o600 });
  const pane: PaneNode = { paneId: "w1:p5", tabId: "t", workspaceId: "ws", agent: "pi", agentName: "backend", status: "idle", gen: paneGen("term_b"), since: NOW - 1000, cwd: "/x", title: "w1:p5" };
  const tree: SessionTree = { name: "s1", instance: "I1", workspaces: [], panes: { "w1:p5": pane } };
  return createQueueView({
    dir: qdir, isContainer: () => false, now: () => NOW, uid: uid(),
    hub: { sessions: () => [{ name: "s1", state: "running" }], tree: (n) => (n === "s1" ? tree : undefined), ...(workedAt !== undefined ? { workedAt: () => workedAt } : {}) },
  });
};

test("queue.get answer built from huge started still parses; TIME_MAX started kept and round-trips", () => {
  const huge = mk(9_000_000_000_000_000, undefined)("s1");
  assert.equal(huge.state, "ok");
  assert.equal(Object.hasOwn(huge, "roles"), false, "out-of-range started dropped -> no fact without workedAt");
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(huge))), huge);
  const edge = mk(TIME_MAX, undefined)("s1");
  assert.deepEqual(edge.roles, [{ role: "backend", started: TIME_MAX }]);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(edge))), edge);
});

test("server workedAt is range-checked: 9e15 / TIME_MAX+1 dropped, TIME_MAX kept, answer parses", () => {
  for (const bad of [9_000_000_000_000_000, TIME_MAX + 1]) {
    const a = mk(5, bad)("s1");
    assert.deepEqual(a.roles, [{ role: "backend", started: 5 }], `workedAt ${bad} dropped`);
    assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
  }
  const edge = mk(5, TIME_MAX)("s1");
  assert.deepEqual(edge.roles, [{ role: "backend", started: 5, workedAt: TIME_MAX }]);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(edge))), edge);
  const noStarted = mk(undefined, 9_000_000_000_000_000)("s1");
  assert.equal(Object.hasOwn(noStarted, "roles"), false);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(noStarted))), noStarted);
});
