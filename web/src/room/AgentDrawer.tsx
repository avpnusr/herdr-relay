// The detail drawer of one agent [lc62 B1; lc74]: a modal panel on the right, beside the room scroller. A fixed header, tabs, strip and foot around the ONE scrolling body (.r-body).
// Everything from herdr or the agent is a text node.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentStatus, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { ageLabel, holdLastMessage, lastMessageOf, lastMessages, viewOf } from "../lastmessage.ts";
import { Markdown } from "../Markdown.tsx";
import { panelOpen } from "../panelstate.ts";
import { tabHref } from "../route.ts";
import { threadOf, threads } from "../threadstore.ts";
import { useLatest } from "../useLatest.ts";
import { useSignal } from "../useSignal.ts";
import { ActivityTab } from "./ActivityTab.tsx";
import type { CardMsgLabel } from "./cardlines.ts";
import { ConversationView, useThreadHold } from "./ConversationView.tsx";
import { overviewScrollTop, trapIndex } from "./drawer.ts";
import { DrawerFoot } from "./DrawerFoot.tsx";
import { DrawerHeader, type DrawerPop, type DrawerTab } from "./DrawerHeader.tsx";
import type { Handoff } from "./handoffmodel.ts";
import { OverviewTab } from "./OverviewTab.tsx";
import type { Card } from "./roomview.ts";
import { TaskStrip } from "./TaskStrip.tsx";
import type { CardTask } from "./taskview.ts";
import { useModalLock } from "./useModalLock.ts";
import { drawerPlace, savePlace } from "./useReadingPosition.ts";
import { useVisualHeight } from "./useVisualHeight.ts";

const FOCUSABLE = 'a[href], button:not([disabled]), summary, textarea, input:not([disabled]), [tabindex]:not([tabindex="-1"])';
const TABS: ReadonlyArray<readonly [DrawerTab, string]> = [["conversation", "Conversation"], ["overview", "Overview"], ["activity", "Activity"]];

