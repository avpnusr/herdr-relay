// Source rules of the Team Room stylesheets [lc62]: every room CSS file lives inside `.room` / `.r-` (no collision with the app CSS), rem type, no webfont, reduced motion off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("./", import.meta.url);
const files = readdirSync(dir).filter((n) => n.endsWith(".css"));
const read = (f: string): string => readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const room = read("room.css");
const base = readFileSync(new URL("../base.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The selector lists of every rule (nested @media ok), keyframe steps skipped. */
function selectors(text: string): string[] {
  const out: string[] = [];
  const walk = (src: string, inKeyframes: boolean): void => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf("{", i);
      if (open < 0) break;
      const head = src.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < src.length && depth > 0) { if (src[j] === "{") depth++; else if (src[j] === "}") depth--; j++; }
      const body = src.slice(open + 1, j - 1);
      if (head.startsWith("@")) { if (/^@(media|supports|container)/.test(head)) walk(body, false); else if (/^@(-\w+-)?keyframes/.test(head)) { /* steps are not selectors */ } }
      else if (!inKeyframes) out.push(...splitTop(head));
      i = j;
    }
  };
  walk(text, false);
  return out;
}
/** The text outside every `@media (prefers-reduced-motion: reduce) { ... }` block. */
function withoutReducedMotion(text: string): string {
  const at = text.indexOf("@media (prefers-reduced-motion: reduce)");
  if (at < 0) return text;
  const open = text.indexOf("{", at);
  let depth = 1;
  let j = open + 1;
  while (j < text.length && depth > 0) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
  return text.slice(0, at) + withoutReducedMotion(text.slice(j));
}

