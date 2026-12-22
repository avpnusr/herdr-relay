// The terminals page chrome in the team look [lc63 T4]: pill tabs, a dark card per pane with a dark title bar in EVERY palette, an avatar in the header, pill chips in the
// status bar, dark extra keys / history overlay / placeholder. Look only: the stage and frame size math is not touched. The terminal tokens (--term-*) are the only dark source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cssFile } from "./csssource.ts";

const raw = cssFile("panes.css");
const start = raw.indexOf("/* terminals look [lc63 T4]");
const end = raw.indexOf("/* end terminals look */");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");
const look = strip(raw.slice(start, end));
const rules = [...look.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim().replace(/\s+/g, " "), body: m[2] }));
const body = (sel: string): string => rules.filter((r) => r.sel === sel).map((r) => r.body).join(";");
const src = (f: string): string => readFileSync(new URL(`./${f}`, import.meta.url), "utf8");

test("the block exists, tokens only (no colour literal, !important, px font size, style attribute)", () => {
  assert.ok(start > 0 && end > start, "block markers");
  assert.doesNotMatch(look, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|!important|font-size:\s*[\d.]+px|style=/);
});

test("dark surfaces (frame, header bar, placeholder, history overlay, extra keys, menu) use terminal tokens in every palette, never the page's surface/text tokens", () => {
  const dark = /term-frame|cell-head|pane-placeholder|scroll-|extra-keys|pane-menu|frame-hint|cell-placeholder/;
  const page = /var\(--(surface|surface-2|bg|fg|muted|faint|line|line-strong|field|hover|sel|on-sel|accent|accent-bg|accent-strong|on-accent)\)/;
  const dk = rules.filter((r) => dark.test(r.sel));
  assert.ok(dk.length >= 8, `dark rules: ${dk.length}`);
  for (const r of dk) assert.doesNotMatch(r.body, page, `${r.sel} uses a page token`);
});

test("pane frame: a dark rounded card; its header bar is dark text-on-dark", () => {
  const f = body(".term-frame");
  assert.match(f, /border-radius:\s*var\(--radius-card\)/);
  assert.match(f, /color:\s*var\(--term-fg\)/);
  const h = body(".term-frame > .cell-head, .pane-placeholder > .cell-head");
  assert.match(h, /background:\s*color-mix\(in srgb, var\(--term-fg\) \d+%, var\(--term-bg\)\)/);
  assert.match(h, /color:\s*var\(--term-fg\)/);
  assert.match(body(".cell.focused .cell-head"), /var\(--term-cursor\)/); // the focused header is not the page's light --accent-bg
});

test("header buttons: small dark pills, the pressed/primary one on the terminal accent, a focus ring that shows on dark", () => {
  const b = body(".term-frame .cell-head button, .pane-placeholder .cell-head button, .pane-placeholder .cell-body button, .frame-hint button");
  assert.match(b, /border-radius:\s*var\(--radius-pill\)/);
  assert.match(b, /color:\s*var\(--term-fg\)/);
  const p = body('.term-frame .cell-head button[aria-pressed="true"], .term-frame .cell-head button.primary');
  assert.match(p, /background:\s*var\(--term-cursor\)/);
  assert.match(p, /color:\s*var\(--term-bg\)/);
  assert.match(body(".term-frame :focus-visible, .scroll-overlay :focus-visible, .pane-placeholder :focus-visible, .extra-keys :focus-visible"), /outline-color:\s*var\(--term-cursor\)/);
  assert.match(body(".cell.focused > .pane"), /var\(--term-cursor\)/);
});

test("look only: the stage, frame and terminal geometry is not touched", () => {
  const geo = /(^|;)\s*(width|height|min-height|max-height|min-width|max-width|padding[a-z-]*|margin[a-z-]*|border|border-width|display|position|inset|overflow)\s*:/;
  for (const r of rules) if (/^\.(desk|term-wrap|term-area|term-scroll)\b|^\.term-frame$|^\.cell-head$/.test(r.sel)) assert.doesNotMatch(r.body, geo, `${r.sel} changes geometry`);
});

