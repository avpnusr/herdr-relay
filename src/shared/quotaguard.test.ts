// Quota guard (T1b): the decideWait table, the setting validator and the fixed texts.
// NOW is pinned: every row is deterministic; local-time formatting is asserted through
// formatUntil itself (constructed from a local Date) so the rows hold in any zone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CAP_MS, DEFAULT_QUOTA_GUARD, FAILOVERS, PRIMARIES, PROVIDERS, QG_PERCENTS, RADIUS_FUTURE_MS, RADIUS_STALE_MS, WINDOW_MS, decideRoute, decideWait, formatUntil,
  ollamaNear, parseFailoverSetting, parseGuardSettings, pauseSummary, radiusNear, radiusOver, validQuotaGuard,
} from "./quotaguard.ts";
import type { Route, RouteInput } from "./quotaguard.ts";
import type { ClaudeFile, OllamaFile, RadiusFile } from "./usage.ts";

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0); // 2026-12-06 12:00 UTC, a Sunday
const M = 60_000, H = 3_600_000, D = 86_400_000;
const s = (msOffset: number): number => Math.floor((NOW + msOffset) / 1000); // epoch seconds for Claude fields

interface RawWindow { utilization: number; resetsAt?: number; readAt?: number }
const claudeFile = (o: {
  updatedAt: number; status?: string; overageStatus?: string; statusResetsAt?: number;
  w5h?: RawWindow; w7d?: RawWindow;
}): ClaudeFile => ({
  updatedAt: o.updatedAt,
  ...(o.status !== undefined ? { status: o.status } : {}),
  ...(o.overageStatus !== undefined ? { overageStatus: o.overageStatus } : {}),
  ...(o.statusResetsAt !== undefined ? { statusResetsAt: o.statusResetsAt } : {}),
  windows: { ...(o.w5h !== undefined ? { "5h": o.w5h } : {}), ...(o.w7d !== undefined ? { "7d": o.w7d } : {}) },
});

const creditsFile = (o: { checkedAt?: number; balanceUsd: number; allowanceUsd: number; purchasedUsd?: number; untilMs?: number }): OllamaFile => ({
  v: 1, checkedAt: o.checkedAt ?? NOW, plan: "credits",
  credits: { balanceUsd: o.balanceUsd, allowanceUsd: o.allowanceUsd, purchasedUsd: o.purchasedUsd ?? 0, until: new Date(o.untilMs ?? NOW + 10 * D).toISOString() },
});
const legacyFile = (o: {
  checkedAt?: number;
  session: { remainingPercent: number; resetsAtMs?: number; resetsAt?: string };
  weekly: { remainingPercent: number; resetsAtMs?: number };
}): OllamaFile => ({
  v: 1, checkedAt: o.checkedAt ?? NOW, plan: "legacy",
  legacy: {
    purchasedUsd: 0,
    session: { remainingPercent: o.session.remainingPercent, resetsAt: o.session.resetsAt ?? new Date(o.session.resetsAtMs ?? NOW + 2 * H).toISOString() },
    weekly: { remainingPercent: o.weekly.remainingPercent, resetsAt: new Date(o.weekly.resetsAtMs ?? NOW + 4 * D).toISOString() },
  },
});

const qg = (on = true, percent = 97) => ({ on, percent });
const wait = (provider: string, claude?: ClaudeFile, ollama?: OllamaFile, config = qg()) =>
  decideWait({ provider, nowMs: NOW, claude, ollama, config });

// --- constants and validators -------------------------------------------------------------------

test("QG_PERCENTS and DEFAULT_QUOTA_GUARD are the pinned values, PROVIDERS maps the two primaries plus Radius", () => {
  assert.deepEqual(QG_PERCENTS, [90, 95, 97, 99]);
  assert.deepEqual(DEFAULT_QUOTA_GUARD, { on: true, percent: 97 });
  assert.equal(Object.isFrozen(DEFAULT_QUOTA_GUARD), true);
  assert.deepEqual(PROVIDERS, { "claude-bridge": "Claude", "ollama-cloud": "Ollama", radius: "Radius" });
});

test("validQuotaGuard: accepts the four percents x on/off, returns a frozen copy", () => {
  for (const p of QG_PERCENTS) {
    for (const on of [true, false]) {
      const r = validQuotaGuard({ on, percent: p })!;
      assert.deepEqual(r, { on, percent: p });
      assert.equal(Object.isFrozen(r), true);
    }
  }
  // a validated value validates again (idempotent)
  assert.deepEqual(validQuotaGuard(validQuotaGuard({ on: false, percent: 90 })), { on: false, percent: 90 });
});

test("validQuotaGuard: refuses wrong percents, extra/missing keys, arrays, null, __proto__", () => {
  for (const bad of [
    { on: true, percent: 96 }, { on: true, percent: 98 }, { on: true, percent: "97" }, { on: true, percent: 97.5 },
    { on: true, percent: 90, extra: 1 }, { on: true }, { percent: 97 }, { on: "yes", percent: 97 },
    [], [90], null, undefined, 5, "x", true,
    JSON.parse('{"on":true,"percent":97,"__proto__":{}}'), // an own __proto__ key: an extra key
  ]) {
    assert.equal(validQuotaGuard(bad), undefined, `refused: ${JSON.stringify(bad)}`);
  }
  // a literal __proto__ sets the prototype without an own key: refused too
  assert.equal(validQuotaGuard({ __proto__: { on: true, percent: 97 }, on: true, percent: 97 }), undefined);
});

test("parseGuardSettings: reads only quotaGuard, anything odd is the default, never throws", () => {
  assert.deepEqual(parseGuardSettings('{"quotaGuard":{"on":false,"percent":99}}'), { on: false, percent: 99 });
  assert.deepEqual(parseGuardSettings("{}"), DEFAULT_QUOTA_GUARD, "missing key");
  assert.deepEqual(parseGuardSettings('{"other":1,"quotaGuard":{"on":false,"percent":99},"more":"x"}'), { on: false, percent: 99 }, "among unknown keys");
  assert.deepEqual(parseGuardSettings('{"quotaGuard":{"on":true,"percent":96}}'), DEFAULT_QUOTA_GUARD, "an invalid value inside");
  assert.deepEqual(parseGuardSettings('{"quotaGuard":'), DEFAULT_QUOTA_GUARD, "bad JSON");
  assert.deepEqual(parseGuardSettings("[]"), DEFAULT_QUOTA_GUARD);
  assert.deepEqual(parseGuardSettings("null"), DEFAULT_QUOTA_GUARD);
  assert.deepEqual(parseGuardSettings('"x"'), DEFAULT_QUOTA_GUARD);
  assert.deepEqual(parseGuardSettings("x".repeat(70 * 1024)), DEFAULT_QUOTA_GUARD, "a 70 KiB garbage string");
});

