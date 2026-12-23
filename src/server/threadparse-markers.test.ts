// lc74-t7: which model was last used, and the quota guard's fallback marker.
// parseMarkers is fed HOSTILE file lines: bad lines are skipped, never thrown; only own keys count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkers } from "./threadparse.ts";
import { LINE_MAX } from "../shared/teamfeed.ts";

const TS = "2026-12-19T10:00:00.000Z";
const AT = Date.parse(TS);

const assistant = (o: { provider?: unknown; model?: unknown; role?: string; extra?: Record<string, unknown>; raw?: boolean } = {}): string => {
  const message: Record<string, unknown> = { role: o.role ?? "assistant", content: [{ type: "text", text: "hi" }] };
  if (o.provider !== undefined) message.provider = o.provider;
  if (o.model !== undefined) message.model = o.model;
  if (o.extra !== undefined) Object.assign(message, o.extra);
  return JSON.stringify({ type: "message", timestamp: TS, message });
};
const homeLine = (data: unknown, ts: unknown = TS): string =>
  JSON.stringify({ type: "custom", timestamp: ts, customType: "quota-guard-home", data });
const setMarker = (provider = "radius", modelId = "glm-5.3-flash") => homeLine({ provider, modelId });

test("[lc74] used comes from the last assistant message, key by key", () => {
  const lines = [
    assistant({ provider: "radius", model: "old-model" }),
    assistant({ provider: "claude-bridge", model: "claude-sonnet-5-5" }),
    JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", content: "model claude-sonnet-5-5", provider: "evil", model: "evil" } }),
  ];
  assert.deepEqual(parseMarkers(lines), {
    used: { provider: "claude-bridge", model: "claude-sonnet-5-5" },
    switches: [{ at: AT, provider: "claude-bridge", model: "claude-sonnet-5-5" }],
  });
});

test("[lc74] used: a user message that carries model/provider never counts", () => {
  assert.deepEqual(parseMarkers([assistant({ role: "user", provider: "radius", model: "glm-5.3" })]), {});
  assert.deepEqual(parseMarkers([JSON.stringify({ type: "message", timestamp: TS, message: { role: "user", provider: "radius", model: "glm-5.3", content: "x" } })]), {});
});

test("[lc74] used: invalid LAST assistant means absent, no fallback to an earlier valid one", () => {
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({ provider: "Bad Provider", model: "glm-5.3" })]), {});
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({ provider: "radius", model: "x".repeat(500) })]), {});
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({ provider: "a".repeat(41), model: "glm-5.3" })]), {});
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({ provider: "radius", model: "bad model" })]), {});
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({})]), {});
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({ provider: "radius" })]), {});
  assert.deepEqual(parseMarkers([assistant({ provider: "radius", model: "glm-5.3" }), assistant({ model: "glm-5.3" })]), {});
});

test("[lc74] used: __proto__ and inherited fields are not own fields", () => {
  const protoOnly = '{"type":"message","timestamp":"' + TS + '","message":{"role":"assistant","__proto__":{"provider":"radius","model":"glm-5.3"}}}';
  assert.deepEqual(parseMarkers([protoOnly]), {});
  const ownProto = '{"type":"message","timestamp":"' + TS + '","message":{"role":"assistant","provider":"radius","model":"glm-5.3","__proto__":{"model":"evil"}}}';
  assert.deepEqual(parseMarkers([ownProto]), { used: { provider: "radius", model: "glm-5.3" } });
  assert.equal(({} as Record<string, unknown>).provider, undefined, "no prototype pollution");
});

test("[lc74] home comes from the LAST quota-guard-home marker; data { cleared: true } removes it", () => {
  const set = setMarker("radius", "glm-5.3-flash");
  const fallback = [{ at: AT, provider: "radius", model: "glm-5.3-flash", direction: "fallback" }];
  assert.deepEqual(parseMarkers([set]), { home: { provider: "radius", model: "glm-5.3-flash", at: AT }, switches: fallback });
  assert.deepEqual(parseMarkers([set, homeLine({ cleared: true })]), { switches: fallback }, "cleared after set -> no home; the recorded switch stays in the history");
  assert.deepEqual(parseMarkers([homeLine({ cleared: true }), set]), { home: { provider: "radius", model: "glm-5.3-flash", at: AT }, switches: fallback }, "set after cleared");
});

