// lc67 D7: the pure half of the stable room layout (layoutview.ts): what the layout machine tracks, how its answer becomes the two sections, the card memo key, the chip labels.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Card } from "./roomview.ts";
import { FILTER_LABEL, computeLayout, displayOrder, effectiveFilter, layoutId, pillCount, sameCardProps, shouldTick } from "./layoutview.ts";
import { stepLayout } from "./layoutstate.ts";

const card = (paneId: string, bucket: string = "idle", extra: Record<string, unknown> = {}): Card => ({ paneId, cs: { variant: "idle", line: "available", bucket }, ...extra }) as unknown as Card;
const ids = (cs: Card[]): string[] => cs.map((c) => c.paneId);

test("computeLayout: ids are section-tagged, the working-now group (working only [lc90]) first, then needs, waiting, finished, idle; the mode follows ALL cards", () => {
  const cards = [card("i", "idle"), card("w", "working"), card("f", "finished"), card("n", "needs"), card("q", "waiting")];
  const l = computeLayout(cards, "all");
  assert.deepEqual(l.ids, ["n:w", "r:n", "r:q", "r:f", "r:i"]);
  assert.equal(l.mode, "active");
  assert.deepEqual(computeLayout([card("i"), card("f", "finished")], "all").mode, "calm");
});
test("computeLayout: a filter narrows both sections; the mode is still the whole team's", () => {
  const cards = [card("w", "working"), card("f", "finished"), card("i", "idle")];
  assert.deepEqual(computeLayout(cards, "finished").ids, ["r:f"]);
  assert.equal(computeLayout(cards, "finished").mode, "active");
  assert.deepEqual(ids(computeLayout(cards, "finished").cards), ["f"]);
  assert.deepEqual(computeLayout([], "all").ids, []);
});
test("layoutId: 'n:' for the working-now section, 'r:' for the rest", () => {
  assert.equal(layoutId("now", "p1"), "n:p1");
  assert.equal(layoutId("rest", "p1"), "r:p1");
});
test("displayOrder: the shown order wins, the card content is the live card", () => {
  const live = [card("a", "working", { label: "NEW" }), card("b", "idle"), card("c", "finished")];
  const d = displayOrder(["r:c", "n:a", "r:b"], live);
  assert.deepEqual(ids(d.now), ["a"]);
  assert.deepEqual(ids(d.rest), ["c", "b"]);
  assert.equal((d.now[0] as unknown as { label: string }).label, "NEW");
  assert.equal(d.now[0], live[0], "the very same object, never a stale copy");
});
test("displayOrder: a shown id that has no card any more is skipped (no hole, no throw)", () => {
  const d = displayOrder(["n:gone", "n:a", "r:gone2"], [card("a", "working")]);
  assert.deepEqual(ids(d.now), ["a"]);
  assert.deepEqual(d.rest, []);
});
test("displayOrder: a card that is not shown yet appears at once at the END of its live section (appending is not a reorder)", () => {
  const d = displayOrder(["n:a", "r:b"], [card("a", "working"), card("b", "idle"), card("x", "working"), card("y", "finished")]);
  assert.deepEqual(ids(d.now), ["a", "x"]);
  assert.deepEqual(ids(d.rest), ["b", "y"]);
});
test("displayOrder: a card whose bucket changed keeps its shown section (the membership is what is stabilised)", () => {
  const d = displayOrder(["n:a", "r:b"], [card("a", "idle"), card("b", "working")]);
  assert.deepEqual(ids(d.now), ["a"]);
  assert.deepEqual(ids(d.rest), ["b"]);
});
test("displayOrder: the same card never appears twice (duplicate shown ids, duplicate cards, one id in both sections)", () => {
  const d = displayOrder(["n:a", "n:a", "r:a", "r:b"], [card("a", "working"), card("a", "idle"), card("b", "idle")]);
  assert.deepEqual(ids(d.now), ["a"]);
  assert.deepEqual(ids(d.rest), ["b"]);
});
test("displayOrder: empty inputs; garbage ids are ignored", () => {
  assert.deepEqual(displayOrder([], []), { now: [], rest: [] });
  const d = displayOrder(["", "zzz", "n:", "x:a"], [card("a", "idle")]);
  assert.deepEqual(ids(d.now), []);
  assert.deepEqual(ids(d.rest), ["a"], "an unknown tag is no shown entry: the card is appended by its live section");
});
test("with the layout machine: a status change moves both panes between sections (pending 2 section moves) and lands after 10 s", () => {
  const before = [card("a", "working"), card("b", "idle")];
  const s0 = stepLayout(undefined, computeLayout(before, "all"), { frozen: false, now: 1000 });
  const after = [card("a", "idle"), card("b", "working")];
  const s1 = stepLayout(s0.state, computeLayout(after, "all"), { frozen: false, now: 2000 });
  assert.equal(s1.pending, 2, "FX3b: both panes changed section (r:a/n:a and n:b/r:b)");
  const held = displayOrder(s1.state.shown, after);
  assert.deepEqual([ids(held.now), ids(held.rest)], [["a"], ["b"]], "no swap before 10 s (pill shows 2)");
  const s2 = stepLayout(s1.state, computeLayout(after, "all"), { frozen: false, now: 12_000 });
  const moved = displayOrder(s2.state.shown, after);
  assert.deepEqual([ids(moved.now), ids(moved.rest)], [["b"], ["a"]], "10 s batch applies it");
});
test("effectiveFilter: a chip that is gone (Waiting at zero) falls back to All; a shown chip stays, even at zero", () => {
  const cards = [card("w", "working")];
  assert.equal(effectiveFilter("waiting", cards), "all");
  assert.equal(effectiveFilter("needs", cards), "needs");
  assert.equal(effectiveFilter("working", cards), "working");
  assert.equal(effectiveFilter("waiting", [card("q", "waiting")]), "waiting");
});
test("FILTER_LABEL: the words of the chips", () => {
  assert.deepEqual(FILTER_LABEL, { all: "All", working: "Working", needs: "Needs me", waiting: "Waiting", finished: "Finished", idle: "Available" });
});
test("sameCardProps: equal content in new objects is equal; any changed content, clock or callback is not", () => {
  const f = (): void => undefined;
  const mk = (over: Record<string, unknown> = {}) => ({ card: card("a", "working", { label: "Ada" }), now: 5, compact: false, running: true, leadName: "Milo", onOpen: f, onMessage: f, brief: { title: "T" }, activity: undefined, ...over });
  assert.equal(sameCardProps(mk(), mk()), true);
  assert.equal(sameCardProps(mk(), mk({ card: card("a", "working", { label: "Adb" }) })), false, "card content");
  assert.equal(sameCardProps(mk(), mk({ card: card("a", "finished", { label: "Ada" }) })), false, "bucket");
  assert.equal(sameCardProps(mk(), mk({ brief: { title: "U" } })), false, "brief");
  assert.equal(sameCardProps(mk(), mk({ activity: { x: 1 } })), false, "activity");
  assert.equal(sameCardProps(mk(), mk({ now: 6 })), false, "the clock: the ages in the text");
  assert.equal(sameCardProps(mk(), mk({ compact: true })), false);
  assert.equal(sameCardProps(mk(), mk({ running: false })), false);
  assert.equal(sameCardProps(mk(), mk({ leadName: "Kit" })), false);
  assert.equal(sameCardProps(mk(), mk({ onMessage: () => undefined })), false, "a new callback: its closure may be new");
  assert.equal(sameCardProps(mk(), mk({ onOpen: () => undefined })), false);
});

test("shouldTick [lc67 FX4 N3]: the 1 s tick only helps a change that can land: something waits, nothing freezes it, the tab is visible", () => {
  assert.equal(shouldTick(2, false, false), true);
  assert.equal(shouldTick(0, false, false), false, "nothing waits");
  assert.equal(shouldTick(2, true, false), false, "frozen: nothing can land before the unfreeze, which re-renders by itself");
  assert.equal(shouldTick(2, false, true), false, "a hidden tab does not tick");
});
test("pillCount [lc67 FX4 N2]: the 'N updates' pill counts what a FREEZE holds back, not the changes of the 10 s batch window that land by themselves", () => {
  assert.equal(pillCount(3, true), 3);
  assert.equal(pillCount(3, false), 0);
  assert.equal(pillCount(0, true), 0);
});
