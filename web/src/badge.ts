// The page side of the app icon badge (activity feed spec rev 2). Two per-device cursors in IndexedDB (cursors.ts): `badgeSeq` (what the app had seen when it was last open: the service
// worker counts pushes above it) and `feedSeq` (what the owner has seen in the feed). Opening the app clears the icon; the feed still shows what was new, hence two cursors.
// startBadgeSync loads the cursors, mirrors them in memory and keeps them current; the view calls onViewMount / onViewUnmount. Nothing is written until the owner has the app open.
import { cursorsOnHead, cursorsOnViewMount, idbCursorStore, type CursorStore, type Cursors } from "./cursors.ts";
import { activityNewest, cursorsReady, onActivityHead, onActivityReset, requestList, setFeedCursor } from "./activity.ts";

export interface BadgeEnv {
  store: CursorStore;
  visible(): boolean;
  /** called on load-like events: visibilitychange, focus, pageshow; returns the unlisten */
  listen(fn: () => void): () => void;
  setBadge(n: number): Promise<void> | void;
  clearBadge(): Promise<void> | void;
}

let mirror: Cursors = {};
let env: BadgeEnv | undefined;
let loaded = false;
let viewMounted = false;

/** Feature-detected and swallowed: clearAppBadge can reject (permission) or not exist (Android, Firefox). */
async function clear(e: BadgeEnv): Promise<void> {
  try { await e.clearBadge(); } catch { /* no badge API, or it refused: cosmetic */ }
}

// Every cursor write and the logout clear run through ONE promise chain, so a slow write issued before the logout can never land after the clear.
let chain: Promise<unknown> = Promise.resolve();
const enqueue = (f: () => Promise<unknown>): Promise<unknown> => (chain = chain.then(f).catch(() => {}));

function persist(e: BadgeEnv, next: Cursors): void {
  for (const k of ["badgeSeq", "feedSeq"] as const) {
    const v = next[k];
    if (v !== undefined && v !== mirror[k]) void enqueue(() => e.store.set(k, v));
  }
  mirror = next;
  setFeedCursor(next.feedSeq);
}

/** A head, a visibility change, a focus, a pageshow or the first load: apply the cursor rules and clear the icon when the app is visible. */
function apply(e: BadgeEnv): void {
  const newest = activityNewest.get();
  if (!loaded || newest === undefined) return;
  const visible = e.visible();
  let next = cursorsOnHead(mirror, newest, visible);
  if (viewMounted && visible && next.feedSeq !== newest) next = { ...next, feedSeq: newest, badgeSeq: Math.max(next.badgeSeq ?? 0, newest) }; // the open view has seen everything
  persist(e, next);
  if (visible) void clear(e);
}

export function startBadgeSync(e: BadgeEnv): () => void {
  env = e;
  loaded = false;
  mirror = {};
  viewMounted = false;
  let stopped = false;
  void (async () => {
    const [badgeSeq, feedSeq] = await Promise.all([e.store.get("badgeSeq").catch(() => undefined), e.store.get("feedSeq").catch(() => undefined)]);
    if (stopped) return;
    mirror = { ...(badgeSeq !== undefined ? { badgeSeq } : {}), ...(feedSeq !== undefined ? { feedSeq } : {}) };
    loaded = true;
    cursorsReady.set(true);
    setFeedCursor(mirror.feedSeq);
    apply(e);
  })();
  const unlisten = e.listen(() => { apply(e); if (viewMounted && e.visible()) requestList(); }); // a visible view re-lists (a push may have arrived while it was hidden)
  const unhead = onActivityHead(() => { apply(e); if (viewMounted && e.visible()) requestList(); });
  const unreset = onActivityReset(() => {
    void clear(e);
    void enqueue(() => e.store.clear());
    mirror = {};
    viewMounted = false;
    cursorsReady.set(true); // loaded stays true: a new login starts from "no cursor"
  });
  return () => { stopped = true; unlisten(); unhead(); unreset(); if (env === e) { env = undefined; loaded = false; viewMounted = false; cursorsReady.set(false); } };
}

/** The login screen: nothing of the previous login may stay on this device's icon or in its cursors (the Shell, which does this on a logout, is not mounted there). Best effort, never throws. */
export async function clearBadgeQuiet(e: BadgeEnv = realBadgeEnv): Promise<void> {
  await clear(e);
  await enqueue(() => e.store.clear());
}

/**
 * The view opened: `seenUpTo` = the feed cursor as it was before this visit (restart-adjusted; a missing cursor counts as newest: nothing is new), and feedSeq / badgeSeq move to
 * newest AT ONCE (iOS may kill the page with the view open). undefined until the cursors are loaded AND the first head has arrived: the view calls it again on that head.
 */
export function onViewMount(): { seenUpTo: number } | undefined {
  const newest = activityNewest.get();
  if (env === undefined || !loaded || newest === undefined) return undefined;
  const r = cursorsOnViewMount(mirror, newest);
  viewMounted = true;
  persist(env, r.next);
  return { seenUpTo: r.seenUpTo };
}
export function onViewUnmount(): void { viewMounted = false; }
/** While the view is mounted and visible every head moves feedSeq to newest again (apply does it); exported for the view's own re-check. */
export function onViewHead(): void { if (env !== undefined) apply(env); }

/** The real browser: IndexedDB, document visibility, the Badging API when it exists. */
export const realBadgeEnv: BadgeEnv = {
  store: idbCursorStore(typeof indexedDB === "undefined" ? undefined : indexedDB),
  visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
  listen(fn) {
    const onVis = () => { if (document.visibilityState === "visible") fn(); };
    document.addEventListener("visibilitychange", onVis);
    addEventListener("focus", fn);
    addEventListener("pageshow", fn);
    return () => { document.removeEventListener("visibilitychange", onVis); removeEventListener("focus", fn); removeEventListener("pageshow", fn); };
  },
  setBadge: (n) => (navigator as Navigator & { setAppBadge?(n: number): Promise<void> }).setAppBadge?.(n),
  clearBadge: () => {
    const nav = navigator as Navigator & { clearAppBadge?(): Promise<void>; setAppBadge?(n: number): Promise<void> };
    return nav.clearAppBadge ? nav.clearAppBadge() : nav.setAppBadge?.(0);
  },
};
