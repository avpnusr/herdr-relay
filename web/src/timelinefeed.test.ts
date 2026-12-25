// [lc85 d1] Activity: the event list, the agent filter and the summary, all from the timeline answer the chart already draws. The view and CSS are pinned as source text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TimelineAnswer } from "../../src/shared/timeline.ts";
import { buildRows, GROUP_H, ROW_H } from "./timelinelayout.ts";
import { FEED_MAX, feedOf, feedText, fmtWhen, groupText, laneKey, laneRows, sessionCountsText, skippedText, workedCount } from "./timelinefeed.ts";

const T = new Date(2026, 11, 22, 12, 0).getTime();
const MIN = 60_000;
const answer = (over: Partial<TimelineAnswer> = {}): TimelineAnswer => ({
  from: T - 3_600_000, to: T, partial: false, reading: false, skipped: 0,
  lanes: [
    { group: "shop", role: "lead", bars: [{ s: T - 40 * MIN, e: T - 30 * MIN, n: 2, usd: 0 }], marks: [{ ts: T - 5 * MIN, kind: "blocked" }] },
    { group: "shop", role: "backend", bars: [{ s: T - 20 * MIN, e: T - 8 * MIN, n: 1, usd: 0, delegated: true, cancelled: true }], marks: [{ ts: T - 8 * MIN, kind: "finished" }] },
    { group: "docs", role: "tests", bars: [], marks: [] },
  ],
  links: [{ a: 0, as: T - 25 * MIN, b: 1, bs: T - 20 * MIN }],
  ...over,
});
const all = new Set([0, 1, 2]);

test("feedOf: work stretches, handoffs, needs-you and finished, newest first", () => {
  const f = feedOf(answer(), all);
  assert.deepEqual(f.events.map((e) => [e.kind, e.lane, e.ts]), [
    ["blocked", 0, T - 5 * MIN], ["finished", 1, T - 8 * MIN], ["work", 1, T - 20 * MIN], ["handoff", 0, T - 25 * MIN], ["work", 0, T - 40 * MIN],
  ]);
  assert.equal(f.total, 5);
  assert.equal(f.events[3]!.to, 1);
});

test("feedOf: only the chosen lanes; a handoff counts for either end", () => {
  assert.deepEqual(feedOf(answer(), new Set([1])).events.map((e) => e.kind), ["finished", "work", "handoff"]);
  assert.deepEqual(feedOf(answer(), new Set([2])).events, []);
});

test("feedOf: capped at 200, the total says how many there were", () => {
  const bars = Array.from({ length: 250 }, (_, i) => ({ s: T - i * MIN, e: T - i * MIN, n: 1, usd: 0 }));
  const f = feedOf(answer({ lanes: [{ group: "shop", role: "lead", bars, marks: [] }], links: [] }), new Set([0]));
  assert.equal(FEED_MAX, 200);
  assert.deepEqual([f.events.length, f.total, f.events[0]!.ts], [200, 250, T]);
});

test("feedText: what the record says, nothing more", () => {
  const [blocked, finished, work, handoff, first] = feedOf(answer(), all).events;
  const name = (lane: number): string => ["Milo", "Kit", "Pip"][lane]!;
  assert.equal(feedText(blocked!, name), "Needs you");
  assert.equal(feedText(finished!, name), "Finished");
  assert.equal(feedText(work!, name), "Activity for 12m, delegated, cancelled");
  assert.equal(feedText(handoff!, name), "Handoff to Kit");
  assert.equal(feedText(first!, name), "Activity for 10m");
});

test("fmtWhen: the clock today, else the date too", () => {
  assert.equal(fmtWhen(T, T), "12:00");
  assert.equal(fmtWhen(T - 86_400_000, T), "21 Dec 12:00");
});

test("laneKey tells groups and plain lanes apart; workedCount counts lanes with recorded work only", () => {
  const a = answer();
  assert.notEqual(laneKey(a.lanes[0]!), laneKey({ ...a.lanes[0]!, plain: true }));
  assert.notEqual(laneKey(a.lanes[0]!), laneKey({ ...a.lanes[0]!, group: "docs" }));
  assert.equal(workedCount(a), 2);
  assert.equal(workedCount(a, new Set([0])), 1, "only the lanes the filter shows");
  assert.equal(workedCount(a, new Set()), 0);
  assert.equal(groupText("shop", true), "shop (plain)");
  assert.equal(groupText("shop"), "shop");
});

