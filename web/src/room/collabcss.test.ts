// lc67 E5: source pins of room-collab.css (the panel's stylesheet) and the list of room stylesheets the tests scan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../colortest.ts";
import { roomCssSource } from "../csssource.ts";

const css = stripComments(readFileSync(new URL("room-collab.css", import.meta.url), "utf8"));
const flat = css.replace(/\n[ \t]+/g, "\n");
/** The body of the first rule with exactly this selector (outside media: at the start of a line). */
const rule = (sel: string): string => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{([^}]*)}`).exec(flat)?.[1] ?? "";
const media = (q: string): string => [...flat.matchAll(new RegExp(`@media ${q.replace(/[()]/g, "\\$&")}\\s*{`, "g"))].map((m) => {
  let depth = 1; let j = (m.index ?? 0) + m[0].length;
  while (j < flat.length && depth > 0) { if (flat[j] === "{") depth++; else if (flat[j] === "}") depth--; j++; }
  return flat.slice((m.index ?? 0) + m[0].length, j - 1);
}).join("\n");

test("roomCssSource reads the panel's stylesheet too (the colour and palette tests scan it)", () => {
  assert.ok(roomCssSource().includes(".r-co-main"));
});

test("every selector is .r-co* or the aside/body slots; tokens only (no colour literal), rem type, no !important, no own reduced-motion block", () => {
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "no colour literal");
  assert.doesNotMatch(css, /font-size\s*:[^;}]*\bpx\b/);
  assert.doesNotMatch(css, /!important|prefers-reduced-motion|@keyframes/);
  for (const m of flat.matchAll(/(?:^|\n|})\s*([^@{}\n][^{}]*){/g)) for (const s of m[1].split(",")) assert.match(s.trim(), /^\.(r-co|r-now-body|r-now-aside)/, s);
});

test("layout [lc76]: one column (the panel below Working now); above 1180 px beside it, 3fr/2fr for one or two cards, 1fr and a growing panel for more; no order trick", () => {
  assert.match(rule(".r-now-body"), /display:\s*grid/);
  assert.match(rule(".r-now-body"), /grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  const wide = media("(min-width: 1181px)");
  assert.match(wide, /\.r-now-body:has\(> \.r-now\):has\(> \.r-now-aside > \.r-co\)\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*3fr\)\s*minmax\(0,\s*2fr\)/);
  assert.match(wide, /\.r-now-body\.is-many:has\(> \.r-now\):has\(> \.r-now-aside > \.r-co\)\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*clamp\(22rem,\s*22vw,\s*30rem\)/);
  assert.doesNotMatch(css, /[;{\s]order:|is-few|r-co-extra|r-co-wide|r-co-narrow/);
  assert.match(css, /\.r-now-body:has\(> \.r-now-aside:empty:only-child\)\s*{\s*display:\s*none/);
});

test("touch: row button and the three actions are 44 px (2.75rem) on a phone", () => {
  const phone = media("(max-width: 719px)");
  assert.match(phone, /\.r-co-main\s*{[^}]*min-height:\s*(2\.75rem|44px)/);
  assert.match(phone, /\.r-co-act\s*{[^}]*min-height:\s*(2\.75rem|44px)/);
});

test("touch of any width: the actions are 44 px under (pointer: coarse)", () => {
  assert.match(media("(pointer: coarse)"), /\.r-co-act\s*{[^}]*min-height:\s*2\.75rem/);
});

test("the row: one clamp of the sentence to two lines, isolated and breakable; the avatars are fixed size; the waiting line is dashed", () => {
  const t = rule(".r-co-text");
  assert.match(t, /-webkit-line-clamp:\s*2/);
  assert.match(t, /overflow:\s*hidden/);
  assert.match(t, /overflow-wrap:\s*anywhere/);
  assert.match(t, /unicode-bidi:\s*isolate/);
  assert.match(flat, /\.r-co-row\.is-waiting \.r-co-line\s*{[^}]*(dashed|repeating-linear-gradient)/);
  assert.match(flat, /\.r-co-main \.r-av\s*{[^}]*width:\s*(32px|2rem)/);
});

test("the packet: the strip's travel keyframes on a new row (no own keyframes, motion off by the blanket rule)", () => {
  assert.match(flat, /\.r-co-row\.is-new \.r-ho-pk\s*{[^}]*animation:[^;]*r-travel/);
});

test("late rows: a token tint and an own line, not a colour literal; focus ring is the shared rule (none redefined)", () => {
  assert.match(flat, /\.r-co-row\.is-late[^{]*{[^}]*var\(--(attn|warn)/);
  assert.doesNotMatch(css, /outline\s*:/, "the shared :focus-visible rule draws the ring");
});

test("the panel is a card in the hand tokens; the file stays small", () => {
  assert.match(rule(".r-co"), /background:\s*var\(--hand-bg\)/);
  assert.match(rule(".r-co"), /border:\s*1px solid var\(--hand-line\)/);
  assert.ok(css.split("\n").length <= 200);
});
