// The one history-overlay slot: one overlay at a time, the text is dropped on close and on logout. While the overlay waits for a pane's history, the reply for exactly that
// pane is its reply; any other reply or error (another pane, a late one) is dropped.
import type { ErrorCode } from "../../src/shared/protocol.ts";
import { isPaneId, isSessionName } from "../../src/server/ids.ts";
import { scrollHooks, send, signal } from "./store.ts";

/** The (session, pane) of a `history:<session>/<pane>` error ref (the server's format), or undefined for any other ref. */
export const parseHistoryRef = (ref: string | undefined): { session: string; pane: string } | undefined => {
  if (ref === undefined || !ref.startsWith("history:")) return undefined;
  const rest = ref.slice("history:".length);
  const slash = rest.indexOf("/"); // session names contain no "/", so the first one separates the two
  if (slash < 0) return undefined;
  const session = rest.slice(0, slash);
  const pane = rest.slice(slash + 1);
  return isSessionName(session) && isPaneId(pane) ? { session, pane } : undefined;
};

export interface ScrollState {
  session: string;
  pane: string;
  /** a request is out */
  loading: boolean;
  /** undefined until the first answer */
  text?: string;
  truncated: boolean;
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
  if (!send({ t: "pane.history", session: s.session, pane: s.pane, instance, ansi: true })) scrollState.set({ ...s, loading: false, error: "failed" });
}

export function openScroll(session: string, pane: string, instance: string): void {
  const cur = scrollState.get();
  if (cur !== undefined && cur.session === session && cur.pane === pane) return; // already open
  ask({ session, pane, loading: false, truncated: false, rev: 0, openedAt: Date.now() }, instance);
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
  if (s === undefined || !s.loading || s.session !== m.session || s.pane !== m.pane) return false;
  scrollState.set({ ...s, loading: false, text: m.text, truncated: m.truncated, error: undefined, rev: s.rev + 1 });
  return true;
};
scrollHooks.error = (ref, code) => {
  const s = scrollState.get();
  const r = parseHistoryRef(ref);
  if (s === undefined || !s.loading || r === undefined || s.session !== r.session || s.pane !== r.pane) return false;
  scrollState.set({ ...s, loading: false, error: code });
  return true;
};
scrollHooks.closeAll = closeScroll;
scrollHooks.down = () => { const s = scrollState.get(); if (s?.loading) scrollState.set({ ...s, loading: false, error: "failed" }); }; // the answer can no longer arrive
