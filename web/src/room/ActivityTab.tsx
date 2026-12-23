// [lc74 T3] The drawer's Activity tab: a timeline of one agent, from props only. Everything from herdr or an agent is a text node. It has no scroller of its own.
import { useLayoutEffect, useRef } from "preact/hooks";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { ThreadEntry } from "../../../src/shared/teamfeed.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import type { FeedState } from "../feedstore.ts";
import { OwnerAvatar } from "../OwnerAvatar.tsx";
import { ActivityStats } from "./ActivityStats.tsx";
import { agentEvents, type AgentEvent } from "./agentevents.ts";
import type { Handoff } from "./handoffmodel.ts";
import { rowKeys } from "./readingpos.ts";
import type { Card } from "./roomview.ts";
import { clock, threadItems } from "./threadview.ts";
import { keepPlace, restorePos, type ReadPos } from "./useReadingPosition.ts";

export interface ActivityTabProps {
  card: Card; session: string; cards: readonly Card[]; now: number;
  assignments?: readonly AssignmentView[]; handoffs?: readonly Handoff[];
  /** the loaded conversation, omitted while it is not there yet; `tree` and `feed` decide who is a confirmed person (threadview.ts) */
  entries?: readonly ThreadEntry[]; tree?: SessionTree; feed?: FeedState;
  timeline?: TimelineAnswer;
  /** the reader's place; the caller's, so it lives over tab switches */
  position?: ReadPos;
  /** switches the drawer to Conversation at that message's row; omitted = no link */
  onConversation?: (row?: string) => void;
}

export function ActivityTab({ card, session, cards, now, assignments, handoffs, entries, tree, feed, timeline, position, onConversation }: ActivityTabProps) {
  const items = threadItems(entries ?? [], feed, tree, card.paneId);
  const events = agentEvents({
    role: card.role, session, cards, items,
    ...(assignments !== undefined ? { assignments } : {}), ...(handoffs !== undefined ? { handoffs } : {}), ...(timeline !== undefined ? { timeline } : {}),
  });
  // the conversation shows the same items under the same keys; a message event is found by its time and the start of its key (agentevents.ts)
  const keys = rowKeys(items);
  const rowOf = (e: AgentEvent): string | undefined => keys[items.findIndex((it) => it.at === e.at && (it.kind === "msg" ? e.key.startsWith(`m:${it.id}:${it.dir}#`) : it.kind === "bubble" && it.who === "you" && e.key.startsWith("y:")))];
  // [lc74 fx2] newest first: new events land ABOVE a scrolled reader and .r-body has no scroll anchoring (Safari none at all), so the first visible row is kept here
  const root = useRef<HTMLDivElement>(null);
  const own = useRef<ReadPos>({ stuck: false });
  const pos = position ?? own.current;
  const body = (): HTMLElement | null => root.current?.closest<HTMLElement>(".r-body") ?? null;
  const before = body(); // while rendering, the page still shows the old list
  if (before !== null && !pos.pending) keepPlace(before, pos); // null at the mount: then the place kept from before counts
  pos.pending = entries === undefined;
  useLayoutEffect(() => {
    const el = body();
    pos.stuck = false; // this view never follows the bottom
    if (el !== null) restorePos(el, pos);
  });
  return (
    <div class="r-ag" ref={root}>
      <ActivityStats session={session} pane={card.paneId} now={now} />
      {events.length === 0 ? <p class="r-dp r-dim">No activity yet</p> : (
        <ol class="r-ag-list">
          {events.map((e, i) => (
            <li key={e.key} data-row={e.key} class={`r-ag-ev is-${e.kind}`} data-testid={`activity-event-${i}`}>
              <time title={clock(e.at, now) === "" ? undefined : new Date(e.at).toLocaleString()}>{clock(e.at, now)}</time>
              <div class="r-ag-body">
                {e.tools !== undefined ? (
                  <details>
                    <summary dir="auto">{e.text}</summary>
                    <ul>{e.tools.map((t, n) => <li key={n}><strong dir="auto">{t.name}</strong>{t.gist !== undefined && <span dir="auto">{t.gist}</span>}</li>)}</ul>
                  </details>
                ) : <p dir="auto">{e.kind === "msg" && e.key.startsWith("y:") && <OwnerAvatar size={20} />}{e.text}{e.unconfirmed === true && <span class="r-conv-tag">unconfirmed</span>}{e.unchecked === true && <span class="r-conv-tag">not checked</span>}</p>}
                {e.detail !== undefined && <p class="r-ag-detail" dir="auto">{e.detail}</p>}
                {e.kind === "msg" && onConversation !== undefined && <button type="button" class="r-link" data-testid={`activity-open-conversation-${i}`} onClick={() => onConversation(rowOf(e))}>Open conversation</button>}
              </div>
            </li>
          ))}
        </ol>
      )}
      <p class="r-ag-end">Older activity is not shown</p>
    </div>
  );
}
