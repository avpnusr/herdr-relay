// lc67 C2-T1b: the Usage & budget page (#/usage). The view model is pure (usagepage.ts); components and CSS are pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Meter, MeterState } from "./meters.ts";
import { NO_DATA, stateWord, usageCards } from "./usagepage.ts";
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
  assert.match(code("UsagePage.tsx"), /import \{ UsageBar \} from "\.\/UsageBar\.tsx"/);
  assert.doesNotMatch(code("SettingsPanel.tsx"), /UsageBar/);
});

test("UsagePage.tsx: the three blocks in order, existing controls reused, marks next to NAMES as text, no style / innerHTML, no drawer toggle of its own", () => {
  const src = code("UsagePage.tsx");
  const i = (s: string): number => { const n = src.indexOf(s); assert.ok(n >= 0, s); return n; };
  assert.ok(i(">Right now<") < i(">Today by session<") && i(">Today by session<") < i(">Monthly limits<"));
  assert.ok(i("<TodayUsageControl />") < i("<BudgetLimitsControl />"));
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
  assert.match(shell, /resolved\.kind === "usage" \? <UsagePage \/>/);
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
  assert.match(block.slice(block.indexOf("@media")), /\.usage-cards\s*{\s*grid-template-columns:\s*1fr;/, "one column on a phone");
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
