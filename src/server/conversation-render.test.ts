// Pure renderer tests [lc44]: strings in, string out. The session-file text is HOSTILE:
// these tests feed escapes, C1 and NUL into every field and expect only the header SGR
// codes to survive. No fs, no real home, no session file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEntries, renderEntries, renderConversation } from "./conversation-render.ts";

const userLine = (content: unknown, ts?: string): string =>
  JSON.stringify({ type: "message", ...(ts !== undefined ? { timestamp: ts } : {}), message: { role: "user", content } });
const assistantLine = (content: unknown[], ts?: string): string =>
  JSON.stringify({ type: "message", ...(ts !== undefined ? { timestamp: ts } : {}), message: { role: "assistant", content } });
const toolResultLine = (content: unknown, toolName = "bash", ts?: string): string =>
  JSON.stringify({ type: "message", ...(ts !== undefined ? { timestamp: ts } : {}), message: { role: "toolResult", toolName, content } });

test("message entries: user string and block content, assistant text + toolCall (thinking omitted, file order), toolResult", () => {
  const entries = parseEntries([
    userLine("hello", "2026-12-12T09:07:38.251Z"),
    userLine([{ type: "text", text: "block one" }, { type: "text", text: "block two" }]),
    assistantLine([
      { type: "thinking", thinking: "secret thoughts" },
      { type: "text", text: "the answer" },
      { type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } },
    ]),
    toolResultLine([{ type: "text", text: "file a\nfile b" }]),
  ]);
  assert.deepEqual(entries, [
    { at: "2026-12-12 09:07:38", role: "you", text: "hello" },
    { role: "you", text: "block one\nblock two" },
    { role: "assistant", text: "the answer\n-> bash {\"command\":\"ls\"}" },
    { role: "tool", text: "file a\nfile b" },
  ]);
  const rendered = renderEntries(entries);
  assert.ok(rendered.includes("\x1b[1;32m[2026-12-12 09:07:38] you\x1b[0m\nhello\n\n"));
  assert.ok(rendered.includes("\x1b[1;36massistant\x1b[0m"));
  assert.ok(rendered.includes("\x1b[1;33mtool\x1b[0m"));
  assert.ok(!rendered.includes("secret thoughts"), "thinking is omitted");
});

test("custom_message with display === true renders as role message; display false/missing/string is skipped; customType never shown", () => {
  const entries = parseEntries([
    JSON.stringify({ type: "custom_message", customType: "intercom_message", content: "from a peer", display: true, timestamp: "2026-12-12T10:00:00Z" }),
    JSON.stringify({ type: "custom_message", customType: "intercom_message", content: "no", display: false }),
    JSON.stringify({ type: "custom_message", customType: "intercom_message", content: "no" }),
    JSON.stringify({ type: "custom_message", customType: "intercom_message", content: "no", display: "true" }),
    JSON.stringify({ type: "custom_message", customType: "intercom_message", content: [{ type: "text", text: "blocks too" }], display: true }),
  ]);
  assert.deepEqual(entries, [
    { at: "2026-12-12 10:00:00", role: "message", text: "from a peer" },
    { role: "message", text: "blocks too" },
  ]);
  const all = renderEntries(entries);
  assert.ok(all.includes("\x1b[1;35mmessage\x1b[0m"));
  assert.ok(!all.includes("intercom_message"), "customType text never appears");
});

test("other entry types and roles are skipped", () => {
  const lines = [
    JSON.stringify({ type: "session" }),
    JSON.stringify({ type: "session_info" }),
    JSON.stringify({ type: "model_change" }),
    JSON.stringify({ type: "thinking_level_change" }),
    JSON.stringify({ type: "custom", customType: "x" }),
    JSON.stringify({ type: "compaction" }),
    JSON.stringify({ type: "message", message: { role: "system", content: "sys" } }),
    JSON.stringify({ type: "message", message: { role: "bashExecution", content: "ls" } }),
    JSON.stringify({ type: "message", message: { role: "custom", content: "c" } }),
    JSON.stringify({ type: "message", message: { role: "branchSummary", content: "b" } }),
    JSON.stringify({ type: "message", message: { role: "compactionSummary", content: "c" } }),
    userLine("kept"),
  ];
  assert.deepEqual(parseEntries(lines), [{ role: "you", text: "kept" }]);
});

