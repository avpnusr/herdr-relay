import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeUsage, OllamaUsage, Usage } from "../shared/usage.ts";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";
import type { UsageWindow } from "../shared/push.ts";
import { createBudget } from "./notify.ts";
import { createUsageAlerts, readingsOf, USAGE_ALERT_PCT, USAGE_CAP_PER_HOUR, USAGE_REARM_MS, USAGE_STALE_MS } from "./usagealert.ts";

const NOW = 1_800_000_000_000; // ms
const H = 3600_000;
const claude = (w: { "5h"?: { utilization: number; resetsAt?: number }; "7d"?: { utilization: number; resetsAt?: number } }, o: { state?: "ok" | "stale"; updatedAt?: number } = {}): ClaudeUsage =>
  ({ state: o.state ?? "ok", updatedAt: o.updatedAt ?? NOW / 1000, windows: w });
const none: Usage = { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } };
const usage = (c: ClaudeUsage = { state: "unconfigured" }, ollama: OllamaUsage = { state: "unconfigured" }): Usage => ({ claude: c, ollama });
const credits = (o: Partial<{ balanceUsd: number; allowanceUsd: number; until: string; checkedAt: number }> = {}): OllamaUsage =>
  ({ state: "ok", plan: "credits", checkedAt: o.checkedAt ?? NOW, balanceUsd: o.balanceUsd ?? 5, allowanceUsd: o.allowanceUsd ?? 100, purchasedUsd: 0, from: "2026-01-01T00:00:00Z", until: o.until ?? new Date(NOW + 5 * H).toISOString() });
const legacy = (session: number, weekly: number, o: { checkedAt?: number; sReset?: string; wReset?: string } = {}): OllamaUsage =>
  ({ state: "ok", plan: "legacy", checkedAt: o.checkedAt ?? NOW, purchasedUsd: 0, session: { remainingPercent: session, resetsAt: o.sReset ?? new Date(NOW + H).toISOString() }, weekly: { remainingPercent: weekly, resetsAt: o.wReset ?? new Date(NOW + 24 * H).toISOString() } });
const FUTURE_S = (NOW + 5 * H) / 1000; // epoch seconds

// ---- readingsOf ----------------------------------------------------------------------------------------------------------------

test("readingsOf: Claude fractions become rounded integer percents", () => {
  const r = (u: number) => readingsOf(usage(claude({ "5h": { utilization: u, resetsAt: FUTURE_S } })), NOW);
  assert.deepEqual(r(0.35), [{ window: "claude5h", pct: 35, resetsAtMs: FUTURE_S * 1000 }]);
  assert.equal(r(0.899)[0].pct, 90);
  assert.equal(r(0.894)[0].pct, 89);
  assert.equal(r(3)[0].pct, 100, "clamped high");
  assert.equal(r(-1)[0].pct, 0, "clamped low");
  assert.deepEqual(r(NaN), []);
  assert.deepEqual(r(Infinity), []);
  const both = readingsOf(usage(claude({ "5h": { utilization: 0.1, resetsAt: FUTURE_S }, "7d": { utilization: 0.2, resetsAt: FUTURE_S } })), NOW);
  assert.deepEqual(both.map((x) => [x.window, x.pct]), [["claude5h", 10], ["claude7d", 20]]);
});

test("readingsOf: Claude needs resetsAt in the future, an ok state and a fresh file", () => {
  const w = (resetsAt: number | undefined) => ({ "5h": { utilization: 0.95, ...(resetsAt === undefined ? {} : { resetsAt }) } });
  assert.deepEqual(readingsOf(usage(claude(w(undefined))), NOW), [], "no resetsAt: no alert");
  assert.deepEqual(readingsOf(usage(claude(w((NOW - 1000) / 1000))), NOW), [], "already reset");
  assert.deepEqual(readingsOf(usage(claude(w(NOW / 1000))), NOW), [], "resetsAt exactly now");
  assert.equal(readingsOf(usage(claude(w((NOW + 1000) / 1000))), NOW).length, 1);
  assert.deepEqual(readingsOf(usage(claude(w(FUTURE_S), { state: "stale" })), NOW), []);
  assert.deepEqual(readingsOf(usage({ state: "unconfigured" }), NOW), []);
  assert.equal(readingsOf(usage(claude(w(FUTURE_S), { updatedAt: (NOW - USAGE_STALE_MS) / 1000 })), NOW).length, 1, "exactly 6 h old is kept");
  assert.deepEqual(readingsOf(usage(claude(w(FUTURE_S), { updatedAt: (NOW - USAGE_STALE_MS) / 1000 - 1 })), NOW), [], "6 h + 1 s is stale");
});

