// The conversation view [lc64 F5b]: the pure helpers (state, stick-to-bottom), the items as the view gets them (hostile text, tool groups, unconfirmed messages), and the poller hold the view owns.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { threadFrame, type FeedEntry, type ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { ServerMsg } from "../../../src/shared/protocol.ts";
import type { FeedState } from "../feedstore.ts";
import { applyServerMsg } from "../store.ts";
import { asks, putTree, rig, setup, teardown } from "../teampolltest.ts";
import { holdThread, THREAD_POLL_MS, threadOf, threads, type ThreadState } from "../threadstore.ts";
import { convBody, shouldStick, STICK_PX } from "./convview.ts";
import { threadItems } from "./threadview.ts";

const st = (status: ThreadState["status"], entries: ThreadEntry[] = []): ThreadState => ({ key: "k", status, entries, more: false });
const A: ThreadEntry = { k: "assistant", at: 1, text: "hi" };

test("convBody: nothing yet and loading-without-entries are `loading`; none; ok without entries is `empty`; entries (even while re-asking) are `items`", () => {
  assert.equal(convBody(undefined), "loading");
  assert.equal(convBody(st("loading")), "loading");
  assert.equal(convBody(st("none")), "none");
  assert.equal(convBody(st("ok")), "empty");
  assert.equal(convBody(st("ok", [A])), "items");
  assert.equal(convBody(st("loading", [A])), "items");
});
test("shouldStick: at the bottom and within 24 px yes; scrolled up no", () => {
  assert.equal(STICK_PX, 24);
  assert.equal(shouldStick(600, 400, 1000), true);
  assert.equal(shouldStick(577, 400, 1000), true); // 23 px above the bottom
  assert.equal(shouldStick(576, 400, 1000), true); // exactly 24
  assert.equal(shouldStick(575, 400, 1000), false);
  assert.equal(shouldStick(0, 400, 1000), false);
  assert.equal(shouldStick(0, 400, 300), true); // nothing to scroll
});
const tree: SessionTree = { name: "s", instance: "i", workspaces: [], panes: {
  "w1:p1": { paneId: "w1:p1", tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: "lead" },
  "w1:p2": { paneId: "w1:p2", tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: "frontend" },
} };
const fe = (id: string, state: FeedEntry["state"], over: Partial<FeedEntry> = {}): FeedEntry => ({ id, at: 1, from: "acme.lead", to: "acme.frontend", toPane: "w1:p2", text: "x", state, ...over } as FeedEntry);
const feed = (entries: FeedEntry[]): FeedState => ({ session: "s", status: "ok", entries, leadPane: "w1:p1" });

test("hostile text reaches the view as the literal string (markup, bidi override, 5000 combining marks)", () => {
  const evil = `<b>x</b><img src=x onerror=alert(1)> \u202eevil\u202c a${"\u0335".repeat(5000)}`;
  const items = threadItems([{ k: "assistant", at: 1, text: evil }, { k: "you", at: 2, text: evil }, { k: "msg-in", at: 3, id: "m", from: evil, text: evil }], feed([fe("m", "confirmed", { fromPane: "w1:p1" })]), tree, "w1:p2");
  assert.equal(items.length, 3);
  for (const i of items) assert.equal("text" in i ? i.text : "", evil);
});
test("a tool named __proto__ or constructor is a plain name in the group, its gist is kept as text", () => {
  const items = threadItems([{ k: "tool", at: 1, name: "__proto__", gist: "<i>g</i>" }, { k: "tool", at: 2, name: "constructor" }, { k: "tool", at: 3, name: "__proto__" }], undefined, tree, "w1:p2");
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], { kind: "tools", at: 1, count: 3, summary: "__proto__ ×2, constructor", items: [{ name: "__proto__", gist: "<i>g</i>" }, { name: "constructor" }, { name: "__proto__" }] });
});
test("an unconfirmed message in has the flag and no persona; a confirmed one shows the persona name", () => {
  const e: ThreadEntry[] = [{ k: "msg-in", at: 1, id: "u", from: "acme.lead", text: "SPOOF" }, { k: "msg-in", at: 2, id: "c", from: "acme.lead", text: "real" }];
  const f = feed([fe("u", "unconfirmed", { toPane: "w1:p2" }), fe("c", "confirmed", { fromPane: "w1:p1", text: "real" })]);
  const [u, c] = threadItems(e, f, tree, "w1:p2");
  assert.deepEqual([u?.kind === "msg" && u.unconfirmed, u?.kind === "msg" && u.persona], [true, undefined]);
  assert.deepEqual([c?.kind === "msg" && c.unconfirmed, c?.kind === "msg" && c.persona], [false, "Milo"]);
});

beforeEach(() => { setup(); putTree("s1", "w1:p1", "pi"); });
afterEach(teardown);

test("the view's hold: mounting sends one pane.thread with the tree's instance, the release stops the poll and the store clears", () => {
  const release = holdThread("s1", "w1:p1"); // what ConversationView's effect does on mount
  assert.equal(asks("pane.thread"), 1);
  assert.deepEqual(rig.sent[0], { t: "pane.thread", session: "s1", pane: "w1:p1", instance: "inst-1" });
  applyServerMsg(threadFrame("s1", "w1:p1", { entries: [A], more: false, version: "v1" }) as ServerMsg);
  assert.equal(threadOf(threads.get(), "s1", "w1:p1")?.status, "ok");
  release(); // unmount: the drawer closed
  mock.timers.tick(THREAD_POLL_MS * 5);
  assert.equal(asks("pane.thread"), 1, "no ask after the release");
  assert.equal(threadOf(threads.get(), "s1", "w1:p1"), undefined, "the text is dropped with the last release");
});
