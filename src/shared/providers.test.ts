// [lc130-c] The one provider-facts table and the provider view types.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADDRESS_CLASSES, PROVIDER_FACTS, TEST_WORDS, providerFacts, type ProviderView } from "./providers.ts";
import { SETUP_BUILTIN_PROVIDERS, SETUP_EXTENSION_PROVIDERS } from "./setup.ts";

test("[lc130-c] PROVIDER_FACTS: all supported providers, own-property lookup, unknown id is neutral", () => {
  assert.deepEqual([...TEST_WORDS], ["ok", "no_answer", "login", "model_missing", "offline", "no_tools", "failed", "rate_limited", "no_credit"]);
  assert.deepEqual([...ADDRESS_CLASSES], ["this_computer", "network", "public"]);
  const ids = ["anthropic", "openai", "openai-codex", "openrouter", "claude-bridge", "ollama-cloud", "radius"];
  assert.deepEqual(Object.keys(PROVIDER_FACTS).sort(), [...ids].sort());
  for (const id of ids) {
    const f = providerFacts(id)!;
    assert.equal(typeof f.name, "string");
    assert.ok(f.name.length > 0);
    assert.ok(["key", "subscription", "api", "unknown"].includes(f.billing), id);
    assert.ok(["pi", "program", "none"].includes(f.signIn), id);
    assert.ok(["api_key", "oauth", "api_key_or_oauth", "none"].includes(f.keyEntry), id);
  }
  assert.deepEqual(providerFacts("claude-bridge"), { name: "Claude Code (claude-bridge)", package: "pi-claude-bridge", keyEntry: "none", signIn: "program", billing: "subscription", program: "claude" });
  assert.equal(providerFacts("ollama-cloud")?.package, "pi-ollama-cloud");
  assert.equal(providerFacts("openai-codex")?.billing, "subscription");
  assert.equal(providerFacts("anthropic")?.name, "Anthropic");
  assert.equal(providerFacts("openai")?.name, "OpenAI");
  assert.equal(providerFacts("openrouter")?.name, "OpenRouter");
  assert.equal(providerFacts("nope"), undefined);
  assert.equal(providerFacts("__proto__"), undefined);
  assert.equal(providerFacts("constructor"), undefined);
  assert.equal(providerFacts("toString"), undefined);
});

test("[lc130-c] the old provider constants are pinned by PROVIDER_FACTS", () => {
  // SETUP_BUILTIN_PROVIDERS: pi's auth check knows them, no npm package
  assert.deepEqual([...SETUP_BUILTIN_PROVIDERS].sort(), ["anthropic", "openai", "openai-codex"]);
  for (const id of SETUP_BUILTIN_PROVIDERS) {
    const f = providerFacts(id);
    assert.ok(f, id);
    assert.equal(f.package, undefined, id);
    assert.equal(f.signIn, "pi", id);
  }
  // SETUP_EXTENSION_PROVIDERS: the two packages Relay installs itself
  assert.deepEqual([...SETUP_EXTENSION_PROVIDERS].sort(), ["claude-bridge", "ollama-cloud"]);
  for (const id of SETUP_EXTENSION_PROVIDERS) {
    const f = providerFacts(id);
    assert.ok(f, id);
    assert.equal(f.package !== undefined, true, id);
  }
  // names stay the ones the wizard rows used
  assert.equal(providerFacts("anthropic")?.name, "Anthropic");
  assert.equal(providerFacts("openai-codex")?.name, "OpenAI Codex");
  assert.equal(providerFacts("openai")?.name, "OpenAI");
  assert.equal(providerFacts("claude-bridge")?.name, "Claude Code (claude-bridge)");
  assert.equal(providerFacts("ollama-cloud")?.name, "Ollama Cloud");
});

