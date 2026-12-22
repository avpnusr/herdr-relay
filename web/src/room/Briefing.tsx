// The briefing "Team summary" [lc67 D5]: the lead's portrait, a template over recorded facts (briefing.ts), the lead's own last message quoted with its age, the real counts, the actions, and
// "While you were away" as its child [lc76].
// Everything from herdr or the agents is a text node; no option buttons (a decision is answered in the hero's composer).
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { holdLastMessage, lastMessageOf, lastMessages } from "../lastmessage.ts";
import { ideasHref, roomMessagesHref, timelineHref } from "../route.ts";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import { briefingOf, briefLead } from "./briefing.ts";
import { Icon } from "./Icon.tsx";
import { canMessage, questionOf, type Card } from "./roomview.ts";
import { useLeadFresh } from "./useLeadFresh.ts";

export function Briefing({ session, cards, leadCard, heroCount, heroBlocked, assignments, now, narrow, running, onMessage, children }: { session: string; cards: Card[]; leadCard?: Card; heroCount: number; heroBlocked: number; assignments: readonly AssignmentView[]; now: number; narrow: boolean; running: boolean; onMessage?: (c: Card) => void; children?: ComponentChildren }) {
  const last = useSignal(lastMessages);
  const lead = briefLead(cards, leadCard);
  const leadPane = lead?.paneId;
  useEffect(() => (leadPane === undefined ? undefined : holdLastMessage(session, leadPane)), [session, leadPane]); // counted: the drawer and the hero hold the same key
  useLeadFresh(session, leadPane, lead?.status); // a lead that works again drops its old question; its next finish asks for the new text
  if (cards.length === 0) return null;
  const entry = leadPane === undefined ? undefined : lastMessageOf(last, session, leadPane);
  const b = briefingOf({ cards, heroCount, heroBlocked, assignments, now, ...(lead !== undefined ? { leadName: lead.label } : {}), ...(lead?.state === "input" && entry?.status === "ok" ? { ask: { headline: questionOf(entry.text).headline, ...(entry.at !== undefined ? { at: entry.at } : {}) } } : {}), ...(entry?.status === "ok" ? { quote: { text: entry.text, ...(entry.at !== undefined ? { at: entry.at } : {}) } } : {}) });
  const compact = heroCount > 0 || narrow;
  const stat = (key: keyof typeof b.stats): ComponentChildren => (b.stats[key] === 0 ? null : <span class={`r-stat is-${key}`} data-testid={`briefing-stat-${key}`}>{b.stats[key]} {key === "needs" ? (b.stats.needs === 1 ? "needs you" : "need you") : key}</span>);
  return (
    <section class={`r-brief is-${b.tone}${compact ? " is-compact" : ""}`} data-testid="room-briefing" aria-label="Team summary">
      <div class="r-brief-av">{lead !== undefined ? <Avatar card={lead} size={compact ? 56 : 104} /> : <div class="r-brief-stack">{cards.slice(0, 3).map((c) => <Avatar key={c.paneId} card={c} size={56} />)}</div>}</div>
      <div class="r-brief-body">
        <span class="r-brief-eyebrow">Team summary</span>
        <h2 class="r-brief-t" dir="auto" data-testid="briefing-title"><span class="r-brief-tx"><span aria-live="polite">{b.titleLead}</span>{b.titleAge !== undefined && ` · ${b.titleAge}`}</span></h2>
        {b.lines.map((l, i) => <p key={i} class="r-brief-l" dir="auto" data-testid="briefing-line">{l}</p>)}
        {b.quote !== undefined && <p class="r-brief-q" data-testid="briefing-quote"><b dir="auto">{b.quote.who}</b>, {b.quote.age}: “<span dir="auto">{b.quote.text}</span>”</p>}
        <div class="r-brief-stats">{stat("needs")}{stat("working")}{stat("waiting")}{stat("finished")}{stat("idle")}</div>
        {children}
      </div>
      <div class="r-brief-act">
        {b.actions.map((a) => {
          if (a.key === "message") return lead !== undefined && canMessage(lead, running) ? <button key={a.key} type="button" class="r-btn is-primary" data-testid="room-hero-message-lead" onClick={() => onMessage?.(lead)}><Icon name="chat" />{a.label}</button> : null;
          return <a key={a.key} class={`r-btn${a.key === "results" ? " is-primary" : ""}`} data-testid={`briefing-${a.key}`} href={a.key === "ideas" ? ideasHref(session) : a.key === "progress" ? timelineHref : roomMessagesHref(session)}>{a.label}</a>;
        })}
      </div>
    </section>
  );
}
