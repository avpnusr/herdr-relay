import { test } from "node:test";
import assert from "node:assert/strict";
import { createSettingsLimiter } from "./settingslimits.ts";

const make = (o: { perSec?: number; perMin?: number } = {}) => {
  let t = 0;
  const limiter = createSettingsLimiter({ now: () => t, perSec: o.perSec ?? 2, perMin: o.perMin ?? 30 });
  return { limiter, tick: (ms: number) => { t += ms; } };
};

test("2 per second per fingerprint: the third inside one second is refused, fine at +1000 ms", () => {
  const { limiter, tick } = make();
  assert.equal(limiter.take("fpA"), true);
  assert.equal(limiter.take("fpA"), true);
  assert.equal(limiter.take("fpA"), false, "the third inside one second");
  tick(1000);
  assert.equal(limiter.take("fpA"), true, "fine a second later");
});

test("30 per minute: the 31st is refused until the window slides", () => {
  const { limiter, tick } = make();
  for (let i = 0; i < 30; i++) {
    tick(1000); // always outside the second window
    assert.equal(limiter.take("fpA"), true, `take ${i + 1}`);
  }
  tick(1000);
  assert.equal(limiter.take("fpA"), false, "the 31st within the minute");
  tick(30_000); // the first take slides out
  assert.equal(limiter.take("fpA"), true);
});

test("a refused per-second call consumes nothing from the minute budget", () => {
  const { limiter, tick } = make();
  assert.equal(limiter.take("fpA"), true); // t=0
  assert.equal(limiter.take("fpA"), true); // the second inside the second
  tick(100);
  assert.equal(limiter.take("fpA"), false); // per-second refusal: the minute budget is untouched (2 slots used)
  for (let i = 0; i < 28; i++) {
    tick(1000);
    assert.equal(limiter.take("fpA"), true, `take ${i + 3} of 30`);
  }
  tick(1000);
  assert.equal(limiter.take("fpA"), false, "now all 30 minute slots are used");
});

test("two fingerprints are independent", () => {
  const { limiter } = make();
  assert.equal(limiter.take("fpA"), true);
  assert.equal(limiter.take("fpB"), true, "no shared second window");
  assert.equal(limiter.take("fpA"), true);
  assert.equal(limiter.take("fpB"), true);
  assert.equal(limiter.take("fpB"), false, "only its own window is full");
});

test("idle entries are pruned and start fresh", () => {
  const { limiter, tick } = make();
  assert.equal(limiter.take("fpA"), true);
  tick(121_000); // over the prune idle
  assert.equal(limiter.take("fpA"), true, "a fresh entry after the prune");
});

test("an order and a put share ONE budget (the settings limiter)", () => {
  const { limiter } = make();
  assert.equal(limiter.take("fpA"), true); // an order
  assert.equal(limiter.take("fpA"), true); // a put
  assert.equal(limiter.take("fpA"), false, "the shared third inside one second");
});
