// lc68-T1: strict parser of the OpenAI (ChatGPT login) usage body and the openaiUsageOf wire mapper.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPENAI_STALE_MS } from "./usage.ts";
import { openaiUsageOf, parseOpenAiUsage } from "./openaiusage.ts";

const FIXTURE: unknown = JSON.parse(readFileSync(new URL("./openai-fixture.json", import.meta.url), "utf8"));
// the fixture's primary reset_at is 1797692400 s and reset_after_seconds is 5400 s
const NOW = 1797687000000;

const win = (o: Record<string, unknown> = {}) => ({ used_percent: 10, limit_window_seconds: 18000, reset_after_seconds: 300, ...o });
const body = (primary: unknown, secondary: unknown = null, extra: Record<string, unknown> = {}) => ({
  rate_limit: { primary_window: primary, secondary_window: secondary }, ...extra,
});

test("fixture parses to the two expected windows, plan and no limitReached", () => {
  const r = parseOpenAiUsage(FIXTURE, NOW);
  assert.deepEqual(r, {
    checkedAt: NOW,
    windows: [
      { seconds: 18000, usedPercent: 37, resetsAt: 1797692400000 },
      { seconds: 604800, usedPercent: 12, resetsAt: 1797951600000 },
    ],
    plan: "plus",
  });
});

test("weekly alone in primary_window is identified by its length, not its slot", () => {
  const r = parseOpenAiUsage({ rate_limit: { primary_window: win({ limit_window_seconds: 604800 }), secondary_window: null } }, NOW);
  assert.deepEqual(r?.windows, [{ seconds: 604800, usedPercent: 10, resetsAt: NOW + 300000 }]);
});

test("both windows null -> a good reading with no windows", () => {
  assert.deepEqual(parseOpenAiUsage(body(null, null), NOW), { checkedAt: NOW, windows: [] });
  assert.deepEqual(parseOpenAiUsage({ rate_limit: {} }, NOW), { checkedAt: NOW, windows: [] });
});

test("a bad used_percent skips that window only", () => {
  for (const bad of [null, "7", Number.NaN, -1, Number.POSITIVE_INFINITY, undefined]) {
    const r = parseOpenAiUsage(body(win({ used_percent: bad }), win({ limit_window_seconds: 604800 })), NOW);
    assert.deepEqual(r?.windows.map((w) => w.seconds), [604800], `used_percent ${String(bad)} skipped`);
  }
});

test("used_percent over 100 is clamped to 100", () => {
  const r = parseOpenAiUsage(body(win({ used_percent: 140 })), NOW);
  assert.equal(r?.windows[0].usedPercent, 100);
});

test("duplicate window length keeps the FIRST candidate", () => {
  const r = parseOpenAiUsage(body(win({ used_percent: 11 }), win({ used_percent: 22 })), NOW);
  assert.deepEqual(r?.windows, [{ seconds: 18000, usedPercent: 11, resetsAt: NOW + 300000 }]);
});

test("an unknown window length (7200) is kept and windows are sorted by seconds", () => {
  const r = parseOpenAiUsage(body(win({ limit_window_seconds: 18000 }), win({ limit_window_seconds: 7200, used_percent: 5 })), NOW);
  assert.deepEqual(r?.windows.map((w) => [w.seconds, w.usedPercent]), [[7200, 5], [18000, 10]]);
  assert.equal(parseOpenAiUsage(body(win({ limit_window_seconds: 60 })), NOW)?.windows[0].seconds, 60);
  assert.equal(parseOpenAiUsage(body(win({ limit_window_seconds: 2678400 })), NOW)?.windows[0].seconds, 2678400);
});

test("limit_window_seconds 0 / 1.5 / 99999999 are skipped", () => {
  for (const bad of [0, 1.5, 99999999, -60, "18000", Number.NaN, null]) {
    const r = parseOpenAiUsage(body(win({ limit_window_seconds: bad }), win({ limit_window_seconds: 604800 })), NOW);
    assert.deepEqual(r?.windows.map((w) => w.seconds), [604800], `bad length ${String(bad)} skipped`);
  }
});

test("reset_at: a past reset is kept, absent falls back to reset_after_seconds, both absent skips, far future skips", () => {
  const past = parseOpenAiUsage(body(win({ reset_at: NOW / 1000 - 100 })), NOW);
  assert.deepEqual(past?.windows[0].resetsAt, NOW - 100000);
  const fallback = parseOpenAiUsage(body(win({ reset_after_seconds: 120 })), NOW);
  assert.deepEqual(fallback?.windows[0].resetsAt, NOW + 120000);
  const neither = parseOpenAiUsage(body({ used_percent: 10, limit_window_seconds: 18000 }), NOW);
  assert.deepEqual(neither?.windows, []);
  const edge = parseOpenAiUsage(body(win({ reset_after_seconds: 18000 + 3600 })), NOW);
  assert.equal(edge?.windows[0].resetsAt, NOW + (18000 + 3600) * 1000, "at the cap is kept");
  const far = parseOpenAiUsage(body(win({ reset_after_seconds: 18000 + 3601 })), NOW);
  assert.deepEqual(far?.windows, [], "past the cap is hostile and skipped");
  const farAt = parseOpenAiUsage(body(win({ reset_at: NOW / 1000 + 18000 + 3601 })), NOW);
  assert.deepEqual(farAt?.windows, []);
});

