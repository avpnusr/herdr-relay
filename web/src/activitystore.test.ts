// [lc65 C1] The client side of team.activity: same shape and rules as feedstore.test.ts (one shared poller, bounded, memory only, errors never reach the banner).
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { activityFrame, type ActivityItem } from "../../src/shared/teamactivity.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { containersStatus } from "./containers.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection } from "./store.ts";
import { activities, activityOf, ACTIVITIES_MAX, ACTIVITY_POLL_MS, holdActivity } from "./activitystore.ts";
import { asks, putTree, rig, setup, setVisible, teardown } from "./teampolltest.ts";

const S = "s1";
const I = (pane: string, tools = 1): ActivityItem => ({ pane, recent: Array(12).fill(0), hourly: Array(24).fill(0), counts: { tools, replies: 0, prompts: 0, msgIn: 0, msgOut: 0 } });
const frame = (items: ActivityItem[], version = "v1", session = S): void => applyServerMsg(activityFrame(session, { items, version }) as ServerMsg);
const same = (version = "v1"): void => applyServerMsg(activityFrame(S, { same: true, version }) as ServerMsg);
const fail = (code: string, ref?: string): void => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) } as ServerMsg);
const cur = () => activities.get().get(S);
const tick = (n = 1): void => mock.timers.tick(ACTIVITY_POLL_MS * n);

beforeEach(() => { setup(); putTree(S, "w1:p1", "pi"); });
afterEach(teardown);

test("hold asks once; an answer fills the map by pane; activityOf reads it", () => {
  holdActivity(S);
  assert.deepEqual(rig.sent, [{ t: "team.activity", session: S }]);
  assert.deepEqual([cur()?.loaded, cur()?.items], [false, undefined]);
  frame([I("w1:p1"), I("w1:p2", 5)], "v1");
  assert.deepEqual([cur()?.loaded, cur()?.version, [...cur()!.items!.keys()]], [true, "v1", ["w1:p1", "w1:p2"]]);
  assert.equal(activityOf(S, "w1:p2")?.counts.tools, 5);
  assert.equal(activityOf(S, "w1:p9"), undefined);
  assert.equal(activityOf("other", "w1:p1"), undefined);
});

test("GUARD: one bad item drops the WHOLE frame (the previous data stays); a bad version or a non-array too", () => {
  holdActivity(S);
  frame([I("w1:p1")], "v1");
  const before = cur();
  applyServerMsg({ t: "team.activity", session: S, items: [I("w1:p1", 9), { pane: "x" }], version: "v2" } as never);
  assert.equal(cur(), before);
  applyServerMsg({ t: "team.activity", session: S, items: [{ ...I("w1:p1"), extra: 1 }], version: "v2" } as never);
  applyServerMsg({ t: "team.activity", session: S, items: {}, version: "v2" } as never);
  applyServerMsg({ t: "team.activity", session: S, items: [I("w1:p1")], version: "" } as never);
  applyServerMsg({ t: "team.activity", session: S, items: [I("w1:p1")] } as never);
  assert.equal(cur(), before);
  frame([], "v3"); // an empty list is a real answer
  assert.deepEqual([cur()?.loaded, cur()?.items?.size], [true, 0]);
});

test("a frame for a session nobody holds is ignored", () => {
  holdActivity(S);
  frame([I("w1:p1")], "v1", "other");
  assert.equal(activities.get().size, 1);
  assert.equal(activityOf("other", "w1:p1"), undefined);
});

test("no ask for an unknown tree, an empty instance or a container session: loaded, empty, nothing sent", () => {
  holdActivity("nope");
  assert.deepEqual([activities.get().get("nope")?.loaded, activities.get().get("nope")?.items], [true, undefined]);
  putTree("e1", "w1:p1", "pi", "");
  holdActivity("e1");
  assert.equal(activities.get().get("e1")?.items, undefined);
  putTree("c1", "w1:p1", "pi");
  containersStatus.set({ enabled: true, ok: true, containerSessions: ["c1"] });
  holdActivity("c1");
  assert.equal(activities.get().get("c1")?.items, undefined);
  assert.equal(asks("team.activity"), 0);
});

test("single start site: three users cause ONE ask and ONE timer; the last release clears and stops", () => {
  const started = mock.method(globalThis, "setInterval");
  const stopped = mock.method(globalThis, "clearInterval");
  const a = holdActivity(S); const b = holdActivity(S); const c = holdActivity(S);
  assert.equal(started.mock.callCount(), 1);
  assert.equal(asks("team.activity"), 1);
  frame([I("w1:p1")]);
  tick();
  assert.equal(asks("team.activity"), 2);
  frame([I("w1:p1")]);
  a(); a(); b();
  tick();
  assert.equal(asks("team.activity"), 3);
  frame([I("w1:p1")]);
  c();
  assert.equal(stopped.mock.callCount(), 1);
  assert.equal(cur(), undefined);
  tick(3);
  assert.equal(asks("team.activity"), 3, "release stops the poll");
});

