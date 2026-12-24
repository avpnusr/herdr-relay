// Source pins of the card message lines and the drawer Assignment [lc64 F5a] (house style: roster.test.ts, no render library in the repo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
const card = read("RosterCard.tsx");
const drawer = read("AgentDrawer.tsx");
const overview = read("OverviewTab.tsx");
const roster = read("Roster.tsx");
const page = read("RoomPage.tsx");
const rules = (re: RegExp): string => css.split("}").filter((r) => re.test((r.split("{")[0] ?? "").trim())).join("}");

test("RoomPage is the ONE hold site of the feed: counted effects on the session and the tree, the feed read from the signal, passed to the Roster", () => {
  assert.equal((page.match(/holdFeed\(/g) ?? []).length, 2);
  assert.match(page, /useEffect\(\(\) => holdFeed\(session\), \[session\]\);[^\n]*\n\s*useEffect\(\(\) => holdFeed\(session\), \[session, tree\?\.instance\]\)/);
  assert.match(page, /feedOf\(useSignal\(feeds\), session\)/);
  assert.match(page, /<Roster [^>]*feed=\{feed\}/);
  for (const [name, src] of [["RosterCard", card], ["AgentDrawer", drawer], ["Roster", roster]] as const) assert.doesNotMatch(src, /holdFeed|setInterval|setTimeout/, `${name} starts no feed hold or timer`);
});
test("Roster builds each card's lines from cardLines (the guard), never from raw entries; the card gets only the task, the drawer gets the messages and the task", () => {
  assert.match(page, /const drawerLines = [^\n]*cardLines\(feed, /); // lc74: the drawer is mounted by the page
  assert.match(page, /msgs=\{cardMsgLabels\(drawerLines, /);
  assert.match(roster, /cardTask\(c, lines\(c\.paneId\)\.fromLead, leadName, now\)/);
  assert.match(roster, /cardLines\(feed, /);
  assert.doesNotMatch(roster, /feed\.entries|\.entries\b/);
  assert.match(roster, /leadNameOf\(/);
  assert.match(roster, /<RosterCard [^>]*brief=\{taskFor\(c\)\}/, "[lc67 D4] the card gets only the lc66 brief, for its fallback note");
  assert.doesNotMatch(roster, /<RosterCard [^>]*msgs=\{/, "[lc66] the card shows no message lines");
  assert.match(page, /<AgentDrawer [^>]*msgs=\{/);
  assert.match(page, /<AgentDrawer [^>]*task=\{cardTask\(drawerCard, drawerLines\.fromLead, leadName, now\)\}/);
});
test("RosterCard: no message lines any more; the card is a button with its label; text nodes only", () => {
  assert.doesNotMatch(card, /card-from-lead|card-to-lead|r-msgs|r-msg-line|No assignment known|CardMsgLabel/); // the card's line is the truth table's (cardview.ts)
  assert.doesNotMatch(card, /\sstyle=|innerHTML|dangerouslySetInnerHTML/);
  assert.match(card, /aria-label=\{`\$\{card\.label\}, \$\{roleLabel\(card\.roleName \?\? card\.role\)\}, \$\{status\}\. Open details\.`\}/, "the card's label: name, role label, status");
  for (const id of ["room-card-", "room-card-message-"]) assert.ok(card.includes(id), id);
});
test("OverviewTab: the Latest messages block only with a line, ids, text nodes, Show all toggles aria-expanded; the drawer keeps Last message", () => {
  assert.match(overview, /\(msgs\?\.from !== undefined \|\| msgs\?\.to !== undefined\) && \(/);
  assert.match(overview, /data-testid="drawer-assignment"/);
  assert.match(overview, /<h3>Latest messages<\/h3>/);
  assert.match(overview, /testId="drawer-from-lead"/);
  assert.match(overview, /testId="drawer-to-lead"/);
  assert.match(overview, /data-testid=\{testId\}/);
  assert.match(overview, /aria-expanded=\{open\}/);
  assert.match(overview, /Show all/);
  assert.match(drawer, /No message yet/);
  assert.match(drawer, /data-testid="room-drawer-last"/);
  assert.doesNotMatch(drawer + overview, /\sstyle=|innerHTML/);
  assert.doesNotMatch(drawer, /drawer-assignment|drawer-from-lead|room-drawer-terminal/, "one home per id");
});
test("room.css: the message-line classes of the card are gone; the drawer's label class stays, with tokens and rem type", () => {
  for (const c of ["r-msgs", "r-msg", "r-msg-line"]) assert.doesNotMatch(css, new RegExp(`\\.${c}[\\s{,:.\\[]`), `${c} is dead`);
  assert.match(css, /\.r-dlbl[\s{,:.\[]/);
  const mine = rules(/\.r-dlbl\b/);
  assert.doesNotMatch(mine, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "no colour literal");
  assert.doesNotMatch(mine, /font-size:\s*[\d.]+px/);
});
