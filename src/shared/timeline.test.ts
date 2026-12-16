// [lc54] the timeline answer validator: whitelists keys, bounds numbers, validates names, never throws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTimelineAnswer, TIMELINE_MAX_LANES } from "./timeline.ts";

const good = () => ({
  from: 1_000, to: 5_000_000, partial: false, reading: false, skipped: 0,
  lanes: [
    { group: "herdr-relay", role: "lead", bars: [{ s: 1, e: 9, n: 2, usd: 0.5, model: "claude-sonnet-5-5", delegated: true }], marks: [{ ts: 5, kind: "blocked" }] },
    { group: "app", role: "pi", plain: true, bars: [], marks: [] },
  ],
  links: [{ a: 0, as: 2, b: 1, bs: 3 }],
});

test("a good answer parses to an equal copy with only whitelisted keys", () => {
  const raw = { ...good(), extra: 1 } as Record<string, unknown>;
  (raw.lanes as { x?: number }[])[0]!.x = 1;
  const a = parseTimelineAnswer(raw)!;
  assert.ok(a);
  assert.deepEqual(a, good());
  assert.equal("extra" in a, false);
});

test("every kind of hostile input is undefined, never a throw", () => {
  for (const v of [undefined, null, 1, "x", [], {}]) assert.equal(parseTimelineAnswer(v), undefined);
  const mut = (f: (a: any) => void) => { const a = good(); f(a); return parseTimelineAnswer(a); };
  assert.equal(mut((a) => { a.from = NaN; }), undefined);
  assert.equal(mut((a) => { a.to = a.from - 1; }), undefined);
  assert.equal(mut((a) => { a.to = a.from + 40 * 86_400_000; }), undefined);
  assert.equal(mut((a) => { a.lanes[0].group = "a b"; }), undefined);
  assert.equal(mut((a) => { a.lanes[0].role = "x".repeat(65); }), undefined);
  assert.equal(mut((a) => { a.lanes[0].bars[0].e = 0; }), undefined);
  assert.equal(mut((a) => { a.lanes[0].bars[0].usd = -1; }), undefined);
  assert.equal(mut((a) => { a.lanes[0].bars[0].delegated = false; }), undefined);
  assert.equal(mut((a) => { a.lanes[0].marks[0].kind = "usage"; }), undefined);
  assert.equal(mut((a) => { a.links[0].b = 2; }), undefined);
  assert.equal(mut((a) => { a.links[0].a = 0.5; }), undefined);
  assert.equal(mut((a) => { a.partial = "no"; }), undefined);
  assert.equal(mut((a) => { a.lanes = Array.from({ length: TIMELINE_MAX_LANES + 1 }, () => a.lanes[1]); }), undefined);
});

test("a model the caller rejects makes the answer undefined", () => {
  assert.equal(parseTimelineAnswer(good(), () => false), undefined);
  assert.ok(parseTimelineAnswer(good(), (m) => m.length > 0));
});
