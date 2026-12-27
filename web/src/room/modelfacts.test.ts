// [lc76 1b] MODEL RULES and secrules 16/19: the logo comes from the confirmed access provider only; nothing is guessed from a model name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredModelOf, mismatchOf, modelFacts, shownModel, switchRows } from "./modelfacts.ts";

const used = (provider: string, model: string) => ({ pane: "p1", used: { provider, model } });

test("confirmed: the mark is the ACCESS provider's (DeepSeek through Ollama is Ollama), the id is complete", () => {
  const f = modelFacts(used("ollama-cloud", "deepseek-v4.1-flash:1214"), undefined);
  assert.equal(f.mark, "ollama");
  assert.equal(f.provider, "ollama-cloud");
  assert.equal(f.model?.id, "deepseek-v4.1-flash:1214");
  assert.deepEqual(f.line, { text: "deepseek-v4.1-flash:1214", confirmed: true });
  const c = modelFacts(used("claude-bridge", "claude-sonnet-5-5"), undefined);
  assert.equal(c.mark, "claude");
  assert.equal(c.provider, "claude-bridge");
  assert.equal(c.line.text, "Sonnet 5.5");
  assert.equal(modelFacts(used("openai-codex", "gpt-6"), undefined).provider, "openai-codex");
  assert.equal(modelFacts(used("radius", "claude-opus-5-5"), undefined).mark, "radius", "never guessed from the claude model name");
});

test("unknown or hostile provider ids get the letter mark and their own text as the name", () => {
  for (const p of ["constructor", "__proto__", "gemini"]) {
    const f = modelFacts(used(p, "claude-sonnet-5-5"), undefined);
    assert.equal(f.mark, "letter", p);
    assert.equal(f.provider, p, p);
  }
});

test("nothing confirmed: no provider, never a logo from the configured or the last used model", () => {
  const f = modelFacts(undefined, "claude-bridge/claude-opus-5-5", "claude-haiku-4-5");
  assert.equal(f.mark, "letter");
  assert.equal(f.provider, "");
  assert.equal(f.model, undefined);
  assert.equal(f.configured, "claude-bridge/claude-opus-5-5");
  assert.equal(f.lastUsed, "claude-haiku-4-5");
  assert.deepEqual(f.line, { text: "Configured: Opus 5.5", confirmed: false });
  assert.deepEqual(modelFacts({ pane: "p1" }, undefined).line, { text: "Not confirmed", confirmed: false });
  assert.equal(modelFacts(used("radius", "x"), undefined, "claude-haiku-4-5").lastUsed, undefined, "a confirmed model needs no 'last used'");
});

test("fallback: only when `home` differs from `used`; then no 'Configured' line", () => {
  const home = { provider: "claude-bridge", model: "claude-sonnet-5-5", at: 1 };
  const f = modelFacts({ ...used("radius", "claude-sonnet-5-5"), home }, "claude-bridge/claude-sonnet-5-5");
  assert.equal(f.fallback, "Fallback, normally Sonnet 5.5 (claude-bridge)");
  assert.equal(f.configured, undefined);
  assert.equal(modelFacts({ ...used("claude-bridge", "claude-sonnet-5-5"), home }, undefined).fallback, undefined, "home equal to used is no fallback");
  assert.equal(modelFacts({ pane: "p1", home }, undefined).fallback, undefined, "without a confirmed model there is nothing to compare");
});

test("configured differs from used: shown only on a real (normalised) mismatch", () => {
  const u = used("ollama-cloud", "deepseek-v4.1-flash:1214");
  for (const same of ["ollama-cloud/deepseek-v4.1-flash:1214", "deepseek-v4.1-flash:1214", "Ollama-Cloud/DeepSeek-V4.1-Flash:1214"]) assert.equal(modelFacts(u, same).configured, undefined, same);
  assert.equal(modelFacts(u, "claude-bridge/claude-sonnet-5-6").configured, "claude-bridge/claude-sonnet-5-6");
  assert.equal(modelFacts(used("radius", "m"), "claude-bridge/m").configured, "claude-bridge/m", "another access provider is a mismatch");
});

test("configuredModelOf: the queue role of the card's role, case-insensitive; nothing without an ok answer", () => {
  const q = { state: "ok" as const, holdAll: false, skipped: 0, workers: [], roles: [{ role: "backend", model: "a/b" }, { role: "tests" }] };
  assert.equal(configuredModelOf(q, "Backend "), "a/b");
  assert.equal(configuredModelOf(q, "tests"), undefined);
  assert.equal(configuredModelOf(q, "lead"), undefined);
  assert.equal(configuredModelOf(undefined, "backend"), undefined);
  assert.equal(configuredModelOf({ ...q, state: "none" }, "backend"), undefined);
});

test("[lc90] switchRows words a switch made through Relay, and keeps the other directions", () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const rows = switchRows([
    { at, provider: "radius", model: "glm-5.3", direction: "fallback" },
    { at: at + 1000, provider: "radius", model: "glm-5.3", direction: "home" },
    { at: at + 2000, provider: "radius", model: "glm-5.3", direction: "owner" },
    { at: at + 3000, provider: "radius", model: "glm-5.3" },
  ], at + 4000);
  assert.deepEqual(rows.map((r) => r.direction), [undefined, "changed through Relay", "back home", "fallback"]);
});

