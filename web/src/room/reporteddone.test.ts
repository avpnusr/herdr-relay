// lc67 D3a: "Reported done (not recorded)": a confirmed agent-to-lead `DONE <task>` message in the team feed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reportedDoneOf } from "./reporteddone.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";

const e = (o: Partial<FeedEntry> & { text: string }): FeedEntry => ({ id: "m" + Math.random(), at: 1000, from: "acme.frontend", to: "acme.lead", fromPane: "w1:p2", toPane: "w1:p1", state: "confirmed", ...o });
const ok = (feed: FeedEntry[]) => reportedDoneOf(feed, "w1:p2", "w1:p1");

test("a confirmed DONE from the pane to the lead: its task and time", () => {
  assert.deepEqual(ok([e({ text: "DONE t12 | abc123 | 4 tests", at: 5000 })]), { task: "t12", at: 5000 });
});

test("the newest qualifying entry wins, whatever the feed's order", () => {
  const feed = [e({ text: "DONE t1", at: 9000 }), e({ text: "DONE t2", at: 3000 }), e({ text: "DONE t3", at: 12000 })];
  assert.deepEqual(ok(feed), { task: "t3", at: 12000 });
  assert.deepEqual(ok([...feed].reverse()), { task: "t3", at: 12000 });
});

test("unconfirmed or sent entries never qualify", () => {
  assert.equal(ok([e({ text: "DONE t1", state: "unconfirmed" })]), undefined);
  assert.equal(ok([e({ text: "DONE t1", state: "sent" })]), undefined);
  assert.deepEqual(ok([e({ text: "DONE t1", at: 100 }), e({ text: "DONE t2", at: 900, state: "unconfirmed" })]), { task: "t1", at: 100 });
});

test("another pane, the other direction, a missing pane, or no lead pane: nothing", () => {
  assert.equal(ok([e({ text: "DONE t1", fromPane: "w1:p3" })]), undefined);
  assert.equal(ok([e({ text: "DONE t1", fromPane: "w1:p1", toPane: "w1:p2" })]), undefined, "the lead's own DONE to the worker");
  assert.equal(ok([e({ text: "DONE t1", toPane: "w1:p3" })]), undefined, "to another worker");
  assert.equal(ok([e({ text: "DONE t1", fromPane: undefined })]), undefined);
  assert.equal(ok([e({ text: "DONE t1", toPane: undefined })]), undefined);
  assert.equal(reportedDoneOf([e({ text: "DONE t1", toPane: undefined })], "w1:p2", undefined), undefined, "an undefined lead never matches an undefined toPane");
  assert.equal(reportedDoneOf([e({ text: "DONE t1" })], "w1:p2", undefined), undefined);
});

test("the first token is exactly DONE", () => {
  for (const t of ["done t1", "Done t1", "DONEt1", "DONE: t1", "xDONE t1", "I am DONE t1", "\u200bDONE t1", "DONE\u00a0t1", "D\u00d3NE t1", ""]) assert.equal(ok([e({ text: t })]), undefined, JSON.stringify(t));
  assert.deepEqual(ok([e({ text: "  DONE\tt1\n more" })]), { task: "t1", at: 1000 }, "ASCII blanks around and between tokens");
});

test("the second token must be a task id by the queue's own rule", () => {
  for (const t of ["DONE", "DONE ", "DONE ../x", "DONE .hidden", "DONE -x", "DONE a/b", "DONE t1;rm", "DONE t1,", "DONE " + "a".repeat(61), "DONE \u202Et1", "DONE __proto__", "DONE _x"]) assert.equal(ok([e({ text: t })]), undefined, JSON.stringify(t));
  for (const t of ["DONE t1", "DONE 12", "DONE a.b_c-d", "DONE " + "a".repeat(60), "DONE a__proto__"]) assert.notEqual(ok([e({ text: t })]), undefined, t);
  assert.equal(ok([e({ text: "DONE my task" })])?.task, "my", "the SECOND TOKEN is the task: a spaced name is read up to the first blank");
});

test("malformed input is skipped and never throws", () => {
  const bad = [null, undefined, 5, "x", [], {}, { text: 5 }, { text: "DONE t1", state: "confirmed", fromPane: "w1:p2", toPane: "w1:p1", at: NaN }, { text: "DONE t1", state: "confirmed", fromPane: "w1:p2", toPane: "w1:p1" }, { text: "DONE t1", state: "confirmed", fromPane: "w1:p2", toPane: "w1:p1", at: -5 }];
  const good = e({ text: "DONE t9", at: 7 });
  assert.deepEqual(ok([...bad, good] as unknown as FeedEntry[]), { task: "t9", at: 7 });
  for (const f of [undefined, null, 5, "DONE t1", {}, { length: 1, 0: good }]) assert.equal(reportedDoneOf(f as unknown as FeedEntry[], "w1:p2", "w1:p1"), undefined);
});

test("a 10k-char text is read only at its start; the input is not changed", () => {
  const big = e({ text: "DONE t1 " + "x".repeat(10_000) });
  const feed = Object.freeze([Object.freeze(big)]) as unknown as FeedEntry[];
  assert.deepEqual(ok(feed), { task: "t1", at: 1000 });
  assert.equal(ok([e({ text: " ".repeat(10_000) + "DONE t1" })]), undefined);
});

test("an empty feed, or a feed with no match: undefined", () => {
  assert.equal(ok([]), undefined);
  assert.equal(ok([e({ text: "hello" })]), undefined);
});
