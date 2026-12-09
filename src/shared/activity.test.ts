// The shared activity module (activity feed + badge spec rev 2, T1): the event model, the
// normaliser, the log fold, the unread/badge arithmetic with the restart rule, the fixed
// vocabulary and the day grouping. Pure, browser-bundle safe (no node: imports); every
// hostile shape is refused without a crash and nothing but validated ids reaches a string.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIVITY_KIND_TEXT,
  ACTIVITY_LINE_MAX,
  ACTIVITY_LIST,
  ACTIVITY_MAX,
  ACTIVITY_MAX as MAX,
  SEQ_MAX,
  USAGE_LABELS,
  type ActivityEvent,
  badgeFor,
  dividerAfter,
  encodeActivityLine,
  eventText,
  foldActivity,
  groupByDay,
  outcomeTag,
  quietOutcome,
  unreadCount,
  validActivityEvent,
  validSeq,
} from "./activity.ts";

const blocked = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ v: 1, seq: 7, ts: 1_700_000_000_000, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1", ...over });
const usage = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ v: 1, seq: 7, ts: 1_700_000_000_000, kind: "usage", outcome: "snooze", window: "claude5h", pct: 90, ...over });

test("GUARD: the caps and the vocabulary constants", () => {
  assert.equal(ACTIVITY_MAX, 500);
  assert.equal(ACTIVITY_LIST, 200);
  assert.equal(ACTIVITY_LINE_MAX, 512);
  assert.equal(SEQ_MAX, 2 ** 31 - 1);
  assert.deepEqual(ACTIVITY_KIND_TEXT, { blocked: "Needs your input", finished: "Finished, waiting for you", git_unverified: "Container session stopped without the .git review completing: review the project before the next start", git_tamper: "Container session flagged a .git change: review the project before the next start" }); // [T9-fix2 M1e] the container git lines: fixed text
  assert.deepEqual(USAGE_LABELS, {
    claude5h: "Claude 5-hour limit",
    claude7d: "Claude 7-day limit",
    ollamaSession: "Ollama session limit",
    ollamaWeek: "Ollama weekly limit",
    ollamaCredits: "Ollama credits",
  });
});

test("validSeq: an integer in 0 < seq < 2^31", () => {
  for (const good of [1, 7, 100, SEQ_MAX]) assert.equal(validSeq(good), true, String(good));
  for (const bad of [0, -1, 1.5, 2 ** 31, "5", NaN, null, undefined, Infinity]) assert.equal(validSeq(bad), false, String(bad));
});

test("validActivityEvent accepts both kinds, exactly their keys, and returns frozen copies", () => {
  const b = validActivityEvent(blocked());
  assert.ok(b);
  assert.equal(b!.kind, "blocked");
  assert.equal(b!.session, "sess-a");
  assert.ok(Object.isFrozen(b), "frozen");
  const f = validActivityEvent(blocked({ kind: "finished", outcome: "quiet_hours" }));
  assert.ok(f && f.kind === "finished" && f.outcome === "quiet_hours");
  const u = validActivityEvent(usage());
  assert.ok(u);
  assert.equal(u!.kind, "usage");
  assert.equal(u!.window, "claude5h");
  assert.equal(u!.pct, 90);
  assert.ok(Object.isFrozen(u), "frozen");
  // a 64-char session is still a session name (the edge is 65)
  assert.ok(validActivityEvent(blocked({ session: "a".repeat(64) })));
  for (const window of ["claude5h", "claude7d", "ollamaSession", "ollamaWeek", "ollamaCredits"]) {
    assert.ok(validActivityEvent(usage({ window })), window);
  }
});

