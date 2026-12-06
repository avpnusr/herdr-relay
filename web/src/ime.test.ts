import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_ERASE, dictationReplace, diagLine, parseInputDiag } from "./ime.ts";

// The iOS dictation traces (gmux PR 20): the new interim text replaces the previous interim text that is still SELECTED in the textarea.
const rep = (value: string, start: number, end: number, data: string | null, extra: { inputType?: string; isComposing?: boolean; last?: string } = {}) =>
  dictationReplace({ value, start, end, data, inputType: extra.inputType ?? "insertText", isComposing: extra.isComposing ?? false, lastValue: extra.last ?? value });

test("dictation: 't' selected, data 'this' replaces one character", () => {
  assert.deepEqual(rep("t", 0, 1, "this"), { erase: 1 });
});

test("dictation: 'this' selected, data 'this is' replaces four", () => {
  assert.deepEqual(rep("this", 0, 4, "this is"), { erase: 4 });
});

test("dictation: only the SELECTED part counts, not the whole value", () => {
  assert.deepEqual(rep("hello this", 6, 10, "this is"), { erase: 4 });
});

test("predictive text: insertReplacementText with a selection is a replacement too", () => {
  assert.deepEqual(rep("teh", 0, 3, "the", { inputType: "insertReplacementText" }), { erase: 3 });
});

test("a replacement without data (insertReplacementText takes it from dataTransfer) still reports the erase count", () => {
  assert.deepEqual(rep("teh", 0, 3, null, { inputType: "insertReplacementText" }), { erase: 3 });
});

test("erase counts code points: an emoji (surrogate pair) is one backspace", () => {
  assert.deepEqual(rep("a😀b", 0, 4, "x"), { erase: 3 });
  assert.deepEqual(rep("😀😀", 0, 4, "x"), { erase: 2 });
});

test("a collapsed selection is normal typing: not a replacement", () => {
  assert.equal(rep("this", 4, 4, "x"), undefined);
  assert.equal(rep("", 0, 0, "t"), undefined);
});

test("an inverted or missing range is not a replacement", () => {
  assert.equal(rep("this", 3, 1, "x"), undefined);
  assert.equal(dictationReplace({ value: "this", start: null, end: null, data: "x", inputType: "insertText", isComposing: false, lastValue: "this" }), undefined);
});

test("other input types are not replacements (delete, paste, line break, composition text)", () => {
  for (const inputType of ["deleteContentBackward", "insertFromPaste", "insertLineBreak", "insertCompositionText", "insertFromDrop", ""]) {
    assert.equal(rep("this", 0, 4, "x", { inputType }), undefined, inputType);
  }
});

test("composition (a CJK IME) is left to xterm's CompositionHelper", () => {
  assert.equal(rep("你好", 0, 2, "你好吗", { isComposing: true }), undefined);
});

test("a selection longer than the cap is left to xterm (never a capped, wrong erase)", () => {
  assert.equal(MAX_ERASE, 256);
  assert.deepEqual(rep("a".repeat(MAX_ERASE), 0, MAX_ERASE, "x"), { erase: MAX_ERASE });
  assert.equal(rep("a".repeat(MAX_ERASE + 1), 0, MAX_ERASE + 1, "x"), undefined);
});

test("tail only: a replacement that does not end at the end of the textarea is left to xterm", () => {
  assert.equal(rep("this is", 0, 4, "that"), undefined);
  assert.equal(rep("this is", 2, 3, "x"), undefined);
  assert.deepEqual(rep("this is", 4, 7, "was"), { erase: 3 });
});

test("stale selection: a textarea that changed since the last input event (xterm filled it for a mouse selection) is not a replacement", () => {
  assert.equal(rep("selected text", 0, 13, "x", { last: "" }), undefined);
  assert.equal(rep("this", 0, 4, "this is", { last: "thi" }), undefined);
  assert.deepEqual(rep("this", 0, 4, "this is", { last: "this" }), { erase: 4 });
});

test("replacement data with a line break is left to xterm", () => {
  assert.equal(rep("ls", 0, 2, "ls\n"), undefined);
  assert.equal(rep("ls", 0, 2, "a\rb", { inputType: "insertReplacementText" }), undefined);
  assert.deepEqual(rep("ls", 0, 2, "lsof"), { erase: 2 });
});

test("parseInputDiag: only inputdiag=1 turns the overlay on", () => {
  assert.equal(parseInputDiag(""), false);
  assert.equal(parseInputDiag("?fill=off"), false);
  assert.equal(parseInputDiag("?inputdiag=0"), false);
  assert.equal(parseInputDiag("?inputdiag=1"), true);
  assert.equal(parseInputDiag("?fill=off&inputdiag=1"), true);
});

test("diagLine: type, inputType, data (JSON, cut at 40), selection, flags, note", () => {
  assert.equal(
    diagLine({ type: "input", inputType: "insertText", data: "this is", selStart: 0, selEnd: 4, isComposing: false, composed: false }, "REPLACE erase=4"),
    'input insertText "this is" sel=0-4 comp=0 composed=0 REPLACE erase=4',
  );
  assert.equal(
    diagLine({ type: "compositionupdate", inputType: "", data: null, selStart: 1, selEnd: 1, isComposing: true, composed: false }),
    "compositionupdate - null sel=1-1 comp=1 composed=0",
  );
  const long = diagLine({ type: "input", inputType: "insertText", data: "x".repeat(100), selStart: 0, selEnd: 0, isComposing: false, composed: true });
  assert.ok(long.includes(`"${"x".repeat(40)}…"`), long);
  assert.ok(long.length < 120, long);
});
