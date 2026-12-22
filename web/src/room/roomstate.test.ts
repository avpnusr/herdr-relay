import { test } from "node:test";
import assert from "node:assert/strict";
import { queueOpenCount, roomState } from "./roomstate.ts";

const ok = { connection: "up", treeLoaded: true, sessionRunning: true, agentCount: 3 };

test("roomState: a session that is not running is `stopped`, whatever else is true", () => {
  for (const treeLoaded of [true, false]) for (const agentCount of [0, 4]) assert.equal(roomState({ ...ok, sessionRunning: false, treeLoaded, agentCount }), "stopped", `${treeLoaded} ${agentCount}`);
});
test("roomState: running with no tree yet is `skeleton`, even with a stale agent count", () => {
  for (const agentCount of [0, 3]) assert.equal(roomState({ ...ok, treeLoaded: false, agentCount }), "skeleton");
});
test("roomState: a tree with no agent is `empty`, any agent is `ready`", () => {
  assert.equal(roomState({ ...ok, agentCount: 0 }), "empty");
  assert.equal(roomState({ ...ok, agentCount: 1 }), "ready");
  assert.equal(roomState({ ...ok, agentCount: 40 }), "ready");
  assert.equal(roomState({ ...ok, agentCount: -1 }), "empty", "a bad count is no agent");
  assert.equal(roomState({ ...ok, agentCount: Number.NaN }), "empty");
});
test("roomState: the connection does not change the state (the banner is separate)", () => {
  for (const connection of ["up", "down", "connecting", "x"]) assert.equal(roomState({ ...ok, connection }), "ready", connection);
});
test("queueOpenCount: queued plus running, only for an ok answer of the shown session", () => {
  const w = (queuedCount: number, running?: boolean) => ({ worker: "tests", held: false, pane: "ok" as const, relaunched: false, queued: [], queuedCount, doneCount: 0, done: [], ...(running ? { running: { id: "e", task: "t", by: "lead" as const, addedAt: 1, sentAt: 2 } } : {}) });
  const a = (state: "ok" | "none", workers = [w(2, true), w(1)]) => ({ a: { state, holdAll: false, skipped: 0, workers }, session: "s" });
  assert.equal(queueOpenCount(a("ok"), "s"), 4);
  assert.equal(queueOpenCount(a("ok", []), "s"), 0);
  assert.equal(queueOpenCount(a("ok"), "other"), undefined);
  assert.equal(queueOpenCount(a("none"), "s"), undefined);
  assert.equal(queueOpenCount(undefined, "s"), undefined);
});
