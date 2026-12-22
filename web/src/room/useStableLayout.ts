// The stable room layout [lc67 D7]: holds the order and the section membership of the cards back while the user is working with the grid, and says how many changes wait ("N updates").
// Frozen = the pointer or the focus is inside the zone (heading with the pill, chips, grid), or the drawer / a chat is open (`hold`). Not frozen: layoutstate.ts batches moves to one per 10 s. A new agent appears at once (layoutview.displayOrder).
import type { RefObject } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { nowMs } from "../clock.ts";
import { applyNow as applyLayout, stepLayout, type LayoutState } from "./layoutstate.ts";
import { bindInside } from "./inside.ts";
import { computeLayout, displayOrder, pillCount, shouldTick } from "./layoutview.ts";
import type { FilterKey } from "./roomlayout.ts";
import type { Card } from "./roomview.ts";

const TICK_MS = 1000;
const SETTLE_MS = 2000; // after the first paint or a session switch the data is still arriving (tree, queue, feed): those changes apply at once, they are not "updates"

export function useStableLayout({ cards, filter, scope, hold, zoneRef }: { cards: Card[]; filter: FilterKey; scope: string; hold: boolean; zoneRef: RefObject<HTMLElement | null> }): { now: Card[]; rest: Card[]; pending: number; applyNow: () => void } {
  const state = useRef<LayoutState | undefined>(undefined);
  const lastFilter = useRef(filter);
  const lastScope = useRef(scope);
  const settleUntil = useRef(nowMs() + SETTLE_MS);
  const inside = useRef(false);
  const [, setTick] = useState(0);
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.hidden);
  const computed = computeLayout(cards, filter);
  const computedRef = useRef(computed);
  computedRef.current = computed;
  // Run in the render on purpose: the first paint is already right. Safe to repeat: the same inputs give the same state (a pending change leaves the state alone, an applied one is then "same").
  let pending = 0;
  let frozen = false;
  const t = nowMs();
  if (lastScope.current !== scope) { lastScope.current = scope; settleUntil.current = t + SETTLE_MS; }
  if (state.current === undefined || lastFilter.current !== filter || t < settleUntil.current) { // a filter is the user's own move, and the first moments are not "changes": both apply at once
    state.current = applyLayout(state.current, computed, t);
    lastFilter.current = filter;
  } else {
    frozen = inside.current || hold;
    const s = stepLayout(state.current, computed, { frozen, now: t });
    state.current = s.state;
    pending = s.pending;
  }
  const apply = useCallback(() => {
    state.current = applyLayout(state.current, computedRef.current, nowMs());
    setTick((n) => n + 1);
  }, []);
  useEffect(() => { // pointer or focus inside the zone freezes it; leaving re-runs the step
    const el = zoneRef.current;
    if (el === null || el === undefined) return;
    return bindInside(el, (v) => {
      if (inside.current === v) return;
      inside.current = v;
      setTick((n) => n + 1); // leaving lets a held change land; entering shows the freeze (and its pill) at once
    });
  }, [zoneRef]);
  useEffect(() => { // a hidden tab does not tick; coming back re-runs the step
    const on = (): void => setHidden(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  const ticking = shouldTick(pending, frozen, hidden);
  useEffect(() => { // the 1 s tick runs ONLY while a change waits for the 10 s batch to land (not while frozen, not in a hidden tab)
    if (!ticking) return;
    const id = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(id);
  }, [ticking]);
  // a card that changes section is a new element and the button the keyboard stood on is gone: focus its new self [lc77]
  const at = typeof document === "undefined" ? null : document.activeElement;
  const focused = at !== null && zoneRef.current?.contains(at) ? at.getAttribute("data-testid") : null;
  useLayoutEffect(() => {
    if (focused !== null && document.activeElement === document.body) zoneRef.current?.querySelector<HTMLElement>(`[data-testid="${focused}"]`)?.focus({ preventScroll: true });
  });
  const shown = displayOrder(state.current.shown, computed.cards);
  return { now: shown.now, rest: shown.rest, pending: pillCount(pending, frozen), applyNow: apply };
}
