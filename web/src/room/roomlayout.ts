// lc67 d6a: pure room layout grouping, counts, filters and mode (no DOM/timers).
import type { Card } from "./roomview.ts";

export type Group = "needs" | "working" | "waiting" | "finished" | "idle";
export const NOW_GROUPS = ["needs", "working", "waiting"] as const;
export const REST_GROUPS = ["finished", "idle"] as const;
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

/** Expanded "Working now" cards in group order (needs, working, waiting). */
export function nowCards(cards: readonly Card[]): Card[] {
  const g = groupsOf(cards);
  return [...g.needs, ...g.working, ...g.waiting];
}

/** Compact "rest" cards in group order (finished, idle). */
export function restCards(cards: readonly Card[]): Card[] {
  const g = groupsOf(cards);
  return [...g.finished, ...g.idle];
}

/** Counts per filter key; all = cards.length = sum of the five buckets (unknown bucket counts as idle). */
export function countsOf(cards: readonly Card[]): Record<FilterKey, number> {
  const list = listOf(cards);
  const g = groupsOf(list);
  return {
    all: list.length,
    working: g.working.length,
    needs: g.needs.length,
    waiting: g.waiting.length,
    finished: g.finished.length,
    idle: g.idle.length,
  };
}

/** Cards under a filter key; "all" returns a fresh copy (input never mutated). */
export function filterCards(cards: readonly Card[], key: FilterKey): Card[] {
  const list = listOf(cards);
  if (key === "all") return [...list];
  const g = groupsOf(list);
  return key in g ? [...g[key]] : [];
}

/** Filter chips in fixed order: waiting inserted after needs only when there are waiting cards. */
export function visibleFilters(counts: Record<FilterKey, number>): FilterKey[] {
  const base: FilterKey[] = ["all", "working", "needs"];
  if (counts !== null && typeof counts === "object" && counts.waiting > 0) base.push("waiting");
  base.push("finished", "idle");
  return base;
}

/** Active when any expanded (needs/working/waiting) card exists; calm otherwise. */
export function mode(cards: readonly Card[]): "active" | "calm" {
  return nowCards(cards).length > 0 ? "active" : "calm";
}
