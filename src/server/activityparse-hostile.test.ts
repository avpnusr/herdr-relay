// lc65 A1: hostile lines against activityparse.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ticksOf, type Tick } from "./activityparse.ts";

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);

test("a line without an outer timestamp gives no tick", () => {
  const line = JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } });
  assert.deepEqual(ticksOf([line]), []);
  assert.deepEqual(ticksOf([JSON.stringify({ type: "custom", customType: "intercom_sent", data: { messageId: "m1", to: "herdr-relay.backend", message: { text: "hi" } } })]), []);
});

test("a hostile __proto__ payload and a bad JSON line give no throw; a valid line after them still maps", () => {
  const protoPayload = '{"type":"message","timestamp":"' + TS + '","__proto__":{"role":"assistant","content":[{"type":"text","text":"evil"}]},"message":{"__proto__":{"role":"assistant"},"content":"text"}}';
  const bad = '{"type":"message","timestamp":"' + TS + '", BROKEN';
  const protoInContent = '{"type":"message","timestamp":"' + TS + '","message":{"role":"assistant","content":[{"__proto__":{"type":"text","text":"evil"},"type":"text"}]}}';
  const good = JSON.stringify({ type: "message", timestamp: TS, message: { role: "assistant", content: [{ type: "text", text: "safe" }] } });
  let ticks: Tick[] = [];
  assert.doesNotThrow(() => { ticks = ticksOf([protoPayload, bad, protoInContent, good]); });
  assert.deepEqual(ticks, [{ at: AT, kind: "reply" }]);
  assert.equal(JSON.stringify(ticks).includes("evil"), false);
  assert.equal(JSON.stringify(ticks).includes('"text"'), false);
  assert.equal(({} as Record<string, unknown>)["role"], undefined, "no prototype pollution");
});