test("[lc130-c] ProviderView and related view types accept the documented shapes", () => {
  const mark = { model: "local/llama-3:8b", word: "ok" as const, at: 1_700_000_000_000, ms: 420 };
  const view: ProviderView = {
    id: "local", name: "Local", kind: "endpoint", owner: "relay", login: "none", listed: 1,
    reply: mark, tools: { model: "local/llama-3:8b", word: "ok", at: 1_700_000_000_100 }, address: "this_computer",
  };
  assert.equal(view.address, "this_computer");
  const unknown: ProviderView = { id: "x", name: "X", kind: "custom", owner: "pi", login: "unknown", listed: null };
  assert.equal(unknown.listed, null);
});

// --- [lc130-p2a] endpoint forms and providers.* wire parsers --------------------------------

import {
  ENDPOINT_ID_RE, PROVIDERS_CLIENT_TYPES, PROVIDERS_ERROR_CODES,
  isProvidersClientType, parseEndpointForm, parseEndpointUrlShape, parseProvidersClientMsg, parseProvidersServerMsg,
} from "./providers.ts";

const FORM = { label: "Home lab", url: "http://127.0.0.1:1234/v1", api: "openai-completions", needsKey: false, model: "llama-3.1:8b", contextWindow: 32768 };
const HASH = "ab".repeat(32);

test("[lc130-p2a] endpoint URL shape: strict http/https, no userinfo/query/fragment/controls, default /v1 path, decimal/hex folded", () => {
  assert.deepEqual(parseEndpointUrlShape("http://127.0.0.1:1234"), { scheme: "http", host: "127.0.0.1", port: 1234, path: "/v1" });
  assert.deepEqual(parseEndpointUrlShape("https://API.Example.com/"), { scheme: "https", host: "api.example.com", port: 443, path: "/v1" });
  assert.deepEqual(parseEndpointUrlShape("http://127.0.0.1:11434/v1/"), { scheme: "http", host: "127.0.0.1", port: 11434, path: "/v1" });
  assert.deepEqual(parseEndpointUrlShape("http://2130706433:1234"), { scheme: "http", host: "127.0.0.1", port: 1234, path: "/v1" });
  assert.deepEqual(parseEndpointUrlShape("http://0x7f000001:1234"), { scheme: "http", host: "127.0.0.1", port: 1234, path: "/v1" });
  assert.deepEqual(parseEndpointUrlShape("http://[::1]:8080/api/v1/"), { scheme: "http", host: "::1", port: 8080, path: "/api/v1" });
  for (const bad of [
    "", "x", "ftp://host", "http://u@host", "http://u:p@host", "http://host?x=1", "http://host#f", "http://host/a?x=1", "http://host/a#f",
    "http://host/a b", "http://host/\u0000", "http://host\\x", "http:///path", "http://host:0", "http://host:99999", `http://host/${"a".repeat(520)}`,
    "http://-bad.example", "http://a..b", "http://host.", "http://[fe80::1%25eth0]", "http://host/$HOME", 123, null,
  ]) assert.equal(parseEndpointUrlShape(bad), undefined, `shape must refuse ${JSON.stringify(bad).slice(0, 80)}`);
});

test("[lc130-p2a] endpoint form: exact fields, label and model rules, context window bounds, unknown keys refused", () => {
  assert.deepEqual(parseEndpointForm(FORM), FORM);
  assert.deepEqual(parseEndpointForm({ ...FORM, label: "  NAS  " }), { ...FORM, label: "NAS" });
  for (const bad of [
    { ...FORM, extra: 1 }, { ...FORM, label: undefined }, { ...FORM, label: "" }, { ...FORM, label: "   " }, { ...FORM, label: "a\nb" },
    { ...FORM, label: "$HOME" }, { ...FORM, label: "!run" }, { ...FORM, label: "x".repeat(81) }, { ...FORM, url: "http://u@h" },
    { ...FORM, api: "openai-responses" }, { ...FORM, api: undefined }, { ...FORM, needsKey: "no" }, { ...FORM, model: "bad model" },
    { ...FORM, model: "<b>" }, { ...FORM, contextWindow: 1023 }, { ...FORM, contextWindow: 1_000_001 }, { ...FORM, contextWindow: 1.5 },
    { ...FORM, contextWindow: "32768" }, [], null,
  ]) assert.equal(parseEndpointForm(bad), undefined, `form must refuse ${JSON.stringify(bad).slice(0, 120)}`);
  assert.equal(ENDPOINT_ID_RE.test("relay-home-lab-0123abcd"), true);
  assert.equal(ENDPOINT_ID_RE.test("relay-nope"), false);
  assert.equal(ENDPOINT_ID_RE.test("openai"), false);
});

