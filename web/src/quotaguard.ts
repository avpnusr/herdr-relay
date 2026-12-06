// The quota guard switch (quota guard spec): a server setting (`quotaGuard`, {on, percent}) every device shares. The pending helper does the send / confirm / revert dance; this
// module names it and computes the summary lines with the SAME `pauseSummary` the server side uses. Its status line is its own, never the palette's.
import { DEFAULT_QUOTA_GUARD, pauseSummary, type QuotaGuard } from "../../src/shared/quotaguard.ts";
import { toOllamaFile, type Usage } from "../../src/shared/usage.ts";
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import type { Signal } from "./store.ts";

const pending = createPending<QuotaGuard>({
  key: "quotaGuard", noun: "the quota guard", initial: DEFAULT_QUOTA_GUARD,
  encode: (v) => ({ t: "settings.put", key: "quotaGuard", value: { on: v.on, percent: v.percent } }),
  equal: (a, b) => a.on === b.on && a.percent === b.percent,
});

export const quotaGuard: Signal<QuotaGuard> = pending.value;
export const quotaGuardStatus: Signal<PendingStatus> = pending.status;

/** The owner flipped the switch: saves { on, percent: current }. */
export function setQuotaGuardOn(on: boolean): void { pending.save({ on, percent: pending.value.get().percent }); }
/** The owner picked a chip: saves { on: current, percent }. */
export function setQuotaGuardPercent(percent: number): void { pending.save({ on: pending.value.get().on, percent }); }

/** The summary line per source, from what this page shows. An OK page Ollama reading counts as fresh (the server's push never refreshes `checkedAt` on a flat balance, and the page drops its reading on a disconnect). */
export function quotaSummary(u: Usage, g: QuotaGuard, nowMs: number): { claude?: string; ollama?: string } {
  const o = toOllamaFile(u.ollama);
  return pauseSummary({
    claude: u.claude.state === "ok" || u.claude.state === "stale" ? u.claude : undefined,
    ollama: o === undefined ? undefined : { ...o, checkedAt: nowMs },
    config: g, nowMs,
  });
}
