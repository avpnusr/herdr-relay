// [lc130-p2b] M22 redacted diagnostics: fixed fields and generic labels only; sentinels never appear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProviderSummary, readPiVersion, readRelayVersion } from "./summary.ts";
import type { SetupProviderRow } from "../../shared/setup.ts";

const SENTINELS = ["sk-SENTINEL-lc130", "secret-user@host.example", "/home/private/project", "My Private Lab", "relay-lab-0123abcd", "shop-secret-session", "model-SENTINEL", "SECRET-ERROR-TEXT"];

test("[lc130-p2b] summary: fixed list only, custom endpoint 1 label, no URL/user/key/path/model/id/error text", () => {
  const rows = [
    { id: "relay-lab-0123abcd", name: "My Private Lab", kind: "endpoint" as const, owner: "relay" as const, login: "key" as const, status: "models_available" as const, listed: 1, address: "this_computer" as const,
      models: ["relay-lab-0123abcd/model-SENTINEL"], test: "answered" as const, reply: { model: "relay-lab-0123abcd/model-SENTINEL", word: "ok" as const, at: 123, ms: 5 }, tools: { model: "relay-lab-0123abcd/model-SENTINEL", word: "no_tools" as const, at: 456 } },
    { id: "anthropic", name: "Anthropic", kind: "builtin" as const, owner: "pi" as const, login: "subscription" as const, status: "signed_in" as const, listed: 2, models: ["anthropic/claude"], test: "not_tested" as const,
      reply: { model: "anthropic/claude", word: "login" as const, at: 789 } },
    { id: "myext", name: "My Private Lab", kind: "extension" as const, owner: "pi" as const, login: "none" as const, status: "no_models" as const, listed: 0, models: [], test: "not_tested" as const },
    { id: "custom1", name: "My Private Lab", kind: "custom" as const, owner: "pi" as const, login: "key" as const, status: "models_available" as const, listed: 1, models: [], test: "not_tested" as const, address: "network" as const },
  ];
  const endpoints = [
    { id: "relay-lab-0123abcd", origin: "https://secret-user@host.example", savedUrl: "https://secret-user@host.example/v1", label: "My Private Lab", address: "this_computer" as const, at: 1, reply: { model: "relay-lab-0123abcd/model-SENTINEL", word: "ok" as const, at: 123 }, tools: { model: "relay-lab-0123abcd/model-SENTINEL", word: "no_tools" as const, at: 456 } },
  ];
  const summary = buildProviderSummary({ relayVersion: "0.6.1", piVersion: "1.12.0", modelList: "ok", endpoints, rows });
  assert.deepEqual(summary, {
    relayVersion: "0.6.1", piVersion: "1.12.0", modelList: "ok",
    providers: [
      { label: "custom endpoint 1", kind: "endpoint", login: "key", status: "models_available", address: "this_computer", reply: { word: "ok", at: 123 }, tools: { word: "no_tools", at: 456 } },
      { label: "built-in provider 1", kind: "builtin", login: "subscription", status: "signed_in", reply: { word: "login", at: 789 } },
      { label: "extension provider 1", kind: "extension", login: "none", status: "no_models" },
      { label: "custom provider 1", kind: "custom", login: "key", status: "models_available", address: "network" },
    ],
  });
  const text = JSON.stringify(summary);
  for (const s of SENTINELS) assert.equal(text.includes(s), false, `summary must not contain ${s}`);
  assert.equal(Object.keys(summary).sort().join(","), "modelList,piVersion,providers,relayVersion");
  for (const p of summary.providers) {
    for (const k of Object.keys(p)) assert.ok(["label", "kind", "login", "status", "address", "reply", "tools"].includes(k));
    for (const m of [p.reply, p.tools]) if (m !== undefined) assert.deepEqual(Object.keys(m).sort(), ["at", "word"]);
  }
});

test("[lc130-p2b] summary: bad versions become unknown, endpoints without rows keep record marks/address, caps at 64", () => {
  const summary = buildProviderSummary({
    relayVersion: "v9 /home/x", piVersion: "SECRET-ERROR-TEXT", modelList: "models_json",
    endpoints: [{ id: "relay-aaaaaaaa-0123abcd", origin: "http://127.0.0.1:9", savedUrl: "http://127.0.0.1:9/v1", label: "x", address: "this_computer", at: 1, keySavedAt: 99, reply: { model: "relay-aaaaaaaa-0123abcd/m", word: "failed", at: 7 } }],
    rows: [{ id: "relay-abcdabcd-0123abcd", name: "x", kind: "endpoint", owner: "relay", login: "unknown", status: "no_models", listed: 0, models: [], test: "not_tested" }, ...Array.from({ length: 70 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, kind: "builtin" as const, owner: "pi" as const, login: "unknown" as const, status: "could_not_check" as const, listed: null, models: [], test: "not_tested" as const }))] as SetupProviderRow[],
  });
  assert.equal(summary.relayVersion, "unknown");
  assert.equal(summary.piVersion, "unknown");
  assert.equal(summary.modelList, "models_json");
  assert.equal(summary.providers.length, 64);
  assert.deepEqual(summary.providers[0], { label: "custom endpoint 1", kind: "endpoint", login: "key", address: "this_computer", reply: { word: "failed", at: 7 } });
  assert.deepEqual(summary.providers[1], { label: "custom endpoint 2", kind: "endpoint", login: "unknown", status: "no_models" }, "a relay-shaped row without a record is counted as a custom endpoint");
  for (const p of summary.providers.slice(2)) assert.equal(p.kind, "builtin");
  const labels = new Set(summary.providers.map((p) => p.label));
  assert.equal(labels.size, summary.providers.length, "labels are unique");
});

test("[lc130-p2b] version readers: package version and pi current-version, safe fallbacks", (t) => {
  assert.match(readRelayVersion(), /^\d+\.\d+\.\d+/);
  const h = mkdtempSync(join(tmpdir(), "summary-home-"));
  t.after(() => rmSync(h, { recursive: true, force: true }));
  assert.equal(readPiVersion(h), "unknown");
  mkdirSync(join(h, ".pi", "agent", "install"), { recursive: true, mode: 0o700 });
  writeFileSync(join(h, ".pi", "agent", "install", "current-version"), "1.12.0\n");
  assert.equal(readPiVersion(h), "1.12.0");
  writeFileSync(join(h, ".pi", "agent", "install", "current-version"), "1.12.0 /home/me");
  assert.equal(readPiVersion(h), "unknown");
});