test("[lc130-p2a] providers.* client parser: strict keys, bounded payload, confirm and hash enforced", () => {
  assert.deepEqual([...PROVIDERS_CLIENT_TYPES], ["providers.discover", "providers.preview", "providers.connect", "providers.refs", "providers.detach", "providers.summary"]);
  assert.equal(isProvidersClientType("providers.discover"), true);
  assert.equal(isProvidersClientType("providers.detach"), true);
  const parse = (raw: unknown) => parseProvidersClientMsg(JSON.stringify(raw));
  assert.deepEqual(parse({ t: "providers.discover", url: "http://127.0.0.1:1234" }), { t: "providers.discover", url: "http://127.0.0.1:1234" });
  assert.deepEqual(parse({ t: "providers.preview", form: FORM }), { t: "providers.preview", form: FORM });
  assert.deepEqual(parse({ t: "providers.connect", hash: HASH, confirm: true }), { t: "providers.connect", hash: HASH, confirm: true });
  assert.deepEqual(parse({ t: "providers.connect", hash: HASH, confirm: true, network: true }), { t: "providers.connect", hash: HASH, confirm: true, network: true });
  assert.deepEqual(parse({ t: "providers.refs", id: "relay-nas-0123abcd" }), { t: "providers.refs", id: "relay-nas-0123abcd" });
  assert.deepEqual(parse({ t: "providers.refs", id: "openai" }), { t: "providers.refs", id: "openai" });
  assert.deepEqual(parse({ t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: true }), { t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: true });
  assert.deepEqual(parse({ t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: true, removeKey: true }), { t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: true, removeKey: true });
  assert.deepEqual(parse({ t: "providers.summary" }), { t: "providers.summary" });
  for (const bad of [
    { t: "providers.discover" }, { t: "providers.discover", url: "ftp://x" }, { t: "providers.discover", url: "http://127.0.0.1", key: "x" },
    { t: "providers.preview" }, { t: "providers.preview", form: { ...FORM, extra: true } }, { t: "providers.preview", form: FORM, confirm: true },
    { t: "providers.connect", hash: HASH }, { t: "providers.connect", hash: HASH, confirm: false }, { t: "providers.connect", hash: "ab", confirm: true },
    { t: "providers.connect", hash: HASH.toUpperCase(), confirm: true }, { t: "providers.connect", hash: HASH, confirm: true, network: false },
    { t: "providers.connect", hash: HASH, confirm: true, network: "yes" }, { t: "providers.detach", id: "x" }, { t: "providers.discover", url: "http://127.0.0.1", x: 1 },
    { t: "providers.refs" }, { t: "providers.refs", id: "" }, { t: "providers.refs", id: "bad id" }, { t: "providers.refs", id: "a".repeat(41) },
    { t: "providers.refs", id: "openai", extra: 1 }, { t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH },
    { t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: false }, { t: "providers.detach", id: "hal-0123abcd", hash: HASH, confirm: true },
    { t: "providers.detach", id: "relay-nas-0123abcd", hash: "short", confirm: true }, { t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: true, removeKey: false },
    { t: "providers.detach", id: "relay-nas-0123abcd", hash: HASH, confirm: true, extra: 1 }, { t: "providers.summary", id: "x" }, { t: "providers.summary", extra: 1 },
  ]) assert.equal(parse(bad), undefined, `client must refuse ${JSON.stringify(bad).slice(0, 120)}`);
  assert.equal(parseProvidersClientMsg(JSON.stringify({ t: "providers.discover", url: "http://127.0.0.1/" + "a".repeat(9000) })), undefined, "payload bound");
});

