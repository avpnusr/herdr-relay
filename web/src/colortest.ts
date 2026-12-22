// Test helpers (not a .test.ts: the runner ignores it) shared by palette.test.ts and contrast.test.ts, so the contrast test does not run the palette tests twice.
// Moved out of palette.test.ts unchanged, parameterised by the CSS text where they read it.
import assert from "node:assert/strict";

export const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the block whose selector is exactly `selector` (first match) in comment-free `css`. */
export function blockOf(css: string, selector: string): Map<string, string> {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = new RegExp(`(?:^|\\n)${esc}\\s*{([^}]*)}`).exec(css)?.[1];
  assert.ok(body !== undefined, `block ${selector} exists`);
  const m = new Map<string, string>();
  for (const d of body.split(";")) {
    const i = d.indexOf(":");
    if (i > 0) m.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
  }
  return m;
}

export function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `not a hex colour: ${hex}`);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const NAMED = "white|black|red|green|blue|yellow|orange|purple|pink|brown|gray|grey|silver|gold|cyan|magenta|aqua|fuchsia|lime|maroon|navy|olive|teal|coral|crimson|indigo|violet|salmon|tomato|khaki|plum|tan|ivory";
/** Colour literals in CSS text: hex, rgb/hsl/hwb/lab/lch/oklab/oklch/color() functions and named colours in a declaration VALUE (transparent, currentColor and color-mix over variables are fine). */
export function colorLiterals(text: string): string[] {
  const out: string[] = text.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/g) ?? [];
  for (const m of text.matchAll(/(?:^|[;{\s])(?:--[\w-]+|[a-z-]+)\s*:\s*([^;{}]*)/g)) {
    const named = m[1].replace(/(?:var|url)\([^)]*\)/g, "").match(new RegExp(`\\b(?:${NAMED})\\b`, "gi"));
    if (named) out.push(...named);
  }
  return out;
}
