// The Team Room page body [lc62 A5a, A5b; lc63 T1a-3]: header, the states (skeleton, empty, stopped, ready) and the roster. It fills the page slot of the Shell (Sidebar, banners and the queue loop are the Shell's).
import { Fragment } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { nowMs } from "../clock.ts";
import { isAgentPane } from "../panes.ts";
import { PHONE_QUERY } from "../breakpoint.ts";
import { holdActivity } from "../activitystore.ts";
import { DONE_WINDOW_MS } from "../attention.ts";
import { lastMessages } from "../lastmessage.ts";
import { feedOf, feeds, holdFeed } from "../feedstore.ts";
import { queueAnswer, queueState } from "../queueview.ts";
import { useLatest } from "../useLatest.ts";
import { timelineSnapshot } from "../timeline.ts";
import { quotaGuard } from "../quotaguard.ts";
import { connection, sessions, sessionsLoaded, trees, usage } from "../store.ts";
import { useNow } from "../useNow.ts";
import { useMedia } from "../usemedia.ts";
import { useSignal } from "../useSignal.ts";
import { useHeld, useRead } from "../work/useRead.ts";
import { assigning, openAssign, readOf, workReads } from "../work/workclient.ts";
import { FirstTaskHint } from "../setup/FirstTaskHint.tsx";
import { RoomMissions } from "./RoomMissions.tsx";
import { activeMissions, resultsKnown, reviewItems, withReviews } from "./roomwork.ts";
import { forSession, noneWaiting } from "../agents/agentslogic.ts";
import { useWaiting, WaitingRequests } from "../agents/Waiting.tsx";
import { AgentDrawer } from "./AgentDrawer.tsx";
import { AttentionCard } from "./AttentionCard.tsx";
import { DecisionInbox } from "./DecisionInbox.tsx";
import { coverageOf, decisionsOf, headerOf, othersBlocked, readSessions, type Source } from "./decisions.ts";
import { exitKey, focusKey, OVERLAYS } from "./focusmode.ts";
import { roomDecisionsHref } from "../route.ts";
import { AwayPanel } from "./AwayPanel.tsx";
import { iso, notInBanner } from "./away.ts";
import { Briefing } from "./Briefing.tsx";
import { ROOM_FOCUS_EXPIRY_MS, roomFocus, roomTarget } from "./roomfocus.ts";
import { hiddenAsks, hiddenFor } from "./askhide.ts";
import { askBadge } from "../shellstate.ts";
import { asksFor, heroItemsFor } from "./askview.ts";
import { canMessage, type Card } from "./roomview.ts";
import { cardLines, cardMsgLabels, leadNameOf } from "./cardlines.ts";
import { cardTask } from "./taskview.ts";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { cardsFor } from "./roomcards.ts";
import { members } from "../members.ts";
import { onOpenAgent, takePendingAgent } from "./openagent.ts";
import { roomAsk } from "./roomrequest.ts";
import { currentMissions } from "./workview.ts";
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
import { cardOpenTab, drawerTabPref } from "./convprefs.ts";
import { roomState } from "./roomstate.ts";
import { Roster } from "./Roster.tsx";
import { Skeleton } from "./Skeleton.tsx";
import "./room.css";
import "./room-team.css";
import "./room-brief.css";
import "./room-queue.css";
import "./room-collab.css"; // after room-team.css: the panel beside Working now (lc67 E6)
import "./room-drawer.css"; // after room.css: the drawer shell (lc74)
import "./room-drawer-info.css";
import "./room-conv.css"; // the Conversations page (lc85 D4)
import "./room-roster.css"; // the roster tiles and list (lc76 1b)
import "./usage-rings.css"; // the header usage rings (lc76 1c)

