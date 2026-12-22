// [lc66 A] The card's task box and the drawer's task block, pinned as source (no render library); the words are tested in taskview.test.ts / drawer.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf } from "../colortest.ts";
import { roomCssSource } from "../csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = roomCssSource().replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n[ \t]+/g, "\n");

test("RosterCard: the task box is cardview's line; label, title (dir=auto, text node), the source line and the note have their ids; the box is never a dashed 'No assignment known'", () => {
  const src = read("RosterCard.tsx");
  assert.match(src, /cardLine\(card, now, \{ leadName, brief: brief\?\.src !== undefined, asks: card\.state === "input", isLead \}\)/, "only a real lead message (it has a src) makes the brief note");
  assert.match(src, /\{task && <span class=\{`r-task is-\$\{line\.tone\}`\} data-testid="card-task">/);
  assert.match(src, /\{label !== "" && <small class="r-task-lbl">\{label\}<\/small>\}/);
  assert.match(src, /\{line\.title !== undefined && <strong dir="auto" data-testid="card-task-title">\{line\.title\}<\/strong>\}/);
  assert.match(src, /\{line\.sub !== undefined && <small class="r-task-src" data-testid="card-task-src" dir="auto">\{line\.sub\}<\/small>\}/);
  assert.doesNotMatch(src, /No assignment known|is-none|card\.task|In progress/, "the helper decides; the card never invents a task");
});

test("OverviewTab: a recorded assignment or the lead's title heads the block; no box without one; the source line has its id", () => {
  const src = read("OverviewTab.tsx");
  assert.match(src, /v\.none \? undefined : \{ head: v\.hasTitle \? "Current task" : "Current assignment"/);
  assert.match(src, /<strong dir="auto">\{current\.title\}<\/strong>/);
  assert.match(src, /data-testid="drawer-task-src">\{current\.src\}/);
  assert.match(src, /drawerSections\(card, queue, now, task\)/);
  assert.doesNotMatch(src, /No assignment known/);
});

test("CSS: a card's title is two lines at most and isolated; the source line is two clipped lines on the card and one in the drawer; the activity row sits at the card's foot", () => {
  const t = blockOf(css, ".r-card .r-task strong");
  assert.equal(t.get("-webkit-line-clamp"), "2");
  assert.equal(t.get("overflow"), "hidden");
  assert.equal(t.get("unicode-bidi"), "isolate");
  assert.equal(t.get("overflow-wrap"), "anywhere");
  const s = blockOf(css, ".r-task small.r-task-src");
  assert.equal(s.get("white-space"), "nowrap", "the drawer's source line: one clipped line");
  assert.equal(s.get("text-overflow"), "ellipsis");
  const c = blockOf(css, ".r-card .r-task small.r-task-src");
  assert.equal(c.get("-webkit-line-clamp"), "2");
  assert.equal(c.get("overflow"), "hidden");
  assert.equal(c.get("unicode-bidi"), "isolate");
  assert.equal(blockOf(css, ".r-act").get("margin-top"), "auto");
  assert.doesNotMatch(css, /\.r-msgs?\b|\.r-msg-line|\.r-abars-cap|\.is-24/, "dead classes are gone");
});
