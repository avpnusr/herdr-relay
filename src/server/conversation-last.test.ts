// lastSpokenText tests [lc61]: pure, hostile line input, no fs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lastSpokenText } from "./conversation-render.ts";

const textBlock = (text: string) => ({ type: "text", text });
const message = (msg: unknown, ts?: string): string =>
  JSON.stringify({ type: "message", ...(ts !== undefined ? { timestamp: ts } : {}), message: msg });
const user = (text = "hi"): string => message({ role: "user", content: textBlock(text) });
const assistant = (content: unknown, o?: { stopReason?: string; ts?: string }): string =>
  message({ role: "assistant", content, ...(o?.stopReason !== undefined ? { stopReason: o.stopReason } : {}) }, o?.ts);
const custom = (extra?: Record<string, unknown>): string =>
  JSON.stringify({ type: "custom_message", customType: "intercom_message", display: true, content: "wake", ...extra });

test("the last of two assistant texts in one turn wins; string content works", () => {
  const r1 = lastSpokenText([assistant([textBlock("first")]), assistant([textBlock("second")])]);
  assert.deepEqual(r1, { text: "second", truncated: false });
  const r2 = lastSpokenText([assistant("just a string")]);
  assert.deepEqual(r2, { text: "just a string", truncated: false });
});

test("a user line resets: earlier text is not returned, and none after gives undefined", () => {
  assert.equal(lastSpokenText([assistant([textBlock("old turn")]), user("next")]), undefined);
  assert.deepEqual(lastSpokenText([assistant([textBlock("old")]), user("next"), assistant([textBlock("new")])]), { text: "new", truncated: false });
});

test("a custom_message resets LAZILY: the next assistant message of any content starts the new turn; an idle noWake note leaves the last words standing", () => {
  const old = assistant([textBlock("old")]);
  assert.deepEqual(lastSpokenText([old, custom()]), { text: "old", truncated: false }, "a stored note that started no turn changes nothing");
  assert.deepEqual(lastSpokenText([old, custom({ display: false })]), { text: "old", truncated: false });
  assert.deepEqual(lastSpokenText([old, JSON.stringify({ type: "custom_message" })]), { text: "old", truncated: false });
  assert.deepEqual(lastSpokenText([old, custom(), assistant([textBlock("new")])]), { text: "new", truncated: false });
  assert.equal(lastSpokenText([old, custom(), assistant([{ type: "toolCall", name: "bash", arguments: {} }])]), undefined, "the woken turn has not spoken yet");
  assert.equal(lastSpokenText([old, custom(), assistant([])]), undefined);
  assert.deepEqual(lastSpokenText([old, custom(), assistant([{ type: "toolCall", name: "bash", arguments: {} }]), assistant([textBlock("later")])]), { text: "later", truncated: false });
  assert.equal(lastSpokenText([old, custom(), user("typed")]), undefined, "a user line still resets at once");
  assert.deepEqual(lastSpokenText([old, custom(), user("typed"), assistant([textBlock("answer")])]), { text: "answer", truncated: false });
});

test("role system is ignored; tool-call-only, thinking-only and image-only messages leave the candidate unchanged", () => {
  const keep = [assistant([textBlock("kept")])];
  assert.deepEqual(lastSpokenText([...keep, message({ role: "system", sections: [] })]), { text: "kept", truncated: false });
  assert.deepEqual(lastSpokenText([...keep, assistant([{ type: "toolCall", name: "bash", arguments: {} }])]), { text: "kept", truncated: false });
  assert.deepEqual(lastSpokenText([...keep, assistant([{ type: "thinking", thinking: "hmm" }])]), { text: "kept", truncated: false });
  assert.deepEqual(lastSpokenText([...keep, assistant([{ type: "image", data: "..." }])]), { text: "kept", truncated: false });
  // image-only alone gives no text, never "[image]"
  assert.equal(lastSpokenText([assistant([{ type: "image", data: "..." }])]), undefined);
  assert.deepEqual(lastSpokenText([assistant([textBlock("only the text"), { type: "image", data: "..." }])]), { text: "only the text", truncated: false });
});

