// SPIKE (throwaway): unit tests of the usage parsers and the usage protocol messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mergeWindows, parseClaudeOauthUsage, parseClaudeUsage, parseOllamaBalance, parseOllamaUsageFile, parseRadiusReading, parseRadiusUsageFile, toOllamaFile, type OllamaUsage, type RadiusFile } from "./usage.ts";
import { parseClientMsg, type ClientMsg } from "./protocol.ts";
import type { Usage } from "./usage.ts";

test("parseOllamaBalance: the credits shape", () => {
  const r = parseOllamaBalance({ included: { balance_usd: 72.5, allowance_usd: 300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" }, purchased: { balance_usd: 10 } });
  assert.deepEqual(r, { plan: "credits", balanceUsd: 72.5, allowanceUsd: 300, purchasedUsd: 10, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" });
});

test("parseOllamaBalance: the legacy shape (session and weekly percent)", () => {
  const r = parseOllamaBalance({ included: { session: { remaining_percent: 75.2, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-07T00:00:00Z" } }, purchased: { balance_usd: 3.14 } });
  assert.deepEqual(r, { plan: "legacy", purchasedUsd: 3.14, session: { remainingPercent: 75.2, resetsAt: "2026-12-03T15:00:00Z" }, weekly: { remainingPercent: 40, resetsAt: "2026-12-07T00:00:00Z" } });
  // no purchased block at all is fine (0)
  assert.deepEqual(parseOllamaBalance({ included: { session: { remaining_percent: 75, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-07T00:00:00Z" } } })?.plan, "legacy");
});

test("parseOllamaBalance: garbage, wrong types, huge numbers are refused", () => {
  for (const bad of [
    undefined, null, 5, "x", [], {},
    { included: {} }, // neither shape
    { included: { balance_usd: 72, allowance_usd: 300 } }, // missing dates
    { included: { balance_usd: 72, allowance_usd: 300, from: "nope", until: "2026-12-31T00:00:00Z" } }, // bad date
    { included: { balance_usd: "72", allowance_usd: 300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" } }, // string number
    { included: { balance_usd: Number.NaN, allowance_usd: 300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" } }, // NaN
    { included: { balance_usd: 1e999, allowance_usd: 300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" }, purchased: {} }, // Infinity + bad purchased
    { included: { session: { remaining_percent: 101, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-03T15:00:00Z" } } }, // percent > 100
    { included: { session: { remaining_percent: 75, resets_at: "nope" }, weekly: { remaining_percent: 40, resets_at: "2026-12-03T15:00:00Z" } } }, // bad resets_at
    { included: { session: { remaining_percent: 75 }, weekly: { remaining_percent: 40, resets_at: "2026-12-03T15:00:00Z" } } }, // missing field
    { included: { session: { remaining_percent: 75, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-03T15:00:00Z" } }, purchased: { balance_usd: "x" } }, // bad purchased
  ]) {
    assert.equal(parseOllamaBalance(bad), undefined, `refused: ${JSON.stringify(bad)}`);
  }
  // huge finite numbers parse (the caller clamps in the UI); non-finite refuse above
  const huge = parseOllamaBalance({ included: { balance_usd: 1e300, allowance_usd: 2e300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" } });
  assert.equal(huge?.plan, "credits");
});

test("parseClaudeUsage: the extension's file shape, partial windows are fine", () => {
  assert.deepEqual(parseClaudeUsage({ updatedAt: 1767174000, status: "ok", windows: { "5h": { utilization: 0.42, resetsAt: 1767192000 }, "7d": { utilization: 0.18 } } }),
    { updatedAt: 1767174000, status: "ok", windows: { "5h": { utilization: 0.42, resetsAt: 1767192000 }, "7d": { utilization: 0.18 } } });
  assert.deepEqual(parseClaudeUsage({ updatedAt: 1767174000, windows: {} }), { updatedAt: 1767174000, windows: {} });
  assert.deepEqual(parseClaudeUsage({ updatedAt: 1767174000, windows: { "5h": { utilization: 1.2 } } })?.windows["5h"]?.utilization, 1.2, "a value over 1 is kept raw (the assumption is verified in the panel)");
});

test("parseClaudeUsage: garbage, wrong types, bad windows are refused", () => {
  for (const bad of [
    undefined, null, 5, "x", [], {}, // no updatedAt
    { updatedAt: "1767174000", windows: {} }, // string
    { updatedAt: 0, windows: {} }, // non-positive
    { updatedAt: 1767174000, status: 5, windows: {} }, // bad status
    { updatedAt: 1767174000 }, // no windows
    { updatedAt: 1767174000, windows: { "5h": { utilization: "0.4" } } }, // string utilization
    { updatedAt: 1767174000, windows: { "5h": { utilization: -0.1 } } }, // negative
    { updatedAt: 1767174000, windows: { "5h": { utilization: 0.4, resetsAt: "soon" } } }, // bad resetsAt
    { updatedAt: 1767174000, windows: { "9h": { utilization: 0.4 } } }, // unknown window is DROPPED, not fatal (asserted below, not here)
  ]) {
    if ((bad as Record<string, Record<string, unknown>>)?.windows?.["9h"] !== undefined) continue;
    assert.equal(parseClaudeUsage(bad), undefined, `refused: ${JSON.stringify(bad)}`);
  }
  // an unknown window key is dropped, not fatal (the file comes from a possibly newer extension)
  const r = parseClaudeUsage({ updatedAt: 1767174000, windows: { "9h": { utilization: 0.4 }, "5h": { utilization: 0.5 } } });
  assert.deepEqual(r?.windows, { "5h": { utilization: 0.5 } });
});

// --- the protocol messages ---------------------------------------------------------------------

const ok = (raw: string, expected: ClientMsg) => {
  const got = parseClientMsg(raw);
  assert.ok(got, `expected a message from ${raw}`);
  assert.deepEqual(got, expected);
};
const bad = (raw: string) => assert.equal(parseClientMsg(raw), undefined, `expected undefined from ${raw}`);

test("usage.sub parses strictly", () => {
  ok('{"t":"usage.sub"}', { t: "usage.sub" });
  bad('{"t":"usage.sub","x":1}'); // extra field
  bad('{"t":"usage.sub","key":"y"}');
});

test("a usage ServerMsg carries the Usage shape", () => {
  const usage: Usage = {
    ollama: { state: "ok", plan: "credits", checkedAt: Date.now(), balanceUsd: 72, allowanceUsd: 300, purchasedUsd: 0, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" },
    claude: { state: "stale", updatedAt: 1767174000, windows: { "5h": { utilization: 0.42, resetsAt: 1767192000 } } },
  };
  const msg: { t: "usage"; usage: Usage } = { t: "usage", usage };
  assert.equal(msg.usage.ollama.state, "ok");
  assert.equal(msg.usage.claude.state, "stale");
});

test("parseClaudeUsage: a status that is not a plain token is dropped, not fatal", () => {
  const r = parseClaudeUsage({ updatedAt: 1767174000, status: "Some Status!", windows: {} });
  assert.deepEqual(r, { updatedAt: 1767174000, windows: {} }, "dropped, the reading survives");
  assert.deepEqual(parseClaudeUsage({ updatedAt: 1767174000, status: "ok", windows: {} })?.status, "ok");
  assert.deepEqual(parseClaudeUsage({ updatedAt: 1767174000, status: "over_limit", windows: {} })?.status, "over_limit");
  assert.deepEqual(parseClaudeUsage({ updatedAt: 1767174000, status: "cooldown_5h", windows: {} })?.status, undefined, "a digit is outside the pinned [a-z_] token alphabet: dropped");
  assert.equal(parseClaudeUsage({ updatedAt: 1767174000, status: 5, windows: {} }), undefined, "a non-string status is still refused");
});

test("parseOllamaBalance: the ISO dates must be strict date-time strings", () => {
  const credits = (from: unknown, until: unknown) => parseOllamaBalance({ included: { balance_usd: 1, allowance_usd: 2, from, until }, purchased: { balance_usd: 0 } });
  assert.ok(credits("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z"), "Z");
  assert.ok(credits("2026-12-01T00:00:00.123Z", "2026-12-31T00:00:00+01:00"), "fractional seconds and an offset");
  assert.equal(credits("2026-12-01", "2026-12-31T00:00:00Z"), undefined, "a bare date is refused");
  assert.equal(credits("2026-12-01 00:00:00Z", "2026-12-31T00:00:00Z"), undefined, "no T separator is refused");
  assert.equal(credits("not-a-date", "2026-12-31T00:00:00Z"), undefined, "garbage");
});

// --- quota guard (T1a): the file fields the guard reads ----------------------------------------

test("parseClaudeUsage: keeps overageStatus and statusResetsAt, drops bad ones", () => {
  const base = { updatedAt: 1767174000, windows: {} };
  assert.deepEqual(parseClaudeUsage({ ...base, overageStatus: "rejected", statusResetsAt: 1767192000 }),
    { updatedAt: 1767174000, overageStatus: "rejected", statusResetsAt: 1767192000, windows: {} });
  assert.deepEqual(parseClaudeUsage({ ...base, overageStatus: "allowed" })?.overageStatus, "allowed");
  // a bad token or a non-token is dropped, not fatal (the reading survives)
  assert.deepEqual(parseClaudeUsage({ ...base, overageStatus: "Rejected!" }), { updatedAt: 1767174000, windows: {} });
  assert.deepEqual(parseClaudeUsage({ ...base, overageStatus: "x_y_z_0123456789012345678901234567890x" }), { updatedAt: 1767174000, windows: {} }, "over 32 chars: dropped");
  assert.deepEqual(parseClaudeUsage({ ...base, overageStatus: 5 }), { updatedAt: 1767174000, windows: {} }, "a non-string is dropped, not fatal");
  assert.deepEqual(parseClaudeUsage({ ...base, overageStatus: "cooldown_5h" }), { updatedAt: 1767174000, windows: {} }, "a digit is outside [a-z_]: dropped");
  // statusResetsAt must be a finite positive number (epoch s), else dropped
  assert.deepEqual(parseClaudeUsage({ ...base, statusResetsAt: 0 }), { updatedAt: 1767174000, windows: {} });
  assert.deepEqual(parseClaudeUsage({ ...base, statusResetsAt: -1 }), { updatedAt: 1767174000, windows: {} });
  assert.deepEqual(parseClaudeUsage({ ...base, statusResetsAt: 1.5 }),
    { updatedAt: 1767174000, statusResetsAt: 1.5, windows: {} }, "fractional seconds are kept: the exporter divides ms by 1000");
  assert.deepEqual(parseClaudeUsage({ ...base, statusResetsAt: "soon" }), { updatedAt: 1767174000, windows: {} }, "a non-number is dropped");
  assert.deepEqual(parseClaudeUsage({ ...base, statusResetsAt: Number.NaN }), { updatedAt: 1767174000, windows: {} });
  assert.deepEqual(parseClaudeUsage({ ...base, statusResetsAt: 1e15 })?.statusResetsAt, 1e15,
    "kept (finite > 0): an implausibly far value is decideWait's cap to refuse, not the parser's");
});

test("parseClaudeUsage: keeps a window readAt only when finite and positive", () => {
  const r = parseClaudeUsage({ updatedAt: 1767174000, windows: { "5h": { utilization: 0.42, resetsAt: 1767192000, readAt: 1767174001 }, "7d": { utilization: 0.9, resetsAt: 1767800000, readAt: 0 } } });
  assert.deepEqual(r?.windows["5h"], { utilization: 0.42, resetsAt: 1767192000, readAt: 1767174001 }, "kept");
  assert.deepEqual(r?.windows["7d"], { utilization: 0.9, resetsAt: 1767800000 }, "readAt 0 is dropped, the window survives");
  const bad = parseClaudeUsage({ updatedAt: 1767174000, windows: { "5h": { utilization: 0.42, readAt: "soon" } } });
  assert.deepEqual(bad?.windows["5h"], { utilization: 0.42 }, "a non-number readAt is dropped, not fatal");
});

test("parseClaudeUsage: a NaN utilization is refused (it can never reach decideWait)", () => {
  assert.equal(parseClaudeUsage({ updatedAt: 1767174000, windows: { "5h": { utilization: Number.NaN } } }), undefined);
});

// --- mergeWindows (lc38 T1): the shared window merge -------------------------------------------
const NOW_S = 1767174000;

test("mergeWindows: a window without a readAt falls back to the file's updatedAt; the kept window gets it written", () => {
  const prev = { updatedAt: NOW_S - 100, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400 } } };
  assert.deepEqual(mergeWindows(prev, { windows: {} }, NOW_S), { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt: NOW_S - 100 } });
});

test("mergeWindows drops a kept window whose reset is past, beyond the cap, missing, or whose reading is of another window", () => {
  const w = (k: "5h" | "7d", resetsAt: number | undefined, readAt: number): any => ({
    updatedAt: NOW_S, windows: { [k]: { utilization: 0.9, ...(resetsAt !== undefined ? { resetsAt } : {}), readAt } },
  });
  const kept = (p: any): boolean => Object.keys(mergeWindows(p, { windows: {} }, NOW_S)).length > 0;
  // 5h: the reachable edge is now + 5 h (+ 5 min of skew): a reading cannot be from the future, so the
  // belongs-to-window rule binds before the 6 h cap does; the cap stays as defense in depth
  assert.ok(kept(w("5h", NOW_S + 5 * 3600, NOW_S)));
  assert.ok(kept(w("5h", NOW_S + 5 * 3600 + 300, NOW_S + 300)));
  assert.ok(!kept(w("5h", NOW_S + 5 * 3600 + 1, NOW_S)), "read before the window began");
  assert.ok(!kept(w("5h", NOW_S + 6 * 3600 + 1, NOW_S + 3600)), "beyond the cap (and a future reading)");
  assert.ok(!kept(w("5h", NOW_S, NOW_S)), "reset == now: over");
  assert.ok(!kept(w("5h", NOW_S - 1, NOW_S)), "reset in the past");
  assert.ok(!kept(w("5h", undefined, NOW_S)), "no reset");
  // 7d: cap 8 days; a planted window ending in 20 days or in 2100 is never kept
  assert.ok(kept(w("7d", NOW_S + 7 * 86_400, NOW_S)));
  assert.ok(!kept(w("7d", NOW_S + 7 * 86_400 + 1, NOW_S)), "read before the window began");
  assert.ok(!kept(w("7d", NOW_S + 8 * 86_400 + 1, NOW_S + 86_400)));
  assert.ok(!kept(w("7d", NOW_S + 20 * 86_400, NOW_S)));
  assert.ok(!kept(w("7d", 4_102_444_800, NOW_S)), "year 2100");
  assert.ok(!kept(w("7d", 1e300, NOW_S)));
  // the reading must belong to the window: readAt >= resetsAt - windowLength
  assert.ok(kept(w("7d", NOW_S + 86_400, NOW_S + 86_400 - 7 * 86_400)));
  assert.ok(!kept(w("7d", NOW_S + 86_400, NOW_S + 86_400 - 7 * 86_400 - 1)), "read before the window began");
  assert.ok(!kept(w("5h", NOW_S + 3600, NOW_S + 3600 - 5 * 3600 - 1)));
  // a fresh event window always wins over the old one and gets readAt = now
  const both = mergeWindows(w("5h", NOW_S + 3600, NOW_S), { windows: { "5h": { utilization: 0.2, resetsAt: NOW_S + 7200 } } }, NOW_S + 5);
  assert.deepEqual(both, { "5h": { utilization: 0.2, resetsAt: NOW_S + 7200, readAt: NOW_S + 5 } });
  assert.deepEqual(mergeWindows(undefined, { windows: {} }, NOW_S), {});
});

test("mergeWindows drops a kept window whose reading lies in the FUTURE (a planted updatedAt/readAt never survives a rewrite)", () => {
  const kept = (p: unknown): boolean => Object.keys(mergeWindows(p as never, { windows: {} }, NOW_S)).length > 0;
  // the repro: updatedAt 3 days ahead, a 7d window ending in 7 days, no readAt (the updatedAt fallback is used)
  assert.ok(!kept({ updatedAt: NOW_S + 3 * 86_400, windows: { "7d": { utilization: 1, resetsAt: NOW_S + 7 * 86_400 } } }));
  assert.ok(!kept({ updatedAt: NOW_S, windows: { "7d": { utilization: 1, resetsAt: NOW_S + 7 * 86_400, readAt: NOW_S + 3 * 86_400 } } }), "a future readAt");
  assert.ok(!kept({ updatedAt: NOW_S, windows: { "5h": { utilization: 1, resetsAt: NOW_S + 3600, readAt: NOW_S + 301 } } }), "5 minutes plus one second ahead");
  assert.ok(kept({ updatedAt: NOW_S, windows: { "5h": { utilization: 1, resetsAt: NOW_S + 3600, readAt: NOW_S + 300 } } }), "5 minutes of clock skew are tolerated");
});

test("mergeWindows: a carried window's readAt is never newer than the one it had", () => {
  for (const readAt of [NOW_S - 30 * 3600, NOW_S - 600, NOW_S - 1]) {
    const prev = { updatedAt: NOW_S - 5, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400, readAt } } };
    const out = mergeWindows(prev, { windows: { "5h": { utilization: 0.1, resetsAt: NOW_S + 3000 } } }, NOW_S);
    assert.equal(out["7d"]?.readAt, readAt);              // carried: exactly its own, never NOW_S
    assert.equal(out["5h"]?.readAt, NOW_S);               // fresh: now
  }
  const noReadAt = { updatedAt: NOW_S - 100, windows: { "7d": { utilization: 0.9, resetsAt: NOW_S + 86_400 } } };
  assert.equal(mergeWindows(noReadAt, { windows: {} }, NOW_S)["7d"]?.readAt, NOW_S - 100); // the file's updatedAt, not now
});

// --- parseClaudeOauthUsage (lc38 T2): the OAuth usage endpoint's answer -------------------------
const POLL_NOW = Date.parse("2026-12-10T12:00:00Z");
const near = (a: number | undefined, b: number): boolean => a !== undefined && Math.abs(a - b) < 1e-9;
const iso = (ms: number): string => new Date(ms).toISOString().replace("Z", "+00:00");

test("parseClaudeOauthUsage: the verified real shape", () => {
  const r = parseClaudeOauthUsage({
    five_hour: { utilization: 10, utilization_precise: 9.8, resets_at: "2026-12-10T14:30:00.123456+00:00" },
    seven_day: { utilization: 41, utilization_precise: 40.6, resets_at: "2026-12-14T09:00:00.000000+00:00" },
    seven_day_opus: null, extra_usage: null, future_key: { x: 1 },
  }, POLL_NOW);
  assert.ok(r, "parses");
  assert.ok(near(r.windows["5h"]?.utilization, 0.098), `precise wins: ${r.windows["5h"]?.utilization}`);
  assert.equal(r.windows["5h"]?.resetsAt, Math.floor(Date.parse("2026-12-10T14:30:00Z") / 1000));
  assert.ok(near(r.windows["7d"]?.utilization, 0.406));
  assert.equal(r.windows["7d"]?.resetsAt, Math.floor(Date.parse("2026-12-14T09:00:00Z") / 1000));
  assert.deepEqual(Object.keys(r.windows), ["5h", "7d"], "no other keys");
  assert.deepEqual(Object.keys(r.windows["5h"]!).sort(), ["resetsAt", "utilization"], "no readAt");
});

test("parseClaudeOauthUsage: utilization falls back to the plain value and clamps to 0..1", () => {
  const five = (v: unknown): number | undefined => parseClaudeOauthUsage({ five_hour: v }, POLL_NOW)?.windows["5h"]?.utilization;
  assert.ok(near(five({ utilization: 41 }), 0.41), "no precise: the plain value");
  assert.ok(near(five({ utilization: 41, utilization_precise: "x" }), 0.41), "a bad precise falls back");
  assert.ok(near(five({ utilization: 41, utilization_precise: Number.NaN }), 0.41), "a NaN precise falls back");
  assert.ok(near(five({ utilization_precise: 40.6 }), 0.406), "no plain value: the precise alone");
  assert.equal(five({ utilization: 150 }), 1, "clamped up");
  assert.equal(five({ utilization: -5 }), 0, "clamped down");
  assert.equal(five({ utilization_precise: 150 }), 1);
});

test("parseClaudeOauthUsage: idle window shapes; a bad PRESENT resets_at makes the window absent", () => {
  const five = (v: unknown) => parseClaudeOauthUsage({ five_hour: v }, POLL_NOW)?.windows["5h"];
  const seven = (v: unknown) => parseClaudeOauthUsage({ seven_day: v }, POLL_NOW)?.windows["7d"];
  // resets_at null or absent keeps the window with its utilization and no resetsAt
  assert.deepEqual(five({ utilization: 0, resets_at: null }), { utilization: 0 }, "null resets_at");
  assert.deepEqual(five({ utilization: 0 }), { utilization: 0 }, "absent resets_at");
  // a null or absent window, or one without a usable utilization: absent
  const both = (v: unknown) => parseClaudeOauthUsage(v, POLL_NOW)?.windows;
  assert.deepEqual(both({ five_hour: null, seven_day: { utilization: 41 } }), { "7d": { utilization: 0.41 } }, "null window");
  assert.deepEqual(both({ seven_day: { utilization: 41 } }), { "7d": { utilization: 0.41 } }, "absent window");
  assert.equal(five({ utilization: "0.41" }), undefined, "a string utilization");
  assert.equal(five({ utilization: null }), undefined);
  assert.equal(five({ utilization: Number.NaN }), undefined, "a NaN utilization");
  assert.equal(five({}), undefined, "no utilization at all");
  // a PRESENT resets_at that is unparsable, offset-less, wrong type, in the past/equal to now, or beyond the cap
  for (const bad of ["tomorrow", "2026-12-10T14:30:00", 12345, true]) {
    assert.equal(five({ utilization: 41, resets_at: bad }), undefined, `absent, never kept without resetsAt: ${String(bad)}`);
  }
  assert.equal(five({ utilization: 41, resets_at: iso(POLL_NOW) }), undefined, "exactly now");
  assert.equal(five({ utilization: 41, resets_at: iso(POLL_NOW - 1_000) }), undefined, "1 s in the past");
  assert.equal(five({ utilization: 41, resets_at: iso(POLL_NOW - 61_000) }), undefined, "61 s in the past");
  assert.equal(five({ utilization: 41, resets_at: iso(POLL_NOW + 6 * 3_600_000 + 1_000) }), undefined, "6 h + 1 s ahead: beyond the 5h cap");
  // 1 s in the future and exactly the cap edge are kept, with resetsAt
  assert.equal(five({ utilization: 41, resets_at: iso(POLL_NOW + 1_000) })?.resetsAt, Math.floor((POLL_NOW + 1_000) / 1000));
  assert.equal(five({ utilization: 41, resets_at: iso(POLL_NOW + 6 * 3_600_000) })?.resetsAt, Math.floor((POLL_NOW + 6 * 3_600_000) / 1000), "exactly NOW + 6 h: the cap edge is kept");
  // 7d: the cap is 8 days
  assert.equal(seven({ utilization: 41, resets_at: iso(POLL_NOW + 8 * 86_400_000) })?.resetsAt, Math.floor((POLL_NOW + 8 * 86_400_000) / 1000), "exactly +8 d: kept");
  assert.equal(seven({ utilization: 41, resets_at: iso(POLL_NOW + 8 * 86_400_000 + 1_000) }), undefined, "+8 d + 1 s: absent");
});

test("parseClaudeOauthUsage: a stale pre-reset answer is dropped, not kept", () => {
  const stale = iso(POLL_NOW - 90_000);
  const r = parseClaudeOauthUsage({ five_hour: { utilization: 90, utilization_precise: 90, resets_at: stale }, seven_day: { utilization: 41, resets_at: null } }, POLL_NOW);
  assert.deepEqual(r?.windows, { "7d": { utilization: 0.41 } }, "only the 7d window survives");
});

test("parseClaudeOauthUsage: both windows absent means a failed poll (undefined)", () => {
  for (const bad of [{}, { five_hour: null, seven_day: null }, { five_hour: {}, seven_day: {} }]) {
    assert.equal(parseClaudeOauthUsage(bad, POLL_NOW), undefined, JSON.stringify(bad));
  }
  for (const raw of [null, [], "x", 5, true, undefined]) {
    assert.equal(parseClaudeOauthUsage(raw, POLL_NOW), undefined, `raw: ${String(raw)}`);
  }
});

test("parseClaudeOauthUsage: hostile input never throws", () => {
  let deep: unknown = { utilization: 0.5 };
  for (let i = 0; i < 10_000; i++) deep = { five_hour: deep };
  let r: unknown;
  // the deep row documents non-recursion: only one level is ever read, so this is a failed poll
  assert.doesNotThrow(() => { r = parseClaudeOauthUsage(deep, POLL_NOW); });
  assert.equal(r, undefined, "a 10 000-deep object is not recursed into");
  const np = Object.create(null) as Record<string, unknown>;
  np.five_hour = { utilization: 41 };
  assert.ok(near(parseClaudeOauthUsage(np, POLL_NOW)?.windows["5h"]?.utilization, 0.41), "a null-prototype object reads fine");
  const evil: Record<string, unknown> = {};
  Object.defineProperty(evil, "five_hour", { get() { throw new Error("boom"); }, enumerable: true });
  assert.doesNotThrow(() => { r = parseClaudeOauthUsage(evil, POLL_NOW); }, "a throwing getter is a failed poll");
  assert.equal(r, undefined, "the throwing getter makes the whole poll fail");
});

const CREDITS_FILE = { v: 1, checkedAt: 1767174000000, plan: "credits", credits: { balanceUsd: 0.5, allowanceUsd: 20, purchasedUsd: 0, until: "2026-12-31T00:00:00Z" } } as const;
const LEGACY_FILE = { v: 1, checkedAt: 1767174000000, plan: "legacy", legacy: { purchasedUsd: 3, session: { remainingPercent: 3, resetsAt: "2026-12-06T14:00:00Z" }, weekly: { remainingPercent: 40, resetsAt: "2026-12-10T00:00:00Z" } } } as const;

test("parseOllamaUsageFile: accepts both plans, ignores extra keys", () => {
  assert.deepEqual(parseOllamaUsageFile(CREDITS_FILE), CREDITS_FILE);
  assert.deepEqual(parseOllamaUsageFile(LEGACY_FILE), LEGACY_FILE);
  assert.deepEqual(parseOllamaUsageFile({ ...CREDITS_FILE, extra: "x", credits: { ...CREDITS_FILE.credits, extra: 1 } }), CREDITS_FILE, "extra keys are ignored");
});

test("parseOllamaUsageFile: refuses wrong versions, non-positive checkedAt, mixed plan/block, bad numbers, bad ISO", () => {
  for (const bad of [
    undefined, null, 5, "x", [], {},
    { ...CREDITS_FILE, v: 2 },
    { ...CREDITS_FILE, v: "1" },
    { ...CREDITS_FILE, checkedAt: 0 },
    { ...CREDITS_FILE, checkedAt: Number.NaN },
    { ...CREDITS_FILE, plan: "legacy" }, // mixed: a legacy plan label with a credits block
    { ...LEGACY_FILE, plan: "credits" }, // mixed the other way
    { ...CREDITS_FILE, plan: "credits", credits: undefined },
    { ...CREDITS_FILE, credits: { balanceUsd: "0.5", allowanceUsd: 20, purchasedUsd: 0, until: "2026-12-31T00:00:00Z" } },
    { ...CREDITS_FILE, credits: { balanceUsd: Number.NaN, allowanceUsd: 20, purchasedUsd: 0, until: "2026-12-31T00:00:00Z" } },
    { ...CREDITS_FILE, credits: { balanceUsd: 0.5, allowanceUsd: 20, purchasedUsd: 0, until: "2026-12-31" } }, // bare date
    { ...CREDITS_FILE, credits: { balanceUsd: 0.5, allowanceUsd: 20, purchasedUsd: 0, until: "nope" } },
    { ...CREDITS_FILE, credits: { balanceUsd: 0.5, allowanceUsd: 20, until: "2026-12-31T00:00:00Z" } }, // missing purchasedUsd
    { ...LEGACY_FILE, legacy: { purchasedUsd: 3, session: { remainingPercent: 101, resetsAt: "2026-12-06T14:00:00Z" }, weekly: LEGACY_FILE.legacy.weekly } },
    { ...LEGACY_FILE, legacy: { purchasedUsd: 3, session: { remainingPercent: -1, resetsAt: "2026-12-06T14:00:00Z" }, weekly: LEGACY_FILE.legacy.weekly } },
    { ...LEGACY_FILE, legacy: { purchasedUsd: 3, session: { remainingPercent: 3, resetsAt: "nope" }, weekly: LEGACY_FILE.legacy.weekly } },
    { ...LEGACY_FILE, legacy: { purchasedUsd: 3, session: { remainingPercent: 3 }, weekly: LEGACY_FILE.legacy.weekly } }, // missing resetsAt
    { ...LEGACY_FILE, legacy: { purchasedUsd: 3, weekly: LEGACY_FILE.legacy.weekly } }, // missing session
  ]) {
    assert.equal(parseOllamaUsageFile(bad), undefined, `refused: ${JSON.stringify(bad)}`);
  }
});

test("toOllamaFile: copies only the documented fields of an ok reading, round-trips through the parser", () => {
  const now = 1767174000000;
  const credits: OllamaUsage = { state: "ok", plan: "credits", checkedAt: now, balanceUsd: 0.5, allowanceUsd: 20, purchasedUsd: 0, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" };
  const f = toOllamaFile(credits)!;
  assert.deepEqual(f, { v: 1, checkedAt: now, plan: "credits", credits: { balanceUsd: 0.5, allowanceUsd: 20, purchasedUsd: 0, until: "2026-12-31T00:00:00Z" } });
  assert.deepEqual(Object.keys(f).sort(), ["checkedAt", "credits", "plan", "v"], "no from, no key, no headers");
  assert.deepEqual(parseOllamaUsageFile(JSON.parse(JSON.stringify(f))), f, "round-trip");

  const legacy: OllamaUsage = { state: "ok", plan: "legacy", checkedAt: now, purchasedUsd: 3, session: { remainingPercent: 3, resetsAt: "2026-12-06T14:00:00Z" }, weekly: { remainingPercent: 40, resetsAt: "2026-12-10T00:00:00Z" } };
  const lf = toOllamaFile(legacy)!;
  assert.deepEqual(lf, LEGACY_FILE);
  assert.deepEqual(parseOllamaUsageFile(JSON.parse(JSON.stringify(lf))), lf, "round-trip");
});

test("toOllamaFile: undefined for every non-ok state", () => {
  for (const u of [
    { state: "unconfigured" },
    { state: "unauthorized", checkedAt: 1 },
    { state: "rate_limited", checkedAt: 1 },
    { state: "unavailable", checkedAt: 1 },
  ] as OllamaUsage[]) {
    assert.equal(toOllamaFile(u), undefined, `refused: ${u.state}`);
  }
});

// --- radius (lc42 T1): the three billing bodies and `radius-usage.json` -------------------------
// The fixture is the redacted real response triple (`.herdr-team/reports/radius-usage-fixture.json`,
// copied verbatim: no real id or key ever enters a test).

const RADIUS_FIXTURE = JSON.parse(readFileSync(new URL("./radius-fixture.json", import.meta.url), "utf8")) as { context: unknown; membership: unknown; balance: unknown };
const RADIUS_FIXTURE_ANY = RADIUS_FIXTURE as unknown as Record<string, any>;
const RADIUS_NOW = Date.parse("2026-12-12T12:00:00Z"); // inside the fixture's period
const RADIUS_PERIOD_END = Date.parse("2027-01-12T09:05:14.876Z");
const D_MS = 86_400_000;

/** a fresh deep copy of the fixture's membership body, for the rejection rows */
const radiusMembership = (): any => JSON.parse(JSON.stringify(RADIUS_FIXTURE_ANY.membership));
const radiusReading = (membership: unknown, context: unknown = RADIUS_FIXTURE_ANY.context, balance: unknown = RADIUS_FIXTURE_ANY.balance): { context: unknown; membership: unknown; balance: unknown } => ({ context, membership, balance });

test("parseRadiusReading: the fixture's three bodies (allowance 114, used 0, overflow off, balance 0)", () => {
  const r = parseRadiusReading(RADIUS_FIXTURE, RADIUS_NOW);
  assert.deepEqual(r, {
    checkedAt: RADIUS_NOW, periodEnd: RADIUS_PERIOD_END, allowance: 114, used: 0, overflow: false, available: 0,
    tierModels: radiusMembership().tiers[2].model_ids as readonly string[], // the seat's tier_3 list
  });
  assert.ok(r!.tierModels.includes("claude-opus-5-5"));
  assert.ok(r!.tierModels.includes("glm-5.3"));
});

test("parseRadiusReading: two seats for actor.principal_id are unusable", () => {
  const m = radiusMembership();
  m.seats.push(JSON.parse(JSON.stringify(m.seats[0]))); // a second seat for the same principal
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined);
});

test("parseRadiusReading: no seat for actor.principal_id is unusable", () => {
  const m = radiusMembership();
  m.seats[0].principal_id = "usr_SOMEBODY_ELSE";
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined);
  // a context/membership principal mismatch has the same effect
  const c = JSON.parse(JSON.stringify(RADIUS_FIXTURE_ANY.context));
  c.actor.principal_id = "usr_SOMEBODY_ELSE";
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), c), RADIUS_NOW), undefined);
});

test("parseRadiusReading: allowance 0, NaN or a non-number is unusable", () => {
  for (const allowance of [0, Number.NaN, -1, "114", null, undefined]) {
    const m = radiusMembership();
    m.seats[0].allowance = allowance;
    assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, `allowance ${String(allowance)}`);
  }
});

test("parseRadiusReading: a negative, NaN or non-number used is unusable", () => {
  for (const used of [-0.01, Number.NaN, "0", null, undefined]) {
    const m = radiusMembership();
    m.seats[0].used = used;
    assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, `used ${String(used)}`);
  }
});

test("parseRadiusReading: a period end in the past or more than 32 days away is unusable", () => {
  assert.equal(parseRadiusReading(RADIUS_FIXTURE, RADIUS_PERIOD_END + 1000), undefined, "the period already ended");
  assert.equal(parseRadiusReading(RADIUS_FIXTURE, RADIUS_PERIOD_END - 33 * D_MS), undefined, "further than the 32 day cap");
  assert.ok(parseRadiusReading(RADIUS_FIXTURE, RADIUS_PERIOD_END - 31 * D_MS), "exactly inside the cap");
  const m = radiusMembership();
  m.membership.current_period_end = "not-a-date";
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, "a garbage date");
  m.membership.current_period_end = "2027-01-12"; // a bare date, not a strict ISO date-time
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined);
});

test("parseRadiusReading: a tier list with more than 64 model ids is unusable", () => {
  const m = radiusMembership();
  m.tiers[2].model_ids = Array.from({ length: 65 }, (_, k) => `model-${k}`);
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined);
  m.tiers[2].model_ids = Array.from({ length: 64 }, (_, k) => `model-${k}`);
  assert.ok(parseRadiusReading(radiusReading(m), RADIUS_NOW), "exactly 64 is fine");
});

test("[lc42 fix] parseRadiusReading: a tier model id over 128 chars, empty or unprintable is unusable", () => {
  const m = radiusMembership();
  m.tiers[2].model_ids = ["x".repeat(129)];
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, "129 chars");
  m.tiers[2].model_ids = ["x".repeat(128), "glm-5.3"];
  assert.ok(parseRadiusReading(radiusReading(m), RADIUS_NOW), "exactly 128 is fine");
  for (const id of ["", " ", "a b", "a\nb", "ä", "a\tb"]) {
    const mm = radiusMembership();
    mm.tiers[2].model_ids = ["glm-5.3", id];
    assert.equal(parseRadiusReading(radiusReading(mm), RADIUS_NOW), undefined, `id ${JSON.stringify(id)}`);
  }
});

test("[lc42 fix] parseRadiusReading: a reading whose serialised file form exceeds the 8 KiB cap is unusable", () => {
  const m = radiusMembership();
  // 64 legal ids of 128 chars: within every per-id cap, over the file cap once serialised
  m.tiers[2].model_ids = Array.from({ length: 64 }, () => "m".repeat(128));
  const over = parseRadiusReading(radiusReading(m), RADIUS_NOW);
  assert.ok(over === undefined || JSON.stringify(over).length > 8 * 1024, "the row is really over the cap");
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, "never a reading the writer could not persist");
  m.tiers[2].model_ids = Array.from({ length: 60 }, () => "m".repeat(128));
  const under = parseRadiusReading(radiusReading(m), RADIUS_NOW);
  assert.ok(under !== undefined, "under the cap: fine");
  assert.ok(JSON.stringify(under).length <= 8 * 1024);
});

test("[lc42 branch fix] parseRadiusReading: the size bound includes the writer's trailing newline (8191 in, 8192 out)", () => {
  // the exact serialised length of the parsed reading (the source's own key order)
  const lenOf = (ids: readonly string[]): number => JSON.stringify({ checkedAt: RADIUS_NOW, periodEnd: RADIUS_PERIOD_END, allowance: 114, used: 0, overflow: false, available: 0, tierModels: ids }).length;
  const idsFor = (t: number): string[] => {
    // n-1 fixed 128-char ids plus ONE tunable id: contiguous length coverage, any target reachable
    for (let n = 1; n <= 64; n++) {
      const fixed = Array.from({ length: n - 1 }, () => "m".repeat(128));
      for (let k = 1; k <= 128; k++) {
        const ids = [...fixed, "m".repeat(k)];
        if (lenOf(ids) === t) return ids;
      }
    }
    throw new Error(`no id fixture hits ${t}`);
  };
  // the writer appends "\n": length+1 bytes on disk, and the readers refuse > 8192 bytes
  const ok = radiusMembership();
  ok.tiers[2].model_ids = idsFor(8191);
  const r = parseRadiusReading(radiusReading(ok), RADIUS_NOW);
  assert.ok(r !== undefined, "exactly 8191 chars (+ newline = 8192 bytes): persistable");
  assert.equal(lenOf(r!.tierModels as readonly string[]), 8191, "the row is exactly at the boundary");
  const bad = radiusMembership();
  bad.tiers[2].model_ids = idsFor(8192);
  assert.equal(parseRadiusReading(radiusReading(bad), RADIUS_NOW), undefined, "8192 chars (+ newline = 8193 bytes): over the reader's 8 KiB cap, refused");
});

test("parseRadiusReading: extra nesting is refused", () => {
  const m = radiusMembership();
  m.membership = { membership: m.membership }; // one level too deep
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined);
  const b = JSON.parse(JSON.stringify(RADIUS_FIXTURE_ANY.balance));
  b.balance = { balance: b.balance };
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), RADIUS_FIXTURE_ANY.context, b), RADIUS_NOW), undefined);
});

test("parseRadiusReading: an own __proto__ key is refused", () => {
  const c = JSON.parse('{"actor":{"principal_id":"usr_REDACTED","principal_kind":"user"},"__proto__":{"x":1}}');
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), c), RADIUS_NOW), undefined);
  const m = radiusMembership();
  Object.defineProperty(m, "__proto__", { value: { x: 1 }, enumerable: true }); // an own __proto__ key, as JSON.parse makes
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined);
});

test("parseRadiusReading: a seat tier that does not link into tiers, garbage shapes and non-numbers never throw", () => {
  const m = radiusMembership();
  m.seats[0].tier = "tier_9";
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, "no such tier");
  for (const bad of [
    {}, { context: null, membership: null, balance: null }, { context: 5, membership: "x", balance: [] },
    { context: {}, membership: {}, balance: {} }, { context: { actor: {} }, membership: radiusMembership(), balance: RADIUS_FIXTURE_ANY.balance },
    null, undefined, 5, "x",
  ] as unknown[]) {
    assert.equal(parseRadiusReading(bad as never, RADIUS_NOW), undefined, `refused: ${JSON.stringify(bad)}`);
    assert.equal(parseRadiusReading(bad as never, Number.NaN), undefined, "a NaN now refuses too");
  }
  // a negative or NaN pay-as-you-go balance is unusable
  const b = JSON.parse(JSON.stringify(RADIUS_FIXTURE_ANY.balance));
  b.balance.available = -1;
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), RADIUS_FIXTURE_ANY.context, b), RADIUS_NOW), undefined);
  b.balance.available = Number.NaN;
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), RADIUS_FIXTURE_ANY.context, b), RADIUS_NOW), undefined);
});

