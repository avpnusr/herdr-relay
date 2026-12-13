// The one history-overlay slot: one overlay at a time, the text is dropped on close and on logout. While the overlay waits for a pane's history, the reply for exactly that
// pane is its reply; any other reply or error (another pane, a late one) is dropped.
import type { ClientMsg, ErrorCode } from "../../src/shared/protocol.ts";
import { isPaneId, isSessionName } from "../../src/server/ids.ts";
import { scrollHooks, send, signal } from "./store.ts";

/** The (session, pane) of a `<prefix>:<session>/<pane>` error ref (the server's format), or undefined for any other ref. */
const parseRef = (prefix: string, ref: string | undefined): { session: string; pane: string } | undefined => {
  if (ref === undefined || !ref.startsWith(`${prefix}:`)) return undefined;
  const rest = ref.slice(prefix.length + 1);
  const slash = rest.indexOf("/"); // session names contain no "/", so the first one separates the two
  if (slash < 0) return undefined;
  const session = rest.slice(0, slash);
  const pane = rest.slice(slash + 1);
  return isSessionName(session) && isPaneId(pane) ? { session, pane } : undefined;
};
export const parseHistoryRef = (ref: string | undefined) => parseRef("history", ref);
export const parseConversationRef = (ref: string | undefined) => parseRef("conversation", ref);

/** The two views of the overlay: the pane's screen scrollback or the pi conversation of the pane. */
export type HistoryView = "screen" | "conversation";

export interface ScrollState {
  session: string;
  pane: string;
  view: HistoryView;
  /** a request is out */
  loading: boolean;
  /** undefined until the first answer */
  text?: string;
  truncated: boolean;
  /** the server fell back to uncoloured text (screen view) */
  note?: "text";
  /** the conversation's version, sent back with a refresh so an unchanged one is answered `same` */
  version?: string;
  error?: ErrorCode;
  /** bumps with every answer: the view rewrites its terminal only for a new one */
  rev: number;
  openedAt: number;
}

export const scrollState = signal<ScrollState | undefined>(undefined);

/** Asks for the pane's history WITH colours. Offline: an error at once, nothing is queued. */
function ask(s: ScrollState, instance: string): void {
  if (s.loading) return;
  scrollState.set({ ...s, loading: true, error: undefined });
  const msg: ClientMsg = s.view === "screen"
    ? { t: "pane.history", session: s.session, pane: s.pane, instance, ansi: true }
    : { t: "pane.conversation", session: s.session, pane: s.pane, instance, ...(s.version !== undefined && s.text !== undefined ? { version: s.version } : {}) };
  if (!send(msg)) scrollState.set({ ...s, loading: false, error: "failed" });
}

export function openScroll(session: string, pane: string, instance: string, view: HistoryView = "screen"): void {
  const cur = scrollState.get();
  if (cur !== undefined && cur.session === session && cur.pane === pane) return; // already open
  ask({ session, pane, view, loading: false, truncated: false, rev: 0, openedAt: Date.now() }, instance);
}
/** Switches the open overlay to the other view: the old view's text is gone and a reply of the old view still in flight is dropped by the view check. */
export function setScrollView(view: HistoryView, instance: string): void {
  const cur = scrollState.get();
  if (cur === undefined || cur.view === view) return;
  ask({ session: cur.session, pane: cur.pane, view, loading: false, truncated: false, rev: cur.rev, openedAt: cur.openedAt }, instance);
}
/** Refresh (the button and the 3 s policy). */
export function refreshScroll(instance: string): void {
  const cur = scrollState.get();
  if (cur !== undefined) ask(cur, instance);
}
export const closeScroll = (): void => scrollState.set(undefined);
export function closeScrollFor(session: string, pane: string): void {
  const cur = scrollState.get();
  if (cur !== undefined && cur.session === session && cur.pane === pane) scrollState.set(undefined);
}

scrollHooks.answer = (m) => {
  const s = scrollState.get();
  if (s === undefined || !s.loading || s.view !== "screen" || s.session !== m.session || s.pane !== m.pane) return false;
  scrollState.set({ ...s, loading: false, text: m.text, truncated: m.truncated, note: m.note, error: undefined, rev: s.rev + 1 });
  return true;
};
scrollHooks.conversation = (m) => {
  const s = scrollState.get();
  if (s === undefined || !s.loading || s.view !== "conversation" || s.session !== m.session || s.pane !== m.pane) return false;
  if ("same" in m) scrollState.set({ ...s, loading: false, version: m.version }); // text and rev stay: the terminal is not rewritten
  else scrollState.set({ ...s, loading: false, text: m.text, truncated: m.truncated, version: m.version, error: undefined, rev: s.rev + 1 });
  return true;
};
scrollHooks.error = (ref, code) => {
  const s = scrollState.get();
  const r = s?.view === "conversation" ? parseConversationRef(ref) : parseHistoryRef(ref); // a ref of the other view is a late one
  if (s === undefined || !s.loading || r === undefined || s.session !== r.session || s.pane !== r.pane) return false;
  scrollState.set({ ...s, loading: false, error: code });
  return true;
};
scrollHooks.closeAll = closeScroll;
scrollHooks.down = () => { const s = scrollState.get(); if (s?.loading) scrollState.set({ ...s, loading: false, error: "failed" }); }; // the answer can no longer arrive
