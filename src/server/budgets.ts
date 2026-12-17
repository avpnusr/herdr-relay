// [lc55 T2] the PURE evaluator: spend + budgets + month + previous pauses + notified ->
// the new pause set, the per-row states and the events to deliver. No fs, no clock, no
// mutation of its input; failures (hostile limits) skip the row like a missing entry.
import { WARN_FRACTION, type BudgetRowState, type Budgets, type Notified } from "../shared/budgets.ts";

export interface BudgetEvent { kind: "warn" | "reached"; session: string; limit: number }
export interface Decision { paused: string[]; states: Map<string, BudgetRowState>; events: BudgetEvent[] }

export function decide(i: {
  spend: ReadonlyMap<string, number>;
  budgets: Budgets;
  month: string;
  prevPaused: ReadonlySet<string>;
  complete: boolean;
  notified: Notified;
}): Decision {
  try {
    const paused: string[] = [];
    const states = new Map<string, BudgetRowState>();
    const events: BudgetEvent[] = [];
    for (const [name, row] of Object.entries(i.budgets.sessions)) {
      const L = row?.limit; // a non-finite limit is skipped like a missing entry
      if (typeof L !== "number" || !Number.isFinite(L)) continue;
      const S = i.spend.get(name) ?? 0;
      const notified = i.notified[name];
      // a notified entry of ANOTHER month counts as not notified
      const still = notified !== undefined && notified.month === i.month ? notified : undefined;
      let state: BudgetRowState;
      if (row.until === i.month) {
        state = "continued"; // the owner extended this budget through the current month
      } else if (S >= L) {
        state = "paused";
        paused.push(name);
        if (still?.reached !== true) events.push({ kind: "reached", session: name, limit: L }); // rule 2 only emits reached: it suppresses warn
      } else if (i.prevPaused.has(name) && !i.complete) {
        state = "paused"; // a partial snapshot may not lift a pause; it also sends no event
        paused.push(name);
      } else if (S >= WARN_FRACTION * L) {
        state = "warn";
        if (still?.warn !== true) events.push({ kind: "warn", session: name, limit: L });
      } else {
        state = "ok";
      }
      states.set(name, state);
    }
    paused.sort();
    events.sort((a, b) => (a.session < b.session ? -1 : a.session > b.session ? 1 : a.kind === "reached" ? -1 : b.kind === "reached" ? 1 : 0)); // by session, reached first
    return { paused, states, events };
  } catch {
    return { paused: [], states: new Map(), events: [] }; // never throws: hostile input degrades to "nothing to do"
  }
}
