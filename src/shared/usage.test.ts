// SPIKE (throwaway): unit tests of the usage parsers and the usage protocol messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeWindows, parseClaudeOauthUsage, parseClaudeUsage, parseOllamaBalance, parseOllamaUsageFile, toOllamaFile, type OllamaUsage } from "./usage.ts";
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
