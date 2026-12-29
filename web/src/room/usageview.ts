// The pure usage rows of the Team Room strip [lc62 D1a]. Reads the VALUES of the existing stores (meters from `metersOf`, the budget answer, today's spend, the quota guard); creates no signal, starts no poller.
// Provider-neutral: a label is the meter's own title and window label, never a name written here. An unknown or unavailable reading gives no row (no invented number).
import type { BudgetAnswer } from "../../../src/shared/budgets.ts";
import type { Failover, QuotaGuard } from "../../../src/shared/quotaguard.ts";
import type { DayUsage } from "../../../src/shared/usageday.ts";
import type { Meter } from "../meters.ts";
import { clampPct, guardText, levelOf as usedLevel, resetFrom, usd2, type Level, unpricedText } from "../usageformat.ts";
import { isNum, list, rec } from "./loose.ts";

export type UsageLevel = Level;
export interface UsageRow { id: string; label: string; /** the meter's provider id (a mark in front of the name); none on the budget, today and switching rows */ provider?: string; percent?: number; level: UsageLevel; detail: string; resetsAt?: number }
export interface UsageView { rows: UsageRow[]; worst: UsageLevel; sentence?: string }

/** The room's thresholds are the app's (usageformat): < 80 ok, >= 80 warn, >= 95 crit; no number, NaN or a negative one is ok. */
export const levelOf = (percent: number | undefined): UsageLevel => (percent === undefined || !(percent > 0) ? "ok" : usedLevel(percent));

const RANK: Record<UsageLevel, number> = { ok: 0, warn: 1, crit: 2 };

function meterRows(meters: readonly Meter[] | undefined, now: number): UsageRow[] {
  const out: UsageRow[] = [];
  for (const raw of list(meters)) {
    const m = rec(raw);
    if (m === undefined || (m.state !== "ok" && m.state !== "stale") || typeof m.id !== "string" || typeof m.title !== "string") continue;
    for (const wr of list(m.windows)) {
      const w = rec(wr);
      if (w === undefined || typeof w.id !== "string" || typeof w.label !== "string" || !isNum(w.usedPercent)) continue;
      const p = clampPct(w.usedPercent);
      const known = w.reset === true;
      const reset = isNum(w.resetsAt) && !known ? resetFrom(now, w.resetsAt) : undefined;
      const parts = known ? ["Reset"] : [...(typeof w.text === "string" ? [w.text] : []), ...(reset !== undefined ? [reset.reset] : [])];
      if (parts.length === 0) parts.push(`${Math.round(p)}% used`);
      if (m.state === "stale") parts.push("older reading");
      out.push({
        id: `${m.id}:${w.id}`, provider: m.id, label: `${m.title} ${w.label}`, percent: known ? 0 : Math.round(p), level: known ? "ok" : levelOf(p), detail: parts.join(" · "),
        ...(reset !== undefined ? { resetsAt: reset.resetAtMs } : {}),
      });
    }
  }
  return out;
}

function budgetRow(budget: { a: BudgetAnswer } | undefined, session: string | undefined): UsageRow[] {
  const row = list(rec(rec(budget)?.a)?.rows).map(rec).find((r) => r !== undefined && r.session === session);
  if (row === undefined || row.container === true || !isNum(row.limit) || row.limit <= 0 || !isNum(row.spent)) return [];
  const p = clampPct((row.spent * 100) / row.limit);
  const counting = rec(budget?.a)?.reading === true ? " (still counting)" : "";
  // [lc130-u3c] a month with unpriced replies cannot call this session's missing cost $0.00
  const spent = row.spent === 0 && unpricedText(rec(budget?.a)?.unpricedReplies as number | undefined) !== undefined ? `No cost recorded · limit $${usd2(row.limit)}` : `$${usd2(row.spent)} of $${usd2(row.limit)}`;
  return [{ id: "budget", label: "Monthly budget", percent: Math.round(p), level: levelOf(p), detail: `${spent} this month${counting}` }];
}

const todayRow = (today: { day: DayUsage } | undefined): UsageRow[] => {
  const day = rec(rec(today)?.day);
  const detail = [isNum(day?.totalUsd) && day.totalUsd > 0 ? `$${usd2(day.totalUsd)}` : undefined, unpricedText(isNum(day?.unpricedReplies) ? day.unpricedReplies : undefined)].filter(Boolean).join(" · ");
  return detail === "" ? [] : [{ id: "today", label: "Spent today", level: "ok", detail }];
};

function switchRow(quota: { guard: QuotaGuard; failover: Failover } | undefined): UsageRow[] {
  const g = rec(rec(quota)?.guard);
  if (g === undefined || g.on !== true || !isNum(g.percent)) return [];
  return [{ id: "failover", label: "Provider switching", level: "ok", detail: guardText(g.percent, rec(quota)?.failover) }];
}

export function usageRows(a: {
  meters: readonly Meter[] | undefined;
  budget: { a: BudgetAnswer; at: number } | undefined; session?: string; // the session whose monthly limit is shown (none: no spend row)
  quota: { guard: QuotaGuard; failover: Failover } | undefined;
  today: { day: DayUsage; at: number } | undefined;
  now: number;
}): UsageView {
  const rows = [...meterRows(a.meters, a.now), ...budgetRow(a.budget, a.session), ...todayRow(a.today), ...switchRow(a.quota)];
  const worstRow = rows.reduce<UsageRow | undefined>((w, r) => (w === undefined || RANK[r.level] > RANK[w.level] ? r : w), undefined);
  const worst = worstRow?.level ?? "ok";
  if (worstRow === undefined || worst === "ok") return { rows, worst };
  const n = worstRow.percent ?? 0;
  return { rows, worst, sentence: worst === "crit" ? `${worstRow.label} is almost used up (${n} percent).` : `${worstRow.label} is at ${n} percent.` };
}
