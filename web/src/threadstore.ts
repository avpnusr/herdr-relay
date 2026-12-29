// The team conversation of one pane [lc64 F4a]: a bounded Map keyed by session+pane (the drawer and the phone chat read it), polled every 2 s by counted users while the page is visible.
// The text is the agent's private output: memory only, dropped on the last release and on logout. Nothing here ever reaches lastError or the page banner.
import type { ErrorCode } from "../../src/shared/protocol.ts";
import { isThreadEntry, joinFailures, markerHome, markerUsed, validThreadSwitches, THREAD_ENTRIES, type ThreadEntry, type ThreadHome, type ThreadSwitch, type ThreadUsed } from "../../src/shared/teamfeed.ts";
import { mergeWindow, THREAD_HELD_MAX } from "./threadmerge.ts";
import { containersStatus, isContainerSession } from "./containers.ts";
import { defaultView } from "./scrollhistory.ts";
import { createPoller } from "./teampoll.ts";
import { send, signal, threadHooks, trees } from "./store.ts";

export interface ThreadState { key: string; status: "loading" | "ok" | "none"; entries: ThreadEntry[]; more: boolean; version?: string; older?: "loading" | "failed"; used?: ThreadUsed; home?: ThreadHome; switches?: ThreadSwitch[]; switchesPartial?: true }

export const THREADS_MAX = 4;
export const THREAD_POLL_MS = 2000;
/** Always replaced by a NEW Map (so useSignal re-renders), never mutated in place. */
export const threads = signal<ReadonlyMap<string, ThreadState>>(new Map());

export const threadKey = (session: string, pane: string): string => `${session}\u0000${pane}`;
export const threadOf = (m: ReadonlyMap<string, ThreadState>, session: string, pane: string): ThreadState | undefined => m.get(threadKey(session, pane));

/** Sets one entry; a 5th NEW key evicts the oldest inserted one (a re-set keeps its position). */
function put(e: ThreadState): void {
  const next = new Map(threads.get());
  next.set(e.key, e);
  if (next.size > THREADS_MAX) next.delete(next.keys().next().value as string);
  threads.set(next);
}
/** [lc90-t9] The agent confirmed its model: the open drawer's header follows before the next poll. */
export function patchThreadModel(session: string, pane: string, used: ThreadUsed): void {
  const e = threads.get().get(threadKey(session, pane));
  if (e === undefined) return;
  const { home: _home, ...rest } = e;
  put({ ...rest, used });
}

/** [lc94-p12] A former member's conversation is held under this name in place of a pane id (no pane id has a "/"). */
export const formerPane = (key: string): string => `former/${key}`;
const formerKeyOf = (pane: string): string | undefined => (pane.startsWith("former/") ? pane.slice("former/".length) : undefined);
const refused = new Set<string>(); // former conversations the server will not give: not asked again while held

const none = (key: string): ThreadState => ({ key, status: "none", entries: [], more: false });
const setNone = (key: string): void => { const c = threads.get().get(key); if (c === undefined || c.status !== "none" || c.entries.length > 0) put(none(key)); };

/** Asks for the conversation. Only for a pi pane of a host session with a known instance (anything else would earn a bare bad_request): otherwise `none` and nothing sent. */
function ask(key: string): boolean {
  const [session = "", pane = ""] = key.split("\u0000");
  const former = formerKeyOf(pane);
  if (former !== undefined) { // read once: nothing is added to it any more
    const cur = threads.get().get(key);
    if (cur?.status === "ok" || refused.has(key)) return false;
    if (cur === undefined) put({ key, status: "loading", entries: [], more: false });
    const sent = send({ t: "pane.thread", session, former });
    if (!sent) toNone(key);
    return sent;
  }
  const tree = trees.get().get(session);
  if (tree === undefined || tree.instance === "" || defaultView(tree.panes[pane]?.agent, isContainerSession(containersStatus.get(), session)) !== "conversation") { setNone(key); return false; }
  const cur = threads.get().get(key);
  const keep = cur?.status === "ok"; // a re-ask must not flicker
  if (!keep && cur?.status !== "loading" && !(cur?.status === "none" && cur.entries.length === 0)) put({ key, status: "loading", entries: cur?.entries ?? [], more: cur?.more ?? false, ...(cur?.version !== undefined ? { version: cur.version } : {}), ...(cur?.older !== undefined ? { older: cur.older } : {}), ...(cur?.used !== undefined ? { used: cur.used } : {}), ...(cur?.home !== undefined ? { home: cur.home } : {}), ...(cur?.switches !== undefined ? { switches: cur.switches } : {}), ...(cur?.switchesPartial === true ? { switchesPartial: true as const } : {}) });
  const sent = send({ t: "pane.thread", session, pane, instance: tree.instance, ...(cur?.version !== undefined ? { version: cur.version } : {}) });
  if (!sent && !keep) toNone(key);
  return sent;
}

const poller = createPoller({ ms: THREAD_POLL_MS, ask, wantsAsk: (key) => threads.get().get(key)?.status !== "ok", clear: (key) => { refused.delete(key); if (threads.get().has(key)) { const next = new Map(threads.get()); next.delete(key); threads.set(next); } } });

/** Counted users of one key; the ONLY start site of the poller. */
export const holdThread = (session: string, pane: string): (() => void) => poller.hold(threadKey(session, pane));

