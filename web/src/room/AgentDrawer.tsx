// The detail drawer of one agent [lc62 B1; lc74]: a modal panel on the right, beside the room scroller. A fixed header, tabs, strip and foot around the ONE scrolling body (.r-body).
// Everything from herdr or the agent is a text node.
import { Ago } from "../Ago.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LinkRef } from "../../../src/shared/modellink.ts";
import type { AgentStatus, SessionTree } from "../../../src/shared/protocol.ts";
import type { AskView, QueueAnswer } from "../../../src/shared/queueview.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { containersStatus, isContainerSession } from "../containers.ts";
import { answeredModel, askForPicker, askModel, cancelSwitch, CODE_TEXT, dismissOutcome, dropAsk, switches, switchLine, switchOf, wantsModelOnOpen, type Target } from "../modelswitch.ts";
import { ageLabel, holdLastMessage, lastMessageOf, lastMessages, viewOf } from "../lastmessage.ts";
import { Markdown } from "../Markdown.tsx";
import { panelOpen } from "../panelstate.ts";
import { tabHref } from "../route.ts";
import { loadOlder, threadOf, threads } from "../threadstore.ts";
import { useLatest } from "../useLatest.ts";
import { useSignal } from "../useSignal.ts";
import { openAssign } from "../work/workclient.ts";
import { useRecords } from "../work/useRecords.tsx";
import { ActivityTab } from "./ActivityTab.tsx";
import type { CardMsgLabel } from "./cardlines.ts";
import { ConversationView, useThreadHold, type ConvHandle } from "./ConversationView.tsx";
import { ConvFind } from "./ConvFind.tsx";
import { overviewScrollTop, trapIndex } from "./drawer.ts";
import { DrawerFoot } from "./DrawerFoot.tsx";
import { DrawerHeader, type DrawerPop, type DrawerTab } from "./DrawerHeader.tsx";
import type { Handoff } from "./handoffmodel.ts";
import { configuredModelOf, mismatchOf, modelFacts, shownModel } from "./modelfacts.ts";
import { ModelMismatch } from "./ModelMismatch.tsx";
import { CODE_TEXT as TEAM_CODE_TEXT, leadPaneFor, usedFaces } from "../memberadd.ts";
import { keepMember, openDuplicate, openEdit, saveModel, teamOp } from "../memberedit.ts";
import { openRemove } from "../memberremove.ts";
import { members } from "../members.ts";
import { splitRef } from "../modelpicker.ts";
import { changeable, memberActions, teamEntries, teamRows, type ActionId } from "../sidebarteam.ts";
import { draftFromMember } from "../templatedraft.ts";
import { templatesUnsupported } from "../templatestate.ts";
import { ModelSwitchLine, ModelSwitchPanel } from "./ModelSwitchPanel.tsx";
import { OverviewTab } from "./OverviewTab.tsx";
import type { Card } from "./roomview.ts";
import { TaskStrip } from "./TaskStrip.tsx";
import type { CardTask } from "./taskview.ts";
import { useConvSearch } from "./useConvSearch.ts";
import { useModalLock } from "./useModalLock.ts";
import { drawerPlace, savePlace } from "./useReadingPosition.ts";
import { useVisualHeight } from "./useVisualHeight.ts";

const FOCUSABLE = 'a[href], button:not([disabled]), summary, textarea, input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const TABS: ReadonlyArray<readonly [DrawerTab, string]> = [["conversation", "Conversation"], ["overview", "Overview"], ["activity", "Activity"]];

/** "Jump to" targets by time: the open assignment of this role, and the newest finished one. */
function assignedTimes(queue: QueueAnswer | undefined, role: string): { current?: number; done?: number } {
  const own = queue?.state === "ok" ? (queue.assignments ?? []).filter((a) => a.worker === role) : [];
  const open = own.filter((a) => a.state === "open").map((a) => a.sentAt ?? a.at);
  const done = own.flatMap((a) => (a.doneAt !== undefined ? [a.doneAt] : []));
  return { ...(open.length > 0 ? { current: Math.max(...open) } : {}), ...(done.length > 0 ? { done: Math.max(...done) } : {}) };
}

