// lc52 T2: the three adapters (claude, ollama, radius) -> Meter. The cases of usageformat.test.ts moved onto meterChip/meterRows of metersOf(); the output of the retired legacy
// chip/row functions is frozen in meteradapters.golden.json (see meteradapters.golden.test.ts). Ollama differs by design: tick and pace (the dates below are chosen so that the old literal still holds, or says what is new).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeUsage, OllamaUsage, RadiusPollState, RadiusUsage, Usage } from "../../src/shared/usage.ts";
import { metersOf } from "./meteradapters.ts";
import { meterChip, meterRows } from "./meters.ts";
import {
  claudeStatusText, formatAsOf, localTime, ollamaStatusText, paceSentenceOf, radiusStatusText, RESET_NOTE,
} from "./usageformat.ts";
import { UNKNOWN_USAGE } from "./store.ts";

const NOW = 1_800_000_000_000; // ms
const H = 3_600_000;
const D = 86_400_000;
const R = NOW / 1000; // resetsAt in seconds
const sec = (msAgo: number) => (NOW - msAgo) / 1000;
const iso = (ms: number) => new Date(ms).toISOString();

const claude = (w5?: number, w7?: number, o: Partial<{ state: "ok" | "stale"; updatedAt: number; status: string }> = {}): ClaudeUsage => ({
  state: o.state ?? "ok", updatedAt: o.updatedAt ?? sec(60_000), ...(o.status ? { status: o.status } : {}),
  windows: { ...(w5 !== undefined ? { "5h": { utilization: w5, resetsAt: R + 3600 } } : {}), ...(w7 !== undefined ? { "7d": { utilization: w7, resetsAt: R + 86_400 } } : {}) },
});
const two = (w5: { utilization: number; resetsAt?: number } | undefined, w7?: { utilization: number; resetsAt?: number }, state: "ok" | "stale" = "ok"): ClaudeUsage =>
  ({ state, updatedAt: R - 3600, windows: { ...(w5 ? { "5h": w5 } : {}), ...(w7 ? { "7d": w7 } : {}) } });
const claudeAt = (util: number, resetInSec: number, state: "ok" | "stale" = "ok"): ClaudeUsage => ({ state, updatedAt: R - 60, windows: { "5h": { utilization: util, resetsAt: R + resetInSec } } });

// Ollama fixtures: past dates (before NOW) like the legacy tests = no tick; `*Future` ones have a real window.
const credits = (balance: number, allowance: number, o: Partial<{ from: string; until: string; purchasedUsd: number }> = {}): OllamaUsage =>
  ({ state: "ok", plan: "credits", checkedAt: NOW, balanceUsd: balance, allowanceUsd: allowance, purchasedUsd: o.purchasedUsd ?? 0, from: o.from ?? "2026-12-01T00:00:00Z", until: o.until ?? "2026-12-31T00:00:00Z" });
const legacy = (session: number, weekly: number, o: Partial<{ sessionAt: string; weekAt: string }> = {}): OllamaUsage =>
  ({ state: "ok", plan: "legacy", checkedAt: NOW, purchasedUsd: 0, session: { remainingPercent: session, resetsAt: o.sessionAt ?? iso(NOW + 7_140_000) }, weekly: { remainingPercent: weekly, resetsAt: o.weekAt ?? "2026-12-08T00:00:00Z" } });
const rad = (o: Partial<{ state: "ok" | "stale"; checkedAt: number; used: number; allowance: number }> = {}): Extract<RadiusUsage, { checkedAt: number }> => ({
  state: o.state ?? "ok", checkedAt: o.checkedAt ?? NOW - 60_000, periodEnd: NOW + 5 * D, allowance: o.allowance ?? 100, used: o.used ?? 12.5, overflow: false, available: 0,
});

const usage = (o: Partial<Usage> = {}): Usage => ({ ...UNKNOWN_USAGE, ...o });
const claudeM = (c: ClaudeUsage, now = NOW) => metersOf(usage({ claude: c }), now)[0]!;
const ollamaM = (ol: OllamaUsage, now = NOW) => metersOf(usage({ ollama: ol }), now)[1]!;
const radiusM = (r: RadiusUsage | undefined, poll?: RadiusPollState, now = NOW) => metersOf(usage({ ...(r ? { radius: r } : {}), ...(poll ? { radiusPoll: { state: poll, checkedAt: NOW } } : {}) }), now)[2]!;
const cChip = (c: ClaudeUsage, now = NOW) => meterChip(claudeM(c, now), now);
const near26 = (t: number | undefined) => assert.ok(t !== undefined && Math.abs(t - 26 / 31) < 0.001, `tick ${t}`);
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("metersOf returns claude, ollama, radius in order, also all unconfigured", () => {
  const ms = metersOf(UNKNOWN_USAGE, NOW);
  assert.deepEqual(ms.map((m) => [m.id, m.state, m.title, m.providers, m.source]), [
    ["claude", "unconfigured", "Claude", ["claude-bridge"], "headers"], ["ollama", "unconfigured", "Ollama", ["ollama-cloud"], "api"], ["radius", "unconfigured", "Radius", ["radius"], "api"],
  ]);
  for (const m of ms) { assert.equal(meterChip(m, NOW), undefined, m.id); assert.deepEqual(meterRows(m, NOW), [], m.id); assert.deepEqual(m.windows, []); }
  assert.equal(ms[0]!.note, claudeStatusText({ state: "unconfigured" }, NOW));
  assert.equal(ms[1]!.note, ollamaStatusText({ state: "unconfigured" }));
  assert.equal(ms[2]!.note, radiusStatusText(undefined, undefined, NOW));
});

