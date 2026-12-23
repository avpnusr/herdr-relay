// [lc54 B5b] The PURE answer builder
// [lc54 B7.10] the DST test runs in Europe/Berlin; TZ must be set before the FIRST Date use in
// this process - the check below skips the case honestly if this Node ignored the runtime TZ.: ScanSnapshot + alert rows + now + range -> the wire
// TimelineAnswer. No fs, no clock, no I/O. Every test round-trips its answer through
// parseTimelineAnswer (the client validator): whatever we build must survive the wire.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEAM_MODEL_RE } from "../shared/team.ts";
import { parseTimelineAnswer, TIMELINE_ANSWER_MAX, TIMELINE_MAX_BARS, TIMELINE_MAX_LANES, TIMELINE_MAX_LINKS, type TimelineAnswer, type TimelineRange } from "../shared/timeline.ts";
import { buildAnswer, localMidnight, windowOf, type Caps, type Rows } from "./timelineanswer.ts";
import type { LaneData, ScanSnapshot } from "./worktimeline.ts";
import type { Period } from "./timelinefold.ts";

process.env.TZ = "Europe/Berlin";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 86_400_000;
// TZ-independent fixed now: local noon on 2026-06-15, whatever the host's zone is
const NOW = new Date(2026, 5, 15, 12, 0).getTime();
const MID = new Date(2026, 5, 15).getTime();

const period = (s: number, e: number, n = 1, usd = 0.5, o?: { delegated?: boolean; cancelled?: boolean; model?: string; split?: Period["split"] }): Period =>
  ({ s, e, n, usd, delegated: o?.delegated ?? false, cancelled: o?.cancelled ?? false, ...(o?.model !== undefined ? { model: o.model } : {}), ...(o?.split !== undefined ? { split: o.split } : {}) });
const lane = (group: string, role: string, periods: Period[], sent?: Array<[string, number]>, recv?: Array<[string, number]>, plain?: true): LaneData => ({
  id: plain === true ? { group, role, plain: true } : { group, role },
  periods,
  sent: new Map(sent ?? []),
  recv: new Map(recv ?? []),
});
const snap = (lanes: LaneData[], o?: { partial?: boolean; reading?: boolean; skipped?: number }): ScanSnapshot =>
  ({ lanes, partial: o?.partial ?? false, reading: o?.reading ?? false, skipped: o?.skipped ?? 0, at: NOW });

/** buildAnswer + the round trip through the client validator: EVERY answer must survive it. */
const build = (s: ScanSnapshot, range: TimelineRange, now: number, alerts: Rows = [], caps?: Partial<Caps>): TimelineAnswer => {
  const a = buildAnswer(s, range, now, alerts, caps);
  const rt = parseTimelineAnswer(JSON.parse(JSON.stringify(a)), (m) => TEAM_MODEL_RE.test(m));
  assert.ok(rt !== undefined, "the answer survives parseTimelineAnswer");
  assert.deepEqual(rt, JSON.parse(JSON.stringify(a)));
  return a;
};

test("windows: localMidnight is DST-safe and the three ranges map to [from, to]", () => {
  assert.equal(localMidnight(NOW), MID);
  assert.deepEqual(windowOf("today", NOW), { from: MID, to: NOW });
  assert.deepEqual(windowOf("7d", NOW), { from: NOW - 7 * DAY, to: NOW });
  assert.deepEqual(windowOf("30d", NOW), { from: NOW - 30 * DAY, to: NOW });
  // [lc54 B7.10] the real DST case: 2026-03-29 is the Berlin switch day (02:00 CET -> 03:00 CEST)
  const noonDst = new Date(2026, 2, 29, 12, 0).getTime();
  const tzOk = new Date(2026, 2, 29, 12).getTimezoneOffset() === -120; // noon is CEST (UTC+2)
  if (!tzOk) {
    assert.ok(true, "SKIPPED: this Node ignored the runtime TZ - the DST case needs a real Europe/Berlin process");
    return;
  }
  assert.equal(localMidnight(noonDst), Date.UTC(2026, 2, 28, 23, 0), "midnight on the switch day is CET (UTC+1): 23:00Z the day before");
  const w = windowOf("today", noonDst);
  assert.deepEqual(w, { from: Date.UTC(2026, 2, 28, 23, 0), to: Date.UTC(2026, 2, 29, 10, 0) }, "noon local is 10:00Z");
  assert.equal(w.to - w.from, 11 * 3_600_000, "the today window spans 11 hours (the brief's 13h does not match Berlin's actual switch)");
});