test("parseRadiusUsageFile: round-trips a reading and ignores extra keys", () => {
  const r = parseRadiusReading(RADIUS_FIXTURE, RADIUS_NOW)!;
  const file = JSON.parse(JSON.stringify(r));
  assert.deepEqual(parseRadiusUsageFile(file), r, "round-trip");
  assert.deepEqual(parseRadiusUsageFile({ ...file, extra: "later" }), r, "extra keys are ignored (the writer may add fields)");
  assert.ok(JSON.stringify(file).length <= 8 * 1024, "the fixture's file is well under the 8 KiB cap");
});

test("parseRadiusUsageFile: refuses wrong shapes, a past or capped periodEnd, > 64 models and > 8 KiB of JSON", () => {
  const r = parseRadiusReading(RADIUS_FIXTURE, RADIUS_NOW)!;
  const file = (o: object): unknown => JSON.parse(JSON.stringify({ ...r, ...o }));
  for (const bad of [
    undefined, null, 5, "x", [], {},
    file({ checkedAt: 0 }), file({ checkedAt: Number.NaN }), file({ checkedAt: "1" }),
    file({ periodEnd: r.checkedAt - 1 }), // a period cannot end before its reading
    file({ periodEnd: r.checkedAt + 33 * D_MS }), // further than 32 days after the reading
    file({ allowance: 0 }), file({ allowance: Number.NaN }), file({ used: -1 }), file({ used: Number.NaN }),
    file({ overflow: "false" }), file({ available: -0.01 }), file({ available: Number.NaN }),
    file({ tierModels: {} }), file({ tierModels: ["ok", 5] }), file({ tierModels: ["ok", null] }),
    file({ tierModels: Array.from({ length: 65 }, (_, k) => `model-${k}`) }), // > 64 entries
    JSON.parse('{"checkedAt":1,"periodEnd":2,"allowance":3,"used":0,"overflow":false,"available":0,"tierModels":[],"__proto__":{}}'),
  ]) {
    assert.equal(parseRadiusUsageFile(bad), undefined, `refused: ${JSON.stringify(bad)?.slice(0, 120) ?? String(bad)}`);
  }
  // > 8 KiB-worth of models: 64 legal entries whose JSON alone exceeds the cap
  const big = file({ tierModels: Array.from({ length: 64 }, (_, k) => `model-${k}-${"x".repeat(200)}`) });
  assert.ok(JSON.stringify(big).length > 8 * 1024, "the row is really over the cap");
  assert.equal(parseRadiusUsageFile(big), undefined);
  // a hostile live object (a throwing getter, a circular shape) never throws
  const evil: Record<string, unknown> = {};
  Object.defineProperty(evil, "tierModels", { get() { throw new Error("boom"); }, enumerable: true });
  assert.doesNotThrow(() => { assert.equal(parseRadiusUsageFile(evil), undefined); });
  const circular: Record<string, unknown> = { checkedAt: 1, periodEnd: 2, allowance: 3, used: 0, overflow: false, available: 0, tierModels: [] };
  circular.tierModels = circular as never;
  assert.doesNotThrow(() => { assert.equal(parseRadiusUsageFile(circular), undefined); });
});

