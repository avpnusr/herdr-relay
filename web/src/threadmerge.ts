// lc74: merge a new thread window into the held entries, keeping the part already on screen when the window overlaps it.
import type { ThreadEntry } from "../../src/shared/teamfeed.ts";

export const THREAD_HELD_MAX = 600;

const same = (a: readonly ThreadEntry[], b: readonly ThreadEntry[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return false;
  return true;
};

/** Smallest i < held.length with held.slice(i) equal to the first held.length - i items of win; then held.slice(0, i) + win. */
export function mergeWindow(held: readonly ThreadEntry[], win: readonly ThreadEntry[]): { entries: ThreadEntry[]; replaced: boolean } {
  if (held.length > 0) {
    for (let i = 0; i < held.length; i++) {
      const tail = held.slice(i);
      if (tail.length <= win.length && same(tail, win.slice(0, tail.length))) {
        return { entries: [...held.slice(0, i), ...win].slice(-THREAD_HELD_MAX), replaced: false };
      }
    }
  }
  return { entries: [...win].slice(-THREAD_HELD_MAX), replaced: held.length > 0 };
}