test("readingsOf: Ollama legacy uses remainingPercent, credits the share used", () => {
  const r = readingsOf(usage(undefined, legacy(8, 40)), NOW);
  assert.deepEqual(r.map((x) => [x.window, x.pct]), [["ollamaSession", 92], ["ollamaWeek", 60]]);
  assert.equal(r[0].resetsAtMs, NOW + H);
  assert.equal(readingsOf(usage(undefined, credits({ balanceUsd: 5, allowanceUsd: 100 })), NOW)[0].pct, 95);
  assert.deepEqual(readingsOf(usage(undefined, credits({ allowanceUsd: 0 })), NOW), [], "allowance 0 skipped");
  assert.equal(readingsOf(usage(undefined, credits({ balanceUsd: 150, allowanceUsd: 100 })), NOW)[0].pct, 0, "balance above allowance");
  assert.equal(readingsOf(usage(undefined, credits({ balanceUsd: -20, allowanceUsd: 100 })), NOW)[0].pct, 100, "negative balance");
  assert.equal(readingsOf(usage(undefined, credits()), NOW)[0].window, "ollamaCredits");
});

test("readingsOf: stale Ollama, other states and bad dates skip only what they must", () => {
  assert.deepEqual(readingsOf(usage(undefined, credits({ checkedAt: NOW - USAGE_STALE_MS - 1 })), NOW), []);
  assert.equal(readingsOf(usage(undefined, credits({ checkedAt: NOW - USAGE_STALE_MS })), NOW).length, 1);
  for (const state of ["unavailable", "unauthorized", "rate_limited", "unconfigured"] as const) assert.deepEqual(readingsOf(usage(undefined, { state }), NOW), [], state);
  assert.deepEqual(readingsOf(usage(undefined, credits({ until: "not a date" })), NOW), [], "an unparsable until");
  const mixed = readingsOf(usage(undefined, legacy(5, 5, { sReset: "garbage" })), NOW);
  assert.deepEqual(mixed.map((x) => x.window), ["ollamaWeek"], "only the broken window is skipped");
  assert.deepEqual(readingsOf(usage(undefined, legacy(5, 5, { sReset: new Date(NOW - 1000).toISOString() })), NOW).map((x) => x.window), ["ollamaWeek"], "an already reset window is skipped");
  assert.deepEqual(readingsOf(usage(undefined, credits({ balanceUsd: NaN })), NOW), [], "a non-finite value");
});

// ---- the detector -------------------------------------------------------------------------------------------------------------------

