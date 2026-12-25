import { test } from "node:test";
import assert from "node:assert/strict";
import type { TimelineAnswer, TimelineBar, TimelineLane } from "../../src/shared/timeline.ts";
import {
  AXIS_H, BAR_H, barLabel, barRect, buildRows, chartWidth, fmtClock, fmtDuration, GROUP_H, groupChoices, legendItems, linkPath, loneTeam, markX, MIN_BAR_PX, MIN_TICK_PX, nowX, pxPerMs, ROW_H, ticks, ZOOM_HOURS,
  type Row,
} from "./timelinelayout.ts";

const bar = (s: number, e: number, o: Partial<TimelineBar> = {}): TimelineBar => ({ s, e, n: 1, usd: 0, ...o });
const lane = (group: string, role: string, o: Partial<TimelineLane> = {}): TimelineLane => ({ group, role, bars: [], marks: [], ...o });
const answer = (lanes: TimelineLane[], o: Partial<TimelineAnswer> = {}): TimelineAnswer => ({ from: 0, to: 1000, partial: false, reading: false, skipped: 0, lanes, links: [], ...o });
const H = 3_600_000;
const MIN = 60_000;
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo, d, h, mi).getTime(); // local time on purpose

test("constants", () => {
  assert.deepEqual([ROW_H, GROUP_H, AXIS_H, BAR_H, MIN_BAR_PX, MIN_TICK_PX], [56, 24, 28, 36, 3, 70]);
  assert.deepEqual([...ZOOM_HOURS], [1, 3, 6, 12, 24, 72, 168, 744]);
});

test("pxPerMs: viewport per zoom span; zero, negative and NaN input give a small positive number", () => {
  assert.equal(pxPerMs(1, 3600), 3600 / H);
  assert.equal(pxPerMs(24, 960), 960 / (24 * H));
  for (const [z, v] of [[0, 100], [-1, 100], [1, 0], [1, -5], [Number.NaN, 100], [1, Number.NaN], [Infinity, 100], [1, Infinity]] as const) {
    const p = pxPerMs(z, v);
    assert.ok(Number.isFinite(p) && p > 0 && p < 0.001, `${z} ${v} -> ${p}`);
  }
});

const team = [lane("zeta", "worker"), lane("alpha", "backend"), lane("alpha", "lead"), lane("alpha", "architect"), lane("home", "pi", { plain: true }), lane("beta", "lead")];

test("buildRows: team groups by name first, then plain groups; lead first inside a group, then by role; y accumulates", () => {
  const rows = buildRows(answer(team));
  assert.deepEqual(rows.map((r) => (r.kind === "group" ? `G:${r.group}` : `L:${r.lane}`)), ["G:alpha", "L:2", "L:3", "L:1", "G:beta", "L:5", "G:zeta", "L:0", "G:home", "L:4"]);
  let y = 0;
  for (const r of rows) { assert.equal(r.y, y); y += r.kind === "group" ? GROUP_H : ROW_H; }
  assert.equal(rows[0]!.y, 0);
  assert.equal(rows[1]!.y, GROUP_H);
  assert.deepEqual(rows[2], { kind: "lane", lane: 3, group: "alpha", y: GROUP_H + ROW_H });
});

test("buildRows: plain groups sort by name among themselves, after every team group", () => {
  const rows = buildRows(answer([lane("zz", "pi", { plain: true }), lane("aa", "pi", { plain: true }), lane("mm", "x")]));
  assert.deepEqual(rows.filter((r) => r.kind === "group").map((r) => r.group), ["mm", "aa", "zz"]);
});

test("buildRows: a plain lane group and a team group with the same label are two groups", () => {
  const a = answer([lane("herdr", "lead"), lane("herdr", "pi", { plain: true }), lane("herdr", "backend")]);
  const rows = buildRows(a);
  const groups = rows.filter((r) => r.kind === "group");
  assert.equal(groups.length, 2);
  assert.deepEqual(rows.map((r) => (r.kind === "group" ? "G" : `L${r.lane}`)), ["G", "L0", "L2", "G", "L1"]);
  assert.deepEqual(groupChoices(a), [{ group: "herdr", plain: false, lanes: 2 }, { group: "herdr", plain: true, lanes: 1 }]);
});

