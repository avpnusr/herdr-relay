// lc65 A3a2: shared activity frame builder and closed isActivityItem guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTIVITY_ANSWER_MAX, activityFrame, isActivityItem, type ActivityItem } from "./teamactivity.ts";

const valid = (): ActivityItem => ({
  pane: "w1:p1", at: 1700, recent: Array(12).fill(0), hourly: Array(24).fill(0),
  counts: { tools: 1, replies: 2, prompts: 3, msgIn: 4, msgOut: 5 },
  last: { at: 1700, summary: "Ran 1 command" },
});

test("isActivityItem accepts a valid item and rejects closed-shape violations", () => {
  assert.equal(ACTIVITY_ANSWER_MAX, 64 * 1024);
  assert.equal(isActivityItem(valid()), true);
  assert.equal(isActivityItem({ pane: "w1:p1", recent: Array(12).fill(0), hourly: Array(24).fill(0), counts: { tools: 0, replies: 0, prompts: 0, msgIn: 0, msgOut: 0 } }), true, "at and last are optional");
  const { pane: _p, ...noPane } = valid();
  assert.equal(isActivityItem(noPane), false, "missing key");
  assert.equal(isActivityItem({ ...valid(), extra: 1 }), false, "extra key");
  assert.equal(isActivityItem({ ...valid(), recent: Array(11).fill(0) }), false, "recent length 11");
  assert.equal(isActivityItem({ ...valid(), hourly: Array(23).fill(0) }), false, "hourly length 23");
  const neg = valid(); neg.recent[0] = -1; assert.equal(isActivityItem(neg), false, "negative");
  const nan = valid(); nan.counts.tools = NaN; assert.equal(isActivityItem(nan), false, "NaN");
  assert.equal(isActivityItem({ ...valid(), at: Infinity }), false, "non-finite at");
  assert.equal(isActivityItem({ ...valid(), counts: { tools: 0, replies: 0, prompts: 0, msgIn: 0 } }), false, "missing count");
  assert.equal(isActivityItem({ ...valid(), counts: { ...valid().counts, extra: 0 } }), false, "extra count");
  assert.equal(isActivityItem({ ...valid(), last: { at: 1700 } }), false, "last missing summary");
  assert.equal(isActivityItem({ ...valid(), last: { at: 1700, summary: "x", extra: 1 } }), false, "last extra key");
  assert.equal(isActivityItem({ ...valid(), since: 1600 }), true, "since optional finite number");
  assert.equal(isActivityItem({ ...valid(), since: Infinity }), false, "since non-finite");
  assert.equal(isActivityItem({ ...valid(), since: "1600" }), false, "since must be a number");
  const withProto = JSON.parse(JSON.stringify(valid()).slice(0, -1) + ',"__proto__":{}}');
  assert.equal(isActivityItem(withProto), false, "own __proto__ key is an extra key");
  assert.equal(isActivityItem(null), false);
  assert.equal(isActivityItem("x"), false);
  assert.doesNotThrow(() => isActivityItem(undefined));
});

test("activityFrame builds closed key-by-key literals", () => {
  const items = [valid()];
  const full = activityFrame("s1", { items, version: "abc" });
  assert.deepEqual(full, { t: "team.activity", session: "s1", items, version: "abc" });
  assert.deepEqual(Object.keys(full).sort(), ["items", "session", "t", "version"]);
  const withExtra = activityFrame("s1", { items, version: "abc", extra: 1 } as never);
  assert.deepEqual(withExtra, { t: "team.activity", session: "s1", items, version: "abc" });
  const same = activityFrame("s1", { same: true, version: "v" });
  assert.deepEqual(same, { t: "team.activity", session: "s1", same: true, version: "v" });
  const sameExtra = activityFrame("s1", { same: true, version: "v", items } as never);
  assert.deepEqual(sameExtra, { t: "team.activity", session: "s1", same: true, version: "v" });
});

test("lc85-b7 isActivityItem: last.newest is optional and must be a string like summary", () => {
  assert.equal(isActivityItem({ ...valid(), last: { at: 1700, summary: "Read 3 times", newest: "Ran 1 command" } }), true);
  for (const bad of [5, null, true, [], {}]) {
    assert.equal(isActivityItem({ ...valid(), last: { at: 1700, summary: "x", newest: bad } }), false, `newest ${JSON.stringify(bad)}`);
  }
  assert.equal(isActivityItem({ ...valid(), last: { at: 1700, summary: "x", newest: "", extra: 1 } }), false, "extra key still refused");
});