test("aborted/error with no text clears the candidate; a later text message in the same turn sets it again", () => {
  assert.equal(lastSpokenText([assistant([textBlock("let me check")]), assistant([], { stopReason: "aborted" })]), undefined);
  assert.equal(lastSpokenText([assistant([textBlock("let me check")]), assistant([], { stopReason: "error" })]), undefined);
  assert.equal(lastSpokenText([assistant([textBlock("let me check")]), assistant([{ type: "thinking", thinking: "x" }], { stopReason: "aborted" })]), undefined);
  assert.deepEqual(lastSpokenText([assistant([textBlock("let me check")]), assistant([], { stopReason: "aborted" }), assistant([textBlock("then this")])]), { text: "then this", truncated: false });
  // aborted with partial text returns that partial text
  assert.deepEqual(lastSpokenText([assistant([textBlock("partial answer")], { stopReason: "aborted" })]), { text: "partial answer", truncated: false });
});

test("whitespace-only text is no text; trailing whitespace is removed, leading kept", () => {
  assert.equal(lastSpokenText([assistant("   \n\t")]), undefined);
  assert.equal(lastSpokenText([assistant([textBlock(" \n ")], { stopReason: "stop" })]), undefined);
  // whitespace-only message after real text (stopReason stop/absent) leaves the candidate unchanged
  assert.deepEqual(lastSpokenText([assistant([textBlock("real")]), assistant("   \n ")]), { text: "real", truncated: false });
  assert.deepEqual(lastSpokenText([assistant([textBlock("  lead  \n ")])]), { text: "  lead", truncated: false });
});

test("20000-char block keeps its END cut to 4000 units, no renderer marker; exactly 4000 is not truncated", () => {
  const block = "HEAD-MARK" + "a".repeat(19983) + "END-MARK";
  assert.equal(block.length, 20000);
  const r = lastSpokenText([assistant([textBlock(block)])]);
  assert.ok(r);
  assert.equal(r.truncated, true);
  assert.equal(r.text.length, 4000);
  assert.ok(r.text.endsWith("END-MARK"));
  assert.ok(!r.text.includes("HEAD-MARK"));
  assert.ok(!r.text.includes("[... shortened]"));
  const exact = "b".repeat(3992) + "END-MARK";
  assert.equal(lastSpokenText([assistant([textBlock(exact)])])?.truncated, false);
  assert.equal(lastSpokenText([assistant([textBlock(exact)])])?.text, exact);
});

test("a surrogate pair split by the cap leaves no lone low surrogate", () => {
  const s = "\ud83d\ude00" + "a".repeat(3999); // 4001 units: the cut starts on the low surrogate
  const r = lastSpokenText([assistant([textBlock(s)])]);
  assert.ok(r);
  assert.equal(r.truncated, true);
  assert.equal(r.text, "a".repeat(3999));
  assert.ok(!/^[\udc00-\udfff]/.test(r.text));
});

test("bidi and C0/C1 controls are removed; TAB and LF survive", () => {
  const bidi = "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
  const raw = `A${bidi}B\u0007\u001b\u007f\u0085\u0000\tI\nJ`;
  const r = lastSpokenText([assistant([textBlock(raw)])]);
  assert.deepEqual(r, { text: "AB\tI\nJ", truncated: false });
});

test("garbage lines are skipped and never throw", () => {
  const lines = [
    "not json", "[]", "null", "42",
    JSON.stringify({ type: "message" }),
    JSON.stringify({ type: "message", message: {} }),
    JSON.stringify({ type: "message", message: null }),
    assistant([textBlock("good")]),
    "still not json",
  ];
  assert.deepEqual(lastSpokenText(lines), { text: "good", truncated: false });
  assert.equal(lastSpokenText(["not json", "[]", "null", "42"]), undefined);
  assert.equal(lastSpokenText([]), undefined);
});

test("at comes from the message line's own timestamp; absent when missing, non-string or unparsable", () => {
  const ts = "2026-12-18T10:00:00.000Z";
  const r1 = lastSpokenText([assistant([textBlock("first")], { ts: "2026-12-18T09:59:00.000Z" }), assistant([textBlock("second")], { ts })]);
  assert.deepEqual(r1, { text: "second", at: Date.parse(ts), truncated: false });
  const r2 = lastSpokenText([assistant([textBlock("no ts")])]);
  assert.ok(r2);
  assert.equal(Object.hasOwn(r2, "at"), false);
  assert.deepEqual(Object.keys(r2).sort(), ["text", "truncated"]);
  const r3 = lastSpokenText([assistant([textBlock("bad ts")], { ts: "not-a-date" })]);
  assert.ok(r3);
  assert.equal(Object.hasOwn(r3, "at"), false);
  const r4 = lastSpokenText([JSON.stringify({ type: "message", timestamp: 123, message: { role: "assistant", content: [textBlock("num ts")] } })]);
  assert.ok(r4);
  assert.equal(Object.hasOwn(r4, "at"), false);
});
