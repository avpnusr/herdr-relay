// Stable rows [lc67 E4a]: the order and the set of a short list hold still while `hold` is true (pointer or focus inside the panel, drawer or chat open) and move at most once per 10 s otherwise (layoutstate.ts). The text of a shown row stays live: the caller looks rows up by id.
// The 1 s tick runs ONLY while changes wait and nothing holds them, and not in a hidden tab; it is cleared on unmount.
import { useEffect, useRef, useState } from "preact/hooks";
import { nowMs } from "../clock.ts";
import type { LayoutState } from "./layoutstate.ts";
import { shouldTick } from "./layoutview.ts";
import { nextRows } from "./stablerows.ts";

const TICK_MS = 1000;

export function useStableRows(ids: readonly string[], hold: boolean): { order: readonly string[]; pending: number } {
  const state = useRef<LayoutState | undefined>(undefined);
  const [, setTick] = useState(0);
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.hidden);
  // In the render on purpose (as useStableLayout): the first paint is already right; the same inputs give the same state.
  const r = nextRows(state.current, ids, { frozen: hold, now: nowMs() });
  state.current = r.state;
  useEffect(() => { // a hidden tab does not tick; coming back re-runs the step
    const on = (): void => setHidden(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  const ticking = shouldTick(r.pending, hold, hidden);
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(id);
  }, [ticking]);
  return { order: r.order, pending: r.pending };
}
