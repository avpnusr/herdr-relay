// [lc65 C2, lc66 A] The activity row at the foot of every card (and nothing in the drawer), pinned as source (the repo has no render library); the words and numbers are tested in activityview.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf } from "../colortest.ts";
import { roomCssSource } from "../csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = roomCssSource();

test("RosterCard: the row keeps its caption; bars are aria-hidden CSS-class <i>; summary and count are text nodes; the status line stays", () => {
  const src = read("RosterCard.tsx");
  assert.match(src, /import \{ cardActivity \} from "\.\/activityview\.ts";/);
  assert.match(src, /<span class="r-act">\{\(a !== undefined \|\| working\) && <small class="r-act-cap">Recent activity<\/small>\}/, "[lc76 p1] one card shape: the row is always there, its caption only with something under it");
  assert.match(src, /<span class="r-abars" aria-hidden="true" data-testid="card-activity-bars">\{a\.bars\.map\(\(l, i\) => <i key=\{i\} class=\{`r-abar lv\$\{l\}`\} \/>\)\}<\/span>/);
  assert.match(src, /data-testid="card-activity-summary"/);
  assert.match(src, /data-testid="card-activity-count"/);
  assert.match(src, /<small data-testid="card-activity-day">\{a\.dayLine\}<\/small>/);
  assert.match(src, /<small data-testid="card-activity-since">\{a\.since\}<\/small>/);
  assert.match(src, /working && <span class="r-act-st">\{status\}<\/span>/, "no data: only a working agent's status line (it carries the time) is the row's text");
  assert.match(src, /\{working && <small class="r-act-st">\{status\}<\/small>\}/, "with data: the status line stays as the small last line, for working only (the chip says the other states)");
  assert.match(src, /const label = card\.cs\?\.line === "needs" && line\.title === undefined && card\.state !== "input" \? "" : line\.label;/, "[lc76 p1] no task box for 'needs' without a title: the chip says it");
  assert.doesNotMatch(src, /style=/);
  assert.match(src, /aria-label=\{`\$\{card\.label\}, \$\{roleLabel\(card\.role\)\}, \$\{status\}\. Open details\.`\}/, "the card's accessible name: name, role label, status");
});

test("Roster feeds the cards from the store (subscribed, so a new frame redraws); nothing is fetched there", () => {
  const src = read("Roster.tsx");
  assert.match(src, /useSignal\(activities\)/);
  assert.match(src, /activity=\{activityOf\(session, c\.paneId\)\}/);
  assert.doesNotMatch(src, /holdActivity/);
});

test("AgentDrawer: no Activity block any more (the activity lives on the card); nothing of it is left in the file", () => {
  const src = read("AgentDrawer.tsx");
  assert.doesNotMatch(src, /Activity \(24 h\)|drawer-activity|drawerBlock|activityOf|activitystore|is-24|r-abars-cap|Busiest hour/);
  assert.match(src, /\["conversation", "Conversation"\]/); // a tab since lc74
});

test("the activity row is the LAST element of the card, after the task block", () => {
  const src = read("RosterCard.tsx");
  const at = (x: string): number => { const i = src.indexOf(x); assert.ok(i > 0, x); return i; };
  assert.ok(at('data-testid="card-task"') < at('class="r-act"'));
  assert.ok(at('class="r-act"') < at("</button>"));
  assert.equal(src.slice(at('class="r-act"')).match(/<span class="r-mdl"|r-task"|<ModelChip/), null, "nothing but the row follows");
});

test("CSS: eight bar levels exist (lv0..lv7), the baseline is drawn, bars use tokens; the row spans the expanded card, is never hidden and keeps clear of the Message button [lc67 D4]", () => {
  for (let l = 0; l <= 7; l++) assert.match(css, new RegExp(`\\.r-abar\\.lv${l}\\b`), `lv${l}`);
  assert.equal(blockOf(css, ".r-abar").get("background"), "var(--accent)");
  assert.match(css, /\.r-abar\.lv0[^{]*\{[^}]*(height:\s*2px|background:\s*var\(--line-strong\))/);
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n[ \t]+/g, "\n"); // comment-free, un-indented (the phone rules sit inside @media)
  const row = blockOf(flat, ".r-card > .r-act");
  assert.equal(row.get("grid-column"), "1 / -1", "the row spans the card");
  assert.match(row.get("padding") ?? "", /3\.5rem/, "right padding keeps it clear of the 44 px button");
  for (const m of flat.matchAll(/([^{}]*)\{[^}]*display:\s*none[^}]*\}/g)) for (const sel of m[1]!.split(",")) assert.doesNotMatch(sel.trim(), /\.r-act$/, `a rule hides the row: ${sel}`);
  assert.match(blockOf(flat, ".r-act-sum").get("-webkit-line-clamp") ?? "", /2/, "two lines at most");
  assert.ok(![...blockOf(css, ".r-abars").values()].some((v) => v.includes("!important")));
});

test("RoomPage's comment about the activity hold is current (the cards and the drawer read the store)", () => {
  const src = read("RoomPage.tsx");
  assert.doesNotMatch(src, /no view reads it yet/);
  assert.match(src, /holdActivity\(session\), \[session\]\); \/\/ counted, like the feed: the roster cards and the drawer read it/);
});
