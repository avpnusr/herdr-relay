// lc67 d6a: pure room layout grouping, filters, counts, mode.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Card } from "./roomview.ts";
import {
  NOW_GROUPS, REST_GROUPS, countsOf, filterCards, groupsOf, mode, nowCards, restCards, visibleFilters,
  type FilterKey, type Group,
} from "./roomlayout.ts";
import type { CardState } from "../../../src/shared/cardstate.ts";

const card = (paneId: string, bucket: string = "idle"): Card =>
  ({ paneId, cs: { variant: "idle", line: "available", bucket } }) as unknown as Card;
const ids = (cs: Card[]): string[] => cs.map((c) => c.paneId);
const BUCKETS: CardState["bucket"][] = ["working", "needs", "waiting", "finished", "idle"];

test("counts sum to all for 0..16 generated cards over every bucket; unknown bucket -> idle", () => {
  for (let n = 0; n <= 16; n++) {
    const cards = Array.from({ length: n }, (_, i) => card(`p${i}`, i === n - 1 && n > 0 && n % 2 === 0 ? "weird" : BUCKETS[i % BUCKETS.length]!));
    const c = countsOf(cards);
    assert.equal(c.all, n);
    assert.equal(c.working + c.needs + c.waiting + c.finished + c.idle, c.all, `n=${n}`);
    const sum = (keys: FilterKey[]): number => keys.reduce((a, k) => a + c[k], 0);
    assert.equal(sum(["working", "needs", "waiting", "finished", "idle"]), c.all);
  }
});

test("groupsOf: by cs.bucket, unknown/missing goes to idle, order kept inside each group", () => {
  const cards = [
    card("w1", "working"), card("n1", "needs"), card("i1", "idle"), card("w2", "working"),
    card("x", "weird"), card("f1", "finished"), card("wait", "waiting"), card("i2", "idle"),
  ];
  const g = groupsOf(cards);
  assert.deepEqual(ids(g.working), ["w1", "w2"]);
  assert.deepEqual(ids(g.needs), ["n1"]);
  assert.deepEqual(ids(g.waiting), ["wait"]);
  assert.deepEqual(ids(g.finished), ["f1"]);
  assert.deepEqual(ids(g.idle), ["i1", "x", "i2"]);
  assert.deepEqual(Object.keys(g), ["needs", "working", "waiting", "finished", "idle"]);
  const weirdOnly = groupsOf([card("x", "unknown-bucket"), { paneId: "m" } as unknown as Card]);
  assert.deepEqual(ids(weirdOnly.idle), ["x", "m"]);
  assert.deepEqual(ids(groupsOf([]).idle), []);
});

test("nowCards/restCards concatenate in group order; NOW_GROUPS/REST_GROUPS constants", () => {
  assert.deepEqual([...NOW_GROUPS], ["needs", "working", "waiting"]);
  assert.deepEqual([...REST_GROUPS], ["finished", "idle"]);
  const cards = [card("r1", "finished"), card("i1", "idle"), card("wait", "waiting"), card("work", "working"), card("n", "needs")];
  assert.deepEqual(ids(nowCards(cards)), ["n", "work", "wait"]);
  assert.deepEqual(ids(restCards(cards)), ["r1", "i1"]);
});

test("filterCards returns a copy for all; filters by bucket; input frozen and not mutated", () => {
  const cards = Object.freeze([card("w1", "working"), card("i1", "idle"), card("w2", "working")]);
  const all = filterCards(cards, "all");
  assert.deepEqual(ids(all), ["w1", "i1", "w2"]);
  assert.notEqual(all, cards);
  all.pop();
  assert.equal(cards.length, 3, "returned all is a copy");
  assert.deepEqual(ids(filterCards(cards, "working")), ["w1", "w2"]);
  assert.deepEqual(ids(filterCards(cards, "needs")), []);
  assert.deepEqual(ids(filterCards(cards, "idle")), ["i1"]);
  assert.deepEqual(ids(filterCards([], "all")), []);
  assert.equal(groupsOf(cards).working[0]!.paneId, "w1");
  assert.deepEqual(Object.keys(countsOf(cards)).sort(), ["all", "finished", "idle", "needs", "waiting", "working"]);
});

test("visibleFilters: fixed order, waiting only when > 0", () => {
  const c = (waiting: number): Record<FilterKey, number> => ({ all: 9, working: 1, needs: 2, waiting, finished: 3, idle: 3 });
  assert.deepEqual(visibleFilters(c(0)), ["all", "working", "needs", "finished", "idle"]);
  assert.deepEqual(visibleFilters(c(2)), ["all", "working", "needs", "waiting", "finished", "idle"]);
});

test("mode: active when any now-group card (needs/working/waiting), calm otherwise", () => {
  assert.equal(mode([]), "calm");
  assert.equal(mode([card("f", "finished"), card("i", "idle"), card("x", "weird")]), "calm");
  for (const b of ["needs", "working", "waiting"] as const) assert.equal(mode([card("p", b)]), "active", b);
  assert.equal(mode([card("f", "finished"), card("w", "working")]), "active");
});

test("roomlayout never throws on null/undefined-ish input", () => {
  for (const bad of [null, undefined, 5] as unknown as Card[][]) {
    assert.doesNotThrow(() => groupsOf(bad as unknown as Card[]));
    assert.doesNotThrow(() => countsOf(bad as unknown as Card[]));
    assert.doesNotThrow(() => filterCards(bad as unknown as Card[], "all"));
    assert.equal(mode(bad as unknown as Card[]), "calm");
  }
});
