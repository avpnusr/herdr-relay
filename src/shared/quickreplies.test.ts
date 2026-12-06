import { test } from "node:test";
import assert from "node:assert/strict";
import {
  QUICK_REPLY_MAX,
  QUICK_REPLY_CHARS,
  STARTER_QUICK_REPLIES,
  normalizeReply,
  validQuickReplies,
} from "./quickreplies.ts";

test("constants: 12 x 200, the starters frozen", () => {
  assert.equal(QUICK_REPLY_MAX, 12);
  assert.equal(QUICK_REPLY_CHARS, 200);
  assert.deepEqual(STARTER_QUICK_REPLIES, ["continue", "yes", "no", "run the tests"]);
  assert.throws(() => (STARTER_QUICK_REPLIES as unknown as string[]).push("x"), "frozen");
});

test("normalizeReply: trim, line breaks and tabs become spaces, at most 200 units, a stable fixpoint", () => {
  assert.equal(normalizeReply("  yes  "), "yes");
  assert.equal(normalizeReply("a\nb"), "a b");
  assert.equal(normalizeReply("a\tb"), "a b");
  assert.equal(normalizeReply("a  b"), "a  b", "plain spaces are kept; only line breaks and tabs collapse");
  assert.equal(normalizeReply("a".repeat(200)), "a".repeat(200), "exactly 200 ok");
  assert.equal(normalizeReply("a".repeat(201)), undefined, "201 units");
  assert.equal(normalizeReply(5), undefined, "a non-string");
  assert.equal(normalizeReply(null), undefined);
  assert.equal(normalizeReply("  yes  "), "yes", "idempotent on its own output");
});

test("normalizeReply strips Cf and default-ignorable characters from the RAW text first", () => {
  assert.equal(normalizeReply("a\u202eb"), "ab", "bidi override");
  assert.equal(normalizeReply("a\u200bb"), "ab", "zero-width space");
  assert.equal(normalizeReply("a\ufe0fb"), "ab", "variation selector");
  assert.equal(normalizeReply(`a\u{E0041}b`), "ab", "tag character");
  // the strip-then-normalise order: a hidden character in front of ! is refused as a shell escape
  assert.equal(normalizeReply("!ls"), undefined, "a leading ! runs a shell command");
  assert.equal(normalizeReply("\u200b!x"), undefined, "a zero-width ! too");
  assert.equal(normalizeReply("\u{E0041}!x"), undefined, "a tag ! too");
});

test("normalizeReply: the prompt normaliser's refusals apply", () => {
  assert.equal(normalizeReply(""), undefined);
  assert.equal(normalizeReply("   "), undefined);
  assert.equal(normalizeReply("\u200b"), undefined, "only invisibles");
  assert.equal(normalizeReply("\u0001"), undefined);
  assert.equal(normalizeReply("\ud800"), undefined, "a lone surrogate");
  assert.equal(normalizeReply("a\udc00b"), undefined);
  assert.equal(normalizeReply("a\u001bb"), "ab", "ESC is removed by the normaliser");
  assert.equal(normalizeReply("\ud83d\ude00 ok"), "\ud83d\ude00 ok", "an emoji is fine");
});

test("validQuickReplies: length before elements, normalised duplicates, frozen", () => {
  assert.deepEqual(validQuickReplies([]), []);
  const twelve = Array.from({ length: 12 }, (_, i) => `r${i}`);
  assert.deepEqual(validQuickReplies(twelve), twelve, "12 ok");
  assert.equal(validQuickReplies(Array.from({ length: 13 }, (_, i) => i)), undefined, "13 non-strings: the length is refused before any element is touched");
  assert.equal(validQuickReplies(["ok", 5]), undefined, "a non-string element");
  assert.equal(validQuickReplies(["a".repeat(201)]), undefined, "an over-long element");
  assert.equal(validQuickReplies(["yes", " yes "]), undefined, "duplicates after normalisation refuse");
  assert.deepEqual(validQuickReplies(["yes", " yes ", "no"], true), ["yes", "no"], "dedupe keeps the first");
  const r = validQuickReplies(["a", "b"])!;
  assert.throws(() => (r as unknown as string[]).push("x"), "the result is frozen");
  assert.deepEqual(validQuickReplies("x"), undefined, "a non-array");
});
