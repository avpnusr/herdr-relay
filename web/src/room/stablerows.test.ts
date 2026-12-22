// lc67 E4a: the pure glue of the stable rows (stablerows.ts: stepLayout + the displayed order) and the source pins of the hook (useStableRows.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextRows, rowOrder } from "./stablerows.ts";
import type { LayoutState } from "./layoutstate.ts";

test("rowOrder: shown ids first (gone ones skipped, one row once), then ids that are not shown, at the end", () => {
  assert.deepEqual(rowOrder(["a", "b", "c"], ["c", "a", "b"]), ["a", "b", "c"], "the shown order wins over the live order");
  assert.deepEqual(rowOrder(["a", "x", "b"], ["a", "b"]), ["a", "b"], "a row that is gone is skipped");
  assert.deepEqual(rowOrder(["a", "b"], ["a", "b", "n"]), ["a", "b", "n"], "a new row appears at once, at the end");
  assert.deepEqual(rowOrder(["a", "a", "b"], ["a", "b", "b"]), ["a", "b"], "duplicates");
  assert.deepEqual(rowOrder([], ["p", "q"]), ["p", "q"]);
  assert.deepEqual(rowOrder(["a"], []), []);
  assert.deepEqual(rowOrder([], []), []);
});

test("rowOrder: junk never throws", () => {
  assert.deepEqual(rowOrder(undefined as unknown as string[], ["a"]), ["a"]);
  assert.deepEqual(rowOrder(["a"], undefined as unknown as string[]), []);
  assert.deepEqual(rowOrder(["a", 3 as unknown as string], ["a", null as unknown as string, "b"]), ["a", "b"]);
});

const run = (prev: LayoutState | undefined, ids: string[], frozen: boolean, now: number) => nextRows(prev, ids, { frozen, now });

test("nextRows: the first call shows the live order at once", () => {
  const r = run(undefined, ["a", "b"], false, 1000);
  assert.deepEqual(r.order, ["a", "b"]);
  assert.equal(r.pending, 0);
});

test("nextRows: a reorder inside the 10 s batch waits, is counted, and lands after 10 s", () => {
  const first = run(undefined, ["a", "b", "c"], false, 0);
  const wait = run(first.state, ["c", "b", "a"], false, 3000);
  assert.deepEqual(wait.order, ["a", "b", "c"]);
  assert.ok(wait.pending > 0);
  const done = run(wait.state, ["c", "b", "a"], false, 10_000);
  assert.deepEqual(done.order, ["c", "b", "a"]);
  assert.equal(done.pending, 0);
});

test("nextRows: frozen holds the order for ever (past 10 s); unfreezing after 10 s applies it", () => {
  const first = run(undefined, ["a", "b", "c"], false, 0);
  const held = run(first.state, ["c", "b", "a"], true, 60_000);
  assert.deepEqual(held.order, ["a", "b", "c"]);
  assert.ok(held.pending > 0);
  const still = run(held.state, ["c", "b", "a"], true, 120_000);
  assert.deepEqual(still.order, ["a", "b", "c"]);
  const free = run(still.state, ["c", "b", "a"], false, 120_001);
  assert.deepEqual(free.order, ["c", "b", "a"]);
  assert.equal(free.pending, 0);
});

test("nextRows: a new row is appended at once even while frozen; a row that left is skipped at once", () => {
  const first = run(undefined, ["a", "b"], false, 0);
  const grew = run(first.state, ["a", "b", "n"], true, 1000);
  assert.deepEqual(grew.order, ["a", "b", "n"]);
  const shrank = run(grew.state, ["b", "n"], true, 2000);
  assert.deepEqual(shrank.order, ["b", "n"]);
});

test("nextRows: a duplicate id in the live list is no change (no phantom pending)", () => {
  const first = run(undefined, ["a", "b"], false, 0);
  const r = run(first.state, ["a", "b", "b"], false, 3000);
  assert.equal(r.pending, 0);
  assert.deepEqual(r.order, ["a", "b"]);
});

const hook = readFileSync(new URL("useStableRows.ts", import.meta.url), "utf8");
test("useStableRows.ts: stepLayout over the pure glue; frozen = hold; 1 s tick only while pending, cleared on unmount and while hidden; no style", () => {
  assert.match(hook, /export function useStableRows\(ids: readonly string\[\], hold: boolean\): \{ order: readonly string\[\]; pending: number \}/);
  assert.match(hook, /nextRows\(state\.current, ids, \{ frozen: hold, now: nowMs\(\) \}\)/);
  assert.match(hook, /const TICK_MS = 1000;/);
  assert.match(hook, /const ticking = shouldTick\(r\.pending, hold, hidden\);/, "the tick runs only while something waits, nothing freezes it and the tab is visible [lc67 FX4 N3]");
  assert.match(hook, /if \(!ticking\) return;/);
  assert.match(hook, /const id = setInterval\(\(\) => setTick\(\(n\) => n \+ 1\), TICK_MS\);\s*return \(\) => clearInterval\(id\);/, "cleared on unmount / change");
  assert.match(hook, /document\.addEventListener\("visibilitychange", on\);\s*return \(\) => document\.removeEventListener\("visibilitychange", on\);/);
  assert.match(hook, /document\.hidden/);
  assert.doesNotMatch(hook, /\sstyle=|innerHTML/);
  assert.doesNotMatch(hook, /import \{[^}]*\b(computeLayout|displayOrder|layoutId)\b[^}]*\} from "\.\/layoutview\.ts"/, "the cards and sections of layoutview.ts are not used: the rows are plain ids");
});

// lc67 FX6: the panel renders BEFORE its data: the first state is empty and must learn the first rows (else the freeze/batch holds nothing).
test("nextRows: empty first render, then the first rows settle; a reorder within 10 s is held, counted, and applies after 10 s", () => {
  const empty = run(undefined, [], false, 0);
  assert.deepEqual(empty.order, []);
  const first = run(empty.state, ["c", "b", "a"], false, 1000); // data arrives inside the first 10 s
  assert.deepEqual(first.order, ["c", "b", "a"]);
  assert.equal(first.pending, 0);
  const wait = run(first.state, ["b", "a", "c"], false, 3000);
  assert.deepEqual(wait.order, ["c", "b", "a"], "the shown order is held, not the live one");
  assert.ok(wait.pending > 0);
  const frozen = run(wait.state, ["b", "a", "c"], true, 20_000);
  assert.deepEqual(frozen.order, ["c", "b", "a"], "frozen holds past 10 s");
  const free = run(frozen.state, ["b", "a", "c"], false, 20_001);
  assert.deepEqual(free.order, ["b", "a", "c"]);
  assert.equal(free.pending, 0);
});
test("nextRows: rows that arrive LATER than the first data still append at once, also while frozen", () => {
  const first = run(run(undefined, [], false, 0).state, ["a", "b"], false, 500);
  const grew = run(first.state, ["a", "b", "n"], true, 1000);
  assert.deepEqual(grew.order, ["a", "b", "n"]);
  assert.equal(grew.pending, 0);
});
test("nextRows: rows that all went away and come back settle again (no stale order)", () => {
  const first = run(undefined, ["a", "b"], false, 0);
  const gone = run(first.state, [], false, 10_000);
  assert.deepEqual(gone.order, []);
  const back = run(gone.state, ["b", "a"], false, 11_000);
  assert.deepEqual(back.order, ["b", "a"]);
  const wait = run(back.state, ["a", "b"], false, 12_000);
  assert.deepEqual(wait.order, ["b", "a"]);
  assert.ok(wait.pending > 0);
});