test("[lc74] home: one invalid LAST marker means no home, no fallback to an older valid marker", () => {
  const set = setMarker("radius", "glm-5.3-flash");
  const history = { switches: [{ at: AT, provider: "radius", model: "glm-5.3-flash", direction: "fallback" as const }] };
  assert.deepEqual(parseMarkers([set, setMarker("Bad Provider", "glm-5.3")]), history);
  assert.deepEqual(parseMarkers([set, setMarker("radius", "x".repeat(500))]), history);
  assert.deepEqual(parseMarkers([set, homeLine({ provider: "radius" })]), history);
  assert.deepEqual(parseMarkers([set, homeLine({ modelId: "glm-5.3" })]), history);
  assert.deepEqual(parseMarkers([set, homeLine("a string")]), history);
  assert.deepEqual(parseMarkers([set, homeLine(null)]), history);
  assert.deepEqual(parseMarkers([set, homeLine(["a"])]), history);
  assert.deepEqual(parseMarkers([set, homeLine({ cleared: "yes", provider: "radius", modelId: "glm-5.3" })]), history);
});

test("[lc74] home: hostile data, __proto__ keys and outer timestamp", () => {
  const protoOnly = '{"type":"custom","timestamp":"' + TS + '","customType":"quota-guard-home","data":{"__proto__":{"provider":"radius","modelId":"glm-5.3"}}}';
  assert.deepEqual(parseMarkers([protoOnly]), {});
  const ownProto = '{"type":"custom","timestamp":"' + TS + '","customType":"quota-guard-home","data":{"provider":"radius","modelId":"glm-5.3","__proto__":{"modelId":"evil"}}}';
  assert.deepEqual(parseMarkers([ownProto]), {
    home: { provider: "radius", model: "glm-5.3", at: AT },
    switches: [{ at: AT, provider: "radius", model: "glm-5.3", direction: "fallback" }],
  });
  assert.deepEqual(parseMarkers([homeLine({ provider: "radius", modelId: "glm-5.3" }, null)]), {});
  assert.deepEqual(parseMarkers([JSON.stringify({ type: "custom", customType: "quota-guard-home", data: { provider: "radius", modelId: "glm-5.3" } })]), {}, "no timestamp");
  assert.deepEqual(parseMarkers([homeLine({ provider: "radius", modelId: "glm-5.3" }, "not a date")]), {});
});

test("[lc74] non-custom type or other customType is not a home marker", () => {
  assert.deepEqual(parseMarkers([JSON.stringify({ type: "message", timestamp: TS, customType: "quota-guard-home", data: { provider: "radius", modelId: "glm-5.3" } })]), {});
  assert.deepEqual(parseMarkers([JSON.stringify({ type: "custom", timestamp: TS, customType: "other", data: { provider: "radius", modelId: "glm-5.3" } })]), {});
});

test("[lc74] toolResult lines are never JSON.parsed; oversized and malformed lines are skipped without throwing", () => {
  const tool = JSON.stringify({
    type: "message", timestamp: TS,
    message: { role: "toolResult", provider: "radius", model: "glm-5.3", content: [{ type: "text", text: '{"type":"custom","customType":"quota-guard-home","data":{"provider":"radius","modelId":"evil"}}' }] },
  });
  const toolHome = JSON.stringify({ type: "message", timestamp: TS, message: { role: "toolResult", customType: "quota-guard-home", data: { provider: "radius", modelId: "evil" } } });
  assert.deepEqual(parseMarkers([tool, toolHome]), {});
  const huge = assistant({ provider: "radius", model: "glm-5.3" }) + " ".repeat(LINE_MAX);
  assert.deepEqual(parseMarkers([huge]), {});
  assert.deepEqual(parseMarkers(["not json", "{\"type\":\"message\"", "null", "42", "[]", ""]), {});
  // the earlier valid marker survives a malformed line after it (the bad line is skipped, not fatal)
  assert.deepEqual(parseMarkers([setMarker("radius", "glm-5.3"), "not json"]), {
    home: { provider: "radius", model: "glm-5.3", at: AT },
    switches: [{ at: AT, provider: "radius", model: "glm-5.3", direction: "fallback" }],
  });
});

test("[lc74] used and home are read independently from the same tail", () => {
  const out = parseMarkers([
    assistant({ provider: "claude-bridge", model: "claude-sonnet-5-5" }),
    setMarker("radius", "glm-5.3"),
  ]);
  assert.deepEqual(out, {
    used: { provider: "claude-bridge", model: "claude-sonnet-5-5" },
    home: { provider: "radius", model: "glm-5.3", at: AT },
    switches: [{ at: AT, provider: "radius", model: "glm-5.3", direction: "fallback" }],
  });
});
