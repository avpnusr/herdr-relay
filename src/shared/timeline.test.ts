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

test("[lc89-s1] bar split: a bounded provider/model/usd list parses; old answers without split still parse", async () => {
  const { TIMELINE_SPLIT_MAX } = await import("./timeline.ts");
  assert.equal("split" in parseTimelineAnswer(good())!.lanes[0]!.bars[0]!, false, "absent split stays absent");
  const withSplit = good();
  (withSplit.lanes[0].bars[0] as Record<string, unknown>).split = [
    { provider: "claude-bridge", model: "claude-sonnet-5-5", usd: 0.25 },
    { provider: "radius", model: "glm-5.3", usd: 0 },
  ];
  const a = parseTimelineAnswer(withSplit, (m) => /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/.test(m))!;
  assert.deepEqual((a.lanes[0]!.bars[0] as { split?: unknown }).split, [
    { provider: "claude-bridge", model: "claude-sonnet-5-5", usd: 0.25 },
    { provider: "radius", model: "glm-5.3", usd: 0 },
  ]);
  const mut = (f: (s: any[]) => void) => {
    const raw = good();
    const s: any[] = [];
    (raw.lanes[0].bars[0] as Record<string, unknown>).split = s;
    f(s);
    return parseTimelineAnswer(raw, (m) => m.length > 0);
  };
  assert.notEqual(mut((s) => s.push({ provider: "LocalAI", model: "m", usd: 1 })), undefined, "a valid split passes (uppercase accepted, lc90-t5a)");
  assert.equal(mut((s) => s.push({ provider: "a b", model: "m", usd: 1 })), undefined, "space provider");
  assert.equal(mut((s) => s.push({ provider: "a".repeat(41), model: "m", usd: 1 })), undefined, "provider over 40");
  assert.equal(mut((s) => s.push({ provider: "", model: "m", usd: 1 })), undefined, "empty provider");
  assert.equal(mut((s) => s.push({ provider: 5, model: "m", usd: 1 })), undefined, "non-string provider");
  assert.equal(mut((s) => s.push({ provider: "radius", model: "x".repeat(101), usd: 1 })), undefined, "model over 100");
  assert.equal(mut((s) => s.push({ provider: "radius", model: 5, usd: 1 })), undefined, "non-string model");
  assert.equal(mut((s) => s.push({ provider: "radius", model: "m", usd: -1 })), undefined, "negative usd");
  assert.equal(mut((s) => s.push({ provider: "radius", model: "m", usd: NaN })), undefined, "NaN usd");
  assert.equal(mut((s) => s.push({ provider: "radius", model: "m", usd: Infinity })), undefined, "Infinity usd");
  const extraRaw = good();
  (extraRaw.lanes[0].bars[0] as Record<string, unknown>).split = [{ provider: "radius", model: "m", usd: 1, extra: 1 }];
  const extraOut = parseTimelineAnswer(extraRaw)!.lanes[0]!.bars[0] as { split?: unknown[] };
  assert.deepEqual(extraOut.split, [{ provider: "radius", model: "m", usd: 1 }], "extra keys are dropped from the fresh literal");
  assert.equal(mut(() => {}), undefined, "empty split is refused when present");
  assert.equal(parseTimelineAnswer({ ...good(), lanes: [{ ...good().lanes[0], bars: [{ ...good().lanes[0]!.bars[0], split: [{ provider: "radius", model: "m", usd: 1 }] }] }, good().lanes[1]] }, () => false), undefined, "modelOk rejects a split model");
  assert.equal(mut((s) => { for (let i = 0; i <= TIMELINE_SPLIT_MAX; i++) s.push({ provider: "radius", model: `m${i}`, usd: 0.01 }); }), undefined, "over the split cap");
});
