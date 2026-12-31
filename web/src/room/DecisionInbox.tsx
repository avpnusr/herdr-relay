// lc85 F1: the decision inbox. The list is decisions.ts; an answer is the hero's own path (tapAsk), in the item's OWN session and only on a tap. What herdr or an agent wrote is a text node
// or goes through the existing markdown renderer. Nothing here polls.
// [lc116] "This session" or "All sessions" (in the address); what could not be read is named, and only a complete read says that nothing waits.
import { useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { noneWaiting, type Waiting } from "../agents/agentslogic.ts";
import { WaitingRequests } from "../agents/Waiting.tsx";
import { ageOf, ageText } from "../age.ts";
import { Ago } from "../Ago.tsx";
import { composerState } from "../composer.ts";
import { Markdown } from "../Markdown.tsx";
import { owner, ownerName } from "../owner.ts";
import { OwnerAvatar } from "../OwnerAvatar.tsx";
import { paneKey } from "../panes.ts";
import { pokeQueue } from "../queueview.ts";
import { replyView } from "../replyview.ts";
import { deliverablesHref, roomDecisionsHref, roomHref, tabHref } from "../route.ts";
import { useSignal } from "../useSignal.ts";
import { Choices } from "../work/parts.tsx"; // also loads work.css, where the segmented switch is styled
import { retryReads } from "../work/workclient.ts";
import { AskActions } from "./AskActions.tsx";
import { draftAnswers, tapAsk, tapGuard } from "./askhide.ts";
import { askAnswerText } from "./askview.ts";
import { groupsOf, guardKey, whoOf, type Coverage, type Decision } from "./decisions.ts";
import { goToAgent } from "./openagent.ts";
import { avatarUrl } from "./personas.ts";
import { personasOf, type Card } from "./roomview.ts";

const GAPS_ON_PHONE = 3;
const kindText = (d: Decision): string => d.kind === "ask" ? "Question" : d.kind === "blocked" ? "Needs approval in the terminal" : d.result!.changes ? "Result: changes requested" : "Result to review";

export function DecisionInbox({ session, all, items, coverage, others, cards, trees, now, narrow, assistants, onOpen }: { session: string; all: boolean; items: readonly Decision[]; coverage: Coverage; others: number; cards: Card[]; trees: ReadonlyMap<string, SessionTree>; now: number; narrow: boolean; /** requests from assistants that wait, in this scope */ assistants: Waiting; onOpen: (c: Card, back: string) => void }) {
  const cs = useSignal(composerState);
  const me = useSignal(owner);
  const [guard] = useState(tapGuard);
  const [everyGap, setEveryGap] = useState(false);
  const known = coverage.state === "complete";
  const tappable = guard(guardKey(items, known, all, coverage.lines.length, others > 0)); // a list that moved under the finger takes no answer for a moment
  const groups = groupsOf(items);
  const gaps = narrow && !everyGap ? coverage.lines.slice(0, GAPS_ON_PHONE) : coverage.lines;
  const ownWords = (of: string, pane: string, list: readonly Decision[]): void => { // the mission page's way: the draft, then that session's lead drawer with its composer focused
    draftAnswers(of, pane, list.map((d) => d.ask!));
    goToAgent(of, pane, false, undefined, true);
  };
  const item = (d: Decision) => {
    const i = items.indexOf(d);
    const tree = trees.get(d.session);
    const here = d.session === session;
    const card = here && d.pane !== undefined ? cards.find((c) => c.paneId === d.pane) : undefined;
    const pane = d.pane === undefined ? undefined : tree?.panes[d.pane];
    const who = whoOf(d.kind, card?.persona ?? (tree === undefined || d.pane === undefined ? undefined : personasOf(tree).get(d.pane)), pane, d.session);
    const said = d.result?.member ?? d.lead; // another session's records say who it was
    const name = said?.name ?? card?.label ?? who.name;
    const age = ageOf({ since: d.since } as Parameters<typeof ageOf>[0], now);
    const mine: typeof cs = d.pane !== undefined && cs.key === paneKey(d.session, d.pane) ? cs : { status: "idle" };
    const rv = replyView({ status: mine.status, text: "", unbound: false, paneStatus: pane?.status, ...(pane?.agent !== undefined ? { paneAgent: pane.agent } : {}), ...(mine.source === "chip" && mine.chip !== undefined ? { source: "chip" as const, chip: mine.chip } : {}) });
    const off = rv.chipsDisabled || cs.status === "sending"; // one prompt at a time, so no button may look as if it would send another [lc116 D1.10]
    const options = d.kind === "ask" && d.pane !== undefined ? d.ask!.options ?? [] : [];
    return (
      <li key={d.key} class="r-dec-item" data-testid={`decision-${i}`}>
        <img class="r-av is-idle" src={avatarUrl(said !== undefined ? { file: said.avatar } : who.persona)} alt="" width={40} height={40} draggable={false} />
        <div class="r-dec-body">
          <p class="r-dec-kind">{kindText(d)}</p>
          <p class="r-dec-who"><b dir="auto">{name}</b><span class="r-dec-to"><span aria-hidden="true">→</span><span class="r-visually-hidden">to</span><OwnerAvatar size={20} /><span dir="auto">{ownerName(me)}</span></span>{age !== undefined && <span class="r-dim"><Ago at={d.since} text={age < 60_000 ? "Waiting since just now" : `Waiting ${ageText(age)}`} /></span>}</p>
          {d.kind === "ask" && <div class="r-dec-q" dir="auto"><Markdown text={d.ask!.text} /></div>}
          {d.kind === "blocked" && <p class="r-dec-q">Blocked, waiting for your approval.</p>}
          {d.kind === "result" && <p class="r-dec-q" dir="auto">{d.result!.title}</p>}
          {d.ask?.task !== undefined && <p class="r-dim" dir="auto">{`Re: ${d.ask.task}`}</p>}
          {d.unreachable && !d.stopped && <p class="r-dim">Its lead cannot be reached from here.</p>}
          {d.stopped && <p class="r-dim">{d.kind === "result" ? "This session is not running. Start it to review the result." : "This session is not running."}</p>}
          <div class="r-dec-act">
            {d.kind === "blocked" && pane?.tabId && <a class="r-btn is-primary" data-testid={`decision-terminal-${i}`} href={tabHref(d.session, pane.tabId, pane.paneId)}>Open live terminal</a>}
            {d.kind === "result" && !d.stopped && <a class="r-btn is-primary" data-testid={`decision-review-${i}`} href={deliverablesHref(d.session, d.result!.id)}>Review result</a>}
            {options.map((t, n) => <button key={`${n}:${t}`} type="button" class="r-btn" data-testid={`decision-option-${i}-${n}`} dir="auto" disabled={off} onClick={() => { if (tappable()) tapAsk(d.session, d.pane!, d.ask!, askAnswerText(d.ask!, t)); }}>{t}</button>)}
            {d.unreachable && !d.stopped && <button type="button" class="r-btn" data-testid={`decision-session-${i}`} onClick={() => { location.hash = roomHref(d.session); }}>Open session</button>}
            {d.kind === "ask" && <AskActions session={d.session} ask={d.ask!} ownId={`decision-own-${i}`} doneId={`decision-done-${i}`} tappable={tappable} onOwnWords={d.pane !== undefined ? () => ownWords(d.session, d.pane!, [d]) : undefined} />}
            {d.pane !== undefined && (here
              ? card !== undefined && <button type="button" class="r-link" data-testid={`decision-open-${i}`} onClick={() => onOpen(card, `decision-open-${i}`)}>Open conversation</button>
              : <button type="button" class="r-link" data-testid={`decision-open-${i}`} onClick={() => goToAgent(d.session, d.pane!, false)}>Open conversation</button>)}
          </div>
          {mine.status === "failed" && mine.reason !== undefined && <p class="error" role="alert" data-testid={`decision-error-${i}`}>{mine.reason}</p>}
          {options.length > 0 && rv.chipsDisabled && (rv.note ?? rv.chipNote) !== undefined && <p class="r-dim" role="status">{rv.note ?? rv.chipNote}</p>}
        </div>
      </li>
    );
  };
  return (
    <section class="r-dec" data-testid="decision-inbox" aria-label="Decisions">
      <Choices variant="segmented" testid="decision-scope" label="Which sessions" options={[{ id: "one", label: "This session" }, { id: "all", label: "All sessions" }]} value={all ? "all" : "one"} onChange={(v) => { location.hash = roomDecisionsHref(session, v === "all"); }} />
      <p class="r-dim">{`Open questions, results to review and blocked agents of ${all ? "all sessions" : sanitizeLabel(session)}.`}</p>
      {others > 0 && <p class="r-dec-note">{`${others} blocked agent${others === 1 ? "" : "s"} in other sessions. `}<a class="r-link" data-testid="decision-show-all" href={roomDecisionsHref(session, true)}>Show all sessions</a></p>}
      {(all || !known) && (
        <div class="r-dec-gaps" data-testid={all ? "decision-coverage" : undefined}>
          {all ? <p role="status">{coverage.head}</p> : <p class="r-dec-note" role="status" data-testid="decision-unknown">Not everything can be read right now.</p>}
          {gaps.length > 0 && (
            <ul>
              {gaps.map((l) => (
                <li key={`${l.session}:${l.text}`}>
                  {l.session !== undefined && <><bdi>{sanitizeLabel(l.session)}</bdi>{": "}</>}{l.text}
                  {l.retry && <> <button type="button" class="r-link" data-testid="decision-retry" onClick={() => { retryReads(l.session!); if (l.session === session) pokeQueue(); }}>Try again</button></>}
                </li>
              ))}
            </ul>
          )}
          {gaps.length < coverage.lines.length && <button type="button" class="r-link" data-testid="decision-coverage-all" onClick={() => setEveryGap(true)}>Show all</button>}
        </div>
      )}
      <WaitingRequests {...assistants} />
      {items.length === 0 && known && noneWaiting(assistants) && <p class="r-none" data-testid="decision-empty">{!all ? <>No recorded questions, results or blocked agents.</> : coverage.sessions === 1 ? "Nothing waits for you in this session." : `Nothing waits for you in these ${coverage.sessions} sessions.`}</p>}
      {items.length === 0 && all && coverage.state === "gaps" && assistants.rows.length === 0 && <p class="r-none" data-testid="decision-empty">Nothing found in what could be read. This is not an all-clear.</p>}
      {groups.some((g) => g.items.filter((d) => d.kind === "ask").length >= 2) && <p class="r-dec-note" data-testid="decision-closes-all">Each answer closes only its own question.</p>}
      {groups.map((g) => {
        const asked = g.items.filter((d) => d.kind === "ask");
        const leadPane = asked[0]?.pane; // one session's questions go to its one lead, or none has a pane
        return (
          <div key={g.session} class="r-dec-group" data-session={g.session}>
            {all && <h2><bdi>{sanitizeLabel(g.session)}</bdi> <span class="r-dim">{`${g.items.length} waiting`}</span></h2>}
            {asked.length >= 2 && leadPane !== undefined && <button type="button" class="r-btn" data-testid="decision-answer-all" onClick={() => ownWords(g.session, leadPane, asked)}>Answer all together</button>}
            <ul class="r-dec-list">{g.items.map(item)}</ul>
          </div>
        );
      })}
    </section>
  );
}
