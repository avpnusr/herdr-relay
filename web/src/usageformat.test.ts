// SPIKE (throwaway): the pure formatting of the usage meters.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeUsage, OllamaUsage } from "../../src/shared/usage.ts";
import {
  claudeChip, claudeRows, formatAsOf, formatResetIn, levelOf, LEVEL_TOKEN, ollamaChip, ollamaRows, pace, paceSentence, ollamaStatusText, usd, claudeStatusText,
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
