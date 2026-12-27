// The hero of the Team Room [lc62 C3a]: what needs you NOW (a finished lead's question, a blocked agent, the lead's explicit ask with its options [lc67 p5]) and a pager for several; with nothing to answer it renders nothing (the briefing carries the calm summary [lc67 D5]).
// The ONE inline composer mounts in the slot below the reply, only while the hero owns it [C3b]. Everything from herdr or the agent is a text node.
import { Ago } from "../Ago.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { composerState, draftOf, sendQuick } from "../composer.ts";
import { ageLabel, holdLastMessage, lastMessageOf, lastMessages } from "../lastmessage.ts";
import { ageText } from "../age.ts";
import { paneKey } from "../panes.ts";
import { nowMs } from "../clock.ts";
import { feedOf, feeds } from "../feedstore.ts";
import { pokeQueue, queueAnswer } from "../queueview.ts";
import { quickReplies } from "../quickreplies.ts";
import { replyView } from "../replyview.ts";
import { tabHref } from "../route.ts";
import { settingsLoaded } from "../sessionorder.ts";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import { Icon } from "./Icon.tsx";
import { RoomComposer } from "./RoomComposer.tsx";
import { AskActions } from "./AskActions.tsx";
import { DraftToAssignment } from "./DraftToAssignment.tsx";
import { draftAnswers, tapGuard, tapAsk } from "./askhide.ts";
import { askAnswerText, askKeyOf, asksPending } from "./askview.ts";
import { cardOfMember } from "./roomwork.ts";
import { roleLine } from "./rolelabel.ts";
import { chatMode, heroView, questionOf, type Card, type HeroItem } from "./roomview.ts";
import { Markdown } from "../Markdown.tsx";
import { mdPlain } from "../md.ts";

/** How long the hero waits for the lead's own answers before it shows the saved replies [lc76]: an old server or a lost feed must not hold them back. */
const ASKS_WAIT_MS = 4_000;

/** Several asks share the lead's pane: the pane alone does not name an item. */
const keyOf = (i: HeroItem): string => (i.kind === "ask" ? `ask:${i.ask?.id}:${i.ask?.since}` : i.kind === "review" ? `review:${i.review?.id}` : `${i.kind}:${i.paneId}`);
const needsOf = (i: HeroItem, card: Card): string => (i.kind === "review" ? (i.review?.changes === true ? "Changes requested" : "Ready for your review") : i.kind === "blocked" ? "Needs your approval" : i.kind === "ask" || card.state === "input" ? "Needs your answer" : "Finished");

