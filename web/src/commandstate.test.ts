// lc67 C2-T2: the command menu's open state and the focus return. The element provider is injected (no DOM in node).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { closeCommand, cmdOpen, openCommand, returnCommandFocus, toggleCommand, type Focusable } from "./commandstate.ts";

const el = (name: string, log: string[], connected = true): Focusable => ({ focus: () => { log.push(name); }, isConnected: connected });
const env = (active: Focusable | null, trigger: Focusable | null) => ({ active: () => active, trigger: () => trigger });

beforeEach(() => { closeCommand(); returnCommandFocus(); });

test("openCommand / closeCommand flip the signal; opening twice and closing twice are harmless", () => {
  const log: string[] = [];
  assert.equal(cmdOpen.get(), false);
  openCommand(env(el("a", log), null));
  openCommand(env(el("b", log), null));
  assert.equal(cmdOpen.get(), true);
  closeCommand();
  closeCommand();
  assert.equal(cmdOpen.get(), false);
  returnCommandFocus();
  assert.deepEqual(log, ["a"], "the first opener is kept: the second open did nothing");
});

test("subscribers hear every change once", () => {
  const seen: boolean[] = [];
  const off = cmdOpen.subscribe(() => seen.push(cmdOpen.get()));
  openCommand(env(null, null)); openCommand(env(null, null)); closeCommand(); closeCommand();
  off();
  assert.deepEqual(seen, [true, false]);
});

test("toggleCommand opens a closed menu and closes an open one", () => {
  toggleCommand(env(null, null));
  assert.equal(cmdOpen.get(), true);
  toggleCommand(env(null, null));
  assert.equal(cmdOpen.get(), false);
});

test("focus goes back to the element that was active at open, once", () => {
  const log: string[] = [];
  openCommand(env(el("opener", log), el("trigger", log)));
  closeCommand();
  assert.deepEqual(log, [], "closing alone does not move focus: the dialog is still mounted and the page inert");
  returnCommandFocus();
  returnCommandFocus();
  assert.deepEqual(log, ["opener"]);
});

test("no active element (the body), or one that left the page: the trigger gets the focus", () => {
  const log: string[] = [];
  openCommand(env(null, el("trigger", log)));
  closeCommand(); returnCommandFocus();
  openCommand(env(el("gone", log, false), el("trigger", log)));
  closeCommand(); returnCommandFocus();
  assert.deepEqual(log, ["trigger", "trigger"]);
});

test("an opener that left the page while the menu was open: the trigger, looked up at the time of the return", () => {
  const log: string[] = [];
  const o = { focus: () => { log.push("opener"); }, isConnected: true };
  openCommand(env(o, el("trigger", log)));
  o.isConnected = false;
  closeCommand(); returnCommandFocus();
  assert.deepEqual(log, ["trigger"]);
});

test("nothing to focus at all is not an error; a focus() that throws is swallowed", () => {
  openCommand(env(null, null));
  closeCommand();
  returnCommandFocus();
  openCommand(env({ focus: () => { throw new Error("x"); } }, null));
  closeCommand();
  assert.doesNotThrow(() => returnCommandFocus());
});

test("the opener is not remembered across opens: a fresh open without return forgets the old one", () => {
  const log: string[] = [];
  openCommand(env(el("first", log), null));
  closeCommand(); // the action opened another overlay: no returnCommandFocus
  openCommand(env(el("second", log), null));
  closeCommand(); returnCommandFocus();
  assert.deepEqual(log, ["second"]);
});
