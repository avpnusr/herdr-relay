import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SNOOZE_MAX_MS,
  QUIET_MAX_MIN,
  DEFAULT_SNOOZE,
  DEFAULT_QUIET,
  validSnooze,
  canonicalTz,
  validQuietHours,
  quietReason,
  isQuiet,
  quietCacheSize,
  type Snooze,
  type QuietHours,
} from "./quiet.ts";

const NOW = 1_700_000_000_000;

test("constants and defaults", () => {
  assert.equal(SNOOZE_MAX_MS, 7 * 24 * 3600_000);
  assert.equal(QUIET_MAX_MIN, 960);
  assert.deepEqual(DEFAULT_SNOOZE, { until: 0 });
  assert.deepEqual(DEFAULT_QUIET, { on: false, from: 1320, to: 420, tz: "UTC" });
});

test("validSnooze: exactly {until: number}; the past, now and over 7 days normalise to 0", () => {
  const future = NOW + 3600_000;
  assert.deepEqual(validSnooze({ until: future }, NOW), { until: future }, "a future value within 7 days");
  assert.equal(validSnooze({ until: NOW + SNOOZE_MAX_MS }, NOW)!.until, NOW + SNOOZE_MAX_MS, "exactly 7 days");
  for (const until of [NOW - 1, NOW, NOW + SNOOZE_MAX_MS + 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(validSnooze({ until }, NOW), { until: 0 }, `until ${until} -> no snooze, never a refusal`);
  }
  for (const bad of ["x", {}, { until: 1, x: 1 }, [], { until: "1" }, null, 5]) {
    assert.equal(validSnooze(bad, NOW), undefined, JSON.stringify(bad));
  }
  assert.throws(() => { (validSnooze({ until: future }, NOW) as unknown as Record<string, unknown>).until = 0; }, "frozen");
});

test("canonicalTz resolves, unknowns and over-long fall back to UTC", () => {
  assert.equal(canonicalTz("europe/berlin"), "Europe/Berlin", "canonicalised");
  assert.equal(canonicalTz("UTC"), "UTC");
  assert.equal(canonicalTz("Not/AZone"), "UTC");
  assert.equal(canonicalTz("A".repeat(65)), "UTC");
  assert.equal(canonicalTz(5), "UTC", "a non-string never throws");
});

test("validQuietHours: exact keys, integers 0..1439, the window at most 16 h, canonical tz", () => {
  assert.deepEqual(validQuietHours({ on: true, from: 0, to: 960, tz: "europe/berlin" }), { on: true, from: 0, to: 960, tz: "Europe/Berlin" }, "16 h ok");
  assert.equal(validQuietHours({ on: true, from: 0, to: 961, tz: "UTC" }), undefined, "16 h + 1 min refused");
  assert.deepEqual(validQuietHours({ on: true, from: 1320, to: 420, tz: "UTC" }), { on: true, from: 1320, to: 420, tz: "UTC" }, "22:00-07:00 wrapping");
  assert.equal(validQuietHours({ on: true, from: 480, to: 120, tz: "UTC" }), undefined, "18 h refused");
  assert.deepEqual(validQuietHours({ on: false, from: 300, to: 300, tz: "UTC" }), { on: false, from: 300, to: 300, tz: "UTC" }, "from === to is valid (no window)");
  for (const bad of [-1, 1440, 1.5, "30"]) {
    assert.equal(validQuietHours({ on: true, from: bad, to: 0, tz: "UTC" }), undefined, `from ${bad}`);
    assert.equal(validQuietHours({ on: true, from: 0, to: bad, tz: "UTC" }), undefined, `to ${bad}`);
  }
  assert.equal(validQuietHours({ on: true, from: 0, to: 0, tz: 5 }), undefined, "a non-string tz is a refusal (not UTC)");
  assert.equal(validQuietHours({ on: true, from: 0, to: 0, tz: "UTC", x: 1 }), undefined, "an extra key");
  assert.equal(validQuietHours({ on: "yes", from: 0, to: 0, tz: "UTC" }), undefined, "a non-boolean on");
  assert.equal(validQuietHours("x"), undefined);
  assert.throws(() => { (validQuietHours({ on: true, from: 0, to: 960, tz: "UTC" }) as unknown as Record<string, unknown>).on = false; }, "frozen");
});

const at = (iso: string): number => Date.parse(iso);

test("quietReason: snooze first, then the quiet window in the zone's local time", () => {
  const quiet = { on: true, from: 1320, to: 420, tz: "UTC" } as QuietHours; // 22:00-07:00
  const none = { on: false, from: 1320, to: 420, tz: "UTC" } as QuietHours;
  const offWindow = { on: true, from: 300, to: 300, tz: "UTC" } as QuietHours;
  const t2230 = at("2026-06-10T22:30:00Z");
  const t0700 = at("2026-06-10T07:00:00Z");
  const t0659 = at("2026-06-10T06:59:00Z");
  assert.equal(quietReason({ snooze: { until: t2230 + 1000 }, quietHours: none }, t2230), "snoozed");
  assert.equal(quietReason({ snooze: { until: t2230 }, quietHours: none }, t2230), undefined, "equal to now: no snooze");
  assert.equal(quietReason({ snooze: { until: t2230 - 1 }, quietHours: none }, t2230), undefined, "the past");
  assert.equal(quietReason({ snooze: { until: t2230 + 1000 }, quietHours: quiet }, t2230), "snoozed", "a snooze wins over quiet");
  assert.equal(quietReason({ snooze: { until: 0 }, quietHours: quiet }, t2230), "quiet", "22:30 inside");
  assert.equal(quietReason({ snooze: { until: 0 }, quietHours: quiet }, t0700), undefined, "07:00 outside (to exclusive)");
  assert.equal(quietReason({ snooze: { until: 0 }, quietHours: quiet }, at("2026-06-10T22:00:00Z")), "quiet", "22:00 inside (from inclusive)");
  assert.equal(quietReason({ snooze: { until: 0 }, quietHours: quiet }, at("2026-06-10T12:00:00Z")), undefined, "midday outside");
  assert.equal(quietReason({ snooze: { until: 0 }, quietHours: offWindow }, t2230), undefined, "from === to is never quiet");
  assert.equal(quietReason({ snooze: { until: 0 }, quietHours: none }, t2230), undefined, "off is never quiet");
  assert.equal(isQuiet({ snooze: { until: t2230 + 1 }, quietHours: none }, t2230), true, "isQuiet mirrors it");
});

test("quietReason DST: Europe/Berlin 22:00-07:00 across both transitions", () => {
  const q = { on: true, from: 1320, to: 420, tz: "Europe/Berlin" } as QuietHours;
  // spring forward: +1 becomes +2; a fixed offset would get these wrong
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: q }, at("2026-03-29T04:59:00Z")), "quiet", "06:59 local, still inside");
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: q }, at("2026-03-29T05:00:00Z")), undefined, "07:00 local, outside");
  // fall back: +2 becomes +1
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: q }, at("2026-10-25T05:59:00Z")), "quiet", "06:59 local");
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: q }, at("2026-10-25T06:00:00Z")), undefined, "07:00 local");
  // h23: midnight is hour 0, not 12
  const night = { on: true, from: 0, to: 360, tz: "Europe/Berlin" } as QuietHours;
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: night }, at("2026-06-10T22:30:00Z")), "quiet", "00:30 local");
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: night }, at("2026-06-10T04:30:00Z")), undefined, "06:30 local, outside");
});

test("quietReason fails OPEN: a hostile tz is undefined + onError, a snooze still wins; the cache is bounded", () => {
  const hostile = { on: true, from: 1320, to: 420, tz: "Not/AZone/But/Hostile\u0000" } as QuietHours;
  let errors = 0;
  const now = at("2026-06-10T22:30:00Z");
  assert.equal(quietReason({ snooze: DEFAULT_SNOOZE, quietHours: hostile }, now, () => { errors += 1; }), undefined, "fails open");
  assert.equal(errors, 1, "onError called once");
  assert.equal(quietReason({ snooze: { until: now + 1 }, quietHours: hostile }, now, () => { errors += 1; }), "snoozed", "a snooze never lost to a tz error");
  assert.equal(errors, 1, "the tz was never touched");
  // the formatter cache never exceeds 2 entries (oldest evicted)
  for (const tz of ["UTC", "Europe/Berlin", "America/New_York", "Asia/Tokyo"]) {
    quietReason({ snooze: DEFAULT_SNOOZE, quietHours: { on: true, from: 0, to: 1439, tz } }, now);
  }
  assert.ok(quietCacheSize() <= 2, `cache size ${quietCacheSize()}`);
});