test("buildRows: onlyGroup keeps one group and starts at y 0; an unknown group is empty; a plain flag picks one of two same-label groups", () => {
  const a = answer(team);
  const rows = buildRows(a, "zeta");
  assert.deepEqual(rows, [{ kind: "group", group: "zeta", y: 0 }, { kind: "lane", lane: 0, group: "zeta", y: GROUP_H }]);
  assert.deepEqual(buildRows(a, "nope"), []);
  const same = answer([lane("h", "lead"), lane("h", "pi", { plain: true })]);
  assert.deepEqual(buildRows(same, "h", true).map((r) => r.kind === "lane" ? r.lane : "g"), ["g", 1]);
  assert.deepEqual(buildRows(same, "h", false).map((r) => r.kind === "lane" ? r.lane : "g"), ["g", 0]);
  assert.equal(buildRows(same, "h").length, 4, "no flag: both groups carry the label");
});

test("buildRows and groupChoices: empty or hostile answers never throw", () => {
  assert.deepEqual(buildRows(answer([])), []);
  assert.deepEqual(groupChoices(answer([])), []);
  assert.deepEqual(buildRows({} as TimelineAnswer), []);
  assert.deepEqual(groupChoices({ lanes: "x" } as unknown as TimelineAnswer), []);
});

test("groupChoices: same order as the rows, with the lane count", () => {
  assert.deepEqual(groupChoices(answer(team)), [
    { group: "alpha", plain: false, lanes: 3 }, { group: "beta", plain: false, lanes: 1 }, { group: "zeta", plain: false, lanes: 1 }, { group: "home", plain: true, lanes: 1 },
  ]);
});

test("barRect: x from the start, a 1 ms bar gets MIN_BAR_PX, y centres the bar in its row", () => {
  const row: Row = { kind: "lane", lane: 0, group: "g", y: 52 };
  assert.deepEqual(barRect({ s: 1000, e: 3000 }, 0, 0.01, row), { x: 10, y: 52 + (ROW_H - BAR_H) / 2, w: 20, h: BAR_H });
  assert.equal(barRect({ s: 5, e: 6 }, 0, 0.01, row).w, MIN_BAR_PX);
  assert.equal(barRect({ s: 5, e: 5 }, 0, 0.01, row).w, MIN_BAR_PX);
  assert.equal(barRect({ s: 10_000, e: 30_000 }, 5000, 0.001, row).x, 5);
  assert.equal(barRect({ s: 0, e: 10_000 }, 5000, 0.001, row).x, -5, "a bar that began before the window starts left of 0");
  const bad = barRect({ s: Number.NaN, e: Infinity }, 0, 1, row);
  assert.ok(Object.values(bad).every(Number.isFinite));
});

test("markX, nowX and chartWidth share one formula", () => {
  assert.equal(markX(2000, 1000, 0.5), 500);
  assert.equal(nowX(2000, 1000, 0.5), 500);
  assert.equal(nowX(500, 1000, 0.5), -250);
  assert.equal(chartWidth(1000, 3000, 0.5), 1000);
  assert.equal(chartWidth(3000, 1000, 0.5), 0, "an inverted window has no width");
  assert.equal(chartWidth(Number.NaN, 1000, 0.5), 0);
  assert.ok(Number.isFinite(markX(Number.NaN, 0, 1)));
});

// --- ticks ---
const VP = 800;
const stepMin = { 1: 15, 6: 60, 24: 180, 72: 720 } as const;
for (const [zoom, step] of Object.entries(stepMin)) {
  test(`ticks at ${zoom} h per screen: local multiples of ${step} min, never closer than MIN_TICK_PX, labelled HH:MM`, () => {
    const from = at(2026, 0, 13, 9, 17);
    const to = from + Number(zoom) * H;
    const ppm = pxPerMs(Number(zoom), VP);
    const t = ticks(from, to, ppm);
    assert.ok(t.length >= 3, `${t.length} ticks`);
    for (const [i, k] of t.entries()) {
      const d = new Date(from + k.x / ppm);
      assert.equal((d.getHours() * 60 + d.getMinutes()) % step, 0, `${d.toString()} is a multiple of ${step} min`);
      assert.equal(d.getSeconds() + d.getMilliseconds(), 0);
      assert.ok(k.x >= 0 && k.x <= (to - from) * ppm + 1e-6);
      if (i > 0) assert.ok(k.x - t[i - 1]!.x >= MIN_TICK_PX - 1e-6, `gap ${k.x - t[i - 1]!.x}`);
      if (!k.major) assert.match(k.label, /^\d\d:\d\d$/);
    }
  });
}

