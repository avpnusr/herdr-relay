// lc52 T1: the generic meter model -> chip / rows. Hand-built meters (no adapters); strings that exist in the legacy code are compared with its output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { KEEP_PHONE, KEEP_WIDE, meterChip, meterRows, orderedChips, overflowOf, type Meter, type MeterChip, type MeterWindow } from "./meters.ts";
import { paceSentenceOf, RESET_NOTE } from "./usageformat.ts";

const NOW = 1_800_000_000_000; // ms
const H = 3_600_000;
const win = (o: Partial<MeterWindow> = {}): MeterWindow => ({ id: "5h", label: "5-hour window", usedPercent: 42, ...o });
const meter = (windows: MeterWindow[], o: Partial<Meter> = {}): Meter => ({ id: "claude", providers: ["claude-bridge"], title: "Claude", source: "headers", state: "ok", windows, ...o });
const pacing = (o: Partial<MeterWindow> = {}): MeterWindow => win({ resetsAt: NOW + 2 * H, windowSec: 18_000, chipLabel: "claude 5h", aria: "A", ...o });

test("meterChip: error states are text chips even with a valid last reading", () => {
  const w = [win({ resetsAt: NOW + H, windowSec: 18_000 })];
  assert.deepEqual(meterChip(meter(w, { state: "unauthorized" }), NOW), { label: "claude key rejected", value: "", level: "crit", dim: false, aria: "claude key rejected" });
  assert.deepEqual(meterChip(meter(w, { state: "rate_limited" }), NOW), { label: "claude busy", value: "", level: "warn", dim: true, aria: "claude busy" });
  assert.deepEqual(meterChip(meter(w, { state: "unavailable" }), NOW), { label: "claude unavailable", value: "", level: "warn", dim: true, aria: "claude unavailable" });
  assert.equal(meterChip(meter(w, { state: "unconfigured" }), NOW), undefined);
  assert.equal(meterChip(meter([]), NOW), undefined, "ok but nothing to show");
  assert.ok(meterChip(meter(w), NOW) !== undefined, "positive control: the same window in an ok meter has a chip");
});

test("meterChip: ok window", () => {
  const c = meterChip(meter([pacing()]), NOW)!;
  assert.equal(c.label, "claude 5h");
  assert.equal(c.value, "42%");
  assert.equal(c.percent, 42);
  assert.ok(Math.abs(c.tick! - 0.6) < 1e-9);
  assert.equal(c.level, "ok");
  assert.equal(c.dim, false);
  assert.equal(c.aria, "A. 42% used, 60% of the window gone, projected 70% at the reset: on pace.");
});

test("meterChip: fast pace appends the arrow and the sentence", () => {
  const c = meterChip(meter([pacing({ usedPercent: 90, resetsAt: NOW + 3.55 * H })]), NOW)!; // 29% of 5 h gone
  assert.equal(c.value, "90% ▲");
  assert.equal(c.level, "warn");
  assert.match(c.aria, /^A\. Ahead of pace: 90% used after 29% of the window;/);
});

test("meterChip: stale never has tick, arrow or pace sentence, and dims", () => {
  const c = meterChip(meter([pacing({ usedPercent: 90 })], { state: "stale" }), NOW)!;
  assert.equal(c.dim, true);
  assert.equal("tick" in c, false);
  assert.equal(c.value, "90%");
  assert.equal(c.level, "warn");
  assert.equal(c.percent, 90);
  assert.equal(c.aria, "A");
  assert.equal(meterChip(meter([pacing({ chipValue: "42% · 3m" })], { state: "stale" }), NOW)!.value, "42% · 3m");
  assert.equal(meterChip(meter([pacing({ usedPercent: 90.4 })], { state: "stale" }), NOW)!.percent, 90.4, "the stale percent is unrounded too");
});

