// lc76-1c: the header's usage rings. The choice of window, level and words are pure (usagerings.ts); UsageRings.tsx is pinned as text (no render library).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Meter, MeterWindow } from "./meters.ts";
import { mostCritical, ringDetail, ringOf, ringsOf, spendOf, switchingLine } from "./usagerings.ts";
import { cssFile } from "./csssource.ts";

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const win = (id: string, used: number, o: Partial<MeterWindow> = {}): MeterWindow => ({ id, label: `${id} window`, usedPercent: used, aria: `A ${id}`, ...o });
const meter = (windows: MeterWindow[], o: Partial<Meter> = {}): Meter => ({ id: "claude", providers: ["claude-bridge"], title: "Claude", source: "headers", state: "ok", windows, ...o });
const two = (five: number, week: number) => ringOf(meter([win("5h", five), win("7d", week)]), NOW)!;

test("ring window: the shortest one, unless another is >= 80 AND higher (a critical week never hides behind a healthy 5h)", () => {
  const pick = (a: number, b: number) => { const r = two(a, b); return [r.window, r.percent, r.alt]; };
  assert.deepEqual(pick(18, 4), ["5h", 18, false]);
  assert.deepEqual(pick(18, 79), ["5h", 18, false], "higher but not near the limit");
  assert.deepEqual(pick(18, 80), ["wk", 80, true]);
  assert.deepEqual(pick(18, 97), ["wk", 97, true]);
  assert.deepEqual(pick(90, 85), ["5h", 90, false], "near the limit but not higher");
  assert.deepEqual(pick(90, 90), ["5h", 90, false], "a tie keeps the shortest");
  assert.equal(ringOf(meter([win("5h", 1), win("7d", 85), win("x", 99, { chipLabel: "openai 30d" })]), NOW)!.window, "30d", "the highest of them; an unnamed window keeps its own length");
});

test("ring level and words: >= 80 warn, >= 95 crit, said in the accessible name and not only by colour", () => {
  assert.deepEqual([two(79, 0).level, two(80, 0).level, two(94.9, 0).level, two(95, 0).level], ["ok", "warn", "warn", "crit"]);
  assert.match(two(20, 0).aria, /^A 5h/);
  assert.equal(two(80, 0).aria, "Running high: A 5h");
  assert.equal(two(96, 0).aria, "Nearly used up: A 5h");
  assert.equal(ringOf(meter([win("week", 5, { aria: undefined })], { title: "Ollama" }), NOW)!.aria, "Ollama week window 5 % used");
});

test("ring states: not ok has NO number (never 0%) and keeps the reason; unconfigured or nothing read gives no ring; stale keeps its number, dimmed", () => {
  for (const state of ["unauthorized", "rate_limited", "unavailable"] as const) {
    const r = ringOf(meter([win("5h", 42)], { state }), NOW)!;
    assert.equal(r.percent, undefined, state);
    assert.equal(r.window, undefined, state);
    assert.match(r.aria, /claude (key rejected|busy|unavailable)/);
  }
  assert.equal(ringOf(meter([win("5h", 1)], { state: "unconfigured" }), NOW), undefined);
  assert.equal(ringOf(meter([]), NOW), undefined);
  const stale = ringOf(meter([win("5h", 42)], { state: "stale" }), NOW)!;
  assert.deepEqual([stale.percent, stale.dim], [42, true]);
  assert.equal(ringOf(meter([win("5h", 0, { reset: true })]), NOW)!.percent, 0, "a window KNOWN to have reset is a real 0");
});

test("rings keep the meter order; the most critical one (level, then percent) is the phone's single ring", () => {
  const ms = [meter([win("5h", 10)], { id: "claude" }), meter([win("session", 85)], { id: "ollama" }), meter([win("credit", 99)], { id: "radius" }), meter([], { id: "openai" })];
  const rings = ringsOf(ms, NOW);
  assert.deepEqual(rings.map((r) => [r.id, r.mark, r.window]), [["claude", "claude", "5h"], ["ollama", "ollama", "5h"], ["radius", "radius", "credit"]]);
  assert.equal(mostCritical(rings)!.id, "radius");
  assert.equal(mostCritical([rings[0]!, ringOf(meter([win("5h", 2)], { id: "x", state: "unauthorized" }), NOW)!])!.id, "x", "a rejected key beats a healthy ring");
  assert.equal(mostCritical([]), undefined);
  assert.equal(ringsOf([meter([win("5h", 1)], { id: "constructor" })], NOW)[0]!.mark, "letter", "the class comes from providerKey only");
});

