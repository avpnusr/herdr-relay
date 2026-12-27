// Which assignment a work period of the timeline belongs to (design 4.5) [lc98-f4]: pure. Agents are named, as the journal names them.
import type { WorkJournalEvent } from "../../../src/shared/workproto.ts";

/** `to` unset: still open. `headless`: the assignment record itself is not loaded, so it may have begun any time before. */
export interface Span { id: string; worker: string; from: number; to?: number; headless?: true }
/** "unknown": it may belong to an assignment whose start is not loaded. */
export type BarMatch = { id: string } | "several" | "none" | "unknown";

/** A span begins when the assignment was sent (design 4.5), else when it was recorded. `queued`: the ids that still wait, so they are no open work.
 *  A replacement (moved or assigned again) ends the old span; one that was never sent and never worked on leaves none. */
export function spansOf(events: readonly WorkJournalEvent[], queued: ReadonlySet<string> = new Set()): Span[] {
  const spans = new Map<string, Span>();
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const headed = new Set(sorted.flatMap((e) => (e.kind === "assigned" && e.assignment !== undefined ? [e.assignment] : [])));
  const sent = new Set(sorted.flatMap((e) => (e.sentAt !== undefined && e.assignment !== undefined ? [e.assignment] : [])));
  const worked = new Set<string>();
  for (const e of sorted) {
    if (e.assignment !== undefined && ["started", "handed_in", "completed", "verdict"].includes(e.kind)) worked.add(e.assignment);
    // the worker's own events of an assignment without its "assigned" line
    if (e.assignment !== undefined && !headed.has(e.assignment) && !spans.has(e.assignment) && ["started", "handed_in", "completed", "verdict", "cancelled", "closed"].includes(e.kind)) {
      const worker = e.kind === "closed" ? e.to : e.actor; // the owner's close: the actor is "You", `to` the role
      if (worker !== undefined) spans.set(e.assignment, { id: e.assignment, worker, from: 0, headless: true });
    }
    if (e.assignment === undefined) continue;
    if (e.kind === "assigned") {
      const old = e.replaces === undefined ? undefined : spans.get(e.replaces);
      if (old !== undefined) {
        if (!old.headless && !sent.has(old.id) && !worked.has(old.id)) spans.delete(old.id);
        else old.to ??= e.ts;
      }
      if (!spans.has(e.assignment) && !queued.has(e.assignment)) spans.set(e.assignment, { id: e.assignment, worker: e.to ?? e.actor, from: e.sentAt ?? e.ts });
    } else if (e.kind === "completed" || e.kind === "verdict" || e.kind === "cancelled" || e.kind === "closed") {
      const s = spans.get(e.assignment);
      if (s !== undefined && s.to === undefined) s.to = e.ts;
    }
  }
  return [...spans.values()];
}

export function matchBar(spans: readonly Span[], worker: string, bar: { s: number; e: number }, now: number): BarMatch {
  const open = spans.filter((x) => x.worker === worker && x.from <= bar.e && (x.to ?? now) >= bar.s);
  if (open.some((x) => x.headless === true)) return "unknown";
  if (open.length > 1) return "several";
  const one = open[0];
  if (one === undefined) return "none";
  return bar.s >= one.from ? { id: one.id } : "unknown"; // it ran into the assignment: not "without one"
}
