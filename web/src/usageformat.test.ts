// SPIKE (throwaway): the pure formatting of the usage meters.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeUsage, OllamaUsage, RadiusUsage } from "../../src/shared/usage.ts";
import {
  localTime, windowAt, formatAsOf, formatResetIn, levelOf, LEVEL_TOKEN, pace, paceSentenceOf, ollamaStatusText, usd, claudeStatusText, radiusStatusText, radiusIsStale, usd2,
} from "./usageformat.ts";
import { metersOf } from "./meteradapters.ts";
import { meterChip } from "./meters.ts";
import { UNKNOWN_USAGE } from "./store.ts";

const NOW = 1_800_000_000_000; // ms
const sec = (msAgo: number) => (NOW - msAgo) / 1000;
const claude = (w5?: number, w7?: number, o: Partial<{ state: "ok" | "stale"; updatedAt: number; status: string }> = {}): ClaudeUsage => ({
  state: o.state ?? "ok", updatedAt: o.updatedAt ?? sec(60_000), ...(o.status ? { status: o.status } : {}),
  windows: { ...(w5 !== undefined ? { "5h": { utilization: w5, resetsAt: NOW / 1000 + 3600 } } : {}), ...(w7 !== undefined ? { "7d": { utilization: w7, resetsAt: NOW / 1000 + 86_400 } } : {}) },
});
const credits = (balance: number, allowance: number): OllamaUsage => ({ state: "ok", plan: "credits", checkedAt: NOW, balanceUsd: balance, allowanceUsd: allowance, purchasedUsd: 0, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" });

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

test("pace sentences for the panel: on pace, ahead of pace, limit reached, too early (paceSentenceOf with the Claude window lengths)", () => {
  const S = (util: number, resetInSec: number | undefined, windowSec = 18_000) => paceSentenceOf(util, resetInSec === undefined ? undefined : NOW / 1000 + resetInSec, windowSec, NOW);
  assert.equal(S(0.42, 2 * 3600), "42% used, 60% of the window gone, projected 70% at the reset: on pace.");
  assert.equal(S(0.42, 4 * 3600), "Ahead of pace: 42% used after 20% of the window; at this rate the limit is reached in 1 h 23 min, 2 h 37 min before the reset.");
  assert.equal(S(1, 7140), "Limit reached, resets in 1h 59m.");
  assert.equal(S(1.3, 7140), "Limit reached, resets in 1h 59m.");
  assert.equal(S(0.2, 17_800), "Too early to judge the pace.");
  assert.equal(S(0.5, undefined), undefined);
  assert.equal(S(0.5, 5 * 86_400, 604_800), "Ahead of pace: 50% used after 29% of the window; at this rate the limit is reached in 2 d, 3 d before the reset.");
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
const chipAt = (c: ClaudeUsage, now: number) => meterChip(metersOf({ ...UNKNOWN_USAGE, claude: c }, now)[0]!, now); // the status bar chip of the Claude meter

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

test("the chip changes with the clock alone: the same reading flips from 90 % to `0% · reset` as nowMs crosses resetsAt (the 30 s status-bar tick re-renders it)", () => {
  const c = two({ utilization: 0.9, resetsAt: R + 20 });
  assert.equal(chipAt(c, NOW)?.value.startsWith("90%"), true);
  assert.equal(chipAt(c, NOW + 30_000)?.value, "0% · reset");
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
    assert.doesNotMatch(chipAt(c, nowMs())?.value ?? "", /0% · reset/);
    assert.match(chipAt(c, Date.now())?.value ?? "", /0% · reset/, "the raw device clock would have flipped 340 s early");
    t.mock.timers.tick(59_000); // 1 s before the reset on the server
    assert.doesNotMatch(chipAt(c, nowMs())?.value ?? "", /0% · reset/);
    t.mock.timers.tick(1_000); // the server's reset time
    assert.match(chipAt(c, nowMs())?.value ?? "", /0% · reset/);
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

test("radiusIsStale: a reading from the future is not known either", () => {
  assert.equal(radiusIsStale(rad({ checkedAt: NOW + 6 * 60_000 }), NOW), true);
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


test("localTime: a short weekday, then the clock time with two-digit minutes (the golden file revives its <T:ms> markers through this function)", () => {
  const ms = new Date(2026, 11, 16, 7, 5).getTime();
  const t = localTime(ms);
  assert.match(t, /^\D+\s*\d{1,2}[:.]05/, t);
  assert.ok(t.length <= 24, t);
});
