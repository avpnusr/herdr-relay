import { test } from "node:test";
import assert from "node:assert/strict";
import { pillFor } from "./pill.ts";
import type { AgentStatus, SessionState } from "../../src/shared/protocol.ts";

test("pillFor maps every AgentStatus and SessionState", () => {
  const all: (AgentStatus | SessionState)[] = ["idle", "working", "blocked", "done", "unknown", "running", "stopped", "incompatible", "disconnected"];
  const seen = new Set<string>();
  for (const s of all) {
    const p = pillFor(s);
    assert.equal(p.label, s); // the state is always in the text, never colour alone
    assert.equal(p.className, `pill-${s}`);
    seen.add(p.className);
  }
  assert.equal(seen.size, all.length);
});

test("pillFor falls back to unknown for a status the server invented", () => {
  assert.deepEqual(pillFor("exploding" as AgentStatus), { label: "unknown", className: "pill-unknown" });
});