// ---------------------------------------------------------------- Claude

test("claude chip: the 5h window as label + bar value + whole percent, aria with the reset (literal of the legacy test)", () => {
  assert.deepEqual(cChip(claude(0.35, 0.18)), { label: "claude 5h", value: "35%", percent: 35, level: "ok", tick: 0.8, dim: false, aria: "Claude 5-hour limit 35 % used, resets in 1h 0m. 35% used, 80% of the window gone, projected 44% at the reset: on pace." });
  assert.equal(cChip(claude(0.424))?.value, "42%");
  assert.equal(cChip(claude(0.424))?.percent, 42.4);
});

test("claude chip: only the 5h window sets the level; 7d only as a fallback; clamped; NaN is no reading", () => {
  assert.equal(cChip(claude(0.1, 0.99))?.level, "ok");
  assert.equal(cChip(claude(0.8))?.level, "warn");
  assert.equal(cChip(claude(0.95))?.level, "crit");
  const only7 = cChip(claude(undefined, 0.3));
  assert.equal(only7?.label, "claude 7d");
  assert.equal(only7?.value, "30%");
  assert.equal(cChip(claude(1.7))?.percent, 100);
  assert.equal(cChip(claude(-0.2))?.percent, 0);
  assert.equal(cChip(claude(Number.NaN, 0.2))?.label, "claude 7d");
  assert.deepEqual(claudeM(claude(Number.NaN, 0.2)).windows.map((w) => w.id), ["7d"]);
});

test("claude chip: hidden while unconfigured or without a window; stale is dim with 'as of' (short in the pill, full in aria), no tick", () => {
  assert.equal(cChip({ state: "unconfigured" }), undefined);
  assert.equal(cChip({ state: "ok", updatedAt: sec(1000), windows: {} }), undefined);
  const c = cChip(claude(0.42, 0.18, { state: "stale", updatedAt: sec(12 * 60_000) }));
  assert.equal(c?.value, "42% · 12m");
  assert.equal(c?.dim, true);
  assert.match(c?.aria ?? "", /as of 12m$/);
  assert.equal(c?.tick, undefined);
});

test("claude chip: a tick at the elapsed share and a ▲ only when the limit would be hit before the reset", () => {
  const fast = cChip(claudeAt(0.42, 4 * 3600));
  near(fast?.tick, 0.2);
  assert.equal(fast?.value, "42% ▲");
  assert.match(fast?.aria ?? "", /Ahead of pace: 42% used after 20% of the window; at this rate the limit is reached in 1 h 23 min, 2 h 37 min before the reset\.$/);
  const ok = cChip(claudeAt(0.3, 3 * 3600));
  near(ok?.tick, 0.4);
  assert.equal(ok?.value, "30%");
  assert.match(ok?.aria ?? "", /projected 75% at the reset: on pace\.$/);
});

test("claude chip: no tick and no arrow while the verdict is undefined (too early, no reset time, stale)", () => {
  const early = cChip(claudeAt(0.1, 17_500));
  assert.deepEqual([early?.tick, early?.value], [undefined, "10%"]);
  assert.match(early?.aria ?? "", /Too early to judge the pace\.$/);
  const noReset = cChip({ state: "ok", updatedAt: R, windows: { "5h": { utilization: 0.9 } } });
  assert.deepEqual([noReset?.tick, noReset?.value, noReset?.aria], [undefined, "90%", "Claude 5-hour limit 90 % used"]);
  const stale = cChip(claudeAt(0.9, 4 * 3600, "stale"));
  assert.deepEqual([stale?.tick, stale?.value.includes("▲")], [undefined, false]);
});

test("claude chip: a window past its reset reads `0% · reset` (ok level, no arrow, no tick, the reset time in aria); one second before it the old value stays", () => {
  const before = cChip(two({ utilization: 0.9, resetsAt: R + 1 }));
  assert.equal(before?.value.startsWith("90%"), true);
  assert.equal(before?.level, "warn");
  for (const resetsAt of [R, R - 1, R - 3600, R - 86_400]) {
    const c = cChip(two({ utilization: 0.9, resetsAt }));
    assert.deepEqual(c, { label: "claude 5h", value: "0% · reset", percent: 0, level: "ok", dim: false, aria: `Claude 5-hour limit reset at ${localTime(resetsAt * 1000)}, new reading with the next request` }, String(resetsAt));
  }
  const staleReset = cChip(two({ utilization: 0.9, resetsAt: R - 3600 }, undefined, "stale"));
  assert.equal(staleReset?.value, "0% · reset");
  assert.equal(staleReset?.dim, true);
  assert.equal(cChip(two({ utilization: 0.9, resetsAt: R + 3600 }, undefined, "stale"))?.value, "90% · 1h");
});