test("popover detail: every window with used, left, reset and pace; the near-limit sentence; the note of a broken state", () => {
  const m = meter([win("5h", 18, { resetsAt: NOW + 3 * H, windowSec: 18_000 }), win("7d", 85)], { lines: ["as of now"] });
  const d = ringDetail(m, NOW);
  assert.equal(d.sentence, "Claude 7d window is at 85 percent.");
  assert.deepEqual(d.rows.map((r) => [r.label, r.percent]), [["5h window", 18], ["7d window", 85]]);
  assert.equal(d.rows[0]!.text, "18% used, 82% left");
  assert.match(d.rows[0]!.reset!, /^resets .*3h/);
  assert.match(d.rows[0]!.pace!, /pace/);
  assert.equal(d.rows[0]!.tick, 0.4, "the pace tick the old chip drew is in the popover's bar");
  assert.deepEqual(d.lines, ["as of now"]);
  const broken = ringDetail(meter([win("5h", 40)], { state: "unavailable", note: "No answer from the API" }), NOW);
  assert.equal(broken.note, "No answer from the API");
  assert.equal(broken.sentence, undefined);
  assert.equal(broken.rows[0]!.text, "40% used, 60% left · last reading");
  assert.equal(ringDetail(meter([win("credits", 40, { text: "$6 of $10 left" })]), NOW).rows[0]!.text, "$6 of $10 left", "the meter's own wording wins");
});

test("switching line: what the quota guard setting says, nothing while off or not loaded", () => {
  assert.equal(switchingLine({ guard: { on: true, percent: 90 }, failover: "return" }, NOW), "Claude agents pause at 90 % (7 day: 99 %). When a quota is used up: Switch back when the quota resets");
  assert.equal(switchingLine({ guard: { on: false, percent: 90 }, failover: "return" }, NOW), undefined);
  assert.equal(switchingLine(undefined, NOW), undefined);
});

test("today's spending: not shown without an answer or with nothing spent (never $0), `+` when partial, the name says it is an estimate", () => {
  const of = (day: object) => spendOf({ day: day as never, at: NOW }, NOW);
  assert.equal(spendOf(undefined, NOW), undefined);
  assert.equal(of({ totalUsd: 0, partial: false }), undefined);
  assert.equal(of({ totalUsd: Number.NaN, partial: false }), undefined);
  assert.deepEqual(of({ totalUsd: 53.874, partial: false }), { amount: "$53.87", aria: "Estimated spending today: $53.87" });
  assert.deepEqual(of({ totalUsd: 2, partial: true }), { amount: "$2.00+", aria: "Estimated spending today: at least $2.00" });
});

test("today's spending [lc76-fx6]: an old answer (the connection was lost) is not shown as today's", () => {
  const snap = { day: { totalUsd: 2, partial: false } as never, at: NOW };
  assert.equal(spendOf(snap, NOW + 3 * 60_000)?.amount, "$2.00", "a few missed polls keep it");
  assert.equal(spendOf(snap, NOW + 3 * 60_000 + 1), undefined);
  assert.equal(spendOf(snap, NOW - 20_000)?.amount, "$2.00", "the 30 s tick of `now` may be older than the answer");
});

test("the phone's single ring [lc76-fx6]: dimmed like its provider's ring, and only a number is called the most used", () => {
  const src = tsx();
  assert.match(src, /class=\{`ring-w ring-one ring-sheet level-\$\{top\.level\} prov-\$\{top\.mark\}\$\{top\.dim \? " dim" : ""\}`\}/);
  assert.match(src, /\$\{top\.percent === undefined \? "Needs attention" : "Most used"\}: \$\{top\.aria\}/);
  assert.match(src, /spendOf\(today, now\)/);
});

const tsx = (): string => readFileSync(new URL("UsageRings.tsx", import.meta.url), "utf8");

