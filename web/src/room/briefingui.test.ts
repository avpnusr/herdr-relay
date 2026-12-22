// lc67 D5: source pins of the briefing view (Briefing.tsx, the page order, room-team.css); the words are tested in briefing.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, colorLiterals, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("Briefing.tsx");
const css = stripComments(read("room-team.css")).replace(/\n[ \t]+/g, "\n");

test("Briefing.tsx: eyebrow, live title, text nodes, real counts, ids; no style, no markup parsing, no option buttons", () => {
  assert.match(src, /<span class="r-brief-eyebrow">Team summary<\/span>/);
  assert.match(src, /<h2 class="r-brief-t" dir="auto" data-testid="briefing-title"><span class="r-brief-tx"><span aria-live="polite">\{b\.titleLead\}<\/span>\{b\.titleAge !== undefined && ` · \$\{b\.titleAge\}`\}<\/span><\/h2>/, "only the lead is live: the age changes every minute [lc67 FX4 S6]");
  assert.equal(src.match(/aria-live/g)?.length, 1);
  assert.match(src, /data-testid="briefing-quote"/);
  assert.match(src, /<span dir="auto">\{b\.quote\.text\}<\/span>/);
  assert.match(src, /data-testid=\{`briefing-stat-\$\{key\}`\}/);
  assert.match(src, /b\.stats\[key\] === 0 \? null/, "a zero count is not shown");
  assert.match(src, /data-testid="room-briefing"/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|dangerouslySetInnerHTML|<Markdown|room-hero-quick|sendQuick/);
});
test("Briefing.tsx: the lead's portrait is 104 calm and 56 with hero items or on a phone; the quote only from a confirmed lead entry, held for the lead pane", () => {
  assert.match(src, /const compact = heroCount > 0 \|\| narrow;/);
  assert.match(src, /size=\{compact \? 56 : 104\}/);
  assert.match(src, /holdLastMessage\(session, leadPane\)/);
  assert.match(src, /entry\?\.status === "ok"/, "loading / none entries make no quote");
  assert.match(src, /lastMessageOf\(last, session, leadPane\)/);
  assert.match(src, /const leadPane = lead\?\.paneId;/, "the held key and the quote are the trusted lead's pane [lc67 FX2]");
  assert.match(src, /useSignal\(lastMessages\)/);
});
test("Briefing.tsx: actions come from briefing.ts; Message goes through the existing onMessage and canMessage; the links are real anchors", () => {
  assert.match(src, /canMessage\(lead, running\)/);
  assert.match(src, /const lead = briefLead\(cards, leadCard\);/, "the send path and the quote use the trusted lead card [lc67 FX2]");
  assert.doesNotMatch(src, /cards\.find\(\(c\) => c\.role === "lead"\)/, "no self-reported role picks the lead here");
  assert.match(src, /leadCard\?: Card/);
  assert.match(src, /onClick=\{\(\) => onMessage\?\.\(lead\)\}/);
  assert.match(src, /ideasHref\(session\)/);
  assert.match(src, /roomMessagesHref\(session\)/);
  assert.match(src, /a\.key === "progress" \? timelineHref : /, "[lc76 p1] 'View recent progress' opens the timeline");
  assert.match(src, /\{stat\("needs"\)\}\{stat\("working"\)\}\{stat\("waiting"\)\}\{stat\("finished"\)\}\{stat\("idle"\)\}/);
  assert.match(src, /key === "needs" \? \(b\.stats\.needs === 1 \? "needs you" : "need you"\) : key/);
  assert.match(src, /<a key=\{a\.key\} class=\{`r-btn\$\{a\.key === "results" \? " is-primary" : ""\}`\}/);
});
test("RoomPage.tsx: Briefing first (ready, no view), the hero count is the hero's own, the assignments are the queue answer's of THIS session", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /const heroAll = useMemo\(\(\) => \(tree === undefined \? \[\] : heroItemsFor\(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden\)\), \[tree, now, qa, leadPane, last, hidden\]\);/);
  assert.match(page, /assignments=\{qa\?\.session === session \? qa\.a\.assignments \?\? \[\] : \[\]\}/);
  assert.match(page, /<Briefing session=\{session\} cards=\{cards\} heroCount=\{heroAll\.length\}/);
  assert.match(page, /<Briefing [^>]*\{\.\.\.\(leadCard !== undefined \? \{ leadCard \} : \{\}\)\}/, "the trusted lead card (by feed.leadPane) goes to the briefing too [lc67 FX2]");
  assert.doesNotMatch(page, /<AttentionCard [^>]*onMessage/);
});
test("room-team.css: every tone tints the box with a token; the text is clamped and isolated; the actions stack under the body on narrow pages", () => {
  const bg = (sel: string): string | undefined => blockOf(css, sel).get("background");
  assert.equal(bg(".r-brief.is-calm"), "var(--calm-bg)");
  assert.equal(bg(".r-brief.is-work"), "var(--task-blue)");
  assert.equal(bg(".r-brief.is-wait"), "var(--task-lav)");
  assert.equal(bg(".r-brief.is-done"), "var(--task-mint)");
  assert.equal(bg(".r-brief.is-attn"), "var(--attn-bg)");
  const t = blockOf(css, ".r-brief-t, .r-brief-l, .r-brief-q");
  assert.equal(t.get("overflow"), "hidden");
  assert.equal(t.get("overflow-wrap"), "anywhere");
  assert.equal(t.get("unicode-bidi"), "isolate");
  assert.match(css, /\n\.r-brief-t\s*{\s*-webkit-line-clamp:\s*3;/);
  assert.match(css, /\n\.r-brief-l\s*{\s*-webkit-line-clamp:\s*4;/); // progress and decisions wrap (spec §15.5)
  assert.match(css, /\n\.r-brief-q\s*{\s*-webkit-line-clamp:\s*2;/);
  assert.match(css, /@media \(max-width: 1180px\)\s*{\s*\.r-brief\s*{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)[^}]*}\s*\.r-brief-act\s*{[^}]*grid-column:\s*1 \/ -1/);
  assert.match(css, /@media \(max-width: 719px\)\s*{\s*\.r-brief\s*{/);
  assert.equal(blockOf(css, ".r-brief-act .r-btn").get("text-decoration"), "none", "the anchors are not underlined");
  assert.equal(blockOf(css, ".r-brief").get("transition")?.includes("opacity"), false);
  assert.deepEqual(colorLiterals(css), [], "tokens only");
  assert.doesNotMatch(css, /!important|font-size:\s*[\d.]+px/);
});
