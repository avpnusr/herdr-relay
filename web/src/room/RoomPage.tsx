// The Team Room page body [lc62 A5a, A5b; lc63 T1a-3]: header, the states (skeleton, empty, stopped, ready) and the roster. It fills the page slot of the Shell (Sidebar, banners and the queue loop are the Shell's).
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { nowMs } from "../clock.ts";
import { isAgentPane } from "../panes.ts";
import { PHONE_QUERY } from "../breakpoint.ts";
import { holdActivity } from "../activitystore.ts";
import { DONE_WINDOW_MS } from "../attention.ts";
import { lastMessages } from "../lastmessage.ts";
import { feedOf, feeds, holdFeed } from "../feedstore.ts";
import { queueAnswer } from "../queueview.ts";
import { useLatest } from "../useLatest.ts";
import { timelineSnapshot } from "../timeline.ts";
import { quotaGuard } from "../quotaguard.ts";
import { terminalsHref } from "../route.ts";
import { connection, sessions, sessionsLoaded, trees, usage } from "../store.ts";
import { useNow } from "../useNow.ts";
import { useMedia } from "../usemedia.ts";
import { useSignal } from "../useSignal.ts";
import { AgentDrawer } from "./AgentDrawer.tsx";
import { AttentionCard } from "./AttentionCard.tsx";
import { AwayPanel } from "./AwayPanel.tsx";
import { Briefing } from "./Briefing.tsx";
import { ROOM_FOCUS_EXPIRY_MS, roomFocus, roomTarget } from "./roomfocus.ts";
import { hiddenAsks, hiddenFor } from "./askhide.ts";
import { asksFor, heroItemsFor } from "./askview.ts";
import { canMessage, type Card } from "./roomview.ts";
import { cardLines, cardMsgLabels, leadNameOf } from "./cardlines.ts";
import { cardTask } from "./taskview.ts";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { cardsFor } from "./roomcards.ts";
import { onOpenAgent, takePendingAgent } from "./openagent.ts";
import { getRoomReturn, setRoomReturn } from "./roomreturn.ts";
import { drawerPlace } from "./useReadingPosition.ts";
import { drawerReturn, enterDrawer, leaveDrawer, onDrawerBack } from "./drawerhistory.ts";
import { useRoomTimeline } from "./roomtimeline.ts";
import { useHandoffs } from "./useHandoffs.ts";
import { MessagesView } from "./MessagesView.tsx";
import { RoomToast } from "./RoomToast.tsx";
import { Icon } from "./Icon.tsx";
import { avatarUrl, PERSONAS } from "./personas.ts";
import { RoomQueue } from "./RoomQueue.tsx";
import { roomState } from "./roomstate.ts";
import { Roster } from "./Roster.tsx";
import { Skeleton } from "./Skeleton.tsx";
import "./room.css";
import "./room-team.css";
import "./room-collab.css"; // after room-team.css: the panel beside Working now (lc67 E6)
import "./room-drawer.css"; // after room.css: the drawer shell (lc74)
import "./room-drawer-info.css";
import "./room-roster.css"; // the roster tiles and list (lc76 1b)
import "./usage-rings.css"; // the header usage rings (lc76 1c)

