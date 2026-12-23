// The Conversations page of the Team room [lc64 F5c, lc85 D4]: the team's message feed of the last 24 hours as a list of agents beside the thread (a phone: the list, then the thread).
// It only WATCHES: writing goes through the agent's drawer, which owns the draft and names the recipient. Names and texts are claims of whoever wrote them: text nodes with dir="auto" only.
// A row whose sender the relay could not confirm says "unconfirmed", has no avatar and belongs only to the agent it was delivered to.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { PHONE_QUERY } from "../breakpoint.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { useMedia } from "../usemedia.ts";
import { agentEntries, convRows, dayLabel, filterRows, type ConvRow } from "./convlist.ts";
import { markSeen, messagesExpanded, seenAt } from "./convprefs.ts";
import { feedChips } from "./feedview.ts";
import { shouldStick } from "./convview.ts";
import { Icon } from "./Icon.tsx";
import { messageRows, messagesBody, msgFits } from "./messagesview.ts";
import { avatarUrl } from "./personas.ts";
import { canMessage, personasOf, type Card } from "./roomview.ts";
import { Markdown } from "../Markdown.tsx";

const SEEN = "feedseen"; // apart from the drawer's: reading the messages between agents is not reading an agent's conversation
const VIEWS = [["all", "All", "msg-filter-all"], ["new", "New", "msg-filter-new"], ["attention", "Needs attention", "msg-filter-attention"], ["results", "Results", "msg-filter-results"], ["assignments", "Assignments", "msg-filter-assignments"]] as const;
const NOBODY: ReadonlySet<string> = new Set();