interface Rig {
  clock: { t: number };
  delivered: [UsageWindow, number][];
  audits: { event: string; fields: Record<string, string | number> }[];
  setUsage(u: Usage): void;
  setSettings(s: Settings): void;
  quiet: { v: "snoozed" | "quiet" | undefined };
  budgetOk: { v: boolean };
  listeners: { usage: number; settings: number };
  alerts: { close(): void };
  throwDeliver: { v: boolean };
  throwGet: { v: boolean };
}
function rig(u: Usage = none, on = true): Rig {
  let cur = u;
  let set: Settings = { ...DEFAULT_SETTINGS, usageAlert: { on } };
  const uCbs = new Set<(u: Usage) => void>();
  const sCbs = new Set<(s: Settings) => void>();
  const clock = { t: NOW };
  const delivered: [UsageWindow, number][] = [];
  const audits: Rig["audits"] = [];
  const quiet: Rig["quiet"] = { v: undefined };
  const budgetOk = { v: true };
  const throwDeliver = { v: false };
  const throwGet = { v: false };
  const budget = createBudget({ now: () => clock.t, max: 1000 });
  const alerts = createUsageAlerts({
    usage: { get: () => { if (throwGet.v) throw new Error("boom"); return cur; }, onChange: (cb) => { uCbs.add(cb); return () => void uCbs.delete(cb); } },
    settings: { get: () => set, onChange: (cb) => { sCbs.add(cb); return () => void sCbs.delete(cb); } },
    deliver: (w, p) => { if (throwDeliver.v) throw new Error("boom"); delivered.push([w, p]); },
    quietReason: () => quiet.v,
    budget: { take: () => budgetOk.v && budget.take() },
    now: () => clock.t,
    audit: (event, fields) => void audits.push({ event, fields }),
  });
  return {
    clock, delivered, audits, quiet, budgetOk, throwDeliver, throwGet, alerts,
    setUsage(next) { cur = next; for (const cb of [...uCbs]) cb(next); },
    setSettings(next) { set = next; for (const cb of [...sCbs]) cb(next); },
    listeners: { get usage() { return uCbs.size; }, get settings() { return sCbs.size; } },
  };
}
const c5 = (u: number, resetsAtS = FUTURE_S): Usage => usage(claude({ "5h": { utilization: u, resetsAt: resetsAtS } }));

test("constants", () => {
  assert.deepEqual([USAGE_ALERT_PCT, USAGE_STALE_MS, USAGE_REARM_MS, USAGE_CAP_PER_HOUR], [90, 6 * H, 10 * 60_000, 3]);
});

test("a crossing delivers once, also when checked again and again", () => {
  const r = rig();
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.96));
  assert.deepEqual(r.delivered, [["claude5h", 95]]);
  r.setUsage(c5(0.89));
  assert.deepEqual(r.delivered.length, 1);
});

test("exactly 90 % crosses, 89 % does not", () => {
  const r = rig();
  r.setUsage(c5(0.894));
  assert.deepEqual(r.delivered, []);
  r.setUsage(c5(0.9));
  assert.deepEqual(r.delivered, [["claude5h", 90]]);
});

test("the first check at creation sees a reading that is already above 90", () => {
  const r = rig(c5(0.93));
  assert.deepEqual(r.delivered, [["claude5h", 93]]);
});

test("flapping around 90 with the same resetsAt delivers once", () => {
  const r = rig();
  for (const u of [0.91, 0.89, 0.91, 0.88, 0.92]) r.setUsage(c5(u));
  assert.equal(r.delivered.length, 1);
});

test("a later resetsAt re-arms, an earlier or equal one does not", () => {
  const r = rig();
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.95, FUTURE_S - 3600));
  r.setUsage(c5(0.95, FUTURE_S));
  assert.equal(r.delivered.length, 1, "an earlier or equal resetsAt");
  r.setUsage(c5(0.95, FUTURE_S + 30 * 60)); // +30 min: a later period still within the 6 h cap
  assert.equal(r.delivered.length, 2, "a later resetsAt is a new period");
  r.setUsage(c5(0.95, FUTURE_S + 30 * 60));
  assert.equal(r.delivered.length, 2);
});

test("resetsAt jitter never re-arms; exactly +10 minutes does", () => {
  const r = rig();
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.95, FUTURE_S + 3 * 60));
  r.setUsage(c5(0.95, FUTURE_S + 9 * 60 + 59));
  assert.equal(r.delivered.length, 1);
  r.setUsage(c5(0.95, FUTURE_S + 10 * 60));
  assert.equal(r.delivered.length, 2, "+10 min exactly");
});

test("jitter across a 10-minute rounding boundary does not re-arm (the comparison is raw)", () => {
  const r = rig();
  const base = FUTURE_S - (FUTURE_S % 600) + 599; // one second below a 10-minute boundary
  r.setUsage(c5(0.95, base));
  r.setUsage(c5(0.95, base + 2)); // now past the boundary
  r.setUsage(c5(0.95, base + 3));
  assert.equal(r.delivered.length, 1);
});