// --- formatUntil -----------------------------------------------------------------------------------

test("formatUntil: Wwww DD Mon HH:MM, local time, fixed English tables", () => {
  assert.equal(formatUntil(new Date(2026, 11, 6, 14, 2).getTime()), "Sun 06 Dec 14:02");
  assert.equal(formatUntil(new Date(2026, 0, 1, 0, 5).getTime()), "Thu 01 Jan 00:05");
  assert.equal(formatUntil(new Date(2026, 10, 30, 23, 59).getTime()), "Mon 30 Nov 23:59");
});

// --- decideWait: the Claude table -----------------------------------------------------------------

test("Claude 5h at percent 97: the threshold, clamping, the label", () => {
  const at97 = (u: number) => claudeFile({ updatedAt: s(0), w5h: { utilization: u, resetsAt: s(2 * H) } });
  assert.equal(wait("claude-bridge", at97(0.969)), undefined, "under");
  const d = wait("claude-bridge", at97(0.97))!;
  assert.equal(d.untilMs, NOW + 2 * H);
  assert.equal(d.label, `Waiting for Claude quota until ${formatUntil(NOW + 2 * H)} (guard 97 %)`);
  assert.equal(wait("claude-bridge", at97(1.02))!.untilMs, NOW + 2 * H, "over 1 clamps to 1 and waits");
  assert.equal(wait("claude-bridge", at97(-0.1)), undefined, "negative clamps to 0");
});

test("Claude 7d: the threshold is max(percent, 99) at every percent", () => {
  for (const percent of [90, 95, 97]) {
    const f = (u: number) => claudeFile({ updatedAt: s(0), w7d: { utilization: u, resetsAt: s(3 * D) } });
    assert.equal(wait("claude-bridge", f(0.985), undefined, qg(true, percent)), undefined, `${percent}: 98.5 % is under 99`);
    const d = wait("claude-bridge", f(0.99), undefined, qg(true, percent))!;
    assert.equal(d.untilMs, NOW + 3 * D, `${percent}: 99 % waits`);
    assert.equal(d.label, `Waiting for Claude quota until ${formatUntil(NOW + 3 * D)} (guard ${percent} %)`);
  }
});

test("A week-long wait survives an old file: the 30 h old 7d reading still waits", () => {
  const f = (updatedAtOffsetMs: number) => claudeFile({ updatedAt: s(updatedAtOffsetMs), w7d: { utilization: 0.995, resetsAt: s(3 * D) } });
  const d = wait("claude-bridge", f(-30 * H))!;
  assert.equal(d.untilMs, NOW + 3 * D, "nobody refreshes the file while everybody waits");
});

test("The same reading with a future or pre-window updatedAt does not wait; a window readAt overrides it", () => {
  const base = { w7d: { utilization: 0.995, resetsAt: s(3 * D) } as RawWindow };
  assert.equal(wait("claude-bridge", claudeFile({ ...base, updatedAt: s(6 * M + 1) })), undefined, "6 min in the future");
  assert.equal(wait("claude-bridge", claudeFile({ ...base, updatedAt: 1.7e12 })), undefined, "an ms-scale (planted) updatedAt is far future");
  assert.equal(wait("claude-bridge", claudeFile({ ...base, updatedAt: s(-8 * D) })), undefined, "before the window began (end - 7 d)");
  // readAt is used for BOTH checks when the window carries one
  const readNow = wait("claude-bridge", claudeFile({ ...base, updatedAt: s(6 * M + 1), w7d: { ...base.w7d, readAt: s(0) } }))!;
  assert.equal(readNow.untilMs, NOW + 3 * D, "a fresh readAt beats a planted future updatedAt (a merged window)");
  assert.equal(wait("claude-bridge", claudeFile({ updatedAt: s(0), w7d: { utilization: 0.995, resetsAt: s(3 * D), readAt: s(-8 * D) } })), undefined,
    "a merged window whose readAt predates the window does not wait");
});

test("CAP_MS and WINDOW_MS are exported so the exporter derives its merge bounds from one source", () => {
  assert.deepEqual(CAP_MS, { "5h": 6 * H, "7d": 8 * D, status: 8 * D, session: 6 * H, week: 8 * D, credits: 32 * D });
  assert.deepEqual(WINDOW_MS, { "5h": 5 * H, "7d": 7 * D });
});

test("Claude caps and the belongs-to-window bound: the end must be in (now, now + cap] and the reading must belong to the window", () => {
  // The binding amendments add the belongs-to-window check (readAt >= end - windowLength): a
  // reading taken now can never belong to a 5h window ending +6 h or a 7d window ending +8 d,
  // so the 5h/7d CAP_MS entries never bind in decideWait (the belongs check is always tighter).
  // The caps stay exported because they DO bind for statusResetsAt, the Ollama session/week
  // windows, the credits label end and the exporter's window merge.
  const w5 = (resetOffsetMs: number) => claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: s(resetOffsetMs) } });
  assert.equal(wait("claude-bridge", w5(5 * H))!.untilMs, NOW + 5 * H, "the furthest a now-reading can belong");
  assert.equal(wait("claude-bridge", w5(5 * H + 1000)), undefined, "belongs-to-window: the window began after the reading");
  assert.equal(wait("claude-bridge", w5(6 * H)), undefined, "belongs-to-window: a now-reading cannot belong to a 5h window ending +6 h");
  const w7 = (resetOffsetMs: number) => claudeFile({ updatedAt: s(0), w7d: { utilization: 0.995, resetsAt: s(resetOffsetMs) } });
  assert.equal(wait("claude-bridge", w7(7 * D))!.untilMs, NOW + 7 * D);
  assert.equal(wait("claude-bridge", w7(7 * D + 1000)), undefined, "belongs-to-window: the window began after the reading");
  assert.equal(wait("claude-bridge", w7(8 * D)), undefined, "belongs-to-window: a now-reading cannot belong to a 7d window ending +8 d");
  assert.equal(wait("claude-bridge", w5(-1000)), undefined, "the end in the past counts as reset");
  assert.equal(wait("claude-bridge", claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99 } })), undefined, "a missing resetsAt never waits");
  assert.equal(wait("claude-bridge", claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: 1e300 } })), undefined, "a planted resetsAt = 1e300 is refused by belongs-to-window (and the cap)");
});

