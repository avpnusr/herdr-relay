// The team message feed of one session [lc64 F4a]: a bounded Map keyed by session (the cards and the messages view read it), polled every 5 s by counted users while the page is visible.
// The messages are private: memory only, dropped on the last release and on logout. Nothing here ever reaches lastError or the page banner.
import type { ErrorCode } from "../../src/shared/protocol.ts";
import { FEED_MAX_ENTRIES, isFeedEntry, validPaneModels, type FeedEntry, type PaneModel } from "../../src/shared/teamfeed.ts";
import { containersStatus, isContainerSession } from "./containers.ts";
import { createPoller } from "./teampoll.ts";
import { feedHooks, send, signal, trees } from "./store.ts";

export interface FeedState { session: string; status: "loading" | "ok" | "none"; entries: FeedEntry[]; leadPane?: string; models?: PaneModel[]; version?: string }

export const FEEDS_MAX = 2;
export const FEED_POLL_MS = 5000;
/** Always replaced by a NEW Map, never mutated in place. */
export const feeds = signal<ReadonlyMap<string, FeedState>>(new Map());

export const feedOf = (m: ReadonlyMap<string, FeedState>, session: string): FeedState | undefined => m.get(session);

/** Sets one entry; a 3rd NEW session evicts the oldest inserted one (a re-set keeps its position). */
function put(e: FeedState): void {
  const next = new Map(feeds.get());
  next.set(e.session, e);
  if (next.size > FEEDS_MAX) next.delete(next.keys().next().value as string);
  feeds.set(next);
}
/** [lc90-t9] A confirmed or pending model change, shown before the next poll. `undefined` removes a field. A changed `pending`, or a model for an agent
 * the server named none for, drops the version: the next poll then gets the whole answer, so a guess of ours never outlives what the server holds. */
export function patchFeedModel(session: string, pane: string, patch: { [K in "used" | "home" | "pending"]?: PaneModel[K] | undefined }): void {
  const e = feeds.get().get(session);
  if (e === undefined) return;
  const old = e.models?.find((m) => m.pane === pane);
  const next = Object.fromEntries(Object.entries({ ...old, pane, ...patch }).filter(([, v]) => v !== undefined)) as PaneModel;
  if (old === undefined && Object.keys(next).length === 1) return; // nothing to remove
  const models = [...(e.models ?? []).filter((m) => m.pane !== pane), ...(Object.keys(next).length > 1 ? [next] : [])];
  const { version, ...rest } = e;
  const moved = JSON.stringify(old?.pending) !== JSON.stringify(next.pending) || (old?.used === undefined && next.used !== undefined);
  put({ ...rest, ...(version !== undefined && !moved ? { version } : {}), models });
}

const none = (session: string): FeedState => ({ session, status: "none", entries: [] });
const setNone = (session: string): void => { const c = feeds.get().get(session); if (c === undefined || c.status !== "none" || c.entries.length > 0) put(none(session)); };

/** Asks for the feed. Only for a host session whose tree (and instance) is known: otherwise `none` and nothing sent. */
function ask(session: string): boolean {
  const tree = trees.get().get(session);
  if (tree === undefined || tree.instance === "" || isContainerSession(containersStatus.get(), session)) { setNone(session); return false; }
  const cur = feeds.get().get(session);
  const keep = cur?.status === "ok"; // a re-ask must not flicker
  if (!keep && cur?.status !== "loading") put({ ...cur, session, status: "loading", entries: cur?.entries ?? [] });
  const sent = send({ t: "team.messages", session, ...(cur?.version !== undefined ? { version: cur.version } : {}) });
  if (!sent && !keep) toNone(session);
  return sent;
}

const poller = createPoller({ ms: FEED_POLL_MS, ask, wantsAsk: (s) => feeds.get().get(s)?.status !== "ok", clear: (s) => { if (feeds.get().has(s)) { const next = new Map(feeds.get()); next.delete(s); feeds.set(next); } } });

/** Counted users of one session's feed; the ONLY start site of the poller. */
export const holdFeed = (session: string): (() => void) => poller.hold(session);

/** Errors and a dropped connection only end a wait (loading -> none) of the given session (all when none given); they never clear data that is shown. */
function toNone(only?: string): void {
  const cur = feeds.get();
  const next = new Map(cur);
  for (const [k, e] of cur) if (e.status === "loading" && (only === undefined || only === k)) next.set(k, { ...e, status: "none" });
  if ([...cur].some(([k, e]) => next.get(k) !== e)) feeds.set(next);
}

feedHooks.answer = (m) => {
  if (!poller.holds(m.session)) return; // a late frame for a session nobody holds
  poller.settle(m.session);
  const cur = feeds.get().get(m.session);
  const raw = m as unknown as { same?: unknown; entries?: unknown; leadPane?: unknown; models?: unknown; version?: unknown };
  const version = raw.version;
  if (typeof version !== "string" || version.length < 1 || version.length > 64) return;
  if (raw.same === true) { if (cur !== undefined) put({ ...cur, status: "ok" }); return; } // the version is the one we sent, unless a patch dropped it since
  if (!Array.isArray(raw.entries)) return;
  const models = validPaneModels(raw.models);
  put({ session: m.session, status: "ok", entries: raw.entries.slice(-FEED_MAX_ENTRIES).filter(isFeedEntry), ...(typeof raw.leadPane === "string" ? { leadPane: raw.leadPane } : {}), ...(models.length > 0 ? { models } : {}), version });
};
feedHooks.error = (ref: string, code: ErrorCode) => {
  if (ref === "feed") { poller.settleAll(); toNone(); return; } // the bare ref (malformed frame) has no key: it ends every wait
  const session = ref.slice("feed:".length);
  if (session === "" || !poller.holds(session)) return;
  poller.settle(session);
  if (code === "no_conversation") put(none(session)); else toNone(session);
};
feedHooks.down = () => { poller.settleAll(); toNone(); };
feedHooks.reset = () => { poller.stop(); if (feeds.get().size > 0) feeds.set(new Map()); };
