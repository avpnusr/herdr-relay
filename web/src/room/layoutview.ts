// The pure half of the stable room layout [lc67 D7]: what the layout machine (layoutstate.ts) tracks, how its answer becomes the two sections, the card memo test, the chip words. No DOM, no timers.
// The machine tracks SECTION-TAGGED ids ("n:" working now, "r:" everyone else): which section a card sits in and in what order is what is held back; the card's CONTENT is always the live card.
import { countsOf, filterCards, mode, nowCards, restCards, visibleFilters, type FilterKey } from "./roomlayout.ts";
import type { Card } from "./roomview.ts";

export type Section = "now" | "rest";
export const FILTER_LABEL: Record<FilterKey, string> = { all: "All", working: "Working", needs: "Needs me", waiting: "Waiting", finished: "Finished", idle: "Available" };

export const layoutId = (s: Section, paneId: string): string => `${s === "now" ? "n" : "r"}:${paneId}`;

/** What the layout machine is fed: the tagged ids of the filtered cards (now group first), the mode of the WHOLE team, and the filtered cards themselves. */
export function computeLayout(cards: readonly Card[], filter: FilterKey): { ids: string[]; mode: "active" | "calm"; cards: Card[] } {
  const f = filterCards(cards, filter);
  return { ids: [...nowCards(f).map((c) => layoutId("now", c.paneId)), ...restCards(f).map((c) => layoutId("rest", c.paneId))], mode: mode(cards), cards: f };
}

/** A filter whose chip is gone (Waiting at zero) is All: the grid never goes empty behind a chip nobody can see. */
export const effectiveFilter = (key: FilterKey, cards: readonly Card[]): FilterKey => (visibleFilters(countsOf(cards)).includes(key) ? key : "all");

/** The two sections as shown: shown ids first (a card that is gone is skipped, one card is shown once), then cards that are not shown yet at the END of their live section. */
export function displayOrder(shown: readonly string[], cards: readonly Card[]): { now: Card[]; rest: Card[] } {
  const byId = new Map<string, Card>();
  for (const c of cards) if (!byId.has(c.paneId)) byId.set(c.paneId, c);
  const out = { now: [] as Card[], rest: [] as Card[] };
  const seen = new Set<string>();
  for (const id of shown) {
    const section = id.startsWith("n:") ? "now" : id.startsWith("r:") ? "rest" : undefined;
    const card = section === undefined ? undefined : byId.get(id.slice(2));
    if (section === undefined || card === undefined || seen.has(card.paneId)) continue;
    seen.add(card.paneId);
    out[section].push(card);
  }
  for (const c of byId.values()) if (!seen.has(c.paneId)) out[nowCards([c]).length > 0 ? "now" : "rest"].push(c);
  return out;
}

interface CardPropsLike { card: unknown; now: number; compact: boolean; running: boolean; leadName: string; brief?: unknown; activity?: unknown; onOpen?: unknown; onMessage?: unknown }
const key = (v: unknown): string => JSON.stringify(v) ?? "";
/** The memo test of a roster card: the text depends on the card, the brief, the activity, the clock and the flags, so those are compared by CONTENT (the page rebuilds the objects every tick); callbacks by identity. */
export const sameCardProps = (a: CardPropsLike, b: CardPropsLike): boolean =>
  a.now === b.now && a.compact === b.compact && a.running === b.running && a.leadName === b.leadName && a.onOpen === b.onOpen && a.onMessage === b.onMessage
  && key(a.card) === key(b.card) && key(a.brief) === key(b.brief) && key(a.activity) === key(b.activity);

/** The 1 s tick only helps a change that can land: something waits, nothing freezes it (an unfreeze re-renders by itself), the tab is visible [lc67 FX4 N3]. */
export const shouldTick = (pending: number, frozen: boolean, hidden: boolean): boolean => pending > 0 && !frozen && !hidden;
/** The "N updates" pill counts what a FREEZE holds back; the changes of the 10 s batch window land by themselves and are no "updates" [lc67 FX4 N2]. */
export const pillCount = (pending: number, frozen: boolean): number => (frozen ? pending : 0);