export function RoomPage({ session, view, item, scope, onNewSession, dialogOpen = false }: { session: string; view?: "queue" | "messages" | "decisions"; item?: string | undefined; scope?: "all" | undefined; onNewSession?: () => void; dialogOpen?: boolean }) {
  const conn = useSignal(connection);
  const list = useSignal(sessions);
  const loaded = useSignal(sessionsLoaded);
  const all = useSignal(trees);
  const tree = all.get(session);
  const qa = useSignal(queueAnswer);
  const asked = useSignal(queueState); // "noanswer": the answer above is the old one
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
  const hiddenAll = useSignal(hiddenAsks);
  const hidden = hiddenFor(hiddenAll, session); // the asks the owner already answered here (a confirmed send), until the server drops them [lc67 p5]
  const team = useSignal(members); // names and faces [lc94]
  const cards = useMemo(() => cardsFor(tree, qa, session, now, { timeline, usage: u, guard, last, hidden, ...(feed !== undefined ? { feed } : {}) }), [tree, qa, session, now, timeline, u, guard, last, feed, hidden, team]); // the ONE set of cards: the roster, the hero, the toast, the chat and the drawer all read it
  const snap = useSignal(timelineSnapshot);
  const leadPane = feed?.session === session ? feed.leadPane : undefined;
  const handoffs = useHandoffs({ session, now, cards, ...(qa !== undefined ? { qa } : {}), ...(snap !== undefined ? { snap } : {}), ...(feed !== undefined ? { feed } : {}), ...(leadPane !== undefined ? { leadPane } : {}) }); // the ONE handoff model: the live panel (in the roster) and the drawer read it
  const handoffsLoaded = qa?.session === session; // the queue answer of THIS session has arrived (the timeline is global and may be there long before it): the first set is the baseline, it never animates
  const leadCard = useMemo(() => (leadPane === undefined ? undefined : cards.find((c) => c.paneId === leadPane)), [cards, leadPane]);
  const [drawer, setDrawer] = useState<{ pane: string; tab: DrawerTab; compose: boolean; back: string; latest: boolean; n: number } | undefined>(undefined); // the drawer request; one at a time. `compose`: its composer takes the focus; `back`: the test id that gets the focus on close; `latest`: a targeted open, not the reader's kept place; `n`: tells two equal requests apart
  const open = drawer?.pane;
  const requests = useRef(0);
  const setOpen = useCallback((pane: string | undefined, compose = false, back = `room-card-${pane}`, tab?: DrawerTab, latest = false) => setDrawer(pane === undefined ? undefined : { pane, tab: tab ?? (compose || latest ? "conversation" : drawerTabPref.get()), compose, back, latest, n: ++requests.current }), []);
  const [returned] = useState(getRoomReturn); // read in the first render: the effect below records this room's own, still closed, drawer
  const resume = useRef(returned?.session === session ? returned.pane : undefined); // the drawer that was open when the room was left comes back on its tab, once
  const reopen = (pane: string): void => setOpen(pane, false, undefined, pane === resume.current ? drawerPlace(session, pane).tab : undefined);
  const [wide, setWide] = useState(false); // kept from agent to agent, not persisted
  const [jump, setJump] = useState(0);
  useEffect(() => setOpen(undefined), [session]);
  useEffect(() => { if (view !== undefined) setOpen(undefined); }, [view]); // a view change closes the drawer
  const assignOpen = useSignal(assigning) !== undefined; // "New assignment" opens itself (palette, header)
  useEffect(() => { if (dialogOpen || assignOpen) setOpen(undefined); }, [dialogOpen, assignOpen]); // the app's dialog would lie under the drawer, which also takes its Tab and Escape [lc74 fx2]
  useEffect(() => { setRoomReturn(session, open); }, [session, open]); // memory only: the terminals frame reopens this drawer on the way back (kept when the room unmounts)
  useEffect(() => { if (open !== undefined && tree?.panes[open] === undefined) setOpen(undefined); }, [open, tree]); // the pane vanished: the drawer closes by itself
  const narrow = useMedia(PHONE_QUERY);
  const message = useCallback((c: Card, back: string) => { // the Message action [M1]: the drawer with its composer focused
    if (canMessage(c, true)) setOpen(c.paneId, true, back);
  }, []);
  const openCard = useCallback((c: Card, tab?: DrawerTab, latest?: boolean) => setOpen(c.paneId, false, undefined, tab, latest), []); // stable callbacks: the memoised roster cards compare them by identity
  const openFromRoster = useCallback((c: Card, tab?: DrawerTab, latest?: boolean) => openCard(c, cardOpenTab(tab, latest), latest), [openCard]);
  const messageCard = useCallback((c: Card) => message(c, `room-card-message-${c.paneId}`), [message]);
  const messageFromFeed = useCallback((c: Card) => message(c, "msg-open-drawer"), [message]); // the Conversations page watches; writing is the drawer's
  const closeDrawer = useCallback(() => setOpen(undefined), []);
  const openRef = useLatest(open);
  const sessionNow = useLatest(session);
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
      if (view !== undefined) return; // on the other views the request waits for the view change (the sidebar navigates from them)
      const r = takePendingAgent();
      if (r !== undefined && r.session === session) {
        if (r.compose === true) setOpen(r.pane, true, `team-row-menu-${r.pane}`, "conversation"); // "Send message" [lc94-p10b]
        else if (r.key === undefined) reopen(r.pane); // a pane that is not in the tree is closed again by the vanished-pane effect
        else { // a bookmark [lc89]: the conversation with that row at the top; a drawer already open is mounted again, so it goes there too
          // shortcut: a row older than the loaded page shows the latest messages and says so; load-until-found if that bites
          Object.assign(drawerPlace(session, r.pane).reading, { stuck: false, anchor: { key: r.key, offset: 0, scrollTop: 0 }, mark: r.key });
          setJump((n) => n + 1);
          setOpen(r.pane, false, undefined, "conversation");
        }
      }
    };
    go();
    return onOpenAgent(go);
  }, [session, view]);
  useEffect(() => { resume.current = undefined; }, []); // after the two openers above
  const heroAll = useMemo(() => (tree === undefined ? [] : heroItemsFor(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden)), [tree, now, qa, leadPane, last, hidden]); // the ONE hero list: the card, the briefing's count; asks come with the lead pane of the feed only
  const records = useRead(view === undefined ? { t: "work.missions", session } : undefined); // the records [lc98-f8]: results to review, the mission lines
  const work = records.data;
  const reviews = useMemo(() => reviewItems(session, work), [work, session]);
  const firstResult = reviews[0]?.review?.href;
  const banner = useMemo(() => withReviews(heroAll, reviews), [heroAll, reviews]);
  const lines = activeMissions(session, work);
  const needsYou = useMemo(() => new Set(heroAll.filter((i) => i.kind !== "done").map((i) => i.paneId)), [heroAll]);
  const heroBlocked = heroAll.filter((i) => i.kind === "blocked").length;
  const heroPanes = useMemo(() => new Set(heroAll.map((i) => i.paneId)), [heroAll]); // the briefing does not repeat what the banner holds [lc90]
  const awayQueue = qa?.session === session ? { ...qa.a, asks: notInBanner(qa.a.asks ?? [], asksFor(qa, session, tree, leadPane).map((x) => x.ask)) } : undefined; // without `hidden`: an answered ask is no news either
  const decisions = askBadge(qa, session, hidden) + heroBlocked; // the one "needs you" number: open asks + blocked agents, as on the sidebar and the phone bar [lc85]
  // [lc116] the inbox: one `work.decisions` read for this session, and one for each session only while "All sessions" is on screen
  const inboxAll = view === "decisions" && scope === "all";
  useHeld((inboxAll ? readSessions(session, list) : [session]).map((s) => ({ t: "work.decisions" as const, session: s })));
  const reads = useSignal(workReads);
  const inbox: Source = { open: session, all: inboxAll, qa, asked, conn, loaded, sessions: list, trees: all, fed: feed !== undefined && feed.status !== "loading" && tree !== undefined && tree.instance !== "", ...(leadPane !== undefined ? { leadPane } : {}), read: (s) => readOf(reads, { t: "work.decisions", session: s }), hidden: (s) => hiddenFor(hiddenAll, s) };
  const decisionList = decisionsOf(inbox);
  const inboxLink = headerOf(inbox);
  const waiting = useWaiting();
  const ownWaiting = forSession(waiting, session);
  const [focused, setFocused] = useState(false); // Focus Mode [lc85 F5]: memory only
  const focusOn = focused && view === undefined;
  useEffect(() => { if (view !== undefined) setFocused(false); }, [view]);
  const wanted = useSignal(roomAsk)?.kind;
  useEffect(() => { if (wanted === "models") setFocused(false); }, [wanted]); // the model overview is in the part Focus Mode hides
  const missions = focusOn ? currentMissions(q, cards, now) : [];
  useEffect(() => { // the class on <html> lets shell.css hide the navigation; it goes with the mode and with the page
    if (!focusOn) return;
    const c = document.documentElement.classList;
    c.add("is-focus");
    return () => c.remove("is-focus");
  }, [focusOn]);
  useEffect(() => { // capture: an open drawer or dialog is still there when we look, so its Escape is its own
    if (view !== undefined) return;
    const on = (e: KeyboardEvent) => {
      const overlay = [...document.querySelectorAll(OVERLAYS)].some((el) => el.getClientRects().length > 0);
      if (focusKey(e as never, overlay)) { e.preventDefault(); setFocused((f) => !f); }
      else if (exitKey(e as never, overlay)) setFocused(false);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [view]);
  const agents = tree === undefined ? 0 : Object.values(tree.panes).filter(isAgentPane).length;
  const state = roomState({
    connection: conn,
    treeLoaded: tree !== undefined && tree.instance !== "",
    sessionRunning: !loaded || list.some((s) => s.name === session && s.state === "running"), // the list has not arrived: wait, do not claim "not running"
    sessionDisconnected: loaded && list.some((s) => s.name === session && s.state === "disconnected"),
    agentCount: agents,
  });
  const drawerCard = open === undefined ? undefined : cards.find((c) => c.paneId === open);
  const drawerPane = open === undefined ? undefined : tree?.panes[open];
  const leadName = leadNameOf(feed, tree);
  const drawerLines = drawerCard === undefined ? undefined : cardLines(feed, drawerCard.paneId, now); // only a CONFIRMED lead message gets through cardLines
  const drawerAsks = drawerCard === undefined || tree === undefined ? [] : asksFor(qa, session, tree, leadPane, hidden).filter((x) => x.paneId === drawerCard.paneId).map((x) => x.ask);
  // [lc115] the lead's draft can become an assignment; a cancelled form brings this drawer back with its composer focused (the drawer closes while the form is open)
  // The form can outlive a change of session, and pane ids repeat between sessions: no drawer then.
  const draftBack = drawer !== undefined && open === leadPane ? () => { if (sessionNow.current === session) setOpen(drawer.pane, true, drawer.back, "conversation"); } : undefined;
  const main = useRef<HTMLElement>(null);
  const bare = narrow && view === undefined; // a phone's Team view: the bottom bar names the page, the h1 stays for screen readers [lc85]
  return (
    <div class="room r-page" data-testid="room-page">
      <a class="r-skip" href="#room-main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>{view === "queue" ? "Skip to the queue" : view === "messages" ? "Skip to the messages" : "Skip to team"}</a> {/* preventDefault: a hash href would be read as a route */}
      <main class="r-main" id="room-main" tabIndex={-1} data-focus={focusOn ? "on" : undefined} ref={main}>
        <div class={`r-hdr${bare ? " is-bare" : ""}`}>
          <h1{...(bare ? { class: "sr-only" } : {})}>{view === "queue" ? "Worker queue" : view === "messages" ? "Conversations" : view === "decisions" ? "Decisions" : "Team room"}</h1>
          <div class="r-hdr-tools">
            {state === "ready" && <button type="button" class="r-btn is-primary" data-testid="new-assignment" onClick={() => openAssign(session)}>New assignment</button>}
            {view !== "decisions" && inboxLink !== undefined && <a class="r-btn r-dec-link" data-testid="decision-inbox-link" href={roomDecisionsHref(session, inboxLink.all)}>{inboxLink.label}</a>}
            {(focusOn || (state === "ready" && !narrow && view === undefined)) && <button type="button" class="r-btn" data-testid="focus-toggle" title="Alt+Shift+F" aria-keyshortcuts="Alt+Shift+F" onClick={() => setFocused(!focusOn)}>{focusOn ? "Exit focus" : "Focus"}</button>}
          </div>
        </div>
        {!view && <FirstTaskHint session={session} state={state} asked={asked} qa={qa} agents={agents} />}
        {missions.length > 0 && lines.length === 0 && <p class="r-focus-mission" data-testid="focus-mission">{missions.length === 1 ? "Mission: " : "Missions: "}<span dir="auto">{missions.map(iso).join(" · ")}</span></p>}
        <RoomToast session={session} cards={cards} asks={asksFor(qa, session, tree, leadPane, hidden)} {...(drawerCard !== undefined && drawerPane !== undefined ? { openPane: drawerCard.paneId } : {})} />
        {view === "queue" && <RoomQueue session={session} cards={cards} item={item} />}
        {view === "messages" && <MessagesView session={session} tree={tree} feed={feed} cards={cards} attention={needsYou} onMessage={messageFromFeed} />}
        {view === "decisions" && <DecisionInbox session={session} items={decisionList} cards={cards} trees={all} now={now} all={inboxAll} coverage={coverageOf(inbox)} others={inboxAll ? 0 : othersBlocked(inbox)} narrow={narrow} assistants={inboxAll ? waiting : ownWaiting} onOpen={(c, back) => setOpen(c.paneId, false, back, "conversation", true)} />}
        {view === undefined && <WaitingRequests {...ownWaiting} quiet />}
        {view === undefined && state === "skeleton" && <Skeleton />}
        {view === undefined && (state === "empty" || state === "stopped" || state === "disconnected") && (
          <div class="r-empty" data-testid="room-empty" data-kind={state}>
            <div class="r-empty-av" aria-hidden="true">{PERSONAS.slice(0, 3).map((p) => <img key={p.file} class="r-av is-idle" src={avatarUrl(p)} alt="" width={72} height={72} draggable={false} />)}</div>
            <h2>{state === "empty" ? "No team yet" : state === "disconnected" ? "This session is disconnected" : "This session is not running"}</h2>
            <p>{state === "empty" ? "Start an agent in this session and it shows up here." : state === "disconnected" ? "The relay cannot reach it right now. The team shows up again when the link is back." : "Start it with the ⋯ menu of its row in the sidebar (on a phone: More), or pick another session."}</p>
            {onNewSession !== undefined && <button type="button" class="r-btn is-primary" onClick={onNewSession}>New session</button>}
          </div>
        )}
        {view === undefined && state === "ready" && tree !== undefined && <AttentionCard tree={tree} cards={cards} session={session} items={banner} now={now} openId={open} focusPane={focusPane} narrow={narrow} {...(leadPane !== undefined ? { leadPane } : {})} onReply={(id) => setOpen(id, true, "room-hero-open-chat", "conversation", true)} />}
        {view === undefined && state === "ready" && tree !== undefined && <Briefing session={session} cards={cards} heroCount={decisions} heroPanes={heroPanes} results={reviews.length} resultsUnread={!resultsKnown(records)} resultHref={firstResult} assignments={qa?.session === session ? qa.a.assignments ?? [] : []} asksKnown={noneWaiting(ownWaiting) && asked !== "noanswer" && qa?.session === session && (qa.a.state === "ok" || qa.a.state === "none")} onOpen={openCard} now={now} narrow={narrow} running {...(leadCard !== undefined ? { leadCard } : {})} onMessage={(c) => message(c, "room-hero-message-lead")}>
          <AwayPanel key={session} session={session} cards={cards} decisions={decisionList.filter((d) => d.kind !== "result").length} onOpen={openCard} resultHref={firstResult} {...(leadCard !== undefined ? { leadCard } : {})} {...(awayQueue !== undefined ? { queue: awayQueue, queueAt: qa!.at } : {})} />
        </Briefing>}
        {view === undefined && state === "ready" && lines.length > 0 && <RoomMissions session={session} lines={lines} />}
        {view === undefined && state === "ready" && tree !== undefined && <div data-testid="room-roster-slot"><Roster session={session} tree={tree} cards={cards} handoffs={handoffs} loaded={handoffsLoaded} {...(leadCard !== undefined ? { leadCard } : {})} queue={q} feed={feed} now={now} running={state === "ready"} onOpen={openFromRoster} onMessage={messageCard} openId={open} /></div>}
      </main>
      {(view === undefined || view === "messages" || view === "decisions") && state === "ready" && !dialogOpen && !assignOpen && tree !== undefined && drawer !== undefined && drawerCard !== undefined && drawerPane !== undefined && drawerLines !== undefined && ( // beside the scroller, never inside it
        <Fragment key={jump}><AgentDrawer key={drawerCard.paneId} card={drawerCard} session={session} tabId={drawerPane.tabId} tree={tree} feed={feed} queue={q} cards={cards} handoffs={handoffs} asks={drawerAsks} {...(snap !== undefined ? { timeline: snap.answer } : {})} msgs={cardMsgLabels(drawerLines, leadName, now)} task={cardTask(drawerCard, drawerLines.fromLead, leadName, now)} leadName={leadName} now={now} canMsg={canMessage(drawerCard, true)} narrow={narrow} initialTab={drawer.tab} autoFocus={drawer.compose} back={drawer.back} request={drawer.n} latest={drawer.latest} wide={wide} onWide={setWide} paneStatus={drawerPane.status} paneAgent={drawerPane.agent} {...(draftBack !== undefined ? { onDraftBack: draftBack } : {})} onClose={closeDrawer} /></Fragment>
      )}
    </div>
  );
}
