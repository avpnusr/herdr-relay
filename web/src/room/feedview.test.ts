import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import { personasOf } from "./roomview.ts";
import { feedChips, feedRows } from "./feedview.ts";

const NOW = 1_800_000_000_000;
const pane = (id: string, name?: string) => ({ paneId: id, tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", ...(name !== undefined ? { agentName: name } : {}) });
const tree: SessionTree = { name: "s", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", "lead"), "w1:p2": pane("w1:p2", "backend"), "w1:p3": pane("w1:p3", "tests") } };
const who = (p: string): string => personasOf(tree).get(p)!.name;
const e = (o: Partial<FeedEntry> & { id: string }): FeedEntry => ({ at: NOW - 60_000, from: "s.lead", to: "s.backend", text: "hi", state: "confirmed", fromPane: "w1:p1", toPane: "w1:p2", ...o });
const feed = (entries: FeedEntry[], status: FeedState["status"] = "ok"): FeedState => ({ session: "s", status, entries });

test("rows are newest first (ties: the later entry first) with age, personas and labels", () => {
  const rows = feedRows(feed([e({ id: "a", at: NOW - 120_000 }), e({ id: "b", at: NOW - 60_000 }), e({ id: "c", at: NOW - 60_000 })]), tree, undefined, NOW);
  assert.deepEqual(rows.map((r) => r.id), ["c", "b", "a"]);
  assert.deepEqual(rows[0], { id: "c", at: NOW - 60_000, age: "1 min ago", fromLabel: who("w1:p1"), toLabel: who("w1:p2"), fromPersona: who("w1:p1"), toPersona: who("w1:p2"), state: "confirmed", text: "hi", truncated: false });
});
test("SPOOF: an unconfirmed row never has fromPersona, even with a stray fromPane; it shows the raw claimed name", () => {
  const { fromPane: _f, ...bare } = e({ id: "u", state: "unconfirmed", from: "s.lead" });
  for (const x of [bare, e({ id: "u", state: "unconfirmed", from: "s.lead" })]) {
    const [r] = feedRows(feed([x]), tree, undefined, NOW);
    assert.equal(r!.fromPersona, undefined);
    assert.equal("fromPersona" in r!, false);
    assert.equal(r!.fromLabel, "s.lead");
    assert.equal(r!.state, "unconfirmed");
    assert.equal(r!.toPersona, who("w1:p2"), "the receiver is the server's own pane");
  }
});
test("labels fall back to the raw names; a missing `to` gives no toLabel; hostile names stay literal", () => {
  const { to: _t, toPane: _tp, ...noTo } = e({ id: "a", from: "<b>x</b>", fromPane: "w1:p99" });
  const [r] = feedRows(feed([noTo]), tree, undefined, NOW);
  assert.deepEqual([r!.fromLabel, r!.fromPersona, r!.toLabel, r!.toPersona], ["<b>x</b>", undefined, undefined, undefined]);
  const [q] = feedRows(feed([e({ id: "b", to: "gone.role", toPane: "w1:p99" })]), tree, undefined, NOW);
  assert.deepEqual([q!.toLabel, q!.toPersona], ["gone.role", undefined]);
  assert.equal(feedRows(feed([e({ id: "c" })]), undefined, undefined, NOW)[0]!.fromLabel, "s.lead", "no tree: raw names");
});
test("the pane filter keeps rows from or to that pane; undefined keeps all", () => {
  const f = feed([e({ id: "a" }), e({ id: "b", fromPane: "w1:p2", toPane: "w1:p3" }), e({ id: "c", fromPane: "w1:p3", toPane: "w1:p1" })]);
  assert.deepEqual(feedRows(f, tree, "w1:p2", NOW).map((r) => r.id).sort(), ["a", "b"]);
  assert.deepEqual(feedRows(f, tree, "w1:p3", NOW).map((r) => r.id).sort(), ["b", "c"]);
  assert.equal(feedRows(f, tree, undefined, NOW).length, 3);
  assert.equal(feedRows(feed([e({ id: "u", state: "unconfirmed", fromPane: "w1:p3" })]), tree, "w1:p3", NOW).length, 0, "a stray fromPane of an unconfirmed row does not match");
});
test("loading, none and undefined give no rows and no chips", () => {
  for (const f of [undefined, feed([e({ id: "a" })], "loading"), feed([e({ id: "a" })], "none")]) {
    assert.deepEqual(feedRows(f, tree, undefined, NOW), []);
    assert.deepEqual(feedChips(f, tree), []);
  }
});
test("chips: only panes that appear in the entries, in the persona order of the tree; none without a tree", () => {
  const f = feed([e({ id: "a", fromPane: "w1:p3", toPane: "w1:p1" })]);
  assert.deepEqual(feedChips(f, tree), [{ pane: "w1:p1", name: who("w1:p1") }, { pane: "w1:p3", name: who("w1:p3") }]);
  assert.deepEqual(feedChips(f, undefined), []);
  assert.deepEqual(feedChips(feed([e({ id: "b", fromPane: "w1:p99", toPane: "w1:p98" })]), tree), []);
  assert.deepEqual(feedChips(feed([e({ id: "u", state: "unconfirmed", fromPane: "w1:p3", toPane: "w1:p2" })]), tree), [{ pane: "w1:p2", name: who("w1:p2") }], "a stray fromPane of an unconfirmed entry is ignored");
});
