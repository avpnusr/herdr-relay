// lc67-c1-t3: the avatar's state badge and halo. Avatar.tsx cannot be imported by node: pinned as source text, like roster.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const av = read("Avatar.tsx");
const css = stripComments(read("room.css"));
const BADGES = ["work", "done", "attn", "pause", "err"];

test("Avatar.tsx: an optional badge of the five state names; without it the output is the same <img> as before", () => {
  assert.match(av, /badge\?: "work" \| "done" \| "attn" \| "pause" \| "err" \}/);
  assert.match(av, /class=\{`r-av is-\$\{card\.state\}`\}/, "the img keeps its class");
  assert.match(av, /alt=\{`\$\{card\.label\}, \$\{card\.role\}`\}/, "and its alt");
  assert.match(av, /badge === undefined\) return img/, "no badge: the bare img, no wrapper");
});

test("Avatar.tsx: the badge is a decorative span `av-badge av-badge-<x>` in a wrapper", () => {
  assert.match(av, /<span class="r-av-wrap"/);
  assert.match(av, /<span class=\{`av-badge av-badge-\$\{badge\}`\} aria-hidden="true" \/>/);
  assert.doesNotMatch(av, /\sstyle=|innerHTML|data-testid/);
});

test("room.css: one rule per badge colour on tokens, a ring, a CSS-drawn glyph; no colour literal", () => {
  for (const b of BADGES) assert.match(css, new RegExp(`\\.r-av-wrap \\.av-badge-${b}\\s*{[^}]*--b-fg:\\s*var\\(--${b}\\)[^}]*--b-bg:\\s*var\\(--${b}-bg\\)`), b);
  const base = /\.r-av-wrap \.av-badge\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(base, /position:\s*absolute/);
  assert.match(base, /background:\s*var\(--b-bg\)/);
  assert.match(base, /border:[^;]*var\(--b-fg\)/);
  assert.match(base, /color:\s*var\(--b-fg\)/);
  assert.match(base, /width:\s*1\.25rem/);
  for (const b of BADGES) assert.match(css, new RegExp(`\\.r-av-wrap \\.av-badge-${b}::after\\s*{\\s*content:`), `${b} glyph`);
  assert.deepEqual(colorLiterals(css.slice(css.indexOf(".r-av-wrap"))), []);
});

test("room.css: the halo of a working avatar and of one that needs somebody is a drop-shadow on the T1 halo tokens", () => {
  assert.match(css, /\.r-av\.is-working\s*{[^}]*filter:\s*drop-shadow\([^)]*var\(--halo-work\)/);
  assert.match(css, /\.r-av\.is-waiting,\s*\.r-av\.is-input,\s*\.r-av\.is-blocked\s*{[^}]*filter:\s*drop-shadow\([^)]*var\(--halo-attn\)/);
  assert.doesNotMatch(css, /\.r-av\.is-(?!working|waiting|input|blocked|idle|done)\w+/, "no new state class names");
});

test("room.css: the badge needs no motion", () => {
  const b = css.slice(css.indexOf(".r-av-wrap"), css.indexOf(".r-av-wrap") + 1800);
  assert.doesNotMatch(b, /animation|transition/);
});
