// lc89: what the command menu asks of the Team Room besides an agent's drawer (openagent.ts): show the report list or the model overview. Memory only, one slot, taken once.
import { signal, type Signal } from "../store.ts";
import { PENDING_MS } from "./openagent.ts";

export interface RoomAsk { kind: "reports" | "models"; session: string; at: number }
export const roomAsk: Signal<RoomAsk | undefined> = signal<RoomAsk | undefined>(undefined);

export function askRoom(kind: RoomAsk["kind"], session: string, href: string, setHash: (h: string) => void, now: number = Date.now()): void {
  roomAsk.set({ kind, session, at: now });
  setHash(href);
}

/** True once for the matching request; a stale one is dropped. */
export function takeRoomAsk(kind: RoomAsk["kind"], session: string, now: number = Date.now()): boolean {
  const r = roomAsk.get();
  if (r === undefined || r.kind !== kind || r.session !== session) return false;
  roomAsk.set(undefined);
  return now - r.at <= PENDING_MS;
}
