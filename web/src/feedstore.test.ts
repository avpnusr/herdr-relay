import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { feedFrame, type FeedEntry } from "../../src/shared/teamfeed.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { containersStatus } from "./containers.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection } from "./store.ts";
import { feedOf, feeds, FEED_POLL_MS, holdFeed, patchFeedModel } from "./feedstore.ts";
import { asks, putTree, rig, setup, setVisible, teardown } from "./teampolltest.ts";

const S = "s1";
const E = (n: number): FeedEntry => ({ id: `m${n}`, at: n, from: "s1.lead", text: `t${n}`, state: "confirmed" });
const frame = (entries: FeedEntry[], version = "v1", session = S, leadPane?: string): void =>
  applyServerMsg(feedFrame(session, { entries, version, ...(leadPane !== undefined ? { leadPane } : {}) }) as ServerMsg);
const same = (version = "v1"): void => applyServerMsg(feedFrame(S, { same: true, version }) as ServerMsg);
const fail = (code: string, ref?: string): void => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) } as ServerMsg);
const cur = () => feedOf(feeds.get(), S);
const tick = (n = 1): void => mock.timers.tick(FEED_POLL_MS * n);

beforeEach(() => { setup(); putTree(S, "w1:p1", "pi"); });
afterEach(teardown);

test("hold asks once; the answer keeps leadPane only when it is a string", () => {
  holdFeed(S);
  assert.deepEqual(rig.sent, [{ t: "team.messages", session: S }]);
  assert.equal(cur()?.status, "loading");
  frame([E(1)], "v1", S, "w1:p1");
  assert.deepEqual([cur()?.status, cur()?.entries, cur()?.leadPane, cur()?.version], ["ok", [E(1)], "w1:p1", "v1"]);
  applyServerMsg({ t: "team.messages", session: S, entries: [E(2)], leadPane: 5, version: "v2" } as never);
  assert.equal("leadPane" in cur()!, false);
  assert.deepEqual(cur()?.entries, [E(2)]);
});

test("no ask for an unknown tree, an empty instance or a container session: state none, nothing sent", () => {
  holdFeed("nope");
  assert.equal(feedOf(feeds.get(), "nope")?.status, "none");
  putTree("e1", "w1:p1", "pi", "");
  holdFeed("e1");
  assert.equal(feedOf(feeds.get(), "e1")?.status, "none");
  putTree("c1", "w1:p1", "pi");
  containersStatus.set({ enabled: true, ok: true, containerSessions: ["c1"] });
  holdFeed("c1");
  assert.equal(feedOf(feeds.get(), "c1")?.status, "none");
  assert.equal(asks("team.messages"), 0);
});

test("single start site: three users cause ONE ask and ONE timer; the last release clears and stops", () => {
  const started = mock.method(globalThis, "setInterval");
  const stopped = mock.method(globalThis, "clearInterval");
  const a = holdFeed(S); const b = holdFeed(S); const c = holdFeed(S);
  assert.equal(started.mock.callCount(), 1, "ONE timer for three users");
  assert.equal(asks("team.messages"), 1);
  frame([E(1)]);
  tick();
  assert.equal(asks("team.messages"), 2);
  frame([E(1)]);
  a(); a(); b();
  tick();
  assert.equal(asks("team.messages"), 3);
  frame([E(1)]);
  c();
  assert.equal(stopped.mock.callCount(), 1, "the last release stops the timer");
  assert.equal(cur(), undefined);
  tick(3);
  assert.equal(asks("team.messages"), 3);
});

test("ticks every 5 s; paused while hidden; visible again asks at once; an unanswered ask blocks the tick", () => {
  holdFeed(S);
  mock.timers.tick(FEED_POLL_MS - 1);
  tick();
  assert.equal(asks("team.messages"), 1, "in flight: nothing sent");
  frame([E(1)]);
  tick();
  assert.equal(asks("team.messages"), 2);
  frame([E(1)]);
  rig.visible = false;
  tick(3);
  assert.equal(asks("team.messages"), 2);
  setVisible(true);
  assert.equal(asks("team.messages"), 3);
});

test("version is sent after the first answer; same keeps the entries (same array) and status ok", () => {
  holdFeed(S);
  frame([E(1)], "v9");
  const before = cur()!.entries;
  tick();
  assert.deepEqual(rig.sent[1], { t: "team.messages", session: S, version: "v9" });
  same("v9");
  assert.equal(cur()!.entries, before);
  assert.equal(cur()!.status, "ok");
});

test("a frame for an unheld session is ignored; garbage is filtered; 250 entries keep the last 200", () => {
  holdFeed(S);
  frame([E(1)], "v1", "other");
  assert.equal(feeds.get().size, 1);
  applyServerMsg({ t: "team.messages", session: S, entries: {}, version: "v1" } as never);
  applyServerMsg({ t: "team.messages", session: S, entries: [E(1)], version: "" } as never);
  assert.equal(cur()?.status, "loading");
  frame([{ id: 1 }, null, { ...E(2), extra: 1 }, E(3), "x"] as never);
  assert.deepEqual(cur()?.entries, [E(3)]);
  frame(Array.from({ length: 250 }, (_, i) => E(i)));
  assert.equal(cur()!.entries.length, 200);
  assert.equal(cur()!.entries[0]!.at, 50);
});