test("[lc90-t9] a requested switch is its own field: the confirmed model stays, the target is never the model", () => {
  const to = { provider: "openai-codex", model: "gpt-6", at: 1 };
  const f = modelFacts({ ...used("radius", "claude-sonnet-5-5"), pending: to }, undefined);
  assert.equal(f.pending, "Changes to gpt-6 after this task");
  assert.deepEqual(f.line, { text: "Sonnet 5.5", confirmed: true });
  assert.equal(f.mark, "radius");
  assert.equal(modelFacts({ ...used("openai-codex", "gpt-6"), pending: to }, undefined).pending, undefined, "already in use");
  assert.equal(modelFacts({ pane: "p1", pending: to }, undefined).pending, "Changes to gpt-6 after this task");
});

test("[lc94-p10b] mismatchOf: only a confirmed running model that is not the configured one; the reason comes from a record or is not said", () => {
  const used = { provider: "anthropic", model: "claude-opus" };
  assert.equal(mismatchOf(undefined, "anthropic/m", undefined, 0), undefined, "nothing confirmed");
  assert.equal(mismatchOf(used, undefined, undefined, 0), undefined);
  assert.equal(mismatchOf(used, "anthropic/claude-opus", undefined, 0), undefined);
  assert.equal(mismatchOf(used, "claude-opus", undefined, 0), undefined);
  const m = mismatchOf(used, "openai/gpt", undefined, 0)!;
  assert.deepEqual([m.running, m.configured, m.ref, m.reason], [used, { provider: "openai", model: "gpt" }, "openai/gpt", undefined]);
  assert.equal(mismatchOf(used, "openrouter/anthropic/x", undefined, 0)!.configured.model, "anthropic/x");
  const sw = (direction?: "fallback" | "home" | "owner") => [{ at: 1000, ...used, ...(direction !== undefined ? { direction } : {}) }];
  assert.match(mismatchOf(used, "openai/gpt", sw("owner"), 2000)!.reason!, /^You switched it here at \d\d:\d\d\.$/);
  assert.match(mismatchOf(used, "openai/gpt", sw("fallback"), 2000)!.reason!, /^Fell back after an error at \d\d:\d\d\.$/);
  assert.equal(mismatchOf(used, "openai/gpt", sw(), 2000)!.reason, "Changed outside Herdr Relay.");
  assert.equal(mismatchOf(used, "openai/gpt", [{ at: 1000, provider: "openai", model: "other", direction: "owner" }], 2000)!.reason, undefined, "a record about another model says nothing");
});

// [w8869b8f8] current = reported ?? used; Confirmed = a reply (used without `set`) equal to current, anything else is Set.
const SONNET = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
const OPUS = { provider: "claude-bridge", model: "claude-opus-5-5" };

test("[w8869] reported without a feed entry = Set, with logo; reported equal to a reply = Confirmed", () => {
  const f = modelFacts({ pane: "p1", reported: SONNET }, undefined, "claude-haiku-4-5");
  assert.deepEqual([f.mark, f.provider, f.model?.id, f.set, f.lastReply, f.lastUsed], ["claude", "claude-bridge", "claude-sonnet-5-5", true, undefined, undefined]);
  assert.deepEqual(f.line, { text: "Set to Sonnet 5.5", confirmed: false });
  const c = modelFacts({ pane: "p1", used: SONNET, reported: SONNET }, undefined);
  assert.deepEqual([c.set, c.lastReply, c.line], [undefined, undefined, { text: "Sonnet 5.5", confirmed: true }]);
});

test("[w8869] reported wins over the reply, which is shown as the last one; another provider is named", () => {
  const f = modelFacts({ pane: "p1", used: SONNET, reported: OPUS }, undefined);
  assert.deepEqual([f.model?.id, f.set, f.lastReply, f.line.text], ["claude-opus-5-5", true, "Sonnet 5.5", "Set to Opus 5.5"]);
  const p = modelFacts({ pane: "p1", used: SONNET, reported: { ...SONNET, provider: "radius" }, home: { ...SONNET, at: 1 } }, undefined);
  assert.deepEqual([p.mark, p.set, p.lastReply, p.fallback], ["radius", true, "Sonnet 5.5 (claude-bridge)", "Fallback, normally Sonnet 5.5 (claude-bridge)"]);
});

test("[w8869] `used.set` alone = Set, and no reply is claimed for it", () => {
  const f = modelFacts({ pane: "p1", used: { ...SONNET, set: true } }, undefined);
  assert.deepEqual([f.set, f.lastReply, f.line], [true, undefined, { text: "Set to Sonnet 5.5", confirmed: false }]);
});

test("[w8869] configured and a waiting change are compared with the current model", () => {
  const to = { ...OPUS, at: 1 };
  const f = modelFacts({ pane: "p1", used: SONNET, reported: OPUS, pending: to }, "claude-bridge/claude-sonnet-5-5");
  assert.equal(f.configured, "claude-bridge/claude-sonnet-5-5");
  assert.equal(f.pending, undefined, "already set to it");
  assert.equal(modelFacts({ pane: "p1", reported: OPUS }, "claude-bridge/claude-opus-5-5").configured, undefined);
});

test("[w8869] shownModel: the one join of the recorded model with the tree's reported one", () => {
  const tree = { panes: { p1: { id: "p1", reported: OPUS } } } as never;
  assert.deepEqual(shownModel("p1", { used: SONNET }, tree), { pane: "p1", used: SONNET, reported: OPUS });
  assert.deepEqual(shownModel("p1", undefined, tree), { pane: "p1", reported: OPUS });
  assert.deepEqual(shownModel("p2", { used: SONNET }, tree), { pane: "p2", used: SONNET });
  assert.deepEqual(shownModel("p1", undefined, undefined), { pane: "p1" });
});
