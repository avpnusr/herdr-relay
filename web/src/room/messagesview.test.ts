// The pure logic of the Messages view [lc64 F5c]: rows oldest first, who gets an avatar, the clock, the body state, the strip's count, the 5-line fit.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import { fmtClock } from "../timelinelayout.ts";
import { messageRows, messagesBody, msgFits } from "./messagesview.ts";
import { personasOf } from "./roomview.ts";

const NOW = 1_800_000_000_000;
const pane = (id: string, name: string) => ({ paneId: id, tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: name });
const tree: SessionTree = { name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", "lead"), "w1:p2": pane("w1:p2", "backend"), "w1:p3": pane("w1:p3", "tests") } };
const who = (p: string): string => personasOf(tree).get(p)!.name;
const e = (o: Partial<FeedEntry> & { id: string }): FeedEntry => ({ at: NOW - 60_000, from: "s.lead", to: "s.backend", text: "hi", state: "confirmed", fromPane: "w1:p1", toPane: "w1:p2", ...o });
const feed = (entries: FeedEntry[], status: FeedState["status"] = "ok"): FeedState => ({ session: "s", status, entries });

test("rows are CHRONOLOGICAL: the oldest first, the newest last", () => {
  const rows = messageRows(feed([e({ id: "a", at: NOW - 300_000 }), e({ id: "c", at: NOW - 60_000 }), e({ id: "b", at: NOW - 120_000 })]), tree, undefined, NOW);
  assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c"]);
});
test("a confirmed row has the sender's persona (avatar) and the `Ada → Kit` head with the local clock", () => {
  const [r] = messageRows(feed([e({ id: "a" })]), tree, undefined, NOW);
  assert.equal(r!.head, `${who("w1:p1")} → ${who("w1:p2")}`);
  assert.equal(r!.time, fmtClock(NOW - 60_000));
  assert.equal(r!.avatar?.name, who("w1:p1"));
  assert.equal(r!.tag, undefined);
});
test("SPOOF: an unconfirmed row has NO avatar and the tag `unconfirmed`, the raw claimed name as head", () => {
  const { fromPane: _f, ...bare } = e({ id: "u", state: "unconfirmed", from: "s.lead" });
  for (const x of [bare, e({ id: "u", state: "unconfirmed", from: "s.lead" })]) {
    const [r] = messageRows(feed([x]), tree, undefined, NOW);
    assert.equal(r!.avatar, undefined);
    assert.equal("avatar" in r!, false);
    assert.equal(r!.tag, "unconfirmed");
    assert.match(r!.head, /^s\.lead → /);
  }
});
test("SPOOF: an unconfirmed message that claims a persona's own NAME as its sender still has no avatar", () => {
  const [r] = messageRows(feed([e({ id: "u", state: "unconfirmed", from: who("w1:p1"), fromPane: undefined } as never)]), tree, undefined, NOW);
  assert.equal(r!.head.startsWith(who("w1:p1")), true);
  assert.equal(r!.avatar, undefined);
});
test("a sent row has the tag `sent` and its sender's avatar; the word `verified` appears nowhere", () => {
  const rows = messageRows(feed([e({ id: "s", state: "sent", from: "s.backend", fromPane: "w1:p2", to: "s.lead", toPane: "w1:p1" }), e({ id: "u", state: "unconfirmed" })]), tree, undefined, NOW);
  const s = rows.find((r) => r.id === "s")!;
  assert.deepEqual([s.tag, s.avatar?.name], ["sent", who("w1:p2")]);
  assert.doesNotMatch(JSON.stringify(rows), /verified/i);
});
test("the filter narrows rows to a pane (sender or receiver)", () => {
  const f = feed([e({ id: "a" }), e({ id: "b", fromPane: "w1:p2", toPane: "w1:p1" }), e({ id: "c", fromPane: "w1:p1", toPane: "w1:p3" })]);
  assert.deepEqual(messageRows(f, tree, "w1:p2", NOW).map((r) => r.id), ["a", "b"]);
  assert.deepEqual(messageRows(f, tree, "w1:p3", NOW).map((r) => r.id), ["c"]);
});
test("hostile names and texts are passed through literally", () => {
  const evil = `<b>x</b> \u202eevil\u202c ${"\u0335".repeat(5000)}`;
  const [r] = messageRows(feed([e({ id: "h", state: "unconfirmed", from: evil, to: evil, text: evil, toPane: undefined } as never)]), tree, undefined, NOW);
  assert.equal(r!.text, evil);
  assert.equal(r!.head, `${evil} → ${evil}`);
});
test("row ids are unique in a feed (the server renames a repeated id), so they can be the React key", () => {
  const rows = messageRows(feed([e({ id: "a" }), e({ id: "b" }), e({ id: "c" })]), tree, undefined, NOW);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
});
test("messagesBody: no feed or loading -> loading; none -> none; ok without rows -> empty; rows -> rows", () => {
  assert.equal(messagesBody(undefined, 0), "loading");
  assert.equal(messagesBody(feed([], "loading"), 0), "loading");
  assert.equal(messagesBody(feed([], "none"), 0), "none");
  assert.equal(messagesBody(feed([], "ok"), 0), "empty");
  assert.equal(messagesBody(feed([e({ id: "a" })]), 1), "rows");
});
test("msgFits: short single lines fit; more than 5 lines, more than 300 units or a cut text do not", () => {
  assert.equal(msgFits("hello", false), true);
  assert.equal(msgFits("1\n2\n3\n4\n5", false), true);
  assert.equal(msgFits("1\n2\n3\n4\n5\n6", false), false);
  assert.equal(msgFits("x".repeat(300), false), true);
  assert.equal(msgFits("x".repeat(301), false), false);
  assert.equal(msgFits("short", true), false);
});
