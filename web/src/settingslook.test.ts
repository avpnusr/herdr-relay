// The Settings panel in the team look [lc63 T2]: a right-side card on the room's tokens, segmented tabs, muted section heads, option rows as cards. CSS only (every id stays).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cssFile } from "./csssource.ts";

const strip = (s: string): string => s.replace(/\/\*(?!\s*end settings look)[\s\S]*?\*\//g, "");
const raw = cssFile("settings.css");
const start = raw.indexOf("/* settings look [lc63 T2]");
const end = raw.indexOf("/* end settings look */");
const look = strip(raw.slice(start, end));
const rule = (css: string, sel: string): string => css.match(new RegExp(`(?:^|[\\s}])${sel.replace(/[.[\]()>:*"=,+$^|~]/g, "\\$&")}\\s*{([^}]*)}`))?.[1] ?? "";
const phone = look.slice(look.indexOf("@media (max-width: 719px)"));

test("the look block exists, tokens only (no colour literal, !important, px font size, transition)", () => {
  assert.ok(start > 0 && end > start, "block markers");
  assert.doesNotMatch(look, /#[0-9a-fA-F]{3,8}\b|rgba?\(|!important|font-size:\s*[\d.]+px|transition/);
});

test("panel: a floating card on the warm ground with the hero radius, inset from the edges; the phone sheet is full screen again", () => {
  const p = rule(look, ".settings-panel");
  assert.match(p, /background:\s*var\(--bg\)/);
  assert.match(p, /border-radius:\s*var\(--radius-hero\)/);
  assert.match(p, /top:\s*var\(--space-3\);\s*right:\s*var\(--space-3\);\s*bottom:\s*var\(--space-3\)/);
  assert.match(p, /width:\s*min\(30rem, calc\(100vw - 2 \* var\(--space-3\)\)\)/);
  const ph = rule(phone, ".settings-panel");
  assert.match(ph, /top:\s*0;\s*right:\s*0;\s*bottom:\s*0;\s*left:\s*0/);
  assert.match(ph, /width:\s*100%/);
  assert.match(ph, /border-radius:\s*0/);
});

test("head: the title is plain dark text (not the accent colour), bigger", () => {
  const h = rule(look, ".settings-head h2");
  assert.match(h, /color:\s*var\(--fg\)/);
  assert.match(h, /font-size:\s*var\(--fs-xl\)/);
});

test("tabs: segmented pills, the selected one on --sel/--on-sel, at least 44px (2.75rem) on a phone", () => {
  const t = rule(look, ".settings-tabs button");
  assert.match(t, /border-radius:\s*var\(--radius-pill\)/);
  assert.match(t, /border-color:\s*transparent/);
  const s = rule(look, '.settings-tabs button[aria-selected="true"]');
  assert.match(s, /background:\s*var\(--sel\)/);
  assert.match(s, /color:\s*var\(--on-sel\)/);
  assert.match(rule(phone, ".settings-tabs button"), /min-height:\s*2\.75rem/);
});

test("section heads: small bold muted capitals, not the accent and not lowercase; row titles are dark", () => {
  const h = rule(look, ".settings-section .section-head");
  assert.match(h, /text-transform:\s*uppercase/);
  assert.match(h, /color:\s*var\(--muted\)/);
  assert.match(h, /font-size:\s*var\(--fs-xs\)/);
  assert.match(h, /font-weight:\s*700/);
  assert.match(rule(look, ".settings-row-title"), /color:\s*var\(--fg\)/);
});

test("option rows are cards of the room (surface, line, card radius); palette cards, chips, buttons and fields share the control radius", () => {
  const r = rule(look, ".settings-row");
  assert.match(r, /background:\s*var\(--surface\)/);
  assert.match(r, /border:\s*1px solid var\(--line\)/);
  assert.match(r, /border-radius:\s*var\(--radius-card\)/);
  assert.match(r, /box-shadow:\s*var\(--shadow-card\)/);
  assert.match(rule(look, ".settings-panel button"), /border-radius:\s*var\(--radius-ctl\)/);
  assert.match(rule(look, ".settings-panel :is(input, select, textarea)"), /border-radius:\s*var\(--radius-ctl\)/);
  assert.match(rule(look, ".settings-panel :is(input, select, textarea)"), /background:\s*var\(--field\)/);
  assert.match(rule(look, '.palette-card[aria-checked="true"], .palette-card[aria-checked="true"]:hover:not(:disabled)'), /background:\s*var\(--accent-bg\)/);
  assert.match(rule(look, ".settings-panel :is(.delay-chip, .quick-chip, .quota-guard-chip, .snooze-btn, .team-preset)"), /border-radius:\s*var\(--radius-pill\)/);
});

test("[lc76 p2] an empty status line takes no height and draws no border", () => {
  assert.match(rule(look, ".settings-status:empty"), /display:\s*none/);
});

test("usage and diagnostics: bars on tokens, blocks as inner panels, the diagnostics rows separated by lines", () => {
  assert.match(rule(look, ".settings-panel .usage-block"), /background:\s*var\(--bg\)/);
  assert.match(rule(look, ".settings-panel .usage-progress"), /height:\s*8px/);
  assert.match(rule(look, ".settings-panel .diag-row"), /border-bottom:\s*1px solid var\(--line\)/);
});

test("tabs never cut a label at any text size: the row wraps and a button never shrinks below its label (at 390 px and the largest text size five labels need more than one row)", () => {
  assert.match(rule(look, ".settings-tabs"), /flex-wrap:\s*wrap/);
  assert.doesNotMatch(rule(look, ".settings-tabs"), /flex-wrap:\s*nowrap/);
  assert.match(rule(look, ".settings-tabs button"), /min-width:\s*min-content/);
  assert.match(rule(look, ".settings-tabs button"), /white-space:\s*nowrap/, "whole labels: it is the row that wraps, not the label");
  assert.match(rule(phone, ".settings-tabs button"), /padding:\s*0 var\(--space-1\)/, "tight sides so the five labels still fit one row at 390 px and the normal text size");
});

test("a chosen control that sets its own look keeps it on hover: the global pressed hover (accent ground) must not win over --sel/--on-sel, and the chosen palette card keeps its tint [theme-t9]", () => {
  const files = (["settings.css", "pages.css"] as const).map((f) => strip(cssFile(f)));
  const rules = files.flatMap((css) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1]!.replace(/\s+/g, " ").trim(), body: m[2]! })));
  const pressed = rules.flatMap((r) => r.sel.split(",").map((s) => ({ sel: s.trim(), body: r.body }))).filter((r) => r.sel.endsWith('[aria-pressed="true"]') && /(^|;|\s)background:/.test(r.body));
  assert.ok(pressed.length >= 4, "the scan finds the pressed surfaces");
  for (const r of pressed) {
    const sel = r.sel;
    const withHover = rules.find((h) => h.sel.split(",").some((s) => s.trim() === `${sel}:hover:not(:disabled)`) && /background:/.test(h.body));
    assert.ok(withHover, `${sel}: needs its own :hover:not(:disabled) with a background, the global hover would paint it accent`);
    const bg = /background:\s*([^;]+)/.exec(withHover.body)![1]!.trim();
    const fg = /(?:^|;|\s)color:\s*([^;]+)/.exec(withHover.body)?.[1]?.trim() ?? /(?:^|;|\s)color:\s*([^;]+)/.exec(r.body)?.[1]?.trim();
    if (bg === "var(--sel)") assert.equal(fg, "var(--on-sel)", `${sel}: --sel needs --on-sel text on hover`);
    if (bg === "var(--accent)") assert.equal(fg, "var(--on-accent)", `${sel}: --accent needs --on-accent text on hover`);
  }
  const preset = rules.find((r) => r.sel.includes('.team-preset[aria-pressed="true"]:hover:not(:disabled)'));
  assert.ok(preset, "the Team preset has its hover rule");
  assert.match(preset.body, /background:\s*var\(--sel\)/);
  assert.match(preset.body, /color:\s*var\(--on-sel\)/);
  assert.match(preset.body, /filter:\s*none/, "no brightness on top of --sel");
  const card = rules.find((r) => r.sel.includes('.palette-card[aria-checked="true"]:hover:not(:disabled)'));
  assert.ok(card, "the chosen palette card has a hover rule");
  assert.match(card.body, /background:\s*var\(--accent-bg\)/);
});
