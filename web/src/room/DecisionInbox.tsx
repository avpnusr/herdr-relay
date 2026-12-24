// lc85 F1: the decision inbox. The list is decisions.ts; an answer is the hero's own path (tapAsk), only for the open session and only on a tap. What herdr or an agent wrote is a text node
// or goes through the existing markdown renderer. Nothing here polls.
import { useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { ageOf, ageText } from "../age.ts";
import { Ago } from "../Ago.tsx";
import { composerState } from "../composer.ts";
import { Markdown } from "../Markdown.tsx";
import { owner, ownerName } from "../owner.ts";
import { OwnerAvatar } from "../OwnerAvatar.tsx";
import { paneKey } from "../panes.ts";
import { replyView } from "../replyview.ts";
import { useSignal } from "../useSignal.ts";
import { tapAsk, tapGuard } from "./askhide.ts";
import { askAnswerText } from "./askview.ts";
import { guardKey, whoOf, type Decision } from "./decisions.ts";
import { goToAgent } from "./openagent.ts";
import { avatarUrl } from "./personas.ts";
import { personasOf, type Card } from "./roomview.ts";

export function DecisionInbox({ session, items, cards, trees, now, known, onOpen }: { session: string; items: readonly Decision[]; cards: Card[]; trees: ReadonlyMap<string, SessionTree>; now: number; known: boolean; onOpen: (c: Card, back: string) => void }) {
  const cs = useSignal(composerState);
  const me = useSignal(owner);
  const [guard] = useState(tapGuard);
  const tappable = guard(guardKey(items, known)); // a list that moved under the finger takes no answer for a moment
  return (
    <section class="r-dec" data-testid="decision-inbox" aria-label="Decisions">
      <p class="r-dim">{`Open questions of ${sanitizeLabel(session)} and blocked agents of all running sessions. Questions from other sessions appear when you open them.`}</p>
      {!known && <p class="r-dec-note" role="status" data-testid="decision-unknown">Not everything can be read right now.</p>}
      {items.length === 0 && known && <p class="r-none" data-testid="decision-empty">No recorded questions or blocked agents.</p>}
      {items.filter((d) => d.kind === "ask").length >= 2 && <p class="r-dec-note" data-testid="decision-closes-all">Any answer or message to the lead closes all its open questions. Answer them together in the conversation.</p>}
      <ul class="r-dec-list">
        {items.map((d, i) => {
          const tree = trees.get(d.session);
          const here = d.session === session;
          const card = here && d.pane !== undefined ? cards.find((c) => c.paneId === d.pane) : undefined;
          const pane = d.pane === undefined ? undefined : tree?.panes[d.pane];
          const who = whoOf(d.kind, card?.persona ?? (tree === undefined || d.pane === undefined ? undefined : personasOf(tree).get(d.pane)), pane, d.session);
          const persona = who.persona, name = card?.label ?? who.name;
          const age = ageOf({ since: d.since } as Parameters<typeof ageOf>[0], now);
          const mine: typeof cs = d.pane !== undefined && cs.key === paneKey(d.session, d.pane) ? cs : { status: "idle" };
          const rv = replyView({ status: mine.status, text: "", unbound: false, paneStatus: pane?.status, ...(pane?.agent !== undefined ? { paneAgent: pane.agent } : {}), ...(mine.source === "chip" && mine.chip !== undefined ? { source: "chip" as const, chip: mine.chip } : {}) });
          const options = d.kind === "ask" && d.pane !== undefined && here ? d.ask!.options ?? [] : [];
          return (
            <li key={d.key} class="r-dec-item" data-testid={`decision-${i}`}>
              <img class="r-av is-idle" src={avatarUrl(persona)} alt="" width={40} height={40} draggable={false} />
              <div class="r-dec-body">
                <p class="r-dec-who"><b dir="auto">{name}</b><span class="r-dec-to"><span aria-hidden="true">→</span><span class="r-visually-hidden">to</span><OwnerAvatar size={20} /><span dir="auto">{ownerName(me)}</span></span>{!here && <span class="r-dim" dir="auto">{sanitizeLabel(d.session)}</span>}{age !== undefined && <span class="r-dim"><Ago at={d.since} text={age < 60_000 ? "Waiting since just now" : `Waiting ${ageText(age)}`} /></span>}</p>
                {d.kind === "ask" ? <div class="r-dec-q" dir="auto"><Markdown text={d.ask!.text} /></div> : <p class="r-dec-q">Blocked, waiting for your approval.</p>}
                {d.ask?.task !== undefined && <p class="r-dim" dir="auto">{`Re: ${d.ask.task}`}</p>}
                <div class="r-dec-act">
                  {options.map((t, n) => <button key={`${n}:${t}`} type="button" class="r-btn" data-testid={`decision-option-${i}-${n}`} dir="auto" disabled={rv.chipsDisabled} onClick={() => { if (tappable()) tapAsk(session, d.pane!, d.ask!, askAnswerText(d.ask!, t)); }}>{t}</button>)}
                  {d.pane !== undefined && (here
                    ? card !== undefined && <button type="button" class="r-link" data-testid={`decision-open-${i}`} onClick={() => onOpen(card, `decision-open-${i}`)}>Open conversation</button>
                    : <button type="button" class="r-link" data-testid={`decision-open-${i}`} onClick={() => goToAgent(d.session, d.pane!, false)}>Open conversation</button>)}
                </div>
                {mine.status === "failed" && mine.reason !== undefined && <p class="error" role="alert" data-testid={`decision-error-${i}`}>{mine.reason}</p>}
                {options.length > 0 && rv.chipsDisabled && (rv.note ?? rv.chipNote) !== undefined && <p class="r-dim" role="status">{rv.note ?? rv.chipNote}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