export function AgentDrawer({ card, session, tabId, tree, feed, queue, cards, handoffs, asks, timeline, msgs, task, leadName, now, canMsg, narrow, initialTab = "conversation", autoFocus = false, back, request, latest = false, wide, onWide, paneStatus, paneAgent, onClose }: { card: Card; session: string; tabId: string; tree: SessionTree; feed: FeedState | undefined; queue: QueueAnswer | undefined; cards: readonly Card[]; handoffs: readonly Handoff[]; asks: readonly AskView[]; timeline?: TimelineAnswer; msgs?: { from?: CardMsgLabel; to?: CardMsgLabel }; task?: CardTask; leadName: string; now: number; canMsg: boolean; narrow: boolean; initialTab?: DrawerTab; autoFocus?: boolean; back: string; request: number; latest?: boolean; wide: boolean; onWide: (wide: boolean) => void; paneStatus: AgentStatus | undefined; paneAgent?: string; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [place] = useState(() => drawerPlace(session, card.paneId, latest ? initialTab : undefined)); // the reader's places, over tab switches and over close and reopen
  place.tab = tab;
  const [write, setWrite] = useState(autoFocus); // the composer takes the focus: a Message action
  useEffect(() => { if (write) setWrite(false); }, [write]); // once: a composer that mounts again later must not grab it (the agent worked, then finished)
  const [details, setDetails] = useState(0); // > 0: Overview shows its technical details
  const [stripCollapsed, setStripCollapsed] = useState(false); // the task strip's state, kept while the drawer stays open
  const [pop, setPop] = useState<DrawerPop>(undefined); // ONE popover at a time (lc74 T8, T9a)
  const [expanded, setExpanded] = useState(false);
  const pane = card.paneId;
  const thread = threadOf(useSignal(threads), session, pane);
  const entries = thread?.status === "loading" ? undefined : thread?.entries;
  const entry = lastMessageOf(useSignal(lastMessages), session, pane);
  const last = entry?.status === "ok" && entry.text !== "" ? entry : undefined;
  const lastView = last !== undefined ? viewOf(last) : undefined;
  const open = expanded && lastView !== undefined && !lastView.fits;
  const askBelow = tab === "conversation" && canMsg; // the foot shows the question: not twice
  const show = (to: DrawerTab, withDetails = false): void => {
    if (body.current !== null) savePlace(body.current, place);
    setTab(to); setWrite(false); setDetails(withDetails ? details + 1 : 0); setPop(undefined);
  };
  const seen = useRef(request);
  useLayoutEffect(() => { // only a NEW request moves the open drawer (a push tap for this agent wins over the tab the reader picked); a plain re-render never does
    if (request === seen.current) return;
    seen.current = request;
    if (tab !== initialTab) show(initialTab);
    if (latest) {
      drawerPlace(session, card.paneId, initialTab);
      if (tab === initialTab && body.current !== null) body.current.scrollTop = initialTab === "conversation" ? body.current.scrollHeight : 0;
    }
    if (autoFocus) setWrite(true);
  }, [request]);
  useLayoutEffect(() => () => { if (body.current !== null) savePlace(body.current, place); }, []); // closed or left for the terminals
  const toOverview = (): void => { place.overviewTop = 0; show("overview"); root.current?.querySelector<HTMLElement>("#r-tab-overview")?.focus(); }; // from the strip or the question: what was tapped goes
  const toConversation = (row?: string): void => {
    if (row !== undefined) Object.assign(place.reading, { stuck: false, anchor: { key: row, offset: 0, scrollTop: 0 } }); // that message at the top
    show("conversation"); root.current?.querySelector<HTMLElement>("#r-tab-conversation")?.focus(); };
  const tabKey = (e: KeyboardEvent): void => {
    const i = TABS.findIndex(([id]) => id === tab);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    const id = TABS[(to + TABS.length) % TABS.length]![0];
    show(id);
    root.current?.querySelector<HTMLElement>(`#r-tab-${id}`)?.focus();
  };
  // the wheel over the head, the tabs, the strip or the foot moves the body, so the pointer's place does not matter
  const onWheel = (e: WheelEvent): void => {
    const el = body.current;
    const t = e.target as HTMLElement;
    if (el === null || e.ctrlKey || el.contains(t) || (t.tagName === "TEXTAREA" && t.scrollHeight > t.clientHeight)) return;
    el.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  };

  useThreadHold(session, pane); // for every tab: a switch never reloads the conversation
  useLayoutEffect(() => { // the conversation and Activity place themselves (useReadingPosition.ts); the technical details are the last thing of Overview
    const el = body.current;
    if (el !== null && tab === "overview") el.scrollTop = overviewScrollTop(place.overviewTop, details, el.scrollHeight);
  }, [tab, details]);
  useModalLock(root, back);
  useVisualHeight(root, narrow);
  useLayoutEffect(() => {
    if (!autoFocus || !canMsg) closeBtn.current?.focus(); // opened by the Message action: the composer takes the focus instead, if there is one
  }, [pane]);
  useEffect(() => holdLastMessage(session, pane), [session, pane]); // counted: the hero may show the same pane
  const panel = useSignal(panelOpen); // "Open diagnostics": the panel closes back to the menu (the shell's own targets are inert behind the drawer)
  const hadPanel = useRef(false);
  useEffect(() => {
    if (panel) { hadPanel.current = true; return; }
    if (!hadPanel.current) return;
    hadPanel.current = false;
    root.current?.querySelector<HTMLElement>('[data-testid="room-drawer-menu"]')?.focus();
  }, [panel]);
  const popRef = useLatest(pop);
  const closeRef = useLatest(onClose); // the listener below is attached once: a new onClose identity each render would leave a window without one; a layout effect: attached with the DOM, so an Escape right after the first paint works
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (panelOpen.get()) return; // the settings panel lies over the drawer and has its own keys
      if (e.key === "Escape" && popRef.current !== undefined) { e.preventDefault(); setPop(undefined); return; } // a popover first, then the drawer
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== "Tab" || root.current === null) return;
      const els = [...root.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const to = trapIndex(els.indexOf(document.activeElement as HTMLElement), els.length, e.shiftKey);
      if (to !== undefined) { e.preventDefault(); els[to].focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const age = last !== undefined ? ageLabel(last.at, nowMs()) : undefined;
  const lastMessage = last !== undefined && lastView !== undefined ? (
    <div class="r-dmsg" data-testid="room-drawer-last">
      <div class={`r-dmsg-text${open || lastView.fits ? " is-open" : ""}`} id="r-drawer-last"><Markdown text={open ? lastView.full : lastView.text} links={open || lastView.fits} /></div>
      {age !== undefined && <small>{age}</small>}
      {!lastView.fits && <button type="button" class="r-link" aria-expanded={open} aria-controls="r-drawer-last" onClick={() => setExpanded(!open)}>{open ? "Show less" : "Show all"}</button>}
    </div>
  ) : <p class="r-dp r-dim">No message yet</p>;
  return (
    <>
      <div class="r-scrim" data-testid="room-drawer-scrim" onClick={onClose} />
      <div class={`r-drawer${wide ? " is-wide" : ""}`} ref={root} role="dialog" aria-modal="true" aria-labelledby="r-drawer-title" data-testid="room-drawer" onWheel={onWheel}>
        <DrawerHeader card={card} session={session} tabId={tabId} narrow={narrow} closeRef={closeBtn} wide={wide} onWide={onWide} queue={queue} pop={pop} onPop={setPop} onTab={show} onDetails={() => show("overview", true)} onClose={onClose} />
        <div class="r-dt" role="tablist" aria-label={`${card.label}: views`} onKeyDown={tabKey}>
          {TABS.map(([id, name]) => <button key={id} type="button" role="tab" id={`r-tab-${id}`} data-testid={`room-drawer-tab-${id}`} aria-selected={tab === id} aria-controls="r-drawer-body" tabIndex={tab === id ? 0 : -1} onClick={() => show(id)}>{name}</button>)}
        </div>
        {tab !== "overview" && <TaskStrip card={card} session={session} tabId={tabId} leadName={leadName} now={now} {...(asks[0] !== undefined && !askBelow ? { ask: asks[0].text } : {})} collapsed={stripCollapsed} onToggle={() => setStripCollapsed(!stripCollapsed)} onOpen={toOverview} />}
        {/* keyed by the tab: each view starts at its own beginning (the conversation then goes to its latest message) */}
        <div key={tab} class="r-body" ref={body} id="r-drawer-body" role="tabpanel" aria-labelledby={`r-tab-${tab}`} tabIndex={0} data-testid="room-drawer-body">
          <div class="r-body-in">
            {tab === "conversation" && <ConversationView session={session} pane={pane} tree={tree} feed={feed} label={card.label} position={place.reading} fallback={lastView !== undefined ? lastMessage : undefined} />}
            {tab === "activity" && <ActivityTab position={place.activity} onConversation={toConversation} card={card} session={session} cards={cards} now={now} {...(queue?.state === "ok" && queue.assignments !== undefined ? { assignments: queue.assignments } : {})} handoffs={handoffs} {...(entries !== undefined ? { entries } : {})} tree={tree} {...(feed !== undefined ? { feed } : {})} {...(timeline !== undefined ? { timeline } : {})} />}
            {/* a new key per "View technical details": the details open again after the owner closed them */}
            {tab === "overview" && <OverviewTab key={details} onConversation={() => toConversation()} card={card} session={session} now={now} leadName={leadName} cards={cards} handoffs={handoffs} queue={queue} {...(task !== undefined ? { task } : {})} {...(msgs !== undefined ? { msgs } : {})} asks={asks.map((a) => a.text)} terminalHref={tabHref(session, tabId, pane)} detailsOpen={details > 0} />}
          </div>
        </div>
        <DrawerFoot card={card} session={session} tabId={tabId} tab={tab} canMsg={canMsg} autoFocus={write} paneStatus={paneStatus} paneAgent={paneAgent} asks={asks} pop={pop} onPop={setPop} onWrite={() => { show("conversation"); setWrite(true); }} onOverview={toOverview} />
      </div>
    </>
  );
}