/** `items` is the room page's ONE hero list (heroItemsFor: asks, blocked agents, finished leads); several asks share the lead's pane, so an item is never keyed by its pane alone. */
export function AttentionCard({ tree, cards, session, items, now, openId, focusPane, narrow = false, onReply, leadPane }: { tree: SessionTree; cards: Card[]; session: string; items: readonly HeroItem[]; now: number; openId?: string; focusPane?: string; narrow?: boolean; onReply?: (paneId: string) => void; leadPane?: string }) {
  const last = useSignal(lastMessages);
  const quick = useSignal(quickReplies);
  const ready = useSignal(settingsLoaded); // before the first `settings` push the list is the starters, not the owner's: no chips
  const cs = useSignal(composerState);
  const held = useRef<{ key?: string; at: number; picked?: boolean }>({ at: 0 }); // the item being read: a new request lands on top and must not replace it [lc90]; `picked`: the owner opened it
  const box = useRef<HTMLElement>(null);
  const [, redraw] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const [guard] = useState(tapGuard);
  const [itemGuard] = useState(() => tapGuard(undefined, false)); // the saved replies SEND: a `done` item takes the answered ask's place
  const [openText, setOpenText] = useState(false);
  const [composeFor, setComposeFor] = useState<string | undefined>(undefined); // a push tap: the composer of this pane takes the focus once
  const found = items.findIndex((i) => keyOf(i) === held.current.key);
  let at = found >= 0 ? found : Math.max(0, Math.min(held.current.at, items.length - 1)); // gone (answered): the item now in its place
  const picked = found >= 0 && held.current.picked === true;
  // a finished item that asks nothing gives way to a request, unless the owner opened it, is in the card or has text written for it there
  const isRequest = (i: HeroItem): boolean => i.kind !== "done" || cards.find((c) => c.paneId === i.paneId)?.state === "input";
  const shown = items[at];
  if (shown !== undefined && !picked && !isRequest(shown)) {
    const busy = box.current?.contains(document.activeElement) === true || (chatMode(narrow, shown) === "inline" && draftOf(session, shown.paneId).text.trim() !== "");
    const first = items.findIndex(isRequest);
    if (!busy && first >= 0) at = first;
  }
  const item = items[at];
  held.current = { ...(item !== undefined ? { key: keyOf(item) } : {}), at, picked };
  const pick = (i: number): void => { held.current = { key: keyOf(items[i]!), at: i, picked: true }; redraw((n) => n + 1); };
  const cardFor = (i: HeroItem): Card | undefined => (i.review !== undefined ? cardOfMember(cards, session, i.review.member) : cards.find((c) => c.paneId === i.paneId));
  const paneId = item?.paneId;
  const kind = item?.kind;
  const itemKey = item === undefined ? undefined : keyOf(item);
  // only the shown, finished item holds the message (a blocked one never shows one); the drawer and the phone chat hold the same key too: the last release clears
  useEffect(() => (paneId === undefined || kind !== "done" ? undefined : holdLastMessage(session, paneId)), [session, paneId, kind]);
  useEffect(() => setOpenText(false), [itemKey]);
  const itemTappable = itemGuard(item === undefined ? undefined : itemKey);
  // a lead that just finished [lc76]: ask the queue at once, and hold the saved replies until we know it brought no answers of its own
  const waitKey = kind === "done" ? `${session}:${paneId}:${tree.panes[paneId!]?.since}` : undefined;
  const appeared = useRef(new Map<string, number>()); // per item, so paging back and forth asks and waits only once per finish
  if (waitKey !== undefined && !appeared.current.has(waitKey)) appeared.current.set(waitKey, nowMs());
  const [gaveUp, setGaveUp] = useState<ReadonlySet<string>>(new Set<string>());
  const qa = useSignal(queueAnswer);
  const feed = feedOf(useSignal(feeds), session);
  const pending = waitKey !== undefined && !gaveUp.has(waitKey) && asksPending(qa, session, feed, paneId!, appeared.current.get(waitKey)!);
  useEffect(() => {
    if (!pending) return;
    pokeQueue();
    const t = setTimeout(() => setGaveUp((s) => new Set(s).add(waitKey!)), ASKS_WAIT_MS);
    return () => clearTimeout(t);
  }, [waitKey, pending]);
  useEffect(() => { // the pager goes to the tapped item (RoomPage clears focusPane right after this commit)
    const i = focusPane === undefined ? -1 : items.findIndex((x) => x.paneId === focusPane && x.kind !== "blocked");
    if (i >= 0) { pick(i); setComposeFor(focusPane); }
  }, [focusPane]);
  useEffect(() => { if (composeFor !== undefined && composeFor === paneId) setComposeFor(undefined); }, [composeFor, paneId]); // the composer mounted with the focus: once

  if (item === undefined) return null; // nothing needs you: the briefing above says how the team is (Briefing.tsx)
  const card = cardFor(item);
  if (card === undefined) return null;
  const role = roleLine(card.label, card.roleName ?? card.role);
  const v = heroView(item, last, ready ? quick : [], card.label);
  const mine: typeof cs = cs.key === paneKey(session, item.paneId) ? cs : { status: "idle" };
  const rv = replyView({ status: mine.status, text: "", unbound: false, paneStatus: tree.panes[item.paneId]?.status, ...(tree.panes[item.paneId]?.agent !== undefined ? { paneAgent: tree.panes[item.paneId].agent } : {}), ...(mine.source === "chip" && mine.chip !== undefined ? { source: "chip" as const, chip: mine.chip } : {}) });
  const chipsDisabled = rv.chipsDisabled || cs.status === "sending"; // one prompt at a time, whoever it goes to [lc116 D1.10]
  const ask = item.kind === "ask" ? item.ask : undefined;
  const tappable = guard(ask === undefined ? undefined : askKeyOf(ask));
  const needs = needsOf(item, card);
  const messageOf = (i: HeroItem) => { const m = lastMessageOf(last, session, i.paneId); return m?.status === "ok" ? m : undefined; };
  /** Since when an item waits; no recorded time = undefined, never a guess. */
  const waited = (i: HeroItem, c: Card): { at: number; text: string } | undefined => {
    if (i.kind === "review") return undefined; // the record does not say since when
    if (i.kind === "ask" && i.ask !== undefined) return { at: i.ask.since, text: `Asked ${ageLabel(i.ask.since, now) ?? "a while ago"}` };
    const asking = i.kind === "done" && c.state === "input"; // the lead's question: the time of its message
    const since = asking ? messageOf(i)?.at : tree.panes[i.paneId]?.since;
    const age = ageLabel(since, now);
    if (since === undefined || age === undefined) return undefined;
    if (i.kind !== "blocked") return { at: since, text: `${asking ? "Asked" : "Finished"} ${age}` };
    const d = ageText(now - since);
    return { at: since, text: d === "now" ? "Just started waiting" : `Waiting ${d}` };
  };
  const when = waited(item, card);
  const task = item.kind === "blocked" ? card.cs?.task : undefined;
  const working = task !== undefined && task.title.trim() !== "" && task.title !== task.task ? task.title : undefined; // a bare task id is no title
  /** The one-line headline of a row; a finished agent whose message is not loaded has none. */
  const headlineOf = (i: HeroItem): string | undefined => {
    if (i.kind === "ask") return i.ask?.text;
    if (i.review !== undefined) return i.review.title;
    if (i.kind === "blocked") return "Waiting for your approval in the terminal";
    const m = messageOf(i);
    return m === undefined ? undefined : questionOf(m.text).headline || undefined;
  };
  const tabId = tree.panes[item.paneId]?.tabId;
  const mode = chatMode(narrow, item);
  const go = (d: number) => pick((at + d + items.length) % items.length);
  const onPagerKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
  };
  return (
    <section ref={box} class="r-hero" data-testid="room-hero" aria-label={needs}>
      <div class="r-hero-art"><Avatar card={card} size={220} /></div>
      <div class="r-hero-body">
        <div class="r-hero-who"><b>{card.label}</b>{role !== undefined && <span>· {role}</span>}<span class={`r-chip ${item.kind === "blocked" ? "r-s-blocked" : item.kind === "review" ? "r-s-input" : ask !== undefined ? "r-s-ask" : card.state === "input" ? "r-s-input" : "r-s-done"}`}><i aria-hidden="true" />{needs}</span>
          {items.length > 1 && (
            <div class="r-pager" data-testid="room-hero-pager" onKeyDown={onPagerKey}>
              <button type="button" aria-label="Previous request" onClick={() => go(-1)}>‹</button>
              <span>{at + 1} of {items.length}</span>
              <button type="button" aria-label="Next request" onClick={() => go(1)}>›</button>
            </div>
          )}
        </div>
        <div class="r-hero-head" aria-live="polite"><h2 dir="auto">{ask !== undefined ? `“${v.headline}”` : v.headline}</h2></div>
        {(when !== undefined || working !== undefined) && (
          <p class="r-hero-ask-meta">
            {ask?.task !== undefined && <span data-testid="room-hero-ask-task" dir="auto">{`Re: ${ask.task}`}</span>}
            {working !== undefined && <span data-testid="room-hero-task" dir="auto">{`Working on: ${working}`}</span>}
            {when !== undefined && <span data-testid={ask !== undefined ? "room-hero-ask-when" : "room-hero-when"}><Ago at={when.at} text={when.text} /></span>}
          </p>
        )}
        {ask !== undefined && v.kind === "reply" && ( // the lead's own options: their own group, never the owner's saved replies; the first is styled primary but takes no focus
          <>
            <div key={askKeyOf(ask)} class="r-hero-ask" role="group" aria-label="Answer options">
              {v.quick.map((t, i) => <button key={`${i}:${t}`} type="button" class={`r-btn${i === 0 ? " is-primary" : ""}`} data-testid="room-hero-ask-option" dir="auto" disabled={chipsDisabled || !ready} onClick={() => { if (tappable()) tapAsk(session, item.paneId, ask, askAnswerText(ask, t)); }}>{t}</button>)}
              <AskActions session={session} ask={ask} ownId="room-hero-ask-own" doneId="room-hero-ask-done" tappable={tappable} onOwnWords={() => {
                if (mode === "inline") box.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus(); // inside the tap: a phone opens its keyboard only then
                draftAnswers(session, item.paneId, [ask]);
                if (mode === "chat") onReply?.(item.paneId);
              }} />
            </div>
            {chipsDisabled && (rv.note ?? rv.chipNote) !== undefined && <p class="r-hero-ask-note" data-testid="room-hero-ask-note" role="status">{rv.note ?? rv.chipNote}</p>}
          </>
        )}
        {item.review !== undefined ? (
          <a class="r-btn is-primary r-hero-reply" data-testid="room-hero-review" href={item.review.href}>Review result</a>
        ) : v.kind === "terminal" ? (
          tabId !== undefined && <a class="r-btn is-primary" data-testid="room-hero-terminal" href={tabHref(session, tabId, item.paneId)}><Icon name="terminal" />Open live terminal</a>
        ) : (
          <>
            {v.rest !== "" && (
              <div class="r-hero-ctx">
                <div class={`r-hero-rest${openText ? " is-open" : ""}`} id="r-hero-rest">{openText ? <Markdown text={v.rest} /> : mdPlain(v.rest)}</div>
                <button type="button" class="r-link" aria-expanded={openText} aria-controls="r-hero-rest" onClick={() => setOpenText(!openText)}>{openText ? "Show less" : "Show all"}</button>
              </div>
            )}
            {pending && (
              <p class="r-hero-wait" role="status" data-testid="room-hero-quick-wait">
                <Icon name="bolt" /><span>{`Looking for ${card.label}’s suggested answers…`}</span>
                <span class="r-hero-ghosts" aria-hidden="true"><i /><i /><i /></span>
              </p>
            )}
            {mode === "chat" && <button type="button" class="r-btn is-primary r-hero-reply" data-testid="room-hero-open-chat" onClick={() => onReply?.(item.paneId)}>{`Reply to ${card.label}`}</button>}
            {mode === "inline" && (
              <>
                {ask === undefined && !pending && v.quick.length > 0 && (
                  <div class="r-hero-quick" role="group" aria-label="Quick replies">
                    {v.quick.map((t, i) => <button key={`${i}:${t}`} type="button" class={`r-btn${i === 0 ? " is-primary" : ""}`} data-testid="room-hero-quick" dir="auto" disabled={chipsDisabled} onClick={() => { if (itemTappable()) sendQuick(session, item.paneId, t); }}>{t}</button>)}
                  </div>
                )}
                <div data-testid="room-hero-composer-slot">
                  {openId === undefined && <RoomComposer key={item.paneId} session={session} pane={item.paneId} label={card.label} paneStatus={tree.panes[item.paneId]?.status} paneAgent={tree.panes[item.paneId]?.agent} autoFocus={composeFor === item.paneId} />}
                  {openId === undefined && item.paneId === leadPane && <DraftToAssignment session={session} pane={item.paneId} />}
                </div>
              </>
            )}
          </>
        )}
        {items.length > 1 && (
          <>
            <button ref={toggle} type="button" class="r-btn r-hero-all" data-testid="room-hero-all" aria-expanded={listOpen} aria-controls={listOpen ? "r-hero-list" : undefined} onClick={() => setListOpen(!listOpen)}>{listOpen ? "Show less" : `Show all ${items.length}`}</button>
            {listOpen && (
              <ul class="r-hero-list" id="r-hero-list">
                {items.map((other, i) => {
                  const c = cardFor(other);
                  if (i === at || c === undefined) return null;
                  const head = headlineOf(other);
                  const t = waited(other, c);
                  return (
                    <li key={keyOf(other)}>
                      <button type="button" class="r-hero-item" data-testid="room-hero-item" onClick={() => { pick(i); setListOpen(false); toggle.current?.focus(); }}>
                        <Avatar card={c} size={40} />
                        <span><b dir="auto">{c.label}</b> · {needsOf(other, c)}</span>
                        {head !== undefined && <span dir="auto">{head}</span>}
                        {t !== undefined && <small>{t.text}</small>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
