// "My team" in the sidebar asks the Team Room to open an agent's drawer [lc67 C1-T4a]. Not a route (the hash whitelist stays as it is): a tiny memory-only event.
// The request also waits in ONE pending slot, so one fired before the room page mounted (the click came from another page) is not lost; the room takes it once.
// A request nobody took within PENDING_MS is dropped: a navigation that never finished must not open a drawer later.
import { roomHref } from "../route.ts";

export interface OpenAgentRequest { session: string; pane: string; at: number; /** the row of a bookmarked message [lc89] */ key?: string; /** "Send message" [lc94-p10b]: the drawer's composer takes the focus */ compose?: true }
export const PENDING_MS = 10_000;

let pending: OpenAgentRequest | undefined;
const subs = new Set<(r: OpenAgentRequest) => void>();

export function openAgent(session: string, pane: string, now: number = Date.now(), key?: string, compose = false): void {
  const r = { session, pane, at: now, ...(key !== undefined ? { key } : {}), ...(compose ? { compose: true as const } : {}) };
  pending = r;
  for (const cb of [...subs]) { try { cb(r); } catch { /* one broken subscriber must not stop the others */ } }
}

/** A subscriber is told of every request; it consumes the pending one itself with `takePendingAgent` (it may decline, e.g. on a view without a drawer). Returns the unsubscribe. */
export function onOpenAgent(cb: (r: OpenAgentRequest) => void): () => void {
  subs.add(cb);
  return () => { subs.delete(cb); };
}

export function takePendingAgent(now: number = Date.now()): OpenAgentRequest | undefined {
  const r = pending;
  pending = undefined;
  return r !== undefined && now - r.at <= PENDING_MS ? r : undefined;
}

/** "My team" row click [lc67 C2-T0]: ask the room to open the agent's drawer FIRST (a mounted room takes it, one that mounts after the navigation finds it pending), then go to the room page unless it is already on screen. Never to a terminal. */
export function goToAgent(session: string, pane: string, onRoomHome: boolean, setHash: (hash: string) => void = (h) => { location.hash = h; }, compose = false): void {
  openAgent(session, pane, Date.now(), undefined, compose);
  if (!onRoomHome) setHash(roomHref(session));
}
