// w114e39fb-m1 (A5): the adapter ships as one file that runs without the repository or node_modules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SID, adapter, privateDir, realRelay, tool } from "../deploy/agent-mcp/testrig.ts";

test("one bundled file, built into a temp dir, works there on its own", async () => {
  const out = privateDir("w114-m1-build-");
  const built = spawnSync(process.execPath, [join(import.meta.dirname, "build-agent-mcp.ts"), out], { encoding: "utf8", timeout: 120_000 });
  assert.equal(built.status, 0, built.stderr);
  assert.deepEqual(readdirSync(out).sort(), ["relay-mcp.mjs", "relay-mcp.mjs.sha256"]);
  const digest = createHash("sha256").update(readFileSync(join(out, "relay-mcp.mjs"))).digest("hex");
  assert.equal(readFileSync(join(out, "relay-mcp.mjs.sha256"), "utf8"), `${digest}  relay-mcp.mjs\n`);
  for (let dir = out; dir !== dirname(dir); dir = dirname(dir)) assert.ok(!existsSync(join(dir, "node_modules")), `${dir}/node_modules`);
  const code = readFileSync(join(out, "relay-mcp.mjs"), "utf8");
  const statements = code.replace(/^\s*(?:\/\/|\/?\*).*$/gm, ""); // JSDoc names types with import("...")
  const imports = [...statements.matchAll(/^\s*(?:import|export)\b[^'"\n]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm)]
    .map((m) => m[1] ?? m[2] ?? m[3]!);
  assert.ok(imports.length > 0);
  assert.deepEqual(imports.filter((s) => !s.startsWith("node:")), []);
  assert.ok(!code.includes(resolve(import.meta.dirname, "..")), "no path of this computer in the file");

  // Every package inside the file, also those the SDK already carries in its own files, with its licence.
  for (const [name, proof] of [
    ["@modelcontextprotocol/server", "Apache License"], ["@modelcontextprotocol/core", "Apache License"],
    ["@opentelemetry/api", "Apache License"], ["zod", "Colin McDonnell"], ["ajv", "Evgeny Poberezkin"],
    ["ajv-formats", "Evgeny Poberezkin"], ["content-type", "Douglas Christopher Wilson"],
    ["fast-deep-equal", "Evgeny Poberezkin"], ["fast-uri", "Redistribution and use"], ["json-schema-traverse", "Evgeny Poberezkin"],
  ]) {
    const start = code.indexOf(`// ---- licence of ${name} ----`);
    assert.ok(start > 0, `no notice for ${name}`);
    const end = code.indexOf("// ---- licence of ", start + 10);
    assert.ok(code.slice(start, end < 0 ? undefined : end).includes(proof!), `${name}: ${proof}`);
  }

  const relay = await realRelay();
  const a = await adapter({ RELAY_URL: relay.url, RELAY_TOKEN: relay.token }, { script: join(out, "relay-mcp.mjs"), cwd: out, modern: true });
  const list = await tool(a, "relay_list_sessions");
  assert.equal(list.isError, false, list.raw);
  assert.equal(list.s.items[0].name, "shop");
  const sent = await tool(a, "relay_submit_assignment", { session_id: SID, idempotency_key: "bundle-1", title: "Check the checkout", brief: "Sample." });
  assert.equal(sent.s.state, "pending_approval", sent.raw);
  const seen = relay.requests();
  assert.equal((await tool(a, "relay_submit_assignment", { session_id: SID, title: "No key", brief: "x" })).isError, true);
  assert.equal(relay.requests(), seen, "the bundled schema refuses before anything is sent");
});