test("a new period is a new alert even when the percentage dipped below 90 in between", () => {
  const r = rig();
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.2, FUTURE_S + 30 * 60)); // the window reset: low again (within the cap)
  assert.equal(r.delivered.length, 1);
  r.setUsage(c5(0.92, FUTURE_S + 30 * 60));
  assert.equal(r.delivered.length, 2);
});

test("three windows crossing together deliver 3; a fourth within the hour is dropped (usage_cap) and all four are marked", () => {
  const at = (t: number): Usage => usage(
    claude({ "5h": { utilization: 0.95, resetsAt: FUTURE_S }, "7d": { utilization: 0.95, resetsAt: FUTURE_S } }, { updatedAt: t / 1000 }),
    legacy(5, 5, { checkedAt: t, sReset: new Date(NOW + 5 * H).toISOString(), wReset: new Date(NOW + 30 * H).toISOString() }),
  );
  const r = rig();
  r.setUsage(at(NOW));
  assert.deepEqual(r.delivered.map((x) => x[0]), ["claude5h", "claude7d", "ollamaSession"]);
  assert.equal(r.audits.filter((a) => a.event === "push_dropped" && a.fields.why === "usage_cap").length, 1);
  r.clock.t += 2 * H; // the cap window is over; the readings are still high and still marked
  r.setUsage(at(r.clock.t));
  assert.equal(r.delivered.length, 3, "the dropped fourth stays marked: nothing follows");
});

test("a snooze drops the alert, audits once and leaves the window marked", () => {
  const r = rig();
  r.quiet.v = "snoozed";
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.96));
  assert.deepEqual(r.delivered, []);
  assert.deepEqual(r.audits.filter((a) => a.event === "push_dropped"), [{ event: "push_dropped", fields: { why: "snoozed" } }]);
  r.quiet.v = undefined;
  r.setUsage(c5(0.97));
  assert.deepEqual(r.delivered, [], "after the snooze nothing follows for a still-high window");
});

test("quiet hours drop with why quiet; a quiet drop uses no cap slot", () => {
  const r = rig();
  r.quiet.v = "quiet";
  r.setUsage(usage(claude({ "5h": { utilization: 0.95, resetsAt: FUTURE_S }, "7d": { utilization: 0.95, resetsAt: FUTURE_S } }), legacy(5, 5)));
  assert.equal(r.audits.filter((a) => a.fields.why === "quiet").length, 1, "rate limited: one line per minute per why");
  r.quiet.v = undefined;
  r.setUsage(c5(0.95, FUTURE_S + 30 * 60)); // a new period (within the cap): all three cap slots are free
  assert.equal(r.delivered.length, 1);
});

test("a drop line repeats only after a minute", () => {
  const r = rig();
  r.quiet.v = "snoozed";
  r.setUsage(c5(0.95));
  r.clock.t += 61_000;
  r.setUsage(c5(0.95, FUTURE_S + 3600));
  assert.equal(r.audits.filter((a) => a.fields.why === "snoozed").length, 2);
});

test("the global budget refusing drops with why budget and marks the window", () => {
  const r = rig();
  r.budgetOk.v = false;
  r.setUsage(c5(0.95));
  assert.deepEqual(r.delivered, []);
  assert.equal(r.audits.filter((a) => a.fields.why === "budget").length, 1);
  r.budgetOk.v = true;
  r.setUsage(c5(0.95));
  assert.deepEqual(r.delivered, [], "marked: nothing follows");
});