test("tabs: pills on the room's chip look, selected = --sel/--on-sel, 44px (2.75rem) targets on a phone", () => {
  const t = body(".tab");
  assert.match(t, /border-radius:\s*var\(--radius-pill\)/);
  assert.match(t, /color:\s*var\(--muted\)|color:\s*var\(--fg\)/);
  const a = body(".tab.active");
  assert.match(a, /background:\s*var\(--sel\)/);
  assert.match(a, /color:\s*var\(--on-sel\)/);
  const phone = look.slice(look.indexOf("@media (max-width: 719px)"));
  assert.match(phone, /\.tab\b[^{}]*\{[^}]*min-height:\s*2\.75rem/);
  assert.match(phone, /\.tabstrip \.drawer-toggle[^{}]*\{[^}]*min-height:\s*2\.75rem/);
});

test("the tab keeps its pre-T4 height token (the stage is what is left); the top bar's alert chip is a pill on tokens, a warn/crit ring takes its level colour [lc67 T5, lc76-1c]", () => {
  assert.match(body(".tab"), /min-height:\s*var\(--row-h\)/);
  const shell = cssFile("shell.css");
  const rule = (sel: string): string => new RegExp(`(?:^|\\n)${sel.replace(/[.()]/g, "\\$&")} \\{([^}]*)\\}`).exec(shell)?.[1] ?? "";
  assert.match(rule(".top-usage .alert-chip"), /border-radius:\s*var\(--radius-pill\)/);
  assert.match(rule(".top-usage .alert-chip"), /border:\s*1px solid var\(--st-wait\)/);
  assert.match(rule(".ring-w.level-warn"), /--ring:\s*var\(--st-wait\)/);
  assert.match(rule(".ring-w.level-crit"), /--ring:\s*var\(--danger\)/);
});

test("extra keys: rounded keys of 44px (2.75rem) on the dark strip; the history overlay's bar and search are dark; the placeholder is a dark card", () => {
  const k = body(".extra-keys button");
  assert.match(k, /min-height:\s*2\.75rem/);
  assert.match(k, /border-radius:\s*var\(--radius-ctl\)/);
  assert.match(body(".extra-keys"), /background:\s*var\(--term-bg\)/);
  assert.match(body(".scroll-bar, .scroll-search"), /background:\s*color-mix\(in srgb, var\(--term-fg\)/);
  assert.match(body(".scroll-search input"), /color:\s*var\(--term-fg\)/);
  assert.match(body(".pane-placeholder"), /background:\s*var\(--term-bg\)/);
  assert.match(body(".pane-placeholder"), /border-radius:\s*var\(--radius-card\)/);
  assert.match(body(".cell-placeholder"), /color:\s*var\(--term-muted\)/);
});

test("avatar: 20px, decorative, only with a persona (an agent pane; the room's mapping is pinned in room/personasof.test.ts); hidden where the phone switcher already names the pane", () => {
  const h = src("PaneHeader.tsx");
  assert.match(h, /<img class="pane-av" src=\{avatarUrl\(/);
  assert.match(h, /alt=""[^>]*width=\{20\} height=\{20\}/);
  assert.doesNotMatch(h, /style=/);
  assert.match(body(".pane-av"), /flex:\s*none/);
  assert.match(body(".pane-av"), /width:\s*20px/);
  assert.match(look, /\.has-switcher \.cell-head-single \.pane-av\s*\{\s*display:\s*none/);
});

test("the state dot in the dark header is lifted toward the terminal text colour, so a dark state colour (light theme) still shows", () => {
  const d = body(".term-frame .cell-head .dot");
  assert.match(d, /border-color:\s*color-mix\(in srgb, var\(--st, var\(--term-muted\)\) \d+%, var\(--term-fg\)\)/);
  assert.match(body('.term-frame .cell-head .dot[data-st="blocked"], .term-frame .cell-head .dot[data-st="working"], .term-frame .cell-head .dot[data-st="done"], .term-frame .cell-head .dot[data-st="running"]'), /background:\s*color-mix\(in srgb, var\(--st\) \d+%, var\(--term-fg\)\)/);
});
