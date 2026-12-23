// lc89 §13: daily and weekly spending from the timeline answer. A stretch counts on the day it started; a day only partly in the window is marked; incomplete stays said.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spendTrend, trendValue } from "./spendtrend.ts";
import type { TimelineAnswer, TimelineBar } from "../../src/shared/timeline.ts";

const at = (d: number, h = 12): number => new Date(2026, 11, d, h).getTime(); // December 2026: the 14th is a Monday
const bar = (s: number, usd: number, e = s + 1000): TimelineBar => ({ s, e, n: 1, usd });
const answer = (from: number, to: number, ...bars: TimelineBar[]): TimelineAnswer => ({ from, to, partial: false, reading: false, skipped: 0, links: [], lanes: [{ group: "shop", role: "backend", marks: [], bars }] });

test("daily: every local day of the window, a stretch on its START day, the cut first day and the running last day marked", () => {
  const rows = spendTrend(answer(at(15), at(17, 9), bar(at(15, 13), 1), bar(at(15, 23), 2, at(16, 2)), bar(at(17, 8), 0.5)), "day");
  assert.deepEqual(rows.map((r) => [r.label, r.usd, r.part]), [["Tue 15 Dec", 3, true], ["Wed 16 Dec", 0, false], ["Thu 17 Dec", 0.5, true]]);
});

test("a stretch that began before the window keeps its own start day, marked as partial", () => {
  const rows = spendTrend(answer(at(15, 0), at(15, 18), bar(at(14, 23), 4, at(15, 1))), "day");
  assert.deepEqual(rows.map((r) => [r.label, r.usd, r.part]), [["Mon 14 Dec", 4, true], ["Tue 15 Dec", 0, true]]);
});

test("weekly: weeks start on Monday", () => {
  const rows = spendTrend(answer(at(12), at(22), bar(at(13), 1), bar(at(14), 2), bar(at(20), 3), bar(at(21), 4)), "week");
  assert.deepEqual(rows.map((r) => [r.label, r.usd, r.part]), [["Week of 7 Dec", 1, true], ["Week of 14 Dec", 5, false], ["Week of 21 Dec", 4, true]]);
});

test("trendValue: a tiny cost is not $0.00; no cost is no number, and with missing data not even that", () => {
  assert.equal(trendValue(2, false), "$2.00");
  assert.equal(trendValue(0.001, true), "< $0.01");
  assert.equal(trendValue(0, false), "no cost recorded");
  assert.equal(trendValue(0, true), "—");
});

test("the card: the same snapshot, no request of its own, says how a day counts, keeps incomplete, no style attribute", () => {
  const src = readFileSync(new URL("SpendTrend.tsx", import.meta.url), "utf8");
  assert.match(src, /A stretch of work counts on the day it started\./);
  assert.match(src, /incomplete/);
  assert.match(src, /<progress /);
  assert.doesNotMatch(src, /\sstyle=|startTimeline|timeline\.get|setInterval/);
  assert.match(readFileSync(new URL("AgentSpendCard.tsx", import.meta.url), "utf8"), /<SpendTrend answer=\{snap\.answer\}/);
});
