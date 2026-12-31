// lc67 D5: source pins of the briefing view (Briefing.tsx, the page order, room-brief.css); the words are tested in briefing.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, colorLiterals, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("Briefing.tsx");
const css = stripComments(read("room-brief.css")).replace(/\n[ \t]+/g, "\n");

test("Briefing.tsx: eyebrow, live title, text nodes, ids, no count row; no style, no markup parsing, no option buttons", () => {
  // [lc90] with counts, the "Team summary" prefix is its own span: a phone hides it so the line never wraps
  assert.match(src, /<span class="r-brief-eyebrow">\{b\.counts === undefined \? "Team summary" : <><span class="r-brief-kicker">Team summary · <\/span>\{b\.counts\}<\/>\}<\/span>/);
  assert.match(readFileSync(new URL("./room-brief.css", import.meta.url), "utf8"), /@media \(max-width: 719px\) \{[\s\S]*\.r-brief-kicker \{ display: none; \}/);
  assert.match(src, /<h2 class="r-brief-t" dir="auto" data-testid="briefing-title"><span class="r-brief-tx"><span aria-live="polite">\{b\.titleLead\}<\/span>\{b\.titleAge !== undefined && ` · \$\{b\.titleAge\}`\}<\/span><\/h2>/, "only the lead is live: the age changes every minute [lc67 FX4 S6]");
  assert.equal(src.match(/aria-live/g)?.length, 1);
  assert.match(src, /data-testid="briefing-quote"/);
  assert.match(src, /<span dir="auto">\{b\.quote\.text\}<\/span>/);
  assert.doesNotMatch(src, /briefing-stat|r-brief-stats|b\.stats/, "[lc85] the roster's filters carry the counts");
  assert.match(src, /data-testid="room-briefing"/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|dangerouslySetInnerHTML|<Markdown|room-hero-quick|sendQuick/);
});
test("Briefing.tsx: the portrait is 104 only when calm and wide, else a frame (64 wide, 56 on a phone); the quote only from a confirmed lead entry, held for the lead pane", () => {
  assert.match(src, /<Avatar card=\{lead\} size=\{narrow \? 56 : b\.tone === "calm" \? 104 : 64\} \/>/);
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
  assert.match(src, /if \(a\.pane !== undefined\) \{[\s\S]*?onOpen\?\.\(card, a\.key === "progress" \? "overview" : "conversation"\)/, "an action with a pane opens that agent");
  assert.match(src, /a\.key === "ideas" \? ideasHref\(session\) : a\.key === "results" \? roomMessagesHref\(session\) : timelineHref/);
  assert.match(src, /data-testid=\{`briefing-\$\{a\.key\}`\}/);
  assert.match(src, /a\.key === "results" && resultHref !== undefined \? resultHref : /, "a waiting result is opened itself [lc114-b1]");
});
test("Briefing.tsx: the phone chevron folds the second line and the quote; decisions and blockers never fold", () => {
  assert.match(src, /const folds = !b\.urgent && \(b\.lines\.length > 1 \|\| b\.quote !== undefined\);/);
  assert.match(src, /\{folds && <button type="button" class="r-brief-more" data-testid="briefing-more" aria-expanded=\{open\}/);
  const phone = css.slice(css.indexOf("@media (max-width: 719px)"));
  assert.match(phone, /\.r-brief\.has-more:not\(\.is-open\) \.r-brief-l ~ \.r-brief-l,\s*\.r-brief\.has-more:not\(\.is-open\) \.r-brief-q\s*\{\s*display:\s*none/);
  assert.match(phone, /\.r-brief-body\s*\{\s*display:\s*contents/, "no empty column under the portrait");
  assert.match(phone, /width:\s*48px;\s*height:\s*48px/);
  assert.match(css, /\n\.r-brief-more\s*\{\s*display:\s*none/);
  assert.match(phone, /\.r-brief-more\s*\{[^}]*width:\s*2\.75rem;\s*height:\s*2\.75rem/);
});
test("RoomPage.tsx: Briefing first (ready, no view), the hero count is the hero's own, the assignments are the queue answer's of THIS session", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /const heroAll = useMemo\(\(\) => \(tree === undefined \? \[\] : heroItemsFor\(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden\)\), \[tree, now, qa, leadPane, last, hidden\]\);/);
  assert.match(page, /assignments=\{qa\?\.session === session \? qa\.a\.assignments \?\? \[\] : \[\]\}/);
  assert.match(page, /const decisions = askBadge\(qa, session, hidden\) \+ heroBlocked;/, "[lc85] the badges' number, also when no lead pane is known to show the ask on; a finished lead is no decision");
  assert.match(page, /<Briefing session=\{session\} cards=\{cards\} heroCount=\{decisions\}/);
  assert.match(page, /asksKnown=\{noneWaiting\(ownWaiting\) && asked !== "noanswer" && qa\?\.session === session && \(qa\.a\.state === "ok" \|\| qa\.a\.state === "none"\)\}/);
  assert.match(page, /onOpen=\{openCard\}/);
  assert.match(page, /<Briefing [^>]*\{\.\.\.\(leadCard !== undefined \? \{ leadCard \} : \{\}\)\}/, "the trusted lead card (by feed.leadPane) goes to the briefing too [lc67 FX2]");
  assert.doesNotMatch(page, /<AttentionCard [^>]*onMessage/);
});
test("room-brief.css: every tone tints the box with a token; the text is clamped and isolated; the actions stack under the body on narrow pages", () => {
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
  assert.match(css, /\n\.r-brief-q\s*{\s*-webkit-line-clamp:\s*6;/, "[lc85] the quote ends at a full sentence within 200 characters (briefing.ts): the clamp is only a safety net and must not cut it");
  assert.match(css, /@media \(max-width: 1180px\)\s*{\s*\.r-brief\s*{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)[^}]*}\s*\.r-brief-act\s*{[^}]*grid-column:\s*1 \/ -1/);
  assert.match(css, /@media \(max-width: 719px\)\s*{\s*\.r-brief\s*{/);
  assert.equal(blockOf(css, ".r-brief-act .r-btn").get("text-decoration"), "none", "the anchors are not underlined");
  assert.equal(blockOf(css, ".r-brief").get("transition")?.includes("opacity"), false);
  assert.deepEqual(colorLiterals(css), [], "tokens only");
  assert.doesNotMatch(css, /!important|font-size:\s*[\d.]+px/);
});