test("claude: the 5h reset but the 7d did not -> the chip stays the 5h `0% · reset`, the 7d is a normal row; both reset -> two Reset rows", () => {
  const c = two({ utilization: 0.9, resetsAt: R - 60 }, { utilization: 0.6, resetsAt: R + 86_400 });
  assert.equal(cChip(c)?.label, "claude 5h");
  assert.equal(cChip(c)?.value, "0% · reset");
  assert.deepEqual(meterRows(claudeM(c), NOW).map((r) => [r.label, r.percent, r.text]), [["5-hour window", 0, "Reset"], ["7-day window", 60, "60% used"]]);
  assert.equal(cChip(two(undefined, { utilization: 0.6, resetsAt: R + 86_400 }))?.label, "claude 7d");
  const both = two({ utilization: 0.9, resetsAt: R - 60 }, { utilization: 0.8, resetsAt: R - 30 });
  assert.deepEqual(meterRows(claudeM(both), NOW).map((r) => [r.label, r.percent, r.text, r.pace]), [["5-hour window", 0, "Reset", RESET_NOTE], ["7-day window", 0, "Reset", RESET_NOTE]]);
  const mirror = two({ utilization: 0.5, resetsAt: R + 3600 }, { utilization: 0.8, resetsAt: R - 60 });
  assert.equal(cChip(mirror)?.value.startsWith("50%"), true);
  assert.deepEqual(meterRows(claudeM(mirror), NOW).map((r) => [r.label, r.percent, r.text]), [["5-hour window", 50, "50% used"], ["7-day window", 0, "Reset"]]);
});

test("claude rows: label, percent, level, reset countdown, raw value; none while unconfigured", () => {
  const rows = meterRows(claudeM(claude(0.42, 0.9)), NOW);
  assert.deepEqual(rows.map((r) => [r.label, r.percent, r.level, r.raw]), [["5-hour window", 42, "ok", "0.42"], ["7-day window", 90, "warn", "0.9"]]);
  assert.equal(rows[0]!.reset, "resets in 1h 0m");
  assert.equal(rows[0]!.resetAtMs, NOW + 3_600_000);
  assert.deepEqual(meterRows(claudeM({ state: "unconfigured" }), NOW), []);
  assert.deepEqual(meterRows(claudeM(two({ utilization: 0.9, resetsAt: R - 600 }, { utilization: 0.3, resetsAt: R + 4 * 86_400 })), NOW)[0], { label: "5-hour window", percent: 0, level: "ok", text: "Reset", pace: RESET_NOTE, reset: "reset", resetAtMs: (R - 600) * 1000 });
  assert.equal(meterRows(claudeM(two({ utilization: 0.9, resetsAt: R - 600 }, { utilization: 0.3, resetsAt: R + 4 * 86_400 })), NOW)[1]!.raw, "0.3");
});

test("claude rows carry the pace sentence and the tick of each window, except on a stale reading or without a reset time", () => {
  const c: ClaudeUsage = { state: "ok", updatedAt: R, windows: { "5h": { utilization: 0.42, resetsAt: R + 2 * 3600 }, "7d": { utilization: 0.1, resetsAt: R + 3.5 * 86_400 } } };
  assert.deepEqual(meterRows(claudeM(c), NOW).map((r) => r.pace), ["42% used, 60% of the window gone, projected 70% at the reset: on pace.", "10% used, 50% of the window gone, projected 20% at the reset: on pace."]);
  const t = meterRows(claudeM(c), NOW).map((r) => r.tick);
  near(t[0], 0.6);
  near(t[1], 0.5);
  assert.deepEqual(meterRows(claudeM({ ...c, state: "stale" }), NOW).map((r) => ["pace" in r, "tick" in r]), [[false, false], [false, false]]);
  assert.deepEqual(meterRows(claudeM({ state: "ok", updatedAt: R, windows: { "5h": { utilization: 0.1 } } }), NOW).map((r) => ["pace" in r, "tick" in r]), [[false, false]]);
});