test("limitReached only when limit_reached is true or allowed is false", () => {
  assert.equal(parseOpenAiUsage(body(win()), NOW)?.limitReached, undefined);
  assert.equal(parseOpenAiUsage({ rate_limit: { primary_window: win(), allowed: true, limit_reached: false } }, NOW)?.limitReached, undefined);
  assert.equal(parseOpenAiUsage({ rate_limit: { primary_window: win(), allowed: false, limit_reached: false } }, NOW)?.limitReached, true);
  assert.equal(parseOpenAiUsage({ rate_limit: { primary_window: win(), limit_reached: true } }, NOW)?.limitReached, true);
  const r = parseOpenAiUsage({ rate_limit: { primary_window: win(), limit_reached: "true" } }, NOW);
  assert.equal(r?.limitReached, undefined, "a non-boolean limit_reached is ignored");
});

test("plan_type is kept only when it matches the safe charset and length", () => {
  assert.equal(parseOpenAiUsage(body(win(), null, { plan_type: "team_pro" }), NOW)?.plan, "team_pro");
  assert.equal(parseOpenAiUsage(body(win(), null, { plan_type: "Plus plan 2" }), NOW)?.plan, "Plus plan 2");
  assert.equal(parseOpenAiUsage(body(win(), null, { plan_type: "x".repeat(40) }), NOW)?.plan, undefined);
  assert.equal(parseOpenAiUsage(body(win(), null, { plan_type: "<b>plus</b>" }), NOW)?.plan, undefined);
  assert.equal(parseOpenAiUsage(body(win(), null, { plan_type: 5 }), NOW)?.plan, undefined);
});

test("raw and rate_limit must be plain objects, no own __proto__", () => {
  for (const bad of [undefined, null, 5, "x", [], {}, { rate_limit: [] }, { rate_limit: null }, { rate_limit: 5 }]) {
    assert.equal(parseOpenAiUsage(bad, NOW), undefined, `refused ${JSON.stringify(bad)}`);
  }
  const own = JSON.parse('{"__proto__":{"x":1},"rate_limit":{"primary_window":null,"secondary_window":null}}');
  assert.equal(parseOpenAiUsage(own, NOW), undefined, "own __proto__ at the root");
  const ownNested = JSON.parse('{"rate_limit":{"__proto__":{"x":1},"primary_window":null}}');
  assert.equal(parseOpenAiUsage(ownNested, NOW), undefined, "own __proto__ in rate_limit");
});

test("extra unknown keys change nothing", () => {
  const plain = parseOpenAiUsage(body(win()), NOW);
  const noisy = parseOpenAiUsage(body(win(), null, { model_usage: [{ a: 1 }], credits: { approx_daily_credits: [1] }, rate_limit_reset_credits: [1], code_review_rate_limit: null, additional_rate_limits: null }), NOW);
  assert.deepEqual(noisy, plain);
});

test("a throwing getter is a failed poll, never a throw", () => {
  const evil: Record<string, unknown> = {};
  Object.defineProperty(evil, "rate_limit", { get() { throw new Error("boom"); }, enumerable: true });
  assert.doesNotThrow(() => { assert.equal(parseOpenAiUsage(evil, NOW), undefined); });
  const evilWin: Record<string, unknown> = { limit_window_seconds: 18000 };
  Object.defineProperty(evilWin, "used_percent", { get() { throw new Error("boom"); }, enumerable: true });
  assert.doesNotThrow(() => { assert.equal(parseOpenAiUsage(body(evilWin), NOW), undefined); });
});

test("openaiUsageOf: undefined is unconfigured, the stale boundary is exactly OPENAI_STALE_MS", () => {
  assert.deepEqual(openaiUsageOf(undefined, NOW), { state: "unconfigured" });
  const r = { checkedAt: NOW, windows: [{ seconds: 18000, usedPercent: 3, resetsAt: NOW + 1 }] as const, plan: "plus" };
  assert.equal(OPENAI_STALE_MS, 15 * 60_000);
  assert.deepEqual(openaiUsageOf(r, NOW + OPENAI_STALE_MS), { ...r, state: "ok" });
  const stale = openaiUsageOf(r, NOW + OPENAI_STALE_MS + 1);
  assert.equal(stale.state, "stale");
  assert.deepEqual(stale.windows, r.windows, "the windows are kept when stale");
  assert.equal(openaiUsageOf(r, NOW - 1).state, "ok");
});