test("[lc130-p2a] providers.* answer parser: strict shapes for discover, preview, connect and error", () => {
  const parse = (raw: unknown) => parseProvidersServerMsg(JSON.stringify(raw));
  const PREVIEW = { hash: HASH, id: "relay-nas-0123abcd", address: "this_computer", savedUrl: "http://127.0.0.1:1234/v1", block: `"relay-nas-0123abcd": {"baseUrl":"http://127.0.0.1:1234/v1"}`, othersUnchanged: 2 };
  for (const ok of [
    { t: "providers.discover", address: "network", models: ["a", "b:7b"] },
    { t: "providers.preview", preview: PREVIEW },
    { t: "providers.preview", preview: { ...PREVIEW, obstacle: "comments" } },
    { t: "providers.connect", id: "relay-nas-0123abcd", address: "this_computer", savedUrl: "http://127.0.0.1:1234/v1" },
    { t: "providers.error", code: "changed", ref: "providers.connect", why: "preview again" },
  ]) assert.deepEqual(parse(ok), ok, JSON.stringify(ok));
  assert.deepEqual([...PROVIDERS_ERROR_CODES].includes("address"), true);
  for (const bad of [
    { t: "providers.discover", address: "local", models: [] }, { t: "providers.discover", address: "public", models: ["x".repeat(102)] },
    { t: "providers.discover", address: "public", models: [1] }, { t: "providers.discover", address: "public", models: [], extra: 1 },
    { t: "providers.preview", preview: { ...PREVIEW, hash: "xx" } }, { t: "providers.preview", preview: { ...PREVIEW, obstacle: "nope" } },
    { t: "providers.preview", preview: { ...PREVIEW, othersUnchanged: -1 } }, { t: "providers.preview", preview: { ...PREVIEW, block: "x".repeat(20_000) } },
    { t: "providers.connect", id: "openai", address: "public", savedUrl: "https://x.example/v1" },
    { t: "providers.error", code: "nope" }, { t: "providers.error", code: "failed", ref: "providers.nope" },
    { t: "providers.error", code: "failed", why: "bad\nwhy" }, { t: "providers.discover", address: "public", models: [], x: 1 },
  ]) assert.equal(parse(bad), undefined, `answer must refuse ${JSON.stringify(bad).slice(0, 120)}`);
});


