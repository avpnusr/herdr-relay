// The quota guard switch (quota guard spec): a server setting (`quotaGuard`, {on, percent}) every device shares. The pending helper does the send / confirm / revert dance; this
// module names it and computes the summary lines with the SAME `pauseSummary` the server side uses. Its status line is its own, never the palette's.
import { DEFAULT_QUOTA_GUARD, formatUntil, pauseSummary, type Failover, type QuotaGuard } from "../../src/shared/quotaguard.ts";
import { toOllamaFile, type Usage } from "../../src/shared/usage.ts";
import { UNKNOWN_USAGE, usage } from "./store.ts";
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import type { Signal } from "./store.ts";
import { FAILOVER_LABEL, formatAsOf, radiusIsStale, usd2 } from "./usageformat.ts";

export { FAILOVER_LABEL }; // the settings chips; the usage popover says the same words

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

export const quotaFailover: Signal<Failover> = failoverPending.value;
export const quotaFailoverStatus: Signal<PendingStatus> = failoverPending.status;

let failoverPicked = false;
/** The owner picked a failover mode: saves exactly `quotaFailover`, nothing else. */
export function setQuotaFailover(mode: Failover): void { failoverPicked = true; failoverPending.save(mode); }
/**
 * [lc130-u3b] A new install starts with provider switching off; a stored choice and one made in this page stay.
 * [lc130-u3e] Also an install that already uses Radius keeps it (an unfinished first run from before). "return" is the built-in value,
 * so without a usage reading nothing is known and nothing is switched off.
 */
export function switchingGoesOff(u: Usage, failover: Failover): boolean {
  return !failoverPicked && failover === "return" && u !== UNKNOWN_USAGE && u.radiusPoll === undefined && (u.radius === undefined || u.radius.state === "unconfigured");
}
export function failoverOffForNewInstall(): void { if (switchingGoesOff(usage.get(), failoverPending.value.get())) failoverPending.save("off"); }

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