test("parseRadiusReading: a RadiusFile type check (the file fields are the reading's)", () => {
  const r: RadiusFile = parseRadiusReading(RADIUS_FIXTURE, RADIUS_NOW)!;
  assert.equal(typeof r.checkedAt, "number");
  assert.equal(Array.isArray(r.tierModels), true);
  assert.equal(parseRadiusUsageFile(undefined), undefined);
});

test("parseRadiusReading: a membership that is not active, or a currency that is not USD, is unusable", () => {
  const m = radiusMembership();
  m.membership.status = "past_due";
  assert.equal(parseRadiusReading(radiusReading(m), RADIUS_NOW), undefined, "status past_due");
  const m2 = radiusMembership();
  delete (m2.membership as Record<string, unknown>).status;
  assert.equal(parseRadiusReading(radiusReading(m2), RADIUS_NOW), undefined, "status missing");
  const m3 = radiusMembership();
  m3.membership.status = 5;
  assert.equal(parseRadiusReading(radiusReading(m3), RADIUS_NOW), undefined, "status not a string");
  const m4 = radiusMembership();
  m4.currency = "EUR";
  assert.equal(parseRadiusReading(radiusReading(m4), RADIUS_NOW), undefined, "a membership currency that is not USD");
  const b = JSON.parse(JSON.stringify(RADIUS_FIXTURE_ANY.balance));
  b.currency = "EUR";
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), RADIUS_FIXTURE_ANY.context, b), RADIUS_NOW), undefined, "a balance currency that is not USD");
  const b2 = JSON.parse(JSON.stringify(RADIUS_FIXTURE_ANY.balance));
  delete b2.currency;
  assert.equal(parseRadiusReading(radiusReading(radiusMembership(), RADIUS_FIXTURE_ANY.context, b2), RADIUS_NOW), undefined, "no balance currency");
});
