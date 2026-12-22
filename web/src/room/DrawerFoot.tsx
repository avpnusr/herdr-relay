// The fixed foot of the agent drawer [lc74 T1, T9a]: in Conversation the pending ask, the quick replies behind one button and the room's ONE composer [M1]; elsewhere one button that leads to it.
// A quick reply only fills the field; an ask option sends on one tap, an explicit answer to a real question.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentStatus } from "../../../src/shared/protocol.ts";
import type { AskView } from "../../../src/shared/queueview.ts";
import { appendDraft, composerState, draftOf, draftVersion, promptBlock, setDraft } from "../composer.ts";
import { paneKey } from "../panes.ts";
import { quickReplies } from "../quickreplies.ts";
import { replyView } from "../replyview.ts";
import { tabHref } from "../route.ts";
import { settingsLoaded } from "../sessionorder.ts";
import { useSignal } from "../useSignal.ts";
import { tapGuard, tapAsk } from "./askhide.ts";
import { askAnswerText, askKeyOf } from "./askview.ts";
import type { DrawerPop, DrawerTab } from "./DrawerHeader.tsx";
import { Icon } from "./Icon.tsx";
import { RoomComposer } from "./RoomComposer.tsx";
import type { Card } from "./roomview.ts";

export function DrawerFoot({ card, session, tabId, tab, canMsg, autoFocus, paneStatus, paneAgent, asks, pop, onPop, onWrite, onOverview }: { card: Card; session: string; tabId: string; tab: DrawerTab; canMsg: boolean; autoFocus: boolean; paneStatus: AgentStatus | undefined; paneAgent?: string; asks: readonly AskView[]; pop: DrawerPop; onPop: (pop: DrawerPop) => void; onWrite: () => void; onOverview: () => void }) {
  const pane = card.paneId;
  const state = useSignal(composerState);
  useSignal(draftVersion);
  const ready = useSignal(settingsLoaded); // before the first `settings` push the list is the starters, not the owner's: no quick replies
  const chips = useSignal(quickReplies);
  const mine: typeof state = state.key === paneKey(session, pane) ? state : { status: "idle" };
  const chipsDisabled = replyView({ status: mine.status, text: "", unbound: false, paneStatus, ...(paneAgent !== undefined ? { paneAgent } : {}), ...(mine.source === "chip" && mine.chip !== undefined ? { source: "chip" as const, chip: mine.chip } : {}) }).chipsDisabled;
  const sent = mine.status === "sent" && (mine.source === "chip" || draftOf(session, pane).text === ""); // gone once the next message is being written
  const box = useRef<HTMLDivElement>(null);
  const quick = useRef<HTMLDivElement>(null);
  const quickBtn = useRef<HTMLButtonElement>(null);
  const was = useRef<DrawerPop>(undefined);
  const [guard] = useState(tapGuard);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = pop;
    if (before === "quick" && pop === undefined && (document.activeElement === null || document.activeElement === document.body)) quickBtn.current?.focus({ preventScroll: true }); // the focused reply is gone
  }, [pop]);
  useEffect(() => {
    if (pop !== "quick") return;
    const outside = (e: Event): void => { if (!(e.target instanceof Node && quick.current?.contains(e.target) === true)) onPop(undefined); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [pop, onPop]);
  const insert = (t: string): void => {
    box.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus(); // inside the tap: a phone opens its keyboard only then
    setDraft(session, pane, appendDraft(draftOf(session, pane).text, t));
    onPop(undefined);
  };

  const ask = asks[0]; // one at a time: an answered ask goes, the next one takes its place
  const tappable = guard(tab === "conversation" && canMsg && ask !== undefined ? askKeyOf(ask) : undefined);

  const terminal = <a class="r-link" href={tabHref(session, tabId, pane)}><Icon name="terminal" />Terminal</a>;
  // a blocked agent's Terminal link is in the task strip; Overview has no strip
  if (tab !== "conversation") return canMsg ? <div class="r-dfoot"><button type="button" class="r-btn" data-testid="room-drawer-message" onClick={onWrite}><Icon name="chat" />{`Message ${card.label}`}</button></div> : tab === "overview" && card.state === "blocked" ? <div class="r-dfoot">{terminal}</div> : null;
  if (!canMsg) {
    return (
      <div class="r-dfoot">
        <p class="r-dp r-dim">{promptBlock(paneStatus, paneAgent) ?? "This agent cannot be messaged right now."}</p>
        {card.state !== "blocked" && terminal}
      </div>
    );
  }
  return (
    <div class="r-dfoot">
      {ask !== undefined && (
        <div key={askKeyOf(ask)} class="r-dask" data-testid="room-drawer-ask">
          {/* cut to a few lines: the button leads to the full text */}
          <button type="button" class="r-dask-q" data-testid="room-drawer-ask-full" title={ask.text} onClick={onOverview}><span dir="auto">{ask.text}</span><Icon name="chevron-right" /></button>
          {ask.options !== undefined && (
            <div class="r-dask-opts" role="group" aria-label="Answer options">
              {ask.options.map((o, i) => <button key={`${i}:${o}`} type="button" class={`r-btn${i === 0 ? " is-primary" : ""}`} data-testid="room-drawer-ask-option" dir="auto" disabled={chipsDisabled || !ready} onClick={() => { if (tappable()) tapAsk(session, pane, ask, askAnswerText(ask, o)); }}>{o}</button>)}
            </div>
          )}
          {asks.length > 1 && <small>{`${asks.length - 1} more waiting`}</small>}
        </div>
      )}
      <div class="r-dmsgbox" data-testid="room-drawer-compose" ref={box}>
        {ready && chips.length > 0 && (
          <div class="r-dquick" ref={quick}>
            <button type="button" class="r-link" ref={quickBtn} data-testid="room-drawer-quick-open" aria-haspopup="true" aria-expanded={pop === "quick"} aria-controls={pop === "quick" ? "r-dquick" : undefined} onClick={() => onPop(pop === "quick" ? undefined : "quick")}><Icon name="bolt" />Quick replies</button>
            {pop === "quick" && (
              <div class="r-dquick-pop" id="r-dquick" role="group" aria-label="Quick replies">
                {chips.map((t, i) => <button key={`${i}:${t}`} type="button" data-testid="room-drawer-quick" dir="auto" title={t} onClick={() => insert(t)}><span>{t}</span></button>)}
              </div>
            )}
          </div>
        )}
        <RoomComposer drawer session={session} pane={pane} label={card.label} paneStatus={paneStatus} paneAgent={paneAgent} autoFocus={autoFocus} />
      </div>
      {/* always there, so that a screen reader hears the change */}
      <p class="r-dsent" role="status" data-testid={sent ? "reply-sent" : undefined}>{sent ? "Message sent" : ""}</p>
    </div>
  );
}