test("switch off: no delivery and NO marking; turning it on delivers once, an unrelated settings change nothing more", () => {
  const r = rig(c5(0.95), false);
  r.setUsage(c5(0.95));
  assert.deepEqual(r.delivered, []);
  r.setSettings({ ...DEFAULT_SETTINGS, usageAlert: { on: true } });
  assert.deepEqual(r.delivered, [["claude5h", 95]]);
  r.setSettings({ ...DEFAULT_SETTINGS, usageAlert: { on: true }, palette: "graphite" });
  assert.equal(r.delivered.length, 1);
  r.setSettings({ ...DEFAULT_SETTINGS, usageAlert: { on: false } });
  r.setSettings({ ...DEFAULT_SETTINGS, usageAlert: { on: true } });
  assert.equal(r.delivered.length, 1, "off and on again: still marked");
});

test("at most one delivery per window per period across re-arms; a cap-dropped window stays marked", () => {
  // four windows in one usage value (claude 2 + legacy 2), a fresh period and a fresh hour each round:
  // each window delivers at most once per period, the 4th crossing of each round is usage_cap-dropped
  // and MARKED (nothing follows for it in that period) - the old 'map never exceeds 5' could not fail.
  const r = rig();
  const at = (now: number): Usage => usage(
    claude({ "5h": { utilization: 0.95, resetsAt: (now + 4 * H) / 1000 }, "7d": { utilization: 0.95, resetsAt: (now + 4 * H) / 1000 } }, { updatedAt: now / 1000 }),
    legacy(4, 4, { checkedAt: now, sReset: new Date(now + 3 * H).toISOString(), wReset: new Date(now + 6 * H).toISOString() }),
  );
  for (let p = 0; p < 6; p++) {
    const now = NOW + p * 2 * H; // a new hour (past the 3/hour cap) and fresh fixtures (never stale)
    r.clock.t = now;
    r.setUsage(at(now)); // a new period: all four cross again
    r.setUsage(at(now)); // the same period again: all marked, nothing more
  }
  const perWindow = new Map<UsageWindow, number>();
  for (const [w] of r.delivered) perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
  assert.equal(r.delivered.length, 18, "six rounds x 3 delivered (the 4th crossing of each round is cap-dropped)");
  assert.deepEqual([...perWindow.entries()].sort(), [["claude5h", 6], ["claude7d", 6], ["ollamaSession", 6]], "once per period per window");
  assert.ok(!perWindow.has("ollamaWeek"), "the weekly window (4th in reading order) was cap-dropped every round");
  assert.equal(r.audits.filter((a) => a.event === "push_dropped" && a.fields.why === "usage_cap").length, 6, "one cap drop per round");
  r.setUsage(at(NOW + 6 * 2 * H)); // a further same-period repeat of the last round: nothing
  assert.equal(r.delivered.length, 18, "marked windows never alert again in their period");
});

test("a throwing deliver or usage.get is swallowed, audited once a minute, and the next check works", () => {
  const r = rig();
  r.throwDeliver.v = true;
  r.setUsage(c5(0.95));
  r.setUsage(c5(0.95, FUTURE_S + 3600 * 3));
  assert.equal(r.audits.filter((a) => a.event === "usage_alert_failed").length, 1, "one line per minute");
  r.throwDeliver.v = false;
  r.throwGet.v = true;
  r.setSettings({ ...DEFAULT_SETTINGS, usageAlert: { on: true } });
  r.throwGet.v = false;
  r.setUsage(c5(0.95, FUTURE_S + 30 * 60));
  assert.equal(r.delivered.length, 1, "the next check works");
});

test("a hostile Usage value never throws out of the listener", () => {
  const r = rig();
  for (const bad of [null, undefined, {}, { claude: null, ollama: null }, { claude: { state: "ok", updatedAt: "x", windows: null }, ollama: { state: "ok" } }]) {
    assert.doesNotThrow(() => r.setUsage(bad as unknown as Usage));
  }
  assert.deepEqual(r.delivered, []);
});

test("close() unsubscribes both listeners", () => {
  const r = rig();
  assert.deepEqual([r.listeners.usage, r.listeners.settings], [1, 1]);
  r.alerts.close();
  assert.deepEqual([r.listeners.usage, r.listeners.settings], [0, 0]);
  r.setUsage(c5(0.95));
  assert.deepEqual(r.delivered, []);
});

