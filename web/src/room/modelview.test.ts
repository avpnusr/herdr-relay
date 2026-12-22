// lc67 D3a: the model chip of a card. Only an id that matches the Claude pattern gets a provider; everything else is text only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeModel, modelChip } from "./modelview.ts";

test("claude ids: family capitalised, major-minor as 5.5, single number as 5, a date suffix dropped", () => {
  assert.deepEqual(modelChip("claude-sonnet-5-5"), { provider: "claude", short: "Sonnet 5.5", full: "claude-sonnet-5-5" });
  assert.deepEqual(modelChip("claude-opus-5-5"), { provider: "claude", short: "Opus 5.5", full: "claude-opus-5-5" });
  assert.equal(modelChip("claude-fable-5-2").short, "Fable 5.2");
  assert.equal(modelChip("claude-haiku-5-5").short, "Haiku 5.5");
  assert.equal(modelChip("claude-opus-5").short, "Opus 5");
  assert.equal(modelChip("claude-sonnet-4-5-20250929").short, "Sonnet 4.5");
  assert.equal(modelChip("claude-sonnet-4-20250514").short, "Sonnet 4", "a date is not a minor version");
  assert.equal(modelChip("claude-sonnet-4-20250514").provider, "claude");
});

test("not a claude id: no provider, short = the last path segment cut to 24, full = the id cut to 80", () => {
  assert.deepEqual(modelChip("ollama-cloud/glm-5.3"), { short: "glm-5.3", full: "ollama-cloud/glm-5.3" });
  assert.equal(modelChip("glm-5.3-flash").provider, undefined);
  const long = modelChip("radius/" + "m".repeat(200));
  assert.equal(long.short.length, 24);
  assert.equal(long.full.length, 80);
  assert.equal("provider" in modelChip("x"), false, "the key is absent, not undefined");
});

test("the claude pattern is exact: a lookalike gets no provider and no guess", () => {
  for (const id of ["claude-bridge/claude-sonnet-5-5", "claude-sonnet-5-5-extra", "Claude-sonnet-5-5", "claude--5-5", "claude-sonnet-", "claude-sonnet-5-5\n", "claude-sonnet-20250514", "xclaude-sonnet-5-5", "claude-sonnet-5-5-2025"]) {
    assert.equal(modelChip(id).provider, undefined, id);
    assert.equal(claudeModel(id), undefined, id);
  }
  assert.equal(modelChip("claude-bridge/claude-sonnet-5-5").short, "claude-sonnet-5-5", "the prefixed id is text only");
});

test("claudeModel gives the family and version of a claude id", () => {
  assert.deepEqual(claudeModel("claude-sonnet-5-5"), { family: "sonnet", version: "5.5" });
  assert.deepEqual(claudeModel("claude-opus-5"), { family: "opus", version: "5" });
});

test("hostile: bidi and control characters are stripped from both names", () => {
  const c = modelChip("evil\u202E/gl\u200Fm\u0007-5\u2066.3");
  assert.equal(c.short, "glm-5.3");
  assert.equal(c.full, "evil/glm-5.3");
  assert.doesNotMatch(c.short + c.full, /[\p{C}\u200E\u200F\u202A-\u202E\u2066-\u2069]/u);
});

test("a 10k id is cut, a surrogate pair is never split, empty or only-control is 'Model'", () => {
  const big = modelChip("a/" + "😀".repeat(5000));
  assert.ok(big.short.length <= 24 && big.full.length <= 80);
  assert.doesNotMatch(big.short + big.full, /[\ud800-\udbff]$/);
  for (const id of ["", "\u202E\u200F", "///", "a/\u0000"]) assert.equal(modelChip(id).short, id === "a/\u0000" ? "a" : "Model", JSON.stringify(id));
  assert.equal(modelChip("").full, "Model");
});

test("not a string: 'Model', never throws", () => {
  for (const v of [undefined, null, 5, {}, []]) assert.deepEqual(modelChip(v as unknown as string), { short: "Model", full: "Model" });
});

test("__proto__ and friends are plain text", () => {
  assert.equal(modelChip("__proto__").short, "__proto__");
  assert.equal(modelChip("a/constructor").provider, undefined);
});