test("window filtering: e >= from && s <= to, boundaries included, never clipped", () => {
  const s = snap([
    lane("g", "a", [
      period(MID - 2 * HOUR, MID),            // ends exactly at from: IN
      period(MID - 3 * HOUR, MID - 2 * HOUR), // ends before from: OUT
      period(NOW, NOW + HOUR),                // starts exactly at to: IN
      period(NOW + HOUR, NOW + 2 * HOUR),     // starts after to: OUT
      period(MID - HOUR, MID + HOUR),         // spans the boundary: IN, NOT clipped
    ]),
  ]);
  const a = build(s, "today", NOW);
  assert.equal(a.lanes.length, 1);
  assert.deepEqual(a.lanes[0].bars.map((b) => [b.s, b.e]), [
    [MID - 2 * HOUR, MID],
    [MID - HOUR, MID + HOUR],
    [NOW, NOW + HOUR],
  ]);
});

test("a lane with no period in the window is left out; the others are sorted by group, role, plain last", () => {
  const s = snap([
    lane("g", "lead", [period(MID, MID + MIN)]),
    lane("g", "a", [period(NOW + DAY, NOW + DAY + MIN)]), // outside: gone
    lane("h", "b", [period(MID, MID + MIN)]),
    lane("g", "pi", [period(MID, MID + MIN)], undefined, undefined, true),
  ]);
  const a = build(s, "today", NOW);
  // g/a is outside the window (gone); the survivors are sorted by group, then role
  assert.deepEqual(a.lanes.map((l) => [l.group, l.role, l.plain === true]), [["g", "lead", false], ["g", "pi", true], ["h", "b", false]]);
});

test("bars: usd rounded to 4 decimals, model only when TEAM_MODEL_RE accepts it, flags only when set", () => {
  const s = snap([
    lane("g", "a", [
      period(MID, MID + MIN, 2, 0.123456, { model: "vendor/m", delegated: true, cancelled: true }),
      period(MID + MIN, MID + 2 * MIN, 1, 0.5, { model: "/bad model!" }),
      period(MID + 2 * MIN, MID + 3 * MIN, 1, 2, { model: "x".repeat(102) }),
    ]),
  ]);
  const a = build(s, "today", NOW);
  const [b1, b2, b3] = a.lanes[0].bars;
  assert.equal(b1.usd, 0.1235);
  assert.equal(b1.model, "vendor/m");
  assert.equal(b1.delegated, true);
  assert.equal(b1.cancelled, true);
  assert.equal("model" in b2, false, "an invalid model is dropped");
  assert.equal("delegated" in b2, false, "unset flags are absent, not false");
  assert.equal("model" in b3, false, "an over-long model is dropped");
  assert.equal(b3.usd, 2);
});

test("links: a handoff across lanes, receiver missing or self-link dropped, each id once, sorted by as", () => {
  const s = snap([
    lane("g", "a", [period(MID, MID + MIN)], [["h1", MID + 2 * MIN], ["h2", MID + 5 * MIN], ["h3", MID + 6 * MIN], ["h4", MID + 7 * MIN]]),
    lane("g", "b", [period(MID, MID + MIN)], undefined, [["h1", MID + 3 * MIN], ["h4", MID + 8 * MIN]]),
    lane("g", "c", [period(MID, MID + MIN)], undefined, [["h1", MID + 4 * MIN], ["h2", MID + 5 * MIN]]),
    lane("g", "lead", [period(MID, MID + MIN)], [["h9", MID + MIN]], [["h9", MID + 2 * MIN]]), // h9: sent AND recv in the SAME lane: self-link dropped
    lane("h", "z", [period(NOW + DAY, NOW + DAY + MIN)], undefined, [["h2", MID + 5 * MIN]]), // outside the window: lane gone
  ]);
  const a = build(s, "today", NOW);
  assert.equal(a.links.length, 3, "h1 -> first receiver (b), h2 -> c, h4 -> b; h3 has no receiver; h9 is a self-link; h lane is gone");
  assert.deepEqual(a.links[0], { a: 0, as: MID + 2 * MIN, b: 1, bs: MID + 3 * MIN });
  assert.deepEqual(a.links[1], { a: 0, as: MID + 5 * MIN, b: 2, bs: MID + 5 * MIN });
  assert.deepEqual(a.links[2], { a: 0, as: MID + 7 * MIN, b: 1, bs: MID + 8 * MIN });
  assert.ok(a.links.every((l, i) => i === 0 || a.links[i - 1].as <= l.as), "sorted by as");
});

