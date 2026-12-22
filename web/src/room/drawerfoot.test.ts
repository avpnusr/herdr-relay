// The drawer's foot and task strip [lc74 T9a]: a quick reply only fills the field (nothing is sent without a tap on Send), an ask option sends through the one tapAsk, the strip is absent when it has nothing to say.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appendDraft } from "../composer.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const foot = read("DrawerFoot.tsx");
const strip = read("TaskStrip.tsx");
const composer = read("RoomComposer.tsx");
const css = read("room-drawer.css").replace(/\/\*[\s\S]*?\*\//g, "");

test("appendDraft: an empty draft takes the reply, a written one gets it on a new line, never a blank one", () => {
  assert.equal(appendDraft("", "yes"), "yes");
  assert.equal(appendDraft("run it", "yes"), "run it\nyes");
  assert.equal(appendDraft("run it\n\n", "yes"), "run it\nyes");
});

test("DrawerFoot: choosing a quick reply only writes the draft and focuses the field; it never sends", () => {
  assert.doesNotMatch(foot, /sendQuick|sendPrompt|\bsend\(/);
  assert.match(foot, /setDraft\(session, pane, appendDraft\(draftOf\(session, pane\)\.text, t\)\)/);
  assert.match(foot, /\.focus\(\)/);
  assert.match(foot, /onClick=\{\(\) => insert\(t\)\}/);
  for (const re of [/data-testid="room-drawer-quick-open"/, /data-testid="room-drawer-quick"/, /aria-expanded=\{pop === "quick"\}/, /"pointerdown"/, /ready && chips\.length > 0/]) assert.match(foot, re);
});

test("DrawerFoot: the pending ask with its options (one tap, the hero's tapAsk and answer text), and the sent line", () => {
  assert.match(foot, /data-testid="room-drawer-ask"/);
  assert.match(foot, /data-testid="room-drawer-ask-option"/);
  assert.match(foot, /if \(tappable\(\)\) tapAsk\(session, pane, ask, askAnswerText\(ask, o\)\)/);
  assert.match(foot, /disabled=\{chipsDisabled \|\| !ready\}/);
  assert.match(foot, /role="status" data-testid=\{sent \? "reply-sent" : undefined\}/);
  assert.match(css, /\.r-dask-q span \{[^}]*-webkit-line-clamp: 3/);
});

test("the drawer's composer: its own placeholder and a counter from 80 % on; the hero keeps its look", () => {
  assert.match(foot, /<RoomComposer drawer /);
  assert.match(composer, /placeholder=\{drawer \? `Message \$\{label\}…` : "Write a reply…"\}/);
  assert.match(composer, /\(!drawer \|\| v\.over \|\| promptChars\(d\.text\) >= PROMPT_MAX_CHARS \* 0\.8\) &&/);
  assert.doesNotMatch(read("AttentionCard.tsx"), /<RoomComposer[^>]* drawer/);
});

test("TaskStrip: nothing without a task title, a pending ask or a blocked agent", () => {
  assert.match(strip, /if \(!blocked && ask === undefined && QUIET\.has\(card\.state\)\) return null;/);
  assert.match(strip, /if \(!blocked && title === undefined\) return null;/);
  // the question is not shown twice: in Conversation the foot has it, so the strip is not told
  const drawer = read("AgentDrawer.tsx");
  assert.match(drawer, /const askBelow = tab === "conversation" && canMsg;/);
  assert.match(drawer, /asks\[0\] !== undefined && !askBelow \? \{ ask: asks\[0\]\.text \}/);
});
