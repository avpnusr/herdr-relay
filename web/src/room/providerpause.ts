// The provider pause of a card [lc67 D3a]: until when the quota guard holds the card's model back. The SAME decideWait the guard extension uses, over the same usage the
// Usage page shows. Only a model id that is certainly Claude (modelview's exact pattern) maps to a provider (`claude-bridge`); any other id is unknown, so no pause.
// Ollama is NOT covered: see the d3a report (the wire OllamaUsage is not assignable to the OllamaFile decideWait takes).
import { decideWait, type QuotaGuard } from "../../../src/shared/quotaguard.ts";
import type { Usage } from "../../../src/shared/usage.ts";
import { claudeModel } from "./modelview.ts";

export function providerPausedUntil(model: string | undefined, usage: Usage | undefined, guard: QuotaGuard, nowMs: number): number | undefined {
  if (claudeModel(model) === undefined || usage === undefined) return undefined;
  const claude = usage.claude.state === "ok" ? usage.claude : undefined; // a stale reading is unknown: the guard fails open on it too
  return decideWait({ provider: "claude-bridge", nowMs, claude, config: guard })?.untilMs;
}
