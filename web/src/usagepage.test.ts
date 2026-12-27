// lc67 C2-T1b: the Usage & budget page (#/usage). The view model is pure (usagepage.ts); components and CSS are pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Meter, MeterState } from "./meters.ts";
import { NO_DATA, landOn, requestDone, stateWord, summaryStats, usageCards, usedView } from "./usagepage.ts";
import { levelOf } from "./usageformat.ts";
import { cssFile } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const code = (f: string): string => read(f).replace(/\/\/.*$/gm, "");
const NOW = 1_700_000_000_000;
const meter = (id: string, state: MeterState, windows: Meter["windows"], over: Partial<Meter> = {}): Meter => ({ id, providers: [id], title: id[0]!.toUpperCase() + id.slice(1), source: "api", state, windows, ...over });
const win = (id: string, pct: number) => ({ id, label: `${id} window`, usedPercent: pct });

test("usageCards: one card per meter in the given order, an ok meter has a row per window and no state word", () => {
  const cards = usageCards([meter("claude", "ok", [win("5h", 40), win("7d", 90)]), meter("ollama", "ok", [win("credits", 10)])], NOW);
  assert.deepEqual(cards.map((c) => c.id), ["claude", "ollama"]);
  assert.deepEqual(cards[0]!.rows.map((r) => [r.label, r.percent, r.level]), [["5h window", 40, levelOf(40)], ["7d window", 90, levelOf(90)]]);
  assert.equal(cards[0]!.stateWord, undefined);
  assert.equal(cards[0]!.noData, false);
  assert.equal(cards[0]!.title, "Claude");
});

test("usedView [lc85 d1]: one convention, % used; a bare '% left' is dropped, an amount stays as a second line, a reset window says Reset", () => {
  const row = (text: string, percent = 20) => ({ label: "w", percent, level: levelOf(percent), text });
  assert.deepEqual(usedView(row("20% used")), { head: "20% used" });
  assert.deepEqual(usedView(row("80% left")), { head: "20% used" });
  assert.deepEqual(usedView(row("20% used, 80% left")), { head: "20% used" });
  assert.deepEqual(usedView(row("$8.00 of $10 left")), { head: "20% used", amount: "$8.00 of $10 left" });
  assert.deepEqual(usedView(row("2.00 / 10.00 USD (stale)")), { head: "20% used", amount: "2.00 / 10.00 USD (stale)" });
  assert.deepEqual(usedView(row("Reset", 0)), { head: "Reset" });
});

test("cards [lc85 d1]: the raw readings and whether a bar has a tick are kept for the card's details", () => {
  const [a, b] = usageCards([meter("claude", "ok", [{ ...win("5h", 42), raw: "0.42" }, win("7d", 1)]), meter("ollama", "ok", [win("x", 1)])], NOW);
  assert.deepEqual(a!.raws, ["5h window: 0.42"]);
  assert.deepEqual(b!.raws, []);
});

test("summaryStats [lc85 d1]: today, this month, limits; unknown is a dash with the reason, incomplete is said", () => {
  const day = { totalUsd: 3.5, otherUsd: 0, rows: [], partial: true };
  const month = { month: "2026-12", reading: false, partial: false, rows: [
    { session: "shop", spent: 10, limit: 20, state: "paused" as const }, { session: "docs", spent: 2.25, state: "ok" as const },
  ] };
  const saved = { sessions: { shop: { limit: 20 }, docs: { limit: 5.5 } } };
  const [t, m, l] = summaryStats(day, month, saved, false, false);
  assert.deepEqual([t!.id, t!.label, t!.value, t!.note], ["today", "Estimated today", "$3.50", "Since midnight · incomplete"]);
  assert.deepEqual([m!.id, m!.label, m!.value, m!.note], ["month", "This month, estimated", "$12.25", "Since the 1st, sessions the budget guard counts"]);
  assert.deepEqual([l!.id, l!.label, l!.value, l!.note], ["limits", "Monthly limits", "$25.50", "Sum of 2 session limits · 1 paused"]);
});

