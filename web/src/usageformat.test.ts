// SPIKE (throwaway): the pure formatting of the usage meters.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeUsage, OllamaUsage, RadiusUsage } from "../../src/shared/usage.ts";
import {
  claudeChip, claudeRows, localTime, RESET_NOTE, windowAt, paceTick, formatAsOf, formatResetIn, levelOf, LEVEL_TOKEN, ollamaChip, ollamaRows, pace, paceSentence, ollamaStatusText, usd, claudeStatusText, radiusRows, radiusStatusText, radiusIsStale, usd2, radiusChip,
} from "./usageformat.ts";

const NOW = 1_800_000_000_000; // ms
const sec = (msAgo: number) => (NOW - msAgo) / 1000;
const claude = (w5?: number, w7?: number, o: Partial<{ state: "ok" | "stale"; updatedAt: number; status: string }> = {}): ClaudeUsage => ({
  state: o.state ?? "ok", updatedAt: o.updatedAt ?? sec(60_000), ...(o.status ? { status: o.status } : {}),
  windows: { ...(w5 !== undefined ? { "5h": { utilization: w5, resetsAt: NOW / 1000 + 3600 } } : {}), ...(w7 !== undefined ? { "7d": { utilization: w7, resetsAt: NOW / 1000 + 86_400 } } : {}) },
});
const credits = (balance: number, allowance: number): OllamaUsage => ({ state: "ok", plan: "credits", checkedAt: NOW, balanceUsd: balance, allowanceUsd: allowance, purchasedUsd: 0, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" });
const legacy = (session: number, weekly: number): OllamaUsage => ({ state: "ok", plan: "legacy", checkedAt: NOW, purchasedUsd: 0, session: { remainingPercent: session, resetsAt: new Date(NOW + 7_140_000).toISOString() }, weekly: { remainingPercent: weekly, resetsAt: "2026-12-08T00:00:00Z" } });

test("levelOf: amber from 80 % used, red from 95 %", () => {
  assert.equal(levelOf(0), "ok");
  assert.equal(levelOf(79.9), "ok");
  assert.equal(levelOf(80), "warn");
  assert.equal(levelOf(94.9), "warn");
  assert.equal(levelOf(95), "crit");
  assert.equal(levelOf(100), "crit");
  assert.equal(levelOf(Number.NaN), "ok");
});

test("the level colours are palette token names (no literal colours)", () => {
  for (const t of Object.values(LEVEL_TOKEN)) assert.match(t, /^--[a-z-]+$/);
  assert.deepEqual(Object.keys(LEVEL_TOKEN).sort(), ["crit", "ok", "warn"]);
});

test("usd: whole dollars from 10 up, cents below", () => {
  assert.equal(usd(72), "$72");
  assert.equal(usd(72.6), "$73");
  assert.equal(usd(300), "$300");
  assert.equal(usd(7.2), "$7.20");
  assert.equal(usd(0), "$0.00");
  assert.equal(usd(Number.NaN), "$?");
  assert.equal(usd(-3), "$0.00");
});

test("claude pill: the 5h window as label + bar value + whole percent, aria with the reset", () => {
  const c = claudeChip(claude(0.35, 0.18), NOW);
  assert.deepEqual(c, { label: "claude 5h", value: "35%", percent: 35, level: "ok", tick: 0.8, dim: false, aria: "Claude 5-hour limit 35 % used, resets in 1h 0m. 35% used, 80% of the window gone, projected 44% at the reset: on pace." });
  assert.equal(claudeChip(claude(0.424), NOW)?.value, "42%");
  assert.equal(claudeChip(claude(0.424), NOW)?.percent, 42.4);
});

test("claude pill: only the 5h window sets the level (amber from 80 % used, red from 95 %); 7d only as a fallback", () => {
  assert.equal(claudeChip(claude(0.1, 0.99), NOW)?.level, "ok");
  assert.equal(claudeChip(claude(0.8), NOW)?.level, "warn");
  assert.equal(claudeChip(claude(0.95), NOW)?.level, "crit");
  const only7 = claudeChip(claude(undefined, 0.3), NOW);
  assert.equal(only7?.label, "claude 7d");
  assert.equal(only7?.value, "30%");
});

test("claude pill: values outside 0..1 are clamped (a bad reading never draws past the bar)", () => {
  assert.equal(claudeChip(claude(1.7), NOW)?.percent, 100);
  assert.equal(claudeChip(claude(-0.2), NOW)?.percent, 0);
  assert.equal(claudeChip(claude(Number.NaN, 0.2), NOW)?.label, "claude 7d");
});

test("claude pill: hidden while unconfigured or without any window; a stale reading is dimmed and keeps 'as of' (short in the pill, full in aria)", () => {
  assert.equal(claudeChip({ state: "unconfigured" }, NOW), undefined);
  assert.equal(claudeChip({ state: "ok", updatedAt: sec(1000), windows: {} }, NOW), undefined);
  const c = claudeChip(claude(0.42, 0.18, { state: "stale", updatedAt: sec(12 * 60_000) }), NOW);
  assert.equal(c?.value, "42% · 12m");
  assert.equal(c?.dim, true);
  assert.match(c?.aria ?? "", /as of 12m$/);
  assert.equal(c?.tick, undefined); // no pace verdict on an old reading
});

// --- pace: is the usage ahead of the time? ---
const W5 = 18_000;
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const at = (elapsed: number) => ({ now: 1_800_000_000, reset: 1_800_000_000 + (1 - elapsed) * W5 }); // a window `elapsed` of the way through at `now`

test("pace: no verdict without a reset time or in the first 5 % of the window", () => {
  assert.equal(pace(0.4, undefined, W5, 1000), undefined);
  assert.equal(pace(0.4, Number.NaN, W5, 1000), undefined);
  assert.equal(pace(Number.NaN, 5000, W5, 1000), undefined);
  assert.equal(pace(0.4, 1_800_000_000 + 17_101, W5, 1_800_000_000), undefined); // 899 s = 4.99 % gone
  near(pace(0.01, 1_800_000_000 + 17_100, W5, 1_800_000_000)?.elapsed, 0.05); // exactly 5 % is judged
});

test("pace: projected = used / elapsed; fast from exactly 1.0, with the time to the limit and how much before the reset", () => {
  const a = at(0.2);
  const slow = pace(0.14, a.reset, W5, a.now);
  assert.deepEqual([slow?.fast, slow?.toLimitSec], [false, undefined]);
  near(slow?.projected, 0.7);
  const edge = pace(0.5, at(0.5).reset, W5, at(0.5).now);
  assert.deepEqual([edge?.fast, edge?.projected, edge?.toLimitSec, edge?.beforeResetSec], [true, 1, 9000, 0]); // limit right at the reset: not under
  const fast = pace(0.42, a.reset, W5, a.now); // 42 % after 20 % of 5 h = 1 h: the rest (58 %) takes 1.38 h
  assert.equal(fast?.fast, true);
  assert.ok(Math.abs((fast?.toLimitSec ?? 0) - (0.58 * 3600) / 0.42) < 1e-6);
  assert.ok(Math.abs((fast?.beforeResetSec ?? 0) - (4 * 3600 - (0.58 * 3600) / 0.42)) < 1e-6);
});

test("pace: the limit reached, a raw value above 1 and a reset that has passed", () => {
  const a = at(0.5);
  const full = pace(1, a.reset, W5, a.now);
  assert.deepEqual([full?.reached, full?.fast, full?.toLimitSec], [true, true, undefined]);
  const over = pace(1.7, a.reset, W5, a.now);
  assert.deepEqual([over?.used, over?.reached], [1, true]);
  assert.equal(pace(-0.3, a.reset, W5, a.now)?.used, 0);
  const past = pace(0.4, 1000, W5, 5000); // reset 4000 s ago: the whole window has elapsed
  assert.deepEqual([past?.elapsed, past?.fast], [1, false]);
});

const claudeAt = (util: number, resetInSec: number, o: Partial<{ state: "ok" | "stale" }> = {}): ClaudeUsage => ({ state: o.state ?? "ok", updatedAt: NOW / 1000 - 60, windows: { "5h": { utilization: util, resetsAt: NOW / 1000 + resetInSec } } });

test("claude pill: a tick at the elapsed share and a ▲ after the percent only when the limit would be hit before the reset", () => {
  const fast = claudeChip(claudeAt(0.42, 4 * 3600), NOW); // 20 % of the window gone, 42 % used
  near(fast?.tick, 0.2);
  assert.equal(fast?.value, "42% ▲");
  assert.match(fast?.aria ?? "", /Ahead of pace: 42% used after 20% of the window; at this rate the limit is reached in 1 h 23 min, 2 h 37 min before the reset\.$/);
  const ok = claudeChip(claudeAt(0.3, 3 * 3600), NOW); // 40 % gone, 30 % used: projected 75 %
  near(ok?.tick, 0.4);
  assert.equal(ok?.value, "30%");
  assert.match(ok?.aria ?? "", /projected 75% at the reset: on pace\.$/);
});

test("claude pill: no tick and no arrow while the verdict is undefined (too early, no reset time, stale)", () => {
  const early = claudeChip(claudeAt(0.1, 17_500), NOW); // 2.8 % gone
  assert.deepEqual([early?.tick, early?.value], [undefined, "10%"]);
  assert.match(early?.aria ?? "", /Too early to judge the pace\.$/);
  const noReset = claudeChip({ state: "ok", updatedAt: NOW / 1000, windows: { "5h": { utilization: 0.9 } } }, NOW);
  assert.deepEqual([noReset?.tick, noReset?.value, noReset?.aria], [undefined, "90%", "Claude 5-hour limit 90 % used"]);
  const stale = claudeChip(claudeAt(0.9, 4 * 3600, { state: "stale" }), NOW);
  assert.deepEqual([stale?.tick, stale?.value.includes("▲")], [undefined, false]);
});

test("the Ollama pill has no tick and no arrow", () => {
  for (const o of [credits(10, 300), legacy(5, 5)]) {
    const c = ollamaChip(o, NOW);
    assert.equal(c?.tick, undefined);
    assert.ok(!c?.value.includes("▲"));
  }
});

test("pace sentences for the panel: on pace, ahead of pace, limit reached, too early", () => {
  const w = (util: number, resetInSec: number) => ({ utilization: util, resetsAt: NOW / 1000 + resetInSec });
  assert.equal(paceSentence(w(0.42, 2 * 3600), "5h", NOW), "42% used, 60% of the window gone, projected 70% at the reset: on pace.");
  assert.equal(paceSentence(w(0.42, 4 * 3600), "5h", NOW), "Ahead of pace: 42% used after 20% of the window; at this rate the limit is reached in 1 h 23 min, 2 h 37 min before the reset.");
  assert.equal(paceSentence(w(1, 7140), "5h", NOW), "Limit reached, resets in 1h 59m.");
  assert.equal(paceSentence(w(1.3, 7140), "5h", NOW), "Limit reached, resets in 1h 59m.");
  assert.equal(paceSentence(w(0.2, 17_800), "5h", NOW), "Too early to judge the pace.");
  assert.equal(paceSentence({ utilization: 0.5 }, "5h", NOW), undefined);
  assert.equal(paceSentence(undefined, "5h", NOW), undefined);
  assert.equal(paceSentence(w(0.5, 5 * 86_400), "7d", NOW), "Ahead of pace: 50% used after 29% of the window; at this rate the limit is reached in 2 d, 3 d before the reset.");
});

test("claude rows carry the pace sentence of each window, except on a stale reading", () => {
  const c: ClaudeUsage = { state: "ok", updatedAt: NOW / 1000, windows: { "5h": { utilization: 0.42, resetsAt: NOW / 1000 + 2 * 3600 }, "7d": { utilization: 0.1, resetsAt: NOW / 1000 + 6 * 86_400 } } };
  assert.deepEqual(claudeRows(c, NOW).map((r) => r.pace), ["42% used, 60% of the window gone, projected 70% at the reset: on pace.", "10% used, 14% of the window gone, projected 70% at the reset: on pace."]);
  assert.deepEqual(claudeRows({ ...c, state: "stale" }, NOW).map((r) => r.pace), [undefined, undefined]);
  assert.deepEqual(ollamaRows(legacy(75, 15), NOW).map((r) => "pace" in r), [false, false]);
});

test("claude rows carry the tick (elapsed share) of both windows; none without a verdict, on a stale reading or for Ollama", () => {
  const c: ClaudeUsage = { state: "ok", updatedAt: NOW / 1000, windows: { "5h": { utilization: 0.42, resetsAt: NOW / 1000 + 4 * 3600 }, "7d": { utilization: 0.1, resetsAt: NOW / 1000 + 3.5 * 86_400 } } };
  const t = claudeRows(c, NOW).map((r) => r.tick);
  near(t[0], 0.2);
  near(t[1], 0.5);
  const early: ClaudeUsage = { ...c, windows: { "5h": { utilization: 0.1, resetsAt: NOW / 1000 + 17_800 }, "7d": { utilization: 0.1 } } }; // 1 % gone; no reset time
  assert.deepEqual(claudeRows(early, NOW).map((r) => "tick" in r), [false, false]);
  assert.deepEqual(claudeRows({ ...c, state: "stale" }, NOW).map((r) => "tick" in r), [false, false]);
  assert.deepEqual(ollamaRows(legacy(75, 15), NOW).map((r) => "tick" in r), [false, false]);
  assert.deepEqual(ollamaRows(credits(72, 300), NOW).map((r) => "tick" in r), [false]);
});

test("ollama pill, credits plan: bar = used share of the allowance, text = the remaining dollars; amber at >= 80 % used, red at >= 95 %", () => {
  assert.deepEqual(ollamaChip(credits(72, 300), NOW), { label: "ollama", value: "$72", percent: 76, level: "ok", dim: false, aria: "Ollama credits $72 of $300 left" });
  assert.equal(ollamaChip(credits(60, 300), NOW)?.level, "warn"); // 80 % used
  assert.equal(ollamaChip(credits(61, 300), NOW)?.level, "ok");
  assert.equal(ollamaChip(credits(15, 300), NOW)?.level, "crit"); // 95 % used
  assert.equal(ollamaChip(credits(0, 300), NOW)?.level, "crit");
  assert.equal(ollamaChip(credits(300, 0), NOW)?.percent, 0); // no allowance: nothing to divide by
  assert.equal(ollamaChip(credits(500, 300), NOW)?.percent, 0); // more than the allowance (a top-up): not negative usage
});

test("ollama pill, legacy plan: the session bar (used = 100 - remaining), the week does not count", () => {
  assert.deepEqual(ollamaChip(legacy(65, 40), NOW), { label: "ollama", value: "35%", percent: 35, level: "ok", dim: false, aria: "Ollama session limit 35 % used, resets in 1h 59m" });
  assert.equal(ollamaChip(legacy(20, 90), NOW)?.level, "warn");
  assert.equal(ollamaChip(legacy(5, 90), NOW)?.level, "crit");
  assert.equal(ollamaChip(legacy(75, 1), NOW)?.level, "ok"); // a nearly used-up week is in the panel
  assert.equal(ollamaChip(legacy(120, -4), NOW)?.percent, 0);
});

test("ollama chip: hidden while unconfigured; errors keep the short text pill and a level", () => {
  assert.equal(ollamaChip({ state: "unconfigured" }, NOW), undefined);
  assert.deepEqual(ollamaChip({ state: "unauthorized" }, NOW), { label: "ollama key rejected", value: "", level: "crit", dim: false, aria: "ollama key rejected" });
  assert.deepEqual(ollamaChip({ state: "rate_limited" }, NOW), { label: "ollama busy", value: "", level: "warn", dim: true, aria: "ollama busy" });
  assert.deepEqual(ollamaChip({ state: "unavailable" }, NOW), { label: "ollama unavailable", value: "", level: "warn", dim: true, aria: "ollama unavailable" });
});

test("formatAsOf: just now, minutes, hours, days; a clock ahead is just now", () => {
  assert.equal(formatAsOf(NOW, NOW - 10_000), "just now");
  assert.equal(formatAsOf(NOW, NOW - 90_000), "1m");
  assert.equal(formatAsOf(NOW, NOW - 59 * 60_000), "59m");
  assert.equal(formatAsOf(NOW, NOW - 3 * 3_600_000), "3h");
  assert.equal(formatAsOf(NOW, NOW - 47 * 3_600_000), "47h");
  assert.equal(formatAsOf(NOW, NOW - 3 * 86_400_000), "3d");
  assert.equal(formatAsOf(NOW, NOW + 5000), "just now");
});

test("formatResetIn: a countdown in the two biggest units", () => {
  assert.equal(formatResetIn(NOW, NOW + 20_000), "in under a minute");
  assert.equal(formatResetIn(NOW, NOW + 12 * 60_000), "in 12m");
  assert.equal(formatResetIn(NOW, NOW + (3 * 60 + 20) * 60_000), "in 3h 20m");
  assert.equal(formatResetIn(NOW, NOW + (2 * 24 + 4) * 3_600_000), "in 2d 4h");
  assert.equal(formatResetIn(NOW, NOW - 1000), "now");
});

test("claude rows for the panel: label, percent, level, reset countdown and the raw value", () => {
  const rows = claudeRows(claude(0.42, 0.9), NOW);
  assert.deepEqual(rows.map((r) => [r.label, r.percent, r.level, r.raw]), [["5-hour window", 42, "ok", "0.42"], ["7-day window", 90, "warn", "0.9"]]);
  assert.equal(rows[0].reset, "resets in 1h 0m");
  assert.equal(rows[0].resetAtMs, NOW + 3_600_000);
  assert.equal(claudeRows({ state: "unconfigured" }, NOW).length, 0);
});

test("ollama rows for the panel: used percent bars with a text", () => {
  const c = ollamaRows(credits(72, 300), NOW);
  assert.deepEqual(c.map((r) => [r.label, r.percent, r.level, r.text]), [["Included credits", 76, "ok", "$72 of $300 left"]]);
  const l = ollamaRows(legacy(75, 15), NOW);
  assert.deepEqual(l.map((r) => [r.label, r.percent, r.level, r.text]), [["Session", 25, "ok", "75% left"], ["Week", 85, "warn", "15% left"]]);
  assert.equal(ollamaRows({ state: "unauthorized" }, NOW).length, 0);
});

test("state texts for the panel: what is wrong and what to do", () => {
  assert.equal(ollamaStatusText({ state: "unconfigured" }), "Not configured: set ollamaKeyFile in config.json");
  assert.equal(ollamaStatusText({ state: "unauthorized" }), "Ollama key rejected (401)");
  assert.match(ollamaStatusText({ state: "rate_limited" }) ?? "", /rate limit/i);
  assert.match(ollamaStatusText({ state: "unavailable" }) ?? "", /unavailable/i);
  assert.equal(ollamaStatusText(credits(1, 2)), undefined);
  assert.match(claudeStatusText({ state: "unconfigured" }) ?? "", /usage-export/);
  assert.equal(claudeStatusText(claude(0.1)), undefined);
  assert.match(claudeStatusText(claude(0.1, undefined, { state: "stale", updatedAt: sec(7 * 3_600_000) }), NOW) ?? "", /as of 7h/);
});

// --- a window past its resetsAt is KNOWN to have reset (lc36): the old reading no longer counts ---
const R = NOW / 1000; // resetsAt in seconds
const two = (w5: { utilization: number; resetsAt?: number } | undefined, w7?: { utilization: number; resetsAt?: number }, state: "ok" | "stale" = "ok"): ClaudeUsage =>
  ({ state, updatedAt: NOW / 1000 - 3600, windows: { ...(w5 ? { "5h": w5 } : {}), ...(w7 ? { "7d": w7 } : {}) } });

test("windowAt: before resetsAt unchanged; at and after resetsAt it is 0 and flagged reset; no resetsAt or a NaN reading are unchanged / no reading", () => {
  assert.deepEqual(windowAt({ utilization: 0.9, resetsAt: R + 1 }, NOW), { utilization: 0.9, resetsAt: R + 1, reset: false });
  assert.equal(windowAt({ utilization: 0.9, resetsAt: R }, NOW - 1)?.reset, false, "one millisecond BEFORE resetsAt: still the old reading");
  assert.deepEqual(windowAt({ utilization: 0.9, resetsAt: R }, NOW), { utilization: 0, resetsAt: R, reset: true }, "exactly at resetsAt");
  assert.deepEqual(windowAt({ utilization: 0.9, resetsAt: R - 600 }, NOW), { utilization: 0, resetsAt: R - 600, reset: true });
  assert.deepEqual(windowAt({ utilization: 0.9 }, NOW), { utilization: 0.9, reset: false }, "no resetsAt: unchanged");
  assert.deepEqual(windowAt({ utilization: 0.9, resetsAt: Number.NaN }, NOW), { utilization: 0.9, reset: false });
  assert.equal(windowAt({ utilization: Number.NaN, resetsAt: R - 1 }, NOW), undefined, "a NaN reading is still no reading");
  assert.equal(windowAt(undefined, NOW), undefined);
});

test("the claude chip: one second BEFORE the reset the old 90 % is kept; AT the reset and well after it reads `0% · reset` (level ok, no ▲, no tick, the reset time in aria)", () => {
  const before = claudeChip(two({ utilization: 0.9, resetsAt: R + 1 }), NOW);
  assert.equal(before?.value.startsWith("90%"), true);
  assert.equal(before?.level, "warn");
  for (const resetsAt of [R, R - 1, R - 3600, R - 86_400]) {
    const c = claudeChip(two({ utilization: 0.9, resetsAt }), NOW);
    assert.equal(c?.value, "0% · reset", String(resetsAt));
    assert.equal(c?.percent, 0);
    assert.equal(c?.level, "ok");
    assert.equal(c?.dim, false);
    assert.equal(c?.tick, undefined);
    assert.ok(!c?.value.includes("▲") && !c?.aria.includes("90"), c?.aria);
    assert.equal(c?.aria, `Claude 5-hour limit reset at ${localTime(resetsAt * 1000)}, new reading with the next request`);
  }
});

test("the 5h window reset but the 7d did not: the chip stays the 5h chip at `0% · reset` (the 7d figure stays in the panel); only a missing 5h falls back to 7d", () => {
  const c = two({ utilization: 0.9, resetsAt: R - 60 }, { utilization: 0.6, resetsAt: R + 86_400 });
  assert.equal(claudeChip(c, NOW)?.label, "claude 5h");
  assert.equal(claudeChip(c, NOW)?.value, "0% · reset");
  const rows = claudeRows(c, NOW);
  assert.deepEqual(rows.map((r) => [r.label, r.percent, r.text]), [["5-hour window", 0, "Reset"], ["7-day window", 60, "60% used"]]);
  assert.equal(claudeChip(two(undefined, { utilization: 0.6, resetsAt: R + 86_400 }), NOW)?.label, "claude 7d", "no 5h reading at all: the 7d fallback as before");
  assert.equal(claudeChip(two({ utilization: Number.NaN, resetsAt: R - 60 }, { utilization: 0.6, resetsAt: R + 86_400 }), NOW)?.label, "claude 7d", "a NaN 5h is still no reading");
});

test("GUARD: a window without resetsAt is unchanged (no reset can be known; passes on the old code)", () => {
  const c = claudeChip(two({ utilization: 0.9 }), NOW);
  assert.equal(c?.value, "90%");
  assert.equal(c?.level, "warn");
  assert.deepEqual(claudeRows(two({ utilization: 0.9 }), NOW).map((r) => [r.text, r.percent]), [["90% used", 90]]);
});

test("the mirror case: the 7d window reset but the 5h did not -> the chip is the normal 5h chip, the rows are [5h real percent, 7d Reset]", () => {
  const c = two({ utilization: 0.5, resetsAt: R + 3600 }, { utilization: 0.8, resetsAt: R - 60 });
  const chip = claudeChip(c, NOW);
  assert.equal(chip?.label, "claude 5h");
  assert.equal(chip?.value.startsWith("50%"), true);
  assert.deepEqual(claudeRows(c, NOW).map((r) => [r.label, r.percent, r.text]), [["5-hour window", 50, "50% used"], ["7-day window", 0, "Reset"]]);
});

test("both windows reset: the chip is the 5h `0% · reset` and both rows are Reset rows", () => {
  const c = two({ utilization: 0.9, resetsAt: R - 60 }, { utilization: 0.8, resetsAt: R - 30 });
  assert.equal(claudeChip(c, NOW)?.value, "0% · reset");
  assert.deepEqual(claudeRows(c, NOW).map((r) => [r.label, r.percent, r.text, r.pace]), [["5-hour window", 0, "Reset", RESET_NOTE], ["7-day window", 0, "Reset", RESET_NOTE]]);
});

test("the chip aria and the panel row show the reset time in ONE format (localTime)", () => {
  const c = two({ utilization: 0.9, resetsAt: R - 600 });
  assert.ok(claudeChip(c, NOW)?.aria.includes(localTime((R - 600) * 1000)));
  assert.equal(claudeRows(c, NOW)[0].resetAtMs, (R - 600) * 1000);
});

test("a stale reading still dims and keeps its own behaviour; a stale reading with a passed reset also reads reset (dimmed)", () => {
  const stale = claudeChip(two({ utilization: 0.9, resetsAt: R + 3600 }, undefined, "stale"), NOW);
  assert.equal(stale?.dim, true);
  assert.equal(stale?.value, "90% · 1h");
  const staleReset = claudeChip(two({ utilization: 0.9, resetsAt: R - 3600 }, undefined, "stale"), NOW);
  assert.equal(staleReset?.value, "0% · reset");
  assert.equal(staleReset?.dim, true);
});

test("the panel: a reset window is a Reset row (0, ok, the note, the reset time, NO raw value of the old window); pace and tick are gone; a future window is unchanged", () => {
  const rows = claudeRows(two({ utilization: 0.9, resetsAt: R - 600 }, { utilization: 0.3, resetsAt: R + 4 * 86_400 }), NOW);
  const r = rows[0];
  assert.deepEqual(r, { label: "5-hour window", percent: 0, level: "ok", text: "Reset", pace: RESET_NOTE, reset: "reset", resetAtMs: (R - 600) * 1000 });
  assert.equal(RESET_NOTE, "Reset; the next reading arrives with the next Claude request.");
  assert.equal(rows[1].text, "30% used");
  assert.equal(rows[1].raw, "0.3");
  assert.equal(paceTick({ utilization: 0.9, resetsAt: R - 1 }, "5h", NOW).tick, undefined);
  assert.equal(paceSentence({ utilization: 1, resetsAt: R - 1 }, "5h", NOW), RESET_NOTE, "a full window that has reset is no longer `Limit reached`");
});

test("the chip changes with the clock alone: the same reading flips from 90 % to `0% · reset` as nowMs crosses resetsAt (the 30 s status-bar tick re-renders it)", () => {
  const c = two({ utilization: 0.9, resetsAt: R + 20 });
  assert.equal(claudeChip(c, NOW)?.value.startsWith("90%"), true);
  assert.equal(claudeChip(c, NOW + 30_000)?.value, "0% · reset");
});

// --- [lc39] the next reset: one-shot refresh and the server clock ---
import { mock } from "node:test";
import { msUntilNextReset, refreshAtNextReset } from "./usageformat.ts";
import { nowMs, setServerNow } from "./clock.ts";

const resets = (r5?: number, r7?: number): ClaudeUsage => ({
  state: "ok", updatedAt: NOW / 1000 - 60,
  windows: { ...(r5 !== undefined ? { "5h": { utilization: 0.5, resetsAt: r5 } } : {}), ...(r7 !== undefined ? { "7d": { utilization: 0.5, resetsAt: r7 } } : {}) },
});

test("msUntilNextReset: the earliest FUTURE reset (+250 ms), past ones ignored, never negative", () => {
  assert.equal(msUntilNextReset(resets(NOW / 1000 + 3600, NOW / 1000 + 60), NOW), 60_250);
  assert.equal(msUntilNextReset(resets(NOW / 1000 - 5, NOW / 1000 + 86_400), NOW), 86_400_250);
  assert.equal(msUntilNextReset(resets(NOW / 1000, NOW / 1000 - 1), NOW), undefined, "a reset exactly now has passed");
  assert.equal(msUntilNextReset(resets(NOW / 1000 + 0.001), NOW), 251);
});

test("msUntilNextReset: undefined for unconfigured, no windows, no resetsAt or a non-finite one; capped for a far reset", () => {
  assert.equal(msUntilNextReset({ state: "unconfigured" }, NOW), undefined);
  assert.equal(msUntilNextReset(resets(), NOW), undefined);
  assert.equal(msUntilNextReset({ state: "ok", updatedAt: 1, windows: { "5h": { utilization: 0.1 } } }, NOW), undefined);
  assert.equal(msUntilNextReset(resets(Number.NaN, Number.POSITIVE_INFINITY), NOW), undefined);
  assert.equal(msUntilNextReset(resets(NOW / 1000 + 90 * 86_400), NOW), 2_147_000_000);
});

test("refreshAtNextReset: ONE timer at the next reset, no 30 s tick needed; cleanup cancels; nothing to arm gives undefined", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const off = refreshAtNextReset(resets(NOW / 1000 + 100), NOW, () => calls++);
  assert.ok(off);
  t.mock.timers.tick(99_000);
  assert.equal(calls, 0);
  t.mock.timers.tick(1_250);
  assert.equal(calls, 1, "fired 100.25 s in, long before a second 30 s tick would matter and not 30 s late");
  t.mock.timers.tick(200_000);
  assert.equal(calls, 1, "one shot");
  const cancelled = refreshAtNextReset(resets(NOW / 1000 + 10), NOW, () => calls++);
  cancelled?.();
  t.mock.timers.tick(20_000);
  assert.equal(calls, 1);
  assert.equal(refreshAtNextReset({ state: "unconfigured" }, NOW, () => calls++), undefined);
});

test("a skewed server clock: the chip flips to '0% · reset' at the SERVER's reset time, not the device's", (t) => {
  const reset = NOW / 1000 + 600; // epoch s on the server clock
  const c = resets(reset);
  const serverAt = (msBeforeReset: number) => reset * 1000 - msBeforeReset;
  t.mock.timers.enable({ apis: ["Date"], now: serverAt(60_000) + 400_000 }); // the DEVICE clock is 400 s fast
  try {
    setServerNow(serverAt(60_000)); // the frame says what time it is on the server
    assert.doesNotMatch(claudeChip(c, nowMs())?.value ?? "", /0% · reset/);
    assert.match(claudeChip(c, Date.now())?.value ?? "", /0% · reset/, "the raw device clock would have flipped 340 s early");
    t.mock.timers.tick(59_000); // 1 s before the reset on the server
    assert.doesNotMatch(claudeChip(c, nowMs())?.value ?? "", /0% · reset/);
    t.mock.timers.tick(1_000); // the server's reset time
    assert.match(claudeChip(c, nowMs())?.value ?? "", /0% · reset/);
  } finally { setServerNow(5_000, 5_000); }
});

// --- Radius (lc42) ---
const rad = (o: Partial<{ state: "ok" | "stale"; checkedAt: number; used: number; allowance: number }> = {}): Extract<RadiusUsage, { checkedAt: number }> => ({
  state: o.state ?? "ok", checkedAt: o.checkedAt ?? NOW - 60_000, periodEnd: NOW + 5 * 86_400_000, allowance: o.allowance ?? 100, used: o.used ?? 12.5, overflow: false, available: 0,
});

test("usd2: two decimals, garbage is ?", () => {
  assert.equal(usd2(12.5), "12.50");
  assert.equal(usd2(0.1 + 0.2), "0.30");
  assert.equal(usd2(Number.NaN), "?");
  assert.equal(usd2(Infinity), "?");
});

test("radiusRows: `used / allowance USD`, the reset and the used share; none while unconfigured or absent", () => {
  const [row, ...rest] = radiusRows(rad({ used: 80 }), NOW);
  assert.equal(rest.length, 0);
  assert.equal(row.text, "80.00 / 100.00 USD");
  assert.equal(row.percent, 80);
  assert.equal(row.level, "warn");
  assert.equal(row.reset, "resets in 5d 0h");
  assert.equal(row.resetAtMs, NOW + 5 * 86_400_000);
  assert.deepEqual(radiusRows({ state: "unconfigured" }, NOW), []);
  assert.deepEqual(radiusRows(undefined, NOW), []);
  assert.equal(radiusRows(rad({ allowance: 0, used: 3 }), NOW)[0].percent, 0); // no allowance: nothing to divide by
});

test("radiusRows: a stale reading is marked stale (server state or older than 15 min)", () => {
  assert.equal(radiusRows(rad({ state: "stale" }), NOW)[0].text, "12.50 / 100.00 USD (stale)");
  assert.equal(radiusRows(rad({ checkedAt: NOW - 16 * 60_000 }), NOW)[0].text, "12.50 / 100.00 USD (stale)");
  assert.equal(radiusRows(rad({ checkedAt: NOW - 14 * 60_000 }), NOW)[0].text, "12.50 / 100.00 USD");
  assert.equal(radiusIsStale(rad({ checkedAt: NOW + 6 * 60_000 }), NOW), true); // a reading from the future is not known either
  assert.equal(radiusIsStale(rad({ checkedAt: NOW + 4 * 60_000 }), NOW), false);
});

test("radiusStatusText: unconfigured says so, each poll state has its text, a fresh reading has none", () => {
  assert.equal(radiusStatusText({ state: "unconfigured" }, undefined, NOW), "Radius not configured: set radiusKeyFile in config.json");
  assert.equal(radiusStatusText(undefined, undefined, NOW), "Radius not configured: set radiusKeyFile in config.json");
  assert.equal(radiusStatusText({ state: "unconfigured" }, { state: "ok" }, NOW), "No Radius reading yet");
  assert.match(radiusStatusText({ state: "unconfigured" }, { state: "no_key" }, NOW) ?? "", /radiusKeyFile/);
  assert.equal(radiusStatusText(rad(), { state: "unauthorized" }, NOW), "Radius key rejected (401)");
  assert.equal(radiusStatusText(rad(), { state: "rate_limited" }, NOW), "Radius rate limit reached; trying again later");
  assert.equal(radiusStatusText(rad(), { state: "unavailable" }, NOW), "Radius usage is unavailable right now");
  assert.equal(radiusStatusText(rad(), { state: "ok" }, NOW), undefined);
  assert.equal(radiusStatusText(rad(), undefined, NOW), undefined);
  assert.match(radiusStatusText(rad({ state: "stale", checkedAt: NOW - 40 * 60_000 }), { state: "ok" }, NOW) ?? "", /^Last reading as of 40m ago/);
});

test("radiusChip: hidden while unconfigured, absent or without a key", () => {
  assert.equal(radiusChip(undefined, undefined, NOW), undefined);
  assert.equal(radiusChip({ state: "unconfigured" }, undefined, NOW), undefined);
  assert.equal(radiusChip(rad(), { state: "no_key" }, NOW), undefined);
});

test("radiusChip: poll problems are text chips", () => {
  assert.deepEqual(radiusChip(rad(), { state: "unauthorized" }, NOW), { label: "radius key rejected", value: "", level: "crit", dim: false, aria: "radius key rejected" });
  assert.deepEqual(radiusChip(rad(), { state: "rate_limited" }, NOW), { label: "radius busy", value: "", level: "warn", dim: true, aria: "radius busy" });
  assert.deepEqual(radiusChip(undefined, { state: "unavailable" }, NOW), { label: "radius unavailable", value: "", level: "warn", dim: true, aria: "radius unavailable" });
});

test("radiusChip: a fresh reading is a bar of the used share", () => {
  const c = radiusChip(rad({ used: 21.64, allowance: 114 }), { state: "ok" }, NOW);
  assert.ok(c);
  assert.equal(c.label, "radius");
  assert.equal(c.value, "19%");
  assert.ok(Math.abs((c.percent as number) - 19.0) < 0.05);
  assert.equal(c.level, levelOf(c.percent as number));
  assert.equal(c.dim, false);
  assert.equal(c.aria, "Radius plan credit $22 of $114 used, resets in 5d 0h");
  assert.equal(radiusChip(rad({ used: 80 }), undefined, NOW)?.level, "warn"); // the poll state is optional
});

test("radiusChip: at or over the allowance is 100 % and crit; no allowance is 0", () => {
  for (const used of [100, 130]) { const c = radiusChip(rad({ used }), { state: "ok" }, NOW); assert.equal(c?.percent, 100); assert.equal(c?.value, "100%"); assert.equal(c?.level, "crit"); }
  assert.equal(radiusChip(rad({ allowance: 0, used: 3 }), { state: "ok" }, NOW)?.percent, 0);
});

test("radiusChip: a stale reading is dim, with the same level and an aria note", () => {
  for (const r of [rad({ state: "stale", used: 90 }), rad({ checkedAt: NOW - 16 * 60_000, used: 90 })]) {
    const c = radiusChip(r, { state: "ok" }, NOW);
    assert.equal(c?.dim, true);
    assert.equal(c?.level, "warn");
    assert.ok(c?.aria.endsWith(", reading is old"));
  }
});
