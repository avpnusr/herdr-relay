// lc89-s1: model switch history from quota-guard markers, model_change entries and assistant model changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { markerDelta, parseMarkers } from "./threadparse.ts";
import { THREAD_SWITCHES_MAX, validThreadSwitches } from "../shared/teamfeed.ts";

const at = (min: number): string => new Date(Date.UTC(2026, 11, 19, 10, min, 0)).getTime().toString();
const AT = (min: number): number => Number(at(min));
const assistant = (min: number, provider: unknown, model: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "message", timestamp: at(min), message: { role: "assistant", provider, model, content: [{ type: "text", text: "hi" }], ...extra } });
const modelChange = (min: number, provider: unknown, modelId: unknown): string =>
  JSON.stringify({ type: "model_change", timestamp: at(min), provider, modelId });
const home = (min: number, data: unknown): string =>
  JSON.stringify({ type: "custom", timestamp: at(min), customType: "quota-guard-home", data });

test("[lc89-s1] a single assistant model is the baseline, not a switch", () => {
  const m = parseMarkers([assistant(0, "claude-bridge", "claude-sonnet-5-5")]);
  assert.deepEqual(m.used, { provider: "claude-bridge", model: "claude-sonnet-5-5" });
  assert.equal("switches" in m, false);
  assert.equal("switchesPartial" in m, false);
});

