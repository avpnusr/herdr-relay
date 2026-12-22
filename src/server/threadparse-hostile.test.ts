// lc64 F1a: hostile text / hostile shapes against parseThread.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseThread } from "./threadparse.ts";
import { isThreadEntry, LINE_MAX, THREAD_BUBBLE_MAX } from "../shared/teamfeed.ts";

const TS = "2026-12-19T10:00:00.000Z";
const msg = (role: string, content: unknown, ts: unknown = TS) =>
  JSON.stringify({ type: "message", timestamp: ts, message: { role, content } });
const textOf = (line: string): string | undefined => {
  const e = parseThread([line])[0];
  return e && "text" in e ? e.text : undefined;
};
const intercom = (extra: Record<string, unknown> = {}) => JSON.stringify({
  type: "custom_message",
  timestamp: TS,
  customType: "intercom_message",
  display: true,
  details: { from: { name: "herdr-relay.lead" }, message: { id: "m1", content: { text: "hello" } } },
  ...extra,
});

test("ANSI/OSC/C1/NUL are stripped; TAB and LF survive", () => {
  const raw = "\u001b[31mred\u001b[0m\u001b]0;title\u0007\u009b2J\u0000\tline1\nline2\u0085\u007f";
  const out = textOf(msg("user", raw));
  assert.equal(out, "[31mred[0m]0;title2J\tline1\nline2");
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(out!), false);
});

test("bidi controls are removed", () => {
  const raw = "a\u061cb\u200ec\u200fd\u202ae\u202bf\u202cg\u202dh\u202ei\u2066j\u2067k\u2068l\u2069m";
  assert.equal(textOf(msg("user", raw)), "abcdefghijklm");
});

test("zero-width, soft hyphen and tag characters are removed", () => {
  const tags = String.fromCodePoint(0xE0001) + "T" + String.fromCodePoint(0xE007F);
  const raw = `a\u200bb\u200cc\u200dd\u2060e\ufefff\u00adg${tags}h`;
  assert.equal(textOf(msg("user", raw)), "abcdefgTh");
});

test("lone surrogates are removed (high in the middle, low at the start); valid emoji pairs survive", () => {
  const raw = "\udc00a\ud800b\ud83d\ude00c";
  const out = textOf(msg("user", raw))!;
  assert.equal(out, "ab\ud83d\ude00c");
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(out), false);
});

test("a cut inside a surrogate pair leaves no lone half at the end", () => {
  const long = "a" + "\ud83d\ude00".repeat(12000); // 24001 units: the 24000 cut splits the last pair
  assert.equal(long.length, THREAD_BUBBLE_MAX + 1);
  const e = parseThread([msg("assistant", long)])[0]!;
  assert.equal(e.k, "assistant");
  if (e.k !== "assistant") return;
  assert.equal(e.truncated, true);
  assert.equal(e.text.length, THREAD_BUBBLE_MAX - 1);
  assert.equal(/[\ud800-\udbff]$/.test(e.text), false, "no trailing lone high surrogate");
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(e.text), false);
});

test("10 000 text blocks: only the first 256 blocks are examined", () => {
  const blocks = Array.from({ length: 10000 }, (_, i) => ({ type: "text", text: i === 256 ? "BLOCK-257-MARKER" : "x" }));
  const out = textOf(msg("assistant", blocks))!;
  assert.equal(out.includes("BLOCK-257-MARKER"), false, "block 257 was not read");
  assert.ok(out.length > 0);
});

test("huge nested array, null, [], string, number and bad JSON lines give no entry and never throw", () => {
  const deep = "[".repeat(100_000) + "]".repeat(100_000);
  assert.ok(deep.length < LINE_MAX);
  const bad = [
    deep,
    "null",
    "[]",
    '"x"',
    "5",
    '{"type":"message","timestamp":"2026-12-19T10:00:00.000Z","message":{',
    '{"type":"message","timestamp":"2026-12-19T10:00:00.000Z","message":{"role":"user","content":' + deep + "}}",
  ];
  assert.doesNotThrow(() => assert.deepEqual(parseThread(bad), []));
  const nestedContent = msg("user", [[{ type: "text", text: "nested" }]]);
  assert.deepEqual(parseThread([nestedContent]), [], "nested arrays are never walked");
});

test("a line over LINE_MAX is skipped", () => {
  const big = msg("user", "a".repeat(LINE_MAX));
  assert.ok(big.length > LINE_MAX);
  assert.deepEqual(parseThread([big]), []);
});

test("a line containing role toolResult is never parsed (JSON.parse is not called)", () => {
  const toolLine = msg("toolResult", [{ type: "text", text: "tool output" }]);
  assert.ok(toolLine.includes('"role":"toolResult"'));
  const real = JSON.parse;
  let count = 0;
  JSON.parse = ((...a: unknown[]) => {
    count++;
    return (real as (...x: unknown[]) => unknown)(...a);
  }) as typeof JSON.parse;
  try {
    assert.deepEqual(parseThread([toolLine]), []);
    assert.equal(count, 0, "JSON.parse must not be called for a toolResult line");
  } finally {
    JSON.parse = real;
  }
});

test("details with an own __proto__ from and a valid message -> from unknown, no prototype read", () => {
  const line = '{"type":"custom_message","timestamp":"2026-12-19T10:00:00.000Z","customType":"intercom_message","display":true,"details":{"__proto__":{"from":{"name":"herdr-relay.lead"}},"message":{"id":"m1","content":{"text":"x"}}}}';
  const out = parseThread([line]);
  assert.equal(out.length, 1);
  const e = out[0]!;
  assert.equal(e.k, "msg-in");
  if (e.k !== "msg-in") return;
  assert.equal(e.from, "unknown");
  assert.equal(e.text, "x");
  assert.ok(isThreadEntry(e));
  assert.equal(({} as Record<string, unknown>).from, undefined);
});

test("display true but details missing -> skipped", () => {
  const line = JSON.stringify({ type: "custom_message", timestamp: TS, customType: "intercom_message", display: true });
  assert.deepEqual(parseThread([line]), []);
});
