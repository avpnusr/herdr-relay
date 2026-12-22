// lc67-c1-t2: the shared parts (Button, IconButton, Chip, Card, SectionHeader) and ui.css. The repo has no JSX render helper and node cannot import .tsx, so the pure
// class logic lives in uiview.ts (tested for real) and the components are pinned as source text, like the rest of the UI tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, colorLiterals, contrast, stripComments } from "../colortest.ts";
import { cssFile, cssSource } from "../csssource.ts";
import { ICON_PATHS } from "../room/icons.ts";
import { SIZES, TONES, VARIANTS, buttonClass, cardClass, chipClass, cx } from "./uiview.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const ui = read("ui.css");
const uiPlain = stripComments(ui);
const COMPONENTS = ["Button", "IconButton", "Chip", "Card", "SectionHeader"] as const;

test("uiview: the variants, sizes and tones are the briefed lists", () => {
  assert.deepEqual([...VARIANTS], ["primary", "secondary", "ghost", "danger"]);
  assert.deepEqual([...SIZES], ["sm", "md"]);
  assert.deepEqual([...TONES], ["neutral", "work", "done", "attn", "err", "pause", "accent"]);
});

test("uiview: cx joins the truthy parts", () => {
  assert.equal(cx("a", undefined, "", false, "b"), "a b");
});

test("uiview: buttonClass defaults to secondary/md, adds the extra class, and falls back for a value outside the lists", () => {
  assert.equal(buttonClass(), "ui-btn ui-btn-secondary ui-btn-md");
  assert.equal(buttonClass("primary", "sm", "mine"), "ui-btn ui-btn-primary ui-btn-sm mine");
  for (const v of VARIANTS) assert.match(buttonClass(v), new RegExp(`ui-btn-${v}\\b`));
  assert.equal(buttonClass("nope" as never, "huge" as never), "ui-btn ui-btn-secondary ui-btn-md");
});

test("uiview: chipClass carries the tone (neutral by default); cardClass has no tone class for neutral, the tone class for the others", () => {
  assert.equal(chipClass(), "ui-chip ui-tone-neutral");
  for (const t of TONES) assert.equal(chipClass(t), `ui-chip ui-tone-${t}`);
  assert.equal(chipClass("nope" as never), "ui-chip ui-tone-neutral");
  assert.equal(cardClass(), "ui-card");
  assert.equal(cardClass("neutral"), "ui-card");
  assert.equal(cardClass("attn", "x"), "ui-card ui-tone-attn x");
  assert.equal(cardClass("nope" as never), "ui-card");
});

for (const name of COMPONENTS) {
  test(`${name}.tsx: under 60 lines, no style attribute, no innerHTML, classes come from uiview.ts`, () => {
    const src = read(`${name}.tsx`);
    assert.ok(src.split("\n").length < 60, `${name} is ${src.split("\n").length} lines`);
    assert.doesNotMatch(src, /\bstyle\s*=|innerHTML|dangerouslySetInnerHTML/);
    assert.match(src, /from "\.\/uiview\.ts"/);
    assert.match(src, new RegExp(`export function ${name}\\b`));
  });
}