test("a link whose receiver ts is non-finite or absurdly far from the send is dropped (B7.3)", () => {
  const s = snap([
    lane("g", "a", [period(MID, MID + MIN)], [["h1", MID + MIN], ["h2", MID + MIN]]),
    lane("g", "b", [period(MID, MID + MIN)], undefined, [["h1", Number.POSITIVE_INFINITY], ["h2", MID + MIN + 40 * 86_400_000]]),
  ]);
  const a = build(s, "today", NOW);
  assert.deepEqual(a.links, [], "an infinite bs and a 40-day-later bs both drop");
});

test("marks: blocked/finished go to the NON-plain lead lane of the session, else dropped; hostile rows ignored", () => {
  const s = snap([
    lane("g", "lead", [period(MID, MID + MIN)]),
    lane("g", "pi", [period(MID, MID + MIN)], undefined, undefined, true), // plain, same group: never a mark target
    lane("h", "lead", [period(MID, MID + MIN)]),
  ]);
  const rows: Rows = [
    { kind: "blocked", ts: MID + MIN, session: "g" },     // -> g/lead
    { kind: "finished", ts: MID + 2 * MIN, session: "h" }, // -> h/lead
    { kind: "blocked", ts: MID + 3 * MIN, session: "g" },  // second mark, same lane
    { kind: "usage", ts: MID + 4 * MIN, session: "g" },    // ignored kind
    { kind: "git", ts: MID + 4 * MIN, session: "g" },      // ignored kind
    { kind: "blocked", ts: NaN, session: "g" },            // hostile ts
    { kind: "blocked", ts: MID + 5 * MIN },                // missing session
    { kind: "blocked", ts: MID + 6 * MIN, session: 42 as unknown as string }, // hostile session
    { kind: "blocked", ts: NOW + DAY, session: "g" },      // outside the window
    { kind: "blocked", ts: MID + 7 * MIN, session: "nope" }, // no lead lane: dropped
  ];
  const a = build(s, "today", NOW, rows);
  assert.deepEqual(a.lanes.find((l) => l.group === "g" && l.role === "lead")?.marks, [
    { ts: MID + MIN, kind: "blocked" },
    { ts: MID + 3 * MIN, kind: "blocked" },
  ]);
  assert.deepEqual(a.lanes.find((l) => l.group === "h" && l.role === "lead")?.marks, [{ ts: MID + 2 * MIN, kind: "finished" }]);
  assert.deepEqual(a.lanes.find((l) => l.plain === true)?.marks, [], "a plain lane never gets marks");
});

test("marks: a plain lane named lead (hand-built id) does NOT get the mark; more than 1000 marks keeps the newest", () => {
  const weird = snap([lane("g", "lead", [period(MID, MID + MIN)], undefined, undefined, true)]); // plain + role lead: never a target
  const a = build(weird, "today", NOW, [{ kind: "blocked", ts: MID + MIN, session: "g" }]);
  assert.deepEqual(a.lanes[0].marks, []);

  const many: Period[] = [];
  for (let i = 0; i < 1200; i++) many.push(period(MID + i * 1000, MID + i * 1000 + 500));
  const rows: Rows = Array.from({ length: 1200 }, (_, i) => ({ kind: "blocked" as const, ts: MID + i * 1000 + 250, session: "g" }));
  const big = snap([lane("g", "lead", many)]);
  const a2 = build(big, "today", NOW, rows);
  assert.equal(a2.lanes[0].marks.length, 1000, "the mark cap");
  assert.equal(a2.lanes[0].marks[0].ts, MID + 200 * 1000 + 250, "the OLDEST were dropped, the newest kept");
});

