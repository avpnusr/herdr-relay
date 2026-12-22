// lc76 "While you were away": source pins of AwayPanel.tsx and its place in the briefing (no render library); the mark and the lines are tested in away.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("AwayPanel.tsx");
const css = stripComments(read("room-team.css")).replace(/\n[ \t]+/g, "\n");

test("AwayPanel: one disclosure button with the count, opened in place; closing it or 'Mark as read' marks it read; a link to the full activity; text nodes only", () => {
  assert.match(src, /aria-expanded=\{open\}/);
  assert.match(src, /While you were away, \$\{u\.count\} update\$\{u\.count === 1 \? "" : "s"\}/);
  assert.match(src, /data-testid="away-toggle"/);
  assert.match(src, /data-testid="away-read"/);
  assert.match(src, /onClick=\{\(\) => \(open \? read\(\) : setOpen\(true\)\)\}/);
  assert.match(src, /href=\{timelineHref\}>Full activity<\/a>/);
  assert.match(src, /if \(away === undefined \|\| u === undefined \|\| u\.count === 0\) return null;/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|<Markdown|everything|all updates/i);
});

test("AwayPanel: browserStore, the server clock; left = hidden, pagehide or unmounted while visible; back = visible again; nothing polls", () => {
  assert.match(src, /browserStore\(\)/);
  assert.match(src, /nowMs\(\)/);
  for (const ev of ["visibilitychange", "pagehide"]) assert.match(src, new RegExp(`addEventListener\\("${ev}"`), ev);
  for (const ev of ["visibilitychange", "pagehide"]) assert.match(src, new RegExp(`removeEventListener\\("${ev}"`), ev);
  assert.doesNotMatch(src, /setInterval|setTimeout|Date\.now/);
});

test("the panel lives inside the briefing: the page hands it over as its child, per session", () => {
  assert.match(read("RoomPage.tsx"), /<AwayPanel key=\{session\} session=\{session\} cards=\{cards\} \{\.\.\.\(qa\?\.session === session \? \{ queue: qa\.a, queueAt: qa\.at \} : \{\}\)\} \/>\s*<\/Briefing>/);
  assert.match(read("Briefing.tsx"), /\{children\}/);
});

test("CSS: 44 px targets on a phone, the lines wrap and are isolated", () => {
  assert.equal(blockOf(css, ".r-away-text").get("unicode-bidi"), "isolate");
  assert.equal(blockOf(css, ".r-away-text").get("overflow-wrap"), "anywhere");
  assert.match(css, /\.r-away-btn\s*{[^}]*min-height:\s*2\.75rem/);
});