export function AgentDrawer({ card, session, tabId, tree, feed, queue, cards, handoffs, asks, timeline, msgs, task, leadName, now, canMsg, narrow, initialTab = "conversation", autoFocus = false, back, request, latest = false, wide, onWide, paneStatus, paneAgent, onClose, onDraftBack }: { card: Card; session: string; tabId: string; tree: SessionTree; feed: FeedState | undefined; queue: QueueAnswer | undefined; cards: readonly Card[]; handoffs: readonly Handoff[]; asks: readonly AskView[]; timeline?: TimelineAnswer; msgs?: { from?: CardMsgLabel; to?: CardMsgLabel }; task?: CardTask; leadName: string; now: number; canMsg: boolean; narrow: boolean; initialTab?: DrawerTab; autoFocus?: boolean; back: string; request: number; latest?: boolean; wide: boolean; onWide: (wide: boolean) => void; paneStatus: AgentStatus | undefined; paneAgent?: string; onClose: () => void; onDraftBack?: () => void }) {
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
  // [lc90-t9] the running agent's model: asked only when the owner opens the picker
  const node = tree.panes[pane];
  const noModel = isContainerSession(useSignal(containersStatus), session) ? CODE_TEXT.container : node === undefined ? CODE_TEXT.gone : node.agent !== "pi" ? CODE_TEXT.not_pi : tree.instance === "" || node.gen === undefined ? CODE_TEXT.gone : undefined;
  const target: Target | undefined = noModel === undefined ? { session, pane, instance: tree.instance, gen: node!.gen! } : undefined;
  const [modelOpen, setModelOpen] = useState(false);
  const picking = modelOpen && target !== undefined; // the picker takes the tab content's place: still one scroller
  const pickingRef = useLatest(picking);
  const [preset, setPreset] = useState<{ p: string; id: string }>(); // "Switch to configured model": the picker starts at its confirmation
  // the search of the conversation [lc85 D3, lc91-b]: its toolbar stands between the tabs and the body; the view marks and scrolls
  const conv = useRef<ConvHandle>(null);
  const search = useConvSearch({ session, pane, viewing: tab === "conversation" && !picking, thread, feed, tree, label: card.label, ...assignedTimes(queue, card.role) });
  const modelState = switchOf(useSignal(switches), session, pane, node?.gen);
  const fed = feed?.models?.find((m) => m.pane === pane);
  // [lc90] before an agent's first message the server knows no model: what the agent itself answered stands in, only while the drawer is on this agent
  const said = useRef<{ key: string; used?: LinkRef }>({ key: "" });
  const agentKey = `${session}/${pane}/${node?.gen}`;
  if (said.current.key !== agentKey) said.current = { key: agentKey };
  const answer = answeredModel(modelState);
  if (answer !== undefined) said.current.used = answer;
  const recorded = thread?.used !== undefined ? thread : fed;
  const used = recorded?.used ?? (said.current.used !== undefined ? { ...said.current.used, set: true as const } : undefined);
  // [w8869b8f8] what is shown; `used` stays for the edit form, which never takes a reported model
  const shown = shownModel(pane, { ...recorded, ...(used !== undefined ? { used } : {}) }, tree);
  const current = shown.reported ?? used;
  const line = switchLine(modelState, fed?.pending, current, card.label);
  const facts = modelFacts(shown, configuredModelOf(queue, card.role), card.model);
  // [lc94-p10b] this agent in the team record, if there is one
  const team = useSignal(members).get(session);
  const leadPane = leadPaneFor(tree, session, team);
  const own = teamEntries(teamRows([card], now), team, tree, leadPane).find((e) => e.row?.paneId === pane);
  const member = own?.member;
  const instructions = own?.key === "lead" ? team?.lead?.instructions : member?.instructions;
  const templatesOk = !useSignal(templatesUnsupported);
  const op = useSignal(teamOp);
  const mismatch = line === undefined ? mismatchOf(current, member?.model ?? configuredModelOf(queue, card.role), thread?.switches, now) : undefined; // a running switch says it itself
  const dropModel = (): void => { setModelOpen(false); dropAsk(session, pane); };
  const openModel = (initial?: { p: string; id: string }): void => {
    if (target === undefined) return;
    setPreset(initial);
    if (!picking && body.current !== null) savePlace(body.current, place);
    setPop(undefined); search.close(); setWrite(false);
    askForPicker(target);
    setModelOpen(true);
  };
  const closeModel = (): void => {
    dropModel();
    const change = root.current?.querySelector<HTMLElement>('[data-testid="drawer-model-change"]');
    change?.focus();
    if (document.activeElement !== change) root.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus(); // a low window hides Change
  };
  const closeModelRef = useLatest(closeModel);
  useEffect(() => () => dropAsk(session, pane), [session, pane, node?.gen]); // a late answer for an agent that left is ignored
  // [lc90-t18] once per agent in the drawer, after the recorded answers are in: a failure stays silent, nothing is retried
  const asked = useRef("");
  const ready = target !== undefined && thread !== undefined && thread.status !== "loading" && feed !== undefined && feed.status !== "loading";
  useEffect(() => {
    const key = `${session}/${pane}/${node?.gen}`;
    if (!ready || asked.current === key) return;
    asked.current = key;
    if (wantsModelOnOpen(modelState, node?.reported ?? thread.used ?? fed?.used, fed?.pending)) askModel(target);
  }, [ready, session, pane, node?.gen]);
  const run = (id: ActionId): void => {
    if (id === "message") { show("conversation"); setWrite(true); return; }
    if (own === undefined) return;
    if (id === "keep") { keepMember(session, own.key!); return; }
    if (id === "remove" && tree.instance === "") return;
    onClose(); // the member dialog must not lie under the drawer
    // after the drawer is gone: the dialog then remembers the card as the place to give the focus back to
    if (id === "assign") { const members = [own.key!]; queueMicrotask(() => openAssign(session, { members })); return; }
    if (id === "duplicate") openDuplicate(session, member!, usedFaces(team));
    else if (id === "template") draftFromMember(session, member!);
    else if (id === "remove") openRemove(session, own.key!, tree.instance);
    else openEdit(session, own.key!, team, used === undefined ? undefined : `${used.provider}/${used.model}`, id === "model");
  };
  const actions = own === undefined ? [] : memberActions(own, { state: team, canMessage: canMsg, templates: templatesOk, drawer: true });
  const show = (to: DrawerTab, withDetails = false): void => {
    if (!picking && body.current !== null) savePlace(body.current, place);
    if (modelOpen) dropModel();
    setTab(to); setWrite(false); setDetails(withDetails ? details + 1 : 0); setPop(undefined);
    if (to !== "conversation") search.close();
  };
  const seen = useRef(request);
  useLayoutEffect(() => { // only a NEW request moves the open drawer (a push tap for this agent wins over the tab the reader picked); a plain re-render never does
    if (request === seen.current) return;
    seen.current = request;
    if (tab !== initialTab || pickingRef.current) show(initialTab);
    if (latest || autoFocus) search.close(); // a low window hides the question and the message box behind an open search
    if (latest) {
      drawerPlace(session, card.paneId, initialTab);
      if (tab === initialTab && body.current !== null) body.current.scrollTop = initialTab === "conversation" ? body.current.scrollHeight : 0;
    }
    if (autoFocus) setWrite(true);
  }, [request]);
  useLayoutEffect(() => () => { if (!pickingRef.current && body.current !== null) savePlace(body.current, place); }, []); // closed or left for the terminals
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
    if (el !== null && !picking && tab === "overview") el.scrollTop = overviewScrollTop(place.overviewTop, details, el.scrollHeight);
  }, [tab, details, picking]);
  useModalLock(root, back);
  useVisualHeight(root);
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
  const searchRef = useLatest(search);
  const toFind = (): void => { // the header's search: opens the conversation with the toolbar, or closes the toolbar
    if (search.shown) { search.close(); return; }
    if (tab !== "conversation" || picking) show("conversation");
    search.show();
  };
  const closeSearch = (): void => { search.close(); root.current?.querySelector<HTMLElement>('[data-testid="room-drawer-search"]')?.focus(); };
  const closeSearchRef = useLatest(closeSearch);
  const closeRef = useLatest(onClose); // the listener below is attached once: a new onClose identity each render would leave a window without one; a layout effect: attached with the DOM, so an Escape right after the first paint works
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (panelOpen.get()) return; // the settings panel lies over the drawer and has its own keys
      if ((e.target as Element | null)?.closest?.(".backdrop")) return; // a dialog over the drawer keeps its own keys
      if (e.key === "Escape" && popRef.current !== undefined) { e.preventDefault(); setPop(undefined); return; } // a popover first, then the drawer
      if (e.key === "Escape" && pickingRef.current) { e.preventDefault(); closeModelRef.current(); return; }
      if (e.key === "Escape" && searchRef.current.shown) { // the filters first, then the search; preventDefault also keeps the browser from clearing the field
        e.preventDefault();
        if (!searchRef.current.filters) { closeSearchRef.current(); return; }
        searchRef.current.setFilters(false); root.current?.querySelector<HTMLElement>('[data-testid="conv-find-filter"]')?.focus(); return;
      }
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== "Tab" || root.current === null) return;
      const els = [...root.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const to = trapIndex(els.indexOf(document.activeElement as HTMLElement), els.length, e.shiftKey);
      if (to !== undefined) { e.preventDefault(); els[to].focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const records = useRecords(session, tab === "overview", (rows) => rows.filter((r) => r.parts.some((p) => p.member.name === card.label)), onClose); // [lc98-f6, G1]
  const age = last !== undefined ? ageLabel(last.at, nowMs()) : undefined;
  const lastMessage = last !== undefined && lastView !== undefined ? (
    <div class="r-dmsg" data-testid="room-drawer-last">
      <div class={`r-dmsg-text${open || lastView.fits ? " is-open" : ""}`} id="r-drawer-last"><Markdown text={open ? lastView.full : lastView.text} links={open || lastView.fits} /></div>
      {age !== undefined && <small><Ago at={last!.at} text={age} /></small>}
      {!lastView.fits && <button type="button" class="r-link" aria-expanded={open} aria-controls="r-drawer-last" onClick={() => setExpanded(!open)}>{open ? "Show less" : "Show all"}</button>}
    </div>
  ) : <p class="r-dp r-dim">No message yet</p>;
  return (
    <>
      <div class="r-scrim" data-testid="room-drawer-scrim" onClick={onClose} />
      <div class={`r-drawer${wide ? " is-wide" : ""}`} ref={root} role="dialog" aria-modal="true" aria-labelledby="r-drawer-title" data-testid="room-drawer" onWheel={onWheel}>
        <DrawerHeader card={card} now={now} session={session} tabId={tabId} narrow={narrow} closeRef={closeBtn} wide={wide} onWide={onWide} queue={queue} pop={pop} onPop={setPop} onTab={show} onDetails={() => show("overview", true)} find={search.shown} onFind={toFind} onMode={() => conv.current?.hold()} onClose={onClose} {...(target !== undefined ? { onModel: () => openModel() } : { noModel })} {...(said.current.used !== undefined ? { said: said.current.used } : {})} team={{ actions, run }} />
        <div class="r-dt" role="tablist" aria-label={`${card.label}: views`} onKeyDown={tabKey}>
          {TABS.map(([id, name]) => <button key={id} type="button" role="tab" id={`r-tab-${id}`} data-testid={`room-drawer-tab-${id}`} aria-selected={tab === id} aria-controls="r-drawer-body" tabIndex={tab === id ? 0 : -1} onClick={() => show(id)}>{name}</button>)}
        </div>
        {search.shown && <ConvFind search={search} onStep={(dir) => { const to = search.step(dir); if (to !== undefined) conv.current?.goTo(to); }} onOlder={() => { conv.current?.hold(); loadOlder(session, pane); }}
          onJump={(j) => { if (j.key !== undefined) { search.unhit(); conv.current?.goTo(j.key); } else if (j.id === "latest") conv.current?.toBottom(); }} onClose={closeSearch} />}
        {member?.state === "leaving" && (
          <div class="r-leaving" role="status" data-testid="drawer-leaving">
            <span>Leaving when done
              {op?.kind === "keep" && op.key === member.key && op.phase === "refused" && <> Not cancelled. {TEAM_CODE_TEXT[op.code ?? "failed"]}</>}
              {op?.kind === "keep" && op.key === member.key && op.phase === "lost" && <> No answer came back, so the result is unknown.</>}
            </span>
            {member.foreign !== true && changeable(team) && <button type="button" class="r-btn" data-testid="drawer-keep" disabled={op?.phase === "sending"} onClick={() => { closeBtn.current?.focus(); keepMember(session, member.key); }}>Cancel removal</button>}
          </div>
        )}
        <ModelSwitchLine line={line} onCancel={() => { if (target !== undefined) cancelSwitch(target); }} onDismiss={() => dismissOutcome(session, pane)} />
        {!picking && mismatch !== undefined && (
          <ModelMismatch key={pane} mismatch={mismatch} set={facts.set} unsaved={member?.modelRecorded === true} op={op?.kind === "model" && op.session === session && op.key === member?.key ? op : undefined}
            {...(target !== undefined ? { onChoose: () => openModel(), ...(member?.modelRecorded !== true && splitRef(mismatch.ref) !== undefined ? { onSwitch: () => openModel(splitRef(mismatch.ref)) } : {}) } : {})}
            {...(used?.provider === mismatch.running.provider && used.model === mismatch.running.model && member !== undefined && member.foreign !== true && changeable(team) && tree.instance !== "" ? { onKeep: () => saveModel(session, tree.instance, member.key, team!.rev, `${mismatch.running.provider}/${mismatch.running.model}`) } : {})} />
        )}
        {tab !== "overview" && <TaskStrip card={card} session={session} tabId={tabId} leadName={leadName} now={now} {...(asks[0] !== undefined && !askBelow ? { ask: asks[0].text } : {})} collapsed={stripCollapsed} onToggle={() => setStripCollapsed(!stripCollapsed)} onOpen={toOverview} />}
        {/* keyed by the tab: each view starts at its own beginning (the conversation then goes to its latest message) */}
        <div key={picking ? "model" : tab} class="r-body" ref={body} id="r-drawer-body" role="tabpanel" aria-labelledby={`r-tab-${tab}`} tabIndex={0} data-testid="room-drawer-body">
          <div class="r-body-in">
            {picking ? <ModelSwitchPanel key={target!.gen} target={target!} name={card.label} working={paneStatus === "working"} {...(configuredModelOf(queue, card.role) !== undefined ? { configured: configuredModelOf(queue, card.role)! } : {})} notes={[...(facts.fallback !== undefined ? [facts.fallback] : []), ...(facts.configured !== undefined ? [`Configured: ${facts.configured}`] : [])]} {...(preset !== undefined ? { initial: preset } : {})} onClose={closeModel} /> : <>
            {tab === "conversation" && <ConversationView session={session} pane={pane} tree={tree} feed={feed} label={card.label} position={place.reading} fallback={lastView !== undefined ? lastMessage : undefined} handle={conv} {...(search.shown ? { search: { query: search.query, hits: search.hits, hit: search.hit } } : {})} />}
            {tab === "activity" && <ActivityTab position={place.activity} onConversation={toConversation} card={card} session={session} cards={cards} now={now} {...(queue?.state === "ok" && queue.assignments !== undefined ? { assignments: queue.assignments } : {})} handoffs={handoffs} {...(entries !== undefined ? { entries } : {})} tree={tree} {...(feed !== undefined ? { feed } : {})} {...(timeline !== undefined ? { timeline } : {})} />}
            {/* a new key per "View technical details": the details open again after the owner closed them */}
            {tab === "overview" && <OverviewTab key={details} onConversation={() => toConversation()} card={card} session={session} now={now} leadName={leadName} cards={cards} handoffs={handoffs} queue={queue} records={records} {...(task !== undefined ? { task } : {})} {...(msgs !== undefined ? { msgs } : {})} asks={asks.map((a) => a.text)} {...(thread?.switches !== undefined ? { switches: thread.switches } : {})} {...(thread?.switchesPartial === true ? { switchesPartial: true as const } : {})} terminalHref={tabHref(session, tabId, pane)} detailsOpen={details > 0} {...(instructions !== undefined ? { instructions } : {})} />}
            </>}
          </div>
        </div>
        <DrawerFoot card={card} session={session} tabId={tabId} tab={tab} canMsg={canMsg} autoFocus={write} paneStatus={paneStatus} paneAgent={paneAgent} asks={asks} pop={pop} onPop={setPop} onWrite={() => { show("conversation"); setWrite(true); }} onOverview={toOverview} {...(onDraftBack !== undefined ? { onDraftBack, onClose } : {})} />
      </div>
      {records.dialogs}
    </>
  );
}
