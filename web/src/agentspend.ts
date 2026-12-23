// Spending by agent [lc85 e1]: pi's own cost estimate of every work stretch in a timeline answer, summed per lane. Pure.
// The window edges differ from the Today total's scan, so the two are never added or reconciled.
import type { TimelineAnswer } from "../../src/shared/timeline.ts";
import { laneKey } from "./timelinefeed.ts";
import { usd2 } from "./usageformat.ts";

export interface SpendRow { key: string; group: string; role: string; plain?: true; usd: number }

/** undefined = nothing recorded; a cost that would round to $0.00 is not zero. */
export const spendText = (usd: number): string | undefined => (usd <= 0 ? undefined : usd < 0.005 ? "< $0.01" : `$${usd2(usd)}`);

export function agentSpend(a: TimelineAnswer): { rows: SpendRow[]; incomplete: boolean } {
  const rows = a.lanes.filter((l) => l.bars.length > 0).map((l) => ({ key: laneKey(l), group: l.group, role: l.role, ...(l.plain === true ? { plain: true as const } : {}), usd: l.bars.reduce((sum, b) => sum + b.usd, 0) }));
  return { rows: rows.sort((x, y) => y.usd - x.usd), incomplete: a.partial || a.reading };
}

export interface SplitRow { name: string; usd: number }

/** By provider and by model [lc89 §13]: the same money grouped two ways. bar.usd is the total; what the split does not name is unattributed, never scaled onto the named rows. */
export function spendSplit(a: TimelineAnswer): { providers: SplitRow[]; models: SplitRow[]; unattributed: number } {
  const providers = new Map<string, number>(), models = new Map<string, number>();
  let unattributed = 0;
  for (const l of a.lanes) for (const b of l.bars) {
    const split = b.split ?? [];
    let rest = b.usd;
    for (const s of split) {
      providers.set(s.provider, (providers.get(s.provider) ?? 0) + s.usd);
      models.set(s.model, (models.get(s.model) ?? 0) + s.usd);
      rest -= s.usd;
    }
    if (rest > 0.00005 * (split.length + 1)) unattributed += rest; // every amount arrives rounded to 4 decimals: less than that is not a remainder
  }
  const rows = (m: Map<string, number>): SplitRow[] => [...m].map(([name, usd]) => ({ name, usd })).sort((x, y) => y.usd - x.usd);
  return { providers: rows(providers), models: rows(models), unattributed };
}
