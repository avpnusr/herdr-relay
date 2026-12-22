// lc67 fx3 N1/N4: pending counts moved survivors only; mode/calmSince hysteresis removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyNow, stepLayout, type LayoutState } from "./layoutstate.ts";

const st = (shown: string[], shownAt: number): LayoutState => ({ shown, shownAt });
const computed = (ids: string[], mode: "active" | "calm" = "active") => ({ ids, mode });
const frozen = { frozen: true, now: 20_000 };

test("N1: a removed or a new id alone has pending 0 (layoutview applies added/removed at once)", () => {
  const removed = stepLayout(st(["a", "b"], 0), computed(["a"]), frozen);
  assert.deepEqual(removed.state.shown, ["a", "b"], "frozen keeps shown ids");
  assert.equal(removed.pending, 0, "removed alone: no pill");
  const added = stepLayout(st(["a"], 0), computed(["a", "b", "c"]), frozen);
  assert.deepEqual(added.state.shown, ["a"]);
  assert.equal(added.pending, 0, "new ids alone: no pill");
  const both = stepLayout(st(["a", "b"], 0), computed(["a", "c"]), frozen);
  assert.equal(both.pending, 0, "one removed + one added, no survivor moved: no pill");
  assert.equal(stepLayout(undefined, computed([]), frozen).pending, 0);
});

test("N1: moved survivors still count by LIS and stay >= 1 when anything moved", () => {
  assert.equal(stepLayout(st(["a", "b", "c", "d", "e"], 0), computed(["e", "a", "b", "c", "d"]), frozen).pending, 1);
  assert.equal(stepLayout(st(["a", "b", "c", "d", "e"], 0), computed(["b", "a", "c", "d", "e"]), frozen).pending, 1);
  assert.equal(stepLayout(st(["a", "b", "c", "d", "e"], 0), computed(["e", "d", "c", "b", "a"]), frozen).pending, 4);
  // moved + added/removed: only the moved survivors count
  const mixed = stepLayout(st(["a", "b", "c", "d"], 0), computed(["d", "c", "b", "x"]), frozen);
  assert.equal(mixed.pending, 2, "d,c,b reversed (a removed, x added): LIS 1 -> moved 2");
});

test("N4: LayoutState has only shown/shownAt; mode hysteresis is gone and applyNow keeps only ids", () => {
  const first = stepLayout(undefined, computed(["a", "b"], "calm"), { frozen: true, now: 1000 });
  assert.deepEqual(Object.keys(first.state).sort(), ["shown", "shownAt"]);
  assert.deepEqual(first.state, { shown: ["a", "b"], shownAt: 1000 });
  const prev = st(["a"], 1000);
  const r = stepLayout(prev, computed(["b", "a"], "calm"), { frozen: true, now: 2000 });
  assert.deepEqual(Object.keys(r.state).sort(), ["shown", "shownAt"]);
  assert.deepEqual(r.state, { shown: ["a"], shownAt: 1000 });
  const s = applyNow(prev, computed(["b", "a"], "calm"), 3000);
  assert.deepEqual(s, { shown: ["b", "a"], shownAt: 3000 });
  assert.equal("mode" in s, false);
  assert.equal("calmSince" in s, false);
});

test("FX3b section moves: a pane changing section while frozen counts as pending (LIS adds 0 here)", () => {
  const r = stepLayout(st(["n:k", "r:m", "r:a", "r:p"], 0), computed(["n:k", "n:a", "r:m", "r:p"]), frozen);
  assert.deepEqual(r.state.shown, ["n:k", "r:m", "r:a", "r:p"], "frozen holds shown");
  assert.equal(r.pending, 1, "1 section move for pane a (r:a -> n:a); survivors k,m,p keep order so LIS adds 0");
  assert.equal(r.state.shownAt, 0);
  const applied = stepLayout(st(["n:k", "r:m", "r:a", "r:p"], 0), computed(["n:k", "n:a", "r:m", "r:p"]), { frozen: false, now: 20_000 });
  assert.deepEqual(applied.state.shown, ["n:k", "n:a", "r:m", "r:p"]);
  assert.equal(applied.pending, 0);
  const two = stepLayout(st(["n:a", "r:b"], 0), computed(["r:a", "n:b"]), frozen);
  assert.equal(two.pending, 2, "two panes change section -> 2");
  const mixed = stepLayout(st(["n:k", "r:m", "r:a", "r:p"], 0), computed(["n:a", "r:p", "r:m", "n:k"]), frozen);
  assert.equal(mixed.pending, 3, "a section move (1) + survivors k,m,p reversed (LIS 1 -> moved 2)");
});

test("FX3b pure add/remove stays 0; move + add together counts only the section move", () => {
  assert.equal(stepLayout(st(["n:a"], 0), computed(["n:a", "n:b"]), frozen).pending, 0, "pure add");
  assert.equal(stepLayout(st(["n:a", "r:b"], 0), computed(["n:a"]), frozen).pending, 0, "pure remove");
  const mixed = stepLayout(st(["n:k", "r:m", "r:a"], 0), computed(["n:k", "n:a", "r:m", "n:x"]), frozen);
  assert.equal(mixed.pending, 1, "a moved section (1) + x pure add (0); survivors k,m stay in order (0)");
});
