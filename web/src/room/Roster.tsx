// The team of one session [lc62 A5b]: a card per agent pane. The cards are built ONCE by the page (waits included) and come in as a prop.
import type { DrawerTab } from "./DrawerHeader.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { activities, activityOf } from "../activitystore.ts";
import type { FeedState } from "../feedstore.ts";
import { browserStore } from "../sidebarwidth.ts";
import { useSignal } from "../useSignal.ts";
import { leadPaneFor } from "../memberadd.ts";
import { members } from "../members.ts";
import { awayLines, teamEntries, teamRows } from "../sidebarteam.ts";
import { CollabPanel } from "./CollabPanel.tsx";
import type { Handoff } from "./handoffmodel.ts";
import { RosterCard } from "./RosterCard.tsx";
import { cardLines, leadNameOf } from "./cardlines.ts";
import { pingAt, rosterCount } from "./cardview.ts";
import { ModelCenter } from "./ModelCenter.tsx";
import { configuredModelOf, modelFacts, shownModel } from "./modelfacts.ts";
import { progressOf, progressView } from "./progressview.ts";
import { columnsOf, fitOf, rowStartsOf } from "./rostergrid.ts";
import { RosterList } from "./RosterList.tsx";
import { roomAsk, takeRoomAsk } from "./roomrequest.ts";
import { readRosterPrefs, saveModels, saveView, type RosterView } from "./rosterprefs.ts";
import { RosterTile, type TileProps } from "./RosterTile.tsx";
import { cardTask } from "./taskview.ts";
import { FilterChips } from "./FilterChips.tsx";
import { effectiveFilter } from "./layoutview.ts";
import { countsOf, type FilterKey } from "./roomlayout.ts";
import { canMessage, type Card } from "./roomview.ts";
import { useStableLayout } from "./useStableLayout.ts";

