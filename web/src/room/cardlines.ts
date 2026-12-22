// [lc64 F4b] The card's two message lines: pure (no DOM, no signals, no clock of its own). The client never resolves names and never derives the lead: it trusts the server's
// `leadPane` and the entries' `fromPane`/`toPane`, and only a CONFIRMED message from the lead can be shown as "from the lead" (an unconfirmed one carries no `fromPane` and is not authenticated).
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { CARD_WINDOW_MS, type FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { FeedState } from "../feedstore.ts";
import { ageLabel } from "../lastmessage.ts";
import { personasOf } from "./roomview.ts";
import { mdPlain } from "../md.ts";

export interface CardMsg { id: string; at: number; line: string; full: string; truncated: boolean }
export interface CardLines { fromLead?: CardMsg; toLead?: CardMsg }

const LINE_MAX = 120;
const SKEW_MS = 300_000; // a clock a few minutes ahead is normal; further ahead is not a message from "now"

/** The message as ONE plain line (markdown marks gone, blocks joined by a space), at most 120 UTF-16 units; a cut line ends with "…" and never splits a surrogate pair. */
export function lineOf(text: string): string {
  const first = mdPlain(text);
  if (first.length <= LINE_MAX) return first;
  let cut = first.slice(0, LINE_MAX - 1);
  const c = cut.charCodeAt(cut.length - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

const msg = (x: FeedEntry): CardMsg => ({ id: x.id, at: x.at, line: lineOf(x.text), full: x.text, truncated: x.truncated === true });

export function cardLines(feed: FeedState | undefined, agentPane: string, now: number): CardLines {
  const lead = feed?.leadPane;
  if (feed === undefined || feed.status !== "ok" || lead === undefined || agentPane === lead) return {};
  let from: FeedEntry | undefined;
  let to: FeedEntry | undefined;
  for (const x of feed.entries) {
    if (x.at < now - CARD_WINDOW_MS || x.at > now + SKEW_MS) continue;
    if (x.state === "confirmed" && x.toPane === agentPane && x.fromPane === lead && (from === undefined || x.at >= from.at)) from = x;
    if ((x.state === "confirmed" || x.state === "sent") && x.fromPane === agentPane && x.toPane === lead && (to === undefined || x.at >= to.at)) to = x;
  }
  return { ...(from !== undefined ? { fromLead: msg(from) } : {}), ...(to !== undefined ? { toLead: msg(to) } : {}) };
}

export interface CardMsgLabel { label: string; line: string; full: string; truncated: boolean }

/** The lead's name on the card: the persona of the server's `leadPane`; "the lead" when it is unknown. */
export const leadNameOf = (feed: FeedState | undefined, tree: SessionTree | undefined): string =>
  (feed?.leadPane !== undefined && tree !== undefined ? personasOf(tree).get(feed.leadPane)?.name : undefined) ?? "the lead";

/** The two rows of a card or the drawer as sentences. The word is always "message" (a message is not an instruction, nor proof of an assignment or of completion). */
export function cardMsgLabels(lines: CardLines, leadName: string, now: number): { from?: CardMsgLabel; to?: CardMsgLabel } {
  const row = (m: CardMsg, what: string): CardMsgLabel => {
    const age = ageLabel(m.at, now);
    return { label: `${what} ${leadName}${age !== undefined ? ` · ${age}` : ""}`, line: m.line, full: m.full, truncated: m.truncated };
  };
  return { ...(lines.fromLead !== undefined ? { from: row(lines.fromLead, "Latest message from") } : {}), ...(lines.toLead !== undefined ? { to: row(lines.toLead, "Latest message to") } : {}) };
}
