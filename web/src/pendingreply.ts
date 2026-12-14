// The one-shot reply marker of a push tap (lc47): `#/s/S/t/T?reply=P` is turned into this memory-only signal at once (the Shell strips the marker from the address bar),
// then it waits until the pane is known, zooms it and, for a pane that is not blocked, opens its Reply box. It expires, so nothing pops open much later.
// The marker is ids only, it never goes over the wire and it is never rendered.
import type { SessionTree } from "../../src/shared/protocol.ts";
import { signal, type Signal } from "./store.ts";

export const REPLY_EXPIRY_MS = 20_000;

/** `navigated`: the Shell already zoomed the pane (the main area may open the box now); `open`: decideReply wants the box (a blocked pane is zoomed only). */
export interface PendingReply { session: string; pane: string; at: number; navigated?: boolean; open: boolean }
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

/** The main area opens the box once the pane is zoomed AND mounted live (the dialog lives inside the pane's own PaneTerminal), and only while the marker is alive (a frozen tab must not open it late). */
export const replyReady = (p: PendingReply | undefined, session: string, liveShown: readonly string[], now: number): p is PendingReply =>
  p !== undefined && p.navigated === true && p.open && p.session === session && liveShown.includes(p.pane) && now - p.at <= REPLY_EXPIRY_MS;

/** On a phone one pane is shown and the pin beats the zoom route: the pane a navigated marker wants shown, when it is in this tab. */
export const phoneTarget = (p: PendingReply | undefined, session: string, paneIds: readonly string[]): string | undefined =>
  p !== undefined && p.navigated === true && p.open && p.session === session && paneIds.includes(p.pane) ? p.pane : undefined;

/** Milliseconds until the marker expires (the Shell clears it then). */
export const replyTimeLeft = (p: { at: number }, now: number): number => Math.max(0, p.at + REPLY_EXPIRY_MS - now);