export function Roster({ session, tree, cards, handoffs, loaded, leadCard, queue, feed, now, running, onOpen, onMessage, openId }: { session: string; tree: SessionTree; cards: Card[]; handoffs: readonly Handoff[]; loaded: boolean; leadCard?: Card; queue: QueueAnswer | undefined; feed: FeedState | undefined; now: number; running: boolean; onOpen?: (c: Card, tab?: DrawerTab) => void; onMessage?: (c: Card) => void; openId?: string }) {
  useSignal(activities); // subscribed: a new activity frame redraws the rows (the page holds the poll)
  const [picked, setPicked] = useState<FilterKey>("all"); // page state: not persisted; a session switch starts at All
  useEffect(() => setPicked("all"), [session]);
  const [overview, setOverview] = useState<string>(); // the session whose model overview is open: a switch closes it
  const modelsOpen = overview === session;
  const asked = useSignal(roomAsk);
  useEffect(() => { if (takeRoomAsk("models", session)) setOverview(session); }, [asked, session]); // the command menu [lc89]
  useEffect(() => { if (modelsOpen) document.getElementById("model-center")?.scrollIntoView?.({ block: "nearest" }); }, [modelsOpen]);
  const filter = effectiveFilter(picked, cards);
  const team = useSignal(members).get(session);
  const away = awayLines(teamEntries(teamRows(cards, now), team, tree, leadPaneFor(tree, session, team)));
  const zone = useRef<HTMLDivElement>(null);
  const hold = openId !== undefined; // a drawer is open: the grid and the live panel keep still
  const { now: working, rest, pending, applyNow } = useStableLayout({ cards, filter, scope: session, hold, zoneRef: zone });
  const leadName = leadNameOf(feed, tree);
  const lines = (paneId: string) => cardLines(feed, paneId, now); // only a CONFIRMED lead message gets through cardLines
  const taskFor = (c: Card) => cardTask(c, lines(c.paneId).fromLead, leadName, now);
  const [prefs, setPrefs] = useState(() => readRosterPrefs(browserStore()));
  const showModels = (on: boolean) => { saveModels(browserStore(), on); setPrefs((p) => ({ ...p, models: on })); };
  const showAs = (view: RosterView) => { saveView(browserStore(), view); setPrefs((p) => ({ ...p, view })); };
  const tiles = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(() => fitOf(0, 0));
  useLayoutEffect(() => { // only a changed `fit` redraws; the sidebar resizing counts, so the element is watched, not the window
    const el = tiles.current;
    if (el === null) return;
    const measure = () => setFit(fitOf(el.clientWidth, parseFloat(getComputedStyle(document.documentElement).fontSize)));
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rest.length > 0, prefs.view]);
  const rowStarts = rowStartsOf(rest.length, columnsOf(cards.length, fit));
  const modelOf = (c: Card) => shownModel(c.paneId, feed?.models?.find((m) => m.pane === c.paneId), tree);
  const factsOf = (c: Card) => modelFacts(modelOf(c), configuredModelOf(queue, c.role), c.model);
  const cardOf = (c: Card) => { const ping = pingAt(feed, c.paneId); const progress = progressView(progressOf(queue?.assignments, c.role, c.cs.task?.task), now, c.state === "working"); return <RosterCard key={c.paneId} card={c} now={now} running={running} leadName={leadName} showModels={prefs.models} facts={factsOf(c)} isLead={c.paneId === feed?.leadPane || c.role === "lead"} {...(ping !== undefined ? { ping } : {})} {...(progress !== undefined ? { progress } : {})} brief={taskFor(c)} activity={activityOf(session, c.paneId)} onOpen={onOpen} onMessage={onMessage} />; };
  const tileOf = (c: Card): TileProps => {
    const activity = activityOf(session, c.paneId);
    const ping = pingAt(feed, c.paneId);
    return { card: c, now, running, showModels: prefs.models, facts: factsOf(c), ...(activity !== undefined ? { activity } : {}), ...(ping !== undefined ? { ping } : {}), ...(onOpen !== undefined ? { onOpen } : {}), ...(onMessage !== undefined ? { onMessage } : {}) };
  };
  return (
    <>
      <div class="r-zone" ref={zone}>{/* the freeze zone: heading + pill + chips + grid, so a pointer moving from the grid to the pill never leaves it */}
      <div class="r-teamhead">
        <div class="r-sec"><h2>Your team</h2>
          <div class="r-updates-slot">{pending > 0 && <div class="r-updates" role="status" data-testid="room-updates"><button type="button" onClick={applyNow}>{pending} update{pending === 1 ? "" : "s"} · Apply now</button></div>}</div>
        </div>
        <FilterChips counts={countsOf(cards)} selected={filter} onSelect={setPicked} />
      </div>
      <div class="r-team">
        {/* the panel comes after the cards in the page: below them up to 1180 px, beside them above (room-collab.css); with nothing to show it renders nothing */}
        <div class={`r-now-body${working.length > 2 ? " is-many" : ""}${working.length === 1 ? " is-one" : ""}`}>
          {working.length > 0 && (
            <section class="r-now" data-testid="room-now" aria-labelledby="room-now-h">
              <h3 class="r-subsec" id="room-now-h">Working now</h3>
              <div class="r-now-grid">{working.map(cardOf)}</div>
            </section>
          )}
          <div class="r-now-aside">{onOpen !== undefined && onMessage !== undefined && <CollabPanel key={session} session={session} handoffs={handoffs} loaded={loaded} cards={cards} {...(leadCard !== undefined ? { leadCard } : {})} now={now} hold={hold} onOpen={onOpen} onMessage={onMessage} canMessage={(c) => canMessage(c, running)} />}</div>
        </div>
        {working.length + rest.length > 0 && (
          <section class="r-rest" aria-labelledby="room-rest-h">
            <div class="r-roster-head">
              <h3 class="r-subsec" id="room-rest-h">Team roster</h3>
              <span class="r-roster-count">{rosterCount(rest.length, cards.length, working.length)}</span>
              <div class="r-roster-tools">
                <button type="button" class="r-fchip" data-testid="roster-models" aria-pressed={prefs.models} onClick={() => showModels(!prefs.models)}>Show models</button>
                <button type="button" class="r-fchip" data-testid="roster-model-center" aria-expanded={modelsOpen} aria-controls="model-center" onClick={() => setOverview(modelsOpen ? undefined : session)}>Model overview</button>
                <div class="r-roster-views" role="group" aria-label="Roster view">
                  <button type="button" class="r-fchip" data-testid="roster-view-grid" aria-pressed={prefs.view === "grid"} onClick={() => showAs("grid")}>Grid</button>
                  <button type="button" class="r-fchip" data-testid="roster-view-compact" aria-pressed={prefs.view === "compact"} onClick={() => showAs("compact")}>Compact</button>
                  <button type="button" class="r-fchip" data-testid="roster-view-list" aria-pressed={prefs.view === "list"} onClick={() => showAs("list")}>List</button>
                </div>
              </div>
            </div>
            {modelsOpen && <ModelCenter cards={cards} models={cards.map(modelOf)} queue={queue} now={now} />}
            {rest.length > 0 && (
              <div class={`r-roster is-${prefs.view}${prefs.view === "grid" ? ` is-c${columnsOf(cards.length, fit)}` : ""}${prefs.models ? " is-models" : ""}`} data-testid="room-roster" ref={tiles}>
                {prefs.view === "grid" ? rest.flatMap((c, i) => [...(rowStarts.includes(i) ? [<i key={`break-${i}`} class="r-break" aria-hidden="true" />] : []), <RosterTile key={c.paneId} {...tileOf(c)} />]) : <RosterList rows={rest.map(tileOf)} {...(prefs.view === "compact" ? { kind: "r-mini" as const } : {})} />}
              </div>
            )}
          </section>
        )}
        {working.length + rest.length === 0 && <p class="r-none" data-testid="room-filter-empty">Nobody matches this filter.</p>}
        {away.length > 0 && (
          <div data-testid="room-away">
            {away.map((l) => <p key={l.head} class="r-none">{l.head}: {l.names.map((name, i) => <span key={`${i}:${name}`}>{i > 0 && ", "}<bdi>{name}</bdi></span>)}</p>)}
          </div>
        )}
      </div>
      </div>
    </>
  );
}
