// The briefing "Team summary" [lc67 D5]: the lead's portrait, a template over recorded facts (briefing.ts), the lead's own last message quoted with its age, two actions, and
// "While you were away" as its child [lc76]. On a phone what is not urgent folds behind a chevron [lc85].
// Everything from herdr or the agents is a text node; no option buttons (a decision is answered in the hero's composer).
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { holdLastMessage, lastMessageOf, lastMessages } from "../lastmessage.ts";
import { ideasHref, roomMessagesHref, timelineHref } from "../route.ts";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { briefingOf, briefLead } from "./briefing.ts";
import { Icon } from "./Icon.tsx";
import { canMessage, type Card } from "./roomview.ts";
import { useLeadFresh } from "./useLeadFresh.ts";

export function Briefing({ session, cards, leadCard, heroCount, heroPanes, results = 0, resultsUnread = false, resultHref, assignments, asksKnown, now, narrow, running, onMessage, onOpen, children }: { session: string; cards: Card[]; leadCard?: Card; heroCount: number; /** the panes the banner holds an item of */ heroPanes: ReadonlySet<string>; /** results in the banner that wait for the owner */ results?: number; resultsUnread?: boolean; /** the first result that waits for the owner */ resultHref?: string | undefined; assignments: readonly AssignmentView[]; asksKnown: boolean; now: number; narrow: boolean; running: boolean; onMessage?: (c: Card) => void; onOpen?: (c: Card, tab: DrawerTab) => void; children?: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  const last = useSignal(lastMessages);
  const lead = briefLead(cards, leadCard);
  const leadPane = lead?.paneId;
  useEffect(() => (leadPane === undefined ? undefined : holdLastMessage(session, leadPane)), [session, leadPane]); // counted: the drawer and the hero hold the same key
  useLeadFresh(session, leadPane, lead?.status); // a lead that works again drops its old question; its next finish asks for the new text
  if (cards.length === 0) return null;
  const entry = leadPane === undefined ? undefined : lastMessageOf(last, session, leadPane);
  const heroLead = leadPane !== undefined && heroPanes.has(leadPane); // the banner holds the lead's words: no quote, no second primary button
  const b = briefingOf({ cards, heroCount, assignments, asksKnown, now, results, resultsUnread, banner: heroPanes.size > 0, heroLead, ...(lead !== undefined ? { leadName: lead.label, leadPane: lead.paneId } : {}), ...(entry?.status === "ok" ? { quote: { text: entry.text, ...(entry.at !== undefined ? { at: entry.at } : {}) } } : {}) });
  const folds = !b.urgent && (b.lines.length > 1 || b.quote !== undefined);
  return (
    <section class={`r-brief is-${b.tone}${b.min ? " is-min" : ""}${folds ? " has-more" : ""}${open ? " is-open" : ""}`} data-testid="room-briefing" aria-label="Team summary">
      {/* is-min only drops siblings: the body keeps its slot, so AwayPanel inside it stays mounted */}
      {!b.min && <div class="r-brief-av">{lead !== undefined ? <Avatar card={lead} size={narrow ? 56 : b.tone === "calm" ? 104 : 64} /> : <div class="r-brief-stack">{cards.slice(0, 3).map((c) => <Avatar key={c.paneId} card={c} size={56} />)}</div>}</div>}
      <div class="r-brief-body">
        <div class="r-brief-head">
          {!b.min && <span class="r-brief-eyebrow">{b.counts === undefined ? "Team summary" : <><span class="r-brief-kicker">Team summary · </span>{b.counts}</>}</span>}
          <h2 class="r-brief-t" dir="auto" data-testid="briefing-title"><span class="r-brief-tx"><span aria-live="polite">{b.titleLead}</span>{b.titleAge !== undefined && ` · ${b.titleAge}`}</span></h2>
        </div>
        {b.lines.map((l, i) => <p key={i} class="r-brief-l" dir="auto" data-testid="briefing-line">{l}</p>)}
        {b.quote !== undefined && <p class="r-brief-q" data-testid="briefing-quote"><b dir="auto">{b.quote.who}</b>, {b.quote.age}: “<span dir="auto">{b.quote.text}</span>”</p>}
        {children}
      </div>
      {!b.min && <div class="r-brief-act">
        {b.actions.map((a) => {
          if (a.key === "message") return lead !== undefined && canMessage(lead, running) ? <button key={a.key} type="button" class={heroLead ? "r-btn" : "r-btn is-primary"} data-testid="room-hero-message-lead" onClick={() => onMessage?.(lead)}><Icon name="chat" />{a.label}</button> : null;
          if (a.pane !== undefined) {
            const card = cards.find((c) => c.paneId === a.pane);
            return card === undefined ? null : <button key={a.key} type="button" class="r-btn" data-testid={`briefing-${a.key}`} onClick={() => onOpen?.(card, a.key === "progress" ? "overview" : "conversation")}>{a.label}</button>;
          }
          return <a key={a.key} class="r-btn" data-testid={`briefing-${a.key}`} href={a.key === "results" && resultHref !== undefined ? resultHref : a.key === "ideas" ? ideasHref(session) : a.key === "results" ? roomMessagesHref(session) : timelineHref}>{a.label}</a>;
        })}
      </div>}
      {folds && <button type="button" class="r-brief-more" data-testid="briefing-more" aria-expanded={open} aria-label="More of the summary" onClick={() => setOpen(!open)}><Icon name="chevron-down" /></button>}
    </section>
  );
}