test("[lc89-s1] assistant provider+model changes append switches oldest to newest (no direction recorded)", () => {
  const m = parseMarkers([
    assistant(0, "claude-bridge", "claude-sonnet-5-5"),
    assistant(1, "claude-bridge", "claude-sonnet-5-5"),
    assistant(2, "radius", "claude-sonnet-5-5"),
    assistant(3, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(m.switches, [
    { at: AT(2), provider: "radius", model: "claude-sonnet-5-5" },
    { at: AT(3), provider: "radius", model: "glm-5.3" },
  ]);
  assert.equal("switchesPartial" in m, false);
  assert.ok(validThreadSwitches(m.switches));
});

test("[lc89-f1] the first model_change is the baseline; later model_change entries are switches without duplicates", () => {
  const m = parseMarkers([
    modelChange(0, "claude-bridge", "claude-sonnet-5-5"),
    assistant(1, "claude-bridge", "claude-sonnet-5-5"),
    modelChange(2, "radius", "claude-sonnet-5-5"),
    assistant(3, "radius", "claude-sonnet-5-5"),
    modelChange(4, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(m.switches, [
    { at: AT(2), provider: "radius", model: "claude-sonnet-5-5" },
    { at: AT(4), provider: "radius", model: "glm-5.3" },
  ]);
});

test("[lc89-f1] a new session's model_change followed by the same assistant model is no switch", () => {
  const m = parseMarkers([
    modelChange(0, "claude-bridge", "claude-sonnet-5-5"),
    assistant(1, "claude-bridge", "claude-sonnet-5-5"),
  ]);
  assert.equal("switches" in m, false);
  assert.equal("switchesPartial" in m, false);
});

test("[lc89-f1] a model_change after the starting model is one switch", () => {
  const m = parseMarkers([
    modelChange(0, "claude-bridge", "claude-sonnet-5-5"),
    modelChange(1, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(m.switches, [{ at: AT(1), provider: "radius", model: "glm-5.3" }]);
});

test("[lc89-f1] a cut tail keeps its first model_change as a switch", () => {
  const m = parseMarkers([
    modelChange(0, "claude-bridge", "claude-sonnet-5-5"),
    assistant(1, "claude-bridge", "claude-sonnet-5-5"),
  ], true);
  assert.deepEqual(m.switches, [{ at: AT(0), provider: "claude-bridge", model: "claude-sonnet-5-5" }]);
});

test("[lc89-s1] a quota-guard home marker records the fallback switch to radius with direction fallback", () => {
  const m = parseMarkers([home(1, { provider: "claude-bridge", modelId: "claude-sonnet-5-5" })]);
  assert.deepEqual(m.switches, [
    { at: AT(1), provider: "radius", model: "claude-sonnet-5-5", direction: "fallback" },
  ]);
  assert.deepEqual(m.home, { provider: "claude-bridge", model: "claude-sonnet-5-5", at: AT(1) });
});

test("[lc89-s1] the model_change a quota switch writes just before its marker gets direction fallback and is not duplicated", () => {
  const m = parseMarkers([
    modelChange(0, "claude-bridge", "claude-sonnet-5-5"),
    modelChange(1, "radius", "claude-sonnet-5-5"),
    home(1, { provider: "claude-bridge", modelId: "claude-sonnet-5-5" }),
    assistant(2, "radius", "claude-sonnet-5-5"),
  ]);
  assert.deepEqual(m.switches, [
    { at: AT(1), provider: "radius", model: "claude-sonnet-5-5", direction: "fallback" },
  ]);
});

test("[lc89-s1] clearing the marker marks the matching switch back home direction home; another model stays undirected", () => {
  const back = parseMarkers([
    modelChange(0, "radius", "claude-sonnet-5-5"),
    home(0, { provider: "claude-bridge", modelId: "claude-sonnet-5-5" }),
    modelChange(5, "claude-bridge", "claude-sonnet-5-5"),
    home(5, { cleared: true }),
    assistant(6, "claude-bridge", "claude-sonnet-5-5"),
  ]);
  assert.deepEqual(back.switches, [
    { at: AT(0), provider: "radius", model: "claude-sonnet-5-5", direction: "fallback" },
    { at: AT(5), provider: "claude-bridge", model: "claude-sonnet-5-5", direction: "home" },
  ]);
  const other = parseMarkers([
    modelChange(0, "radius", "claude-sonnet-5-5"),
    home(0, { provider: "claude-bridge", modelId: "claude-sonnet-5-5" }),
    modelChange(5, "ollama-cloud", "glm-5.3"),
    home(5, { cleared: true }),
  ]);
  assert.deepEqual(other.switches, [
    { at: AT(0), provider: "radius", model: "claude-sonnet-5-5", direction: "fallback" },
    { at: AT(5), provider: "ollama-cloud", model: "glm-5.3" },
  ]);
});

test("[lc89-s1] hostile provider/model values and marker shapes never enter the switch history", () => {
  const m = parseMarkers([
    modelChange(0, "radius", "glm-5.3"),
    assistant(1, "Bad Provider", "glm-5.3"),
    assistant(2, "radius", "x".repeat(500)),
    assistant(3, "a".repeat(41), "glm-5.3"),
    modelChange(4, "radius", "bad model"),
    modelChange(5, "radius", 5),
    home(6, { provider: "Bad Provider", modelId: "glm-5.3" }),
    home(7, { cleared: "yes" }),
  ]);
  assert.equal(m.used, undefined);
  assert.deepEqual(m, {});
});

test("[lc89-s1] newest 10 switches kept in time order and switchesPartial is set when older ones were dropped", () => {
  const lines: string[] = [];
  for (let i = 0; i < THREAD_SWITCHES_MAX + 3; i++) lines.push(modelChange(i, i % 2 === 0 ? "claude-bridge" : "radius", `m-${i}`));
  const m = parseMarkers(lines);
  assert.equal(m.switches?.length, THREAD_SWITCHES_MAX);
  assert.equal(m.switches?.[0]?.model, "m-3");
  assert.equal(m.switches?.at(-1)?.model, `m-${THREAD_SWITCHES_MAX + 2}`);
  assert.equal(m.switchesPartial, true);
  assert.ok(validThreadSwitches(m.switches));
});

// --- lc90-t5a: confirmed model and owner switches -------------------------------------------------
const switchEntry = (min: number, data: unknown): string =>
  JSON.stringify({ type: "custom", timestamp: at(min), customType: "herdr-model-switch", data });

test("[lc90-t5a] used comes from the NEWER of the last assistant message and the last model_change by file position", () => {
  const afterChange = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    modelChange(5, "LocalAI", "llama-3"),
  ]);
  assert.deepEqual(afterChange.used, { provider: "LocalAI", model: "llama-3", set: true }, "model_change newer than the last assistant");
  const afterAssistant = parseMarkers([
    modelChange(0, "radius", "glm-5.3"),
    assistant(5, "LocalAI", "llama-3"),
  ]);
  assert.deepEqual(afterAssistant.used, { provider: "LocalAI", model: "llama-3" }, "assistant newer than the last model_change");
  assert.deepEqual(parseMarkers([modelChange(0, "radius", "glm-5.3")]).used, { provider: "radius", model: "glm-5.3", set: true }, "model_change alone");
});

test("[lc90-t5a] an invalid LAST model_change clears used, never falling back to an older marker", () => {
  assert.deepEqual(parseMarkers([assistant(0, "radius", "glm-5.3"), modelChange(1, "Bad Provider", "glm-5.3")]).used, undefined);
  assert.deepEqual(parseMarkers([assistant(0, "radius", "glm-5.3"), modelChange(1, "radius", "bad model")]).used, undefined);
  assert.deepEqual(parseMarkers([modelChange(0, "radius", "glm-5.3"), assistant(1, "radius", "glm-5.3"), modelChange(2, "radius", null)]).used, undefined);
  // a valid model_change after an invalid one brings the value back
  assert.deepEqual(parseMarkers([modelChange(0, "radius", null), modelChange(1, "LocalAI", "llama-3")]).used, { provider: "LocalAI", model: "llama-3", set: true });
});

test("[lc90-t5a] herdr-model-switch right after a matching model_change gives the switch direction owner", () => {
  const m = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    modelChange(1, "LocalAI", "llama-3"),
    switchEntry(2, { provider: "LocalAI", model: "llama-3" }),
  ]);
  assert.deepEqual(m.used, { provider: "LocalAI", model: "llama-3", set: true });
  assert.deepEqual(m.switches, [{ at: AT(1), provider: "LocalAI", model: "llama-3", direction: "owner" }]);
  assert.ok(validThreadSwitches(m.switches), "the owner direction passes the shared guard");
});

test("[lc90-t5a] owner direction needs the exact pair directly before the entry", () => {
  // wrong pair
  const wrong = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    modelChange(1, "LocalAI", "llama-3"),
    switchEntry(2, { provider: "radius", model: "glm-5.3" }),
  ]);
  assert.deepEqual(wrong.switches, [{ at: AT(1), provider: "LocalAI", model: "llama-3" }]);
  // another marker between the model_change and the entry
  const apart = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    modelChange(1, "LocalAI", "llama-3"),
    assistant(2, "LocalAI", "llama-3"),
    switchEntry(3, { provider: "LocalAI", model: "llama-3" }),
  ]);
  assert.deepEqual(apart.switches, [{ at: AT(1), provider: "LocalAI", model: "llama-3" }]);
  // no model_change at all: the entry never sets used or switches
  const alone = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    switchEntry(1, { provider: "LocalAI", model: "llama-3" }),
  ]);
  assert.deepEqual(alone, { used: { provider: "radius", model: "glm-5.3" } });
  // an invalid entry is ignored strictly
  const bad = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    modelChange(1, "LocalAI", "llama-3"),
    switchEntry(2, { provider: "bad provider", model: "llama-3" }),
  ]);
  assert.deepEqual(bad.switches, [{ at: AT(1), provider: "LocalAI", model: "llama-3" }]);
});