test("validActivityEvent refuses every hostile or wrong shape", () => {
  for (const bad of [
    blocked({ extra: 1 }), // an extra key
    { v: 1, seq: 7, ts: 1, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1" }, // a missing key (pane)
    blocked({ kind: "test" }),
    blocked({ outcome: "snoozed" }), // the QuietReason word, not the activity word
    blocked({ session: "a".repeat(65) }),
    blocked({ session: "a/b" }),
    blocked({ tab: "bad-tab" }),
    blocked({ pane: "w1:x1" }),
    blocked({ v: 2 }),
    usage({ window: "__proto__" }),
    usage({ window: "constructor" }),
    usage({ window: "nope" }),
    blocked({ window: "claude5h" }), // a usage field on a blocked row: an extra key
    usage({ pct: 101 }),
    usage({ pct: -1 }),
    usage({ pct: 1.5 }),
    usage({ pct: "5" }),
    usage({ kind: "blocked", session: "sess-a", tab: "w1:t1", pane: "w1:p1", window: undefined }),
    blocked({ seq: 0 }),
    blocked({ seq: -1 }),
    blocked({ seq: 1.5 }),
    blocked({ seq: 2 ** 31 }),
    blocked({ seq: "5" }),
    blocked({ seq: NaN }),
    blocked({ ts: NaN }),
    blocked({ ts: "123" }),
    blocked({ ts: -1 }),
    blocked({ ts: 1.5 }), // a fractional ms is not a safe integer
    blocked({ ts: 8.64e15 + 1 }), // past the upper bound: new Date() would be invalid
    blocked({ ts: 1e16 }),
  ]) {
    assert.equal(validActivityEvent(bad), undefined, JSON.stringify(bad).slice(0, 90));
  }
  for (const bad of [[], null, "x", 5, undefined, true]) {
    assert.equal(validActivityEvent(bad), undefined, JSON.stringify(bad));
  }
  assert.ok(validActivityEvent(blocked({ ts: 8.64e15 })), "the upper bound itself is accepted");
});

test("encodeActivityLine: JSON without a newline; undefined over the byte cap", () => {
  const e = validActivityEvent(blocked())!;
  const line = encodeActivityLine(e)!;
  assert.ok(!line.includes("\n"));
  assert.deepEqual(JSON.parse(line), { v: 1, seq: 7, ts: 1_700_000_000_000, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1" });
  assert.ok(line.length <= ACTIVITY_LINE_MAX);
  assert.ok(encodeActivityLine(validActivityEvent(usage())!)!.includes('"window":"claude5h"'));
  // the cap guard: a hand-made over-long event must be refused, never truncated
  const huge = { ...e, session: "a".repeat(600) } as ActivityEvent;
  assert.equal(encodeActivityLine(huge), undefined, "over 512 B");
});

test("foldActivity: drops torn, garbage and over-long lines, non-increasing seqs, keeps the last 500", () => {
  const l = (n: number, over: Record<string, unknown> = {}): string => encodeActivityLine(validActivityEvent(blocked({ seq: n, ...over }))!)!;
  // a torn last line is dropped
  const torn = `${l(1)}\n${l(2)}\n{"v":1,"seq":3,"ts":4,"kind":"bl`;
  assert.deepEqual(foldActivity(torn).map((e) => e.seq), [1, 2]);
  // a 513-byte line is dropped even when its JSON is valid in shape; the count is in BYTES
  // (the shared TextEncoder, like encodeActivityLine - with ASCII-only valid events both
  // counts coincide, so a multibyte over-cap line only pins the byte rule)
  const long = `{"v":1,"seq":4,"ts":1,"kind":"blocked","outcome":"pushed","session":"${"a".repeat(480)}","tab":"w1:t1","pane":"w1:p1"}`;
  assert.ok(long.length > ACTIVITY_LINE_MAX);
  assert.equal(foldActivity(long).length, 0);
  const multibyte = `{"v":1,"seq":4,"ts":1,"kind":"blocked","outcome":"pushed","session":"${"é".repeat(300)}","tab":"w1:t1","pane":"w1:p1"}`;
  assert.ok(multibyte.length <= ACTIVITY_LINE_MAX && Buffer.from(multibyte).length > ACTIVITY_LINE_MAX, "over the cap in bytes, under it in UTF-16 units");
  assert.equal(foldActivity(multibyte).length, 0, "the byte rule drops it");
  // seq 5, 3, 6: keeps 5, 6 (the non-increasing 3 is dropped, 6 still lands)
  assert.deepEqual(foldActivity(`${l(5)}\n${l(3)}\n${l(6)}`).map((e) => e.seq), [5, 6]);
  // a duplicate seq is dropped
  assert.deepEqual(foldActivity(`${l(7)}\n${l(7)}\n${l(8)}`).map((e) => e.seq), [7, 8]);
  // blanks and garbage between valid lines are skipped
  assert.deepEqual(foldActivity(`\n${l(1)}\nnot json\n\n${l(2)}\n[]\n${l(3)}`).map((e) => e.seq), [1, 2, 3]);
  // 600 valid lines -> the last 500, ascending
  const many = Array.from({ length: 600 }, (_, i) => l(i + 1)).join("\n");
  const kept = foldActivity(many);
  assert.equal(kept.length, MAX);
  assert.equal(kept[0]!.seq, 101);
  assert.equal(kept[kept.length - 1]!.seq, 600);
  assert.deepEqual(foldActivity(""), []);
});

test("quietOutcome maps the QuietReason words to the activity words, one function only", () => {
  assert.equal(quietOutcome("snoozed"), "snooze");
  assert.equal(quietOutcome("quiet"), "quiet_hours");
});

test("unreadCount: the count, the restart rule and the clamp", () => {
  assert.equal(unreadCount(10, 4), 6);
  assert.equal(unreadCount(10, 10), 0);
  assert.equal(unreadCount(3, 500), 3, "restart: the whole new log is new");
  assert.equal(unreadCount(1000, 1), 500, "clamped to the ring size");
  assert.equal(unreadCount(7, undefined), 0, "no cursor: nothing is new");
  assert.equal(unreadCount(0, undefined), 0);
});

test("badgeFor: only a valid seq over a non-negative integer cursor, 1..500", () => {
  assert.equal(badgeFor(8, 5), 3);
  assert.equal(badgeFor(5, 5), undefined, "nothing new: leave the badge alone");
  assert.equal(badgeFor(3, 500), 3, "restart rule");
  assert.equal(badgeFor(2000, 1), 500, "clamp");
  assert.equal(badgeFor(1, 0), 1, "a zero cursor counts everything");
  for (const seq of [0, -1, 1.5, 2 ** 31, "5", NaN, null, undefined]) assert.equal(badgeFor(seq, 5), undefined, `seq ${String(seq)}`);
  for (const cur of [undefined, "5", -1, 1.5, NaN, null]) assert.equal(badgeFor(8, cur), undefined, `badgeSeq ${String(cur)}`);
});

test("groupByDay: groups by the injected local day, Today/Yesterday/date labels, newest first", () => {
  const e = (seq: number, ts: number): ActivityEvent => validActivityEvent(blocked({ seq, ts }))!;
  // a fixed local() table: the grouping must trust it, never do offset math
  const table = new Map<number, { y: number; mo: number; d: number; hh: number; mm: number }>([
    [100, { y: 2026, mo: 11, d: 6, hh: 23, mm: 59 }], // late on the 6th
    [200, { y: 2026, mo: 11, d: 7, hh: 0, mm: 1 }], // just after midnight on the 7th
    [300, { y: 2026, mo: 11, d: 7, hh: 0, mm: 30 }], // trust local(): a long local day stays one group
    [400, { y: 2026, mo: 11, d: 7, hh: 9, mm: 5 }],
    [500, { y: 2026, mo: 11, d: 5, hh: 8, mm: 0 }], // two days back
  ]);
  const local = (ts: number) => table.get(ts)!;
  const nowMs = 400; // "today" is the 7th
  const groups = groupByDay([e(1, 100), e(2, 200), e(3, 300), e(4, 400), e(5, 500)], nowMs, local);
  assert.equal(groups.length, 3);
  assert.equal(groups[0]!.label, "Today");
  assert.deepEqual(groups[0]!.events.map((x) => x.seq), [4, 3, 2], "newest first inside the group");
  assert.equal(groups[1]!.label, "Yesterday");
  assert.deepEqual(groups[1]!.events.map((x) => x.seq), [1]);
  assert.equal(groups[2]!.label, "2026-12-05", "an older day is a date");
  assert.deepEqual(groups[2]!.events.map((x) => x.seq), [5]);
  assert.deepEqual(groupByDay([], nowMs, local), []);
  // month and year boundaries: the 1st of the next month is a date label, never a negative day
  const edge = groupByDay([e(1, 700)], 400, (ts) => (ts === 700 ? { y: 2027, mo: 0, d: 1, hh: 3, mm: 0 } : table.get(ts)!));
  assert.equal(edge[0]!.label, "2027-01-01");
  // the default local() follows the Date local getters (DST-correct by construction)
  const now = Date.now();
  const same = groupByDay([validActivityEvent(blocked({ seq: 1, ts: now }))!] as readonly ActivityEvent[], now);
  assert.equal(same[0]!.label, "Today");
});

test("dividerAfter: the seq of the oldest new event, only when new AND seen events both exist", () => {
  const e = (seq: number): ActivityEvent => validActivityEvent(blocked({ seq }))!;
  const desc = [e(9), e(8), e(7), e(2), e(1)]; // newest first; seenUpTo 2: seq 7, 8, 9 are new, 2 and 1 are seen
  assert.equal(dividerAfter(desc, 2), 7, "the OLDEST new event");
  assert.equal(dividerAfter(desc, 9), undefined, "nothing new");
  assert.equal(dividerAfter(desc, 0), undefined, "nothing seen (all new)");
  assert.equal(dividerAfter([e(3), e(2)], 2), 3, "the oldest new, one seen below it");
  assert.equal(dividerAfter([], 5), undefined);
});

test("eventText and outcomeTag: the fixed vocabulary, nothing else shapes the text", () => {
  assert.equal(eventText(validActivityEvent(blocked({ kind: "blocked" }))!), "Needs your input");
  assert.equal(eventText(validActivityEvent(blocked({ kind: "finished" }))!), "Finished, waiting for you");
  assert.equal(eventText(validActivityEvent(usage({ window: "claude5h", pct: 90 }))!), "Claude 5-hour limit: 90 % used");
  assert.equal(eventText(validActivityEvent(usage({ window: "ollamaCredits", pct: 5 }))!), "Ollama credits: 5 % used");
  assert.equal(outcomeTag("pushed"), undefined);
  assert.equal(outcomeTag("snooze"), "held back: snooze");
  assert.equal(outcomeTag("quiet_hours"), "held back: quiet hours");
  // no id ever reaches the text: the strings are constants
  const hostile = validActivityEvent(blocked({ session: "EVIL-SESSION-NAME", tab: "w1:t1" }))!;
  assert.equal(eventText(hostile), "Needs your input");
  assert.ok(!eventText(hostile).includes("EVIL"), "the session name never shapes the row text");
});
