import { test } from "node:test";
import assert from "node:assert/strict";
import { cellsFor, chooseLive, goLive, isConsistentLayout } from "./layout.ts";
import type { TabLayout, TabNode } from "../../src/shared/protocol.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `w1:p${i + 1}`);
const tab = (paneIds: string[], layout?: TabLayout): TabNode => ({ tabId: "w1:t1", label: "t", paneIds, ...(layout ? { layout } : {}) });
const rect = (paneId: string, x: number, y: number, w: number, h: number) => ({ paneId, x, y, w, h });
const quad: TabLayout = { width: 100, height: 40, panes: [rect("w1:p1", 0, 0, 50, 20), rect("w1:p2", 50, 0, 50, 20), rect("w1:p3", 0, 20, 50, 20), rect("w1:p4", 50, 20, 50, 20)] };

test("2x2 rects become 50% cells", () => {
  assert.deepEqual(cellsFor(tab(ids(4), quad)), [
    { paneId: "w1:p1", left: 0, top: 0, width: 50, height: 50 },
    { paneId: "w1:p2", left: 50, top: 0, width: 50, height: 50 },
    { paneId: "w1:p3", left: 0, top: 50, width: 50, height: 50 },
    { paneId: "w1:p4", left: 50, top: 50, width: 50, height: 50 },
  ]);
});

test("rects normalized to percent with gaps", () => {
  // herdr leaves a 1-cell border column/row between panes: the cells keep the real proportions, nothing is stretched
  const gap: TabLayout = { width: 101, height: 50, panes: [rect("w1:p1", 0, 0, 50, 50), rect("w1:p2", 51, 0, 50, 50)] };
  const [a, b] = cellsFor(tab(ids(2), gap));
  assert.equal(a.left, 0);
  assert.equal(a.width, 49.505); // 50 / 101 * 100, rounded to 3 decimals
  assert.equal(b.left, 50.495);
  assert.equal(b.width, 49.505);
  assert.equal(a.height, 100);
});

test("NaN rect or missing pane falls back to an even grid", () => {
  const nan: TabLayout = { ...quad, panes: [rect("w1:p1", 0, 0, Number.NaN, 20), ...quad.panes.slice(1)] };
  const missing: TabLayout = { ...quad, panes: quad.panes.slice(0, 3) }; // p4 has no rect
  const alien: TabLayout = { ...quad, panes: [...quad.panes.slice(0, 3), rect("w9:p9", 50, 20, 50, 20)] };
  for (const l of [nan, missing, alien]) {
    assert.equal(isConsistentLayout(l, ids(4)), false);
    const cells = cellsFor(tab(ids(4), l));
    assert.deepEqual(cells.map((c) => [c.paneId, c.left, c.top, c.width, c.height]), [["w1:p1", 0, 0, 50, 50], ["w1:p2", 50, 0, 50, 50], ["w1:p3", 0, 50, 50, 50], ["w1:p4", 50, 50, 50, 50]]);
  }
});

test("isConsistentLayout: negative, outside the area, overlapping, duplicate and empty rects are inconsistent", () => {
  const p = ids(2);
  const mk = (...r: ReturnType<typeof rect>[]): TabLayout => ({ width: 100, height: 40, panes: r });
  assert.equal(isConsistentLayout(mk(rect(p[0], 0, 0, 50, 40), rect(p[1], 50, 0, 50, 40)), p), true);
  assert.equal(isConsistentLayout(mk(rect(p[0], -1, 0, 50, 40), rect(p[1], 50, 0, 50, 40)), p), false);
  assert.equal(isConsistentLayout(mk(rect(p[0], 0, 0, 50, 40), rect(p[1], 60, 0, 50, 40)), p), false); // outside
  assert.equal(isConsistentLayout(mk(rect(p[0], 0, 0, 60, 40), rect(p[1], 50, 0, 50, 40)), p), false); // overlap
  assert.equal(isConsistentLayout(mk(rect(p[0], 0, 0, 50, 40), rect(p[0], 50, 0, 50, 40)), p), false); // duplicate id
  assert.equal(isConsistentLayout(mk(rect(p[0], 0, 0, 0, 40), rect(p[1], 50, 0, 50, 40)), p), false); // zero width
  assert.equal(isConsistentLayout({ width: 0, height: 40, panes: [] }, []), false);
  assert.equal(isConsistentLayout(mk(rect(p[0], 0, 0, Infinity, 40), rect(p[1], 50, 0, 50, 40)), p), false);
});

test("one pane is 100%; an empty tab has no cells; an odd count fills the last row", () => {
  assert.deepEqual(cellsFor(tab(ids(1))), [{ paneId: "w1:p1", left: 0, top: 0, width: 100, height: 100 }]);
  assert.deepEqual(cellsFor(tab([])), []);
  const three = cellsFor(tab(ids(3)));
  assert.deepEqual(three.map((c) => [c.left, c.top, c.width, c.height]), [[0, 0, 50, 50], [50, 0, 50, 50], [0, 50, 100, 50]]);
});

test("chooseLive caps at 4 and puts the focused pane first only the first time", () => {
  const order = ids(6);
  const first = chooseLive(order, { focused: "w1:p5", recent: [], cap: 4 });
  assert.deepEqual(first.live, ["w1:p5", "w1:p1", "w1:p2", "w1:p3"]);
  assert.deepEqual(first.placeholders, ["w1:p4", "w1:p6"]);
  // later: the remembered live set stays, whatever herdr focuses now
  const later = chooseLive(order, { focused: "w1:p6", recent: first.live, cap: 4 });
  assert.deepEqual([...later.live].sort(), [...first.live].sort());
  assert.deepEqual(later.placeholders, ["w1:p4", "w1:p6"]);
  // a pane that left the tree is dropped, its slot refilled in document order, no error
  const gone = chooseLive(order.filter((p) => p !== "w1:p5"), { focused: "w1:p5", recent: first.live, cap: 4 });
  assert.deepEqual([...gone.live].sort(), ["w1:p1", "w1:p2", "w1:p3", "w1:p4"]);
  assert.equal(chooseLive(ids(2), { recent: [], cap: 4 }).placeholders.length, 0);
});

test("chooseLive keeps a controlled pane live even when it was not remembered", () => {
  const r = chooseLive(ids(6), { controlled: "w1:p6", recent: ["w1:p1", "w1:p2", "w1:p3", "w1:p4"], cap: 4 });
  assert.equal(r.live.length, 4);
  assert.ok(r.live.includes("w1:p6"));
});

test("goLive never evicts the controlled pane and swaps the least recently focused one", () => {
  const live = ["w1:p1", "w1:p2", "w1:p3", "w1:p4"];
  // recent: oldest first, newest last; p3 is the least recent, but controlled -> p1 goes
  assert.deepEqual(goLive(live, "w1:p5", { controlled: "w1:p3", recent: ["w1:p3", "w1:p1", "w1:p2", "w1:p4"] }), ["w1:p5", "w1:p2", "w1:p3", "w1:p4"]);
  // a pane that was never focused counts as the oldest
  assert.deepEqual(goLive(live, "w1:p5", { recent: ["w1:p1", "w1:p2", "w1:p4"] }), ["w1:p1", "w1:p2", "w1:p5", "w1:p4"]);
  assert.deepEqual(goLive(live, "w1:p1", { recent: [] }), live); // already live
});

test("goLive returns undefined when every live pane is controlled", () => {
  assert.equal(goLive(["w1:p1"], "w1:p2", { controlled: "w1:p1", recent: [] }), undefined);
  assert.equal(goLive([], "w1:p2", { recent: [] }), undefined);
});