const refKey = (ref: string): string | undefined => {
  const rest = ref.slice("thread:".length);
  const slash = rest.indexOf("/"); // session names contain no "/"
  return slash > 0 && slash < rest.length - 1 ? threadKey(rest.slice(0, slash), rest.slice(slash + 1)) : undefined;
};
const pageKeyOf = (ref: string): string | undefined => {
  const rest = ref.slice("thread-page:".length);
  const slash = rest.indexOf("/");
  return slash > 0 && slash < rest.length - 1 ? threadKey(rest.slice(0, slash), rest.slice(slash + 1)) : undefined;
};
/** Errors and a dropped connection only end a wait (loading -> none) of the given key (all when none given); they never clear data that is shown. */
function toNone(only?: string): void {
  const cur = threads.get();
  const next = new Map(cur);
  for (const [k, e] of cur) if (e.status === "loading" && (only === undefined || only === k)) next.set(k, { ...e, status: "none" });
  if ([...cur].some(([k, e]) => next.get(k) !== e)) threads.set(next);
}

threadHooks.answer = (m) => {
  const former = (m as { former?: unknown }).former;
  const key = threadKey(m.session, typeof former === "string" ? formerPane(former) : m.pane);
  if (!poller.holds(key)) return; // a late frame for a key nobody holds
  poller.settle(key);
  const cur = threads.get().get(key);
  const raw = m as unknown as { same?: unknown; entries?: unknown; failures?: unknown; more?: unknown; version?: unknown; used?: unknown; home?: unknown; switches?: unknown; switchesPartial?: unknown };
  const version = raw.version;
  if (typeof version !== "string" || version.length < 1 || version.length > 64) return;
  if (raw.same === true) { if (cur !== undefined) put({ ...cur, status: "ok", version }); return; }
  if (!Array.isArray(raw.entries) || typeof raw.more !== "boolean") return;
  const incoming = joinFailures(raw.entries.slice(-THREAD_ENTRIES).filter(isThreadEntry), raw.failures);
  const merged = mergeWindow(cur?.entries ?? [], incoming);
  const more = merged.replaced ? raw.more : merged.entries.length === THREAD_HELD_MAX ? true : merged.entries.length > incoming.length ? (cur?.more ?? raw.more) : raw.more;
  const used = markerUsed(raw.used);
  const home = markerHome(raw.home);
  const next: ThreadState = { key, status: "ok", entries: merged.entries, more, version, ...(cur?.older !== undefined ? { older: cur.older } : {}) };
  if (used !== undefined) next.used = used;
  if (home !== undefined) next.home = home;
  const switches = validThreadSwitches(raw.switches);
  if (switches !== undefined) next.switches = switches;
  if (raw.switchesPartial === true) next.switchesPartial = true;
  put(next);
};

/** Asks the server for the page before the oldest held entry (only when more exists and nothing older is in flight). */
export function loadOlder(session: string, pane: string): void {
  const key = threadKey(session, pane);
  if (!poller.holds(key) || formerKeyOf(pane) !== undefined) return;
  const cur = threads.get().get(key);
  if (cur === undefined || cur.status !== "ok" || !cur.more || cur.entries.length === 0 || cur.entries.length >= THREAD_HELD_MAX || cur.older === "loading") return;
  const tree = trees.get().get(session);
  if (tree === undefined || tree.instance === "") return;
  const before = cur.entries[0]!.at;
  let n = 0;
  for (const e of cur.entries) { if (e.at !== before) break; n++; }
  const skip = Math.min(n, 256);
  const sent = send({ t: "pane.thread.page", session, pane, instance: tree.instance, before, skip });
  put({ ...cur, older: sent ? "loading" : "failed" });
}

threadHooks.page = (m) => {
  const key = threadKey(m.session, m.pane);
  if (!poller.holds(key)) return;
  const cur = threads.get().get(key);
  if (cur === undefined || cur.older !== "loading") return;
  const raw = m as unknown as { entries?: unknown; failures?: unknown; more?: unknown; before?: unknown };
  if (!Array.isArray(raw.entries) || typeof raw.more !== "boolean" || typeof raw.before !== "number") return;
  if (cur.entries[0]?.at !== m.before) { const next = { ...cur }; delete next.older; put(next); return; } // head changed: the page is stale
  const entries = joinFailures(raw.entries.slice(-THREAD_ENTRIES).filter(isThreadEntry), raw.failures);
  const room = THREAD_HELD_MAX - cur.entries.length;
  const page = room <= 0 ? [] : entries.slice(-room);
  const next: ThreadState = { ...cur, entries: [...page, ...cur.entries], more: raw.more || page.length < entries.length };
  delete next.older;
  put(next);
};

/** Drops `older` of the loading keys (all when `only` is undefined) without touching status, entries or the poll. */
function failOlder(only?: string): void {
  const cur = threads.get();
  const next = new Map(cur);
  let changed = false;
  for (const [k, e] of cur) if (e.older === "loading" && (only === undefined || only === k)) { next.set(k, { ...e, older: "failed" }); changed = true; }
  if (changed) threads.set(next);
}
threadHooks.error = (ref: string, code: ErrorCode) => {
  if (ref === "thread-page") { failOlder(); return; }
  if (ref.startsWith("thread-page:")) { const k = pageKeyOf(ref); if (k !== undefined) failOlder(k); return; }
  if (ref === "thread") { poller.settleAll(); toNone(); return; } // the bare ref (malformed frame) has no key: it ends every wait
  const key = refKey(ref);
  if (key === undefined || !poller.holds(key)) return;
  poller.settle(key);
  if (key.includes("\u0000former/")) refused.add(key);
  if (code === "no_conversation") put(none(key)); else toNone(key);
};
threadHooks.down = () => { poller.settleAll(); toNone(); failOlder(); };
threadHooks.reset = () => { poller.stop(); refused.clear(); if (threads.get().size > 0) threads.set(new Map()); };