test("Button: variant + size + optional href (an <a>), type=button by default, disabled and onClick forwarded", () => {
  const src = read("Button.tsx");
  assert.match(src, /variant\?: Variant/);
  assert.match(src, /size\?: Size/);
  assert.match(src, /href\?: string/);
  assert.match(src, /<a\b[^>]*href=\{href\}/);
  assert.match(src, /type = "button"/);
  assert.match(src, /<button\b[^>]*type=\{type\}/);
  assert.match(src, /buttonClass\(/);
  assert.match(src, /\.\.\.rest/, "data-testid and aria-* pass through");
});

test("IconButton: label is REQUIRED (it becomes aria-label and the tooltip), the icon is an existing icon name, it is a real <button type=button>", () => {
  const src = read("IconButton.tsx");
  assert.match(src, /label: string;/, "no `?`: a call without a label does not compile");
  assert.match(src, /icon: IconName/);
  assert.match(src, /aria-label=\{label\}/);
  assert.match(src, /title=\{label\}/);
  assert.match(src, /<button\b[^>]*type="button"/);
  assert.match(src, /<Icon name=\{icon\}/);
  assert.ok(Object.keys(ICON_PATHS).length >= 13, "icons.ts is the source of the names");
});

test("Chip: a quiet <span> (not a control), tone + optional icon, the text is the children (never colour alone)", () => {
  const src = read("Chip.tsx");
  assert.match(src, /<span\b[^>]*class=\{chipClass\(/);
  assert.doesNotMatch(src, /<button|onClick|href/);
  assert.match(src, /icon\?: IconName/);
  assert.match(src, /tone\?: Tone/);
});

test("Card: tone + `as` (div, section, article, li), SectionHeader: title, optional count, children slot, a real heading", () => {
  const card = read("Card.tsx");
  assert.match(card, /as\?: "div" \| "section" \| "article" \| "li"/);
  assert.match(card, /tone\?: Tone/);
  const sec = read("SectionHeader.tsx");
  assert.match(sec, /title: string/);
  assert.match(sec, /count\?: number/);
  assert.match(sec, /children\?: ComponentChildren/);
  assert.match(sec, /as\?: "h2" \| "h3"/);
});

test("ui.css: one header comment line naming the cascade order, under 300 lines, every selector is .ui- prefixed, no @import, no !important, no colour literal", () => {
  const first = ui.split("\n")[0];
  assert.match(first, /^\/\* .*\*\/$/);
  assert.match(first, /order/i);
  assert.ok(ui.split("\n").length < 300);
  for (const m of uiPlain.matchAll(/(?:^|})\s*([^{}@]+?)\s*{/g)) {
    for (const sel of m[1].split(",")) assert.match(sel.trim(), /^\.ui-/, `selector ${sel.trim()}`);
  }
  assert.doesNotMatch(uiPlain, /@import|!important/);
  assert.deepEqual(colorLiterals(uiPlain), []);
  assert.doesNotMatch(uiPlain, /font-size:\s*[\d.]+px/, "type is in rem tokens");
});

test("ui.css: every variant, size, tone and part has a rule", () => {
  for (const v of VARIANTS) assert.match(uiPlain, new RegExp(`\\.ui-btn-${v}\\s*{`), v);
  for (const s of SIZES) assert.match(uiPlain, new RegExp(`\\.ui-btn-${s}\\s*{`), s);
  for (const t of TONES) assert.match(uiPlain, new RegExp(`^\\.ui-tone-${t}\\s*{[^}]*--ui-fg:[^}]*--ui-bg:`, "m"), `the ${t} tone sets --ui-fg and --ui-bg`);
  for (const c of [".ui-ibtn", ".ui-chip", ".ui-card", ".ui-sec", ".ui-sec-title", ".ui-sec-count", ".ui-sec-slot"]) assert.match(uiPlain, new RegExp(`${c.replace(".", "\\.")}\\s*[{,]`), c);
});

test("ui.css: focus ring from tokens on the controls; phone tap target is 44px (2.75rem) at the 719px breakpoint and --tap on touch", () => {
  assert.match(uiPlain, /\.ui-btn:focus-visible,\s*\.ui-ibtn:focus-visible\s*{[^}]*outline:\s*3px solid var\(--accent\)/);
  assert.match(uiPlain, /@media \(max-width:\s*719px\)\s*{[^}]*\.ui-btn[^}]*\.ui-ibtn[^}]*min-height:\s*2\.75rem/);
  assert.match(uiPlain, /\.ui-btn\s*{[^}]*min-height:\s*max\(2\.5rem,\s*var\(--tap\)\)/);
  assert.match(uiPlain, /\.ui-ibtn\s*{[^}]*min-height:\s*max\(2\.5rem,\s*var\(--tap\)\)[^}]*min-width:\s*max\(2\.5rem,\s*var\(--tap\)\)/);
});

test("ui.css: the hover rules beat base.css's generic button:hover (higher specificity, inside hover: hover)", () => {
  assert.match(uiPlain, /@media \(hover: hover\)\s*{[^@]*\.ui-btn-secondary:hover:not\(:disabled\)/);
  assert.match(uiPlain, /\.ui-btn-primary:hover:not\(:disabled\)/);
  assert.match(uiPlain, /\.ui-btn-danger:hover:not\(:disabled\)/);
});

test("ui.css transitions: only --dur-* tokens, and reduced motion is covered by the existing blanket rule in chrome.css (ui.css adds no second block)", () => {
  const transitions = [...uiPlain.matchAll(/transition:\s*([^;}]+)/g)].map((m) => m[1]);
  assert.ok(transitions.length >= 1, "ui.css has transitions");
  for (const t of transitions) for (const part of t.split(/,(?![^(]*\))/)) assert.match(part, /var\(--dur-[123]\)/, `each transitioned property uses a --dur token: ${part.trim()}`);
  assert.doesNotMatch(uiPlain, /prefers-reduced-motion/);
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)}\s*(?:\n|$)/.exec(stripComments(cssFile("chrome.css")))?.[1] ?? "";
  assert.match(rm, /\*\s*{[^}]*transition:\s*none\s*!important/);
  assert.ok(cssSource().indexOf(".ui-btn") < cssSource().indexOf("transition: none !important"), "ui.css comes before the rule, which is !important anyway");
});

for (const id of ["light", "dark", "contrast"] as const) {
  test(`${id}: --fg and --muted read on every tone surface a Card or Chip can carry (4.5 : 1), and the chip's own text/ground pairs too`, () => {
    const sel = { light: ':root, [data-palette="light"], [data-palette="auto"]', dark: '[data-palette="dark"]', contrast: '[data-palette="contrast"]' }[id];
    const p = blockOf(stripComments(cssSource()), sel);
    const v = (n: string): string => p.get(n) ?? assert.fail(`${id} lacks ${n}`);
    const low: string[] = [];
    const need = (a: string, b: string) => { const r = contrast(v(a), v(b)); if (r < 4.5) low.push(`${a} on ${b}: ${r.toFixed(2)}`); };
    for (const t of ["work", "done", "attn", "err", "pause", "idle"]) { need("--fg", `--${t}-bg`); need("--muted", `--${t}-bg`); need(`--${t}`, `--${t}-bg`); }
    need("--fg", "--accent-bg"); need("--muted", "--accent-bg"); need("--accent-fg", "--accent-bg");
    need("--on-accent", "--accent"); need("--on-danger", "--danger-bg"); need("--muted", "--surface"); need("--fg", "--surface");
    assert.deepEqual(low, []);
  });
}
