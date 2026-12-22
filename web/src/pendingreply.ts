// The one-shot reply marker of a push tap (lc47): `#/s/S/t/T?reply=P` is turned into this memory-only signal at once (the Shell strips the marker from the address bar),
// then it waits until the pane is known; the Shell hands it to the room (roomFocus: the card or hero, the composer open for a pane that is not blocked). It expires, so nothing pops open much later.
// The marker is ids only, it never goes over the wire and it is never rendered.
import type { SessionTree } from "../../src/shared/protocol.ts";
import { signal, type Signal } from "./store.ts";

export const REPLY_EXPIRY_MS = 20_000;

/** `open`: decideReply wants the composer (a blocked agent is waiting for the user's own look: no composer). */
export interface PendingReply { session: string; pane: string; at: number; open: boolean }
export const pendingReply: Signal<PendingReply | undefined> = signal<PendingReply | undefined>(undefined);

export type ReplyDecision = { kind: "wait" } | { kind: "drop" } | { kind: "go"; tab: string; open: boolean };

/** `real` = the session is running and its tree is a live one. The tab is the pane's OWN tab, never the push's (the pane may have moved). */
export function decideReply(p: { session: string; pane: string; at: number }, tree: SessionTree | undefined, real: boolean, now: number): ReplyDecision {
  if (now - p.at > REPLY_EXPIRY_MS) return { kind: "drop" }; // exactly 20 s is still alive
  if (!real || tree === undefined) return { kind: "wait" };
  if (!Object.hasOwn(tree.panes, p.pane)) return { kind: "drop" }; // an own property: `__proto__` and `constructor` are a miss
  const pane = tree.panes[p.pane];
  if (pane.status === undefined) return { kind: "drop" }; // a shell has no Reply box
  return { kind: "go", tab: pane.tabId, open: pane.status !== "blocked" }; // blocked: zoom only, the agent is waiting for the user's own look
}

/** Milliseconds until the marker expires (the Shell clears it then). */
export const replyTimeLeft = (p: { at: number }, now: number): number => Math.max(0, p.at + REPLY_EXPIRY_MS - now);
