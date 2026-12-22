// lc67 E3: collabview.ts, part 2: liveRows (order, message-only-without-task, cap, footers, flags).
import { test } from "node:test";
import assert from "node:assert/strict";
import { liveRows } from "./collabview.ts";
import type { Handoff, HandoffState } from "./handoffmodel.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const hf = (id: string, state: HandoffState, minAgo: number, over: Partial<Handoff> = {}): Handoff =>
  ({ id, from: "lead", to: "backend", subject: id, state, at: NOW - minAgo * MIN, ref: { t: "queue", worker: "backend", task: id }, ...over });
const ids = (r: { rows: readonly Handoff[] }): string[] => r.rows.map((x) => x.id);
const none = new Set<string>();

test("liveRows: open rows first (waits, assignments, what awaits review), then closed (result newest first)", () => {
  const r = liveRows([hf("res1", "result", 1), hf("a1", "assigned", 30), hf("w1", "waiting", 5), hf("rep", "reported", 10), hf("res2", "result", 2)], NOW, none, 10);
  assert.deepEqual(ids(r), ["w1", "a1", "rep", "res1", "res2"]);
  assert.equal(r.hasOpen, true);
});

test("liveRows: overdue rows come first, then by kind, then at desc", () => {
  const r = liveRows([hf("new", "assigned", 1), hf("old", "waiting", 40), hf("older", "assigned", 60), hf("mid", "waiting", 5)], NOW, new Set(["old", "older"]), 10);
  assert.deepEqual(ids(r), ["old", "older", "mid", "new"]);
  assert.equal(r.hasStuck, true);
});

test("liveRows: an overdue id on a closed row does not move it or set hasStuck", () => {
  const r = liveRows([hf("o", "assigned", 5), hf("res", "result", 1)], NOW, new Set(["res"]), 10);
  assert.deepEqual(ids(r), ["o", "res"]);
  assert.equal(r.hasStuck, false);
});

test("liveRows: message rows appear only when there is NO task row (assigned, waiting, reported, result)", () => {
  const msg = hf("m", "message", 1);
  for (const s of ["assigned", "waiting", "reported", "result"] as const) assert.deepEqual(ids(liveRows([msg, hf("t", s, 5)], NOW, none, 10)), ["t"], s);
  const only = liveRows([hf("m1", "message", 3), hf("m2", "message", 1)], NOW, none, 10);
  assert.deepEqual(ids(only), ["m2", "m1"], "messages alone: newest first");
  assert.equal(only.hasOpen, false);
});

test("liveRows: cut to cap; `total` is m after the message rule, the footer stays empty (the panel's 'N more' link says the rest) [fx10]", () => {
  const hs = [hf("a", "assigned", 1), hf("b", "assigned", 2), hf("c", "waiting", 3), hf("d", "assigned", 4), hf("e", "reported", 5), hf("m", "message", 0)];
  const r = liveRows(hs, NOW, none, 4);
  assert.equal(r.rows.length, 4);
  assert.deepEqual([r.footer, r.total], ["", 5]);
  const exact = liveRows(hs, NOW, none, 5);
  assert.deepEqual([exact.rows.length, exact.footer, exact.total], [5, "", 5]);
  assert.deepEqual([liveRows(hs, NOW, none, 3).rows.length, liveRows(hs, NOW, none, 3).total], [3, 5]);
  assert.equal(liveRows([], NOW, none, 4).total, 0);
});

test("liveRows: an overdue row survives the cut (it sorts first)", () => {
  const hs = [hf("n1", "assigned", 1), hf("n2", "assigned", 2), hf("n3", "assigned", 3), hf("old", "waiting", 90)];
  const r = liveRows(hs, NOW, new Set(["old"]), 2);
  assert.deepEqual(ids(r), ["old", "n1"]);
  assert.equal(r.hasStuck, true);
});

test("liveRows: footers: no rows 'No handoffs seen'; only closed rows 'Nothing open right now' (also when cut); open rows uncut: ''", () => {
  const empty = liveRows([], NOW, none, 4);
  assert.deepEqual(empty, { rows: [], footer: "No handoffs seen", hasStuck: false, hasOpen: false, total: 0 });
  const closed = liveRows([hf("r", "result", 5)], NOW, none, 4);
  assert.equal(closed.footer, "Nothing open right now");
  assert.equal(closed.hasOpen, false);
  const closedCut = liveRows([hf("r1", "result", 1), hf("r2", "result", 2), hf("r3", "result", 3)], NOW, none, 2);
  assert.equal(closedCut.footer, "Nothing open right now");
  assert.equal(closedCut.rows.length, 2);
  const open = liveRows([hf("a", "assigned", 5)], NOW, none, 4);
  assert.equal(open.footer, "");
  assert.equal(open.hasOpen, true);
});

test("liveRows: duplicate ids show once; junk rows, a junk cap and a non-array never throw", () => {
  const r = liveRows([hf("a", "assigned", 5), hf("a", "assigned", 5), null as unknown as Handoff, { id: 3 } as unknown as Handoff, hf("n", "assigned", Number.NaN)], NOW, none, 10);
  assert.deepEqual(ids(r), ["a"]);
  assert.deepEqual(liveRows(undefined as unknown as Handoff[], NOW, none, 4).rows, []);
  const five = [1, 2, 3, 4, 5].map((n) => hf(`x${n}`, "assigned", n));
  assert.equal(liveRows(five, NOW, none, -1).rows.length, 0, "a negative cap is zero rows, not 'all but the last'");
  assert.equal(liveRows(five, NOW, none, 2.9).rows.length, 2);
  assert.equal(liveRows([hf("a", "assigned", 1)], NOW, none, Number.NaN).rows.length, 0);
  assert.equal(liveRows([hf("a", "assigned", 1)], NOW, undefined as unknown as Set<string>, 4).rows.length, 1);
});

test("liveRows: the same order for the same input in any input order; the input is not changed", () => {
  const hs = [hf("a", "assigned", 5), hf("b", "waiting", 5), hf("c", "reported", 5), hf("d", "result", 5)];
  const frozen = Object.freeze(hs.map((x) => Object.freeze(x)));
  const one = ids(liveRows(frozen, NOW, none, 10));
  const two = ids(liveRows([...hs].reverse(), NOW, none, 10));
  assert.deepEqual(one, two);
  assert.deepEqual(one, ["b", "a", "c", "d"], "a wait first, then the open assignments, then the closed row [lc76]");
});

test("liveRows [lc76]: blockers and waits, open assignments, reviews, results", () => {
  const rev = { ...hf("v", "assigned", 1), ref: { t: "assign", worker: "reviewer", task: "v", review: true } } as Handoff;
  assert.deepEqual(ids(liveRows([hf("r", "result", 0), rev, hf("a", "assigned", 9), hf("w", "waiting", 12), hf("s", "assigned", 30)], NOW, new Set(["s"]), 10)), ["s", "w", "a", "v", "r"]);
});
