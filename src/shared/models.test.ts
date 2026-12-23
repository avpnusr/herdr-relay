// [lc90-t1] The model catalogue parser: strict, browser-safe, used by the probe and by the
// list a running agent sends. A bad row is dropped alone and counted; missing fields stay missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MODEL_ID_MAX, MODEL_NAME_MAX, MODELS_MAX, PROVIDERS_MAX,
  parseModelList, startable, type ModelList,
} from "./models.ts";

const goodRaw = () => ({
  default: { p: "LocalAI", id: "llama-3" },
  providers: [{ p: "LocalAI", name: "LocalAI", n: 2 }, { p: "claude-bridge", name: "Claude", n: 1 }],
  models: [
    { p: "LocalAI", id: "llama-3", name: "Llama 3", ctx: 8192, reasoning: true, image: true },
    { p: "LocalAI", id: "qwen-2", name: "Qwen 2" },
    { p: "claude-bridge", id: "claude-sonnet-5-5", name: "Sonnet" },
  ],
});

test("[lc90-t1] a good list parses to fresh frozen rows; missing fields stay missing; extra keys dropped", () => {
  assert.equal(MODELS_MAX, 2000);
  assert.equal(PROVIDERS_MAX, 64);
  assert.equal(MODEL_ID_MAX, 200);
  assert.equal(MODEL_NAME_MAX, 120);
  const raw = goodRaw();
  (raw.models[0] as Record<string, unknown>).extra = "LEAK";
  const list = parseModelList(raw)!;
  assert.ok(list);
  assert.deepEqual(list, goodRaw());
  assert.equal("extra" in (list.models[0] as object), false);
  assert.equal("ctx" in (list.models[1] as object), false);
  assert.equal("reasoning" in (list.models[1] as object), false);
  assert.equal("dropped" in list, false);
  assert.throws(() => { (list.models as unknown[]).push({}); }, "frozen");
});

test("[lc90-t1] top-level shapes: not an object, missing/oversized arrays, bad default", () => {
  for (const bad of [undefined, null, "x", 42, [], {}, { models: [] }, { providers: [] }, { models: {}, providers: [] }, { models: [], providers: {} }]) {
    assert.equal(parseModelList(bad), undefined, JSON.stringify(bad));
  }
  const badDefault = { ...goodRaw(), default: { p: "x", id: 5 } } as unknown;
  const noDefault = parseModelList(badDefault)!;
  assert.equal("default" in noDefault, false, "a bad default is dropped alone");
  assert.equal(noDefault.models.length, 3);
});

test("[lc90-t1] bad model/provider rows are dropped alone and counted; caps drop extras and count them", () => {
  const raw = {
    providers: [
      { p: "LocalAI", name: "LocalAI", n: 2 },
      { p: "LocalAI", name: "Dup", n: 1 }, // duplicate provider p
      { p: "bad\u202Eprovider", name: "Bad Provider", n: 1 },
      { p: "ok", name: "Bad\nName", n: 1 },
      { p: "ok2", name: "X", n: -1 },
      null, "x",
    ],
    models: [
      { p: "LocalAI", id: "llama-3", name: "Llama 3" },
      { p: "LocalAI", id: "bad\u0007id", name: "Control id" },
      { p: "LocalAI", id: "", name: "Empty id" },
      { p: "LocalAI", id: "x".repeat(201), name: "Long id" },
      { p: "LocalAI", id: "ok", name: "x".repeat(121) },
      { p: "LocalAI", id: "ok", name: "" },
      { p: "LocalAI", id: "ok", name: "Bad\u202Ename" }, // bidi
      { p: "LocalAI", id: "ok", name: "Bad\u200Bname" }, // zero-width
      { p: "LocalAI", id: "ok", name: "Bad\u0007name" }, // control
      { p: "LocalAI", id: "ok", name: "Bad\u2800name" }, // braille blank
      { p: "LocalAI", id: "ok", name: "Bad\uD800name" }, // lone surrogate
      { p: "LocalAI", id: "ok", name: "Ok", ctx: 0 },
      { p: "LocalAI", id: "ok", name: "Ok", ctx: "8k" },
      { p: "LocalAI", id: "ok", name: "Ok", reasoning: false },
      { p: "LocalAI", id: "ok", name: "Ok", image: "yes" },
      { p: "", id: "ok", name: "Ok" },
      { p: "LocalAI", id: "fine-1", name: "Fine 1", ctx: 128000 },
      null, 7,
    ],
  };
  const list = parseModelList(raw)!;
  assert.ok(list);
  assert.deepEqual(list.providers, [{ p: "LocalAI", name: "LocalAI", n: 2 }]);
  assert.deepEqual(list.models, [
    { p: "LocalAI", id: "llama-3", name: "Llama 3" },
    { p: "LocalAI", id: "fine-1", name: "Fine 1", ctx: 128000 },
  ]);
  assert.equal(list.dropped, 23, "6 bad provider rows + 17 bad model rows");
});

test("[lc90-t1] caps: extra models/providers dropped and counted without reading the tail", () => {
  const many = Array.from({ length: MODELS_MAX + 5 }, (_, i) => ({ p: "p", id: `m${i}`, name: "M" }));
  const provs = Array.from({ length: PROVIDERS_MAX + 3 }, (_, i) => ({ p: `p${i}`, name: "P", n: 1 }));
  const list = parseModelList({ providers: provs, models: many })!;
  assert.equal(list.models.length, MODELS_MAX);
  assert.equal(list.providers.length, PROVIDERS_MAX);
  assert.equal(list.dropped, 8);
});

test("[lc90-t1] startable: provider rule, whole id rule, exact row, unique lower-case reference", () => {
  const raw = {
    providers: [],
    models: [
      { p: "LocalAI", id: "llama-3", name: "Llama" },
      { p: "localai", id: "Llama-3", name: "Clash" },
      { p: "claude-bridge", id: "claude-sonnet-5-5", name: "Sonnet" },
      { p: "provider.b", id: "with/slash", name: "Slash" },
      { p: "bad provider", id: "m", name: "Bad provider" },
      { p: "radius", id: "bad id", name: "Bad id" },
    ],
  };
  const list: ModelList = parseModelList(raw)!;
  // LocalAI/llama-3 collides lower-cased with localai/Llama-3
  assert.equal(startable(list, "LocalAI/llama-3"), false, "lower-case clash");
  assert.equal(startable(list, "localai/Llama-3"), false, "lower-case clash");
  assert.equal(startable(list, "claude-bridge/claude-sonnet-5-5"), true);
  assert.equal(startable(list, "provider.b/with/slash"), true, "slash inside the id");
  assert.equal(startable(list, "claude-bridge/claude-sonnet-5-5".toUpperCase()), false, "exact row only");
  assert.equal(startable(list, "claude-bridge/nope"), false);
  assert.equal(startable(list, "bad provider/m"), false, "provider row exists but must match THREAD_PROVIDER_RE");
  assert.equal(startable(list, "radius/bad id"), false, "whole id must pass TEAM_MODEL_RE");
  assert.equal(startable(list, "claude-bridge/"), false, "empty id");
  assert.equal(startable(list, "claude-bridge/" + "x".repeat(101)), false, "whole ref over TEAM_MODEL_RE");
  assert.equal(startable({ providers: [], models: [{ p: "radius", id: "glm-5.3", name: "G" }] }, "radius/glm-5.3"), true);
});
