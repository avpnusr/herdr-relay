import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { clampWidth, commitWidth, clearWidth, MAX_WIDTH, MIN_WIDTH, readWidth, showHandle, widthForKey, WIDTH_KEY } from "./sidebarwidth.ts";
import { cssSource } from "./csssource.ts";

const store = (init?: string) => {
  const m = new Map<string, string>(init === undefined ? [] : [[WIDTH_KEY, init]]);
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

test("the handle is absent on narrow screens (the phone drawer has its own fixed width)", () => {
  assert.equal(showHandle(719), false);
  assert.equal(showHandle(720), true);
  assert.equal(showHandle(1920), true);
});

test("a stored garbage value falls back to the default", () => {
  for (const raw of ["abc", "", "NaN", "Infinity", "-Infinity", "{}", "null", "1e999"]) assert.equal(readWidth(store(raw)), undefined, raw);
  assert.equal(readWidth(store()), undefined);
  assert.equal(readWidth({ getItem: () => { throw new Error("denied"); } }), undefined); // storage blocked
  assert.equal(readWidth(store("300")), 300);
  assert.equal(readWidth(store("12")), MIN_WIDTH); // a stored number is clamped on read
  assert.equal(readWidth(store("99999")), MAX_WIDTH);
  // the stored number is bounded by 180..520 only; 50vw is the CSS clamp's job, so widening the window later gives the width back
  assert.equal(readWidth(store("500")), 500);
});

test("commit persists only a clamped number", () => {
  const s = store();
  assert.equal(commitWidth(s, 9999, 1600), MAX_WIDTH);
  assert.equal(s.m.get(WIDTH_KEY), String(MAX_WIDTH));
  assert.equal(commitWidth(s, 1, 1600), MIN_WIDTH);
  assert.equal(s.m.get(WIDTH_KEY), String(MIN_WIDTH));
  assert.equal(commitWidth(s, 301.6, 1600), 302);
  const before = s.m.get(WIDTH_KEY);
  assert.equal(commitWidth(s, NaN, 1600), undefined); // nothing garbage reaches storage
  assert.equal(commitWidth(s, Infinity, 1600), undefined);
  assert.equal(s.m.get(WIDTH_KEY), before);
  assert.deepEqual([...s.m.keys()], [WIDTH_KEY]); // a single key
  assert.equal(commitWidth(s, 220, 1600), 220); // any number is a real choice, including the old default
  assert.equal(s.m.get(WIDTH_KEY), "220");
  clearWidth(s); // reset = no stored value, the CSS 16.75rem applies
  assert.equal(s.m.has(WIDTH_KEY), false);
  assert.equal(readWidth(s), undefined);
  assert.doesNotThrow(() => commitWidth({ setItem: () => { throw new Error("quota"); }, removeItem: () => {} }, 300, 1600));
});

test("a window resize re-clamps the effective width (helper and the CSS clamp agree)", () => {
  assert.equal(clampWidth(500, 1600), 500);
  assert.equal(clampWidth(500, 800), 400); // 50vw
  assert.equal(clampWidth(500, 300), MIN_WIDTH); // the minimum wins on a tiny window
  assert.equal(clampWidth(9999, 4000), MAX_WIDTH);
  const css = cssSource();
  assert.match(css, /--sidebar-w:\s*clamp\(180px,\s*var\(--sidebar-user,\s*16\.75rem\),\s*min\(520px,\s*50vw\)\)/);
  assert.equal(MIN_WIDTH, 180);
  assert.equal(MAX_WIDTH, 520);
});

test("keyboard: arrows step 16px, Home/End jump to min/max, other keys are ignored", () => {
  assert.equal(widthForKey("ArrowRight", 300, 1600), 316);
  assert.equal(widthForKey("ArrowLeft", 300, 1600), 284);
  assert.equal(widthForKey("ArrowLeft", 185, 1600), MIN_WIDTH);
  assert.equal(widthForKey("ArrowRight", 515, 1600), MAX_WIDTH);
  assert.equal(widthForKey("Home", 300, 1600), MIN_WIDTH);
  assert.equal(widthForKey("End", 300, 1600), MAX_WIDTH);
  assert.equal(widthForKey("End", 300, 800), 400);
  assert.equal(widthForKey("a", 300, 1600), undefined);
});
