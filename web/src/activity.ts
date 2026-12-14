// Client side of the activity feed (spec rev 2): the newest seq the server announced (`activity.head`), the last list it answered (`activity`), the unread count against this device's feed
// cursor, and the list requests. The cursors and the app icon badge are badge.ts. The messages arrive through activityHooks (store.ts), like every other module that imports store.ts.
import { ACTIVITY_MAX, unreadCount, type ActivityEvent } from "../../src/shared/activity.ts";
import type { ErrorCode } from "../../src/shared/protocol.ts";
import { activityHooks, send, signal, type Signal } from "./store.ts";

export const activityNewest: Signal<number | undefined> = signal<number | undefined>(undefined); // the last head; undefined until the first one
export const activityEvents: Signal<readonly ActivityEvent[]> = signal<readonly ActivityEvent[]>([]); // the last list, ascending
export const activityLoaded: Signal<boolean> = signal(false); // the first `activity` answer has arrived (the view shows "Loading" before)
export const feedCursor: Signal<number | undefined> = signal<number | undefined>(undefined); // the in-memory mirror of the stored feedSeq (badge.ts keeps it)
export const feedUnread: Signal<number> = signal(0); // unreadCount(newest, feedSeq); 0 while either is unknown
export const cursorsReady: Signal<boolean> = signal(false); // badge.ts has loaded the stored cursors

const recompute = (): void => {
  const n = activityNewest.get();
  feedUnread.set(n === undefined || feedCursor.get() === undefined ? 0 : unreadCount(n, feedCursor.get()));
};
/** badge.ts: the feed cursor changed. */
export function setFeedCursor(n: number | undefined): void { feedCursor.set(n); recompute(); }

const headListeners = new Set<() => void>();
const resetListeners = new Set<() => void>();
/** Called after every head (the badge glue). Returns the unsubscribe. */
export function onActivityHead(fn: () => void): () => void { headListeners.add(fn); return () => { headListeners.delete(fn); }; }
/** Called on logout. */
export function onActivityReset(fn: () => void): () => void { resetListeners.add(fn); return () => { resetListeners.delete(fn); }; }

// --- list requests: ONE in flight, at most one queued, ONE retry after a second on `limit` (the server answers 4 per second per connection) ---
const LIST_SAFETY_MS = 5000; // an answer that never comes (a dropped socket) must not block the next request for ever
const RETRY_MS = 1000;
let inFlight = false;
let queued = false;
let retried = false;
let safety: ReturnType<typeof setTimeout> | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

function sendList(): boolean {
  if (!send({ t: "activity.list" })) return false;
  inFlight = true;
  clearTimeout(safety);
  safety = setTimeout(() => { safety = undefined; settle(); }, LIST_SAFETY_MS);
  (safety as { unref?(): void }).unref?.();
  return true;
}
function settle(): void {
  inFlight = false;
  clearTimeout(safety);
  safety = undefined;
  if (queued) { queued = false; sendList(); }
}

/** Asks for the list. Coalesced: while one is in flight the next request waits (any number collapse into one). false = the socket is down and nothing was sent. */
export function requestList(): boolean {
  if (inFlight) { queued = true; return true; }
  return sendList();
}

/** The one write of the feed (lc48): empties the log on the server. The answer is a head of 0 for every device. false = the socket is down and nothing was sent. */
export function clearActivity(): boolean { return send({ t: "activity.clear" }); }

// A failed clear (`error` ref "activity.clear") never reaches activityHooks.error (store.ts routes only ref "activity" here): the list bookkeeping is untouched and the page banner says the request failed.
activityHooks.head = (newest) => {
  activityNewest.set(newest);
  if (newest === 0) activityEvents.set([]); // the log was cleared (or is empty): an open view shows its empty text at once; the unread count is 0 by the restart rule
  recompute();
  for (const fn of [...headListeners]) fn();
};
activityHooks.list = (events, newest) => {
  activityEvents.set(events.length > ACTIVITY_MAX ? events.slice(-ACTIVITY_MAX) : events);
  activityLoaded.set(true);
  retried = false;
  if (activityNewest.get() === undefined || newest > activityNewest.get()!) { activityNewest.set(newest); recompute(); }
  settle();
};
activityHooks.error = (code: ErrorCode) => {
  const wasLimit = code === "limit";
  inFlight = false;
  clearTimeout(safety);
  safety = undefined;
  if (wasLimit && !retried) { // one retry after a second; the queued request rides along
    retried = true;
    queued = false;
    clearTimeout(retry);
    retry = setTimeout(() => { retry = undefined; requestList(); }, RETRY_MS);
    (retry as { unref?(): void }).unref?.();
    return;
  }
  if (queued) { queued = false; sendList(); }
};
activityHooks.down = () => { // the socket dropped: an answer to the list in flight cannot arrive, so the next request (after the reconnect) must not wait for the safety net
  inFlight = false; queued = false; retried = false;
  clearTimeout(safety); clearTimeout(retry); safety = undefined; retry = undefined;
};
activityHooks.reset = () => {
  inFlight = false; queued = false; retried = false;
  clearTimeout(safety); clearTimeout(retry); safety = undefined; retry = undefined;
  activityNewest.set(undefined);
  activityEvents.set([]);
  activityLoaded.set(false);
  feedCursor.set(undefined);
  feedUnread.set(0);
  for (const fn of [...resetListeners]) fn();
};
