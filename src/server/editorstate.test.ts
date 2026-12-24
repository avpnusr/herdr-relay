// [lc94-b29a] Pure editor-screen detector tests (synthetic screens first; the real spike fixtures
// go under ./fixtures/ when they arrive). No fs, no hub, no timers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { editorState, replyBlocked } from "./editorstate.ts";

const RULE = "──────────";
const empty = (top = RULE, bottom = RULE): string => `${top}\n\n${bottom}`;

test("editorState: an empty editor between two rule lines is empty (blank lines and spaces only)", () => {
  assert.equal(editorState(empty()), "empty");
  assert.equal(editorState(`${RULE}\n   \n\t\n\n${RULE}`), "empty");
  assert.equal(editorState(`${RULE}\n\n${RULE}\n`), "empty");
});

test("editorState: any non-blank line between the borders is draft", () => {
  assert.equal(editorState(`${RULE}\nhello\n${RULE}`), "draft");
  assert.equal(editorState(`${RULE}\n  hello\n${RULE}`), "draft");
  assert.equal(editorState(`${RULE}\n1\n2\n${RULE}`), "draft");
});

test("editorState: no rule line, or only one rule line, is none", () => {
  assert.equal(editorState(""), "none");
  assert.equal(editorState("plain terminal text\n> prompt\n"), "none");
  assert.equal(editorState(RULE), "none");
  assert.equal(editorState(`${RULE}\nhello\n`), "none");
});

test("editorState: the top border may carry a spinner/scroll label and differs in width, ending with ─", () => {
  const top = "─ ⠋ Working ─────────────────";
  assert.equal(editorState(`${top}\n\n${RULE}`), "empty");
  assert.equal(editorState(`${top}\nhello\n${RULE}`), "draft");
});

test("editorState: a shorter pure-─ line is content, never the top border", () => {
  // Last draft line is ────: without the width check it would be mistaken for the top border and read as empty.
  const draft = `${RULE}\nhello\n────\n${RULE}`;
  assert.equal(editorState(draft), "draft");
  const lastLine = `${RULE}\nhello\n────\n${RULE}`;
  assert.equal(editorState(lastLine), "draft");
  // a short labelled rule is content too (lc94-d2spike S4): ── a ── followed by a newline
  const wide = "─".repeat(40);
  assert.equal(editorState(`${wide}\n── a ──\n\n${wide}`), "draft");
  assert.equal(editorState(`${wide}\n─────────── a ──\n\n${wide}`), "draft");
  // a labelled top border about full width is still a border
  assert.equal(editorState(`${"─".repeat(20)} a ${"─".repeat(18)}\n\n${wide}`), "empty");
});

test("editorState: a bordered overlay box with a dialog hint above an otherwise empty editor is draft", () => {
  const overlay = `  ╭──────────────╮\n  │ Esc to cancel │\n  ╰──────────────╯\n\n${empty()}`;
  assert.equal(editorState(overlay), "draft");
  assert.equal(replyBlocked(overlay), true);
  const square = `┌────┐\n│ Esc to close │\n└────┘\n${empty()}`;
  assert.equal(editorState(square), "draft");
  const ctrl = `╭────╮\n│ esc/ctrl+c: go back │\n╰────╯\n${empty()}`;
  assert.equal(editorState(ctrl), "draft");
  // a transcript diagram/table without a dialog hint is not a dialog (lc94-d2spike S1)
  assert.equal(editorState(`╭──────────────╮\n│ Overlay: key │\n╰──────────────╯\n\n${empty()}`), "empty");
  assert.equal(editorState(`┌────┐\n│ menu │\n└────┘\n${empty()}`), "empty");
  // an unclosed corner is not a dialog box
  assert.equal(editorState(`╭────╮\nEsc to cancel\n${empty()}`), "empty");
});