test("claude: checkedAt in ms, lines 'as of' (with the status), note from the status text; windows carry the lengths", () => {
  const m = claudeM(claude(0.1, 0.2, { status: "allowed" }));
  assert.equal(m.checkedAt, (NOW - 60_000));
  assert.deepEqual(m.lines, ["as of 1m · allowed"]);
  assert.equal(m.note, undefined);
  assert.deepEqual(m.windows.map((w) => [w.id, w.label, w.windowSec, w.chipLabel]), [["5h", "5-hour window", 18_000, "claude 5h"], ["7d", "7-day window", 604_800, "claude 7d"]]);
  assert.deepEqual(claudeM(claude(0.1)).lines, ["as of 1m"]);
  const stale = claudeM(claude(0.1, undefined, { state: "stale", updatedAt: sec(7 * H) }));
  assert.equal(stale.state, "stale");
  assert.equal(stale.lines, undefined);
  assert.equal(stale.note, claudeStatusText(claude(0.1, undefined, { state: "stale", updatedAt: sec(7 * H) }), NOW));
  assert.match(stale.note ?? "", /as of 7h/);
});

test("claudePoll is ignored: the same claude meter with and without it", () => {
  const c = claude(0.42, 0.9);
  const plain = metersOf(usage({ claude: c }), NOW)[0];
  const polled = metersOf(usage({ claude: c, claudePoll: { state: "token_expired", checkedAt: NOW } }), NOW)[0];
  assert.deepEqual(polled, plain);
});

// ---------------------------------------------------------------- Ollama

test("ollama credits chip: bar = used share of the allowance, text = remaining dollars; amber from 80 %, red from 95 % (legacy literals, past dates: no tick)", () => {
  assert.deepEqual(meterChip(ollamaM(credits(72, 300)), NOW), { label: "ollama", value: "$72", percent: 76, level: "ok", dim: false, aria: "Ollama credits $72 of $300 left" });
  assert.equal(meterChip(ollamaM(credits(60, 300)), NOW)?.level, "warn");
  assert.equal(meterChip(ollamaM(credits(61, 300)), NOW)?.level, "ok");
  assert.equal(meterChip(ollamaM(credits(15, 300)), NOW)?.level, "crit");
  assert.equal(meterChip(ollamaM(credits(0, 300)), NOW)?.level, "crit");
  assert.equal(meterChip(ollamaM(credits(300, 0)), NOW)?.percent, 0);
  assert.equal(meterChip(ollamaM(credits(500, 300)), NOW)?.percent, 0);
});

test("ollama legacy chip: the session bar (used = 100 - remaining), the week does not count; the old literal plus the new tick and pace", () => {
  const c = meterChip(ollamaM(legacy(65, 40)), NOW)!;
  assert.equal(c.label, "ollama");
  assert.equal(c.value, "35%");
  assert.equal(c.percent, 35);
  assert.equal(c.level, "ok");
  assert.equal(c.dim, false);
  assert.equal(c.aria, `Ollama session limit 35 % used, resets in 1h 59m. ${paceSentenceOf(0.35, (NOW + 7_140_000) / 1000, 18_000, NOW)}`);
  near(c.tick, 1 - 7140 / 18_000);
  assert.equal(meterChip(ollamaM(legacy(20, 90)), NOW)?.level, "warn");
  assert.equal(meterChip(ollamaM(legacy(5, 90)), NOW)?.level, "crit");
  assert.equal(meterChip(ollamaM(legacy(75, 1)), NOW)?.level, "ok");
  assert.equal(meterChip(ollamaM(legacy(120, -4)), NOW)?.percent, 0, "NaN-safe clamp: 100 - clamp(remaining), then 0..100");
  assert.equal(meterChip(ollamaM(legacy(Number.NaN, 40)), NOW)?.percent, 100, "100 - clampPct(NaN): the legacy chip says a NaN remaining is all used");
});

test("ollama chip: hidden while unconfigured; the error states keep the short text pill and a level", () => {
  assert.equal(meterChip(ollamaM({ state: "unconfigured" }), NOW), undefined);
  assert.deepEqual(meterChip(ollamaM({ state: "unauthorized" }), NOW), { label: "ollama key rejected", value: "", level: "crit", dim: false, aria: "ollama key rejected" });
  assert.deepEqual(meterChip(ollamaM({ state: "rate_limited" }), NOW), { label: "ollama busy", value: "", level: "warn", dim: true, aria: "ollama busy" });
  assert.deepEqual(meterChip(ollamaM({ state: "unavailable" }), NOW), { label: "ollama unavailable", value: "", level: "warn", dim: true, aria: "ollama unavailable" });
  assert.deepEqual(ollamaM({ state: "unavailable" }).windows, []);
});

test("ollama rows: used percent bars with a text (legacy literals)", () => {
  assert.deepEqual(meterRows(ollamaM(credits(72, 300)), NOW).map((r) => [r.label, r.percent, r.level, r.text]), [["Included credits", 76, "ok", "$72 of $300 left"]]);
  assert.deepEqual(meterRows(ollamaM(legacy(75, 15)), NOW).map((r) => [r.label, r.percent, r.level, r.text]), [["Session", 25, "ok", "75% left"], ["Week", 85, "warn", "15% left"]]);
  assert.deepEqual(meterRows(ollamaM({ state: "unauthorized" }), NOW), []);
});