test("summaryStats [lc85 d1]: no answer yet is Loading, no answer at all says so, an empty incomplete month is not $0, no limit is said", () => {
  const empty = { sessions: {} };
  const load = summaryStats(undefined, undefined, empty, false, false);
  assert.deepEqual(load.map((s) => [s.value, s.note]), [["—", "Loading"], ["—", "Loading"], ["No limit set", "Set one under Monthly limits below"]]);
  const dead = summaryStats(undefined, undefined, empty, true, true);
  assert.deepEqual([dead[0]!.note, dead[1]!.note], ["No answer from the server", "No answer from the server"]);
  const [, broken] = summaryStats(undefined, { month: "2026-12", reading: false, partial: true, rows: [] }, empty, false, false);
  assert.deepEqual([broken!.value, broken!.note], ["—", "Not available"]);
  const [, reading] = summaryStats(undefined, { month: "2026-12", reading: true, partial: false, rows: [{ session: "a", spent: 1, state: "ok" }] }, empty, false, false);
  assert.match(reading!.note, /incomplete/);
  const [, zero] = summaryStats(undefined, { month: "2026-12", reading: true, partial: false, rows: [{ session: "a", spent: 0, state: "ok" }] }, empty, false, false);
  assert.deepEqual([zero!.value, zero!.note], ["—", "Not available"], "still reading and nothing spent yet is unknown, not $0.00");
  const [, partialZero] = summaryStats(undefined, { month: "2026-12", reading: false, partial: true, rows: [{ session: "a", spent: 0, state: "ok" }] }, empty, false, false);
  assert.equal(partialZero!.value, "—");
  const [, trueZero] = summaryStats(undefined, { month: "2026-12", reading: false, partial: false, rows: [] }, empty, false, false);
  assert.equal(trueZero!.value, "$0.00");
  const [, , unread] = summaryStats(undefined, undefined, undefined, false, false);
  assert.deepEqual([unread!.value, unread!.note], ["—", "Loading"], "settings not read yet");
  assert.match(code("UsagePage.tsx"), /useSignal\(settingsLoaded\)/);
  const [, , one] = summaryStats(undefined, undefined, { sessions: { a: { limit: 3 } } }, false, false);
  assert.deepEqual([one!.value, one!.note], ["$3.00", "Sum of 1 session limit"]);
});

test("state words: stale, unconfigured, unauthorized, rate limited, unavailable each say it in words; ok says nothing", () => {
  assert.equal(stateWord("ok"), undefined);
  const words = (["stale", "unconfigured", "unauthorized", "rate_limited", "unavailable"] as const).map((s) => stateWord(s)!.text);
  assert.deepEqual(words, ["Stale reading", "Not set up", "Key rejected", "Busy, try again later", "Unavailable"]);
  assert.equal(new Set(words).size, 5);
  assert.deepEqual((["stale", "unauthorized", "rate_limited", "unavailable", "unconfigured"] as const).map((s) => stateWord(s)!.tone), ["pause", "err", "attn", "attn", "neutral"]);
});

test("a stale meter keeps its last reading drawn and says it is stale; an error state keeps the rows too", () => {
  const [stale, rejected] = usageCards([meter("claude", "stale", [win("5h", 40)]), meter("ollama", "unauthorized", [win("credits", 10)])], NOW);
  assert.equal(stale!.rows.length, 1);
  assert.equal(stale!.stateWord?.text, "Stale reading");
  assert.equal(rejected!.rows.length, 1);
  assert.equal(rejected!.stateWord?.text, "Key rejected");
});

test("a meter without window data shows 'No quota data' and NO row (no invented bar); unconfigured says 'Not set up' only", () => {
  const [radius, off] = usageCards([meter("radius", "ok", []), meter("ollama", "unconfigured", [])], NOW);
  assert.equal(radius!.noData, true);
  assert.deepEqual(radius!.rows, []);
  assert.equal(NO_DATA, "No quota data");
  assert.equal(off!.noData, false, "not set up already explains the empty card");
  assert.equal(off!.stateWord?.text, "Not set up");
  assert.deepEqual(off!.rows, []);
});

test("the mark follows the provider id: claude, ollama, radius and openai have theirs, anything else (a future provider) the letter badge", () => {
  const marks = usageCards([meter("claude", "ok", []), meter("ollama", "ok", []), meter("radius", "ok", []), meter("mystery-ai", "ok", []), meter("openai", "ok", [])], NOW).map((c) => c.mark);
  assert.deepEqual(marks, ["claude", "ollama", "radius", "letter", "openai"]);
});

test("the tick footnote appears only when a row has a tick; the adapter's lines and note pass through", () => {
  const w = { id: "5h", label: "5-hour window", usedPercent: 40, resetsAt: NOW + 3_600_000, windowSec: 18_000 };
  const [a, b] = usageCards([meter("claude", "ok", [w], { lines: ["checked now"], note: "a note" }), meter("ollama", "ok", [win("x", 1)])], NOW);
  assert.equal(a!.showTickNote, true);
  assert.deepEqual(a!.lines, ["checked now"]);
  assert.equal(a!.note, "a note");
  assert.equal(b!.showTickNote, false);
  assert.deepEqual(b!.lines, []);
  assert.equal(b!.note, undefined);
});

