import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("AttentionCard.tsx");

test("source: AttentionCard has its test ids, text nodes only, no style attribute", () => {
  for (const id of ["room-hero", "room-hero-pager", "room-hero-quick", "room-hero-terminal", "room-hero-composer-slot"]) assert.match(src, new RegExp(`data-testid="${id}"`), id);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML|\sstyle=/);
  assert.doesNotMatch(src, /room-hero-calm|r-calm|teamSummary/, "[lc67 D5] the calm block is the briefing's");
  assert.match(src, /if \(item === undefined\) return null;/, "nothing to answer: nothing rendered");
  assert.match(src, /aria-live="polite"/);
  assert.match(src, /aria-expanded=/);
  assert.match(src, /aria-label="Previous request"/);
  assert.match(src, /aria-label="Next request"/);
  assert.doesNotMatch(src, /<textarea|<input/, "the composer is C3b");
});
test("source: the blocked branch has the terminal link and NO quick buttons; the done branch has the quick buttons and the composer slot", () => {
  const blocked = src.slice(src.indexOf('v.kind === "terminal"'), src.indexOf("room-hero-composer-slot"));
  assert.match(blocked, /room-hero-terminal/);
  assert.doesNotMatch(blocked.slice(0, blocked.indexOf(") : (")), /room-hero-quick/, "no quick replies for a blocked agent");
  const done = src.slice(src.indexOf(") : ("));
  assert.match(done, /room-hero-quick/);
  assert.match(done, /room-hero-composer-slot/);
  assert.match(src, /tabHref\(/);
});
test("source: the item is kept by key (its place is clamped when it is gone), the pager only for several items, arrows only on the pager, one ask of the shown pane", () => {
  assert.match(src, /Math\.min\(held\.current\.at, items\.length - 1\)/);
  assert.match(src, /items\.length > 1/);
  assert.match(src, /onKeyDown=/);
  assert.doesNotMatch(src, /document\.addEventListener|window\.addEventListener/, "no global keys");
  assert.equal(src.match(/holdLastMessage\(/g)?.length, 1, "[x2fix] one counted user; the drawer and the chat hold the same key");
  assert.doesNotMatch(src, /clearLastMessage\(/);
  assert.match(src, /items: readonly HeroItem\[\]; now: number/, "[lc67 p5] the room page's ONE hero list (heroItemsFor) and its clock come in as props");
  assert.doesNotMatch(src, /heroItems\(|useNow\(/);
});
test("source: RoomPage renders the hero above the roster; the CSS block is there", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /<AttentionCard /);
  assert.ok(page.indexOf("<AttentionCard") < page.indexOf("<Briefing") && page.indexOf("<Briefing") < page.indexOf("<Roster"), "[lc76 p1] what needs the owner comes first (the hero renders only with items), then the briefing, then the roster");
  assert.match(page, /<h1\{[^\n]*?\}>\{view === "queue" \? "Worker queue" : view === "messages" \? "Conversations" : view === "decisions" \? "Decisions" : "Team room"\}<\/h1>/, "[lc76 p1] the page title is the sidebar's word, without the session name");
  assert.match(read("room.css"), /@media \(min-width: 720px\) \{[^@]*\.r-hero:has\(\.r-s-blocked\) \.r-hero-art \.r-av \{ width: 112px; height: 112px; \}/, "[lc76 p1] a blocked agent's portrait is small");
  const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const sel of [".r-hero", ".r-hero-art", ".r-hero-who", ".r-hero h2", ".r-hero-quick", ".r-pager"]) assert.ok(css.includes(`${sel} {`) || css.includes(`${sel},`), sel);
});