test("POLL: ticks every 5 s (own cadence); paused while hidden; visible again asks at once; an unanswered ask blocks the tick", () => {
  assert.equal(ACTIVITY_POLL_MS, 5000);
  holdActivity(S);
  mock.timers.tick(ACTIVITY_POLL_MS - 1);
  tick();
  assert.equal(asks("team.activity"), 1, "in flight: nothing sent");
  frame([I("w1:p1")]);
  tick();
  assert.equal(asks("team.activity"), 2);
  frame([I("w1:p1")]);
  rig.visible = false;
  tick(3);
  assert.equal(asks("team.activity"), 2);
  setVisible(true);
  assert.equal(asks("team.activity"), 3);
});

test("the version is sent after the first answer; `same` keeps the very same map; an OLD version is not re-sent after `same`", () => {
  holdActivity(S);
  frame([I("w1:p1")], "v9");
  const items = cur()!.items;
  tick();
  assert.deepEqual(rig.sent[1], { t: "team.activity", session: S, version: "v9" });
  same("v10");
  assert.equal(cur()!.items, items);
  assert.equal(cur()!.loaded, true);
  assert.equal(cur()!.version, "v10");
  tick();
  assert.deepEqual(rig.sent[2], { t: "team.activity", session: S, version: "v10" }, "the newest version, never v9 again");
  same("v10");
  assert.equal(cur()?.version, "v10");
});

test("a `same` without data is ignored", () => {
  holdActivity(S);
  same("v1");
  assert.equal(cur()?.items, undefined);
  assert.equal(cur()?.loaded, false);
});

test("SWALLOW: errors never reach lastError; bare `teamactivity` ends every wait, `teamactivity:<s>` only that session; limit keeps data, no_conversation clears it", () => {
  putTree("s2", "w1:p1", "pi");
  holdActivity(S); holdActivity("s2");
  fail("limit", "teamactivity:s2");
  assert.deepEqual([cur()?.loaded, activities.get().get("s2")?.loaded], [false, true]);
  fail("failed", "teamactivity:other");
  assert.equal(cur()?.loaded, false);
  fail("bad_request", "teamactivity");
  assert.equal(cur()?.loaded, true);
  frame([I("w1:p1")]);
  fail("limit", `teamactivity:${S}`);
  assert.deepEqual([cur()?.loaded, cur()?.items?.size], [true, 1]);
  fail("bad_request", "teamactivity");
  assert.equal(cur()?.items?.size, 1, "a bare error never clears data that is shown");
  fail("no_conversation", `teamactivity:${S}`);
  assert.deepEqual([cur()?.loaded, cur()?.items, cur()?.version], [true, undefined, undefined]);
  assert.equal(activityOf(S, "w1:p1"), undefined);
  assert.equal(lastError.get(), undefined);
});

test("down keeps the data and ends the ask; up asks again at once; reset clears and stops", () => {
  holdActivity(S);
  frame([I("w1:p1")]);
  tick();
  setConnection("down");
  assert.equal(cur()?.items?.size, 1);
  setConnection("up");
  assert.equal(asks("team.activity"), 3);
  resetOnLogout();
  assert.equal(activities.get().size, 0);
  setConnection("up");
  tick(3);
  assert.equal(asks("team.activity"), 3);
});

test("LRU: three sessions keep two", () => {
  assert.equal(ACTIVITIES_MAX, 2);
  for (const s of ["a", "b", "c"]) { putTree(s, "w1:p1", "pi"); holdActivity(s); }
  assert.deepEqual([...activities.get().keys()], ["b", "c"]);
});

test("RoomPage holds the activity next to the feed (one counted hold per page)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("room/RoomPage.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{ holdActivity \} from "\.\.\/activitystore\.ts";/);
  assert.match(src, /useEffect\(\(\) => holdActivity\(session\), \[session\]\);/);
});

test("new refusal refs: teamactivity:<s> is swallowed by the activity store; old activity:<s> is not", () => {
  putTree("s2", "w1:p1", "pi");
  holdActivity(S); holdActivity("s2");
  fail("limit", "teamactivity:s2");
  assert.deepEqual([cur()?.loaded, activities.get().get("s2")?.loaded], [false, true]);
  assert.equal(lastError.get(), undefined, "routed error never reaches the banner");
  fail("failed", "activity:other");
  assert.equal(cur()?.loaded, false, "old ref does not settle activity waits");
  assert.equal(lastError.get()?.ref, "activity:other", "old ref is no longer swallowed as activity");
});
