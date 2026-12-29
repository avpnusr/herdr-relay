// [lc130-p2b] who uses a provider: default, saved presets, templates and running roles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { providerRefs, providerOfRef } from "./refs.ts";

test("[lc130-p2b] providerRefs: default, saved presets, templates and running session roles that use the exact provider id", () => {
  const base = {
    settings: {
      modelDefault: { mode: "model" as const, ref: "relay-lab-0123abcd/llama:8b" },
      teamPresets: [
        { name: "Shop pair", roles: ["backend"], models: { lead: "relay-lab-0123abcd/llama:8b", backend: "openai/gpt" } },
        { name: "Office", roles: ["tests"], models: { tests: "openai-codex/gpt" } },
        { name: "No models", roles: ["backend"] },
      ],
    },
    templates: {
      personal: [
        { id: "t1", name: "Lab helper", model: "relay-lab-0123abcd/qwen:7b" },
        { id: "t2", name: "Other helper", model: "openai-codex/o" },
      ],
      builtins: [
        { id: "architect", name: "Architect", model: "relay-lab-0123abcd/llama:8b" },
        { id: "reviewer", name: "Reviewer", model: "openai/gpt" },
      ],
    },
    sessions: [
      { name: "shop-1", roles: [{ key: "lead", model: "relay-lab-0123abcd/llama:8b" }, { key: "backend", model: "openai/gpt" }, { key: "tests" }] },
      { name: "docs-2", roles: [{ key: "lead", model: "openai/gpt" }] },
    ],
  };
  assert.deepEqual(providerRefs("relay-lab-0123abcd", base as never), {
    isDefault: true,
    presets: ["Shop pair"],
    templates: ["Lab helper", "Architect"],
    sessions: [{ name: "shop-1", roles: ["lead"] }],
  });
  // exact id: openai does not match openai-codex
  assert.deepEqual(providerRefs("openai", base as never), {
    isDefault: false,
    presets: ["Shop pair"],
    templates: ["Reviewer"],
    sessions: [{ name: "shop-1", roles: ["backend"] }, { name: "docs-2", roles: ["lead"] }],
  });
  assert.deepEqual(providerRefs("openai-codex", base as never), {
    isDefault: false,
    presets: ["Office"],
    templates: ["Other helper"],
    sessions: [],
  });
  assert.deepEqual(providerRefs("unknown", base as never), { isDefault: false, presets: [], templates: [], sessions: [] });
  // default mode pi or unset is not a provider default
  assert.equal(providerRefs("openai", { ...base, settings: { ...base.settings, modelDefault: { mode: "pi" } } } as never).isDefault, false);
  assert.equal(providerRefs("openai", { ...base, settings: { ...base.settings, modelDefault: { mode: "unset" } } } as never).isDefault, false);
  assert.equal(providerRefs("openai", {}).isDefault, false);
  assert.equal(providerOfRef("openai/gpt"), "openai");
  assert.equal(providerOfRef("openai/gpt/slash"), "openai");
  assert.equal(providerOfRef("/x"), undefined);
  assert.equal(providerOfRef("no-slash"), undefined);
  assert.equal(providerOfRef(5), undefined);
});

test("[lc130-p2b] providerRefs: duplicates removed, order kept, caps applied", () => {
  const roles = Array.from({ length: 40 }, (_, i) => ({ key: `r${i}`, model: "openai/m" }));
  const out = providerRefs("openai", {
    settings: { modelDefault: { mode: "unset" }, teamPresets: [{ name: "P", roles: ["backend"], models: { lead: "openai/a", backend: "openai/b" } }] },
    sessions: [{ name: "s1", roles: [{ key: "r0", model: "openai/m" }, { key: "r0", model: "openai/m" }, { key: "no", model: "other/x" }] }, { name: "s1", roles }],
  });
  assert.deepEqual(out.presets, ["P"]);
  assert.deepEqual(out.sessions, [{ name: "s1", roles: ["r0"] }]);
  assert.ok(out.sessions.length === 1 && out.sessions[0]!.roles.length <= 32);
});
