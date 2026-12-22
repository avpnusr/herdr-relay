// [lc76 1b, design D] one-shots only for changes the page SAW: not at page load, held for a short moment so a re-mount in the other section plays it once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { oneShots, SETTLE_MS, SHOT_MS, type ShotMemory } from "./avatarart.ts";

const T = 1_000_000;
const late = T + SETTLE_MS;

test("first sight never fires, whatever the state", () => {
  const m: ShotMemory = new Map();
  assert.equal(oneShots(m, "a", { state: "done", task: "t1", ping: 5 }, T), "");
  assert.equal(oneShots(m, "a", { state: "done", task: "t1", ping: 5 }, late), "");
});
test("done bounce: the change to done that was seen, held for SHOT_MS, not again", () => {
  const m: ShotMemory = new Map();
  oneShots(m, "a", { state: "working" }, T);
  assert.equal(oneShots(m, "a", { state: "done" }, late), "is-just-done");
  assert.equal(oneShots(m, "a", { state: "done" }, late + SHOT_MS - 1), "is-just-done", "a second render or the move to the roster keeps the class");
  assert.equal(oneShots(m, "a", { state: "done" }, late + SHOT_MS), "");
});
test("done bounce [lc76-fx6]: only from working; paused, waiting or input turning done does not bounce", () => {
  for (const from of ["paused", "waiting", "input"]) {
    const m: ShotMemory = new Map();
    oneShots(m, "a", { state: from }, T);
    assert.equal(oneShots(m, "a", { state: "done" }, late), "", from);
  }
});
test("data still arriving (inside the settle time) is not a change", () => {
  const m: ShotMemory = new Map();
  oneShots(m, "a", { state: "idle" }, T);
  assert.equal(oneShots(m, "a", { state: "done", task: "t1" }, T + 10), "");
  assert.equal(oneShots(m, "a", { state: "done", task: "t1" }, late), "");
});
test("nod: a NEW assignment id; a vanished and returned id is not new", () => {
  const m: ShotMemory = new Map();
  oneShots(m, "a", { state: "working", task: "t1" }, T);
  assert.equal(oneShots(m, "a", { state: "working" }, late), "");
  assert.equal(oneShots(m, "a", { state: "working", task: "t1" }, late + 1), "");
  assert.equal(oneShots(m, "a", { state: "working", task: "t2" }, late + 2), "is-nod");
});
test("ping: a newer message than the last one seen; callers without a ping value change nothing", () => {
  const m: ShotMemory = new Map();
  oneShots(m, "a", { state: "idle", ping: 10 }, T);
  assert.equal(oneShots(m, "a", { state: "idle" }, late), "");
  assert.equal(oneShots(m, "a", { state: "idle", ping: 10 }, late), "");
  assert.equal(oneShots(m, "a", { state: "idle", ping: 11 }, late + 1), "is-ping");
});
