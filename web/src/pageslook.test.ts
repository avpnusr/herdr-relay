// The app pages in the team look [lc63 T3]: Ideas, Work timeline, Queue page (tokens only), the empty and loading states and the Today usage rows: cards on --surface with --line borders and the room's radii,
// a big sans page title with a muted subtitle, pill chips on the status pairs, timeline bars on the palette tokens. CSS plus two class/attribute hooks in the TSX (every test id stays).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cssFile } from "./csssource.ts";

const raw = cssFile("pages.css");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");
const all = strip(raw);
const own = strip(raw.slice(0, raw.indexOf("/* backgrounds"))) + strip(raw.slice(raw.indexOf("/* end backgrounds */"))); // the backgrounds block is not part of the look (it carries a documented !important)
const lookStart = raw.indexOf("/* pages look [lc63 T3]");
const lookEnd = raw.indexOf("/* end pages look */");
const look = strip(raw.slice(lookStart, lookEnd));
const phone = look.slice(look.indexOf("@media (max-width: 719px)"));
const rule = (css: string, sel: string): string => css.match(new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.[\]()>:*"=,+$^|~]/g, "\\$&")}\\s*{([^}]*)}`))?.[1] ?? "";
const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("pages.css: tokens only (no colour literal, no !important outside the backgrounds block, no px font size but the iOS guard and the SVG ticks, no transition); the look block exists", () => {
  assert.ok(lookStart > 0 && lookEnd > lookStart, "block markers");
  assert.doesNotMatch(own, /#[0-9a-fA-F]{3,8}\b|rgba?\(|!important|transition/);
  const px = [...own.matchAll(/([^{}]+){([^}]*)}/g)].flatMap((m) => m[2]!.split(";").filter((d) => /^\s*font(?:-size)?\s*:/.test(d) && /\d\s*px\b/.test(d) && !/max\(16px/.test(d)).map(() => m[1]!.trim()));
  assert.deepEqual([...new Set(px)], [".tl-tick-label"]);
});

test("page title: a big dark sans title on Ideas (Activity has the work page's), with a muted subtitle span (the session name), never the accent colour", () => {
  const t = rule(look, ".ideas-head h2");
  assert.match(t, /font-size:\s*1\.75rem/);
  assert.match(t, /font-weight:\s*700/);
  assert.match(t, /color:\s*var\(--fg\)/);
  assert.match(rule(look, ".ideas-head h2 span"), /color:\s*var\(--muted\)/);
  assert.match(rule(look, ".ideas-head h2 span"), /font-weight:\s*400/);
  assert.doesNotMatch(all, /h2\s*{[^}]*color:\s*var\(--accent\)/, "no page title in the accent colour any more");
  assert.match(src("IdeasView.tsx"), /<h2>Ideas<span> · \{session\}<\/span><\/h2>/);
  const head = rule(look, ".ideas-head");
  assert.match(head, /border-bottom:\s*1px solid var\(--line\)/);
  assert.doesNotMatch(all, /\.tl-head[^{}]*\{[^}]*border-bottom/, "no line under the timeline's toolbar [lc98-f11 r14-16]");
});

test("page ground: roomy padding on the space tokens, a centred reading column for Ideas, tighter on a phone", () => {
  const g = rule(look, ".ideas-view");
  assert.match(g, /padding:\s*var\(--space-5\) var\(--space-6\) var\(--space-6\)/);
  assert.match(look, /\.ideas-view\s*{\s*padding-inline:\s*max\(var\(--space-6\), calc\(\(100% - 56rem\) \/ 2\)\)/);
  assert.match(rule(phone, ".ideas-view"), /padding:\s*var\(--space-4\)/);
  assert.match(phone, /\.ideas-view\s*{\s*padding-inline:\s*var\(--space-4\)/);
  assert.match(rule(phone, ".ideas-head h2"), /font-size:\s*1\.5rem/);
});

test("ideas: rows are cards of the room (surface, line, card radius, card shadow), group heads are muted capitals, the open row's button keeps its own corners (no clipped focus ring)", () => {
  const r = rule(all, ".idea-row");
  assert.match(r, /background:\s*var\(--surface\)/);
  assert.match(r, /border:\s*1px solid var\(--line\)/);
  assert.match(r, /border-radius:\s*var\(--radius-card\)/);
  assert.match(r, /box-shadow:\s*var\(--shadow-card\)/);
  assert.doesNotMatch(r, /overflow/);
  assert.match(rule(all, ".idea-head"), /border-radius:\s*var\(--radius-card\)/);
  assert.match(rule(all, '.idea-head[aria-expanded="true"]'), /border-radius:\s*var\(--radius-card\) var\(--radius-card\) 0 0/);
  const h = rule(all, ".ideas-group h3");
  assert.match(h, /text-transform:\s*uppercase/);
  assert.match(h, /color:\s*var\(--muted\)/);
  assert.match(h, /font-weight:\s*700/);
  assert.match(rule(all, ".idea-text"), /font-size:\s*var\(--fs-lg\)/);
  assert.match(rule(all, ".idea-detail"), /border-top:\s*1px solid var\(--line\)/);
  assert.match(rule(all, ".idea-textarea"), /border-radius:\s*var\(--radius-ctl\)/);
});

test("ideas chips: pills; the chosen status takes the room's status pair (chip-idle, pause, input, ok), also under the global hover; the chosen kind takes --sel/--on-sel", () => {
  assert.match(rule(all, ".idea-status-chip, .idea-kind-chip"), /border-radius:\s*var\(--radius-pill\)/);
  assert.match(rule(all, ".idea-action"), /border-radius:\s*var\(--radius-ctl\)/);
  const pair: Record<string, string> = { open: "idle", planned: "pause", doing: "input", done: "ok" };
  for (const [s, p] of Object.entries(pair)) {
    const d = rule(all, `.idea-status-chip[data-status="${s}"]`);
    assert.match(d, new RegExp(`--c-bg:\\s*var\\(--chip-${p}-bg\\)`), s);
    assert.match(d, new RegExp(`--c-fg:\\s*var\\(--chip-${p}-fg\\)`), s);
  }
  const on = rule(all, '.idea-status-chip[aria-pressed="true"], .idea-status-chip[aria-pressed="true"]:hover:not(:disabled)');
  assert.match(on, /background:\s*var\(--c-bg\)/);
  assert.match(on, /color:\s*var\(--c-fg\)/);
  assert.match(on, /filter:\s*none/, "the global pressed hover brightens: not here");
  const kind = rule(all, '.idea-kind-chip[aria-pressed="true"], .idea-kind-chip[aria-pressed="true"]:hover:not(:disabled)');
  assert.match(kind, /background:\s*var\(--sel\)/);
  assert.match(kind, /color:\s*var\(--on-sel\)/);
  assert.match(src("IdeasView.tsx"), /class="idea-status-chip" data-status=\{s\} data-testid=\{`idea-status-\$\{s\}`\}/);
});

test("ideas empty and loading: a dashed card, and three shimmering skeleton cards on the skeleton tokens while the list loads (text kept for readers and tests)", () => {
  const e = rule(all, ".ideas-view > .empty");
  assert.match(e, /border:\s*1px dashed var\(--line-strong\)/);
  assert.match(e, /border-radius:\s*var\(--radius-card\)/);
  assert.match(e, /background:\s*var\(--surface\)/);
  const s = rule(look, ".page-skel");
  assert.match(s, /border-radius:\s*var\(--radius-card\)/);
  assert.match(s, /var\(--skel-a\)[\s\S]*var\(--skel-b\)/);
  assert.match(look, /@keyframes page-shimmer/);
  const v = src("IdeasView.tsx");
  assert.match(v, /<p class="empty" role="status">Loading ideas…<\/p>/);
  assert.match(v, /<div class="page-skel" aria-hidden="true" \/>/);
});

test("timeline head: the range buttons are one segmented pill group (selected on --sel/--on-sel), zoom buttons and the group select share the control radius", () => {
  const g = rule(all, ".tl-ranges");
  assert.match(g, /border-radius:\s*var\(--radius-pill\)/);
  assert.match(g, /background:\s*var\(--surface-2\)/);
  const b = rule(all, ".tl-ranges button");
  assert.match(b, /border-radius:\s*var\(--radius-pill\)/);
  assert.match(b, /border-color:\s*transparent/);
  const s = rule(all, '.tl-ranges button[aria-pressed="true"], .tl-ranges button[aria-pressed="true"]:hover:not(:disabled)');
  assert.match(s, /background:\s*var\(--sel\)/);
  assert.match(s, /color:\s*var\(--on-sel\)/);
  assert.match(rule(all, ".tl-zoom button"), /border-radius:\s*var\(--radius-ctl\)/);
  assert.match(rule(all, ".timeline-view p"), /color:\s*var\(--muted\)/);
});

test("timeline chart: the body and the selected-bar card are cards of the room, the group rows sit on --accent-bg, the bars are palette tokens in all three palettes (no literal)", () => {
  const body = rule(all, ".tl-body");
  assert.match(body, /background:\s*var\(--surface\)/);
  assert.match(body, /border-radius:\s*var\(--radius-card\)/);
  assert.match(body, /box-shadow:\s*var\(--shadow-card\)/);
  assert.match(body, /overflow:\s*hidden/);
  const card = rule(all, ".tl-card");
  assert.match(card, /background:\s*var\(--surface\)/);
  assert.match(card, /border:\s*1px solid var\(--line\)/);
  assert.match(card, /border-radius:\s*var\(--radius-card\)/);
  assert.match(rule(all, ".tl-card h3"), /color:\s*var\(--fg\)/);
  assert.match(rule(all, ".tl-label-group"), /background:\s*var\(--accent-bg\)/);
  assert.match(rule(all, ".tl-band-group"), /fill:\s*var\(--accent-bg\)/);
  assert.match(rule(all, ".tl-bar"), /rx:\s*6px/);
  // [lc98-f7] a work bar has an accent edge and no outline; a delegated one is pale with an outline, so its name stays readable
  assert.match(rule(all, ".tl-bar"), /fill:\s*var\(--accent-bg\);\s*stroke:\s*none/);
  assert.match(rule(all, ".tl-bar-edge"), /fill:\s*var\(--accent\)/);
  assert.match(rule(all, ".tl-bar-delegated"), /fill:\s*var\(--st-idle-bg\)/);
  for (const sel of [".tl-bar-delegated", ".tl-bar-cancelled"]) {
    const r = rule(all, sel);
    assert.match(r, /fill:\s*var\(--(?:st-|accent)/, sel);
    assert.match(r, /stroke:\s*var\(--(?:st-|accent)/, sel);
  }
  assert.match(rule(all, ".timeline-view .tl-notice"), /border-radius:\s*var\(--radius-ctl\)/);
});

test("empty page: the reason in a centred card of the room; the session rows inside it are plain rows", () => {
  const c = rule(look, ".empty-page .empty");
  assert.match(c, /background:\s*var\(--surface\)/);
  assert.match(c, /border:\s*1px solid var\(--line\)/);
  assert.match(c, /border-radius:\s*var\(--radius-card\)/);
  assert.match(c, /box-shadow:\s*var\(--shadow-card\)/);
  assert.match(c, /max-width:\s*32rem/);
  assert.match(src("EmptyPage.tsx"), /<div class="main-area empty-page" data-testid="empty-state">/);
});

test("today usage (Quota tab): a bigger dark total, a muted percent, the label and the neutral accent bar kept", () => {
  assert.match(rule(look, ".settings-panel .today-total"), /font-size:\s*var\(--fs-xl\)/);
  assert.match(rule(look, ".settings-panel .today-total"), /font-weight:\s*700/);
  assert.match(rule(look, ".settings-panel .today-pct"), /color:\s*var\(--muted\)/);
  assert.match(rule(look, ".settings-panel .today-row"), /gap:\s*var\(--space-1\)/);
});

test("phone: every control of the pages is at least 44 px (2.75rem) high", () => {
  const sel = ".idea-status-chip, .idea-kind-chip, .idea-action, .idea-head, .ideas-head button, .tl-ranges button, .tl-zoom button, .timeline-view .tl-card-actions .link";
  assert.match(rule(phone, sel), /min-height:\s*2\.75rem/);
});

test("[lc76 p2] the ideas add button never wraps on a phone; timeline lanes show the persona name and a muted role", () => {
  const b = rule(all, ".ideas-head button");
  assert.match(b, /flex:\s*none/);
  assert.match(b, /white-space:\s*nowrap/);
  assert.match(rule(all, ".tl-lane-person"), /font-weight:\s*\d+/);
  assert.match(rule(all, ".tl-lane-role"), /color:\s*var\(--muted\)/);
});

test("[lc76 3c] the empty page reason is a heading on the page title tokens; the timeline ticks are readable", () => {
  const h = rule(look, ".empty-page .empty h2");
  assert.match(h, /font-size:\s*1\.5rem/);
  assert.match(h, /font-weight:\s*700/);
  assert.match(h, /color:\s*var\(--fg\)/);
  assert.match(src("EmptyPage.tsx"), /<h2 data-testid="empty-message">/);
  const tick = rule(all, ".tl-tick-label");
  assert.match(tick, /font-size:\s*13px/);
  assert.match(tick, /font-weight:\s*600/);
});