test("[lc130-p2b] providers.* answer parser: refs, detach and the redacted summary shapes are strict", () => {
  const parse = (raw: unknown) => parseProvidersServerMsg(JSON.stringify(raw));
  const REFS = { isDefault: true, presets: ["Shop pair"], templates: ["Backend reviewer"], sessions: [{ name: "shop-1", roles: ["lead", "backend"] }] };
  const SUMMARY = {
    relayVersion: "0.6.1", piVersion: "1.12.0", modelList: "ok",
    providers: [
      { label: "custom endpoint 1", kind: "endpoint", login: "none", status: "no_models", address: "this_computer", reply: { word: "ok", at: 10 }, tools: { word: "no_tools", at: 11 } },
      { label: "built-in provider 1", kind: "builtin", login: "key", status: "signed_in", reply: { word: "ok", at: 12 } },
      { label: "built-in provider 2", kind: "builtin", login: "unknown", status: "could_not_check" },
      { label: "extension provider 1", kind: "extension", login: "none", status: "models_available" },
      { label: "custom provider 1", kind: "custom", login: "key", status: "models_available", address: "network" },
    ],
  };
  for (const ok of [
    { t: "providers.refs", id: "openai", refs: REFS, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "relay-nas-0123abcd", refs: { ...REFS, sessionsWithoutReport: true }, hash: HASH, canDetach: true, keySavedAt: 99, models: 2, extraFields: true, unrecorded: true },
    { t: "providers.refs", id: "openai", refs: { isDefault: false, presets: [], templates: [], sessions: [] }, hash: HASH, canDetach: false, models: 1 },
    { t: "providers.detach", id: "relay-nas-0123abcd", removed: true },
    { t: "providers.detach", id: "relay-nas-0123abcd", removed: false },
    { t: "providers.summary", summary: { relayVersion: "unknown", piVersion: "unknown", modelList: "failed", providers: [] } },
    { t: "providers.summary", summary: { ...SUMMARY, modelList: "models_json" } },
    { t: "providers.summary", summary: SUMMARY },
    { t: "providers.error", code: "not_found", ref: "providers.detach", why: "this provider is not a Relay endpoint" },
    { t: "providers.error", code: "failed", ref: "providers.summary", why: "the provider record could not be read or written" },
    { t: "providers.error", code: "model_too_long", ref: "providers.preview", why: "too long" },
    { t: "providers.error", code: "block_fields", ref: "providers.connect", why: "fields" },
  ]) assert.deepEqual(parse(ok), ok, JSON.stringify(ok));
  const BAD_MARK = { word: "nope", at: 1 };
  for (const bad of [
    { t: "providers.refs", id: "openai", refs: REFS, hash: "short", canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: REFS, hash: HASH, canDetach: "yes", models: 0 },
    { t: "providers.refs", id: "openai", refs: REFS, hash: HASH, canDetach: false },
    { t: "providers.refs", id: "openai", refs: REFS, hash: HASH, canDetach: false, models: -1 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, sessionsWithoutReport: false }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: REFS, hash: HASH, canDetach: false, models: 0, extraFields: false },
    { t: "providers.refs", id: "relay-nas-0123abcd", refs: REFS, hash: HASH, canDetach: true, keySavedAt: -1, models: 0 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, extra: true }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, presets: ["bad\nname"] }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, presets: ["a", "a"] }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, templates: Array.from({ length: 65 }, (_, i) => `t${i}`) }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, sessions: [{ name: "shop-1", roles: ["bad role"] }] }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: { ...REFS, sessions: [{ name: "shop-1", roles: ["backend", "backend"] }] }, hash: HASH, canDetach: false, models: 0 },
    { t: "providers.refs", id: "openai", refs: REFS, hash: HASH, canDetach: false, models: 0, extra: 1 },
    { t: "providers.detach", id: "relay-nas-0123abcd", removed: "yes" },
    { t: "providers.detach", id: "relay-nas-0123abcd", removed: true, extra: 1 },
    { t: "providers.detach", id: "openai", removed: true },
    { t: "providers.summary", summary: { ...SUMMARY, extra: 1 } },
    { t: "providers.summary", summary: { ...SUMMARY, modelList: "stale" } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], status: "unknown" }] } },
    { t: "providers.summary", summary: { ...SUMMARY, relayVersion: "v0.6.1" } },
    { t: "providers.summary", summary: { ...SUMMARY, piVersion: "1.12.0 /home/me" } },
    { t: "providers.summary", summary: { relayVersion: "0.6.1", piVersion: "1.12.0", providers: [] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: Array.from({ length: 65 }, () => ({ label: "custom endpoint 1", kind: "endpoint", login: "none" })) } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], label: "My private lab" }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], label: "custom endpoint 0" }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], id: "relay-nas-0123abcd" }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], reply: { word: "ok", at: 1, model: "lab/m" } }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], reply: BAD_MARK }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], address: "localhost" }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], login: "signed in" }] } },
    { t: "providers.summary", summary: { ...SUMMARY, providers: [{ ...SUMMARY.providers[0], kind: "other" }] } },
  ]) assert.equal(parse(bad), undefined, `answer must refuse ${JSON.stringify(bad).slice(0, 160)}`);
});
