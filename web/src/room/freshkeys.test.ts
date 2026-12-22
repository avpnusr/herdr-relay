// lc67 E4a: the pure part of the one-shot animation marker (freshkeys.ts) and the source pins of its hook (useFreshKeys.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextFresh, type FreshState } from "./freshkeys.ts";

const ALL = (): boolean => true;
const empty: FreshState = { seen: undefined, fresh: new Set() };
const arr = (s: ReadonlySet<string>): string[] => [...s].sort();

test("nextFresh: the first data set never marks anything fresh, whatever it holds", () => {
  const s = nextFresh(empty, ["a", "b"], ALL, true);
  assert.deepEqual(arr(s.fresh), []);
  assert.deepEqual(arr(s.seen ?? new Set()), ["a", "b"]);
});

test("nextFresh: nothing loaded yet is not 'the first data': a later set still counts as the first", () => {
  const s0 = nextFresh(empty, [], ALL, false);
  assert.equal(s0.seen, undefined);
  const s1 = nextFresh(s0, ["a"], ALL, true);
  assert.deepEqual(arr(s1.fresh), [], "the data arriving is not an event");
  const s2 = nextFresh(s1, ["a", "b"], ALL, true);
  assert.deepEqual(arr(s2.fresh), ["b"]);
});

test("nextFresh: a key that appears later and is eligible is fresh; it stays marked while it exists", () => {
  let s = nextFresh(empty, ["a"], ALL, true);
  s = nextFresh(s, ["a", "b"], ALL, true);
  assert.deepEqual(arr(s.fresh), ["b"]);
  s = nextFresh(s, ["a", "b"], ALL, true); // a later render (a poll) must not cut the animation short
  assert.deepEqual(arr(s.fresh), ["b"]);
  s = nextFresh(s, ["a", "b", "c"], ALL, true);
  assert.deepEqual(arr(s.fresh), ["b", "c"]);
});

test("nextFresh: a key that is not eligible is never fresh, and is not asked again", () => {
  let s = nextFresh(empty, ["a"], ALL, true);
  const asked: string[] = [];
  const only = (k: string): boolean => { asked.push(k); return k === "q"; };
  s = nextFresh(s, ["a", "b", "q"], only, true);
  assert.deepEqual(arr(s.fresh), ["q"]);
  s = nextFresh(s, ["a", "b", "q"], only, true);
  assert.deepEqual(asked, ["b", "q"], "eligible runs once per new key");
});

test("nextFresh: a vanished key is forgotten (also from fresh) and animates again when it returns", () => {
  let s = nextFresh(empty, ["a"], ALL, true);
  s = nextFresh(s, ["a", "b"], ALL, true);
  s = nextFresh(s, ["a"], ALL, true);
  assert.deepEqual(arr(s.fresh), []);
  assert.deepEqual(arr(s.seen ?? new Set()), ["a"], "bounded: only the previous set is kept");
  s = nextFresh(s, ["a", "b"], ALL, true);
  assert.deepEqual(arr(s.fresh), ["b"]);
});

test("nextFresh: duplicates count once; junk (non-strings, empty strings, a non-array) is ignored and never throws", () => {
  let s = nextFresh(empty, ["a", "a"], ALL, true);
  s = nextFresh(s, ["a", "b", "b", "b"], ALL, true);
  assert.deepEqual(arr(s.fresh), ["b"]);
  s = nextFresh(s, ["a", "b", 7, null, undefined, {}, ""] as unknown as string[], ALL, true);
  assert.deepEqual(arr(s.fresh), ["b"]);
  assert.doesNotThrow(() => nextFresh(s, undefined as unknown as string[], ALL, true));
  assert.doesNotThrow(() => nextFresh(undefined as unknown as FreshState, ["x"], ALL, true));
  const t = nextFresh(s, undefined as unknown as string[], ALL, true);
  assert.deepEqual(arr(t.fresh), [], "a non-array is an empty set: everything vanished");
});

test("nextFresh: a throwing eligible is not fresh and does not break the set", () => {
  let s = nextFresh(empty, ["a"], ALL, true);
  s = nextFresh(s, ["a", "b", "c"], (k) => { if (k === "b") throw new Error("x"); return true; }, true);
  assert.deepEqual(arr(s.fresh), ["c"]);
  assert.deepEqual(arr(s.seen ?? new Set()), ["a", "b", "c"]);
});

test("nextFresh: does not change its input sets", () => {
  const seen = new Set(["a"]);
  const fresh = new Set<string>();
  nextFresh({ seen, fresh }, ["a", "b"], ALL, true);
  assert.deepEqual([...seen], ["a"]);
  assert.equal(fresh.size, 0);
});

const hook = readFileSync(new URL("useFreshKeys.ts", import.meta.url), "utf8");
test("useFreshKeys.ts: the hook only wires refs around nextFresh; loaded defaults to 'keys exist'; no style, no timers", () => {
  assert.match(hook, /import \{ nextFresh, type FreshState \} from "\.\/freshkeys\.ts";/);
  assert.match(hook, /export function useFreshKeys\(keys: readonly string\[\], eligible: \(k: string\) => boolean, loaded: boolean = keys\.length > 0\): ReadonlySet<string>/);
  assert.match(hook, /const next = nextFresh\(state\.current, keys, eligible, loaded\);/);
  assert.match(hook, /useEffect\(\(\) => \{ state\.current = next; \}\)/, "committed after the render, so a re-render before the commit repeats the same answer");
  assert.match(hook, /return next\.fresh;/);
  assert.doesNotMatch(hook, /\sstyle=|setInterval|setTimeout|innerHTML/);
});
