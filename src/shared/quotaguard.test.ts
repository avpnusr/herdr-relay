// Quota guard (T1b): the decideWait table, the setting validator and the fixed texts.
// NOW is pinned: every row is deterministic; local-time formatting is asserted through
// formatUntil itself (constructed from a local Date) so the rows hold in any zone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CAP_MS, DEFAULT_QUOTA_GUARD, PROVIDERS, QG_PERCENTS, WINDOW_MS, decideWait, formatUntil,
  ollamaNear, parseGuardSettings, pauseSummary, validQuotaGuard,
} from "./quotaguard.ts";
import type { ClaudeFile, OllamaFile } from "./usage.ts";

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

test("QG_PERCENTS and DEFAULT_QUOTA_GUARD are the pinned values, PROVIDERS maps the two providers", () => {
  assert.deepEqual(QG_PERCENTS, [90, 95, 97, 99]);
  assert.deepEqual(DEFAULT_QUOTA_GUARD, { on: true, percent: 97 });
  assert.equal(Object.isFrozen(DEFAULT_QUOTA_GUARD), true);
  assert.deepEqual(PROVIDERS, { "claude-bridge": "Claude", "ollama-cloud": "Ollama" });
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