test("UsageRings.tsx: test ids, the ring is SVG attributes (no style), it starts the today loop itself and never the budget loop", () => {
  const src = tsx();
  for (const id of ['data-testid="top-usage"', "`usage-${r.id}`", 'testid="usage-pop"', 'testid="usage-sheet"', 'data-testid="top-spend"', 'data-testid="alert-chip"']) assert.ok(src.includes(id), id);
  assert.match(src, /pathLength="100" stroke-dasharray=\{`\$\{r\.percent\} 100`\}/);
  assert.match(src, /useEffect\(\(\) => startDay\(\), \[\]\)/);
  assert.doesNotMatch(src, /startBudgets|\bstyle=|dangerouslySetInnerHTML|innerHTML/);
  assert.match(src, /hidePopover\(\)/, "the link closes the popover: the bar stays mounted on the next page");
  assert.match(readFileSync(new URL("TopBar.tsx", import.meta.url), "utf8"), /<UsageRings \/>/);
});

test("shell.css: the phone swaps to one ring + bottom sheet only when the rings do not fit; names from 1600 px; the window label of a non-default window never disappears", () => {
  const css = cssFile("shell.css");
  assert.match(css, /(?:^|\n)\.ring-nm \{ display: none; \}/);
  assert.match(css, /@media \(min-width: 1600px\) \{ \.ring-nm \{ display: inline; \} \}/);
  assert.match(css, /@media \(min-width: 720px\) and \(max-width: 1180px\) \{ \.ring:not\(\.is-alt\) \.ring-win \{ display: none; \} \}/);
  assert.match(css, /@media \(max-width: 429px\) \{ \.top-usage\[data-n="4"\]/);
  assert.match(css, /\.ring-sheet \.ui-pop \{[^}]*bottom: 0;/);
});

test("shell.css: the session switcher gives way before the usage block wraps, and keeps a readable floor", () => {
  assert.match(cssFile("shell.css"), /(?:^|\n)\.top-switch \{[^}]*flex: 1 1 0;[^}]*min-width: 8rem;/);
});

test("shell.css: the snooze chip wraps its text instead of cutting it", () => {
  assert.match(cssFile("shell.css"), /(?:^|\n)\.top-usage \.alert-chip \{[^}]*max-width: 9\.5rem;[^}]*white-space: normal;/);
});

test("shell.css: on a phone the usage block is as wide as its widest child and the snooze chip goes under the rings", () => {
  const css = cssFile("shell.css");
  assert.match(css, /\n  \.top-usage \{ flex: none; width: min-content; \}/);
  assert.match(css, /\n  \.top-usage \.alert-chip \{ order: 1; min-width: 7rem; \}/);
});

test("shell.css: Large and Extra large text (rem grows, px breakpoints do not): no names, the block and the rings may wrap, below 1280 px one ring", () => {
  const css = cssFile("shell.css");
  const big = ':root:is\\(\\[data-ui-text="large"\\], \\[data-ui-text="xlarge"\\]\\)';
  assert.match(css, new RegExp(`${big} \\.ring-nm \\{ display: none; \\}`));
  assert.match(css, new RegExp(`${big} \\.top-usage \\{ flex: 0 1 auto; flex-wrap: wrap; \\}`));
  assert.match(css, new RegExp(`${big} \\.rings \\{ flex-wrap: wrap; justify-content: flex-end; \\}`));
  assert.match(css, new RegExp(`@media \\(max-width: 1279px\\) \\{\\n  ${big} \\.top-usage:not\\(\\[data-n="1"\\]\\) \\.rings \\{ display: none; \\}\\n  ${big} \\.top-usage:not\\(\\[data-n="1"\\]\\) \\.ring-one \\{ display: inline-flex; \\}`));
});

test("today's spending on a phone [lc76-fx4]: every ring popover carries the link, shown only up to 719px; the sheet keeps its own; a click closes the popover", () => {
  const src = readFileSync(new URL("UsageRings.tsx", import.meta.url), "utf8");
  assert.match(src, /<Foot switching=\{switching\} spend=\{spend\} phoneOnly \/>/, "each ring popover");
  assert.match(src, /<Foot switching=\{switching\} spend=\{spend\} \/>/, "the one-ring sheet, at any width it is shown");
  assert.equal(src.match(/today \(estimated\)/g)?.length, 1, "one link, not two copies");
  assert.match(src, /class=\{`usage-page-link\$\{phoneOnly \? " ring-spend" : ""\}`\} href=\{usageHref\(\)\} aria-label=\{spend\.aria\} onClick=\{closePopover\}/);
  const css = cssFile("shell.css");
  assert.match(css, /(?:^|\n)\.usage-page-link\.ring-spend \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 719px\) \{ \.usage-page-link\.ring-spend \{ display: inline-flex; \} \}/);
});
