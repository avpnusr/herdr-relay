// The quota guard switch (quota guard spec): a server setting (`quotaGuard`, {on, percent}) every device shares. The pending helper does the send / confirm / revert dance; this
// module names it and computes the summary lines with the SAME `pauseSummary` the server side uses. Its status line is its own, never the palette's.
import { DEFAULT_QUOTA_GUARD, formatUntil, pauseSummary, type Failover, type QuotaGuard } from "../../src/shared/quotaguard.ts";
import { toOllamaFile, type Usage } from "../../src/shared/usage.ts";
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import type { Signal } from "./store.ts";
import { formatAsOf, radiusIsStale, usd2 } from "./usageformat.ts";

const pending = createPending<QuotaGuard>({
  key: "quotaGuard", noun: "the quota guard", initial: DEFAULT_QUOTA_GUARD,
  encode: (v) => ({ t: "settings.put", key: "quotaGuard", value: { on: v.on, percent: v.percent } }),
  equal: (a, b) => a.on === b.on && a.percent === b.percent,
});

export const quotaGuard: Signal<QuotaGuard> = pending.value;
export const quotaGuardStatus: Signal<PendingStatus> = pending.status;

// The failover mode is its OWN key (never inside quotaGuard: its validator takes exactly {on, percent}, an old installed guard would fall back to its defaults).
const failoverPending = createPending<Failover>({
  key: "quotaFailover", noun: "the failover setting", initial: "return",
  encode: (v) => ({ t: "settings.put", key: "quotaFailover", value: v }),
  equal: (a, b) => a === b,
});

/** The three failover modes in plain words (the settings panel's chips). */
export const FAILOVER_LABEL: Readonly<Record<Failover, string>> = { off: "Do not switch", return: "Switch back when the quota resets", stay: "Stay on the other provider" };

export const quotaFailover: Signal<Failover> = failoverPending.value;
export const quotaFailoverStatus: Signal<PendingStatus> = failoverPending.status;

/** The owner picked a failover mode: saves exactly `quotaFailover`, nothing else. */
export function setQuotaFailover(mode: Failover): void { failoverPending.save(mode); }

/** The owner flipped the switch: saves { on, percent: current }. */
export function setQuotaGuardOn(on: boolean): void { pending.save({ on, percent: pending.value.get().percent }); }
/** The owner picked a chip: saves { on: current, percent }. */
export function setQuotaGuardPercent(percent: number): void { pending.save({ on: pending.value.get().on, percent }); }

/**
 * The summary line per source, from what this page shows. An OK page Ollama reading counts as fresh (the server's push never refreshes `checkedAt` on a flat balance, and the page drops its reading on a disconnect).
 * The Radius line is built here, not by pauseSummary: it prints raw floats and cannot tell a stale reading (a stale one never counts as room for the guard).
 */
export function quotaSummary(u: Usage, g: QuotaGuard, nowMs: number, failover: Failover = "return"): { claude?: string; ollama?: string; radius?: string } {
  const o = toOllamaFile(u.ollama);
  const out: { claude?: string; ollama?: string; radius?: string } = pauseSummary({
    claude: u.claude.state === "ok" || u.claude.state === "stale" ? u.claude : undefined,
    ollama: o === undefined ? undefined : { ...o, checkedAt: nowMs },
    config: g, failover, nowMs,
  });
  const r = u.radius;
  if (r !== undefined && r.state !== "unconfigured") {
    const mode = g.on ? ` Failover: ${FAILOVER_LABEL[failover]}.` : ""; // the mode does nothing while the guard is off
    out.radius = radiusIsStale(r, nowMs)
      ? `Radius: no fresh reading (as of ${formatAsOf(nowMs, r.checkedAt)} ago), so agents do not switch to Radius.${mode}`
      : `Radius: ${usd2(r.used)} of ${usd2(r.allowance)} USD, resets ${formatUntil(r.periodEnd)}.${mode}`;
  }
  return out;
}