test("rejected: waits on statusResetsAt unless overage is allowed or the end is implausible", () => {
  const f = (o: { overageStatus?: string; statusResetsAt?: number }) => claudeFile({ updatedAt: s(0), status: "rejected", ...o });
  assert.equal(wait("claude-bridge", f({ overageStatus: "rejected", statusResetsAt: s(2 * H) }))!.untilMs, NOW + 2 * H);
  assert.equal(wait("claude-bridge", f({ statusResetsAt: s(2 * H) }))!.untilMs, NOW + 2 * H, "an absent overageStatus is not allowed: waits");
  assert.equal(wait("claude-bridge", f({ overageStatus: "allowed_warning", statusResetsAt: s(2 * H) })), undefined, "allowed_warning is served (and billed) from Extra Usage: no wait");
  assert.equal(wait("claude-bridge", f({ overageStatus: "weird_token", statusResetsAt: s(2 * H) }))!.untilMs, NOW + 2 * H, "an unknown overage token still waits (fail closed on the exhaustion signal)");
  assert.equal(wait("claude-bridge", f({ overageStatus: "allowed", statusResetsAt: s(2 * H) })), undefined, "overage allowed: requests still work");
  assert.equal(wait("claude-bridge", f({ overageStatus: "rejected" })), undefined, "statusResetsAt missing");
  assert.equal(wait("claude-bridge", f({ overageStatus: "rejected", statusResetsAt: s(-1000) })), undefined, "past");
  assert.equal(wait("claude-bridge", f({ overageStatus: "rejected", statusResetsAt: s(8 * D + 1000) })), undefined, "beyond the 8 day cap");
  assert.equal(wait("claude-bridge", claudeFile({ updatedAt: s(6 * M + 1), status: "rejected", overageStatus: "rejected", statusResetsAt: s(2 * H) })),
    undefined, "the same future-updatedAt check applies: updatedAt 6 min ahead is refused");
  // the latest end wins, and overage allowed does not suppress a window over the threshold
  const both = claudeFile({ updatedAt: s(0), status: "rejected", overageStatus: "rejected", statusResetsAt: s(2 * H), w5h: { utilization: 0.99, resetsAt: s(3 * H) } });
  assert.equal(wait("claude-bridge", both)!.untilMs, NOW + 3 * H, "the window's later end");
  const allowedOver = claudeFile({ updatedAt: s(0), status: "rejected", overageStatus: "allowed", statusResetsAt: s(2 * H), w5h: { utilization: 0.99, resetsAt: s(3 * H) } });
  assert.equal(wait("claude-bridge", allowedOver)!.untilMs, NOW + 3 * H, "overage allowed + a window over the threshold still waits (no surprise billing)");
});

test("Both Claude windows over: the later end wins", () => {
  const f = claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: s(2 * H) }, w7d: { utilization: 0.995, resetsAt: s(3 * D) } });
  assert.equal(wait("claude-bridge", f)!.untilMs, NOW + 3 * D);
  const swap = claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: s(4 * H) }, w7d: { utilization: 0.995, resetsAt: s(2 * H) } });
  assert.equal(wait("claude-bridge", swap)!.untilMs, NOW + 4 * H, "the 5h end is the later one");
});

// --- decideWait: the Ollama table ----------------------------------------------------------------

test("Ollama credits (allowance 20, percent 97, margin 0.6): the margin, the floor, a top-up, the until caps", () => {
  const over = creditsFile({ balanceUsd: 0.5, allowanceUsd: 20 });
  const d = wait("ollama-cloud", undefined, over)!;
  assert.equal(d.untilMs, NOW + 10 * D, "the label end is until");
  assert.equal(d.label, `Waiting for Ollama quota until ${formatUntil(NOW + 10 * D)} (guard 97 %)`);
  assert.equal(wait("ollama-cloud", undefined, creditsFile({ balanceUsd: 0.5, allowanceUsd: 20, purchasedUsd: 0.2 })), undefined, "a top-up lifts it above the margin");
  assert.notEqual(wait("ollama-cloud", undefined, creditsFile({ balanceUsd: 0, allowanceUsd: 0 })), undefined, "the 0.05 floor with allowance 0");
  assert.notEqual(wait("ollama-cloud", undefined, creditsFile({ balanceUsd: 0.05, allowanceUsd: 0 })), undefined, "0.05 <= the 0.05 floor: over");
  assert.equal(wait("ollama-cloud", undefined, creditsFile({ balanceUsd: 0.5, allowanceUsd: 20, untilMs: NOW - H })), undefined, "until in the past");
  assert.equal(wait("ollama-cloud", undefined, creditsFile({ balanceUsd: 0.5, allowanceUsd: 20, untilMs: NOW + 32 * D }))!.untilMs, NOW + 32 * D, "exactly 32 days is inside");
  assert.equal(wait("ollama-cloud", undefined, creditsFile({ balanceUsd: 0.5, allowanceUsd: 20, untilMs: NOW + 32 * D + H })), undefined, "beyond 32 days");
});

test("Ollama legacy: session and week windows, their caps, the latest end", () => {
  const sess = legacyFile({ session: { remainingPercent: 3 }, weekly: { remainingPercent: 80 } });
  assert.equal(wait("ollama-cloud", undefined, sess)!.untilMs, NOW + 2 * H, "100 - 3 >= 97: the session is over");
  assert.equal(wait("ollama-cloud", undefined, legacyFile({ session: { remainingPercent: 4, resetsAtMs: NOW + 2 * H }, weekly: { remainingPercent: 80 } })), undefined, "97.0... 100-4=96 < 97: under");
  assert.equal(wait("ollama-cloud", undefined, legacyFile({ session: { remainingPercent: 80 }, weekly: { remainingPercent: 1, resetsAtMs: NOW + 8 * D } }))!.untilMs, NOW + 8 * D, "the week is over, 8 days inside the cap");
  assert.equal(wait("ollama-cloud", undefined, legacyFile({ session: { remainingPercent: 80 }, weekly: { remainingPercent: 1, resetsAtMs: NOW + 8 * D + 1000 } })), undefined, "beyond the 8 day week cap");
  assert.equal(wait("ollama-cloud", undefined, legacyFile({ session: { remainingPercent: 3, resetsAtMs: NOW + 6 * H + 1000 }, weekly: { remainingPercent: 80 } })), undefined, "beyond the 6 h session cap");
  const both = legacyFile({ session: { remainingPercent: 3, resetsAtMs: NOW + 2 * H }, weekly: { remainingPercent: 1, resetsAtMs: NOW + 4 * D } });
  assert.equal(wait("ollama-cloud", undefined, both)!.untilMs, NOW + 4 * D, "the latest end wins");
  assert.equal(wait("ollama-cloud", undefined, legacyFile({ session: { remainingPercent: 3, resetsAt: "garbage" }, weekly: { remainingPercent: 80 } })), undefined, "a Date.parse NaN end never waits");
});

