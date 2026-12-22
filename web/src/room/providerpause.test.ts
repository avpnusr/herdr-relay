// lc67 D3a: the provider pause of a card, from the SAME decideWait the guard uses. Only a model id that is certainly Claude; everything else is "no pause".
import { test } from "node:test";
import assert from "node:assert/strict";
import { providerPausedUntil } from "./providerpause.ts";
import { DEFAULT_QUOTA_GUARD } from "../../../src/shared/quotaguard.ts";
import type { Usage } from "../../../src/shared/usage.ts";

const NOW = 1_800_000_000_000;
const sec = (ms: number): number => Math.floor(ms / 1000);
const claude = (util: number, resetsInMs: number, state: "ok" | "stale" = "ok"): Usage => ({
  ollama: { state: "unconfigured" },
  claude: { state, updatedAt: sec(NOW) - 60, windows: { "5h": { utilization: util, resetsAt: sec(NOW + resetsInMs), readAt: sec(NOW) - 60 } } },
});
const guard = { on: true, percent: 97 } as const;
const OVER = claude(0.99, 3_600_000);

test("a claude model over the threshold: the window's end", () => {
  const until = providerPausedUntil("claude-sonnet-5-5", OVER, guard, NOW);
  assert.equal(until, sec(NOW + 3_600_000) * 1000);
});

test("under the threshold: no pause; the guard's percent is the line", () => {
  assert.equal(providerPausedUntil("claude-sonnet-5-5", claude(0.5, 3_600_000), guard, NOW), undefined);
  assert.equal(providerPausedUntil("claude-sonnet-5-5", claude(0.92, 3_600_000), { on: true, percent: 90 }, NOW) !== undefined, true);
  assert.equal(providerPausedUntil("claude-sonnet-5-5", claude(0.92, 3_600_000), { on: true, percent: 97 }, NOW), undefined);
});

test("guard off: no pause", () => {
  assert.equal(providerPausedUntil("claude-sonnet-5-5", OVER, { on: false, percent: 97 }, NOW), undefined);
});

test("stale or unconfigured usage, or no usage: no pause (the guard reads the same)", () => {
  assert.equal(providerPausedUntil("claude-sonnet-5-5", claude(0.99, 3_600_000, "stale"), guard, NOW), undefined);
  assert.equal(providerPausedUntil("claude-sonnet-5-5", { ollama: { state: "unconfigured" }, claude: { state: "unconfigured" } }, guard, NOW), undefined);
  assert.equal(providerPausedUntil("claude-sonnet-5-5", undefined, guard, NOW), undefined);
});

test("any other model, a prefixed or malformed id, or no model: no pause (never guess a provider)", () => {
  for (const m of ["ollama-cloud/glm-5.3", "glm-5.3", "claude-bridge/claude-sonnet-5-5", "claude-sonnet-5-5\n", "radius/x", "", undefined, "__proto__"]) {
    assert.equal(providerPausedUntil(m as string | undefined, OVER, guard, NOW), undefined, String(m));
  }
  assert.equal(providerPausedUntil(5 as unknown as string, OVER, guard, NOW), undefined);
});

test("a window that already reset, or a planted far-future end: no pause", () => {
  assert.equal(providerPausedUntil("claude-opus-5-5", claude(0.99, -1000), guard, NOW), undefined);
  assert.equal(providerPausedUntil("claude-opus-5-5", claude(0.99, 30 * 86_400_000), guard, NOW), undefined);
});

test("a NaN clock does not throw and does not pause", () => {
  assert.equal(providerPausedUntil("claude-sonnet-5-5", OVER, guard, NaN), undefined);
  assert.equal(providerPausedUntil("claude-sonnet-5-5", OVER, guard, Infinity), undefined);
});

test("the default guard works the same way", () => {
  assert.equal(providerPausedUntil("claude-sonnet-5-5", OVER, DEFAULT_QUOTA_GUARD, NOW), sec(NOW + 3_600_000) * 1000);
});
