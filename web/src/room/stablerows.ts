// The pure glue of the stable rows [lc67 E4a]: layoutstate.ts (10 s batches, frozen) over plain row ids, and the displayed order. No DOM, no timers.
import { stepLayout, type LayoutState } from "./layoutstate.ts";

const idsOf = (ids: readonly string[]): string[] => (Array.isArray(ids) ? ids.filter((i): i is string => typeof i === "string") : []);

/** Shown ids first (a row that is gone is skipped, a row once), then the live ids that are not shown yet, at the END: appending is not a reorder, so a new row appears at once. The caller looks the row TEXT up by id, so it is always live. */
export function rowOrder(shown: readonly string[], live: readonly string[]): string[] {
  const have = new Set(idsOf(live));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of [...idsOf(shown), ...have]) {
    if (!have.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function nextRows(prev: LayoutState | undefined, ids: readonly string[], o: { frozen: boolean; now: number }): { state: LayoutState; order: string[]; pending: number } {
  const live = idsOf(ids);
  const s = stepLayout(prev, { ids: [...new Set(live)], mode: "active" }, o);
  return { state: s.state, order: rowOrder(s.state.shown, live), pending: s.pending };
}
