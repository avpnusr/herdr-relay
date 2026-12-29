// [lc50 T1] the shared DayUsage validator: strict in BOTH directions - unknown keys are
// dropped (nothing rides into the client) and any bad shape refuses the whole object.
// Every refusal has its positive control next to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDayUsage, type DayRow, type DayUsage } from "./usageday.ts";

const row = (over: Partial<DayRow> = {}): DayRow => ({ names: ["sess-a"], usd: 1.5, ...over });
const day = (over: Partial<DayUsage> = {}): DayUsage => ({
  totalUsd: 3.75,
  rows: [row(), row({ names: ["sess-b"], usd: 2.25 })],
  otherUsd: 0,
  partial: false,
  unpricedReplies: 0,
  ...over,
});
const KEYS = (o: object) => JSON.stringify(o); // exact key comparison for the drop test

test("a good object round-trips: exactly the known keys, nothing more", () => {
  const d = day();
  assert.deepEqual(parseDayUsage(JSON.parse(JSON.stringify(d))), d);
  const withExtra = { ...day(), extra: "x", rows: [ { names: ["s"], usd: 1, nope: true } ] };
  const p = parseDayUsage(withExtra)!;
  assert.deepEqual(p, day({ rows: [row({ names: ["s"], usd: 1 })] }), "extra keys are not copied");
  assert.equal(KEYS(p), KEYS({ totalUsd: 3.75, rows: [ { names: ["s"], usd: 1 } ], otherUsd: 0, partial: false, unpricedReplies: 0 }));
  assert.equal("extra" in p, false);
});

test("money fields are finite numbers in 0..1_000_000 - each bad value refuses, 0 and the cap pass", () => {
  for (const v of [NaN, Infinity, -0.01, 1_000_000.01, "1", undefined]) {
    assert.equal(parseDayUsage(day({ totalUsd: v as number })), undefined, `totalUsd ${String(v)} refused`);
    assert.equal(parseDayUsage(day({ otherUsd: v as number })), undefined, `otherUsd ${String(v)} refused`);
    assert.equal(parseDayUsage(day({ rows: [row({ usd: v as number })] })), undefined, `row usd ${String(v)} refused`);
  }
  assert.equal(parseDayUsage(day({ totalUsd: 0, otherUsd: 0, rows: [row({ usd: 0 })] }))?.totalUsd, 0, "0 passes");
  assert.equal(parseDayUsage(day({ totalUsd: 1_000_000, otherUsd: 1_000_000, rows: [row({ usd: 1_000_000 })] }))?.totalUsd, 1_000_000, "the cap passes");
});

test("at most 64 rows: 65 refused, 64 pass", () => {
  const arr = Array.from({ length: 64 }, (_, i) => row({ names: [`n${String(i).padStart(2, "0")}`] }));
  assert.equal(parseDayUsage(day({ rows: arr }))?.rows.length, 64, "positive control: 64 pass");
  assert.equal(parseDayUsage(day({ rows: [...arr, row({ names: ["zz"] })] })), undefined, "65 refused (no cap-set partial here: the validator refuses)");
});

test("names: 1..8 non-empty strings of at most 128 chars, sorted - each refusal has its positive control", () => {
  const bad = (names: unknown[]): DayUsage => day({ rows: [row({ names: names as string[] })] });
  assert.equal(parseDayUsage(bad([])), undefined, "no names refused");
  assert.equal(parseDayUsage(day({ rows: [row({ names: ["a"] })] }))?.rows[0]?.names.length, 1, "positive control: one name");
  assert.equal(parseDayUsage(bad(["s", 1])), undefined, "a non-string name refused");
  assert.equal(parseDayUsage(bad([""])), undefined, "an empty name refused");
  assert.equal(parseDayUsage(bad(["x".repeat(129)])), undefined, "a name over 128 characters refused");
  assert.equal((parseDayUsage(day({ rows: [row({ names: ["x".repeat(128)] })] }))?.rows[0]?.names ?? [])[0]?.length, 128, "positive control: 128 characters pass");
  assert.equal(parseDayUsage(bad(["a", "b", "c", "d", "e", "f", "g", "h", "i"])), undefined, "9 names refused");
  assert.equal(parseDayUsage(day({ rows: [row({ names: ["a", "b", "c", "d", "e", "f", "g", "h"] })] }))?.rows[0]?.names.length, 8, "positive control: 8 names");
  assert.equal(parseDayUsage(bad(["b", "a"])), undefined, "unsorted names refused");
  assert.equal(parseDayUsage(day({ rows: [row({ names: ["a", "b"] })] })) !== undefined, true, "positive control: sorted names");
});

test("[lc130-b1] unpriced replies: optional for old cached answers, a bounded count when present", () => {
  const old = { totalUsd: 0, rows: [], otherUsd: 0, partial: false };
  const pOld = parseDayUsage(old);
  assert.ok(pOld !== undefined, "old cached data without the field stays readable");
  assert.equal("unpricedReplies" in pOld, false, "an absent count stays absent, never invented as 0");
  assert.equal(parseDayUsage({ ...old, unpricedReplies: 0 })?.unpricedReplies, 0, "positive control: 0 passes");
  assert.equal(parseDayUsage({ ...old, unpricedReplies: 12 })?.unpricedReplies, 12);
  assert.equal(parseDayUsage({ ...old, unpricedReplies: 1_000_000 })?.unpricedReplies, 1_000_000, "the cap passes");
  for (const v of [-1, 1.5, NaN, Infinity, 1_000_001, "2", null]) {
    assert.equal(parseDayUsage({ ...old, unpricedReplies: v }), undefined, `unpricedReplies ${String(v)} refused`);
  }
});

test("partial is required and boolean; missing rows refuse too", () => {
  const { partial, ...withoutPartial } = day() as DayUsage & Record<string, unknown>;
  assert.equal(parseDayUsage(withoutPartial), undefined, "missing partial refused");
  assert.equal(parseDayUsage(day({ partial: "true" as unknown as boolean })), undefined, "a string partial refused");
  assert.equal(parseDayUsage(day({ partial: true }))?.partial, true, "positive control: true");
  assert.equal(parseDayUsage(day({ partial: false }))?.partial, false, "positive control: false");
  const { rows, ...withoutRows } = day() as DayUsage & Record<string, unknown>;
  assert.equal(parseDayUsage(withoutRows), undefined, "missing rows refused");
  assert.equal(parseDayUsage(day({ rows: [] }))?.rows.length, 0, "positive control: an empty row list is a valid day");
  assert.equal(parseDayUsage(day({ rows: [null as unknown as DayRow] })), undefined, "a non-object row refused");
  assert.equal(parseDayUsage(day({ rows: ["x" as unknown as DayRow] })), undefined, "a non-object row (string) refused");
  assert.equal(parseDayUsage(null), undefined, "not an object");
  assert.equal(parseDayUsage([day()]), undefined, "an array is not an object");
});