test("bad lines and bad fields: no throw, bad parts skipped, at absent on a bad timestamp", () => {
  const entries = parseEntries([
    "not json",
    "null",
    "[]",
    "42",
    JSON.stringify({ type: "message", message: null }),
    JSON.stringify({ type: "message", message: { role: "user", content: 5 } }),
    JSON.stringify({ type: "message", timestamp: 1733999258251, message: { role: "user", content: "numeric ts" } }),
    JSON.stringify({ type: "message", timestamp: "garbage", message: { role: "user", content: "garbage ts" } }),
    assistantLine([{ type: "toolCall", name: "bash", arguments: "not an object" }]),
    userLine("good one", "2026-12-12T09:07:38.251Z"),
  ]);
  assert.deepEqual(entries, [
    { role: "you", text: "numeric ts" },
    { role: "you", text: "garbage ts" },
    { role: "assistant", text: "-> bash" },
    { role: "you", text: "good one", at: "2026-12-12 09:07:38" },
  ]);
});

test("hostile text: no ESC beyond the header SGR, no C1, NUL or BEL anywhere in the final text", () => {
  const evil = "\u001b]52;c;base64!\u0007\u001b[2J\u001b[31mred\u009b8m\u0000\u0007";
  const entries = renderConversation([
    userLine(`a ${evil} b`, "2026-12-12T09:07:38.251Z"),
    assistantLine([{ type: "text", text: evil }, { type: "toolCall", name: `too\u001bl${evil}name`, arguments: { cmd: evil } }]),
    toolResultLine([{ type: "text", text: evil }]),
    JSON.stringify({ type: "custom_message", customType: "x", content: evil, display: true }),
  ]).text;
  // every ESC in the output is followed by [1;3 (a header colour) or [0m (the reset)
  for (let i = 0; i < entries.length; i++) {
    if (entries[i] !== "\u001b") continue;
    const rest = entries.slice(i + 1, i + 5);
    assert.ok(rest.startsWith("[1;3") || rest.startsWith("[0m"), `bare ESC at ${i}: ${JSON.stringify(entries.slice(i - 10, i + 10))}`);
  }
  for (const bad of ["\u009b", "\u009d", "\u0000", "\u0007"]) { // stripped text keeps e.g. "[2J" as plain letters - only ESC/controls must go
    assert.ok(!entries.includes(bad), `${JSON.stringify(bad)} must not survive`);
  }
});

test("a deeply nested arguments that makes JSON.stringify throw renders as [unreadable arguments]", () => {
  // depth 10000: JSON.parse survives (iterative), JSON.stringify throws RangeError (checked in node -e)
  const deep = "[".repeat(10000) + "]".repeat(10000);
  const line = `{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall","name":"bash","arguments":${deep}}]}}`;
  const entries = parseEntries([line, userLine("after the crash")]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]!.role, "assistant");
  assert.equal(entries[0]!.text, "-> bash [unreadable arguments]");
  assert.equal(entries[1]!.text, "after the crash");
});

test("caps: a 20000-char block, a 100-line toolResult, a 5000-char toolResult line, oversized arguments", () => {
  const [big] = parseEntries([userLine("x".repeat(20000))]);
  assert.equal(big!.text.length, 16384 + "\n[... shortened]".length);
  assert.ok(big!.text.endsWith("[... shortened]"));

  const [many] = parseEntries([toolResultLine(Array.from({ length: 100 }, (_, i) => ({ type: "text", text: `line ${i}` })))]);
  assert.ok(many!.text.startsWith("line 0\n"));
  assert.ok(many!.text.includes("line 39\n"), "the first 40 lines are kept");
  assert.ok(!many!.text.includes("line 40\n"), "line 41 is dropped");
  assert.ok(many!.text.endsWith("[... 60 more lines]"));

  const [one] = parseEntries([toolResultLine([{ type: "text", text: "y".repeat(5000) }])]);
  assert.equal(one!.text, "y".repeat(2048) + "\n[... shortened]");

  const [args] = parseEntries([assistantLine([{ type: "toolCall", name: "bash", arguments: { command: "z".repeat(3000) } }])]);
  const argLine = args!.text; // a single toolCall block: one line
  assert.ok(argLine.startsWith("-> bash "));
  assert.equal(argLine.length, "-> bash ".length + 2048 + 1);
  assert.ok(argLine.endsWith("…"));
});