test("ollama legacy now has a tick and pace", () => {
  const m = ollamaM(legacy(65, 40, { sessionAt: iso(NOW + 2 * H), weekAt: iso(NOW + 3.5 * D) }));
  const c = meterChip(m, NOW)!;
  near(c.tick, 0.6);
  assert.ok(c.aria.endsWith(paceSentenceOf(0.35, (NOW + 2 * H) / 1000, 18_000, NOW)!), c.aria);
  const rows = meterRows(m, NOW);
  near(rows[0]!.tick, 0.6);
  near(rows[1]!.tick, 0.5);
  assert.equal(rows[0]!.pace, paceSentenceOf(0.35, (NOW + 2 * H) / 1000, 18_000, NOW));
  assert.equal(rows[1]!.pace, paceSentenceOf(0.6, (NOW + 3.5 * D) / 1000, 604_800, NOW));
  assert.deepEqual(m.windows.map((w) => [w.id, w.windowSec]), [["session", 18_000], ["week", 604_800]]);
});

test("ollama: no tick when the reset is farther than the window (other plan lengths), or the period has lapsed", () => {
  const far = ollamaM(legacy(65, 40, { sessionAt: iso(NOW + 6 * H), weekAt: iso(NOW + 8 * D) }));
  const c = meterChip(far, NOW)!;
  assert.ok(!("tick" in c) && !c.value.includes("▲"));
  assert.equal(c.aria, "Ollama session limit 35 % used, resets in 6h 0m");
  for (const r of meterRows(far, NOW)) assert.ok(!("tick" in r) && !("pace" in r), r.label);
  assert.deepEqual(far.windows.map((w) => "windowSec" in w), [false, false]);
  const lapsed = ollamaM(legacy(65, 40, { sessionAt: iso(NOW - H), weekAt: iso(NOW) }));
  assert.deepEqual(lapsed.windows.map((w) => "windowSec" in w), [false, false], "resetsAt <= checkedAt");
  assert.ok(!("tick" in meterChip(lapsed, NOW)!));
  assert.deepEqual(meterRows(ollamaM(legacy(65, 40, { sessionAt: "not a date", weekAt: "x" })), NOW).map((r) => [r.reset, "tick" in r]), [[undefined, false], [undefined, false]]);
  assert.equal(meterChip(ollamaM(legacy(65, 40, { sessionAt: "not a date" })), NOW)?.aria, "Ollama session limit 35 % used");
});

test("ollama: a reading that stays ok past its reset has no window length and no tick (the window is over)", () => {
  const stale = { ...legacy(65, 40, { sessionAt: iso(NOW - 60_000), weekAt: iso(NOW + 3.5 * D) }), checkedAt: NOW - H } as OllamaUsage; // checked 1 h ago, session reset 1 min ago
  const m = ollamaM(stale);
  assert.equal("windowSec" in m.windows[0]!, false);
  assert.equal("windowSec" in m.windows[1]!, true, "the week is still running");
  const c = meterChip(m, NOW)!;
  assert.ok(!("tick" in c) && !c.value.includes("▲"));
  assert.ok(!c.aria.includes("Limit reached") && !c.aria.includes("of the window"), c.aria);
  assert.ok(!("tick" in meterRows(m, NOW)[0]!) && !("pace" in meterRows(m, NOW)[0]!));
  const cr = ollamaM({ ...credits(72, 300, { from: iso(NOW - 4 * D), until: iso(NOW - 60_000) }), checkedAt: NOW - 2 * D } as OllamaUsage); // within one window of the check, but over now
  assert.equal("windowSec" in cr.windows[0]!, false);
  assert.ok(!("tick" in meterChip(cr, NOW)!));
});

test("ollama: the distance is measured from the reading, not from now (5.5 h after the check = too far, even if only 3.5 h away now)", () => {
  const m = ollamaM({ ...legacy(65, 40, { sessionAt: iso(NOW + 3.5 * H) }), checkedAt: NOW - 2 * H } as OllamaUsage);
  assert.equal("windowSec" in m.windows[0]!, false);
  assert.ok(!("tick" in meterChip(m, NOW)!));
});

test("ollama: a session reset at exactly checkedAt + 5 h keeps its window length; one millisecond more does not", () => {
  assert.equal(ollamaM(legacy(65, 40, { sessionAt: iso(NOW + 18_000_000) })).windows[0]!.windowSec, 18_000);
  assert.equal("windowSec" in ollamaM(legacy(65, 40, { sessionAt: iso(NOW + 18_000_001) })).windows[0]!, false);
});

test("ollama: a reset before the reading itself (a clock ahead) has no window length either", () => {
  const m = ollamaM({ ...legacy(65, 40, { sessionAt: iso(NOW + 30 * 60_000) }), checkedAt: NOW + H } as OllamaUsage);
  assert.equal("windowSec" in m.windows[0]!, false);
});