test("a fresh instance (a restart) delivers again for a window still above 90 (documented)", () => {
  const a = rig(c5(0.95));
  const b = rig(c5(0.95));
  assert.equal(a.delivered.length + b.delivered.length, 2);
});

// --- a far-future resetsAt cannot pin the handled map (security review m2) -------------------------

test("a resetsAt beyond its window's cap is skipped: no alert, nothing marked; a real window still alerts", () => {
  const Y = 100 * 365 * 24 * H;
  const s = (ms: number) => (NOW + ms) / 1000;
  // per-window caps: claude5h 6 h, claude7d 8 d (the m2 numbers were one-size-fits-all)
  assert.deepEqual(readingsOf(usage(claude({ "5h": { utilization: 0.95, resetsAt: s(6 * H) } })), NOW), [{ window: "claude5h", pct: 95, resetsAtMs: NOW + 6 * H }], "claude5h at exactly 6 h is kept");
  assert.deepEqual(readingsOf(usage(claude({ "5h": { utilization: 0.95, resetsAt: s(6 * H + 1000) } })), NOW), [], "claude5h beyond 6 h skipped");
  assert.deepEqual(readingsOf(usage(claude({ "7d": { utilization: 0.95, resetsAt: s(8 * 24 * H) } })), NOW).map((x) => x.window), ["claude7d"], "claude7d at exactly 8 d is kept");
  assert.deepEqual(readingsOf(usage(claude({ "7d": { utilization: 0.95, resetsAt: s(8 * 24 * H + 1000) } })), NOW), [], "claude7d beyond 8 d skipped");
  // Ollama: the session window is hours-scale, the week 8 d, the credits period a month
  const leg = (aheadMs: number): OllamaUsage => legacy(5, 5, { sReset: new Date(NOW + aheadMs).toISOString(), wReset: new Date(NOW + 30 * H).toISOString() });
  assert.equal(readingsOf(usage(undefined, leg(6 * H)), NOW).length, 2, "session at exactly 6 h kept (plus the week)");
  assert.equal(readingsOf(usage(undefined, leg(6 * H + 1000)), NOW).length, 1, "session beyond 6 h skipped");
  assert.equal(readingsOf(usage(undefined, legacy(5, 5, { sReset: new Date(NOW + 3 * H).toISOString(), wReset: new Date(NOW + 8 * 24 * H).toISOString() })), NOW).length, 2, "week at exactly 8 d kept");
  assert.equal(readingsOf(usage(undefined, legacy(5, 5, { sReset: new Date(NOW + 3 * H).toISOString(), wReset: new Date(NOW + 8 * 24 * H + 1000).toISOString() })), NOW).length, 1, "week beyond 8 d skipped");
  // credits: the MONTHLY period end may be up to 32 days ahead (25 d must alert, 33 d is hostile)
  const cred = (aheadMs: number): OllamaUsage => credits({ balanceUsd: 1, until: new Date(NOW + aheadMs).toISOString() });
  assert.equal(readingsOf(usage(undefined, cred(25 * 24 * H)), NOW)[0].window, "ollamaCredits", "25 d ahead is a real monthly period");
  assert.deepEqual(readingsOf(usage(undefined, cred(33 * 24 * H)), NOW), [], "33 d ahead skipped");
  // through the detector: a hostile reading marks nothing, the real one alerts exactly once
  const r = rig();
  r.setUsage(c5(0.95, s(Y)));
  assert.deepEqual(r.delivered, [], "no alert from the hostile reading");
  r.setUsage(c5(0.95)); // a real now+4h window (FUTURE_S)
  assert.deepEqual(r.delivered, [["claude5h", 95]], "the real window alerts exactly once");
  r.setUsage(c5(0.96));
  assert.deepEqual(r.delivered, [["claude5h", 95]], "and it is marked from then on");
  // credits through the detector: 25 d alerts once
  const r2 = rig();
  r2.setUsage(usage(undefined, cred(25 * 24 * H)));
  assert.deepEqual(r2.delivered, [["ollamaCredits", 99]], "25 d credits alert once (balance 1 of 100)");
});