function Row({ r, i }: { r: ConvRow; i: number }) {
  const [expanded, setExpanded] = useState(messagesExpanded());
  const fits = msgFits(r.text, r.truncated);
  const open = expanded || fits;
  return (
    <li class={`r-mv-row${r.tag === "unconfirmed" ? " is-unconfirmed" : ""}`} data-testid={`msg-row-${i}`}>
      {r.avatar !== undefined && <img class="r-av is-idle" src={avatarUrl(r.avatar)} alt="" width={40} height={40} draggable={false} />}
      <div class="r-mv-b">
        <div class="r-mv-h"><strong dir="auto">{r.head}</strong><time>{r.time}</time>{r.tag !== undefined && <span class="r-conv-tag">{r.tag}</span>}</div>
        <div class={`r-mv-t${open ? " is-open" : ""}`} id={`r-mv-t-${i}`} dir="auto"><Markdown text={r.text} truncated={r.truncated} links={open} /></div>
        {r.truncated && <small class="r-conv-note">… (cut)</small>}
        {!fits && <button type="button" class="r-link" aria-expanded={expanded} aria-controls={`r-mv-t-${i}`} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show all"}</button>}
      </div>
    </li>
  );
}

export function MessagesView({ session, tree, feed, cards = [], attention = NOBODY, onMessage }: { session: string; tree: SessionTree | undefined; feed: FeedState | undefined; cards?: readonly Card[]; attention?: ReadonlySet<string>; onMessage?: (card: Card) => void }) {
  const narrow = useMedia(PHONE_QUERY);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const now = nowMs();
  const rows = convRows(messageRows(feed, tree, undefined, now), feed);
  const body = messagesBody(feed, rows.length);
  const chips = feedChips(feed, tree);
  const sel = VIEWS.some(([id]) => id === picked) || chips.some((c) => c.pane === picked) ? picked : undefined; // an agent that went away is no filter
  const shown = sel ?? (narrow ? undefined : "all"); // a phone starts on the list
  const agent = chips.find((c) => c.pane === shown);
  const searching = query.trim() !== "";
  const filter = { seen: (p: string) => (p === shown && !searching ? Infinity : seenAt(session, p, SEEN)), attention, query };
  const inThread = shown === undefined ? [] : filterRows(rows, shown, filter);
  const newest = agent === undefined ? undefined : rows.filter((r) => r.panes.includes(agent.pane)).at(-1)?.at;
  useEffect(() => { if (!searching && agent !== undefined && newest !== undefined) markSeen(session, agent.pane, newest, SEEN); }, [session, agent?.pane, newest, searching]); // a searched thread shows a part: not read
  const list = useRef<HTMLUListElement>(null);
  const stuck = useRef(true);
  const sig = `${shown ?? ""}:${query}:${inThread.length}:${inThread[inThread.length - 1]?.id ?? ""}`;
  useLayoutEffect(() => { const el = list.current; if (el !== null && stuck.current) el.scrollTop = el.scrollHeight; }, [sig]); // opens at the newest; follows new rows unless the reader scrolled up
  useLayoutEffect(() => { stuck.current = true; }, [shown]);
  if (body !== "rows") {
    return (
      <section class="r-mv" data-testid="room-messages-view" aria-label={`Messages of ${session}`}>
        {body === "loading" ? <p class="r-dp r-dim" role="status" data-testid="room-messages-loading">Loading messages…</p>
          : body === "none" ? <p class="r-dp r-dim" data-testid="room-messages-none">No message feed for this session</p>
          : <p class="r-dp r-dim" data-testid="room-messages-empty">No messages in the last 24 hours</p>}
      </section>
    );
  }
  const personas = tree === undefined ? undefined : personasOf(tree);
  const card = agent === undefined ? undefined : cards.find((c) => c.paneId === agent.pane);
  const items: preact.ComponentChildren[] = [];
  let day = "";
  inThread.forEach((r, i) => {
    const d = dayLabel(r.at, now);
    if (d !== day) items.push(<li key={`day-${d}`} class="r-cv-day" role="separator">{d}</li>);
    day = d;
    items.push(<Row key={r.id} r={r} i={i} />);
  });
  return (
    <section class="r-mv" data-testid="room-messages-view" aria-label={`Messages of ${session}`}>
      <p class="r-cv-scope r-dim" data-testid="msg-scope">Messages between agents, last 24 hours (at most 200). "New" means new on this device. To write to an agent, pick it and use Message.</p>
      <div class={`r-cv${narrow ? " is-phone" : ""}`}>
        {(!narrow || shown === undefined) && (
          <div class="r-cv-side">
            <input type="search" class="r-cv-search" data-testid="msg-search" aria-label="Search messages" placeholder="Search messages" value={query} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} />
            <div class="r-mv-chips" role="group" aria-label="Show">
              {VIEWS.map(([id, text, testid]) => <button key={id} type="button" class="r-mv-chip" data-testid={testid} aria-pressed={shown === id} onClick={() => setPicked(id)}>{text}</button>)}
            </div>
            <ul class="r-cv-agents" aria-label="Agents">
              {agentEntries(chips, rows, filter).map((a) => {
                const persona = personas?.get(a.pane);
                return (
                  <li key={a.pane}>
                    <button type="button" class="r-cv-agent" data-testid={`msg-filter-${chips.findIndex((c) => c.pane === a.pane)}`} aria-pressed={shown === a.pane} onClick={() => setPicked(a.pane)}>
                      {persona !== undefined && <img class="r-av is-idle" src={avatarUrl(persona)} alt="" width={40} height={40} draggable={false} />}
                      <span class="r-cv-txt"><strong dir="auto">{a.name}</strong><span class="r-cv-prev" dir="auto">{a.preview}</span></span>
                      <span class="r-cv-meta">
                        <time>{a.time}</time>
                        {a.isNew && <span class="r-conv-tag">new</span>}
                        {a.attention && <span class="r-conv-tag">needs you</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {shown !== undefined && (
          <div class="r-cv-thread">
            <div class="r-cv-head">
              {narrow && <button type="button" class="r-dx" data-testid="msg-back" aria-label="Back to the list" onClick={() => setPicked(undefined)}><Icon name="chevron-left" /></button>}
              <h2 dir="auto">{agent?.name ?? VIEWS.find(([id]) => id === shown)![1]}</h2>
              {card !== undefined && canMessage(card, true) && onMessage !== undefined && <button type="button" class="r-btn" data-testid="msg-open-drawer" onClick={() => onMessage(card)}>{`Message ${agent!.name}`}</button>}
            </div>
            {searching && <p class="r-cv-only r-dim" data-testid="msg-search-on">Only messages matching “<span dir="auto">{query.trim()}</span>” <button type="button" class="r-link" data-testid="msg-search-clear" onClick={() => setQuery("")}>Clear</button></p>}
            {inThread.length === 0 ? <p class="r-dp r-dim" data-testid="msg-nomatch">{searching ? "No message matches" : shown === "new" ? "Nothing new on this device" : shown === "attention" ? "No messages of an agent that needs you" : shown === "results" ? "No confirmed “DONE” messages to the lead" : shown === "assignments" ? "No confirmed “BRIEF” messages from the lead" : "No messages"}</p> : (
              <ul class="r-mv-list" ref={list} data-testid="room-messages" aria-label="Team messages" tabIndex={0} onScroll={() => { const el = list.current; if (el !== null) stuck.current = shouldStick(el.scrollTop, el.clientHeight, el.scrollHeight); }}>
                {items}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
