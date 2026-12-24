// Source pins of the conversation view and its two places [lc64 F5b] (house style: roster.test.ts; no render library in the repo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const roster = read("Roster.tsx");
const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
const view = read("ConversationView.tsx");
const drawer = read("AgentDrawer.tsx");
const page = read("RoomPage.tsx");
const rules = (re: RegExp): string => css.split("}").filter((r) => re.test((r.split("{")[0] ?? "").trim())).join("}");

test("ConversationView: the ONE hold site, released by the effect's return, keyed on session and pane; nothing else starts a timer", () => {
  assert.equal((view.match(/holdThread\(/g) ?? []).length, 1);
  assert.match(view, /useEffect\(\(\) => holdThread\(session, pane\), \[session, pane\]\)/);
  assert.match(view, /threadOf\(useSignal\(threads\), session, pane\)/);
  assert.doesNotMatch(view, /setInterval|setTimeout/);
  for (const [n, s] of [["AgentDrawer", drawer], ["Roster", roster], ["RoomPage", page]] as const) assert.doesNotMatch(s, /holdThread\(/, n);
});
test("ConversationView: the states and the items have their ids; every branch is there", () => {
  for (const id of ["conv-loading", "conv-none", "conv-empty", "conv-new", "conv-bubble-", "conv-msg-", "conv-tools-", "conv-older", "conv-echo"]) assert.ok(view.includes(`"${id}`) || view.includes(`\`${id}`), id);
  assert.match(view, /No conversation available for this agent/);
  assert.match(view, /No conversation yet/);
  assert.match(view, /Loading the conversation…/);
  for (const s of ["Load earlier messages", "No earlier messages available", "messages are kept here", "Queued, read after the current step", "Delivered"]) assert.ok(view.includes(s), s);
  assert.match(view, /convBody\(t\)/);
  assert.match(view, /body === "none"/);
});
test("ConversationView: text nodes with dir=auto only; no innerHTML, no style, a face only with a persona (an unconfirmed message never gets a persona look)", () => {
  assert.doesNotMatch(view, /innerHTML|dangerouslySetInnerHTML|\sstyle=/);
  assert.doesNotMatch(view, /\bAvatar\b/); // no robot; OwnerAvatar is the owner's own picture [lc90 t7]
  assert.doesNotMatch(view, /verified/i);
  assert.match(view, /unconfirmed/);
  assert.match(view, /dir="auto"/);
  assert.match(view, /aria-expanded=\{/);
  assert.equal((view.match(/<img /g) ?? []).length, 2); // the open agent's own messages and confirmed team senders [fx12]
  assert.match(view, /const face = former \?\? personas\.get\(pane\);/); // a former member has no pane: its stored face is passed in [lc94-p24]
  assert.match(view, /persona !== undefined && <img class="r-conv-av" src=\{avatarUrl\(persona\)\}/);
  assert.match(view, /useReadingPosition\(/);
  assert.match(read("useReadingPosition.ts"), /new ResizeObserver\(/);
});
test("the drawer's Conversation is its own tab and gets the tree, the feed and the fallback", () => {
  assert.match(drawer, /\{tab === "conversation" && <ConversationView session=\{session\} pane=\{pane\} tree=\{tree\} feed=\{feed\}/);
  assert.match(page, /<AgentDrawer [^>]*tree=\{tree\} feed=\{feed\}/);
  assert.match(drawer, /<ConversationView [^>]*fallback=\{/);
});
test("room.css: every new class has a rule; the list never scrolls itself, bubbles clip sideways, tokens only, rem type", () => {
  const classes = ["r-conv", "r-conv-list", "r-conv-b", "r-conv-sys", "r-conv-tools", "r-conv-new", "r-conv-note", "r-conv-tag", "r-conv-who", "r-conv-av", "r-conv-clamp", "r-conv-more", "r-conv-older", "r-conv-top", "r-conv-newrow"];
  for (const c of classes) assert.match(css, new RegExp(`\\.${c}[\\s{,:.\\[]`), c);
  for (const c of classes) assert.ok(view.includes(c), `${c} is used`);
  const mine = classes.map((c) => rules(new RegExp(`\\.${c}\\b`))).join("\n");
  assert.doesNotMatch(mine, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "no colour literal");
  assert.doesNotMatch(mine, /font-size:\s*[\d.]+px/);
  assert.doesNotMatch(rules(/\.r-conv-list$/), /max-height|overflow/, "the body around it is the one scroller [lc74]");
  assert.match(rules(/\.r-conv-b$/), /overflow-wrap:\s*anywhere/);
  assert.match(rules(/\.r-conv-b$/), /unicode-bidi:\s*isolate/);
  assert.match(rules(/\.r-conv-b$/), /overflow:\s*hidden/);
  assert.match(rules(/\.r-conv-new$/), /min-height:\s*44px/);
  assert.match(rules(/\.r-conv-tools button/), /min-height:\s*44px/);
});
