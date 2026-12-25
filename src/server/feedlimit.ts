// [lc98-x8 V8/r12-7] one server-wide cap of 2 parallel feed scans, shared by team.messages and work reads.
export const FEED_MAX_CONCURRENT = 2;
const feedReads = new WeakMap<object, number>();
export function tryFeedSlot(hub: object): (() => void) | undefined {
  const n = feedReads.get(hub) ?? 0;
  if (n >= FEED_MAX_CONCURRENT) return undefined;
  feedReads.set(hub, n + 1);
  return () => { feedReads.set(hub, Math.max(0, (feedReads.get(hub) ?? 1) - 1)); };
}