test("ticks: the first tick of each local day is major and carries the date, at midnight too", () => {
  const from = at(2026, 0, 13, 18, 0);
  const to = at(2026, 0, 15, 6, 0);
  const t = ticks(from, to, pxPerMs(36, VP));
  const majors = t.filter((k) => k.major);
  assert.deepEqual(majors.map((k) => k.label), ["13 Jan", "14 Jan", "15 Jan"]);
  assert.ok(t.filter((k) => !k.major).every((k) => /^\d\d:\d\d$/.test(k.label)));
  const midnight = t.find((k) => k.label === "14 Jan")!;
  assert.equal(new Date(from + midnight.x / pxPerMs(36, VP)).getHours(), 0, "the 14th starts at local midnight");
});

test("ticks: day steps are local midnights, all major, labelled with the date", () => {
  const from = at(2026, 0, 10, 15, 30);
  const to = from + 168 * H;
  const ppm = pxPerMs(168, VP);
  const t = ticks(from, to, ppm);
  assert.deepEqual(t.map((k) => k.label), ["11 Jan", "12 Jan", "13 Jan", "14 Jan", "15 Jan", "16 Jan", "17 Jan"]);
  for (const k of t) { assert.ok(k.major); const d = new Date(from + k.x / ppm); assert.deepEqual([d.getHours(), d.getMinutes()], [0, 0]); }
  for (let i = 1; i < t.length; i++) assert.ok(t[i]!.x - t[i - 1]!.x >= MIN_TICK_PX - 1e-6);
});

test("ticks: even a month on a phone keeps the spacing (a multi-day step), month abbreviations are fixed English", () => {
  const from = at(2026, 11, 1);
  const to = at(2026, 11, 31);
  const ppm = pxPerMs(744, 390);
  const t = ticks(from, to, ppm);
  assert.ok(t.length >= 2);
  for (let i = 1; i < t.length; i++) assert.ok(t[i]!.x - t[i - 1]!.x >= MIN_TICK_PX - 1e-6, `gap ${t[i]!.x - t[i - 1]!.x}`);
  for (const k of t) assert.match(k.label, /^\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/);
});

test("ticks: the 5 min step appears when there is room, hostile input gives no ticks and never throws", () => {
  const from = at(2026, 0, 13, 9, 0);
  const t = ticks(from, from + 30 * MIN, 10_000 / (30 * MIN));
  assert.ok(t.length >= 6 && t[1]!.x - t[0]!.x >= MIN_TICK_PX - 1e-6);
  assert.equal(new Date(from + t[1]!.x / (10_000 / (30 * MIN))).getMinutes() % 5, 0);
  assert.deepEqual(ticks(Number.NaN, 5, 1), []);
  assert.deepEqual(ticks(10, 5, 1), []);
  assert.deepEqual(ticks(0, 1000, 0), []);
  assert.ok(ticks(0, 1e15, 1e-9).length <= 2000);
});

test("ticks: a 23 hour local day (DST) still yields one major tick per day at local midnight", (t) => {
  const old = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  t.after(() => { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; });
  const from = at(2026, 2, 27, 12); // Berlin springs forward on 29 March 2026
  const to = at(2026, 2, 31, 12);
  if (new Date(2026, 2, 29, 12).getTimezoneOffset() === new Date(2026, 2, 28, 12).getTimezoneOffset()) return t.skip("the runtime ignores a TZ change");
  const ppm = pxPerMs(96, VP);
  const all = ticks(from, to, ppm);
  assert.deepEqual(all.filter((x) => x.major).map((x) => x.label), ["27 Mar", "28 Mar", "29 Mar", "30 Mar", "31 Mar"], "one date tick per local day, also the 23 hour one");
  const midnights = all.filter((x) => new Date(from + x.x / ppm).getHours() === 0);
  assert.deepEqual(midnights.map((x) => x.label), ["28 Mar", "29 Mar", "30 Mar", "31 Mar"]);
});

// --- links ---
const rowOf = (rows: Row[]) => (n: number) => rows.find((r) => r.kind === "lane" && r.lane === n);
const rows2 = buildRows(answer([lane("g", "a"), lane("g", "b")]));

test("linkPath: a cubic from the send point on lane a to the receive point on lane b, one decimal", () => {
  const p = linkPath({ a: 0, as: 1000, b: 1, bs: 5000 }, rowOf(rows2), 0, 0.01);
  const ya = GROUP_H + ROW_H / 2;
  const yb = GROUP_H + ROW_H + ROW_H / 2;
  assert.equal(p, `M 10 ${ya} C 30 ${ya} 30 ${yb} 50 ${yb}`);
  assert.equal(linkPath({ a: 0, as: 1234, b: 1, bs: 5678 }, rowOf(rows2), 0, 0.0123), "M 15.2 52 C 42.5 52 42.5 108 69.8 108");
});

