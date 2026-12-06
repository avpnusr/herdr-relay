import { test } from "node:test";
import assert from "node:assert/strict";
import { createPromptLimiter } from "./promptlimits.ts";

const make = (o: { perMin?: number; gapMs?: number; globalPerMin?: number } = {}) => {
  let t = 0;
  const limiter = createPromptLimiter({ now: () => t, perMin: o.perMin ?? 6, gapMs: o.gapMs ?? 1500, globalPerMin: o.globalPerMin ?? 30 });
  return { limiter, tick: (ms: number) => { t += ms; } };
};

test("per-login: 6 per minute, the 7th is refused until the window slides", () => {
  const { limiter, tick } = make();
  for (let i = 0; i < 6; i++) {
    tick(1500); // always outside the spacing window
    assert.equal(limiter.takeLogin("fpA"), true, `take ${i + 1}`);
  }
  tick(1500);
  assert.equal(limiter.takeLogin("fpA"), false, "the 7th within the minute");
  tick(60_000); // the first take slides out of the window
  assert.equal(limiter.takeLogin("fpA"), true, "the window slides");
});

test("spacing: one per 1.5 s per fingerprint", () => {
  const { limiter, tick } = make();
  assert.equal(limiter.takeLogin("fpA"), true);
  tick(100);
  assert.equal(limiter.takeLogin("fpA"), false, "inside the 1.5 s gap");
  tick(1400);
  assert.equal(limiter.takeLogin("fpA"), true, "exactly 1.5 s later");
});

test("a refused spacing call consumes nothing from the minute budget", () => {
  const { limiter, tick } = make();
  assert.equal(limiter.takeLogin("fpA"), true); // t=0
  tick(100);
  assert.equal(limiter.takeLogin("fpA"), false); // spacing refusal: perMin must stay untouched
  // five more spaced calls: with the refused call counted, the sixth would fail
  for (let i = 0; i < 5; i++) {
    tick(1500);
    assert.equal(limiter.takeLogin("fpA"), true, `take ${i + 2} of 6`);
  }
  tick(1500);
  assert.equal(limiter.takeLogin("fpA"), false, "now all 6 minute slots are used");
});

test("two fingerprints are independent", () => {
  const { limiter, tick } = make();
  assert.equal(limiter.takeLogin("fpA"), true);
  assert.equal(limiter.takeLogin("fpB"), true); // no shared spacing or minute budget
  tick(100);
  assert.equal(limiter.takeLogin("fpA"), false);
  assert.equal(limiter.takeLogin("fpB"), false);
});

test("the global budget is one shared window over all logins", () => {
  const { limiter } = make({ globalPerMin: 2 });
  assert.equal(limiter.takeGlobal(), true);
  assert.equal(limiter.takeGlobal(), true);
  assert.equal(limiter.takeGlobal(), false, "shared over every fingerprint");
});

test("a fingerprint idle for over 2 minutes is pruned and starts fresh", () => {
  const { limiter, tick } = make();
  for (let i = 0; i < 6; i++) {
    tick(1500);
    assert.equal(limiter.takeLogin("fpA"), true);
  }
  tick(1500);
  assert.equal(limiter.takeLogin("fpA"), false, "full");
  tick(121_000); // over the 2-minute idle prune
  assert.equal(limiter.takeLogin("fpA"), true, "the entry was rebuilt fresh");
  assert.equal(limiter.takeLogin("fpB"), true, "unrelated fingerprints are unaffected");
});
