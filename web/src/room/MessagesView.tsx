// The Messages view of the Team room [lc64 F5c]: the team's message feed of the last 24 hours, oldest first, the newest at the bottom, with one filter chip per agent. Names and texts are
// claims of whoever wrote them: text nodes with dir="auto" only. A row whose sender the relay could not confirm says "unconfirmed" and has no avatar.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { feedChips } from "./feedview.ts";
import { shouldStick } from "./convview.ts";
import { messageRows, messagesBody, msgFits, type MsgRow } from "./messagesview.ts";
import { avatarUrl } from "./personas.ts";
import { Markdown } from "../Markdown.tsx";

function Row({ r, i }: { r: MsgRow; i: number }) {
  const [expanded, setExpanded] = useState(false);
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

export function MessagesView({ session, tree, feed }: { session: string; tree: SessionTree | undefined; feed: FeedState | undefined }) {
  const [sel, setSel] = useState<string | undefined>(undefined);
  const chips = feedChips(feed, tree);
  const pane = chips.some((c) => c.pane === sel) ? sel : undefined; // a chip that went away is no filter
  const rows = messageRows(feed, tree, pane, nowMs());
  const body = messagesBody(feed, rows.length);
  const list = useRef<HTMLUListElement>(null);
  const stuck = useRef(true);
  const sig = `${pane ?? ""}:${rows.length}:${rows[rows.length - 1]?.id ?? ""}`;
  useLayoutEffect(() => { const el = list.current; if (el !== null && stuck.current) el.scrollTop = el.scrollHeight; }, [sig]); // opens at the newest; follows new rows unless the reader scrolled up
  useLayoutEffect(() => { stuck.current = true; }, [pane]);
  if (body !== "rows") {
    return (
      <section class="r-mv" data-testid="room-messages-view" aria-label={`Messages of ${session}`}>
        {body === "loading" ? <p class="r-dp r-dim" role="status" data-testid="room-messages-loading">Loading messages…</p>
          : body === "none" ? <p class="r-dp r-dim" data-testid="room-messages-none">No message feed for this session</p>
          : <p class="r-dp r-dim" data-testid="room-messages-empty">No messages in the last 24 hours</p>}
      </section>
    );
  }
  return (
    <section class="r-mv" data-testid="room-messages-view" aria-label={`Messages of ${session}`}>
      <div class="r-mv-chips" role="group" aria-label="Filter by agent">
        <button type="button" class="r-mv-chip" data-testid="msg-filter-all" aria-pressed={pane === undefined} onClick={() => setSel(undefined)}>All</button>
        {chips.map((c, i) => <button key={c.pane} type="button" class="r-mv-chip" data-testid={`msg-filter-${i}`} aria-pressed={pane === c.pane} dir="auto" onClick={() => setSel(c.pane)}>{c.name}</button>)}
      </div>
      <ul class="r-mv-list" ref={list} data-testid="room-messages" aria-label="Team messages" tabIndex={0} onScroll={() => { const el = list.current; if (el !== null) stuck.current = shouldStick(el.scrollTop, el.clientHeight, el.scrollHeight); }}>
        {rows.map((r, i) => <Row key={r.id} r={r} i={i} />)}
      </ul>
    </section>
  );
}