// --- lc90-t1 step 1: a reply whose request started before the latest model_change is ignored ------
const assistantStarted = (min: number, provider: string, model: string, startedMs: number | undefined): string =>
  JSON.stringify({
    type: "message", timestamp: at(min),
    message: { role: "assistant", provider, model, content: [{ type: "text", text: "hi" }], ...(startedMs !== undefined ? { timestamp: startedMs } : {}) },
  });
const ms = (min: number): number => Date.UTC(2026, 11, 19, 10, min, 0);

test("[lc90-t1] an assistant reply whose request started before the latest model_change neither sets used nor records a switch", () => {
  const m = parseMarkers([
    assistant(0, "provider-a", "a"),
    modelChange(10, "provider-b", "b"),
    switchEntry(11, { provider: "provider-b", model: "b" }),
    assistantStarted(12, "provider-a", "a", ms(5)), // request started at min 5, before model_change at min 10
    modelChange(20, "provider-b", "b"), // the agent_settled rewrite (t0 finding A)
  ]);
  assert.deepEqual(m.used, { provider: "provider-b", model: "b", set: true });
  assert.deepEqual(m.switches, [{ at: AT(10), provider: "provider-b", model: "b", direction: "owner" }]);
});

test("[lc90-t1] without message.timestamp the assistant message still counts; a newer start still counts", () => {
  const noTs = parseMarkers([
    assistant(0, "provider-a", "a"),
    modelChange(10, "provider-b", "b"),
    assistant(12, "provider-a", "a"),
  ]);
  assert.deepEqual(noTs.used, { provider: "provider-a", model: "a" });
  assert.deepEqual(noTs.switches, [
    { at: AT(10), provider: "provider-b", model: "b" },
    { at: AT(12), provider: "provider-a", model: "a" },
  ]);
  const newer = parseMarkers([
    assistant(0, "provider-a", "a"),
    modelChange(10, "provider-b", "b"),
    assistantStarted(12, "provider-a", "a", ms(11)), // started after the model_change at min 10
  ]);
  assert.deepEqual(newer.used, { provider: "provider-a", model: "a" });
});