test("meterChip: a reset window", () => {
  const c = meterChip(meter([pacing({ reset: true, usedPercent: 90, chipValue: "0% · reset" })]), NOW)!;
  assert.equal(c.percent, 0, "a reset window counts as 0 even if the adapter left the old value");
  assert.equal(c.level, "ok");
  assert.equal(c.value, "0% · reset");
  assert.equal("tick" in c, false);
  assert.equal(c.aria, "A");
  assert.equal(c.dim, false);
  assert.equal(meterChip(meter([pacing({ reset: true, usedPercent: 90 })]), NOW)!.value, "0% · reset", "no chipValue: the default text");
  const stale = meterChip(meter([pacing({ reset: true, usedPercent: 90 })], { state: "stale" }), NOW)!;
  assert.equal(stale.dim, true, "a stale meter dims its reset chip too");
  assert.equal(stale.percent, 0);
  assert.equal("tick" in stale, false);
});

test("meterChip: chipValue wins, clamping, no tick without windowSec or resetsAt, label falls back to the id", () => {
  assert.equal(meterChip(meter([win({ chipValue: "$72" })]), NOW)!.value, "$72");
  const frac = meterChip(meter([win({ usedPercent: 42.4 })]), NOW)!;
  assert.equal(frac.percent, 42.4, "the chip percent stays unrounded");
  assert.equal(frac.value, "42%");
  const big = meterChip(meter([win({ usedPercent: 250 })]), NOW)!;
  assert.equal(big.percent, 100);
  assert.equal(big.level, "crit");
  assert.equal(meterChip(meter([win({ usedPercent: Number.NaN })]), NOW)!.percent, 0);
  assert.equal(meterChip(meter([win({ usedPercent: -5 })]), NOW)!.percent, 0);
  const noLen = meterChip(meter([win({ resetsAt: NOW + 2 * H, aria: "A" })]), NOW)!;
  assert.equal("tick" in noLen, false);
  assert.equal(noLen.aria, "A", "no windowSec: no pace sentence (not 'Too early', not 'Limit reached')");
  assert.equal(noLen.value, "42%");
  const noReset = meterChip(meter([win({ windowSec: 18_000, aria: "A" })]), NOW)!;
  assert.equal("tick" in noReset, false);
  assert.equal(noReset.aria, "A");
  assert.equal(noReset.label, "claude", "chipLabel missing: the meter id");
  const full = meterChip(meter([win({ usedPercent: 100, resetsAt: NOW + 2 * H, windowSec: 18_000, aria: "A" })]), NOW)!;
  assert.equal(full.aria, `A. Limit reached, resets in 2h 0m.`);
  assert.equal(meterChip(meter([win({ resetsAt: Number.NaN, windowSec: 18_000 })]), NOW)!.value, "42%", "a NaN reset still renders");
});

test("meterChip: no 'Limit reached' for a full window without windowSec", () => {
  const c = meterChip(meter([win({ usedPercent: 100, resetsAt: NOW + H, aria: "A" })]), NOW)!;
  assert.equal(c.aria, "A");
  assert.equal(c.value, "100%");
});

test("meterRows: a row per window, the row the retired Claude rows function built for the same numbers", () => {
  const row = meterRows(meter([{ id: "5h", label: "5-hour window", usedPercent: 42, raw: "0.42", resetsAt: NOW + 2 * H, windowSec: 18_000 }]), NOW)[0]!;
  assert.deepEqual(row, { label: "5-hour window", percent: 42, level: "ok", text: "42% used", raw: "0.42", pace: "42% used, 60% of the window gone, projected 70% at the reset: on pace.", tick: 0.6, reset: "resets in 2h 0m", resetAtMs: NOW + 2 * H });
  assert.equal(row.text, "42% used");
  assert.equal(row.reset, "resets in 2h 0m");
  assert.equal(row.resetAtMs, NOW + 2 * H);
  assert.ok(Math.abs(row.tick! - 0.6) < 1e-9);
  assert.equal(row.pace, paceSentenceOf(0.42, NOW / 1000 + 7200, 18_000, NOW));
  assert.equal(meterRows(meter([win({ text: "92% left", usedPercent: 8 })]), NOW)[0]!.text, "92% left", "text override wins");
});

