import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cursorMarker, cutAttr, isWhole, sizeChip, resetTailView, toggleWhole, wholePanes } from "./tailview.ts";
import { paneKey } from "./panes.ts";

beforeEach(() => resetTailView());

test("a pane shows the tail until it is toggled; toggling twice returns to the tail", () => {
  const k = paneKey("a", "w1:p1");
  assert.equal(isWhole(k), false);
  toggleWhole(k);
  assert.equal(isWhole(k), true);
  toggleWhole(k);
  assert.equal(isWhole(k), false);
});

test("the same pane id in two sessions is two choices", () => {
  const a = paneKey("a", "w1:p1"), b = paneKey("b", "w1:p1");
  toggleWhole(a);
  assert.equal(isWhole(a), true);
  assert.equal(isWhole(b), false);
});

test("every change publishes a new set (cells re-render), resetTailView clears", () => {
  const seen: ReadonlySet<string>[] = [];
  const off = wholePanes.subscribe(() => seen.push(wholePanes.get()));
  toggleWhole("a/w1:p1");
  toggleWhole("a/w1:p2");
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  resetTailView();
  assert.equal(wholePanes.get().size, 0);
  off();
});

test("the choice lives in memory only: localStorage is never touched", () => {
  const g = globalThis as { localStorage?: unknown };
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  try {
    toggleWhole("a/w1:p1");
    isWhole("a/w1:p1");
    resetTailView();
  } finally {
    if (had) Object.defineProperty(globalThis, "localStorage", had); else delete g.localStorage;
  }
  assert.equal(touched, 0);
});

test("data-cut exists in grid cells only (0 when nothing is cut); single and zoom never get it", () => {
  assert.equal(cutAttr("cell", 4), "4");
  assert.equal(cutAttr("cell", 0), "0");
  assert.equal(cutAttr("zoom", 4), undefined);
  assert.equal(cutAttr("single", 4), undefined);
});

const chip = (o: Partial<Parameters<typeof sizeChip>[0]> = {}) => sizeChip({ variant: "cell", rows: 23, vis: 19, cut: 4, whole: false, pending: false, ...o });

test("size chip: a cell with a cut is an unpressed toggle button 'V of N rows' that offers the whole pane", () => {
  assert.deepEqual(chip(), { button: true, text: "19 of 23 rows", title: "Show the whole pane", pressed: false });
});

test("size chip: whole mode is a pressed button 'N rows' that offers the tail again", () => {
  assert.deepEqual(chip({ whole: true, vis: 23, cut: 0 }), { button: true, text: "23 rows", title: "Show the bottom of the pane", pressed: true });
});

test("size chip: nothing cut and not whole is the plain chip; single and zoom are always the plain chip", () => {
  assert.deepEqual(chip({ vis: 23, cut: 0 }), { button: false, text: "23 rows", title: "rows of the displayed terminal" });
  for (const variant of ["single", "zoom"] as const) {
    for (const extra of [{}, { whole: true }, { cut: 0, vis: 23 }, { pending: true }]) {
      const c = chip({ variant, ...extra });
      assert.equal(c.button, false);
      assert.match(c.text, /^\d+ rows$/);
    }
  }
});

test("size chip: right after a toggle the SAME button stays (no span in between, so keyboard focus is not lost) until a cut shows or the pending flag ends", () => {
  // whole -> tail: the first refit still runs at the whole font where every row fits (cut 0)
  assert.deepEqual(chip({ vis: 23, cut: 0, pending: true }), { button: true, text: "23 rows", title: "Show the whole pane", pressed: false });
  assert.equal(chip({ vis: 23, cut: 0, pending: false }).button, false, "the plain chip again once nothing is cut and nothing is pending");
  // the same render decision across the whole transition: button all the way
  const steps = [chip({ whole: true, vis: 23, cut: 0, pending: true }), chip({ vis: 23, cut: 0, pending: true }), chip({ pending: true }), chip()];
  assert.ok(steps.every((c) => c.button));
});

test("cursor marker: only while controlling with the cursor row inside the cut", () => {
  assert.equal(cursorMarker(true, true), "cursor hidden above");
  assert.equal(cursorMarker(true, false), undefined);
  assert.equal(cursorMarker(false, true), undefined);
});