test("laneRows keeps the lanes under their group header, from the top; a lane that is not there leaves the rows", () => {
  const rows = buildRows(answer());
  assert.deepEqual(laneRows(rows, new Set([1])).map((r) => [r.kind, r.group, r.y]), [["group", "shop", 0], ["lane", "shop", GROUP_H]]);
  assert.equal(laneRows(rows, new Set([9])), rows);
  assert.deepEqual(laneRows(rows, new Set([0, 1])).map((r) => [r.kind, r.group, r.y]), [["group", "shop", 0], ["lane", "shop", GROUP_H], ["lane", "shop", GROUP_H + ROW_H]], "several lanes, each under its header [lc98-f7]");
});

test("TimelineView [lc85 d1]: the explanation is in the page's data notice, the time zone is named, agent filter and list mode, no new loop", () => {
  const view = readFileSync(new URL("TimelineView.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("work/ActivityPage.tsx", import.meta.url), "utf8");
  assert.match(page, /<p data-testid="timeline-help">Times are your browser's local time/);
  assert.match(view, /resolvedOptions\(\)\.timeZone/);
  assert.match(view, /data-testid="timeline-agent"/);
  assert.match(view, /data-testid=\{`timeline-mode-\$\{m\.id\}`\}/);
  assert.match(view, /data-testid="timeline-feed"/);
  assert.match(view, /data-testid="timeline-summary"/);
  assert.match(view, /workedCount\(answer, shown\)/);
  assert.equal(view.match(/groupText\(/g)?.length, 3, "chart header, agent menu and List");
  assert.equal(view.match(/startTimeline\(/g)!.length, 1);
  assert.doesNotMatch(view, /\sstyle=|innerHTML/);
});

test("[lc89] event type filter: only the chosen kind, applied before the cap", () => {
  assert.deepEqual(feedOf(answer(), all, "blocked").events.map((e) => e.kind), ["blocked"]);
  assert.equal(feedOf(answer(), all, "handoff").total, 1);
  assert.equal(feedOf(answer(), all, "all").total, feedOf(answer(), all).total);
  const many = answer({ lanes: [{ group: "shop", role: "lead", bars: Array.from({ length: FEED_MAX + 5 }, (_, i) => ({ s: T - i, e: T, n: 1, usd: 0 })), marks: [{ ts: T - 10 * FEED_MAX, kind: "finished" }] }], links: [] });
  assert.equal(feedOf(many, new Set([0]), "finished").events.length, 1);
});

test("[lc89] skipped lines are said as lines, only when there are some", () => {
  assert.equal(skippedText(0), undefined);
  assert.equal(skippedText(1), "1 line was too long to read and was skipped.");
  assert.equal(skippedText(7), "7 lines were too long to read and were skipped.");
});

test("[lc89] session counts: today's recorded assignments and the reviews among them, nothing when there is nothing", () => {
  const now = new Date(2026, 11, 22, 12).getTime();
  const x = (kind: "task" | "review", ts: number) => ({ task: "t", worker: "w", from: "lead", by: "lead" as const, kind, title: "T", dependsOn: [], at: ts, state: "open" as const, recordedFor: true });
  const q = { state: "ok" as const, holdAll: false, skipped: 0, workers: [], assignments: [x("task", now - 1000), x("review", now - 2000), x("task", now - 86_400_000)] };
  assert.equal(sessionCountsText("shop", q, now), "shop, today: at least 2 assignments recorded, 1 of them a review.");
  assert.equal(sessionCountsText("shop", { ...q, assignments: [x("task", now - 1)] }, now), "shop, today: at least 1 assignment recorded.");
  assert.equal(sessionCountsText("shop", { ...q, assignments: [] }, now), undefined);
  assert.equal(sessionCountsText("shop", { ...q, state: "unreadable" as never }, now), undefined);
  assert.equal(sessionCountsText("shop", undefined, now), undefined);
});

test("[lc89] the view: the type filter drives chart and list, the skipped note and the counts are shown", () => {
  const view = readFileSync(new URL("TimelineView.tsx", import.meta.url), "utf8");
  assert.match(view, /data-testid="timeline-kind"/);
  assert.match(view, /feedOf\(answer, shown, kind\)/);
  const page = readFileSync(new URL("work/ActivityPage.tsx", import.meta.url), "utf8");
  for (const id of ["skipped", "counts", "partial", "reading", "marks-note"]) assert.match(page, new RegExp(`data-testid="timeline-${id}"`));
});