test("[w8869] a model_change sets used.set; a later assistant reply clears it", () => {
  const changed = parseMarkers([modelChange(0, "radius", "glm-5.3")]);
  assert.deepEqual(changed.used, { provider: "radius", model: "glm-5.3", set: true });
  const replied = parseMarkers([
    modelChange(0, "radius", "glm-5.3"),
    assistant(1, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(replied.used, { provider: "radius", model: "glm-5.3" });
  assert.equal("set" in replied.used!, false);
  // switches are still detected across the flag: model_change -> assistant with a new model
  const switched = parseMarkers([
    modelChange(0, "radius", "glm-5.3"),
    assistant(1, "claude-bridge", "claude-sonnet-5-5"),
  ]);
  assert.deepEqual(switched.used, { provider: "claude-bridge", model: "claude-sonnet-5-5" });
  assert.deepEqual(switched.switches, [{ at: AT(1), provider: "claude-bridge", model: "claude-sonnet-5-5" }]);
  // an invalid last model_change still clears the value
  assert.equal(parseMarkers([assistant(0, "radius", "glm-5.3"), modelChange(1, "Bad Provider", "glm-5.3")]).used, undefined);
});

test("[w8869] markerDelta marks a model_change used as set and an assistant reply as not set", () => {
  assert.deepEqual(markerDelta(modelChange(0, "radius", "glm-5.3")), {
    used: { provider: "radius", model: "glm-5.3", set: true }, changeAt: AT(0),
  });
  assert.deepEqual(markerDelta(assistant(1, "radius", "glm-5.3")), {
    used: { provider: "radius", model: "glm-5.3" },
  });
  assert.deepEqual(markerDelta(modelChange(2, "Bad Provider", "glm-5.3")), { used: null });
});

test("[w8869-b3] a repeated model_change for the current used keeps its flag", () => {
  // change B, reply B, change B -> no set
  const replied = parseMarkers([
    modelChange(0, "radius", "glm-5.3"),
    assistant(1, "radius", "glm-5.3"),
    modelChange(2, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(replied.used, { provider: "radius", model: "glm-5.3" });
  assert.equal("set" in replied.used!, false);
  // change B, change B -> still set
  const twice = parseMarkers([
    modelChange(0, "radius", "glm-5.3"),
    modelChange(1, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(twice.used, { provider: "radius", model: "glm-5.3", set: true });
  // reply A, change B, change A -> set
  const back = parseMarkers([
    assistant(0, "radius", "glm-5.3"),
    modelChange(1, "claude-bridge", "claude-sonnet-5-5"),
    modelChange(2, "radius", "glm-5.3"),
  ]);
  assert.deepEqual(back.used, { provider: "radius", model: "glm-5.3", set: true });
});

test("[w8869-b3] markerDelta keeps a same-model used as it was and still moves changeAt", () => {
  const A = { provider: "radius", model: "glm-5.3" };
  const B = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
  // reply A, change A -> stays confirmed (no set), changeAt moves
  assert.deepEqual(markerDelta(modelChange(5, "radius", "glm-5.3"), undefined, A), { used: A, changeAt: AT(5) });
  // change A, change A -> stays set
  assert.deepEqual(markerDelta(modelChange(5, "radius", "glm-5.3"), undefined, { ...A, set: true }), { used: { ...A, set: true }, changeAt: AT(5) });
  // reply A, change B, change A -> set
  assert.deepEqual(markerDelta(modelChange(6, "radius", "glm-5.3"), undefined, { ...B, set: true }), { used: { ...A, set: true }, changeAt: AT(6) });
  // no previous used -> set
  assert.deepEqual(markerDelta(modelChange(7, "radius", "glm-5.3")), { used: { ...A, set: true }, changeAt: AT(7) });
});