test("Ollama freshness: only (now - 15 min, now + 5 min] counts, else no wait (fail open)", () => {
  const mk = (checkedAt: number) => creditsFile({ checkedAt, balanceUsd: 0, allowanceUsd: 20 });
  assert.equal(wait("ollama-cloud", undefined, mk(NOW - 14 * M))!.untilMs, NOW + 10 * D, "14 min old: waits");
  assert.equal(wait("ollama-cloud", undefined, mk(NOW - 16 * M)), undefined, "16 min old: aged out");
  assert.equal(wait("ollama-cloud", undefined, mk(NOW + 6 * M)), undefined, "6 min in the future is refused");
  assert.equal(wait("ollama-cloud", undefined, mk(NOW + 5 * M))!.untilMs, NOW + 10 * D, "exactly +5 min is inside (inclusive bound)");
  assert.equal(wait("ollama-cloud", undefined, mk(NOW + 5 * M - 1))!.untilMs, NOW + 10 * D, "just inside the future bound");
});

// --- decideWait: the provider gate ----------------------------------------------------------------

test("An unknown provider never waits, whatever the files say", () => {
  const over = claudeFile({ updatedAt: s(0), status: "rejected", overageStatus: "rejected", statusResetsAt: s(2 * H), w5h: { utilization: 0.99, resetsAt: s(2 * H) } });
  const ollama = creditsFile({ balanceUsd: 0, allowanceUsd: 20 });
  for (const provider of ["openai", "__proto__", "constructor", "toString", ""]) {
    assert.equal(wait(provider, over, ollama), undefined, `refused provider: ${JSON.stringify(provider)}`);
  }
});

test("A provider only sees its own source; off means no wait", () => {
  const claude = claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: s(2 * H) } });
  const ollama = creditsFile({ balanceUsd: 0, allowanceUsd: 20 });
  assert.equal(wait("claude-bridge", undefined, ollama), undefined, "a Claude model with only an Ollama reading");
  assert.equal(wait("ollama-cloud", claude, undefined), undefined, "an Ollama model with only a Claude reading");
  assert.equal(wait("claude-bridge", claude, undefined, qg(false)), undefined, "the guard is off");
  assert.equal(wait("ollama-cloud", undefined, ollama, qg(false, 90)), undefined, "off at any percent");
});

// --- ollamaNear (T4's cadence) ---------------------------------------------------------------------

test("[lc42 branch fix] RADIUS_STALE_MS/RADIUS_FUTURE_MS are exported (one source: 15 min stale, 5 min future)", () => {
  assert.equal(RADIUS_STALE_MS, 15 * M, "a radius reading older than 15 min is stale");
  assert.equal(RADIUS_FUTURE_MS, 5 * M, "a reading more than 5 min ahead is refused");
});

test("ollamaNear: within 10 points of the threshold; credits floor 0.5 USD", () => {
  const pct = 97;
  assert.equal(ollamaNear(legacyFile({ session: { remainingPercent: 13 }, weekly: { remainingPercent: 80 } }), pct), true, "100 - 13 = 87 = pct - 10: near");
  assert.equal(ollamaNear(legacyFile({ session: { remainingPercent: 14 }, weekly: { remainingPercent: 80 } }), pct), false, "100 - 14 = 86 = pct - 11: far");
  assert.equal(ollamaNear(legacyFile({ session: { remainingPercent: 80 }, weekly: { remainingPercent: 13 } }), pct), true, "either window counts");
  assert.equal(ollamaNear(legacyFile({ session: { remainingPercent: 80, resetsAtMs: NOW }, weekly: { remainingPercent: 80 } }), pct), false);
  assert.equal(ollamaNear(creditsFile({ balanceUsd: 0.5, allowanceUsd: 0 }), pct), true, "the 0.5 floor with allowance 0");
  assert.equal(ollamaNear(creditsFile({ balanceUsd: 0.51, allowanceUsd: 0 }), pct), false, "above the floor");
  assert.equal(ollamaNear(creditsFile({ balanceUsd: 2.6, allowanceUsd: 20 }), pct), true, "allowance * 13 % = 2.6: at the boundary");
  assert.equal(ollamaNear(creditsFile({ balanceUsd: 2.61, allowanceUsd: 20 }), pct), false);
  assert.equal(ollamaNear(creditsFile({ balanceUsd: 2.6, allowanceUsd: 20, purchasedUsd: 0.01 }), pct), false, "purchased credits count as remaining");
});

// --- pauseSummary (the web line) -------------------------------------------------------------------

test("pauseSummary: the three texts, a key only for a given source", () => {
  const over = claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: s(2 * H) } });
  const under = claudeFile({ updatedAt: s(0), w5h: { utilization: 0.42, resetsAt: s(2 * H) } });
  const ollamaOver = creditsFile({ balanceUsd: 0, allowanceUsd: 20 });
  const ollamaUnder = creditsFile({ balanceUsd: 30, allowanceUsd: 20 });
  assert.deepEqual(pauseSummary({ claude: over, config: qg(), nowMs: NOW }),
    { claude: `Claude agents pause at 97 % (7 day: 99 %). Now: paused until ${formatUntil(NOW + 2 * H)}.` });
  assert.deepEqual(pauseSummary({ claude: under, config: qg(), nowMs: NOW }),
    { claude: "Claude agents pause at 97 % (7 day: 99 %). Nothing paused." });
  assert.deepEqual(pauseSummary({ ollama: ollamaOver, config: qg(), nowMs: NOW }),
    { ollama: `Ollama agents pause at 97 %. Now: paused until ${formatUntil(NOW + 10 * D)}.` });
  assert.deepEqual(pauseSummary({ ollama: ollamaUnder, config: qg(), nowMs: NOW }),
    { ollama: "Ollama agents pause at 97 %. Nothing paused." });
  assert.deepEqual(pauseSummary({ claude: under, ollama: ollamaUnder, config: qg(), nowMs: NOW }),
    { claude: "Claude agents pause at 97 % (7 day: 99 %). Nothing paused.", ollama: "Ollama agents pause at 97 %. Nothing paused." });
  // guard off: the ONE short sentence per source (T7 shows it once)
  assert.deepEqual(pauseSummary({ claude: under, ollama: ollamaUnder, config: qg(false), nowMs: NOW }),
    { claude: "Pausing is off.", ollama: "Pausing is off." });
  assert.deepEqual(pauseSummary({ claude: under, config: qg(true, 90), nowMs: NOW }),
    { claude: "Claude agents pause at 90 % (7 day: 99 %). Nothing paused." });
});

