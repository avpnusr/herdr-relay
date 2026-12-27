// lc113-a1: the pure ask answer helpers (askRef, answersIn).
import { test } from "node:test";
import assert from "node:assert/strict";
import { askRef, answersIn, ASK_CLOSED_TEXT } from "./askanswer.ts";

test("askRef: task (id) with a task, id alone without", () => {
  assert.equal(askRef({ id: "aaaaaaaa", task: "lc113-a1" }), "lc113-a1 (aaaaaaaa)");
  assert.equal(askRef({ id: "aaaaaaaa" }), "aaaaaaaa");
  assert.equal(askRef({ id: "aaaaaaaa", task: "" }), "aaaaaaaa");
});

test("answersIn: both forms, two answers in one text, a segment runs to the next prefix", () => {
  assert.deepEqual(answersIn("Answer to lc113-a1 (aaaaaaaa): Ship it"), [
    { id: "aaaaaaaa", text: "Ship it" },
  ]);
  assert.deepEqual(answersIn("Answer to bbbbbbbb: Yes"), [
    { id: "bbbbbbbb", text: "Yes" },
  ]);
  assert.deepEqual(answersIn("Answer to lc113-a1 (aaaaaaaa): First\nAnswer to bbbbbbbb: Second"), [
    { id: "aaaaaaaa", text: "First" },
    { id: "bbbbbbbb", text: "Second" },
  ]);
});

test("answersIn: CRLF and multi-line answers are kept, trailing blank lines trimmed", () => {
  assert.deepEqual(answersIn("Answer to lc113-a1 (aaaaaaaa): line one\r\nline two\r\n\r\nAnswer to bbbbbbbb: done\r\n"), [
    { id: "aaaaaaaa", text: "line one\r\nline two" },
    { id: "bbbbbbbb", text: "done" },
  ]);
});

test("answersIn: a blank segment is dropped and closes nothing", () => {
  assert.deepEqual(answersIn("Answer to lc113-a1 (aaaaaaaa): \nAnswer to bbbbbbbb: Second"), [
    { id: "bbbbbbbb", text: "Second" },
  ]);
  assert.deepEqual(answersIn("Answer to lc113-a1 (aaaaaaaa):  "), []);
  assert.deepEqual(answersIn("Answer to aaaaaaaa:\n\nAnswer to bbbbbbbb: ok"), [
    { id: "bbbbbbbb", text: "ok" },
  ]);
});

test("answersIn: line-anchored only; an id in mid-sentence is not a match", () => {
  assert.deepEqual(answersIn("I think Answer to aaaaaaaa: yes is right"), []);
  assert.deepEqual(answersIn("Answer to lc113-a1 (aaaaaaaa): yes because Answer to bbbbbbbb: no"), [
    { id: "aaaaaaaa", text: "yes because Answer to bbbbbbbb: no" },
  ]);
  assert.deepEqual(answersIn("\nAnswer to bbbbbbbb: at line start"), [
    { id: "bbbbbbbb", text: "at line start" },
  ]);
});

test("answersIn: first occurrence wins; duplicate ids do not replace the first answer", () => {
  assert.deepEqual(answersIn("Answer to t1 (aaaaaaaa): first\nAnswer to t2 (aaaaaaaa): second"), [
    { id: "aaaaaaaa", text: "first" },
  ]);
  assert.deepEqual(answersIn("Answer to aaaaaaaa:\nAnswer to aaaaaaaa: later"), []);
});

test("answersIn: at most 8 ids, first come first served", () => {
  const lines = Array.from({ length: 9 }, (_, i) => `Answer to t${i} (${(i + 1).toString(16).padStart(8, "0")}): a${i}`).join("\n");
  const got = answersIn(lines);
  assert.equal(got.length, 8);
  assert.deepEqual(got.map((a) => a.text), Array.from({ length: 8 }, (_, i) => `a${i}`));
});

test("answersIn: strict formats (bad task, id, case, suffix)", () => {
  for (const text of [
    "Answer to bad task (aaaaaaaa): x",
    "Answer to t1 (XYZ12345): x",
    "Answer to ABCDEF12: x",
    "Answer to t1 (1234567): x",
    "Answer-to aaaaaaaa: x",
    "Answer to t1 aaaaaaaa: x",
  ]) {
    assert.deepEqual(answersIn(text), [], text);
  }
  // no space after the colon is still the same prefix
  assert.deepEqual(answersIn("Answer to aaaaaaaa:no-space"), [{ id: "aaaaaaaa", text: "no-space" }]);
});

test("answersIn: 24,000 hostile characters stay linear", () => {
  const hostile = "Answer to " + "a".repeat(24_000) + " (aaaaaaaa): x";
  const manyLines = Array.from({ length: 400 }, (_, i) => `Answer to ${"x".repeat(55)}: ${i}`).join("\n").slice(0, 24_000);
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) {
    assert.deepEqual(answersIn(hostile), []);
    answersIn(manyLines);
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `hostile input took ${ms.toFixed(1)} ms`);
});


test("[lc113-a1fix] leading spaces and tabs before the prefix are skipped per line; mid-sentence stays invalid", () => {
  assert.equal(ASK_CLOSED_TEXT, "Closed by the owner without a recorded answer");
  assert.deepEqual(answersIn("  Answer to lc113-a1 (aaaaaaaa): yes"), [{ id: "aaaaaaaa", text: "yes" }]);
  assert.deepEqual(answersIn("\tAnswer to bbbbbbbb: yes"), [{ id: "bbbbbbbb", text: "yes" }]);
  assert.deepEqual(answersIn("  \t Answer to aaaaaaaa: one\n\tAnswer to t2 (bbbbbbbb): two"), [
    { id: "aaaaaaaa", text: "one" },
    { id: "bbbbbbbb", text: "two" },
  ]);
  assert.deepEqual(answersIn("I think Answer to aaaaaaaa: yes"), [], "mid-sentence is still not a prefix");
});
