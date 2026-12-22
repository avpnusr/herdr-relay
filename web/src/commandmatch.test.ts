// lc67 C2-T2: the command menu's matcher. Pure, no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rank, score } from "./commandmatch.ts";

const items = (...labels: string[]) => labels.map((label, i) => ({ id: `i${i}`, label }));

test("score: prefix of the whole text beats a word start beats a substring beats an in-order subsequence", () => {
  const p = score("tim", "Timeline")!, w = score("tim", "Work timeline")!, s = score("mel", "Work timeline")!, q = score("tmln", "Work timeline")!;
  assert.ok(p > w && w > s && s > q && q > 0, JSON.stringify([p, w, s, q]));
});

test("score: no match is undefined; case and outer spaces do not matter; the empty query matches everything with the same score", () => {
  assert.equal(score("xyz", "Timeline"), undefined);
  assert.equal(score("TIM", "tImEliNe"), score("tim", "Timeline"));
  assert.equal(score("  tim  ", "Timeline"), score("tim", "Timeline"));
  assert.equal(score("", "Timeline"), score("   ", "Timeline"));
  assert.notEqual(score("", "Timeline"), undefined);
});

test("score: every token must match (AND), in any order", () => {
  assert.ok(score("work line", "Work timeline") !== undefined);
  assert.ok(score("line work", "Work timeline") !== undefined);
  assert.equal(score("work zzz", "Work timeline"), undefined);
  assert.equal(score("zzz work", "Work timeline"), undefined);
});

test("score: a subsequence needs letters only; a token with a digit or a symbol is matched as a substring only", () => {
  assert.ok(score("wtl", "Work timeline") !== undefined);
  assert.equal(score("w1l", "Work timeline"), undefined);
  assert.equal(score("w-l", "Work timeline"), undefined);
  assert.equal(score("w1l", "Work 1 timeline"), undefined, "w..1..l is in order in the text, but a token with a digit is no subsequence");
  assert.ok(score("wtl", "Work 1 timeline") !== undefined);
  assert.ok(score("w1", "agent w1:p2") !== undefined, "a pane id is found as a word start");
});

test("score: word start means after a non letter or digit; the middle of a word is only a substring", () => {
  assert.ok(score("line", "Work-line")! > score("ine", "Work-line")!);
  assert.ok(score("ork", "Work")! === score("ork", "Work")! && score("ork", "Work")! < score("wor", "Work")!);
});

test("score: regex characters in the query are plain text", () => {
  assert.equal(score(".*", "Timeline"), undefined);
  assert.ok(score("(", "Sign (out)") !== undefined);
  assert.equal(score("[", "Timeline"), undefined);
});

test("score: a hostile query does not blow up (very long, unicode)", () => {
  assert.equal(score("x".repeat(10_000), "Timeline"), undefined);
  assert.ok(score("é", "Café") !== undefined);
  assert.equal(score("😀", "Café"), undefined);
});

test("rank: the empty query keeps the input (group) order and the max", () => {
  const list = items("b", "a", "c");
  assert.deepEqual(rank(list, "").map((i) => i.id), ["i0", "i1", "i2"]);
  assert.deepEqual(rank(items(..."abcdefghij".split("")), "", 3).map((i) => i.id), ["i0", "i1", "i2"]);
});

test("rank: best match first, ties keep the input order (stable), non matches are dropped", () => {
  const list = items("Work timeline", "Timeline", "Sign out", "Timeline two", "My timeline");
  assert.deepEqual(rank(list, "tim").map((i) => i.label), ["Timeline", "Timeline two", "Work timeline", "My timeline"]);
  assert.deepEqual(rank(list, "zzz"), []);
});

test("rank: the same query twice gives the same order, and max cuts the tail after ranking", () => {
  const list = items(...Array.from({ length: 80 }, (_, i) => `item ${i}`));
  assert.equal(rank(list, "item").length, 50);
  assert.equal(rank(list, "item", 5).length, 5);
  assert.deepEqual(rank(list, "item").map((i) => i.id), rank(list, "item").map((i) => i.id));
  assert.deepEqual(rank(list, "item 7").map((i) => i.label).slice(0, 2), ["item 7", "item 70"]);
});

test("rank: keywords find an item the label does not (Sign out by 'log out'), but a label match wins", () => {
  const list = [{ id: "a", label: "Sign out", keywords: "log out logout" }, { id: "b", label: "Logs" }];
  assert.deepEqual(rank(list, "log out").map((i) => i.id), ["a"]);
  assert.deepEqual(rank(list, "log").map((i) => i.id), ["b", "a"], "the label match first");
});

test("rank: does not mutate the input and reads only the first cap of a huge list is the caller's job (no throw on 10 000 items)", () => {
  const list = items(...Array.from({ length: 10_000 }, (_, i) => `x${i}`));
  const copy = [...list];
  assert.equal(rank(list, "x9", 50).length, 50);
  assert.deepEqual(list, copy);
});