test("credits: tick from from/until", () => {
  const m = ollamaM(credits(72, 300, { from: iso(NOW - D), until: iso(NOW + 3 * D) }));
  const c = meterChip(m, NOW)!;
  near(c.tick, 0.25);
  assert.equal(c.value, "$72");
  assert.ok(!c.value.includes("▲"), "chipValue is set: no arrow");
  assert.ok(c.aria.startsWith("Ollama credits $72 of $300 left. "), c.aria);
  near(meterRows(m, NOW)[0]!.tick, 0.25);
  assert.equal(m.windows[0]!.windowSec, 4 * 86_400);
});

test("credits: until <= from -> no tick; unparsable dates -> no tick and no reset", () => {
  for (const [from, until] of [[iso(NOW + D), iso(NOW + 3 * D)], [iso(NOW + 3 * D), iso(NOW + D)], [iso(NOW + D), iso(NOW + D)]] as const) {
    const m = ollamaM(credits(72, 300, { from, until }));
    assert.ok(!("tick" in meterChip(m, NOW)!), `${from} ${until}`);
    assert.ok(!("tick" in meterRows(m, NOW)[0]!) && !("pace" in meterRows(m, NOW)[0]!));
  }
  const bad = ollamaM(credits(72, 300, { from: "x", until: "y" }));
  assert.equal(meterChip(bad, NOW)?.aria, "Ollama credits $72 of $300 left");
  assert.equal(meterRows(bad, NOW)[0]!.reset, undefined);
});

test("ollama: checkedAt, lines (purchased only above 0), note", () => {
  assert.equal(ollamaM(credits(1, 2)).checkedAt, NOW);
  assert.deepEqual(ollamaM(credits(1, 2)).lines, ["checked just now"]);
  assert.deepEqual(ollamaM(credits(1, 2, { purchasedUsd: 25 })).lines, ["checked just now · purchased $25"]);
  assert.equal(ollamaM(credits(1, 2)).note, undefined);
  assert.equal(ollamaM({ state: "unauthorized" }).note, "Ollama key rejected (401)");
  assert.equal(ollamaM({ state: "rate_limited", checkedAt: NOW }).checkedAt, NOW);
  assert.equal(ollamaM({ state: "unconfigured" }).lines, undefined);
});

// ---------------------------------------------------------------- Radius

test("radius chip: a fresh reading is a bar of the used share; over the allowance 100 % crit; no allowance 0; tick and pace from the fixed 31-day period", () => {
  const m = radiusM(rad({ used: 21.64, allowance: 114 }), "ok");
  const c = meterChip(m, NOW)!;
  assert.equal(c.label, "radius");
  assert.equal(c.value, "19%");
  assert.ok(Math.abs((c.percent as number) - 19.0) < 0.05);
  assert.equal(c.dim, false);
  assert.equal(m.windows[0]!.windowSec, 31 * 86_400, "the Radius period is always 31 days");
  near26(c.tick); // 5 d left: 26 of 31 days gone
  assert.equal(c.aria, "Radius plan credit $22 of $114 used, resets in 5d 0h. 19% used, 84% of the window gone, projected 23% at the reset: on pace.");
  assert.equal(meterRows(m, NOW)[0]!.pace, "19% used, 84% of the window gone, projected 23% at the reset: on pace.");
  near26(meterRows(m, NOW)[0]!.tick);
  const fast = meterChip(radiusM(rad({ used: 100, allowance: 114 }), "ok"), NOW)!; // 88 % used after 84 % of the period: the limit comes before the reset
  assert.equal(fast.value, "88% ▲");
  assert.ok(fast.aria.endsWith("Ahead of pace: 88% used after 84% of the window; at this rate the limit is reached in 3 d 15 h, 1 d 8 h before the reset."), fast.aria);
  assert.equal(meterChip(radiusM(rad({ used: 80 })), NOW)?.level, "warn", "the poll state is optional");
  for (const used of [100, 130]) { const x = meterChip(radiusM(rad({ used }), "ok"), NOW); assert.deepEqual([x?.percent, x?.value, x?.level], [100, "100% ▲", "crit"]); } // the limit is reached before the reset: the arrow, as for Claude
  assert.equal(meterChip(radiusM(rad({ allowance: 0, used: 3 }), "ok"), NOW)?.percent, 0);
});

test("radius rows: `used / allowance USD`, the reset and the used share; none while unconfigured or absent; stale marked", () => {
  const [row, ...rest] = meterRows(radiusM(rad({ used: 80 })), NOW);
  assert.equal(rest.length, 0);
  assert.deepEqual([row!.text, row!.percent, row!.level, row!.reset, row!.resetAtMs], ["80.00 / 100.00 USD", 80, "warn", "resets in 5d 0h", NOW + 5 * D]);
  near26(row!.tick);
  assert.equal(row!.pace, "80% used, 84% of the window gone, projected 95% at the reset: on pace.");
  assert.deepEqual(meterRows(radiusM({ state: "unconfigured" }), NOW), []);
  assert.deepEqual(meterRows(radiusM(undefined), NOW), []);
  assert.equal(meterRows(radiusM(rad({ allowance: 0, used: 3 })), NOW)[0]!.percent, 0);
  assert.equal(meterRows(radiusM(rad({ state: "stale" })), NOW)[0]!.text, "12.50 / 100.00 USD (stale)");
  assert.equal(meterRows(radiusM(rad({ checkedAt: NOW - 16 * 60_000 })), NOW)[0]!.text, "12.50 / 100.00 USD (stale)");
  assert.equal(meterRows(radiusM(rad({ checkedAt: NOW - 14 * 60_000 })), NOW)[0]!.text, "12.50 / 100.00 USD");
});

