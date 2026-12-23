// [lc65 C2] The pure side of the activity displays: bar levels, the card row and the drawer block.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ActivityItem } from "../../../src/shared/teamactivity.ts";
import { barLevels, cardActivity, lastSeen } from "./activityview.ts";

const NOW = new Date(2026, 11, 20, 15, 30).getTime(); // local time: the hour labels follow the browser's zone
const HOUR = 3_600_000;
const counts = (tools: number, replies: number) => ({ tools, replies, prompts: 5, msgIn: 6, msgOut: 7 });
const item = (o: Partial<ActivityItem> = {}): ActivityItem => ({ pane: "w1:p1", recent: Array(12).fill(0), hourly: Array(24).fill(0), counts: { tools: 0, replies: 0, prompts: 0, msgIn: 0, msgOut: 0 }, ...o });
const withRecent = (...tail: number[]): number[] => [...Array(12 - tail.length).fill(0), ...tail];

test("barLevels: 0 is a flat baseline, 8 steps, the scale floor is 4 so one action is never a peak", () => {
  assert.deepEqual(barLevels([0, 1, 4]), [0, 2, 7]); // 4 reaches the floor scale: a full bar
  assert.deepEqual(barLevels([0, 1, 4, 8]), [0, 1, 4, 7]); // 8 raises the scale
  assert.deepEqual(barLevels([1]), [2]);
  assert.deepEqual(barLevels([0, 0]), [0, 0]);
  assert.deepEqual(barLevels([2, 16, 8]), [1, 7, 4]); // max 16 -> 2/16*7 = 0.9 -> at least 1 for a non-zero value
  assert.deepEqual(barLevels([]), []);
  for (const l of barLevels([0, 1, 2, 3, 5, 9, 100])) assert.ok(Number.isInteger(l) && l >= 0 && l <= 7);
});

test("cardActivity: undefined item = no data (the card keeps its status line)", () => {
  assert.equal(cardActivity(undefined, NOW), undefined);
});

test("cardActivity: 12 bars; summary + age; hour line from the last 6 buckets", () => {
  const a = cardActivity(item({ recent: withRecent(0, 0, 3, 0, 4, 1, 0), last: { at: NOW - 2 * 60_000, summary: "Edited 3 times" } }), NOW)!;
  assert.equal(a.bars.length, 12);
  assert.equal(a.summary, "Edited 3 times · 2 min ago");
  assert.equal(a.hourLine, "8 actions in the last hour"); // the last 6 buckets: 0+3+0+4+1+0
});

test("cardActivity: hour line counts exactly the last 6 buckets; the singular; absent at 0", () => {
  const r = Array(12).fill(0); r[5] = 9; r[6] = 1; // index 5 is the 7th from the end: not counted
  assert.equal(cardActivity(item({ recent: r }), NOW)!.hourLine, "1 action in the last hour");
  assert.equal(cardActivity(item({ recent: withRecent(2, 0, 0, 0, 0, 4) }), NOW)!.hourLine, "6 actions in the last hour");
  assert.equal(cardActivity(item(), NOW)!.hourLine, undefined);
});

test("cardActivity: the summary needs `last` within 24 h and a readable age", () => {
  assert.equal(cardActivity(item(), NOW)!.summary, undefined);
  assert.equal(cardActivity(item({ last: { at: NOW - 25 * HOUR, summary: "Old" } }), NOW)!.summary, undefined);
  assert.equal(cardActivity(item({ last: { at: NOW - 23 * HOUR, summary: "Ran 4 commands" } }), NOW)!.summary, "Ran 4 commands · 23 h ago");
  assert.equal(cardActivity(item({ last: { at: NOW + 10 * 60_000, summary: "From the future" } }), NOW)!.summary, undefined);
  assert.equal(cardActivity(item({ last: { at: NOW - 5_000, summary: "Read once" } }), NOW)!.summary, "Read once · just now");
});

test("cardActivity: the 24 h line is tool calls and replies only (Received / Sent stay off the card); singular; hidden when both are 0", () => {
  assert.equal(cardActivity(item({ counts: counts(40, 12) }), NOW)!.dayLine, "24 h: 40 tool calls · 12 replies");
  assert.equal(cardActivity(item({ counts: counts(1, 1) }), NOW)!.dayLine, "24 h: 1 tool call · 1 reply");
  assert.equal(cardActivity(item({ counts: counts(3, 0) }), NOW)!.dayLine, "24 h: 3 tool calls · 0 replies");
  assert.equal(cardActivity(item({ counts: counts(0, 2) }), NOW)!.dayLine, "24 h: 0 tool calls · 2 replies");
  assert.equal(cardActivity(item({ counts: counts(0, 0) }), NOW)!.dayLine, undefined, "nothing to say");
  assert.doesNotMatch(cardActivity(item({ counts: counts(40, 12) }), NOW)!.dayLine!, /Received|Sent/);
});

test("cardActivity: `since` (a busy pane hit the action cap, so the numbers count only from then) is a clock time in the browser's zone, 24 h, zero padded", () => {
  assert.equal(cardActivity(item(), NOW)!.since, undefined);
  assert.equal(cardActivity(item({ since: new Date(2026, 11, 20, 9, 5).getTime() }), NOW)!.since, "Counted since 09:05");
  assert.equal(cardActivity(item({ since: new Date(2026, 11, 20, 18, 40).getTime() }), NOW)!.since, "Counted since 18:40");
  assert.notEqual(cardActivity(item({ since: 0 }), NOW)!.since, undefined, "a defined value is shown, even an old one");
});

test("lc85: lastSeen says what the newest tool call was, only for 5 minutes, and marks it as seen (inferred)", () => {
  const at = (summary: string, ago = 60_000) => lastSeen(item({ last: { at: NOW - ago, summary } }), NOW);
  assert.equal(at("Edited 3 times"), "Last seen editing files, 1 min ago");
  assert.equal(at("Edited once"), "Last seen editing files, 1 min ago");
  assert.equal(at("Ran 1 command"), "Last seen running commands, 1 min ago");
  assert.equal(at("Read once"), "Last seen reading files, 1 min ago");
  assert.equal(at("Searched"), "Last seen searching, 1 min ago");
  assert.equal(at("Used web_fetch 2 times", 10_000), "Last seen using \u2068web_fetch\u2069, just now");
  assert.equal(at("Read once", 5 * 60_000 + 1), undefined, "older than 5 minutes is not news");
  assert.equal(at("something else"), undefined, "an unknown summary is not guessed");
  assert.equal(at("Read once", -10 * 60_000), undefined, "a time from the future");
  assert.equal(lastSeen(item(), NOW), undefined);
  assert.equal(lastSeen(undefined, NOW), undefined);
});

test("lc85-b7 lastSeen uses last.newest when present and falls back to summary; the card summary stays unchanged", () => {
  const it = item({ last: { at: NOW - 2 * 60_000, summary: "Read 3 times", newest: "Ran 1 command" } });
  assert.equal(lastSeen(it, NOW), "Last seen running commands, 2 min ago");
  assert.equal(cardActivity(it, NOW)!.summary, "Read 3 times · 2 min ago", "the drawer summary stays as it is");
  assert.equal(lastSeen(item({ last: { at: NOW - 60_000, summary: "Read 3 times", newest: "Used web_fetch" } }), NOW), "Last seen using \u2068web_fetch\u2069, 1 min ago");
  assert.equal(lastSeen(item({ last: { at: NOW - 60_000, summary: "Edited 3 times" } }), NOW), "Last seen editing files, 1 min ago");
});
