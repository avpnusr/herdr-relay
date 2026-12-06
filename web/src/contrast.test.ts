// The readability proof of the terminal backgrounds (spec rev 2): ONE veil of `a` % of --term-bg over the picture, WORST CASE a pure white picture, so the composite per channel
// is c = round(a * term_bg + (1 - a) * 255). Every number is READ from app.css (the unresolved color-mix text: a computed value is color(srgb ...)), so tuning a level cannot drift
// from its proof. A level that fails is raised in the CSS, never relaxed here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, contrast, rgb, stripComments } from "./colortest.ts";

const CSS = stripComments(readFileSync(new URL("app.css", import.meta.url), "utf8"));
const PALETTES = { teal: ':root, [data-palette="teal"]', graphite: '[data-palette="graphite"]', contrast: '[data-palette="contrast"]' } as const;
type Pal = keyof typeof PALETTES;
const LEVELS = ["subtle", "medium", "strong"] as const;
type Level = (typeof LEVELS)[number];
const VEIL_SELECTOR: Record<Level, string> = { subtle: '.main[data-bg][data-dim="subtle"]', medium: ".main[data-bg]", strong: '.main[data-bg][data-dim="strong"]' };
const VEIL_RE = /^color-mix\(in srgb, var\(--term-bg\) (\d+(?:\.\d+)?)%, transparent\)$/;

/** The three levels in percent, read from the `--bg-veil` declarations of the `.main[data-bg]` rules. */
export function veilLevels(css: string): Record<Level, number> {
  const out = {} as Record<Level, number>;
  for (const l of LEVELS) {
    const v = blockOf(css, VEIL_SELECTOR[l]).get("--bg-veil");
    const m = v === undefined ? null : VEIL_RE.exec(v);
    assert.ok(m, `${l}: --bg-veil is color-mix(in srgb, var(--term-bg) N%, transparent)`);
    out[l] = Number(m[1]);
  }
  return out;
}

const hex2 = (n: number): string => Math.round(n).toString(16).padStart(2, "0");
const toHex = (c: readonly number[]): string => `#${c.map(hex2).join("")}`;
/** The veil over a pure white picture. */
export const composite = (termBg: string, pct: number): string => toHex(rgb(termBg).map((c) => Math.round((pct / 100) * c + (1 - pct / 100) * 255)));
/** SGR 2: the foreground at 50 % over the composite. */
export const dimText = (fg: string, bg: string): string => toHex(rgb(fg).map((c, i) => Math.round(0.5 * c + 0.5 * rgb(bg)[i])));

const tokenOf = (css: string, pal: Pal, name: string): string => {
  const v = blockOf(css, PALETTES[pal]).get(name);
  assert.ok(v !== undefined, `${pal} defines ${name}`);
  return v;
};
/** Bright black (8) and black (0) are exempt in every palette: they fail 3.0 opaque already, by design. */
const ANSI = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15];

/** The lowest ANSI contrast (index and ratio) over the composite. */
export function worstAnsi(css: string, pal: Pal, level: Level): { index: number; ratio: number } {
  const c = composite(tokenOf(css, pal, "--term-bg"), veilLevels(css)[level]);
  let worst = { index: -1, ratio: Infinity };
  for (const i of ANSI) { const r = contrast(tokenOf(css, pal, `--ansi-${i}`), c); if (r < worst.ratio) worst = { index: i, ratio: r }; }
  return worst;
}

/** Every failed rule, as text; empty when the CSS is readable. */
export function failures(css: string): string[] {
  const out: string[] = [];
  const lv = veilLevels(css);
  for (const pal of ["teal", "graphite", "contrast"] as const) {
    for (const level of LEVELS) {
      const c = composite(tokenOf(css, pal, "--term-bg"), lv[level]);
      const fg = tokenOf(css, pal, "--term-fg");
      const r = contrast(fg, c);
      if (r < 4.5) out.push(`${pal}/${level}: --term-fg ${r.toFixed(2)} < 4.5`);
      const d = contrast(dimText(fg, c), c);
      if (d < 3) out.push(`${pal}/${level}: dim text ${d.toFixed(2)} < 3`);
      if (pal !== "teal") { const w = worstAnsi(css, pal, level); if (w.ratio < 3) out.push(`${pal}/${level}: --ansi-${w.index} ${w.ratio.toFixed(2)} < 3`); }
    }
  }
  return out;
}

test("the levels: exactly three --bg-veil declarations, all inside .main[data-bg] rules, 0 < a <= 100 and strictly increasing", () => {
  const decls = [...CSS.matchAll(/([^{}]*){[^}]*--bg-veil\s*:/g)].map((m) => m[1].trim());
  assert.deepEqual(decls.sort(), Object.values(VEIL_SELECTOR).sort(), "the veil is defined in ONE place, once per level");
  const lv = veilLevels(CSS);
  for (const l of LEVELS) assert.ok(lv[l] > 0 && lv[l] <= 100, l);
  assert.ok(lv.subtle < lv.medium && lv.medium < lv.strong, JSON.stringify(lv));
});

test("composite math: term_bg #000000 at 78 % over white is #383838 and its contrast against #ffffff is the WCAG number", () => {
  assert.equal(composite("#000000", 78), "#383838");
  // L(56/255) = ((0.2196 + 0.055) / 1.055)^2.4 = 0.0395: (1.05) / (0.0395 + 0.05)
  const l = ((56 / 255 + 0.055) / 1.055) ** 2.4;
  assert.ok(Math.abs(contrast("#ffffff", "#383838") - 1.05 / (l + 0.05)) < 1e-9);
  assert.equal(Math.round(contrast("#ffffff", "#383838") * 100) / 100, 11.73);
  assert.equal(dimText("#ffffff", "#000000"), "#808080");
});

test("every palette and level: --term-fg >= 4.5, dim text >= 3.0, ANSI 1-7 and 9-15 >= 3.0 (graphite and contrast); teal's ANSI is exempt", () => {
  assert.deepEqual(failures(CSS), []);
});

test("MUTATION: the same checker on a copy with the subtle level cut to 30 % fails for graphite (the guard bites)", () => {
  const lv = veilLevels(CSS);
  const bad = CSS.replace(`var(--term-bg) ${lv.subtle}%, transparent)`, "var(--term-bg) 30%, transparent)");
  assert.notEqual(bad, CSS);
  const f = failures(bad);
  assert.ok(f.some((x) => x.startsWith("graphite/subtle")), f.join("; "));
});

// Teal ships xterm's legacy ANSI table, which fails over a white picture (ansi-4/5/1 at 1.4-2.7); it is exempt from the rule but its worst values are pinned, so a drift shows.
const TEAL_ANSI_WORST: Record<Level, { index: number; ratio: number }> = {
  subtle: { index: 5, ratio: 1.4 }, medium: { index: 5, ratio: 1.9 }, strong: { index: 5, ratio: 2.5 },
};
test("teal ANSI: the worst values over a white picture are pinned (snapshot, rounded to 0.1)", () => {
  const got = Object.fromEntries(LEVELS.map((l) => { const w = worstAnsi(CSS, "teal", l); return [l, { index: w.index, ratio: Math.round(w.ratio * 10) / 10 }]; }));
  assert.deepEqual(got, TEAL_ANSI_WORST);
});
