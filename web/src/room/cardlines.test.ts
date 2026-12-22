import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_WINDOW_MS, type FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import { cardLines, cardMsgLabels, leadNameOf, lineOf } from "./cardlines.ts";

const NOW = 1_800_000_000_000;
const LEAD = "w1:p1";
const AG = "w1:p2";
const e = (o: Partial<FeedEntry> & { id: string }): FeedEntry => ({ at: NOW - 60_000, from: "s.lead", text: "hello", state: "confirmed", fromPane: LEAD, toPane: AG, ...o });
const feed = (entries: FeedEntry[], over: Partial<FeedState> = {}): FeedState => ({ session: "s", status: "ok", entries, leadPane: LEAD, version: "v", ...over });

test("fromLead: the newest confirmed message from the lead to this pane", () => {
  const r = cardLines(feed([e({ id: "a", at: NOW - 3000, text: "old" }), e({ id: "b", at: NOW - 1000, text: "new\nmore" })]), AG, NOW);
  assert.deepEqual(r.fromLead, { id: "b", at: NOW - 1000, line: "new more", full: "new\nmore", truncated: false });
  assert.equal(r.toLead, undefined);
});
test("SPOOF: an unconfirmed message claiming to be from the lead never makes a card line", () => {
  const { fromPane: _drop, ...bare } = e({ id: "x", from: "s.lead", state: "unconfirmed" });
  assert.equal(cardLines(feed([bare]), AG, NOW).fromLead, undefined);
  assert.equal(cardLines(feed([e({ id: "y", state: "unconfirmed" })]), AG, NOW).fromLead, undefined, "even with a stray fromPane");
});
test("the 12 h window: 13 h old is out, 11 h 59 min is in", () => {
  assert.equal(cardLines(feed([e({ id: "a", at: NOW - 13 * 3600_000 })]), AG, NOW).fromLead, undefined);
  assert.equal(cardLines(feed([e({ id: "a", at: NOW - CARD_WINDOW_MS - 1 })]), AG, NOW).fromLead, undefined);
  assert.equal(cardLines(feed([e({ id: "a", at: NOW - (12 * 3600_000 - 60_000) })]), AG, NOW).fromLead?.id, "a");
});
test("a message dated in the future (+10 min) is ignored; +4 min is clock skew and counts", () => {
  assert.equal(cardLines(feed([e({ id: "a", at: NOW + 600_000 })]), AG, NOW).fromLead, undefined);
  assert.equal(cardLines(feed([e({ id: "a", at: NOW + 240_000 })]), AG, NOW).fromLead?.id, "a");
});
test("the lead's own card, a missing leadPane (two unnamed pi panes) and a feed that is not ok give nothing", () => {
  assert.deepEqual(cardLines(feed([e({ id: "a" })]), LEAD, NOW), {});
  assert.deepEqual(cardLines(feed([e({ id: "a" })], { leadPane: undefined as never }), AG, NOW), {});
  const { leadPane: _l, ...noLead } = feed([e({ id: "a" })]);
  assert.deepEqual(cardLines(noLead, AG, NOW), {});
  assert.deepEqual(cardLines(feed([e({ id: "a" })], { status: "loading" }), AG, NOW), {});
  assert.deepEqual(cardLines(feed([e({ id: "a" })], { status: "none" }), AG, NOW), {});
  assert.deepEqual(cardLines(undefined, AG, NOW), {});
});
test("toLead: the agent's newest message to the lead; sent counts there but not for fromLead", () => {
  const out = e({ id: "o", from: "s.backend", fromPane: AG, toPane: LEAD, state: "sent", text: "status?" });
  const r = cardLines(feed([out]), AG, NOW);
  assert.equal(r.toLead?.line, "status?");
  assert.equal(r.fromLead, undefined);
  const sentFromLead = e({ id: "s", state: "sent" });
  assert.equal(cardLines(feed([sentFromLead]), AG, NOW).fromLead, undefined, "sent is not confirmed delivery");
  assert.equal(cardLines(feed([e({ id: "u", fromPane: AG, toPane: LEAD, state: "unconfirmed" })]), AG, NOW).toLead, undefined);
});
test("newest wins; on equal times the later entry wins; messages to another pane do not count", () => {
  const r = cardLines(feed([e({ id: "a", at: NOW - 100 }), e({ id: "b", at: NOW - 100 }), e({ id: "z", at: NOW - 5, toPane: "w1:p9" })]), AG, NOW);
  assert.equal(r.fromLead?.id, "b");
});
test("truncated follows the entry; hostile markup is returned literally", () => {
  const r = cardLines(feed([e({ id: "a", text: "<b>x</b> & more", truncated: true })]), AG, NOW);
  assert.deepEqual([r.fromLead?.line, r.fromLead?.truncated], ["<b>x</b> & more", true]);
});