test("radius window length: exactly 31 days after the reading fits; one ms more, a lapsed period or a reset not ahead of now gets none (never an invented tick)", () => {
  const len = (r: ReturnType<typeof rad>) => radiusM(r, "ok").windows[0]!.windowSec;
  const at = (periodEnd: number, checkedAt = NOW - 60_000) => ({ ...rad({ checkedAt }), periodEnd });
  assert.equal(len(at(NOW - 60_000 + 31 * D)), 31 * 86_400);
  assert.equal(len(at(NOW - 60_000 + 31 * D + 1)), undefined, "the parser allows up to 32 days: a longer period has no known length");
  const longer = meterChip(radiusM(at(NOW - 60_000 + 31 * D + 1), "ok"), NOW)!;
  assert.ok(!("tick" in longer) && !longer.value.includes("▲"));
  assert.equal(len(at(NOW)), undefined, "periodEnd == now: over");
  assert.equal(len(at(NOW - 1)), undefined, "periodEnd before now");
  assert.equal(len(at(NOW - 60_000)), undefined, "periodEnd == checkedAt");
  assert.equal(len(at(NOW + 1)), 31 * 86_400, "one ms ahead of now: the last instant of the period");
  assert.ok(!("tick" in meterRows(radiusM(at(NOW - 1), "ok"), NOW)[0]!) && !("pace" in meterRows(radiusM(at(NOW - 1), "ok"), NOW)[0]!));
});

test("radius poll unauthorized: text chip, rows still drawn", () => {
  const m = radiusM(rad({ used: 40 }), "unauthorized");
  assert.equal(m.state, "unauthorized");
  assert.deepEqual(meterChip(m, NOW), { label: "radius key rejected", value: "", level: "crit", dim: false, aria: "radius key rejected" });
  assert.equal(meterRows(m, NOW).length, 1);
  assert.equal(meterRows(m, NOW)[0]!.percent, 40);
  assert.deepEqual(meterChip(radiusM(rad(), "rate_limited"), NOW), { label: "radius busy", value: "", level: "warn", dim: true, aria: "radius busy" });
  assert.deepEqual(meterChip(radiusM(undefined, "unavailable"), NOW), { label: "radius unavailable", value: "", level: "warn", dim: true, aria: "radius unavailable" });
  assert.deepEqual(radiusM(undefined, "unavailable").windows, []);
  assert.equal(m.note, "Radius key rejected (401)");
});

test("radius no_key: no chip, note present, block meter still returned", () => {
  const m = radiusM({ state: "unconfigured" }, "no_key");
  assert.equal(m.id, "radius");
  assert.equal(m.state, "unconfigured");
  assert.equal(meterChip(m, NOW), undefined);
  assert.match(m.note ?? "", /radiusKeyFile/);
  assert.equal(meterChip(radiusM(rad(), "no_key"), NOW), undefined, "a reading with a missing key file: still no chip");
  assert.equal(meterRows(radiusM(rad(), "no_key"), NOW).length, 1, "and the rows draw the reading as today");
  assert.equal(radiusM({ state: "unconfigured" }, "ok").note, "No Radius reading yet");
});

test("radius stale: dim, aria says reading is old, no tick", () => {
  for (const r of [rad({ state: "stale", used: 90 }), rad({ checkedAt: NOW - 16 * 60_000, used: 90 })]) {
    const m = radiusM(r, "ok");
    assert.equal(m.state, "stale");
    assert.equal(m.windows[0]!.windowSec, 31 * 86_400, "the window has a length: only the stale state hides the tick"); // positive control
    assert.ok(!("tick" in meterRows(m, NOW)[0]!) && !("pace" in meterRows(m, NOW)[0]!), "stale rows carry no pace");
    const c = meterChip(m, NOW)!;
    assert.equal(c.dim, true);
    assert.equal(c.level, "warn");
    assert.ok(c.aria.endsWith(", reading is old"), c.aria);
    assert.ok(!("tick" in c));
  }
  assert.equal(radiusM(rad({ checkedAt: NOW + 6 * 60_000 }), "ok").state, "stale", "a reading from the future is not known either");
});

