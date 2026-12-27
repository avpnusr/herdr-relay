// "While you were away" [lc76]: inside the briefing, one button that opens in place. The mark and the lines are away.ts (pure); what herdr or an agent wrote is a text node.
// It counts as read when the user closes it or marks it; a first visit and a short absence show nothing.
import { useEffect, useRef, useState } from "preact/hooks";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { nowMs } from "../clock.ts";
import { roomDecisionsHref, roomQueueHref, timelineHref } from "../route.ts";
import { browserStore } from "../sidebarwidth.ts";
import { awayUpdates, cameBack, leftAway, markRead, provenEmpty } from "./away.ts";
import { cardOf } from "./collabview.ts";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { nameIn, personaIn } from "../members.ts";
import { avatarUrl } from "./personas.ts";
import { roleLabel } from "./rolelabel.ts";
import type { Card } from "./roomview.ts";

export function AwayPanel({ session, cards, decisions = 0, leadCard, onOpen, resultHref, queue, queueAt }: { session: string; cards: Card[]; decisions?: number /* what waits in the inbox now */; leadCard?: Card; onOpen?: (c: Card, tab: DrawerTab) => void; /** the first result that waits for the owner */ resultHref?: string | undefined; queue?: QueueAnswer; queueAt?: number }) {
  const [away, setAway] = useState<{ from: number; to: number }>();
  const [open, setOpen] = useState(false);
  const [marked, setMarked] = useState(false);
  const done = useRef<HTMLParagraphElement>(null);
  const empty = useRef(false); // nothing happened, and the answer is new enough to say so
  const nameOf = (role: string): string => cardOf(cards, role)?.label ?? nameIn(session, role) ?? roleLabel(role);
  const u = away === undefined || queue === undefined ? undefined : awayUpdates({ ...away, nameOf, asks: queue.asks, waits: queue.waits, assignments: queue.assignments });
  empty.current = away !== undefined && provenEmpty(u?.count, queue?.state, queueAt, away.to);
  useEffect(() => {
    const store = browserStore();
    const visible = () => document.visibilityState !== "hidden";
    const come = () => {
      const now = nowMs();
      const from = cameBack(store, session, now);
      setAway(from === undefined ? undefined : { from, to: now });
      if (from !== undefined) setMarked(false);
    };
    const leave = () => {
      if (empty.current) markRead(store, session); // an absence with nothing in it must not collect what is seen later
      leftAway(store, session, nowMs());
    };
    const onVisibility = () => (visible() ? come() : leave());
    const onHide = () => { if (visible()) leave(); }; // a hidden page was left when it was hidden, not when it is closed
    if (visible()) come();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      onHide();
    };
  }, [session]);
  useEffect(() => { if (marked) done.current?.focus(); }, [marked]); // the button is gone: the focus does not fall to the page
  const read = () => { markRead(browserStore(), session); setAway(undefined); setOpen(false); setMarked(true); };
  if (marked) return <p class="r-away-done" role="status" tabIndex={-1} ref={done}>Marked as read</p>;
  if (away === undefined || u === undefined || u.count === 0) return null;
  return (
    <div class="r-away" data-testid="room-away">
      <button type="button" class="r-away-btn" data-testid="away-toggle" aria-expanded={open} aria-controls={open ? "r-away-body" : undefined} onClick={() => (open ? read() : setOpen(true))}>{`While you were away: ${u.summary}`}</button>
      {open && (
        <div id="r-away-body">
          <ul class="r-away-list">
            {u.lines.map((l) => {
              const card = l.ask === true ? leadCard ?? cardOf(cards, l.role) : cardOf(cards, l.role);
              const body = (
                <>
                  <img class="r-av is-idle" src={avatarUrl(card?.persona ?? personaIn(session, l.role))} alt="" width={28} height={28} draggable={false} />
                  <span class="r-away-text" dir="auto"><b>{card?.label ?? nameOf(l.role)}</b> {l.text}{l.more > 0 && <small> and {l.more} more</small>}</span>
                </>
              );
              return (
                <li key={l.role} class="r-away-line">
                  {card !== undefined && onOpen !== undefined ? <button type="button" class="r-away-open" onClick={() => onOpen(card, l.ask === true ? "conversation" : "overview")}>{body}</button> : body}
                </li>
              );
            })}
          </ul>
          {u.hidden > 0 && <p class="r-away-more">and {u.hidden} more</p>}
          <div class="r-away-foot">
            {(u.results > 0 || resultHref !== undefined) && <a class="r-link" data-testid="away-results" href={resultHref ?? roomQueueHref(session)}>{resultHref === undefined ? "See completed work" : "Review results"}</a>}
            {decisions > 0 && <a class="r-link" data-testid="away-decision" href={roomDecisionsHref(session)}>Open decision</a>}
            <a class="r-link" href={timelineHref}>Full activity</a>
            <button type="button" class="r-away-btn" data-testid="away-read" onClick={read}>Mark as read</button>
          </div>
        </div>
      )}
    </div>
  );
}