test("editorState: scrolled labels on top or bottom rule lines are draft even with blank content", () => {
  assert.equal(editorState(`─ ↑ 5 more ─────────\n\n${RULE}`), "draft");
  const bottomLabel = "─ ↓ 3 more ─────────";
  const sameWidth = "─".repeat([...bottomLabel].length);
  assert.equal(editorState(`${sameWidth}\n\n${bottomLabel}`), "draft");
  assert.equal(editorState(`─ ↓ 12 more ────────\n\n${RULE}`), "draft");
});

test("editorState: a select footer below the bottom border marks a draft; ordinary footer text is ignored", () => {
  assert.equal(editorState(`${empty()}\n  ↑↓/jk select · enter inspect · esc back\n`), "draft");
  assert.equal(editorState(`${empty()}\n  1 active agent · ↓ 0 tokens · ↓/← to inspect\n`), "empty");
  assert.equal(editorState(`${empty()}\nEsc to cancel\n`), "empty");
});

test("editorState: trailing whitespace and CRLF are cut; content after the bottom border is ignored", () => {
  assert.equal(editorState(`${RULE}  \r\n \t\r\n${RULE}\r\n`), "empty");
  assert.equal(editorState(`${RULE}\r\nhi\r\n${RULE}\r\n`), "draft");
  assert.equal(editorState(`${RULE}\n\n${RULE}\nEsc to cancel\n`), "empty");
});

test("editorState: only the last 200 lines count", () => {
  const outside = `${empty()}\n${"x\n".repeat(200)}`;
  assert.equal(editorState(outside), "none");
  const inside = `${"noise\n".repeat(197)}${empty()}`;
  assert.equal(editorState(inside), "empty");
  const dropped = `${empty()}\n${"x\n".repeat(198)}`; // the top rule fell out of the last 200 lines
  assert.equal(editorState(dropped), "none");
});

test("editorState: a 262144-char screen stays fast and returns a verdict", () => {
  const wide = "─".repeat(1310);
  const screen = Array(200).fill(wide).join("\n");
  assert.equal(screen.length, 262_199);
  assert.equal(editorState(screen), "empty");
  // [lc94-r5fix P1-1] a line over the cap is refused before any regex, never scanned as a border
  assert.equal(editorState(`─${"x".repeat(131_000)}─\n\n${RULE}`), "none");
});

test("editorState: hostile line lengths and unclosed box hints stay under the line cap and linear", () => {
  // a single huge line cannot reach the box/top/bottom scanners
  let t = performance.now();
  assert.equal(editorState(`╭╮\n${"│".repeat(260_000)}`), "none");
  assert.ok(performance.now() - t < 100, "260k-char line returns quickly");
  // repeated hint words without a closing │: the old /│.*\besc...\b.*│/ and menu regexes blew up here
  const capLine = "│" + " esc close".repeat(400); // 4001 chars, just under the 4096 code-unit cap
  const hostile = Array(200).fill(capLine).join("\n");
  t = performance.now();
  assert.equal(editorState(hostile), "none");
  assert.ok(performance.now() - t < 100, "200 near-cap lines with repeated hints return quickly");
  // a line long enough to hold thousands of repeated menu prefixes is also capped before any regex
  t = performance.now();
  assert.equal(editorState(`↑↓/${"x".repeat(260_000)}`), "none");
  assert.ok(performance.now() - t < 100, "260k menu-like line returns quickly");
});

test("replyBlocked: draft refuses; none refuses only with a dialog hint; empty wins over a dialog hint", () => {
  assert.equal(replyBlocked(`${RULE}\nhello\n${RULE}`), true);
  assert.equal(replyBlocked("dialog\nEsc to cancel\n"), true);
  assert.equal(replyBlocked("dialog\nMessage 2 of 5\n"), true);
  assert.equal(replyBlocked("plain terminal text\n"), false);
  assert.equal(replyBlocked(""), false);
  assert.equal(replyBlocked(`${RULE}\n\n${RULE}\nEsc to cancel\n`), false);
  assert.equal(replyBlocked(undefined as unknown as string), false);
});
