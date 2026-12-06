import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeLabel } from "./text.ts";

test("sanitizeLabel: strips ESC and other C0/C1 controls", () => {
  assert.equal(sanitizeLabel("a\u001b[0mb"), "a[0mb");
  assert.equal(sanitizeLabel("x\u0000y\u007fz"), "xyz");
  assert.equal(sanitizeLabel("a\u009bb"), "ab"); // C1
  assert.equal(sanitizeLabel("\u0007bell"), "bell");
});

test("sanitizeLabel: strips bidi overrides", () => {
  assert.equal(sanitizeLabel("a\u202eb"), "ab");
  assert.equal(sanitizeLabel("a\u2066b\u2069c"), "abc");
});

test("sanitizeLabel: strips bidi marks and zero-width chars (secrev L3)", () => {
  assert.equal(sanitizeLabel("a\u061cb\u200bc\u200dd\u200ee\u200ff\ufeffg"), "abcdefg");
});

test("sanitizeLabel: caps at 80 by default, honors max", () => {
  assert.equal(sanitizeLabel("a".repeat(200)).length, 80);
  assert.equal(sanitizeLabel("a".repeat(200), 10).length, 10);
  assert.equal(sanitizeLabel("x".repeat(90), 200).length, 90);
});

test("sanitizeLabel: keeps ordinary text", () => {
  assert.equal(sanitizeLabel("pi — agent pane #2"), "pi — agent pane #2");
  assert.equal(sanitizeLabel(""), "");
});

test("sanitizeLabel: the cut never splits a surrogate pair", () => {
  const emoji = "😀"; // 2 UTF-16 units
  const odd = "a" + emoji.repeat(40); // 81 units: the cut at 80 would leave a lone high surrogate
  const out = sanitizeLabel(odd);
  assert.ok(!/[\ud800-\udbff]$/.test(out), "no trailing high surrogate");
  assert.equal(out, "a" + emoji.repeat(39), "ends on a whole character (79 units)");
  assert.equal(sanitizeLabel(emoji.repeat(40)), emoji.repeat(40), "exactly 80 units: kept whole");
  assert.equal(sanitizeLabel(emoji.repeat(41)), emoji.repeat(40), "an even cut stays whole");
  assert.equal(sanitizeLabel("a" + emoji.repeat(10), 4), "a" + emoji, "honours max and still ends whole");
  for (const c of sanitizeLabel(odd)) assert.ok(c.length === 1 || c.length === 2); // iterating by code point never yields a lone surrogate
});
