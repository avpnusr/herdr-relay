// Live collaboration [lc67 E5]: who hands what to whom RIGHT NOW, beside (or below) the working cards. The rows, words and rules are collabview.ts / collabrow.ts (pure, tested); this file only draws them.
// Every row is ONE button (opens the receiving agent's drawer); the three actions of an overdue row are its SIBLINGS (a button may not hold a button). Everything from herdr or an agent is a text node.
// The rows hold still while the pointer or focus is inside or `hold` is set (drawer/chat open); the text of a shown row stays live. Only a NEW assigned/result/reported row plays the packet once.
import type { DrawerTab } from "./DrawerHeader.tsx";
import { Component } from "preact";
import { useState } from "preact/hooks";
import { roomMessagesHref, timelineHref } from "../route.ts";
import { actionsFor, liveRows } from "./collabview.ts";
import { nameOf, rowView, stuckIdsOf, type RowView } from "./collabrow.ts";
import type { Handoff } from "./handoffmodel.ts";
import { Icon } from "./Icon.tsx";
import { avatarUrl } from "./personas.ts";
import type { Card } from "./roomview.ts";
import { useFreshKeys } from "./useFreshKeys.ts";
import { useInside } from "./useInside.ts";
import { useStableRows } from "./useStableRows.ts";

const CAP = 3; // rows shown [lc76]; the rest is the timeline
const ALL = 20; // the order of up to this many rows is held, the shown ones are the first CAP
const ANIMATES = /\|(assigned|result|reported)$/; // the key is id|state

interface RowProps {
  n: number; v: RowView; fresh: boolean; view?: string;
  message?: Card; messageName?: string; ask?: Card; askName?: string;
  onOpen: (c: Card, tab?: DrawerTab, latest?: boolean) => void; onMessage: (c: Card) => void;
  expanded: boolean; onToggle: (id: string) => void;
}
const PLAIN: readonly (keyof RowView)[] = ["id", "key", "state", "sentence", "label", "icon", "when", "sub", "a", "b", "open", "stuck", "changes", "older"];
const sameRow = (x: RowProps, y: RowProps): boolean =>
  x.n === y.n && x.fresh === y.fresh && x.view === y.view && x.message === y.message && x.messageName === y.messageName && x.ask === y.ask && x.askName === y.askName
  && x.onOpen === y.onOpen && x.onMessage === y.onMessage && PLAIN.every((k) => Object.is(x.v[k], y.v[k]))
  && x.expanded === y.expanded && x.onToggle === y.onToggle && x.v.history?.join("\n") === y.v.history?.join("\n");

class CollabRow extends Component<RowProps> {
  shouldComponentUpdate(next: RowProps): boolean { return !sameRow(this.props, next); }
  render(p: RowProps) {
    const { v, n } = p;
    const inner = (
      <>
        <img class="r-av" src={avatarUrl(v.a)} alt="" width={32} height={32} draggable={false} />
        <span class="r-co-mid">
          <span class="r-co-text" dir="auto" title={v.sentence}>{v.sentence}</span>
          <span class="r-co-line" aria-hidden="true"><i class="r-ho-pk" /></span>
          <span class="r-co-state"><Icon name={v.icon} /><span class="r-co-st-t">{v.label}{v.when !== "" && <>{"\u00a0·"} <span class="r-co-when">{v.when}</span></>}</span></span>
          {v.sub !== undefined && <span class="r-co-sub" dir="auto">{v.sub}</span>}
        </span>
        <img class="r-av" src={avatarUrl(v.b)} alt="" width={32} height={32} draggable={false} />
      </>
    );
    return (
      <li class={`r-co-row is-${v.state}${v.changes ? " is-changes" : ""}${v.stuck ? " is-late" : ""}${p.fresh ? " is-new" : ""}`} data-testid={`room-collab-${n}`}>
        {v.open !== undefined
          ? <button type="button" class="r-co-main" onClick={() => p.onOpen(v.open as Card, v.state === "message" ? "conversation" : "overview", true)}>{inner}</button>
          : <div class="r-co-main">{inner}</div>}
        {v.history !== undefined && (
          <button type="button" class="r-co-hist" data-testid={`room-collab-history-${n}`} aria-expanded={p.expanded} onClick={() => p.onToggle(v.id)}>{p.expanded ? "Hide history" : "History"}</button>
        )}
        {v.history !== undefined && p.expanded && (
          <>
            <ol class="r-co-steps">{v.history.map((line, i) => <li key={i} dir="auto">{line}</li>)}</ol>
            {v.older && <p class="r-co-older">Older steps are not shown</p>}
          </>
        )}
        {v.stuck && p.view !== undefined && (
          <div class="r-co-acts">
            <a class="r-co-act" data-testid={`room-collab-view-${n}`} href={p.view}>View conversation</a>
            {p.message !== undefined && <button type="button" class="r-co-act" data-testid={`room-collab-message-${n}`} onClick={() => p.onMessage(p.message as Card)}>{`Message ${p.messageName ?? ""}`}</button>}
            {p.ask !== undefined && <button type="button" class="r-co-act" data-testid={`room-collab-ask-${n}`} onClick={() => p.onMessage(p.ask as Card)}>{`Ask ${p.askName ?? ""}`}</button>}
          </div>
        )}
      </li>
    );
  }
}