test("linkPath: a hidden lane has no path", () => {
  assert.equal(linkPath({ a: 0, as: 1, b: 7, bs: 2 }, rowOf(rows2), 0, 1), undefined);
  assert.equal(linkPath({ a: 0, as: 1, b: 1, bs: 2 }, rowOf(buildRows(answer([lane("g", "a"), lane("h", "b")]), "g")), 0, 1), undefined);
});

test("linkPath: a receive time before the send time uses one x for both ends, never a backwards curve", () => {
  const p = linkPath({ a: 0, as: 5000, b: 1, bs: 1000 }, rowOf(rows2), 0, 0.01)!;
  const n = p.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  assert.equal(n[0], 50);
  assert.equal(n[6], 50);
  assert.ok(n[2]! >= n[0]! && n[4]! <= n[6]!, p);
});

test("linkPath: hostile numbers give undefined or a path with finite plain numbers only", () => {
  for (const l of [{ a: 0, as: Number.NaN, b: 1, bs: 1 }, { a: 0, as: 1, b: 1, bs: Number.NaN }, { a: 0, as: Infinity, b: 1, bs: 1 }, { a: 0, as: 1, b: 1, bs: -Infinity }, { a: 0, as: 1e308, b: 1, bs: 1e308 }, { a: 0, as: -1e308, b: 1, bs: 1e308 }, { a: 0, as: 1e300, b: 1, bs: 2e300 }]) {
    for (const [from, ppm] of [[0, 1], [0, 1e300], [Number.NaN, 1], [0, Number.NaN]] as const) {
      const p = linkPath(l, rowOf(rows2), from, ppm);
      if (p !== undefined) assert.match(p, /^M -?\d+(\.\d)? -?\d+(\.\d)? C( -?\d+(\.\d)?){6}$/, `${JSON.stringify(l)} ${from} ${ppm}: ${p}`);
    }
  }
  assert.equal(linkPath({ a: 0, as: Number.NaN, b: 1, bs: 1 }, rowOf(rows2), 0, 1), undefined);
});

// --- text ---
test("fmtDuration: seconds, minutes, hours with padded minutes, days", () => {
  assert.equal(fmtDuration(45_000), "45s");
  assert.equal(fmtDuration(0), "0s");
  assert.equal(fmtDuration(2000), "2s");
  assert.equal(fmtDuration(12 * MIN), "12m");
  assert.equal(fmtDuration(59 * MIN + 59_000), "59m");
  assert.equal(fmtDuration(H + 5 * MIN), "1h 05m");
  assert.equal(fmtDuration(10 * H + 30 * MIN), "10h 30m");
  assert.equal(fmtDuration(2 * 86_400_000 + 3 * H), "2d 3h");
  assert.equal(fmtDuration(-5), "0s");
  assert.equal(fmtDuration(Number.NaN), "0s");
  assert.equal(fmtDuration(Infinity), "0s");
});

test("fmtClock and barLabel: local HH:MM, duration, delegated and cancelled", () => {
  const s = at(2026, 0, 13, 9, 5);
  assert.equal(fmtClock(s), "09:05");
  assert.equal(fmtClock(Number.NaN), "--:--");
  assert.equal(barLabel(bar(s, s + 12 * MIN)), "09:05-09:17, 12m");
  assert.equal(barLabel(bar(s, s + H + 5 * MIN, { delegated: true })), "09:05-10:10, 1h 05m, delegated");
  assert.equal(barLabel(bar(s, s + 45_000, { cancelled: true })), "09:05-09:05, 45s, cancelled");
  assert.equal(barLabel(bar(s, s + 2 * MIN, { delegated: true, cancelled: true })), "09:05-09:07, 2m, delegated, cancelled");
});

test("legendItems", () => {
  assert.deepEqual(legendItems.map((i) => i.id), ["work", "delegated", "cancelled", "mark-blocked", "mark-finished", "now"]);
  assert.deepEqual(legendItems.map((i) => i.text), ["work", "delegated", "cancelled", "needs you", "finished", "now"]);
});

test("one team needs no header row over its lanes [lc98-f11]", () => {
  const rows = buildRows(answer([lane("shop", "lead"), lane("shop", "kit")]));
  assert.deepEqual(loneTeam(rows).map((r) => [r.kind, r.y]), [["lane", 0], ["lane", ROW_H]]);
  const two = buildRows(answer([lane("shop", "lead"), lane("docs", "kit")]));
  assert.deepEqual(loneTeam(two), two);
  const plain = buildRows(answer([lane("tools", "a", { plain: true })]));
  assert.deepEqual(loneTeam(plain), plain, "a plain group says that it is none");
});