test("errors never reach lastError: bare feed ends loading, feed:<s> only that session; no_conversation clears, limit keeps", () => {
  putTree("s2", "w1:p1", "pi");
  holdFeed(S); holdFeed("s2");
  fail("limit", "feed:s2");
  assert.deepEqual([cur()?.status, feedOf(feeds.get(), "s2")?.status], ["loading", "none"]);
  fail("failed", "feed:other");
  assert.equal(cur()?.status, "loading");
  fail("bad_request", "feed");
  assert.equal(cur()?.status, "none");
  frame([E(1)]);
  fail("limit", `feed:${S}`);
  assert.deepEqual([cur()?.status, cur()?.entries], ["ok", [E(1)]]);
  fail("no_conversation", `feed:${S}`);
  assert.deepEqual([cur()?.status, cur()?.entries, cur()?.version], ["none", [], undefined]);
  assert.equal(lastError.get(), undefined);
});

test("down keeps the data and ends the ask; up asks again at once; reset clears and stops", () => {
  holdFeed(S);
  frame([E(1)]);
  tick();
  setConnection("down");
  assert.deepEqual([cur()?.status, cur()?.entries], ["ok", [E(1)]]);
  setConnection("up");
  assert.equal(asks("team.messages"), 3);
  resetOnLogout();
  assert.equal(feeds.get().size, 0);
  setConnection("up");
  tick(3);
  assert.equal(asks("team.messages"), 3);
});

test("LRU: three sessions keep two", () => {
  for (const s of ["a", "b", "c"]) { putTree(s, "w1:p1", "pi"); holdFeed(s); }
  assert.deepEqual([...feeds.get().keys()], ["b", "c"]);
});

test("[lc76] models: kept per item, a bad item never rejects the answer, kept on `same`, gone when the next answer has none", () => {
  holdFeed(S);
  const used = { provider: "radius", model: "glm-5.3" };
  applyServerMsg({ t: "team.messages", session: S, entries: [E(1)], models: [{ pane: "nope" }, { pane: "w1:p1", used }], version: "v1" } as never);
  assert.deepEqual([cur()?.status, cur()?.entries, cur()?.models], ["ok", [E(1)], [{ pane: "w1:p1", used }]]);
  tick();
  same("v1");
  assert.deepEqual(cur()?.models, [{ pane: "w1:p1", used }]);
  tick();
  applyServerMsg({ t: "team.messages", session: S, entries: [E(1)], models: "junk", version: "v2" } as never);
  assert.equal("models" in cur()!, false);
});

test("[lc76] a second hold joins: it asks again only while the feed is unanswered, and giving it back keeps the data", () => {
  holdFeed("late"); // no tree yet: nothing can be sent
  let again = holdFeed("late");
  assert.equal(asks("team.messages"), 0);
  again();
  putTree("late", "w1:p1", "pi");
  again = holdFeed("late"); // the tree arrived
  assert.equal(asks("team.messages"), 1);
  frame([E(1)], "v1", "late", "w1:p1");
  again();
  holdFeed("late"); // the tree's instance changed
  assert.equal(asks("team.messages"), 1, "an answered feed is not asked again");
  assert.deepEqual([feedOf(feeds.get(), "late")?.status, feedOf(feeds.get(), "late")?.leadPane], ["ok", "w1:p1"]);
});

test("[lc90 r2f] a patch that changes `pending` drops the version, so the next poll gets the server's truth; a late `same` does not bring it back", () => {
  const to = { provider: "openai-codex", model: "gpt-6", at: 5 };
  holdFeed(S);
  applyServerMsg({ t: "team.messages", session: S, entries: [E(1)], models: [{ pane: "w1:p1", used: { provider: "radius", model: "claude-sonnet-4-6" } }], version: "v1" } as never);
  patchFeedModel(S, "w1:p1", { used: { provider: "radius", model: "claude-opus-4-6" } });
  assert.equal(cur()?.version, "v1", "a confirmed model that replaces the server's keeps it");
  tick(); // asked with v1, answer still on the way
  patchFeedModel(S, "w1:p1", { pending: to });
  assert.equal(cur()?.version, undefined);
  same("v1");
  assert.equal(cur()?.version, undefined);
  tick();
  assert.deepEqual(rig.sent.at(-1), { t: "team.messages", session: S });
  applyServerMsg({ t: "team.messages", session: S, entries: [E(1)], models: [{ pane: "w1:p1", pending: to }], version: "v2" } as never);
  patchFeedModel(S, "w1:p1", { pending: undefined });
  assert.equal(cur()?.version, undefined, "a removal too");
});

test("[lc90 r4] a confirmed model for an agent the server knows none of drops the version: the next full answer decides", () => {
  holdFeed(S);
  frame([E(1)], "v1");
  patchFeedModel(S, "w1:p1", { used: { provider: "radius", model: "claude-opus-4-6" } });
  assert.equal(cur()?.version, undefined);
  tick();
  assert.deepEqual(rig.sent.at(-1), { t: "team.messages", session: S });
  frame([E(1)], "v1");
  assert.equal(cur()?.models?.find((m) => m.pane === "w1:p1")?.used, undefined);
});
