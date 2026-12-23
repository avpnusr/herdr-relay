// lc89 §13: the daily or weekly spending trend from the timeline answer the Usage page already has. A work stretch counts on the day it STARTED (local time); weeks start on Monday. Pure.
import type { TimelineAnswer } from "../../src/shared/timeline.ts";
import { spendText } from "./agentspend.ts";

export type TrendUnit = "day" | "week";
export interface TrendRow { key: number; label: string; usd: number; /** only partly inside the window, or still running */ part: boolean }

function startOf(ts: number, unit: TrendUnit): Date {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  if (unit === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
const next = (d: Date, unit: TrendUnit): Date => { const n = new Date(d); n.setDate(n.getDate() + (unit === "week" ? 7 : 1)); return n; }; // by calendar, not by hours: daylight saving

export function spendTrend(a: TimelineAnswer, unit: TrendUnit): TrendRow[] {
  const sums = new Map<number, number>();
  let first = a.from;
  for (const l of a.lanes) for (const b of l.bars) {
    first = Math.min(first, b.s);
    const k = startOf(b.s, unit).getTime();
    sums.set(k, (sums.get(k) ?? 0) + b.usd);
  }
  const out: TrendRow[] = [];
  // shortcut: 70 buckets at most; the server answers 31 days, a stretch that began long before is the only way past it
  for (let d = startOf(first, unit); d.getTime() <= a.to && out.length < 70; d = next(d, unit)) {
    const text = `${d.getDate()} ${d.toDateString().slice(4, 7)}`;
    out.push({ key: d.getTime(), label: unit === "week" ? `Week of ${text}` : `${d.toDateString().slice(0, 3)} ${text}`, usd: sums.get(d.getTime()) ?? 0, part: d.getTime() < a.from || next(d, unit).getTime() > a.to });
  }
  return out;
}

export const trendValue = (usd: number, incomplete: boolean): string => spendText(usd) ?? (incomplete ? "—" : "no cost recorded");
