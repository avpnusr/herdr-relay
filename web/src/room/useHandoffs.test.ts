// lc67 E4b: useHandoffs, source pins (the hook only memoises; handoffinput.test.ts covers the input).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("useHandoffs.ts", import.meta.url), "utf8");

test("useHandoffs: memoised on the inputs by reference and the 30 s bucket of now; builds with buildHandoffs2 over handoffArgs", () => {
  assert.match(src, /import \{ buildHandoffs2 \} from "\.\/handoffall\.ts";/);
  assert.match(src, /import \{ handoffArgs, type HandoffInput \} from "\.\/handoffinput\.ts";/);
  assert.match(src, /export function useHandoffs\(i: HandoffInput\): Handoff\[\]/);
  assert.match(src, /const bucket = Math\.floor\(i\.now \/ 30_000\);/);
  assert.match(src, /\[i\.session, i\.qa, i\.qa\?\.a\?\.roles, i\.snap, i\.feed, i\.leadPane, i\.cards, bucket\]/);
  assert.match(src, /buildHandoffs2\(handoffArgs\(i\)\)/);
});

test("useHandoffs: no style attribute, no timer, no DOM, no signal (now and inputs are passed in)", () => {
  assert.doesNotMatch(src, /\sstyle=|setInterval|setTimeout|useNow|useSignal|document\.|innerHTML/);
  assert.ok(src.split("\n").length <= 60);
});
