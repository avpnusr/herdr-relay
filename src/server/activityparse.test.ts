// lc65 A1: activityparse maps parseThread entries to ticks (no text ever).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTickLine, ticksOf, type Tick } from "./activityparse.ts";
import { LINE_MAX } from "../shared/teamfeed.ts";

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);
// the shapes of tests/e2e/convlines.ts (copied, not imported)
const userLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: text } }) + "\n";
const asstLine = (text: string): string =>
  JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";
const toolCallLine = (name: string, args: Record<string, unknown>): string =>
  JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "toolCall", name, arguments: args }] } }) + "\n";
const sentMarker = (id: string, to: string, text: string): string =>
  JSON.stringify({ type: "custom", timestamp: TS, customType: "intercom_sent", data: { messageId: id, to, message: { text } } }) + "\n";
const recvMarker = (id: string, fromName: string, text: string): string =>
  JSON.stringify({ type: "custom_message", timestamp: TS, customType: "intercom_message", display: true, details: { from: { name: fromName }, message: { id, content: { text } } } }) + "\n";
const noText = (ticks: Tick[]): void => {
  for (const t of ticks) assert.equal(Object.hasOwn(t, "text"), false, "no tick carries text");
  assert.equal(JSON.stringify(ticks).includes('"text"'), false);
};

test("all five shapes map in order; tool keeps name only; every text/id/gist dropped", () => {
  const ticks = ticksOf([
    userLine("please look"),
    asstLine("looking now"),
    toolCallLine("read", { path: "/home/x/a.ts" }),
    toolCallLine("bash", { command: "ls -la\npwd" }),
    recvMarker("m1", "herdr-relay.lead", "hello"),
    sentMarker("m2", "herdr-relay.backend", "reply text"),
  ]);
  assert.deepEqual(ticks, [
    { at: AT, kind: "prompt" },
    { at: AT, kind: "reply" },
    { at: AT, kind: "tool", name: "read" },
    { at: AT, kind: "tool", name: "bash" },
    { at: AT, kind: "msg-in" },
    { at: AT, kind: "msg-out" },
  ]);
  noText(ticks);
});

test("isTickLine: cheap prefilter accepts tick shapes and refuses toolResult, giant and session lines", () => {
  assert.equal(isTickLine(userLine("hi")), true);
  assert.equal(isTickLine(asstLine("hi")), true);
  assert.equal(isTickLine(toolCallLine("read", { path: "/p" })), true);
  assert.equal(isTickLine(recvMarker("m1", "herdr-relay.lead", "hi")), true);
  assert.equal(isTickLine(sentMarker("m2", "herdr-relay.backend", "hi")), true);
  const toolResult = JSON.stringify({ type: "message", timestamp: TS, message: { role: "toolResult", content: [{ type: "text", text: "big" }] } });
  assert.equal(isTickLine(toolResult), false);
  assert.equal(isTickLine('{"type":"message","timestamp":"' + TS + '","x":"' + "a".repeat(3 * 1024 * 1024) + '"}'), false);
  assert.equal(isTickLine(JSON.stringify({ type: "session", id: "s1", timestamp: TS })), false);
  assert.equal(isTickLine("x".repeat(LINE_MAX) + ' "type":"message"'), false);
});

test("tool tick drops gist: 50 KB heredoc bash command returns {at,kind,name} only", () => {
  const line = toolCallLine("bash", { command: "cat <<'EOF'\n" + "x".repeat(50 * 1024) + "\nEOF" });
  const ticks = ticksOf([line]);
  assert.equal(ticks.length, 1);
  const t = ticks[0]!;
  assert.equal(Object.hasOwn(t, "gist"), false, "no gist key on a tick");
  assert.equal(JSON.stringify(t).length < 200, true, "tick stays tiny");
  assert.deepEqual(t, { at: AT, kind: "tool", name: "bash" });
});