test("the lane cap keeps the lanes whose newest bar is latest and sets partial", () => {
  const s = snap([
    lane("g", "a", [period(MID, MID + MIN)]),                          // newest = MID+MIN
    lane("g", "b", [period(MID, MID + MIN), period(NOW - HOUR, NOW)]), // newest = NOW
    lane("h", "c", [period(MID, MID + 2 * MIN)]),                      // newest = MID+2MIN
  ]);
  const a = build(s, "today", NOW, [], { lanes: 2 });
  assert.equal(a.partial, true);
  assert.deepEqual(a.lanes.map((l) => l.role), ["b", "c"], "the two lanes with the latest newest-bars survive");
  assert.equal(a.lanes.find((l) => l.role === "a"), undefined);
});

test("the bars cap drops the OLDEST bars globally, removes emptied lanes, re-indexes and re-filters links", () => {
  const s = snap([
    lane("g", "a", [period(MID, MID + 1000), period(MID + HOUR, MID + HOUR + 1000)]),          // 2 bars, oldest two globally are here
    lane("g", "b", [period(MID + 2 * HOUR, MID + 2 * HOUR + 1000), period(NOW - HOUR, NOW)]),  // 2 bars
    lane("g", "c", [period(MID + 3 * HOUR, MID + 3 * HOUR + 1000)]),                           // 1 bar
  ]);
  // a link b -> c must survive the removal of lane a with RE-INDEXED endpoints (2 -> 1)
  const withLink: ScanSnapshot = { ...s, lanes: [s.lanes[0], { ...s.lanes[1], sent: new Map([["lx", MID + 2 * HOUR]]) }, { ...s.lanes[2], recv: new Map([["lx", MID + 3 * HOUR]]) }] };
  const a = build(withLink, "today", NOW, [], { bars: 3 });
  assert.equal(a.partial, true);
  assert.equal(a.lanes.length, 2, "lane a lost both bars and is gone");
  assert.deepEqual(a.lanes.map((l) => l.role), ["b", "c"]);
  assert.deepEqual(a.links, [{ a: 0, as: MID + 2 * HOUR, b: 1, bs: MID + 3 * HOUR }], "the link was re-indexed");
  assert.deepEqual(a.lanes[0].bars.map((b) => b.s), [MID + 2 * HOUR, NOW - HOUR], "the oldest bar of the survivor stayed (it was not among the oldest globally)");
});

test("the links cap keeps the newest and sets partial", () => {
  const s = snap([
    lane("g", "a", [period(MID, MID + MIN)], [["h1", MID + MIN], ["h2", MID + 2 * MIN], ["h3", MID + 3 * MIN]]),
    lane("g", "b", [period(MID, MID + MIN)], undefined, [["h1", MID + 2 * MIN], ["h2", MID + 3 * MIN], ["h3", MID + 4 * MIN]]),
  ]);
  const a = build(s, "today", NOW, [], { links: 2 });
  assert.equal(a.partial, true);
  assert.deepEqual(a.links.map((l) => l.as), [MID + 2 * MIN, MID + 3 * MIN], "the newest two links survive");
});

test("the bytes cap drops the oldest 10% of the bars until it fits; terminates; partial", () => {
  const periods: Period[] = [];
  for (let i = 0; i < 200; i++) periods.push(period(MID + i * MIN, MID + i * MIN + 1000, 1, 0.0001));
  const s = snap([lane("g", "a", periods)]);
  const a = build(s, "today", NOW, [], { bytes: 900 });
  assert.equal(a.partial, true);
  assert.ok(a.lanes[0].bars.length < 200, "bars were dropped");
  assert.ok(JSON.stringify(a).length <= 900, "it fits now");
  assert.ok(a.lanes[0].bars.length > 0, "it terminated before emptying everything was possible");
  assert.equal(a.lanes[0].bars[0].s > MID, true, "the oldest went first");
});

