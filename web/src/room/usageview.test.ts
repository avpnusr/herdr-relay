import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { levelOf, usageRows, type UsageView } from "./usageview.ts";
import type { Meter, MeterWindow } from "../meters.ts";
import type { BudgetAnswer, BudgetRow } from "../../../src/shared/budgets.ts";
import type { DayUsage } from "../../../src/shared/usageday.ts";

const NOW = 1_700_000_000_000;
const win = (id: string, label: string, usedPercent: number, o: Partial<MeterWindow> = {}): MeterWindow => ({ id, label, usedPercent, ...o });
const meter = (id: string, title: string, windows: MeterWindow[], state: Meter["state"] = "ok"): Meter => ({ id, providers: [id], title, source: "api", state, windows });
const none = { meters: undefined, budget: undefined, quota: undefined, today: undefined, now: NOW };
const ans = (rows: BudgetRow[], o: Partial<BudgetAnswer> = {}): { a: BudgetAnswer; at: number } => ({ a: { month: "2026-12", reading: false, partial: false, rows, ...o }, at: NOW });
const day = (totalUsd: number): { day: DayUsage; at: number } => ({ day: { totalUsd, rows: [], otherUsd: 0, partial: false }, at: NOW });

test("levelOf boundaries", () => {
  const cases: Array<[number | undefined, string]> = [[79.99, "ok"], [80, "warn"], [94.99, "warn"], [95, "crit"], [100, "crit"], [250, "crit"], [0, "ok"], [-5, "ok"], [NaN, "ok"], [undefined, "ok"], [Infinity, "crit"]];
  for (const [p, l] of cases) assert.equal(levelOf(p), l, String(p));
});
test("meters alone: one row per window with the meter's own label, a rounded percent and the reset in words", () => {
  const m = meter("c", "Alpha", [win("5h", "5-hour window", 41.6, { resetsAt: NOW + 3_700_000 }), win("7d", "7-day window", 10)]);
  const v = usageRows({ ...none, meters: [m] });
  assert.deepEqual(v.rows.map((r) => [r.id, r.label, r.percent, r.level, r.resetsAt]), [["c:5h", "Alpha 5-hour window", 42, "ok", NOW + 3_700_000], ["c:7d", "Alpha 7-day window", 10, "ok", undefined]]);
  assert.equal(v.rows[0].detail, "resets in 1h 1m");
  assert.equal(v.rows[1].detail, "10% used");
  assert.deepEqual([v.worst, v.sentence], ["ok", undefined]);
});
test("two providers: both listed, in meter order; a window text is kept in the detail", () => {
  const v = usageRows({ ...none, meters: [meter("a", "One", [win("w", "Window", 5)]), meter("b", "Two", [win("w", "Credits", 50, { text: "$5.00 of $10.00 left" })])] });
  assert.deepEqual(v.rows.map((r) => r.label), ["One Window", "Two Credits"]);
  assert.equal(v.rows[1].detail, "$5.00 of $10.00 left");
});
test("a meter that is unconfigured, unauthorized, rate limited or unavailable gives no row; a stale one says so; a bad percent gives no row", () => {
  for (const s of ["unconfigured", "unauthorized", "rate_limited", "unavailable"] as const) assert.deepEqual(usageRows({ ...none, meters: [meter("a", "A", [win("w", "W", 50)], s)] }).rows, [], s);
  const st = usageRows({ ...none, meters: [meter("a", "A", [win("w", "W", 50)], "stale")] });
  assert.match(st.rows[0].detail, /older reading/);
  assert.deepEqual(usageRows({ ...none, meters: [meter("a", "A", [win("w", "W", NaN), win("x", "X", Infinity)])] }).rows, []);
});
test("a window known to have reset shows 0 percent and 'Reset'", () => {
  const r = usageRows({ ...none, meters: [meter("a", "A", [win("w", "W", 0, { reset: true, resetsAt: NOW - 1000 })])] }).rows[0];
  assert.deepEqual([r.percent, r.level, r.detail], [0, "ok", "Reset"]);
});
test("budget alone: the session's row with a limit, percent of the limit; no limit, container, another session or none: no row", () => {
  const rows: BudgetRow[] = [{ session: "acme", spent: 30, limit: 100, state: "ok" }, { session: "other", spent: 90, limit: 100, state: "warn" }];
  const r = usageRows({ ...none, budget: ans(rows), session: "acme" }).rows;
  assert.deepEqual(r.map((x) => [x.id, x.label, x.percent, x.level, x.detail]), [["budget", "Monthly budget", 30, "ok", "$30.00 of $100.00 this month"]]);
  assert.deepEqual(usageRows({ ...none, budget: ans([{ session: "acme", spent: 3, state: "ok" }]), session: "acme" }).rows, []);
  assert.deepEqual(usageRows({ ...none, budget: ans([{ session: "acme", spent: 3, limit: 5, state: "ok", container: true }]), session: "acme" }).rows, []);
  assert.deepEqual(usageRows({ ...none, budget: ans(rows), session: "zzz" }).rows, []);
  assert.deepEqual(usageRows({ ...none, budget: ans(rows) }).rows, [], "no session given: no spend row");
  assert.match(usageRows({ ...none, budget: ans(rows, { reading: true }), session: "acme" }).rows[0].detail, /still counting/);
});
test("budget over the limit: percent capped at 100 and crit", () => {
  const r = usageRows({ ...none, budget: ans([{ session: "a", spent: 150, limit: 100, state: "paused" }]), session: "a" });
  assert.deepEqual([r.rows[0].percent, r.worst], [100, "crit"]);
});
test("today's spend is a row without percent; zero spend gives none", () => {
  const r = usageRows({ ...none, today: day(12.345) }).rows;
  assert.deepEqual(r.map((x) => [x.id, x.label, x.percent, x.level, x.detail]), [["today", "Spent today", undefined, "ok", "$12.35"]]);
  assert.deepEqual(usageRows({ ...none, today: day(0) }).rows, []);
});
test("provider switching (quota guard + failover): a row without percent only while the guard is on", () => {
  const on = usageRows({ ...none, quota: { guard: { on: true, percent: 97 }, failover: "return" } }).rows;
  assert.deepEqual(on.map((x) => [x.id, x.label, x.percent, x.level]), [["failover", "Provider switching", undefined, "ok"]]);
  assert.match(on[0].detail, /pause at 97 %/);
  assert.notEqual(usageRows({ ...none, quota: { guard: { on: true, percent: 97 }, failover: "off" } }).rows[0].detail, on[0].detail);
  assert.deepEqual(usageRows({ ...none, quota: { guard: { on: false, percent: 97 }, failover: "return" } }).rows, []);
});
test("none known gives no rows and ok", () => {
  assert.deepEqual(usageRows(none), { rows: [], worst: "ok" });
  assert.deepEqual(usageRows({ ...none, meters: [] }), { rows: [], worst: "ok" });
});
test("worst is the highest level, not the first; the sentence names the worst row (warn and crit wording)", () => {
  const m = [meter("a", "A", [win("w", "First", 10), win("x", "Second", 85.4), win("y", "Third", 96.2), win("z", "Fourth", 82)])];
  const v: UsageView = usageRows({ ...none, meters: m });
  assert.equal(v.worst, "crit");
  assert.equal(v.sentence, "A Third is almost used up (96 percent).");
  const w = usageRows({ ...none, meters: [meter("a", "A", [win("w", "First", 10), win("x", "Second", 85.4)])] });
  assert.deepEqual([w.worst, w.sentence], ["warn", "A Second is at 85 percent."]);
  const first = usageRows({ ...none, meters: [meter("a", "A", [win("w", "One", 99), win("x", "Two", 99)])] });
  assert.equal(first.sentence, "A One is almost used up (99 percent).");
});
test("all sources together keep the order meters, budget, today, switching", () => {
  const v = usageRows({ meters: [meter("a", "A", [win("w", "W", 1)])], budget: ans([{ session: "s", spent: 1, limit: 10, state: "ok" }]), session: "s", today: day(1), quota: { guard: { on: true, percent: 90 }, failover: "stay" }, now: NOW });
  assert.deepEqual(v.rows.map((r) => r.id), ["a:w", "budget", "today", "failover"]);
});
test("partial and junk stores never throw", () => {
  const junk = [{ workers: 1 }, { a: null }, { a: { rows: "x" } }, { a: { rows: [null, 3, { session: "s" }] } }] as never[];
  for (const budget of junk) assert.deepEqual(usageRows({ ...none, budget, session: "s" }).rows, []);
  for (const today of [{ day: null }, { day: { totalUsd: "x" } }] as never[]) assert.deepEqual(usageRows({ ...none, today }).rows, []);
  assert.deepEqual(usageRows({ ...none, quota: { guard: null } as never }).rows, []);
  assert.deepEqual(usageRows({ ...none, meters: [null, { windows: 3 }, { id: "a", title: "A", state: "ok" }] as never }).rows, []);
});
test("inputs are not mutated", () => {
  const deep = <T,>(o: T): T => { if (o !== null && typeof o === "object") { Object.values(o).forEach(deep); Object.freeze(o); } return o; };
  const v = usageRows({
    meters: deep([meter("a", "A", [win("w", "W", 90, { resetsAt: NOW + 5000 })])]), budget: deep(ans([{ session: "s", spent: 1, limit: 10, state: "ok" }])), session: "s",
    quota: deep({ guard: { on: true, percent: 90 }, failover: "return" as const }), today: deep(day(3)), now: NOW,
  });
  assert.equal(v.rows.length, 4);
});
test("the source never names a provider (labels come from the data)", () => {
  const src = readFileSync(new URL("usageview.ts", import.meta.url), "utf8");
  for (const name of ["claude", "ollama", "radius", "openai"]) assert.doesNotMatch(src, new RegExp(name, "i"), name);
  assert.doesNotMatch(src, /Date\.now\(\)|\bsignal\(|\bsend\(/);
});

test("a meter row carries its provider id (the strip draws the mark); budget, today and switching rows have none [lc67 C2-T1c]", () => {
  const v = usageRows({ ...none, meters: [meter("claude", "Claude", [win("5h", "5-hour window", 50)]), meter("mystery", "Mystery", [win("x", "x window", 10)])], budget: ans([{ session: "acme", spent: 10, limit: 20, state: "ok" }]), session: "acme", today: day(1), quota: { guard: { on: true, percent: 90 }, failover: "return" } });
  assert.deepEqual(v.rows.map((r) => [r.id, r.provider]), [["claude:5h", "claude"], ["mystery:x", "mystery"], ["budget", undefined], ["today", undefined], ["failover", undefined]]);
});