export function RoomPage({ session, view, onNewSession, dialogOpen = false }: { session: string; view?: "queue" | "messages"; onNewSession?: () => void; dialogOpen?: boolean }) {
  const conn = useSignal(connection);
  const list = useSignal(sessions);
  const loaded = useSignal(sessionsLoaded);
  const all = useSignal(trees);
  const tree = all.get(session);
  const qa = useSignal(queueAnswer);
  const q = qa?.session === session ? qa.a : undefined;
  useEffect(() => holdActivity(session), [session]); // counted, like the feed: the roster cards and the drawer read it, and they are on every view of the room, so it is held here
  useEffect(() => holdFeed(session), [session]); // counted: this page is the ONE hold site of the team message feed, for every view of the room
  useEffect(() => holdFeed(session), [session, tree?.instance]); // joins the hold above [lc76]: asks again when the tree arrives (before it nothing can be sent), never drops the data
  const feed = feedOf(useSignal(feeds), session);
  const [now] = useNow(30_000);
  const timeline = useRoomTimeline(); // the room holds the `today` loop once: the cards' models and the live panel read it
  const u = useSignal(usage);
  const guard = useSignal(quotaGuard);
  const last = useSignal(lastMessages); // the lead's last message (the briefing holds it): a lead that waits for an answer is a hero item and `input` [fx9]
  const hidden = hiddenFor(useSignal(hiddenAsks), session); // the asks the owner already answered here (a confirmed send), until the server drops them [lc67 p5]
  const cards = useMemo(() => cardsFor(tree, qa, session, now, { timeline, usage: u, guard, last, hidden, ...(feed !== undefined ? { feed } : {}) }), [tree, qa, session, now, timeline, u, guard, last, feed, hidden]); // the ONE set of cards: the roster, the hero, the toast, the chat and the drawer all read it
  const snap = useSignal(timelineSnapshot);
  const leadPane = feed?.session === session ? feed.leadPane : undefined;
  const handoffs = useHandoffs({ session, now, cards, ...(qa !== undefined ? { qa } : {}), ...(snap !== undefined ? { snap } : {}), ...(feed !== undefined ? { feed } : {}), ...(leadPane !== undefined ? { leadPane } : {}) }); // the ONE handoff model: the live panel (in the roster) and the drawer read it
  const handoffsLoaded = qa?.session === session; // the queue answer of THIS session has arrived (the timeline is global and may be there long before it): the first set is the baseline, it never animates
  const leadCard = useMemo(() => (leadPane === undefined ? undefined : cards.find((c) => c.paneId === leadPane)), [cards, leadPane]);
  const [drawer, setDrawer] = useState<{ pane: string; tab: DrawerTab; compose: boolean; back: string; latest: boolean; n: number } | undefined>(undefined); // the drawer request; one at a time. `compose`: its composer takes the focus; `back`: the test id that gets the focus on close; `latest`: a targeted open, not the reader's kept place; `n`: tells two equal requests apart
  const open = drawer?.pane;
  const requests = useRef(0);
  const setOpen = useCallback((pane: string | undefined, compose = false, back = `room-card-${pane}`, tab: DrawerTab = "conversation", latest = false) => setDrawer(pane === undefined ? undefined : { pane, tab, compose, back, latest, n: ++requests.current }), []);
  const [returned] = useState(getRoomReturn); // read in the first render: the effect below records this room's own, still closed, drawer
  const resume = useRef(returned?.session === session ? returned.pane : undefined); // the drawer that was open when the room was left comes back on its tab, once
  const reopen = (pane: string): void => setOpen(pane, false, undefined, pane === resume.current ? drawerPlace(session, pane).tab : "conversation");
  const [wide, setWide] = useState(false); // kept from agent to agent, not persisted
  useEffect(() => setOpen(undefined), [session]);
  useEffect(() => { if (view !== undefined) setOpen(undefined); }, [view]); // the queue and conversations views have no drawer
  useEffect(() => { if (dialogOpen) setOpen(undefined); }, [dialogOpen]); // the app's dialog would lie under the drawer, which also takes its Tab and Escape [lc74 fx2]
  useEffect(() => { setRoomReturn(session, open); }, [session, open]); // memory only: the terminals frame reopens this drawer on the way back (kept when the room unmounts)
  useEffect(() => { if (open !== undefined && tree?.panes[open] === undefined) setOpen(undefined); }, [open, tree]); // the pane vanished: the drawer closes by itself
  const narrow = useMedia(PHONE_QUERY);
  const message = useCallback((c: Card, back: string) => { // the Message action [M1]: the drawer with its composer focused
    if (canMessage(c, true)) setOpen(c.paneId, true, back);
  }, []);
  const openCard = useCallback((c: Card, tab?: DrawerTab, latest?: boolean) => setOpen(c.paneId, false, undefined, tab, latest), []); // stable callbacks: the memoised roster cards compare them by identity
  const messageCard = useCallback((c: Card) => message(c, `room-card-message-${c.paneId}`), [message]);
  const closeDrawer = useCallback(() => setOpen(undefined), []);
  const openRef = useLatest(open);
  useEffect(() => onDrawerBack(window, closeDrawer, () => openRef.current !== undefined), []); // a phone: the Back closes the drawer [lc74 T9b]
  const isOpen = open !== undefined;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (isOpen && narrow) enterDrawer(window);
    else if (!isOpen && wasOpen.current) leaveDrawer(window);
    wasOpen.current = isOpen;
  }, [isOpen, narrow]);
  useEffect(() => { // the Back from the terminal lands on the drawer's entry; after the resets above, so it wins in the same commit
    const pane = drawerReturn(window, returned, session);
    if (pane !== undefined) reopen(pane);
  }, []);
  const focus = useSignal(roomFocus);
  const [focusPane, setFocusPane] = useState<string | undefined>(undefined); // the hero item a push tap wants, one render long
  useEffect(() => { // a push tap [C4]: declared after the session reset above, so it wins in the same commit
    if (focus === undefined || focus.session !== session) return; // another room's tap is left alone (it may be on its way here)
    const items = tree === undefined ? [] : heroItemsFor(tree, nowMs(), queueAnswer.get(), leadPane, lastMessages.get(), DONE_WINDOW_MS, hidden);
    const target = roomTarget(focus, items, tree, nowMs());
    if (target.kind === "wait") { // the tree is not there yet: drop it at the latest when it expires
      const t = setTimeout(() => { if (roomFocus.get() === focus) roomFocus.set(undefined); }, Math.max(0, focus.at + ROOM_FOCUS_EXPIRY_MS - nowMs()));
      return () => clearTimeout(t);
    }
    roomFocus.set(undefined); // one-shot
    if (target.kind === "hero" && narrow) setOpen(items[target.index].paneId, true, "room-hero-open-chat", "conversation", true); // a phone: the drawer, its composer focused
    else if (target.kind === "hero") { setOpen(undefined); setFocusPane(items[target.index].paneId); } // one modal at a time: the hero target closes a drawer
    else if (target.kind === "drawer") setOpen(target.paneId, false, undefined, "conversation", true);
  }, [focus, tree, session, narrow, leadPane, hidden]);
  useEffect(() => { if (focusPane !== undefined) setFocusPane(undefined); }, [focusPane]);
  useEffect(() => { // My team in the sidebar [lc67 C1-T4a]: its request opens that drawer; declared after the session and view resets, so it wins in the same commit
    const go = () => {
      if (view !== undefined) return; // the queue and conversations views have no drawer: the request waits for the view change
      const r = takePendingAgent();
      if (r !== undefined && r.session === session) reopen(r.pane); // a pane that is not in the tree is closed again by the vanished-pane effect
    };
    go();
    return onOpenAgent(go);
  }, [session, view]);
  useEffect(() => { resume.current = undefined; }, []); // after the two openers above
  const heroAll = useMemo(() => (tree === undefined ? [] : heroItemsFor(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden)), [tree, now, qa, leadPane, last, hidden]); // the ONE hero list: the card, the briefing's count; asks come with the lead pane of the feed only
  const heroBlocked = heroAll.filter((i) => i.kind === "blocked").length; // while the hero shows blocked agents the briefing does not repeat the decision [fx10]
  const state = roomState({
    connection: conn,
    treeLoaded: tree !== undefined && tree.instance !== "",
    sessionRunning: !loaded || list.some((s) => s.name === session && s.state === "running"), // the list has not arrived: wait, do not claim "not running"
    sessionDisconnected: loaded && list.some((s) => s.name === session && s.state === "disconnected"),
    agentCount: tree === undefined ? 0 : Object.values(tree.panes).filter(isAgentPane).length,
  });
  const drawerCard = open === undefined ? undefined : cards.find((c) => c.paneId === open);
  const drawerPane = open === undefined ? undefined : tree?.panes[open];
  const leadName = leadNameOf(feed, tree);
  const drawerLines = drawerCard === undefined ? undefined : cardLines(feed, drawerCard.paneId, now); // only a CONFIRMED lead message gets through cardLines
  const drawerAsks = drawerCard === undefined || tree === undefined ? [] : asksFor(qa, session, tree, leadPane, hidden).filter((x) => x.paneId === drawerCard.paneId).map((x) => x.ask);
  const main = useRef<HTMLElement>(null);
  return (
    <div class="room r-page" data-testid="room-page">
      <a class="r-skip" href="#room-main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>{view === "queue" ? "Skip to the queue" : view === "messages" ? "Skip to the messages" : "Skip to team"}</a> {/* preventDefault: a hash href would be read as a route */}
      <main class="r-main" id="room-main" tabIndex={-1} ref={main}>
        <div class="r-hdr">
          <h1>{view === "queue" ? "Worker queue" : view === "messages" ? "Conversations" : "Team room"}</h1>
          <div class="r-grow" />
          <a class="r-sw" data-testid="room-open-terminals" href={terminalsHref(session)}><Icon name="terminal" />Terminals</a>
        </div>
        <RoomToast session={session} cards={cards} />
        {view === "queue" && <RoomQueue session={session} />}
        {view === "messages" && <MessagesView session={session} tree={tree} feed={feed} />}
        {view === undefined && state === "skeleton" && <Skeleton />}
        {view === undefined && (state === "empty" || state === "stopped" || state === "disconnected") && (
          <div class="r-empty" data-testid="room-empty" data-kind={state}>
            <div class="r-empty-av" aria-hidden="true">{PERSONAS.slice(0, 3).map((p) => <img key={p.file} class="r-av is-idle" src={avatarUrl(p)} alt="" width={72} height={72} draggable={false} />)}</div>
            <h2>{state === "empty" ? "No team yet" : state === "disconnected" ? "This session is disconnected" : "This session is not running"}</h2>
            <p>{state === "empty" ? "Start an agent in this session and it shows up here." : state === "disconnected" ? "The relay cannot reach it right now. The team shows up again when the link is back." : "Start it with the ⋯ menu of its row in the sidebar (on a phone: More), or pick another session."}</p>
            {onNewSession !== undefined && <button type="button" class="r-btn is-primary" onClick={onNewSession}>New session</button>}
          </div>
        )}
        {view === undefined && state === "ready" && tree !== undefined && <AttentionCard tree={tree} cards={cards} session={session} items={heroAll} now={now} openId={open} focusPane={focusPane} narrow={narrow} onReply={(id) => setOpen(id, true, "room-hero-open-chat", "conversation", true)} />}
        {view === undefined && state === "ready" && tree !== undefined && <Briefing session={session} cards={cards} heroCount={heroAll.length} heroBlocked={heroBlocked} assignments={qa?.session === session ? qa.a.assignments ?? [] : []} now={now} narrow={narrow} running {...(leadCard !== undefined ? { leadCard } : {})} onMessage={(c) => message(c, "room-hero-message-lead")}>
          <AwayPanel key={session} session={session} cards={cards} {...(qa?.session === session ? { queue: qa.a, queueAt: qa.at } : {})} />
        </Briefing>}
        {view === undefined && state === "ready" && tree !== undefined && <div data-testid="room-roster-slot"><Roster session={session} tree={tree} cards={cards} handoffs={handoffs} loaded={handoffsLoaded} {...(leadCard !== undefined ? { leadCard } : {})} queue={q} feed={feed} now={now} running={state === "ready"} onOpen={openCard} onMessage={messageCard} openId={open} /></div>}
      </main>
      {view === undefined && state === "ready" && !dialogOpen && tree !== undefined && drawer !== undefined && drawerCard !== undefined && drawerPane !== undefined && drawerLines !== undefined && ( // beside the scroller, never inside it
        <AgentDrawer key={drawerCard.paneId} card={drawerCard} session={session} tabId={drawerPane.tabId} tree={tree} feed={feed} queue={q} cards={cards} handoffs={handoffs} asks={drawerAsks} {...(snap !== undefined ? { timeline: snap.answer } : {})} msgs={cardMsgLabels(drawerLines, leadName, now)} task={cardTask(drawerCard, drawerLines.fromLead, leadName, now)} leadName={leadName} now={now} canMsg={canMessage(drawerCard, true)} narrow={narrow} initialTab={drawer.tab} autoFocus={drawer.compose} back={drawer.back} request={drawer.n} latest={drawer.latest} wide={wide} onWide={setWide} paneStatus={drawerPane.status} paneAgent={drawerPane.agent} onClose={closeDrawer} />
      )}
    </div>
  );
}