test("lineOf: the whole text as one line (blocks joined by a space), trimmed", () => {
  assert.equal(lineOf("\n\n  hi\nsecond"), "hi second");
  assert.equal(lineOf("status?"), "status?");
  assert.equal(lineOf(""), "");
  assert.equal(lineOf(" \n\t\n"), "");
});
test("lineOf: 300 chars are cut to at most 120 units with an ellipsis; a short line is untouched", () => {
  const r = lineOf("a".repeat(300));
  assert.ok(r.length <= 120 && r.endsWith("…"));
  assert.equal(lineOf("b".repeat(120)), "b".repeat(120));
});
test("lineOf never ends on a lone high surrogate (emoji at the boundary)", () => {
  for (let pad = 116; pad <= 121; pad++) {
    const r = lineOf("x".repeat(pad) + "😀".repeat(5));
    assert.ok(r.length <= 120, `pad ${pad}`);
    assert.equal(/[\ud800-\udbff]…$/.test(r) || /[\ud800-\udbff]$/.test(r), false, `pad ${pad}`);
  }
});

test("cardMsgLabels: the wording is `message`, with the lead's name and the age; the text is passed through", () => {
  const r = cardMsgLabels({ fromLead: { id: "a", at: NOW - 5 * 60_000, line: "go", full: "go\nnow", truncated: true }, toLead: { id: "b", at: NOW - 30_000, line: "ok", full: "ok", truncated: false } }, "Milo", NOW);
  assert.deepEqual(r, {
    from: { label: "Latest message from Milo · 5 min ago", line: "go", full: "go\nnow", truncated: true },
    to: { label: "Latest message to Milo · just now", line: "ok", full: "ok", truncated: false },
  });
});
test("cardMsgLabels: no lines -> {}; an unknown age drops the age; never instruction/assigned/done", () => {
  assert.deepEqual(cardMsgLabels({}, "Milo", NOW), {});
  const r = cardMsgLabels({ fromLead: { id: "a", at: NOW + 200_000, line: "x", full: "x", truncated: false } }, "the lead", NOW);
  assert.equal(r.from?.label, "Latest message from the lead");
  const all = JSON.stringify(cardMsgLabels({ fromLead: { id: "a", at: NOW, line: "x", full: "x", truncated: false }, toLead: { id: "b", at: NOW, line: "y", full: "y", truncated: false } }, "Milo", NOW));
  assert.doesNotMatch(all, /instruction|assigned|done/i);
});
test("leadNameOf: the persona name of the feed's leadPane; the fallback `the lead`", () => {
  const tree = { name: "s", instance: "i", workspaces: [], panes: { [LEAD]: { paneId: LEAD, tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: "lead" } } };
  assert.equal(leadNameOf(feed([]), tree), "Milo");
  assert.equal(leadNameOf(feed([]), undefined), "the lead");
  assert.equal(leadNameOf(undefined, tree), "the lead");
  assert.equal(leadNameOf(feed([], { leadPane: "w9:p9" }), tree), "the lead");
});
test("the lead's own card stays empty even for a message lead -> lead", () => {
  assert.deepEqual(cardLines(feed([e({ id: "self", fromPane: LEAD, toPane: LEAD })]), LEAD, NOW), {});
});
