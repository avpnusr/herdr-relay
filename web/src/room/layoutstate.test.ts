// lc67 d6a/fx3: pure layout stability state machine (batch 10 s, frozen, LIS pending, applyNow; no mode).
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNow, stepLayout, type LayoutState } from "./layoutstate.ts";

const st = (shown: string[], shownAt: number): LayoutState => ({ shown, shownAt });
const computed = (ids: string[], mode: "active" | "calm" = "active") => ({ ids, mode });

test("first call shows computed at once, pending 0, even when frozen; ids copied; state only shown/shownAt", () => {
  const ids = ["a", "b"];
  const r = stepLayout(undefined, computed(ids), { frozen: true, now: 1000 });
  assert.deepEqual(r.state, { shown: ["a", "b"], shownAt: 1000 });
  assert.equal(r.pending, 0);
  assert.notEqual(r.state.shown, ids);
  const empty = stepLayout(undefined, computed([], "calm"), { frozen: false, now: 500 });
  assert.deepEqual(empty.state, { shown: [], shownAt: 500 });
  assert.equal(empty.pending, 0);
});

test("same membership + same order -> unchanged, pending 0", () => {
  const prev = st(["a", "b"], 1000);
  const r = stepLayout(prev, computed(["a", "b"]), { frozen: false, now: 20_000 });
  assert.deepEqual(r.state, prev);
  assert.equal(r.pending, 0);
});

test("frozen keeps shown; added/removed alone pending 0; moved survivors counted by LIS", () => {
  const add = stepLayout(st(["a", "b"], 1000), computed(["a", "b", "c", "d"]), { frozen: true, now: 20_000 });
  assert.deepEqual(add.state.shown, ["a", "b"]);
  assert.equal(add.pending, 0, "added only: no pill");
  assert.equal(add.state.shownAt, 1000);
  const rem = stepLayout(st(["a", "b", "c"], 0), computed(["a", "c"]), { frozen: true, now: 20_000 });
  assert.deepEqual(rem.state.shown, ["a", "b", "c"]);
  assert.equal(rem.pending, 0, "removed only: no pill");
  const swap = stepLayout(st(["a", "b", "c"], 0), computed(["c", "b", "a"]), { frozen: true, now: 20_000 });
  assert.deepEqual(swap.state.shown, ["a", "b", "c"]);
  assert.equal(swap.pending, 2, "a and c changed position");
});

test("< 10 s since shownAt keeps; >= 10 s applies", () => {
  const prev = st(["a"], 1000);
  const two = st(["a", "b"], 1000);
  const early = stepLayout(two, computed(["b", "a"]), { frozen: false, now: 1000 + 9_999 });
  assert.deepEqual(early.state.shown, ["a", "b"]);
  assert.equal(early.pending, 1);
  assert.equal(early.state.shownAt, 1000);
  const at = stepLayout(two, computed(["b", "a"]), { frozen: false, now: 1000 + 10_000 });
  assert.deepEqual(at.state.shown, ["b", "a"]);
  assert.equal(at.state.shownAt, 11_000);
  assert.equal(at.pending, 0);
});

test("new/removed/reordered: added and removed alone do not count; moved LIS counts and applies", () => {
  const added = stepLayout(st(["a", "b"], 0), computed(["a", "b", "x", "y"]), { frozen: false, now: 20_000 });
  assert.equal(added.pending, 0);
  assert.deepEqual(added.state.shown, ["a", "b", "x", "y"]);
  const frozenAdd = stepLayout(st(["a", "b"], 0), computed(["a", "b", "x", "y"]), { frozen: true, now: 20_000 });
  assert.equal(frozenAdd.pending, 0);
  const removed = stepLayout(st(["a", "b", "c"], 0), computed(["b"]), { frozen: false, now: 20_000 });
  assert.equal(removed.pending, 0);
  assert.deepEqual(removed.state.shown, ["b"]);
  const frozenRem = stepLayout(st(["a", "b", "c"], 0), computed(["b"]), { frozen: true, now: 20_000 });
  assert.equal(frozenRem.pending, 0);
  const reorder = stepLayout(st(["a", "b", "c"], 0), computed(["c", "b", "a"]), { frozen: true, now: 20_000 });
  assert.equal(reorder.pending, 2);
});

test("LIS pending: moved survivors only; removed/new alone -> 0; reversed 5 -> 4", () => {
  const frozen = { frozen: true, now: 20_000 };
  const p = (ids: string[]) => st(ids, 0);
  assert.equal(stepLayout(p(["a", "b", "c", "d", "e"]), computed(["e", "a", "b", "c", "d"]), frozen).pending, 1);
  assert.equal(stepLayout(p(["a", "b", "c", "d", "e"]), computed(["b", "a", "c", "d", "e"]), frozen).pending, 1);
  assert.equal(stepLayout(p(["a", "b", "c", "d", "e"]), computed(["x", "a", "b", "c", "d", "e"]), frozen).pending, 0);
  assert.equal(stepLayout(p(["a", "b", "c", "d", "e"]), computed(["d", "b", "c", "a", "e"]), frozen).pending, 2);
  assert.equal(stepLayout(p(["a", "b"]), computed(["a", "b"]), frozen).pending, 0);
  assert.equal(stepLayout(p(["a", "b", "c"]), computed([]), frozen).pending, 0);
  assert.equal(stepLayout(p(["a", "b", "c", "d", "e"]), computed(["e", "d", "c", "b", "a"]), frozen).pending, 4);
  assert.equal(stepLayout(undefined, computed([]), frozen).pending, 0);
});

test("applyNow forces ids and shownAt; never throws on ids: [] or malformed inputs", () => {
  const prev = st(["a"], 1000);
  const comp = computed(["b", "a", "c"], "active");
  const s = applyNow(prev, comp, 3000);
  assert.deepEqual(s, { shown: ["b", "a", "c"], shownAt: 3000 });
  assert.notEqual(s.shown, comp.ids);
  assert.deepEqual(applyNow(undefined, computed(["x"], "calm"), 700), { shown: ["x"], shownAt: 700 });
  assert.doesNotThrow(() => stepLayout(st(["a"], 0), computed([]), { frozen: false, now: 20_000 }));
  const r = stepLayout(st(["a"], 0), computed([]), { frozen: false, now: 20_000 });
  assert.deepEqual(r.state.shown, []);
  assert.equal(r.pending, 0);
  assert.doesNotThrow(() => stepLayout(undefined, { ids: [], mode: "active" }, { frozen: false, now: 0 }));
  assert.doesNotThrow(() => applyNow(undefined, computed([], "active"), 0));
});

// lc67 FX6: the grid has the same hole when its cards arrive after an empty first render (and after the 2 s settle window).
test("stepLayout: an empty state learns the first ids at once; a later reorder is then held", () => {
  const empty = stepLayout(undefined, { ids: [] }, { frozen: false, now: 0 });
  const first = stepLayout(empty.state, { ids: ["n:a", "n:b", "r:c"] }, { frozen: false, now: 3000 });
  assert.deepEqual(first.state, { shown: ["n:a", "n:b", "r:c"], shownAt: 3000 });
  assert.equal(first.pending, 0);
  const held = stepLayout(first.state, { ids: ["n:b", "n:a", "r:c"] }, { frozen: true, now: 4000 });
  assert.deepEqual(held.state.shown, ["n:a", "n:b", "r:c"]);
  assert.ok(held.pending > 0);
});