// --- source tests -----------------------------------------------------------------------------------

const CAP_NUMBERS_IMPORT = 'import { CAP_MS, WINDOW_MS } from "./quotaguard.ts";';

test("source: quotaguard.ts imports only types from usage.ts; usage.ts's ONE value line is quotaguard's numbers; no node:, process, Date.now or Intl", () => {
  const qgSrc = readFileSync(new URL("./quotaguard.ts", import.meta.url), "utf8");
  const usageSrc = readFileSync(new URL("./usage.ts", import.meta.url), "utf8");
  for (const [name, src] of [["quotaguard.ts", qgSrc], ["usage.ts", usageSrc]] as const) {
    assert.equal(/node:/.test(src), false, `${name}: no node: import`);
    const valueImports = [...src.matchAll(/^[ \t]*import[ \t]+(?!type\b)[^\n]*/gm)].map((m) => m[0].trim());
    if (name === "usage.ts") {
      assert.deepEqual(valueImports, [CAP_NUMBERS_IMPORT], "usage.ts: exactly quotaguard's numbers, nothing else");
    } else {
      assert.equal(valueImports.length, 0, `${name}: a value import is banned in src/shared`);
    }
    for (const m of src.matchAll(/\bimport\b[^\n]*/g)) {
      if (m[0].trim() === CAP_NUMBERS_IMPORT) continue;
      assert.match(m[0], /^import type\b|^import type$/, `${name}: whole-line import type only: ${m[0]}`);
    }
  }
  assert.equal(/process/.test(qgSrc), false, "no process");
  assert.equal(/Date\.now/.test(qgSrc), false, "no Date.now");
  assert.equal(/Intl/.test(qgSrc), false, "no Intl");
});

test("source: no status, overageStatus or model id is ever interpolated into a label", () => {
  const qgSrc = readFileSync(new URL("./quotaguard.ts", import.meta.url), "utf8");
  for (const m of qgSrc.matchAll(/\$\{([^}]*)\}/g)) {
    assert.equal(/status|model/i.test(m[1]), false, `interpolation must not read status or model: \${${m[1]}}`);
  }
});

// --- radius failover (lc42 T1): decideRoute, radiusOver, radiusNear, the setting ----------------
// NOW / M / H / D / s / claudeFile / creditsFile / qg come from the decideWait tables above.
// The route helper pins every input a row does not name (failover "return", guard 97 %).

const radiusFile = (o: {
  checkedAt?: number; periodEnd?: number; allowance?: number; used?: number; overflow?: boolean; available?: number; tierModels?: readonly string[];
} = {}): RadiusFile => ({
  checkedAt: o.checkedAt ?? NOW, periodEnd: o.periodEnd ?? NOW + 20 * D,
  allowance: o.allowance ?? 114, used: o.used ?? 0, overflow: o.overflow ?? false,
  available: o.available ?? 0, tierModels: o.tierModels ?? ["claude-opus-5-5", "claude-sonnet-5-5", "glm-5.3", "glm-5.3-flash"],
});

const route = (over: Partial<RouteInput>): Route => decideRoute({
  provider: "claude-bridge", modelId: "claude-opus-5-5", turnIndex: 0, nowMs: NOW,
  config: qg(), failover: "return", primaryTwins: [], radiusTwin: false, ...over,
});
const asWait = (r: Route): Extract<Route, { kind: "wait" }> => { assert.equal(r.kind, "wait", `expected a wait, got ${JSON.stringify(r)}`); return r; };
const asSwitch = (r: Route): Extract<Route, { kind: "switch" }> => { assert.equal(r.kind, "switch", `expected a switch, got ${JSON.stringify(r)}`); return r; };

const claudeOver5h = (): ClaudeFile => claudeFile({ updatedAt: s(0), w5h: { utilization: 0.99, resetsAt: s(2 * H) } });
const claudeRoom5h = (u = 0.5): ClaudeFile => claudeFile({ updatedAt: s(0), w5h: { utilization: u, resetsAt: s(2 * H) } });
const ollamaOver = (): OllamaFile => creditsFile({ balanceUsd: 0, allowanceUsd: 20 });
const ollamaRoom = (): OllamaFile => creditsFile({ balanceUsd: 30, allowanceUsd: 20 });

test("radiusOver: at 97 % of 114 the 5 USD floor wins (over at used >= 109); overflow with money is not over; an uncovered model is over", () => {
  const f = radiusFile();
  assert.deepEqual(radiusOver(f, "glm-5.3", 97, NOW), { over: false, endMs: f.periodEnd }, "used 0: room");
  assert.equal(radiusOver(radiusFile({ used: 108 }), "glm-5.3", 97, NOW)!.over, false, "114 - 108 = 6 > max(5, 114 * 3 % = 3.42)");
  assert.equal(radiusOver(radiusFile({ used: 109 }), "glm-5.3", 97, NOW)!.over, true, "114 - 109 = 5 <= the floor: over");
  assert.equal(radiusOver(radiusFile({ used: 109.01 }), "glm-5.3", 97, NOW)!.over, true);
  // the overflow escape: plan_overflow_enabled with pay-as-you-go money means not over
  assert.equal(radiusOver(radiusFile({ used: 114, overflow: true, available: 1 }), "glm-5.3", 97, NOW)!.over, false, "the balance covers it");
  assert.equal(radiusOver(radiusFile({ used: 114, overflow: true, available: 0.05 }), "glm-5.3", 97, NOW)!.over, true, "0.05 <= the 0.05 floor: no escape");
  // a model the seat's tier does not cover: over while there is no escape
  assert.equal(radiusOver(radiusFile({ used: 0 }), "gpt-9", 97, NOW)!.over, true, "not in tierModels and overflow off");
  assert.equal(radiusOver(radiusFile({ used: 0, overflow: true, available: 1 }), "gpt-9", 97, NOW)!.over, false, "pay-as-you-go covers an uncovered model");
  // unknown: no file, stale, or planted in the future (T1: unknown is never room)
  assert.equal(radiusOver(undefined, "glm-5.3", 97, NOW), undefined);
  assert.equal(radiusOver(radiusFile({ checkedAt: NOW - 15 * M - 1 }), "glm-5.3", 97, NOW), undefined, "15 min + 1 s old: stale");
  assert.equal(radiusOver(radiusFile({ checkedAt: NOW - 15 * M }), "glm-5.3", 97, NOW), undefined, "exactly 15 min is the stale bound (the Ollama rule: age < 15 min)");
  assert.equal(radiusOver(radiusFile({ checkedAt: NOW - 14 * M }), "glm-5.3", 97, NOW)!.over, false, "14 min: fresh");
  assert.equal(radiusOver(radiusFile({ checkedAt: NOW + 5 * M }), "glm-5.3", 97, NOW)!.over, false, "+5 min of skew is fresh");
  assert.equal(radiusOver(radiusFile({ checkedAt: NOW + 5 * M + 1 }), "glm-5.3", 97, NOW), undefined, "beyond the skew");
  assert.equal(radiusOver(radiusFile({ used: 114 }), undefined as unknown as string, 97, NOW), undefined, "a hostile model id is unknown");
  // fix round P2: a non-finite percent is unknown, never a verdict
  assert.equal(radiusOver(radiusFile({ used: 114 }), "glm-5.3", Number.NaN, NOW), undefined, "a NaN percent is unknown");
  assert.equal(radiusOver(radiusFile({ used: 114 }), "glm-5.3", Number.POSITIVE_INFINITY, NOW), undefined, "an infinite percent is unknown");
  // fix round P1: a period end at or before now is unknown (the reading frees nothing)
  assert.equal(radiusOver(radiusFile({ periodEnd: NOW - 1 }), "glm-5.3", 97, NOW), undefined, "periodEnd in the past");
  assert.equal(radiusOver(radiusFile({ periodEnd: NOW }), "glm-5.3", 97, NOW), undefined, "periodEnd == now");
  assert.notEqual(radiusOver(radiusFile({ periodEnd: NOW + 1 }), "glm-5.3", 97, NOW), undefined, "periodEnd just ahead is a verdict");
});