test("meterRows: stale has no pace and no tick; a reset window keeps its note even there", () => {
  const stale = meterRows(meter([pacing(), pacing({ id: "7d", label: "7-day window", reset: true, usedPercent: 0, resetsAt: NOW - 1000, resetNote: RESET_NOTE })], { state: "stale" }), NOW);
  assert.equal("pace" in stale[0]!, false);
  assert.equal("tick" in stale[0]!, false);
  assert.equal(stale[1]!.pace, RESET_NOTE);
  assert.equal("tick" in stale[1]!, false);
  assert.ok("pace" in meterRows(meter([pacing()]), NOW)[0]!, "positive control: an ok meter has the pace");
});

test("meterRows: too early to judge; a reset row; no windowSec means no pace and no tick", () => {
  const early = meterRows(meter([pacing({ resetsAt: NOW + 4.9 * H })]), NOW)[0]!; // 2 % gone
  assert.equal(early.pace, "Too early to judge the pace.");
  assert.equal("tick" in early, false);
  const reset = meterRows(meter([win({ reset: true, usedPercent: 90, resetsAt: NOW - 1000, resetNote: RESET_NOTE })]), NOW)[0]!;
  assert.deepEqual(reset, { label: "5-hour window", percent: 0, level: "ok", text: "Reset", pace: RESET_NOTE, reset: "reset", resetAtMs: NOW - 1000 });
  const noLen = meterRows(meter([win({ resetsAt: NOW + 2 * H })]), NOW)[0]!;
  assert.equal("pace" in noLen, false);
  assert.equal("tick" in noLen, false);
  assert.equal(noLen.reset, "resets in 2h 0m");
});

test("meterRows: the rows are drawn in every state, empty without windows, rounded percent with the unrounded level", () => {
  for (const state of ["unconfigured", "unauthorized", "rate_limited", "unavailable", "stale"] as const) {
    const rows = meterRows(meter([pacing()], { state }), NOW);
    assert.equal(rows.length, 1, state);
    assert.ok(!("pace" in rows[0]!) && !("tick" in rows[0]!), `${state}: a window with a length still has no pace or tick`);
  }
  assert.deepEqual(meterRows(meter([]), NOW), []);
  const r = meterRows(meter([win({ usedPercent: 79.6 })]), NOW)[0]!;
  assert.equal(r.percent, 80);
  assert.equal(r.level, "ok", "79.6 is below the 80 threshold even though it displays 80");
  assert.equal(meterRows(meter([win({ usedPercent: Number.NaN })]), NOW)[0]!.percent, 0);
  assert.equal(meterRows(meter([win({ usedPercent: 250 })]), NOW)[0]!.percent, 100);
  assert.equal(meterRows(meter([win({ resetsAt: Number.NaN })]), NOW)[0]!.reset, undefined);
});

test("meterChip: the chip the retired Claude chip function built for the same numbers (value, percent, tick, level, aria suffix)", () => {
  const c = meterChip(meter([{ id: "5h", label: "5-hour window", usedPercent: 35, resetsAt: NOW + H, windowSec: 18_000, chipLabel: "claude 5h", aria: "Claude 5-hour limit 35 % used, resets in 1h 0m" }]), NOW)!;
  assert.deepEqual({ ...c, percent: Math.round(c.percent! * 1e9) / 1e9 }, { label: "claude 5h", value: "35%", percent: 35, tick: 0.8, level: "ok", dim: false, aria: "Claude 5-hour limit 35 % used, resets in 1h 0m. 35% used, 80% of the window gone, projected 44% at the reset: on pace." });
});

test("paceSentenceOf: the shared pace text", () => {
  assert.equal(paceSentenceOf(0.42, NOW / 1000 + 7200, 18_000, NOW), "42% used, 60% of the window gone, projected 70% at the reset: on pace.");
  assert.equal(paceSentenceOf(1, NOW / 1000 + 7200, 18_000, NOW), "Limit reached, resets in 2h 0m.");
  assert.equal(paceSentenceOf(0.1, NOW / 1000 + 17_900, 18_000, NOW), "Too early to judge the pace.");
  assert.equal(paceSentenceOf(0.1, undefined, 18_000, NOW), undefined);
});

