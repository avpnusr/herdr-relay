// [lc64 F5c] The Messages view as data: pure. Rows come from `feedRows` (newest first) and are turned around: a chat reads downwards, the newest at the bottom. An avatar belongs to a
// CONFIRMED row only (an unconfirmed sender is whatever the message claims, never a persona).
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedState } from "../feedstore.ts";
import { fmtClock } from "../timelinelayout.ts";
import { feedRows } from "./feedview.ts";
import type { Persona } from "./personas.ts";
import { personasOf } from "./roomview.ts";

export interface MsgRow { id: string; at: number; time: string; head: string; tag?: "unconfirmed" | "sent"; text: string; truncated: boolean; avatar?: Persona }

export function messageRows(feed: FeedState | undefined, tree: SessionTree | undefined, pane: string | undefined, now: number): MsgRow[] {
  const personas = tree === undefined ? undefined : personasOf(tree);
  const senders = new Map((feed?.status === "ok" ? feed.entries : []).map((x) => [x.id, x.fromPane]));
  return feedRows(feed, tree, pane, now).reverse().map((r): MsgRow => {
    const avatar = r.fromPersona !== undefined ? personas?.get(senders.get(r.id)!) : undefined; // by pane: names need not be unique; fromPersona is only set for a confirmed sender
    return {
      id: r.id, at: r.at, time: fmtClock(r.at), head: r.toLabel !== undefined ? `${r.fromLabel} → ${r.toLabel}` : r.fromLabel,
      ...(r.state !== "confirmed" ? { tag: r.state } : {}), text: r.text, truncated: r.truncated, ...(avatar !== undefined ? { avatar } : {}),
    };
  });
}

export type MessagesBody = "loading" | "none" | "empty" | "rows";
export const messagesBody = (feed: FeedState | undefined, rows: number): MessagesBody =>
  feed === undefined || feed.status === "loading" ? "loading" : feed.status === "none" ? "none" : rows === 0 ? "empty" : "rows";

const FIT_LINES = 5;
const FIT_UNITS = 300;
/** A text that needs no "Show all": at most 5 lines and 300 units, and not cut by the server. */
export const msgFits = (text: string, truncated: boolean): boolean => !truncated && text.split("\n").length <= FIT_LINES && text.length <= FIT_UNITS;