test("toolResult caps count REAL lines: a block bigger than 16 KiB is cut by chars, not by the block cap", () => {
  // 30 lines of 200 chars: the 2048-char cut keeps about 10 lines; N + shown = 30
  const line = "a".repeat(200);
  const [few] = parseEntries([toolResultLine([{ type: "text", text: Array.from({ length: 30 }, () => line).join("\n") }])]);
  const shownPart = few!.text.slice(0, few!.text.indexOf("\n[..."));
  const shown = shownPart.split("\n").length;
  const n = 30 - shown;
  assert.ok(n > 0, `expected dropped lines, shown=${shown}`);
  assert.ok(few!.text.endsWith(`[... ${n} more lines]`), few!.text.slice(-40));
  assert.equal(shown + n, 30);

  // 1000 lines x 100 chars in ONE block (~100 KB): line counting must not stop at the 16 KiB block cap
  const [thousand] = parseEntries([toolResultLine([{ type: "text", text: Array.from({ length: 1000 }, () => "b".repeat(100)).join("\n") }])]);
  const shownPart2 = thousand!.text.slice(0, thousand!.text.indexOf("\n[..."));
  const shown2 = shownPart2.split("\n").length;
  const n2 = 1000 - shown2;
  assert.ok(n2 > 0, `expected dropped lines, shown=${shown2}`);
  assert.ok(thousand!.text.endsWith(`[... ${n2} more lines]`), thousand!.text.slice(-40));
  assert.equal(shown2 + n2, 1000);
});

test("no lone high surrogate at a toolResult char cut", () => {
  // "a" + 😀 pairs: the 2048-char cut lands between a surrogate pair
  const [sur] = parseEntries([toolResultLine([{ type: "text", text: "a" + "😀".repeat(1200) }])]);
  const body = sur!.text.slice(0, sur!.text.indexOf("\n[..."));
  assert.doesNotMatch(body, /[\ud800-\udbff](?![\udc00-\udfff])/);
  assert.equal(body.length, 2047, "the cut dropped the half pair");
});

test("a toolCall name with TAB or LF stays on one line", () => {
  const [e] = parseEntries([assistantLine([{ type: "toolCall", name: "ba\tr\nx", arguments: {} }])]);
  assert.ok(e!.text.startsWith("-> ba r x "), JSON.stringify(e!.text));
  assert.equal(e!.text.split("\n").length, 1);
});

test("timestamp formatting: ISO entry timestamp becomes [YYYY-MM-DD HH:MM:SS] UTC", () => {
  const rendered = renderEntries(parseEntries([userLine("hi", "2026-12-12T09:07:38.251Z")]));
  assert.ok(rendered.startsWith("\x1b[1;32m[2026-12-12 09:07:38] you\x1b[0m\n"));
});

test("renderConversation truncation: above 768 KiB the NEWEST entries are kept", () => {
  const lines = Array.from({ length: 60 }, (_, i) => userLine(`msg-${i} ${"a".repeat(16000)}`));
  const { text, truncated } = renderConversation(lines);
  assert.equal(truncated, true);
  assert.ok(text.includes("msg-59"), "the last entry is present");
  assert.ok(!text.includes("msg-0 "), "the first entry is cut");
});

test("empty text entries are skipped (empty content, thinking only)", () => {
  const entries = parseEntries([
    userLine([]),
    assistantLine([{ type: "thinking", thinking: "only thoughts" }]),
    userLine("kept"),
  ]);
  assert.deepEqual(entries, [{ role: "you", text: "kept" }]);
});