test("UsageBar.tsx holds the bar helper (moved out of Settings); the page imports it and Settings has none", () => {
  const bar = code("UsageBar.tsx");
  assert.match(bar, /export function UsageBar\(\{ row \}: \{ row: Row \}\)/);
  assert.match(bar, /<progress class=\{`usage-progress level-\$\{row\.level\}`\}/);
  assert.match(bar, /usedView\(row\)/);
  assert.doesNotMatch(bar, /row\.raw/, "raw numbers live in the page's details [lc85 d1]");
  assert.match(code("UsagePage.tsx"), /import \{ UsageBar \} from "\.\/UsageBar\.tsx"/);
  assert.doesNotMatch(code("SettingsPanel.tsx"), /UsageBar/);
});

test("UsagePage.tsx: the summary and the three blocks in order, existing controls reused, marks next to NAMES as text, no style / innerHTML, no drawer toggle of its own", () => {
  const src = code("UsagePage.tsx");
  const i = (s: string): number => { const n = src.indexOf(s); assert.ok(n >= 0, s); return n; };
  assert.ok(i('data-testid="usage-summary"') < i(">Provider health<") && i(">Provider health<") < i(">Today by session<") && i(">Today by session<") < i(">Monthly limits<"));
  assert.match(src, /<details class="usage-details">/);
  assert.match(src, /not a bill/);
  assert.doesNotMatch(src, /startDay|startBudgets/, "the summary reads the loops the two controls below already run: no poll of its own");
  assert.ok(i("<TodayUsageControl />") < i("<BudgetLimitsControl "));
  assert.match(src, /<ProviderMark provider=\{c\.id\} \/>/);
  assert.match(src, /<h4 class="usage-card-title" dir="auto">\{c\.title\}<\/h4>/);
  assert.match(src, /data-testid=\{`usage-panel-\$\{c\.id\}`\}/);
  assert.match(src, /data-testid="usage-page"/);
  assert.match(src, /\{c\.rows\.map\(\(r\) => <UsageBar key=\{r\.label\} row=\{r\} \/>\)\}/);
  assert.match(src, /\{NO_DATA\}/);
  assert.match(src, /<Chip tone=\{c\.stateWord\.tone\}/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|dangerouslySetInnerHTML|drawer-toggle|TabStrip/);
  assert.match(src, /useNow\(30_000\)/);
  assert.ok(src.split("\n").length < 100);
});

test("Shell mounts the page for #/usage, before the empty page; the phone bottom bar (the one drawer toggle) shows because the route is not a tab route", () => {
  const shell = code("Shell.tsx");
  assert.match(shell, /import \{ UsagePage \} from "\.\/UsagePage\.tsx"/);
  assert.match(shell, /resolved\.kind === "usage" \? <UsagePage limit=\{resolved\.limit\} meter=\{resolved\.meter\} \/>/);
  assert.ok(shell.indexOf('resolved.kind === "usage"') < shell.indexOf('resolved.kind === "empty"'));
  assert.match(shell, /const phoneNav = resolved\.kind !== "view"/);
});

