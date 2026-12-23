// The conversation search of the drawer [lc91-b]: the state of the toolbar (ConvFind.tsx, outside the scroller) and what it finds in the LOADED messages. The drawer remounts per agent,
// so the query and the sender are kept over close, tab changes and the menu, and another agent starts empty. Marking the matches and scrolling to them stay in ConversationView.
import { useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { owner, ownerName } from "../owner.ts";
import { THREAD_HELD_MAX } from "../threadmerge.ts";
import type { ThreadState } from "../threadstore.ts";
import { useSignal } from "../useSignal.ts";
import { marksVersion, readMarks } from "./bookmarks.ts";
import { seenAt } from "./convprefs.ts";
import { findRows, jumpOptions, matchKeys, senderList, stepHit } from "./convsearch.ts";
import { convBody } from "./convview.ts";
import { rowKeys } from "./readingpos.ts";
import { clock, threadItems } from "./threadview.ts";

/** The conversation's items and their row keys: ONE rule for the view and the search, so the keys cannot differ. */
export function convRows(t: ThreadState | undefined, feed: FeedState | undefined, tree: SessionTree | undefined, pane: string) {
  const items = convBody(t) === "items" && t !== undefined ? threadItems(t.entries, feed, tree, pane) : [];
  return { items, keys: rowKeys(items) };
}

export function useConvSearch({ session, pane, viewing, thread, feed, tree, label, current, done }: { session: string; pane: string; viewing: boolean /* the conversation is on screen */; thread: ThreadState | undefined; feed: FeedState | undefined; tree: SessionTree; label: string; current?: number; done?: number }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sender, setSender] = useState<string | undefined>(undefined);
  const [hit, setHit] = useState<string | undefined>(undefined);
  const [filters, setFilters] = useState(false);
  // "first unread": what had been seen when the conversation was entered. Read during the render, before the view's effect marks the newest as seen.
  const entered = useRef<{ on: boolean; seen?: number }>({ on: false });
  if (viewing && !entered.current.on) entered.current.seen = seenAt(session, pane);
  entered.current.on = viewing;
  const me = useSignal(owner);
  useSignal(marksVersion);
  const shown = open && viewing;
  const { items, keys } = shown ? convRows(thread, feed, tree, pane) : { items: [], keys: [] };
  const rows = findRows(items, keys, label, ownerName(me));
  const hits = matchKeys(rows, query, sender);
  const body = convBody(thread);
  const older: "none" | "more" | "loading" | "failed" | "capped" = thread?.more !== true ? "none" : thread.entries.length >= THREAD_HELD_MAX ? "capped" : thread.older ?? "more";
  const now = nowMs();
  const jumps = shown ? jumpOptions({ rows, older: older !== "none" && older !== "capped", capped: older === "capped", seen: entered.current.seen, current, done, marks: readMarks(session).filter((m) => m.pane === pane), clock: (when) => clock(when, now) }) : [];
  return {
    shown, query, sender, hit, filters, setFilters,
    rows: rows.length, senders: senderList(rows), hits, at: hit === undefined ? 0 : hits.indexOf(hit) + 1, older, jumps,
    loading: body === "loading", none: body === "none" || body === "empty",
    show: (): void => setOpen(true),
    /** The current match is dropped (reopening must not scroll back to it); the query and the sender stay. */
    close: (): void => { setOpen(false); setHit(undefined); setFilters(false); },
    ask: (q: string): void => { setQuery(q); setHit(matchKeys(rows, q, sender).at(-1)); },
    pick: (id: string | undefined): void => { setSender(id); setHit(matchKeys(rows, query, id).at(-1)); },
    step: (dir: -1 | 1): string | undefined => { const to = stepHit(hits, hit, dir); setHit(to); return to; },
    unhit: (): void => setHit(undefined),
  };
}

export type ConvSearch = ReturnType<typeof useConvSearch>;