// --- ordering and overflow (T3) ---
const lv = (id: string, used: number, o: Partial<Meter> = {}): Meter => meter([win({ usedPercent: used })], { id, title: id, ...o });
const ids = (cs: MeterChip[]) => cs.map((c) => c.id);

test("orderedChips: the keeps; a meter without a chip is dropped; crit, warn, ok; stable within a level", () => {
  assert.deepEqual([KEEP_PHONE, KEEP_WIDE], [2, 4]);
  const ms = [lv("a", 10), lv("b", 96), lv("c", 85), lv("d", 20), lv("e", 0, { state: "unconfigured" }), lv("f", 5, { windows: [] })];
  assert.deepEqual(ids(orderedChips(ms, NOW)), ["b", "c", "a", "d"]);
  assert.deepEqual(ids(orderedChips([lv("x", 90), lv("y", 85), lv("z", 99), lv("w", 97)], NOW)), ["z", "w", "x", "y"], "stable inside crit and inside warn");
  assert.deepEqual(orderedChips([], NOW), []);
  assert.deepEqual(orderedChips([lv("a", 10)], NOW)[0]!.chip, meterChip(lv("a", 10), NOW));
});

test("orderedChips: a text chip counts with its level (unauthorized is crit and sorts first; busy is warn)", () => {
  const ms = [lv("a", 10), lv("b", 85), lv("c", 10, { state: "unauthorized", title: "Radius" }), lv("d", 10, { state: "rate_limited" })];
  assert.deepEqual(ids(orderedChips(ms, NOW)), ["c", "b", "d", "a"]);
});

test("overflowOf: undefined up to keep chips, else the count and the worst level of the hidden ones", () => {
  const mk = (levels: ("ok" | "warn" | "crit")[]): MeterChip[] => levels.map((l, i) => ({ id: String(i), chip: { label: "x", value: "", level: l, dim: false, aria: "" } }));
  const sixteen = mk(Array.from({ length: 16 }, (_, i) => (i === 15 ? "crit" : "ok")));
  for (const keep of [2, 4]) {
    assert.equal(overflowOf(mk([]), keep), undefined, `0 chips keep ${keep}`);
    assert.equal(overflowOf(mk(["crit", "crit"]), keep), undefined, "2 chips");
    assert.equal(overflowOf(mk(["ok", "ok", "ok"]), keep)?.n, keep === 2 ? 1 : undefined, "3 chips");
    assert.equal(overflowOf(mk(["ok", "ok", "ok", "ok"]), keep)?.n, keep === 2 ? 2 : undefined, "4 chips");
    assert.equal(overflowOf(mk(["ok", "ok", "ok", "ok", "ok"]), keep)?.n, keep === 2 ? 3 : 1, "5 chips");
    assert.deepEqual(overflowOf(sixteen, keep), { n: 16 - keep, level: "crit" }, `16 chips keep ${keep}`);
  }
  assert.deepEqual(overflowOf(mk(["crit", "ok", "ok"]), 2), { n: 1, level: "ok" }, "the shown crit does not colour the +1");
  assert.deepEqual(overflowOf(mk(["crit", "ok", "warn", "ok"]), 2), { n: 2, level: "warn" });
  assert.deepEqual(overflowOf(mk(["ok", "ok", "ok", "ok", "warn"]), 4), { n: 1, level: "warn" });
  assert.deepEqual(overflowOf(mk(["ok", "ok", "ok", "ok", "ok"]), 2), { n: 3, level: "ok" });
  assert.deepEqual(overflowOf(mk(["ok", "ok", "ok"]), 2), { n: 1, level: "ok" });
  assert.equal(overflowOf(mk(["ok", "ok", "ok", "ok"]), 2)?.n, 2);
});
