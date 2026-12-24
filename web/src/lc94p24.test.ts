// [lc94-p24] what the screenshots showed. Layout was checked by eye in screenshots; these pin the causes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roomCssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("p24-1: a specialist picked with the pointer brings the title and the form into view; arrow keys keep their tile", () => {
  const src = read("MemberDialog.tsx");
  assert.match(src, /onPointerDown=\{\(\) => \{ byPointer\.current = true; \}\} onKeyDown=\{\(\) => \{ byPointer\.current = false; \}\}/);
  assert.match(src, /if \(byPointer\.current\) [^\n]*scrollTop = 0;[^\n]*\n  \}, \[a\?\.pick\?\.id\]\);/);
});

test("p24-2: a template view starts at the top, and catching a lost focus never scrolls the heading away", () => {
  const src = read("TemplateManager.tsx");
  assert.match(src, /scrollTop = 0/);
  assert.match(src, /root\.current\?\.focus\(\{ preventScroll: true \}\)/);
});

test("p24-3: a narrow specialist tile holds 'Documentation' on one line", () => {
  assert.match(roomCssSource(), /\.r-tp-one \{[^}]*width: 9rem;/);
});

test("p24-4: the new session result has the dialog's gap between its lines and buttons", () => {
  assert.match(read("NewSessionDialog.tsx"), /<div class="dialog-body" data-testid="team-result" role="status">/);
});

test("p24-5: 'Role instructions' is set apart from the section above it", () => {
  assert.match(read("room/OverviewTab.tsx"), /<section class="r-ov-own" data-testid="drawer-instructions">/);
  assert.match(roomCssSource(), /\.r-ov-own \{[^}]*border-top:/);
});

test("p24-6: finishing first is the primary choice, and the sentence holds for a chat message too (server: idle for a minute, nothing open or queued)", () => {
  const src = read("RemoveDialog.tsx");
  assert.match(src, /class="primary" data-testid="remove-when-free"/);
  assert.match(src, /can finish first: no new task can be assigned, and the removal happens once <bdi>\{name\}<\/bdi> has been idle for a minute with no open or waiting work\./);
  assert.match(read("../../src/server/workerqueue.ts"), /FREE_IDLE_MS = 60_000/);
});

test("p24-8: a former member's conversation shows the stored face", () => {
  assert.match(read("TeamHistory.tsx"), /<ConversationView readOnly face=\{\{ file: who\.avatar \}\}/);
  assert.match(read("room/ConversationView.tsx"), /const face = former \?\? personas\.get\(pane\);/);
});

test("p24-9: the template manager's bold line is the owner's template name; a built-in keeps its role", () => {
  const src = read("TemplateManager.tsx");
  assert.match(src, /<b dir="auto">\{own \? t\.name : t\.role\}<\/b><span dir="auto">\{own \? t\.role : t\.name\}<\/span>/);
  assert.match(src, /state\?\.personal\.map\(\(t\) => row\(t, true,/);
  assert.match(src, /state\?\.builtins\.map\(\(t\) => row\(t, false,/);
});
