// lc76 "While you were away": source pins of AwayPanel.tsx and its place in the briefing (no render library); the mark and the lines are tested in away.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("AwayPanel.tsx");
const css = stripComments(read("room-brief.css")).replace(/\n[ \t]+/g, "\n");

test("AwayPanel: one disclosure button with the counted sentence, opened in place; closing it or 'Mark as read' marks it read; a link to the full activity; text nodes only", () => {
  assert.match(src, /aria-expanded=\{open\}/);
  assert.match(src, /\{`While you were away: \$\{u\.summary\}`\}/);
  assert.match(src, /data-testid="away-toggle"/);
  assert.match(src, /data-testid="away-read"/);
  assert.match(src, /onClick=\{\(\) => \(open \? read\(\) : setOpen\(true\)\)\}/);
  assert.match(src, /href=\{timelineHref\}>Full activity<\/a>/);
  assert.match(src, /if \(away === undefined \|\| u === undefined \|\| u\.count === 0\) return null;/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|<Markdown|everything|all updates/i);
});

test("lc85: a line opens its agent's Overview, the lead's question the conversation of the trusted lead; no card, no button", () => {
  assert.match(src, /const card = l\.ask === true \? leadCard \?\? cardOf\(cards, l\.role\) : cardOf\(cards, l\.role\);/);
  assert.match(src, /onClick=\{\(\) => onOpen\(card, l\.ask === true \? "conversation" : "overview"\)\}/);
  assert.match(src, /card !== undefined && onOpen !== undefined/);
  assert.match(css, /\.r-away-open\s*{[^}]*min-height:\s*2\.75rem/);
  assert.match(css, /\.r-away-open\s*{[^}]*justify-content:\s*flex-start/, "short rows start where the long ones do");
  assert.match(css, /\.r-away-btn\s*{[^}]*border-radius:\s*var\(--radius-ctl\)/, "the sentence wraps: no pill");
});

test("lc85 F4: the open panel offers the waiting or finished results (when there are some) and the decision inbox (while something waits)", () => {
  assert.match(src, /\{\(u\.results > 0 \|\| resultHref !== undefined\) && <a class="r-link" data-testid="away-results" href=\{resultHref \?\? roomQueueHref\(session\)\}>\{resultHref === undefined \? "See completed work" : "Review results"\}<\/a>\}/);
  assert.match(src, /\{decisions > 0 && <a class="r-link" data-testid="away-decision" href=\{roomDecisionsHref\(session\)\}>Open decision<\/a>\}/);
  assert.match(css, /\.r-away-foot \.r-link\s*{[^}]*min-height:\s*2\.75rem/);
});

test("AwayPanel: browserStore, the server clock; left = hidden, pagehide or unmounted while visible; back = visible again; nothing polls", () => {
  assert.match(src, /browserStore\(\)/);
  assert.match(src, /nowMs\(\)/);
  for (const ev of ["visibilitychange", "pagehide"]) assert.match(src, new RegExp(`addEventListener\\("${ev}"`), ev);
  for (const ev of ["visibilitychange", "pagehide"]) assert.match(src, new RegExp(`removeEventListener\\("${ev}"`), ev);
  assert.doesNotMatch(src, /setInterval|setTimeout|Date\.now/);
});

test("the panel lives inside the briefing: the page hands it over as its child, per session", () => {
  assert.match(read("RoomPage.tsx"), /<AwayPanel key=\{session\} session=\{session\} cards=\{cards\} decisions=\{decisionList\.filter\(\(d\) => d\.kind !== "result"\)\.length\} onOpen=\{openCard\} resultHref=\{firstResult\} \{\.\.\.\(leadCard !== undefined \? \{ leadCard \} : \{\}\)\} \{\.\.\.\(awayQueue !== undefined \? \{ queue: awayQueue, queueAt: qa!\.at \} : \{\}\)\} \/>\s*<\/Briefing>/);
  assert.match(read("Briefing.tsx"), /\{children\}/);
});

test("CSS: 44 px targets on a phone, the lines wrap and are isolated", () => {
  assert.equal(blockOf(css, ".r-away-text").get("unicode-bidi"), "isolate");
  assert.equal(blockOf(css, ".r-away-text").get("overflow-wrap"), "anywhere");
  assert.match(css, /\.r-away-btn\s*{[^}]*min-height:\s*2\.75rem/);
});
