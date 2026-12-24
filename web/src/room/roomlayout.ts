// lc67 d6a: pure room layout grouping, counts, filters and mode (no DOM/timers).
import type { Card } from "./roomview.ts";

export type Group = "needs" | "working" | "waiting" | "finished" | "idle";
export const NOW_GROUPS = ["working"] as const;
export const REST_GROUPS = ["needs", "waiting", "finished", "idle"] as const;
export type FilterKey = "all" | "working" | "needs" | "waiting" | "finished" | "idle";

const GROUPS: readonly Group[] = ["needs", "working", "waiting", "finished", "idle"];
const listOf = (cards: readonly Card[]): readonly Card[] => (Array.isArray(cards) ? cards : []);

/** Group cards by their truth-table bucket, keeping input order inside each group; unknown/missing -> idle. */
export function groupsOf(cards: readonly Card[]): Record<Group, Card[]> {
  const out: Record<Group, Card[]> = { needs: [], working: [], waiting: [], finished: [], idle: [] };
  for (const c of listOf(cards)) {
    const bucket = (c as Card | null | undefined)?.cs?.bucket;
    const g: Group = bucket === "needs" || bucket === "working" || bucket === "waiting" || bucket === "finished" || bucket === "idle"
      ? bucket : "idle";
    out[g].push(c);
  }
  return out;
}

/** Expanded "Working now" cards: the working agents only [lc90]; what needs the owner is the banner's. */
export function nowCards(cards: readonly Card[]): Card[] {
  return groupsOf(cards).working;
}

/** Roster tiles in group order (needs, waiting, finished, idle). */
export function restCards(cards: readonly Card[]): Card[] {
  const g = groupsOf(cards);
  return REST_GROUPS.flatMap((k) => g[k]);
}

// The filter "Available" holds only agents whose word is that [lc94]: unknown and assigned-not-started ones are under All.
const available = (c: Card): boolean => c.cs.variant !== "unknown" && c.cs.assigned !== true;

/** Counts per filter key; all = cards.length (the idle count leaves out unknown and assigned agents). */
export function countsOf(cards: readonly Card[]): Record<FilterKey, number> {
  const list = listOf(cards);
  const g = groupsOf(list);
  return {
    all: list.length,
    working: g.working.length,
    needs: g.needs.length,
    waiting: g.waiting.length,
    finished: g.finished.length,
    idle: g.idle.filter(available).length,
  };
}

/** Cards under a filter key; "all" returns a fresh copy (input never mutated). */
export function filterCards(cards: readonly Card[], key: FilterKey): Card[] {
  const list = listOf(cards);
  if (key === "all") return [...list];
  const g = groupsOf(list);
  return key === "idle" ? g.idle.filter(available) : key in g ? [...g[key]] : [];
}

/** Filter chips in fixed order: waiting inserted after needs only when there are waiting cards. */
export function visibleFilters(counts: Record<FilterKey, number>): FilterKey[] {
  const base: FilterKey[] = ["all", "working", "needs"];
  if (counts !== null && typeof counts === "object" && counts.waiting > 0) base.push("waiting");
  base.push("finished", "idle");
  return base;
}

/** Active when any card needs, works or waits; calm otherwise. */
export function mode(cards: readonly Card[]): "active" | "calm" {
  const g = groupsOf(cards);
  return g.needs.length + g.working.length + g.waiting.length > 0 ? "active" : "calm";
}
