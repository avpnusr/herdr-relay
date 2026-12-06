import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scrollLeftFor } from "./tabscroll.ts";

// a list 200 wide, scrolled to 100: it shows the content range [100, 300)
test("scrollLeftFor: an item that is already fully visible leaves the scroll position alone", () => {
  assert.equal(scrollLeftFor(200, 100, 100, 50), 100, "flush left");
  assert.equal(scrollLeftFor(200, 100, 150, 100), 100, "in the middle");
  assert.equal(scrollLeftFor(200, 100, 250, 50), 100, "flush right");
  assert.equal(scrollLeftFor(200, 0, 0, 200), 0, "exactly as wide as the list");
});

test("scrollLeftFor: clipped on the right -> its right edge is aligned to the right edge of the list", () => {
  assert.equal(scrollLeftFor(200, 100, 280, 60), 140); // item [280, 340): 340 - 200
  assert.equal(scrollLeftFor(200, 0, 500, 80), 380);
  assert.equal(scrollLeftFor(200, 100, 301, 10), 111, "just past the edge");
});

test("scrollLeftFor: clipped on the left -> its left edge is aligned to the left edge of the list", () => {
  assert.equal(scrollLeftFor(200, 100, 60, 80), 60); // item [60, 140)
  assert.equal(scrollLeftFor(200, 100, 99, 10), 99, "one pixel clipped");
  assert.equal(scrollLeftFor(200, 300, 0, 40), 0);
});

test("scrollLeftFor: an item wider than the list shows its left end; a bad number never gives a negative or NaN position", () => {
  assert.equal(scrollLeftFor(100, 0, 50, 300), 50);
  assert.equal(scrollLeftFor(100, 400, 50, 300), 50);
  assert.equal(scrollLeftFor(200, 0, -5, 40), 0, "never below zero");
  for (const bad of [NaN, Infinity]) assert.equal(scrollLeftFor(200, 100, bad, 50), 100, "an unmeasurable item changes nothing");
});

test("TabStrip scrolls the .tablist itself (scrollLeft, never scrollIntoView, no focus), not while the rename form is open, keyed on the active tab and the tab list", () => {
  const src = readFileSync(new URL("./TabStrip.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{ scrollLeftFor \} from "\.\/tabscroll\.ts"/);
  assert.match(src, /list\.current\.scrollLeft = /);
  assert.doesNotMatch(src, /scrollIntoView/, "the page must never scroll");
  assert.match(src, /if \(open !== undefined \|\| list\.current === null\) return;/);
  assert.match(src, /\[sel\.tab, tabKey, open === undefined\]/);
  assert.match(src, /<nav class="tablist" ref=\{list\}/);
  assert.match(src, /a\.tab\.active/);
});