/** Split a selector list on the commas that are not inside parentheses (`:where(a, b)` is one selector). */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const c of list) {
    if (c === "(") depth++;
    else if (c === ")") depth--;
    if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

test("there is a room.css and the parser sees its rules", () => {
  assert.ok(files.includes("room.css"));
  assert.ok(selectors(room).length > 20);
});
test("every selector of every room stylesheet starts with .room or .r-", () => {
  for (const f of files) for (const sel of selectors(read(f))) assert.match(sel, /^\.(room|r-)/, `${f}: ${sel}`);
});
test("no font-size in px, no !important outside the reduced-motion block", () => {
  for (const f of files) {
    const t = read(f);
    assert.doesNotMatch(t, /font-size\s*:[^;}]*\bpx\b/, `${f} font-size in px`);
    assert.doesNotMatch(withoutReducedMotion(t), /!important/, `${f} !important`);
  }
});
test("no webfont, no import, no remote url in the room stylesheets", () => {
  for (const f of files) assert.doesNotMatch(read(f), /@font-face|@import|url\(\s*["']?(https?:|data:|\/\/)/i, f);
});
test(".room: the global tokens (no colour scheme or token of its own), no base rules of its own, a focus ring and the reduced-motion block", () => {
  const root = /(?:^|\n)\.room\s*{([^}]*)}/.exec(room)?.[1] ?? "";
  assert.doesNotMatch(root, /color-scheme/, "the palette decides the colour scheme");
  assert.doesNotMatch(root, /--r-(?!lv\b)[\w-]+\s*:/, "no token of its own: the room reads the app tokens (--bg, --surface, --accent ...)");
  assert.doesNotMatch(root, /font-family|box-sizing/, "the UI font and the box model are global now (base.css, lc63 T1a-2b)");
  assert.match(root, /background:\s*var\(--bg\)/);
  assert.match(root, /color:\s*var\(--fg\)/);
  assert.match(root, /font-size:\s*0\.9375rem/);
  assert.doesNotMatch(room, /var\(--r-(?!lv\b)/, "no --r-* token is read any more");
  assert.doesNotMatch(room, /\.room :focus-visible|\.room :where|\.room \*, \.room \*::before/, "the focus ring and the control fonts are global rules in base.css");
  assert.match(base, /(?:^|\n):focus-visible\s*{[^}]*outline:\s*3px solid var\(--accent\)/);
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)}\s*}/.exec(room)?.[1] ?? "";
  assert.match(rm, /\.room, \.room \*/);
  assert.match(rm, /animation:\s*none\s*!important/);
  assert.match(rm, /transition:\s*none\s*!important/);
});
test("the light palette carries the mock-up's values (the room looks the same in light as before the theme) and the shape tokens exist", () => {
  const light = /(?:^|\n):root, \[data-palette="light"\], \[data-palette="auto"\]\s*{([^}]*)}/.exec(base)?.[1] ?? "";
  const plain = /(?:^|\n):root\s*{([^}]*)}/.exec(base)?.[1] ?? "";
  const want: Record<string, string> = {
    "--bg": "#FFFCFA", "--surface": "#FFFFFF", "--line": "#EDE7E2", "--line-strong": "#DDD5CE", "--fg": "#17171C", "--faint": "#8B8D99", // lc67 retune: lines, ink and faint text from the 2.0 mock-up
    "--accent": "#1234ED", "--accent-strong": "#0B26C4", "--accent-bg": "#E9EDFF", "--banner-bg": "#FFF2D2", "--banner-fg": "#8A5A00", "--banner-line": "#F6DFA3",
  };
  for (const [k, v] of Object.entries(want)) assert.match(light, new RegExp(`${k}:\\s*${v}\\s*;`, "i"), k);
  for (const [k, v] of Object.entries({ "--radius-card": "22px", "--radius-hero": "26px", "--radius-ctl": "12px" })) assert.match(plain, new RegExp(`${k}:\\s*${v}\\s*;`), k);
  for (const k of ["--shadow-card", "--shadow-card-h"]) assert.match(light, new RegExp(`${k}:\\s*[^;]+;`), k);
  assert.match(plain, /--ease:\s*[^;]+;/);
});
test("every chip state class exists, there is no error state, the dot and the buttons exist", () => {
  for (const s of ["working", "input", "waiting", "idle", "done", "blocked", "paused", "unknown"]) assert.match(room, new RegExp(`\\.r-s-${s}\\s*{`), s);
  assert.doesNotMatch(room, /\.r-s-error/);
  assert.doesNotMatch(room, /\.r-s-queued/, "[lc67 D3b] the queued state is retired");
  assert.match(room, /\.r-chip i\s*{/);
  assert.match(room, /\.r-btn\s*{[^}]*min-height:\s*44px/);
  assert.match(room, /\.r-btn\.is-primary\s*{/);
  assert.match(room, /\.r-btn\.is-sm\s*{[^}]*min-height:\s*36px/);
  assert.match(room, /\.r-btn:disabled\s*{/);
  assert.match(room, /\.r-visually-hidden\s*{/);
  assert.match(room, /\.r-link\s*{/);
});
test("the four avatar keyframes exist and each state class uses one", () => {
  for (const k of ["r-bob", "r-nudge", "r-breathe", "r-pop"]) assert.match(room, new RegExp(`@keyframes ${k}\\s*{`), k);
  assert.match(room, /\.r-av\s*{[^}]*object-fit:\s*contain/);
  assert.match(room, /\.r-av\.is-working\s*{[^}]*animation:[^;]*r-bob/);
  assert.match(room, /\.r-av\.is-waiting,\s*\.r-av\.is-input\s*{[^}]*animation:[^;]*r-nudge/);
  assert.match(room, /\.r-av\.is-idle\s*{[^}]*animation:[^;]*r-breathe/);
  assert.match(room, /\.r-av\.is-done\.is-fresh\s*{[^}]*animation:[^;]*r-pop/);
});
// lc76-p0 (design E): each state chip takes its status-language pair; the contrast of those pairs is held in palette.test.ts.
test("state chips use the 2.0 status tokens: working blue, needs-you strong amber, the rest their own pair", () => {
  const all = files.map(read).join("\n");
  const want: Record<string, [string, string]> = {
    working: ["--work-bg", "--work"], done: ["--done-bg", "--done"], waiting: ["--attn-bg", "--attn"], input: ["--attn-strong", "--on-attn"], ask: ["--attn-strong", "--on-attn"],
    blocked: ["--err-bg", "--err"], paused: ["--pause-bg", "--pause"], idle: ["--idle-bg", "--idle"], unknown: ["--idle-bg", "--idle"],
  };
  for (const [state, [bg, fg]] of Object.entries(want)) {
    const rules = [...all.matchAll(new RegExp(`(?:^|\\n)\\.r-s-${state}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1].trim());
    assert.deepEqual(rules, [`--c-bg: var(${bg}); --c-fg: var(${fg});`], state);
  }
});