test("radius: checkedAt, lines, note", () => {
  const m = radiusM(rad(), "ok");
  assert.equal(m.checkedAt, NOW - 60_000);
  assert.deepEqual(m.lines, [`checked ${formatAsOf(NOW, NOW - 60_000)}`]);
  assert.equal(m.note, undefined);
  assert.match(radiusM(rad({ state: "stale", checkedAt: NOW - 40 * 60_000 }), "ok").note ?? "", /^Last reading as of 40m ago/);
  assert.equal(radiusM(undefined).lines, undefined);
});

test("radius: the meter note is radiusStatusText for every reading and poll state (the chip and rows of these cases are in the golden file)", () => {
  const readings: (RadiusUsage | undefined)[] = [undefined, { state: "unconfigured" }, rad(), rad({ used: 80 }), rad({ used: 130 }), rad({ allowance: 0, used: 3 }), rad({ state: "stale", used: 90 }), rad({ checkedAt: NOW - 16 * 60_000, used: 90 }), rad({ checkedAt: NOW + 6 * 60_000 })];
  for (const poll of [undefined, "ok", "no_key", "unauthorized", "rate_limited", "unavailable"] as const) {
    for (const [i, r] of readings.entries()) {
      const p = poll ? { state: poll } : undefined;
      assert.equal(radiusM(r, poll).note, radiusStatusText(r, p, NOW), `note ${i} ${poll}`);
    }
  }
});

// ---------------------------------------------------------------- aria (the `aria ?? label` fallback in meters.ts must never fire)

test("every adapter window sets aria and chipLabel is set on the chip window; the aria of the ok, stale and reset chips is the text the legacy chips had", () => {
  const ms = metersOf(usage({ claude: claude(0.42, 0.1), ollama: legacy(65, 40, { sessionAt: iso(NOW + 2 * H), weekAt: iso(NOW + 3.5 * D) }), radius: rad(), radiusPoll: { state: "ok", checkedAt: NOW } }), NOW);
  for (const m of ms) { assert.ok(m.windows.length > 0, m.id); assert.ok(m.windows[0]!.aria !== undefined && m.windows[0]!.chipLabel !== undefined, m.id); }
  // the literals are what the per-provider chip functions said before they were retired (+ the pace sentence for an Ollama window that has a length)
  const reset = `Claude 5-hour limit reset at ${localTime((R - 60) * 1000)}, new reading with the next request`;
  const ariaOf: [ClaudeUsage, string][] = [
    [claude(0.35, 0.18), "Claude 5-hour limit 35 % used, resets in 1h 0m. 35% used, 80% of the window gone, projected 44% at the reset: on pace."],
    [claudeAt(0.42, 4 * 3600), "Claude 5-hour limit 42 % used, resets in 4h 0m. Ahead of pace: 42% used after 20% of the window; at this rate the limit is reached in 1 h 23 min, 2 h 37 min before the reset."],
    [claude(0.42, 0.18, { state: "stale", updatedAt: sec(12 * 60_000) }), "Claude 5-hour limit 42 % used, resets in 1h 0m, as of 12m"],
    [two({ utilization: 0.9, resetsAt: R - 60 }), reset],
    [two({ utilization: 0.9, resetsAt: R - 60 }, undefined, "stale"), reset],
  ];
  for (const [c, aria] of ariaOf) assert.equal(cChip(c)?.aria, aria);
  // ollama: the plain aria + ". " + sentence when the window has a length, plain otherwise
  const o = legacy(65, 40, { sessionAt: iso(NOW + 2 * H) });
  assert.equal(meterChip(ollamaM(o), NOW)?.aria, "Ollama session limit 35 % used, resets in 2h 0m. 35% used, 60% of the window gone, projected 58% at the reset: on pace.");
  assert.equal(paceSentenceOf(0.35, (NOW + 2 * H) / 1000, 18_000, NOW), "35% used, 60% of the window gone, projected 58% at the reset: on pace.");
  const oc = credits(72, 300, { from: iso(NOW - D), until: iso(NOW + 3 * D) });
  assert.equal(meterChip(ollamaM(oc), NOW)?.aria, "Ollama credits $72 of $300 left. Ahead of pace: 76% used after 25% of the window; at this rate the limit is reached in 7 h 35 min, 2 d 16 h before the reset.");
  assert.equal(paceSentenceOf(0.76, (NOW + 3 * D) / 1000, 4 * 86_400, NOW), "Ahead of pace: 76% used after 25% of the window; at this rate the limit is reached in 7 h 35 min, 2 d 16 h before the reset.");
  assert.equal(meterChip(ollamaM(credits(72, 300)), NOW)?.aria, "Ollama credits $72 of $300 left");
  // radius: ok and stale
  assert.equal(meterChip(radiusM(rad(), "ok"), NOW)?.aria, "Radius plan credit $13 of $100 used, resets in 5d 0h. 13% used, 84% of the window gone, projected 15% at the reset: on pace.");
  assert.equal(meterChip(radiusM(rad({ state: "stale" }), "ok"), NOW)?.aria, "Radius plan credit $13 of $100 used, resets in 5d 0h, reading is old");
});