test("radiusNear: within 10 points / 10 USD of over", () => {
  assert.equal(radiusNear(radiusFile({ allowance: 114, used: 99.18 }), 97), true, "114 * 13 % = 14.82: remaining <= it");
  assert.equal(radiusNear(radiusFile({ allowance: 114, used: 99 }), 97), false, "15 remaining > max(10, 14.82)");
  assert.equal(radiusNear(radiusFile({ allowance: 114, used: 99.2 }), 97), true, "14.8 remaining <= 14.82");
  assert.equal(radiusNear(radiusFile({ allowance: 5, used: 0 }), 97), true, "the 10 USD floor binds: 5 remaining <= 10");
  assert.equal(radiusNear(radiusFile({ allowance: 50, used: 40.5 }), 97), true, "9.5 remaining <= the floor 10");
  assert.equal(radiusNear(radiusFile({ allowance: 50, used: 39 }), 97), false, "11 remaining");
});

test("rule1: a primary over its limit switches to the radius twin at ANY turnIndex; stay has no date in the label", () => {
  for (const turnIndex of [0, 3]) {
    assert.deepEqual(route({ claude: claudeOver5h(), radius: radiusFile(), radiusTwin: true, turnIndex }), {
      kind: "switch", to: "radius", label: `Switched to Radius until ${formatUntil(NOW + 2 * H)} (guard 97 %)`,
    }, `turnIndex ${turnIndex}`);
  }
  assert.equal(asSwitch(route({ claude: claudeOver5h(), radius: radiusFile(), radiusTwin: true, failover: "stay" })).label,
    "Switched to Radius (guard 97 %)", "stay: no date, no return promise");
  // an Ollama primary switches the same way (its label end is the credits `until`)
  assert.deepEqual(route({ provider: "ollama-cloud", modelId: "glm-5.3", ollama: ollamaOver(), radius: radiusFile(), radiusTwin: true }), {
    kind: "switch", to: "radius", label: `Switched to Radius until ${formatUntil(NOW + 10 * D)} (guard 97 %)`,
  });
  // a primary under its limit just runs, whatever radius says
  assert.deepEqual(route({ claude: claudeRoom5h(), radius: radiusFile(), radiusTwin: true }), { kind: "run" });
});

test("rule2 + T1: no radius twin, radius over, or radius unknown/stale/period-spent: wait exactly as today", () => {
  const today = decideWait({ provider: "claude-bridge", nowMs: NOW, claude: claudeOver5h(), config: qg() })!;
  for (const radius of [undefined, radiusFile({ used: 114 }), radiusFile({ checkedAt: NOW - 16 * M }), radiusFile({ periodEnd: NOW - 1000 })]) {
    for (const radiusTwin of [false, true]) {
      assert.deepEqual(route({ claude: claudeOver5h(), radius, radiusTwin }), { kind: "wait", untilMs: today.untilMs, label: today.label },
        `radius ${radius === undefined ? "absent" : "present"}, twin ${radiusTwin}`);
    }
  }
  // fix round: the twin exists but the seat's tier does not cover the model (overflow off): radius over -> wait, never a switch
  assert.deepEqual(route({ claude: claudeOver5h(), radius: radiusFile({ tierModels: ["some-other-model"] }), radiusTwin: true }),
    { kind: "wait", untilMs: today.untilMs, label: today.label }, "radiusTwin true but the model is not covered: no room, wait");
});

test("rule3: on radius with a guard-set home, return mode", () => {
  const base = { provider: "radius" as const, modelId: "claude-opus-5-5", home: "claude-bridge" };
  // home has room + turn 0 -> back home; a later turn runs (the next prompt's turn 0 switches)
  assert.deepEqual(route({ ...base, claude: claudeRoom5h(), turnIndex: 0 }), { kind: "switch", to: "claude-bridge", label: "Back on Claude" });
  assert.deepEqual(route({ ...base, claude: claudeRoom5h(), turnIndex: 1 }), { kind: "run" }, "turnIndex 1 never switches home");
  // home over + radius over -> wait until the earlier end (home's 5h end is earlier than the radius period end)
  const w = asWait(route({ ...base, claude: claudeOver5h(), radius: radiusFile({ used: 114 }) }));
  assert.equal(w.untilMs, NOW + 2 * H);
  assert.equal(w.label, `Waiting for Claude and Radius quota until ${formatUntil(NOW + 2 * H)} (guard 97 %)`);
  // the radius period end is the earlier one (a Claude end can never lie further than 8 days ahead)
  const w2 = asWait(route({ ...base, claude: claudeFile({ updatedAt: s(0), w7d: { utilization: 0.995, resetsAt: s(3 * D) } }), radius: radiusFile({ used: 114, periodEnd: NOW + 2 * D }) }));
  assert.equal(w2.untilMs, NOW + 2 * D);
  // home over + radius has room -> run
  assert.deepEqual(route({ ...base, claude: claudeOver5h(), radius: radiusFile() }), { kind: "run" });
  // home unknown -> run (stay on radius), even while radius is over
  assert.deepEqual(route({ ...base, radius: radiusFile() }), { kind: "run" });
  assert.deepEqual(route({ ...base, radius: radiusFile({ used: 114 }) }), { kind: "run" }, "an unknown home never counts as room");
  // a radius reading that is unreadable (stale) keeps the session running too
  assert.deepEqual(route({ ...base, claude: claudeOver5h(), radius: radiusFile({ used: 114, checkedAt: NOW - 16 * M }) }), { kind: "run" });
});

