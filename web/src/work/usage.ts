// What an assignment cost, from pi's own estimate on the timeline bars (design 4.5) [lc98-f8 R100]: pure. A bar counts only when exactly one assignment can
// have caused it; everything else is left out, so every figure is "at least".
import type { TimelineLane } from "../../../src/shared/timeline.ts";
import type { WorkAssignmentView, WorkJournalEvent } from "../../../src/shared/workproto.ts";
import { reworkRoots } from "./activitylogic.ts";
import { matchBar, spansOf } from "./barmatch.ts";
import type { UsageView } from "./types.ts";

export interface UsageInput {
  session: string;
  /** The assignments asked about, and every one the server lists: an open one blocks its agent even when its start is not loaded. */
  rows: readonly WorkAssignmentView[]; all: readonly WorkAssignmentView[];
  events: readonly WorkJournalEvent[];
  /** The journal answer was cut: what is older than its oldest event is not known. */
  more: boolean;
  lanes: readonly TimelineLane[];
  /** Role key by the name of a member; the lead is not among them: the lead's own cost is nobody's. */
  keys: ReadonlyMap<string, string>;
  now: number;
}

/** `rows` by assignment id: null = not attributable. `total`: over all of them. */
export function usageOf(o: UsageInput): { rows: ReadonlyMap<string, UsageView | null>; total: UsageView | null } {
  // one chain: an assignment, what replaced it and its reworks
  const up = new Map<string, string>();
  const find = (id: string): string => { const p = up.get(id); return p === undefined ? id : find(p); };
  const link = (a: string, b: string): void => { const x = find(a), y = find(b); if (x !== y) up.set(x, y); };
  for (const e of o.events) if (e.assignment !== undefined && e.replaces !== undefined) link(e.assignment, e.replaces);
  for (const [rework, reviewed] of reworkRoots(o.events)) link(rework, reviewed);
  const rowOf = new Map(o.rows.flatMap((r) => [r.id, ...r.parts.map((p) => p.id)].map((id) => [find(id), r.id] as const)));

  const queued = new Set(o.all.flatMap((r) => r.parts.filter((p) => p.state === "queued").map((p) => p.id)));
  const spans = spansOf(o.events, queued);
  const known = new Set(spans.map((s) => s.id));
  for (const r of o.all) for (const p of r.parts) {
    if (p.state !== "done" && p.state !== "cancelled" && p.state !== "queued" && !known.has(p.id)) spans.push({ id: p.id, worker: p.member.name, from: 0, headless: true });
  }
  const handedIn = new Map<string, number>(); // the work ends with the hand-in, not with the approval
  for (const e of o.events) if (e.kind === "handed_in" && e.assignment !== undefined) handedIn.set(e.assignment, Math.min(e.ts, handedIn.get(e.assignment) ?? e.ts));
  const from = o.more ? Math.min(...o.events.map((e) => e.ts)) : 0;

  const sums = new Map<string, number>();
  const nameOf = new Map([...o.keys].map(([name, key]) => [key, name]));
  for (const lane of o.lanes) {
    const name = lane.group === o.session && lane.plain !== true && lane.role !== "lead" ? nameOf.get(lane.role) : undefined;
    if (name === undefined) continue;
    for (const b of lane.bars) {
      const m = b.s < from ? "none" : matchBar(spans, name, b, o.now);
      if (typeof m === "string" || b.s > (handedIn.get(m.id) ?? Infinity)) continue;
      const row = rowOf.get(find(m.id));
      if (row !== undefined) sums.set(row, (sums.get(row) ?? 0) + b.usd);
    }
  }
  const rows = new Map(o.rows.map((r) => [r.id, sums.has(r.id) ? { atLeast: sums.get(r.id)! } : null] as const));
  const total = sums.size === 0 ? null : { atLeast: [...sums.values()].reduce((a, b) => a + b, 0), from: sums.size, of: o.rows.length };
  return { rows, total };
}
