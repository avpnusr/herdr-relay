// [w8869b8f8-f2] "Model differs": a Set model (no reply from it yet) is never called "running". The .tsx compiled by rolldown, rendered as a vnode tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { ModelMismatch } = await import("./ModelMismatch.tsx");

/** The text of every `summary` and `dt`. */
function heads(node: unknown, inHead = false, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) heads(n, inHead, out);
  else if (typeof node === "string" || typeof node === "number") { if (inHead) out[out.length - 1] += `${node}`; }
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: unknown; props: { children?: unknown } };
    const head = type === "summary" || type === "dt";
    if (head) out.push("");
    heads(props.children, inHead || head, out);
  }
  return out;
}

const mismatch = { running: { provider: "claude-bridge", model: "claude-opus-5-5" }, configured: { provider: "claude-bridge", model: "claude-sonnet-5-5" }, ref: "claude-bridge/claude-sonnet-5-5" };

test("a Set model: \"set to\", not \"running\"", () => {
  assert.deepEqual(heads(ModelMismatch({ mismatch, set: true, op: undefined })), ["Model differs: set to Opus 5.5, configured Sonnet 5.5", "Set to", "Configured"]);
  assert.match(readFileSync(new URL("./AgentDrawer.tsx", import.meta.url), "utf8"), /<ModelMismatch key=\{pane\} mismatch=\{mismatch\} set=\{facts\.set\}/, "the drawer says which it is");
});

test("guard: a confirmed model reads as before", () => {
  assert.deepEqual(heads(ModelMismatch({ mismatch, op: undefined })), ["Model differs: running Opus 5.5, configured Sonnet 5.5", "Running", "Configured"]);
});