test("rule4: on radius with home, stay mode", () => {
  const base = { provider: "radius" as const, modelId: "glm-5.3", home: "ollama-cloud", failover: "stay" as const };
  // radius has room or is unknown -> run (stay never switches home while radius has room)
  assert.deepEqual(route({ ...base, radius: radiusFile() }), { kind: "run" });
  assert.deepEqual(route({ ...base }), { kind: "run" }, "an unreadable radius keeps running");
  // radius over: home room + turn 0 -> home; turn > 0 -> run
  const over = radiusFile({ used: 114 });
  assert.deepEqual(route({ ...base, radius: over, ollama: ollamaRoom(), turnIndex: 0 }), { kind: "switch", to: "ollama-cloud", label: "Back on Ollama" });
  assert.deepEqual(route({ ...base, radius: over, ollama: ollamaRoom(), turnIndex: 2 }), { kind: "run" }, "turnIndex 1 never switches home");
  // radius over + home over -> wait until the earlier end of the two
  const w = asWait(route({ ...base, radius: over, ollama: ollamaOver() }));
  assert.equal(w.untilMs, Math.min(NOW + 10 * D, over.periodEnd), "the credits `until` is the earlier end");
  assert.equal(w.label, `Waiting for Ollama and Radius quota until ${formatUntil(Math.min(NOW + 10 * D, over.periodEnd))} (guard 97 %)`);
  // home unknown: the earlier end of the two, an unknown end counts as never -> the radius period end
  const w2 = asWait(route({ ...base, radius: over }));
  assert.equal(w2.untilMs, over.periodEnd);
});

test("rule5: on radius WITHOUT a home (hand-picked): only an exhausted radius escapes, at turn 0", () => {
  const base = { provider: "radius" as const, modelId: "claude-opus-5-5" };
  assert.deepEqual(route({ ...base }), { kind: "run" }, "radius unknown: keeps running");
  assert.deepEqual(route({ ...base, radius: radiusFile() }), { kind: "run" }, "radius has room: a hand-picked session is untouched");
  const over = radiusFile({ used: 114 });
  // the first primary twin with room, in PRIMARIES order
  assert.deepEqual(route({ ...base, radius: over, primaryTwins: ["claude-bridge"], claude: claudeRoom5h() }), { kind: "switch", to: "claude-bridge", label: "Back on Claude" });
  assert.deepEqual(route({ ...base, radius: over, primaryTwins: ["claude-bridge"], claude: claudeRoom5h(), turnIndex: 1 }), { kind: "run" }, "turn 1: the next prompt's turn 0 switches");
  assert.deepEqual(route({ ...base, radius: over, primaryTwins: ["ollama-cloud"], ollama: ollamaRoom() }), { kind: "switch", to: "ollama-cloud", label: "Back on Ollama" });
  assert.equal(asSwitch(route({ ...base, radius: over, primaryTwins: ["claude-bridge", "ollama-cloud"], claude: claudeOver5h(), ollama: ollamaRoom() })).to,
    "ollama-cloud", "claude is over: the first primary WITH room wins");
  // unknown never counts as room: no reading, no switch
  const w = asWait(route({ ...base, radius: over, primaryTwins: ["claude-bridge", "ollama-cloud"] }));
  assert.equal(w.untilMs, over.periodEnd, "none has room: wait until periodEnd");
  assert.equal(w.label, `Waiting for Radius quota until ${formatUntil(over.periodEnd)} (guard 97 %)`);
  const wStale = asWait(route({ ...base, radius: over, primaryTwins: ["ollama-cloud"], ollama: { ...ollamaOver(), checkedAt: NOW - 16 * M } }));
  assert.equal(wStale.untilMs, over.periodEnd, "a stale primary reading is no room either (wait, re-decided every slice)");
});

test("rule6: decideRoute is pure: the same input decides identically twice and is never mutated", () => {
  const input: RouteInput = {
    provider: "claude-bridge", modelId: "claude-opus-5-5", turnIndex: 0, nowMs: NOW,
    config: qg(), failover: "return", claude: claudeOver5h(), radius: radiusFile(), radiusTwin: true, primaryTwins: [],
  };
  const snap = JSON.parse(JSON.stringify(input));
  assert.deepEqual(decideRoute(input), decideRoute(input));
  assert.deepEqual(JSON.parse(JSON.stringify(input)), snap, "the input object is untouched");
});

test("rule7: hostile input never throws: an unreadable shape stays on the current model", () => {
  assert.deepEqual(route({ provider: 5 as unknown as string }), { kind: "run" }, "a non-string provider");
  assert.deepEqual(route({ provider: "__proto__", claude: claudeOver5h() }), { kind: "run" }, "an unknown provider runs (fail open)");
  // a hostile model id makes the radius reading unknown: rule 3 still sends a roomy home back at turn 0;
  // a failing setModel / a missing twin is the CALLER's stay-put (T4, spec rule 7)
  assert.deepEqual(route({ provider: "radius", modelId: {} as unknown as string, radius: radiusFile({ used: 114 }), home: "claude-bridge", claude: claudeRoom5h() }),
    { kind: "switch", to: "claude-bridge", label: "Back on Claude" });
  assert.doesNotThrow(() => {
    for (const odd of [Number.NaN, "0", null, -1, 1.5] as unknown[]) {
      route({ turnIndex: odd as number, claude: claudeOver5h(), radius: radiusFile(), radiusTwin: true }); // rule 1 switches at ANY index
      const r2 = route({ provider: "radius", home: "claude-bridge", claude: claudeRoom5h(), radius: radiusFile(), turnIndex: odd as number });
      assert.notEqual(r2.kind, "switch", "only turn 0 switches home; an odd turnIndex never does");
    }
  }, "an odd turnIndex never throws");
});

test("rule8: failover off is exactly today, and a radius session is not guarded", () => {
  const today = decideWait({ provider: "claude-bridge", nowMs: NOW, claude: claudeOver5h(), config: qg() })!;
  assert.deepEqual(route({ claude: claudeOver5h(), radius: radiusFile(), radiusTwin: true, failover: "off" }),
    { kind: "wait", untilMs: today.untilMs, label: today.label }, "no switch either way, the wait is today's");
  assert.deepEqual(route({ provider: "radius", radius: radiusFile({ used: 114 }), failover: "off" }), { kind: "run" }, "radius is unguarded");
  assert.deepEqual(route({ provider: "radius", radius: radiusFile({ used: 114 }), failover: "off", home: "claude-bridge", claude: claudeRoom5h() }),
    { kind: "run" }, "no switch home either");
  assert.deepEqual(route({ claude: claudeOver5h(), config: qg(false), radius: radiusFile(), radiusTwin: true }), { kind: "run" }, "the guard off overrides everything");
});

