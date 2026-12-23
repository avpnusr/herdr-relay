// [lc91 C] The avatar crop: a square window on the picture (centre in picture pixels, zoom 1..4) that never leaves it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampCrop, cropRect, gesture, initialCrop, keyCrop, outputEdge, zoomTo, ZOOM_MAX, ZOOM_MIN } from "./cropmath.ts";

const wide = { w: 400, h: 200 };
const tall = { w: 100, h: 300 };

test("initial crop: the whole short side, centred", () => {
  assert.deepEqual(cropRect(initialCrop(wide), wide), { x: 100, y: 0, side: 200 });
  assert.deepEqual(cropRect(initialCrop(tall), tall), { x: 0, y: 100, side: 100 });
  assert.equal(ZOOM_MIN, 1);
  assert.equal(ZOOM_MAX, 4);
});

test("clamp: zoom stays in 1..4 and the square never leaves the picture", () => {
  assert.deepEqual(cropRect(clampCrop({ cx: -50, cy: -50, zoom: 1 }, wide), wide), { x: 0, y: 0, side: 200 });
  assert.deepEqual(cropRect(clampCrop({ cx: 9999, cy: 9999, zoom: 2 }, wide), wide), { x: 300, y: 100, side: 100 });
  assert.equal(clampCrop({ cx: 0, cy: 0, zoom: 99 }, wide).zoom, 4);
  assert.equal(clampCrop({ cx: 0, cy: 0, zoom: 0.1 }, wide).zoom, 1);
  assert.equal(clampCrop({ cx: 0, cy: 0, zoom: NaN }, wide).zoom, 1);
});

test("zoomTo keeps the centre, and pulls it back in when zooming out near an edge", () => {
  assert.deepEqual(zoomTo(initialCrop(wide), wide, 2), { cx: 200, cy: 100, zoom: 2 });
  assert.deepEqual(zoomTo({ cx: 50, cy: 50, zoom: 2 }, wide, 1), { cx: 100, cy: 100, zoom: 1 });
});

test("one pointer drags the picture: right moves the window left, scaled by crop side / view size", () => {
  const c = { cx: 200, cy: 100, zoom: 2 }; // side 100 shown in a 200 px view: 2 view px per picture px
  assert.deepEqual(gesture(c, wide, [{ x: 10, y: 10 }], [{ x: 30, y: 0 }], 200), { cx: 190, cy: 105, zoom: 2 });
  assert.deepEqual(gesture(c, wide, [{ x: 0, y: 0 }], [{ x: 5000, y: 0 }], 200), { cx: 50, cy: 100, zoom: 2 }, "clamped at the left edge");
  assert.deepEqual(gesture(c, wide, [{ x: 0, y: 0 }], [{ x: 9, y: 9 }], 0), c, "a view without a size changes nothing");
});

test("two pointers pinch: the distance ratio zooms, the midpoint drags", () => {
  const before = [{ x: 90, y: 100 }, { x: 110, y: 100 }];
  assert.deepEqual(gesture(initialCrop(wide), wide, before, [{ x: 80, y: 100 }, { x: 120, y: 100 }], 200), { cx: 200, cy: 100, zoom: 2 });
  assert.deepEqual(gesture({ cx: 200, cy: 100, zoom: 2 }, wide, before, [{ x: 110, y: 100 }, { x: 130, y: 100 }], 200), { cx: 190, cy: 100, zoom: 2 });
  assert.equal(gesture(initialCrop(wide), wide, [{ x: 5, y: 5 }, { x: 5, y: 5 }], before, 200).zoom, 1, "two pointers on one spot: no division by zero");
});

test("keys: arrows move the picture like a drag, Shift moves further, + and - zoom, others are not handled", () => {
  const c = { cx: 200, cy: 100, zoom: 2 }; // side 100
  assert.deepEqual(keyCrop(c, wide, "ArrowRight", false), { cx: 195, cy: 100, zoom: 2 });
  assert.deepEqual(keyCrop(c, wide, "ArrowLeft", true), { cx: 225, cy: 100, zoom: 2 });
  assert.deepEqual(keyCrop(c, wide, "ArrowDown", false), { cx: 200, cy: 95, zoom: 2 });
  assert.deepEqual(keyCrop(c, wide, "ArrowUp", false), { cx: 200, cy: 105, zoom: 2 });
  assert.equal(keyCrop(c, wide, "+", false)!.zoom, 2.1);
  assert.equal(keyCrop(c, wide, "=", false)!.zoom, 2.1);
  assert.equal(keyCrop(c, wide, "-", false)!.zoom, 1.9);
  assert.equal(keyCrop(c, wide, "_", true)!.zoom, 1.5);
  assert.equal(keyCrop(c, wide, "Enter", false), undefined);
});

test("output edge: the crop side, between 128 (the server refuses tiny pictures) and 512", () => {
  assert.equal(outputEdge(3000), 512);
  assert.equal(outputEdge(300.4), 300);
  assert.equal(outputEdge(2.5), 128);
});
