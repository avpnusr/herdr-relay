// The owner's asks as hero data [lc67 p5 T5] (pure, text only): which live asks of the queue answer belong to this session, and the ONE place that pairs them with the lead pane.
// The target pane is `feed.leadPane` (the server's team), never a field of the ask: a forged ask cannot redirect an option tap. No lead pane known = no ask.
import { askRef } from "../../../src/shared/askanswer.ts";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { leadPaneOf } from "../../../src/shared/teamnames.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import { DONE_WINDOW_MS } from "../attention.ts";
import type { LastMessage } from "../lastmessage.ts";
import { heroItems, type HeroItem } from "./roomview.ts";

/** One live ask and the pane it is for (the lead). */
export interface PaneAsk { ask: AskView; paneId: string }

/** The identity of one ask for the local "already answered" memory: a new ask (new id or since) is a new key. */
export const askKeyOf = (a: AskView): string => `${a.id}:${a.since}`;

/** The live asks of THIS session's ok answer (an answer of another session, none, or without asks gives []); `hidden` = keys the owner already answered here until the server drops them. */
export function asksOf(qa: { a: QueueAnswer; session: string } | undefined, session: string, hidden?: ReadonlySet<string>): AskView[] {
  if (qa === undefined || qa.session !== session || qa.a.state !== "ok") return [];
  return (qa.a.asks ?? []).filter((a) => hidden?.has(askKeyOf(a)) !== true);
}

/**
 * A lead that just finished may still bring its own answers [lc76]: true until the feed (it names the lead pane) is here and there is a queue answer of this session that was asked for
 * at or after `since`, the moment the item appeared. Until then the hero shows no saved replies: they would be swapped for the lead's a moment later.
 * A finished agent that the loaded feed does not name as the lead can have no answers of its own (asksFor): it never waits.
 */
export const asksPending = (qa: { session: string; askedAt?: number } | undefined, session: string, feed: { status: "loading" | "ok" | "none"; leadPane?: string } | undefined, paneId: string, since: number): boolean => {
  if (feed === undefined || feed.status === "loading") return true;
  if (feed.status === "ok" && feed.leadPane !== paneId) return false;
  return !(qa?.session === session && qa.askedAt !== undefined && qa.askedAt >= since);
};

/**
 * The text an option tap sends [lc67 p5 fx12, lc113-a3]: it names its question by id (with the task when there is one), so it closes that one only. ONE helper for every tap site; the button label stays the plain option.
 * Worst case 10 + 60 (task) + 11 (id) + 2 + 40 (option) chars: far under the prompt limit; it never starts with "!" so no option can become a shell line.
 */
export const askAnswerText = (ask: AskView, option: string): string => `Answer to ${askRef(ask)}: ${option}`;

/** The line after a send, under the lead's composer and in the page's toast: `open` = the pane's open questions, said only when the message named none (`named`, see ComposerState). */
export const sentLine = (open: number, named?: boolean, sent = "Message sent"): string =>
  (named === true || open === 0 ? sent : `${sent}. ${open === 1 ? "1 question is" : `${open} questions are`} still open.`);

/** The asks of this session paired with the lead pane; no known lead pane = none. `leadPane` (feed.leadPane) must also be the lead of the CURRENT tree [fx12 N2]: a stale pane id after a relaunch drops the ask instead of mis-targeting it. */
export function asksFor(qa: { a: QueueAnswer; session: string } | undefined, session: string, tree: SessionTree | undefined, leadPane: string | undefined, hidden?: ReadonlySet<string>): PaneAsk[] {
  if (leadPane === undefined || leadPane === "" || leadPaneOf(tree, session) !== leadPane) return [];
  return asksOf(qa, session, hidden).map((ask) => ({ ask, paneId: leadPane }));
}

/**
 * The hero items of a session WITH the owner's asks: `heroItems` (blocked agents, the lead's finish or fx9 question) plus the asks of the queue answer on the lead pane `leadPane` (feed.leadPane).
 * An ask on the lead replaces the lead's own `done` item (see heroItems).
 */
export function heroItemsFor(tree: SessionTree, now: number, qa: { a: QueueAnswer; session: string } | undefined, leadPane: string | undefined, last?: ReadonlyMap<string, LastMessage>, doneWindowMs: number = DONE_WINDOW_MS, hidden?: ReadonlySet<string>): HeroItem[] {
  return heroItems(tree, now, doneWindowMs, last, asksFor(qa, tree.name, tree, leadPane, hidden));
}