test("the home hysteresis: room only at percent - 2; the 7d window and a rejected status get none", () => {
  const base = { provider: "radius" as const, modelId: "claude-opus-5-5", home: "claude-bridge" };
  // home at percent - 1 (96 %): NOT room -> the session stays on radius
  assert.deepEqual(route({ ...base, claude: claudeRoom5h(0.96), radius: radiusFile(), turnIndex: 0 }), { kind: "run" }, "one point short of the guard is not room");
  // home at percent - 3 (94 %): room -> back home at turn 0
  assert.deepEqual(route({ ...base, claude: claudeRoom5h(0.94), turnIndex: 0 }), { kind: "switch", to: "claude-bridge", label: "Back on Claude" });
  // the 7d window keeps its 99 % at percent - 2: no hysteresis, home counts as over
  const seven = claudeFile({ updatedAt: s(0), w5h: { utilization: 0.5, resetsAt: s(2 * H) }, w7d: { utilization: 0.995, resetsAt: s(3 * D) } });
  assert.deepEqual(route({ ...base, claude: seven, radius: radiusFile(), turnIndex: 0 }), { kind: "run" }, "no room: stays on radius while radius has room");
  const w = asWait(route({ ...base, claude: seven, radius: radiusFile({ used: 114 }), turnIndex: 0 }));
  assert.equal(w.untilMs, Math.min(NOW + 3 * D, radiusFile({ used: 114 }).periodEnd), "the 7d end governs the earlier-end wait");
  // a rejected status gets no hysteresis either: never room while it stands
  const rejected = claudeFile({ updatedAt: s(0), status: "rejected", overageStatus: "rejected", statusResetsAt: s(2 * H), w5h: { utilization: 0.1, resetsAt: s(2 * H) } });
  assert.deepEqual(route({ ...base, claude: rejected, radius: radiusFile(), turnIndex: 0 }), { kind: "run" });
});

test("fix round: with radius OVER, home counts as room at the plain percent (the hysteresis gap); PRIMARIES order wins over the caller's", () => {
  const base = { provider: "radius" as const, modelId: "claude-opus-5-5", home: "claude-bridge" };
  const over = radiusFile({ used: 114 });
  const gap = claudeRoom5h(0.96); // under the plain 97, over percent - 2 = 95: the hysteresis gap
  // return: switch home at turn 0, run at a later turn (the next prompt's turn 0)
  assert.deepEqual(route({ ...base, claude: gap, radius: over, turnIndex: 0 }), { kind: "switch", to: "claude-bridge", label: "Back on Claude" },
    "radius is over: no flip-flop is possible, the plain percent decides");
  assert.deepEqual(route({ ...base, claude: gap, radius: over, turnIndex: 1 }), { kind: "run" }, "turnIndex 1 never switches home");
  // stay: the same plain-percent room
  assert.deepEqual(route({ ...base, claude: gap, radius: over, turnIndex: 0, failover: "stay" }), { kind: "switch", to: "claude-bridge", label: "Back on Claude" });
  assert.deepEqual(route({ ...base, claude: gap, radius: over, turnIndex: 2, failover: "stay" }), { kind: "run" });
  // while radius HAS room the gap is not room (one-way hysteresis)
  assert.deepEqual(route({ ...base, claude: gap, radius: radiusFile(), turnIndex: 0 }), { kind: "run" }, "radius has room: percent - 2 binds");
  // rule 5 iterates PRIMARIES in fixed order, whatever order the caller passes
  assert.deepEqual(route({ provider: "radius", modelId: "claude-opus-5-5", radius: over, primaryTwins: ["ollama-cloud", "claude-bridge"], claude: claudeRoom5h(), ollama: ollamaRoom(), turnIndex: 0 }),
    { kind: "switch", to: "claude-bridge", label: "Back on Claude" }, "claude-bridge is first in PRIMARIES even when passed second");
});

test("an unknown provider runs; parseFailoverSetting reads quotaFailover, anything odd is return; FAILOVERS and PRIMARIES are pinned", () => {
  assert.equal(PROVIDERS.radius, "Radius");
  assert.deepEqual(route({ provider: "openai", claude: claudeOver5h(), radius: radiusFile(), radiusTwin: true }), { kind: "run" });
  assert.equal(parseFailoverSetting('{"quotaFailover":"stay"}'), "stay");
  assert.equal(parseFailoverSetting('{"quotaFailover":"off"}'), "off");
  assert.equal(parseFailoverSetting('{"quotaFailover":"return"}'), "return");
  for (const odd of [
    "{}", '{"other":1}', '{"quotaFailover":"STAY"}', '{"quotaFailover":""}', '{"quotaFailover":1}', '{"quotaFailover":null}',
    '{"quotaFailover":{}}', '{"quotaFailover":["stay"]}', '{"quotaFailover":"return","x":1}', "[]", "null", '"x"', "garbage", '{"quotaFailover"',
  ]) {
    assert.equal(parseFailoverSetting(odd), "return", `odd: ${odd}`);
  }
  assert.deepEqual(FAILOVERS, ["off", "return", "stay"]);
  assert.deepEqual(PRIMARIES, ["claude-bridge", "ollama-cloud"]);
});

test("pauseSummary gains a radius line with the failover mode", () => {
  const r = radiusFile({ used: 3.5, allowance: 114, periodEnd: NOW + 20 * D });
  assert.deepEqual(pauseSummary({ radius: r, config: qg(), failover: "stay", nowMs: NOW }),
    { radius: `Radius: 3.5 of 114 USD, resets ${formatUntil(NOW + 20 * D)}. Failover: stay.` });
  assert.deepEqual(pauseSummary({ claude: claudeRoom5h(), radius: r, config: qg(), nowMs: NOW }),
    { claude: `Claude agents pause at 97 % (7 day: 99 %). Nothing paused.`, radius: `Radius: 3.5 of 114 USD, resets ${formatUntil(NOW + 20 * D)}. Failover: return.` },
    "no failover given: the default reads return");
  assert.deepEqual(pauseSummary({ radius: r, config: qg(false), failover: "off", nowMs: NOW }),
    { radius: `Radius: 3.5 of 114 USD, resets ${formatUntil(NOW + 20 * D)}. Failover: off.` }, "the radius line shows even while pausing is off");
});