test("pages.css: the usage block is above the backgrounds block, tokens only, rem, one column and 44px targets on a phone", () => {
  const raw = cssFile("pages.css");
  const a = raw.indexOf("/* usage page [lc67 C2-T1b]"), b = raw.indexOf("/* end usage page */");
  assert.ok(a > 0 && b > a, "block markers");
  assert.ok(b < raw.indexOf("/* backgrounds ("), "above the backgrounds marker");
  const block = raw.slice(a, b).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|rgba?\(|!important|transition|font[-a-z]*:[^;}]*\d\s*px\b/); // a 1px border is fine, a px font size is not
  const sels = [...block.matchAll(/(?:^|})\s*([^{}@]+){/g)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));
  for (const s of sels) assert.match(s, /^\.usage-/, s);
  assert.match(block, /@media \(max-width: 719px\)/);
  assert.match(block.slice(block.indexOf("@media")), /min-height:\s*2\.75rem/);
  assert.match(block, /\.usage-cards\s*{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/, "one provider per row, so no card sits alone or stretched [lc85 d1]");
  assert.match(block, /\.usage-summary\s*{/);
  assert.match(block, /\.usage-page\s*{[^}]*overflow-y:\s*auto/);
  assert.match(block, /\.usage-card-title\s*{[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(block, /safe-area-inset|56px/, "the bar and the notch are .work's padding on a phone (chrome.css)");
});

test("the entry points [lc67 C2-T1c, lc76-1c]: the ring popovers and today's spending link to #/usage, the alert chip still opens the Notifications section", () => {
  const bar = code("UsageRings.tsx");
  assert.match(bar, /<a class="usage-page-link" href=\{usageHref\(\)\}/);
  assert.match(bar, /<a class="top-spend" data-testid="top-spend" href=\{usageHref\(\)\}/);
  assert.doesNotMatch(bar, /openPanel\("usage"\)/);
  assert.match(bar, /class="alert-chip"[^\n]*onClick=\{\(\) => openPanel\("notifications"\)\}/);
  assert.equal((bar.match(/<button/g) ?? []).length, 1, "the alert chip is the one button of its own (the ring buttons are Popover's)");
  assert.match(cssFile("shell.css"), /\.top-spend \{[^}]*text-decoration:\s*none;/, "quiet, not underlined");
});

test("Settings [lc67 C2-T1c]: the usage section is one link row; the link closes the panel first (closePanelThen), then sets the hash; no readout markup is left", () => {
  const panel = code("SettingsPanel.tsx");
  assert.match(panel, /<a class="usage-page-link" data-testid="settings-usage-link" href=\{usageHref\(\)\} onClick=\{\(e\) => \{ e\.preventDefault\(\); closePanelThen\(\(\) => \{ location\.hash = usageHref\(\); \}\); \}\}>Usage &amp; budget<\/a>/);
  assert.match(panel, /\{ id: "usage", title: "Usage", rows: \[\{ id: "page", title: "Quotas, today and limits", Control: UsagePageLink \}\] \}/);
  assert.doesNotMatch(panel, /TodayUsage|BudgetLimits|QuotaSummaryLine|metersOf|meterRows|UsageBar|usage-panel-|useNow/);
  assert.match(panel, /QuotaGuardControl/);
  assert.match(panel, /UsageAlertControl/);
  assert.match(panel, /SnoozeControl/);
});

test("Settings: the usage section request still opens the Quota tab (the guard and alert rows are there)", async () => {
  const { tabFor } = await import("./settingstabs.ts");
  assert.equal(tabFor("usage"), "quota");
});

test("Settings link row: a 44px (--tap) link target", () => {
  assert.match(cssFile("settings.css"), /(?:^|\n)\.usage-page-link\s*{[^}]*min-height:\s*var\(--tap\)/);
});

test("alert landing [lc113-a9]: landOn makes the target focusable, focuses it and scrolls it into view; nothing to land on is a no-op", () => {
  const log: unknown[] = [];
  const el = { tabIndex: 0, focus: (o: unknown) => { log.push(["focus", o]); }, scrollIntoView: (o: unknown) => { log.push(["scroll", o]); } };
  landOn(el);
  assert.equal(el.tabIndex, -1);
  assert.deepEqual(log, [["focus", { preventScroll: true }], ["scroll", { block: "center" }]]);
  landOn(null);
  landOn(undefined);
  assert.equal(log.length, 2);
});

test("alert landing [lc113-a9]: the meter card once a reading is there, the limit row once the answer is there (else the heading), then the query leaves the address", () => {
  const page = code("UsagePage.tsx");
  assert.match(page, /meter === undefined \|\| u === UNKNOWN_USAGE/);
  assert.match(page, /querySelector<HTMLElement>\(`\[data-testid="usage-panel-\$\{meter\}"\]`\)/);
  assert.match(page, /<BudgetLimitsControl land=\{settled \? limit : undefined\} onLanded=\{landed\} \/>/);
  assert.match(page, /location\.replace\(usageHref\(\)\)/);
  const comp = code("BudgetLimits.tsx");
  assert.match(comp, /land === undefined \|\| a === undefined/);
  assert.match(comp, /e\.dataset\.session === land/, "matched as text, never built into a selector");
  assert.match(comp, /landOn\(row \?\? document\.getElementById\("usage-h-limits"\)\)/);
  assert.match(comp, /data-session=\{row\.session\}/);
});

test("alert landing [lc113-a9fix]: a limit is landed on only once the sections above it have an answer or a no-answer, or it is pushed out of view", () => {
  assert.equal(requestDone(false, "idle"), false, "not asked yet");
  assert.equal(requestDone(false, "waiting"), false);
  assert.equal(requestDone(false, "noanswer"), true);
  assert.equal(requestDone(true, "waiting"), true, "a shown answer being refreshed is already in place");
  const page = code("UsagePage.tsx");
  assert.match(page, /const settled = requestDone\(day !== undefined, dayAsk\) && requestDone\(timeline\?\.range === range, timelineAsk\);/);
  assert.match(page, /<BudgetLimitsControl land=\{settled \? limit : undefined\} onLanded=\{landed\} \/>/);
});

test("alert landing [lc113-a9fix2]: no focus move while a limit is being typed (the blur would save half of it); the query still leaves", () => {
  assert.match(code("BudgetLimits.tsx"), /if \(draft === undefined\) landOn\(row \?\? document\.getElementById\("usage-h-limits"\)\);\n\s*onLanded\?\.\(\);/);
});