test("the bytes cap converges in a few rounds and still fits (B7.9a)", () => {
  const periods: Period[] = [];
  for (let i = 0; i < 3000; i++) periods.push(period(MID + i * MIN, MID + i * MIN + 1000, 1, 0.0001));
  const s = snap([lane("g", "a", periods)]);
  let rounds = 0;
  const orig = JSON.stringify;
  const counting = (v: unknown, r?: (this: unknown, k: string, v: unknown) => unknown, sp?: string | number): string => {
    if (v !== null && typeof v === "object" && "lanes" in (v as object)) rounds++;
    return orig.call(JSON, v as never, r as never, sp);
  };
  JSON.stringify = counting as typeof JSON.stringify;
  let a: TimelineAnswer;
  try {
    a = build(s, "today", NOW, [], { bytes: 20_000 });
  } finally {
    JSON.stringify = orig;
  }
  assert.ok(JSON.stringify(a).length <= 20_000, "it fits");
  assert.ok(rounds <= 4, `the loop converged fast: ${rounds} rounds`);
});

test("output flags: partial = snap.partial || any cap cut; reading/skipped/from/to pass through", () => {
  const s = snap([lane("g", "a", [period(MID, MID + MIN)])], { partial: true, reading: true, skipped: 7 });
  const a = build(s, "today", NOW);
  assert.equal(a.partial, true);
  assert.equal(a.reading, true);
  assert.equal(a.skipped, 7);
  assert.deepEqual({ from: a.from, to: a.to }, { from: MID, to: NOW });
  const clean = build(snap([lane("g", "a", [period(MID, MID + MIN)])]), "today", NOW);
  assert.equal(clean.partial, false, "no snap partial and no cap cut");
  assert.equal(clean.reading, false);
  assert.equal(clean.skipped, 0);
});

test("never throws: a hostile snapshot or hostile rows degrade to an empty incomplete answer", () => {
  const garbage = { lanes: "nope", partial: "yes", at: "x" } as unknown as ScanSnapshot;
  const a = build(garbage, "today", NOW, [{ kind: 42 } as unknown as { kind: string; ts: number }]);
  assert.equal(a.partial, true);
  assert.equal(a.lanes.length, 0);
  assert.equal(a.links.length, 0);
  const weird = build(snap([lane("g", "a", [period(NaN, NaN)])]), "today", NOW, [{ kind: "blocked", ts: NaN }]);
  assert.equal(typeof weird.from, "number");
});

test("the default caps are the shared constants", () => {
  const s = snap([lane("g", "a", [period(MID, MID + MIN)])]);
  const a = build(s, "today", NOW);
  assert.ok(a.lanes.length <= TIMELINE_MAX_LANES);
  assert.ok(a.lanes[0].bars.length <= TIMELINE_MAX_BARS);
  assert.ok(a.links.length <= TIMELINE_MAX_LINKS);
  assert.ok(JSON.stringify(a).length <= TIMELINE_ANSWER_MAX);
});

test("[lc89-s1] bars: valid split entries survive the wire rounded to 4 decimals; hostile entries are dropped; no split key when empty", () => {
  const s = snap([
    lane("g", "a", [
      period(MID, MID + MIN, 2, 0.3, {
        model: "vendor/m",
        split: [
          { provider: "claude-bridge", model: "vendor/m", usd: 0.123456 },
          { provider: "radius", model: "glm-5.3", usd: 0.05 },
          { provider: "Bad Provider", model: "glm-5.3", usd: 0.01 },
          { provider: "radius", model: "bad model", usd: 0.01 },
          { provider: "radius", model: "glm-5.3", usd: -1 },
        ],
      }),
      period(MID + MIN, MID + 2 * MIN, 1, 0.1, { split: [{ provider: "Bad Provider", model: "m", usd: 0.1 }] }),
    ]),
  ]);
  const a = build(s, "today", NOW);
  const [b1, b2] = a.lanes[0]!.bars;
  assert.deepEqual(b1!.split, [
    { provider: "claude-bridge", model: "vendor/m", usd: 0.1235 },
    { provider: "radius", model: "glm-5.3", usd: 0.05 },
  ]);
  assert.equal("split" in b2!, false, "no valid entries -> the key is absent");
  assert.equal(b2!.usd, 0.1);
});
