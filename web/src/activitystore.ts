// The recent activity of a session's panes [lc65 C1]: a bounded Map keyed by session, polled every 5 s by counted users while the page is visible (the same shape as feedstore.ts).
// Counts and a summary line only: memory, dropped on the last release and on logout. Nothing here ever reaches lastError or the page banner.
import type { ErrorCode } from "../../src/shared/protocol.ts";
import { isActivityItem, type ActivityItem } from "../../src/shared/teamactivity.ts";
import { containersStatus, isContainerSession } from "./containers.ts";
import { createPoller } from "./teampoll.ts";
import { teamActivityHooks, send, signal, trees } from "./store.ts";

/** `items` is undefined while nothing is known (loading, no data, a refused or unreadable session); `loaded` = an answer (or the end of the wait) has been seen. */
export interface ActivityState { session: string; items: ReadonlyMap<string, ActivityItem> | undefined; loaded: boolean; version?: string }

export const ACTIVITIES_MAX = 2;
export const ACTIVITY_POLL_MS = 5000;
/** Always replaced by a NEW Map, never mutated in place. */
export const activities = signal<ReadonlyMap<string, ActivityState>>(new Map());

/** One pane's activity; undefined when the session or the pane is not known (reading it inside a component: subscribe to `activities` with useSignal). */
export const activityOf = (session: string, pane: string): ActivityItem | undefined => activities.get().get(session)?.items?.get(pane);

/** Sets one entry; a 3rd NEW session evicts the oldest inserted one (a re-set keeps its position). */
function put(e: ActivityState): void {
  const next = new Map(activities.get());
  next.set(e.session, e);
  if (next.size > ACTIVITIES_MAX) next.delete(next.keys().next().value as string);
  activities.set(next);
}
const empty = (session: string): ActivityState => ({ session, items: undefined, loaded: true });
const setEmpty = (session: string): void => { const c = activities.get().get(session); if (c === undefined || c.items !== undefined || !c.loaded) put(empty(session)); };

/** Asks for the activity. Only for a host session whose tree (and instance) is known: otherwise empty and nothing sent. */
function ask(session: string): boolean {
  const tree = trees.get().get(session);
  if (tree === undefined || tree.instance === "" || isContainerSession(containersStatus.get(), session)) { setEmpty(session); return false; }
  const cur = activities.get().get(session);
  if (cur === undefined) put({ session, items: undefined, loaded: false });
  const sent = send({ t: "team.activity", session, ...(cur?.version !== undefined ? { version: cur.version } : {}) });
  if (!sent && cur?.items === undefined) endWait(session);
  return sent;
}

const poller = createPoller({
  ms: ACTIVITY_POLL_MS,
  ask,
  wantsAsk: (s) => activities.get().get(s)?.items === undefined,
  clear: (s) => { if (activities.get().has(s)) { const next = new Map(activities.get()); next.delete(s); activities.set(next); } },
});

/** Counted users of one session's activity; the ONLY start site of the poller. */
export const holdActivity = (session: string): (() => void) => poller.hold(session);

/** Errors and a dropped connection only end a wait (not loaded -> loaded, still empty) of the given session (all when none given); they never clear data that is shown. */
function endWait(only?: string): void {
  const cur = activities.get();
  const next = new Map(cur);
  for (const [k, e] of cur) if (!e.loaded && (only === undefined || only === k)) next.set(k, { ...e, loaded: true });
  if ([...cur].some(([k, e]) => next.get(k) !== e)) activities.set(next);
}

teamActivityHooks.answer = (m) => {
  if (!poller.holds(m.session)) return; // a late frame for a session nobody holds
  poller.settle(m.session);
  const cur = activities.get().get(m.session);
  const raw = m as unknown as { same?: unknown; items?: unknown; version?: unknown };
  const version = raw.version;
  if (typeof version !== "string" || version.length < 1 || version.length > 64) return;
  if (raw.same === true) { if (cur !== undefined && cur.items !== undefined) put({ ...cur, loaded: true, version }); return; }
  if (!Array.isArray(raw.items) || !raw.items.every(isActivityItem)) return; // ONE bad item drops the whole frame: nothing half-trusted is shown
  put({ session: m.session, items: new Map(raw.items.map((i): [string, ActivityItem] => [i.pane, i])), loaded: true, version });
};
teamActivityHooks.error = (ref: string, code: ErrorCode) => {
  if (ref === "teamactivity") { poller.settleAll(); endWait(); return; } // the bare ref (malformed frame) has no key: it ends every wait
  const session = ref.slice("teamactivity:".length);
  if (session === "" || !poller.holds(session)) return;
  poller.settle(session);
  if (code === "no_conversation") put(empty(session)); else endWait(session);
};
teamActivityHooks.down = () => { poller.settleAll(); endWait(); };
teamActivityHooks.reset = () => { poller.stop(); if (activities.get().size > 0) activities.set(new Map()); };
