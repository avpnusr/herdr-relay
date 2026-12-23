// lc76: the reported progress on a Working-now card, as source pins (no render library): the numbers are tested in progressview.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const card = read("RosterCard.tsx");
const roster = read("Roster.tsx");
const css = stripComments(read("room-team.css"));

test("RosterCard: the report is the shared ProgressBlock (tested in lc85b1.test.ts); described to a screen reader; part of the memo", () => {
  assert.match(card, /\{progress !== undefined && <ProgressBlock progress=\{progress\}/);
  assert.match(card, /aria-describedby=\{progress !== undefined \? `r-pr-\$\{card\.paneId\}` : undefined\}/);
  assert.match(card, /JSON\.stringify\(a\.progress\) === JSON\.stringify\(b\.progress\)/);
  assert.doesNotMatch(card, /\sstyle=|innerHTML|<Markdown/);
});

test("Roster: the report of the card's own open task, from this session's queue answer; live only while the agent works", () => {
  assert.match(roster, /progressView\(progressOf\(queue\?\.assignments, c\.role, c\.cs\.task\?\.task\), now, c\.state === "working"\)/);
});

test("CSS: the label is isolated and cut with an ellipsis; an old report is muted; the cards are equal and the activity row sits at the foot", () => {
  const l = blockOf(css, ".r-progress-l");
  assert.equal(l.get("unicode-bidi"), "isolate");
  assert.equal(l.get("text-overflow"), "ellipsis");
  assert.equal(blockOf(css, ".r-progress.is-old .r-prog").get("--r-lv"), "var(--line-strong)");
  assert.equal(blockOf(css, ".r-now-grid .r-card > .r-act").get("align-self"), "end");
});

test("the bar is the shared .r-prog of room.css and does not animate", () => {
  const room = stripComments(read("room.css"));
  assert.match(room, /\.r-prog\s*{[^}]*appearance:\s*none/);
  assert.match(room, /\.r-prog::-webkit-progress-value\s*{[^}]*var\(--r-lv\)/);
  assert.match(room, /\.r-prog::-moz-progress-bar\s*{[^}]*var\(--r-lv\)/);
  assert.doesNotMatch(room, /\.r-prog[^{]*{[^}]*transition/);
});