export interface CollabPanelProps {
  session: string; handoffs: readonly Handoff[]; cards: readonly Card[]; leadCard?: Card; now: number; hold: boolean;
  /** false until the data has arrived (then the first set is the baseline and never animates); by default "there are rows" */
  loaded?: boolean;
  onOpen: (c: Card, tab?: DrawerTab, latest?: boolean) => void; onMessage: (c: Card) => void; canMessage: (c: Card) => boolean;
}

export function CollabPanel(p: CollabPanelProps) {
  const [openId, setOpenId] = useState<string>();
  const [toggle] = useState(() => (id: string) => setOpenId((o) => (o === id ? undefined : id))); // one identity: the rows compare it
  const stuck = stuckIdsOf(p.handoffs, p.cards, p.now);
  const full = liveRows(p.handoffs, p.now, stuck, ALL);
  const [ref, inside] = useInside<HTMLElement>(full.total > 0);
  const byId = new Map(full.rows.map((h) => [h.id, h]));
  const fresh = useFreshKeys(full.rows.map((h) => `${h.id}|${h.state}`), (k) => ANIMATES.test(k), p.loaded ?? full.rows.length > 0);
  const { order } = useStableRows(full.rows.map((h) => h.id), p.hold || inside);
  if (full.total === 0) return null;
  const shown = order.map((id) => byId.get(id)).filter((h): h is Handoff => h !== undefined).slice(0, CAP);
  const hasStuck = shown.some((h) => stuck.has(h.id));
  return (
    <section class={`r-co${hasStuck ? " has-stuck" : ""}`} data-testid="room-collab" aria-labelledby="room-collab-h" ref={ref}>
      <h3 class="r-co-h" id="room-collab-h">Live collaboration</h3>
      <ul class="r-co-list">
        {shown.map((h, n) => {
          const v = rowView(h, p.cards, p.now, stuck.has(h.id));
          const act = v.stuck ? actionsFor(h, p.cards, p.leadCard, p.canMessage) : undefined;
          return (
            <CollabRow
              key={v.id} n={n} v={v} fresh={fresh.has(v.key)} expanded={openId === v.id} onToggle={toggle}
              {...(act !== undefined ? { view: roomMessagesHref(p.session) } : {})}
              {...(act?.message !== undefined ? { message: act.message, messageName: nameOf(act.message, act.message.role) } : {})}
              {...(act?.ask !== undefined ? { ask: act.ask, askName: nameOf(act.ask, act.ask.role) } : {})}
              onOpen={p.onOpen} onMessage={p.onMessage}
            />
          );
        })}
      </ul>
      {full.footer !== "" && <p class="r-co-foot">{full.footer}</p>}
      <a class="r-link r-co-more" data-testid="room-collab-more" href={timelineHref}>View all activity</a>
    </section>
  );
}
