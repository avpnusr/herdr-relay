// lc67 C2-T2: the command menu's keys. Pure over a minimal event shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { commandKey, isTerminalTarget } from "./commandkeys.ts";

const ev = (key: string, over: Record<string, unknown> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
const inside = (...sels: string[]) => ({ closest: (s: string) => (sels.includes(s) ? {} : null) });

test("toggle: Ctrl+K and Cmd+K, either case, open or closed; Alt+K, Shift+K, plain K, Ctrl+Alt+K and Ctrl+Shift+K do not", () => {
  for (const open of [true, false]) {
    assert.equal(commandKey(ev("k", { ctrlKey: true }), open), "toggle");
    assert.equal(commandKey(ev("K", { ctrlKey: true }), open), "toggle");
    assert.equal(commandKey(ev("k", { metaKey: true }), open), "toggle");
    for (const bad of [{ altKey: true }, { shiftKey: true }, {}, { ctrlKey: true, altKey: true }, { ctrlKey: true, shiftKey: true }, { metaKey: true, altKey: true }]) assert.equal(commandKey(ev("k", bad), open), undefined, JSON.stringify(bad));
  }
});

test("Ctrl+K inside a terminal is NOT handled (readline: kill to end of line); Cmd+K there still is; outside a terminal Ctrl+K is", () => {
  const term = inside(".term-frame");
  assert.equal(commandKey(ev("k", { ctrlKey: true, target: term }), false), undefined);
  assert.equal(commandKey(ev("k", { ctrlKey: true, target: inside(".xterm-helper-textarea") }), true), undefined);
  assert.equal(commandKey(ev("k", { metaKey: true, target: term }), false), "toggle");
  assert.equal(commandKey(ev("k", { ctrlKey: true, metaKey: true, target: term }), false), "toggle", "Meta is always handled");
  assert.equal(commandKey(ev("k", { ctrlKey: true, target: inside(".something-else") }), false), "toggle");
  assert.equal(commandKey(ev("k", { ctrlKey: true, target: null }), false), "toggle");
  assert.equal(commandKey(ev("k", { ctrlKey: true, target: {} }), false), "toggle", "a target without closest (document, window) is not a terminal");
});

test("isTerminalTarget: inside .term-frame, or the xterm textarea itself; anything else, null, undefined, a non element: no", () => {
  assert.equal(isTerminalTarget(inside(".term-frame")), true);
  assert.equal(isTerminalTarget(inside(".xterm-helper-textarea")), true);
  assert.equal(isTerminalTarget(inside(".r-card")), false);
  for (const t of [null, undefined, {}, 5, "x", { closest: 5 }]) assert.equal(isTerminalTarget(t as never), false, String(t));
  assert.equal(isTerminalTarget({ closest: () => undefined }), false);
});

test("while the palette is closed only the toggle is a command: arrows, Enter, Escape, Tab in a page or terminal are left alone", () => {
  for (const k of ["Escape", "ArrowDown", "ArrowUp", "Home", "End", "Enter", "Tab"]) assert.equal(commandKey(ev(k), false), undefined, k);
});

test("while open: Escape closes, arrows move, Home/End jump, Enter runs, Tab and Shift+Tab are trapped", () => {
  const want: [string, string][] = [["Escape", "close"], ["ArrowDown", "down"], ["ArrowUp", "up"], ["Home", "home"], ["End", "end"], ["Enter", "run"], ["Tab", "trap"]];
  for (const [k, c] of want) assert.equal(commandKey(ev(k), true), c, k);
  assert.equal(commandKey(ev("Tab", { shiftKey: true }), true), "trap");
  assert.equal(commandKey(ev("a"), true), undefined, "typing is the input's");
  assert.equal(commandKey(ev(" "), true), undefined);
});

test("while open: a modified navigation key is not ours (Ctrl+Home, Alt+ArrowDown, Cmd+Enter, Shift+ArrowDown)", () => {
  for (const mod of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) for (const k of ["Home", "ArrowDown", "Enter", "Escape"]) assert.equal(commandKey(ev(k, mod), true), undefined, `${k} ${JSON.stringify(mod)}`);
});

test("IME: nothing is a command while a composition is running (Enter picks the candidate, not the row)", () => {
  for (const k of ["Enter", "Escape", "ArrowDown", "Tab"]) assert.equal(commandKey(ev(k, { isComposing: true }), true), undefined, k);
  assert.equal(commandKey(ev("Enter", { isComposing: false }), true), "run");
});

test("a key named like an Object property is no command", () => {
  for (const k of ["constructor", "toString", "__proto__", "hasOwnProperty"]) assert.equal(commandKey(ev(k), true), undefined, k);
});
