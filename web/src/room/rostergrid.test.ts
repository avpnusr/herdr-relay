// [lc85 d1] the balanced roster grid: columns from the whole team and the tiles that fit (UI-REV3 §6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { columnsOf, fitOf, rowStartsOf } from "./rostergrid.ts";

const rows = (n: number, fit: number): number[] => {
  const c = columnsOf(n, fit);
  return Array.from({ length: Math.ceil(n / c) }, (_, i) => Math.min(c, n - i * c));
};

test("six tiles fit: the spec's arrangements, no orphan", () => {
  assert.deepEqual([4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => rows(n, 6)), [[4], [5], [6], [4, 3], [4, 4], [5, 4], [5, 5], [6, 5], [6, 6]]);
});
test("fewer fit: more balanced rows, never more columns than fit", () => {
  assert.deepEqual(rows(11, 5), [4, 4, 3]);
  assert.deepEqual(rows(9, 4), [3, 3, 3]);
  assert.equal(columnsOf(0, 6), 1);
  assert.equal(columnsOf(30, 6), 6);
});
test("fitOf: 11.5rem tiles with 1rem gaps, 1 to 6; an unmeasured width is the widest", () => {
  assert.equal(fitOf(5 * 184 + 4 * 16, 16), 5);
  assert.equal(fitOf(5 * 184 + 4 * 16 - 1, 16), 4);
  assert.equal(fitOf(5000, 16), 6);
  assert.equal(fitOf(100, 16), 1);
  assert.equal(fitOf(0, 16), 6);
  assert.equal(fitOf(1000, 20), 4, "a larger root font takes fewer columns");
});

const sizes = (shown: number, size: number): number[] => {
  const starts = [0, ...rowStartsOf(shown, size), shown];
  return starts.slice(1).map((end, i) => end - starts[i]!);
};
test("[d1g] rows are split evenly by the SHOWN count under the tile size of the whole team: larger rows first", () => {
  assert.deepEqual(sizes(7, 3), [3, 2, 2]);
  assert.deepEqual(sizes(10, 3), [3, 3, 2, 2]);
  assert.deepEqual(sizes(7, 6), [4, 3], "team 11 at fit 6, 7 shown");
  assert.deepEqual(sizes(6, 4), [3, 3]);
  assert.deepEqual(sizes(5, 6), [5]);
  assert.deepEqual(rowStartsOf(0, 6), []);
  for (let n = 1; n <= 6; n++) for (let shown = 1; shown <= 24; shown++) {
    const rows = sizes(shown, n);
    assert.equal(rows.length, Math.ceil(shown / n), "no more rows than needed");
    assert.ok(Math.max(...rows) <= n && Math.max(...rows) - Math.min(...rows) <= 1, `${shown} at ${n}: ${rows.join("+")}`);
    if (n > 2 && shown > 1) assert.ok(Math.min(...rows) > 1, `no lone card: ${shown} at ${n}: ${rows.join("+")}`);
  }
});

test("[d1f] Roster: a break element before every new row, in the grid only; the CSS keeps one row gap and drops the breaks on a phone", () => {
  const src = readFileSync(new URL("Roster.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("room-roster.css", import.meta.url), "utf8");
  assert.match(src, /rowStartsOf\(rest\.length, columnsOf\(cards\.length, fit\)\)/);
  assert.match(src, /<i key=\{`break-\$\{i\}`\} class="r-break" aria-hidden="true" \/>/);
  assert.match(css, /\.r-roster\.is-grid\s*{[^}]*column-gap:\s*1rem;\s*row-gap:\s*0\.5rem/, "a break line adds a second half gap: 1rem between rows");
  assert.match(css, /\.r-break\s*{\s*flex-basis:\s*100%;\s*block-size:\s*0;/);
  assert.match(css, /@media \(max-width: 719px\)\s*{[^@]*\.r-break\s*{\s*display:\s*none/);
});

test("Roster: the column count is a class from the whole team, measured by a ResizeObserver; the third view is Compact", () => {
  const src = readFileSync(new URL("Roster.tsx", import.meta.url), "utf8");
  assert.match(src, /columnsOf\(cards\.length, fit\)/);
  assert.match(src, /new ResizeObserver\(measure\)/);
  assert.match(src, /data-testid="roster-view-compact" aria-pressed=\{prefs\.view === "compact"\}/);
  assert.match(src, /<RosterList rows=\{rest\.map\(tileOf\)\} \{\.\.\.\(prefs\.view === "compact" \? \{ kind: "r-mini" as const \} : \{\}\)\} \/>/);
  assert.doesNotMatch(src, /style=/);
});
