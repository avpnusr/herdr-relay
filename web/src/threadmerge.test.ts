import { test } from "node:test";
import assert from "node:assert/strict";
import type { ThreadEntry } from "../../src/shared/teamfeed.ts";
import { mergeWindow, THREAD_HELD_MAX } from "./threadmerge.ts";

const you = (at: number): ThreadEntry => ({ k: "you", at, text: `m${at}` });
const tool = (at: number, name: string): ThreadEntry => ({ k: "tool", at, name });
const range = (from: number, to: number): ThreadEntry[] => {
  const out: ThreadEntry[] = [];
  for (let at = from; at <= to; at++) out.push(you(at));
  return out;
};
const ats = (e: readonly ThreadEntry[]) => e.map((x) => x.at);

test("empty held -> win, replaced false", () => {
  const win = range(1, 5);
  assert.deepEqual(mergeWindow([], win), { entries: win, replaced: false });
  assert.deepEqual(mergeWindow([], []), { entries: [], replaced: false });
});

test("overlap: held tail equals the window head -> held + new tail, replaced false", () => {
  const held = range(1, 5);
  const win = range(3, 8);
  const r = mergeWindow(held, win);
  assert.equal(r.replaced, false);
  assert.deepEqual(ats(r.entries), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(r.entries.slice(0, 2), held.slice(0, 2), "the old entries are kept as they were");
});

test("window slid by 3 keeps the old head and appends the 3 new entries", () => {
  const held = range(1, 60);
  const win = range(4, 63);
  const r = mergeWindow(held, win);
  assert.equal(r.replaced, false);
  assert.deepEqual(ats(r.entries), Array.from({ length: 63 }, (_, i) => i + 1));
});

test("two identical tool entries next to each other: no duplicate, none lost", () => {
  const held: ThreadEntry[] = [you(1), tool(2, "read"), tool(2, "read")];
  const win: ThreadEntry[] = [tool(2, "read"), tool(2, "read"), you(3)];
  const r = mergeWindow(held, win);
  assert.equal(r.replaced, false);
  assert.deepEqual(r.entries, [you(1), tool(2, "read"), tool(2, "read"), you(3)]);
});

test("no overlap -> win, replaced true", () => {
  const held = range(1, 3);
  const win = range(10, 12);
  const r = mergeWindow(held, win);
  assert.equal(r.replaced, true);
  assert.deepEqual(r.entries, win);
});

test("result is cut to the LAST 600 entries", () => {
  assert.equal(THREAD_HELD_MAX, 600);
  const held = range(1, 600);
  const slid = mergeWindow(held, range(4, 603));
  assert.equal(slid.replaced, false);
  assert.deepEqual(ats(slid.entries), Array.from({ length: 600 }, (_, i) => i + 4));
  const big = mergeWindow([], range(1, 650));
  assert.equal(big.replaced, false);
  assert.deepEqual(ats(big.entries), Array.from({ length: 600 }, (_, i) => i + 51));
});
