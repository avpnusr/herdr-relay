// Client side of the activity alerts (spec rev 2, trimmed by lc54 when the feed screen went): the newest seq the server announced (`activity.head`), which feeds the app icon badge (badge.ts),
// and the logout reset. The messages arrive through activityHooks (store.ts), like every other module that imports store.ts. There is no list, no unread count and no clear any more.
import { activityHooks, signal, type Signal } from "./store.ts";

export const activityNewest: Signal<number | undefined> = signal<number | undefined>(undefined); // the last head; undefined until the first one
export const cursorsReady: Signal<boolean> = signal(false); // badge.ts has loaded the stored cursors

const headListeners = new Set<() => void>();
const resetListeners = new Set<() => void>();
/** Called after every head (the badge glue). Returns the unsubscribe. */
export function onActivityHead(fn: () => void): () => void { headListeners.add(fn); return () => { headListeners.delete(fn); }; }
/** Called on logout. */
export function onActivityReset(fn: () => void): () => void { resetListeners.add(fn); return () => { resetListeners.delete(fn); }; }

activityHooks.head = (newest) => {
  activityNewest.set(newest);
  for (const fn of [...headListeners]) fn();
};
activityHooks.reset = () => {
  activityNewest.set(undefined);
  for (const fn of [...resetListeners]) fn();
};
