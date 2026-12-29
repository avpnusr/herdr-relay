// The left sidebar [lc67 C1-T4b]: brand, sessions, the workspace pages, the spaces of the selected session, My team and the foot. Every name from herdr is sanitized text.
import { useEffect, useRef } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { Dot } from "./Dot.tsx";
import { tabHref } from "./route.ts";
import { usage, type Progress } from "./store.ts";
import { spaceRows, type Selection } from "./shellstate.ts";
import { SessionList } from "./SessionList.tsx";
import { SessionIcon } from "./SessionIcon.tsx";
import { queueAnswer } from "./queueview.ts";
import { quotaGuard } from "./quotaguard.ts";
import { hiddenAsks, hiddenFor } from "./room/askhide.ts";
import { feedOf, feeds } from "./feedstore.ts";
import { cardsFor } from "./room/roomcards.ts";
import { members } from "./members.ts";
import { todayAnswer } from "./room/roomtimeline.ts";
import { timelineSnapshot } from "./timeline.ts";
import { lastMessages } from "./lastmessage.ts";
import { Icon } from "./room/Icon.tsx";
import { useSignal } from "./useSignal.ts";
import { Logo } from "./Logo.tsx";
import { SidebarFoot } from "./SidebarFoot.tsx";
import { SidebarNav } from "./SidebarNav.tsx";
import { SidebarTeam } from "./SidebarTeam.tsx";
import { homeEntry, navInputOf, onRoomHome, showSpaces, terminalsEntry, workspaceEntries } from "./sidebarview.ts";

export interface SidebarProps {
  sessions: SessionSummary[];
  /** the owner's session order ([] = automatic) */
  order: readonly string[];
  loaded: boolean;
  tree: SessionTree | undefined;
  sel: Selection;
  /** The session the navigation and My team point at (`navSession`): `sel.session`, or the remembered one on a page without a session. */
  navSession: string | undefined;
  open: boolean;
  browsers: number;
  progress: ReadonlyMap<string, Progress>;
  onNavigate(): void;
  onStop(name: string): void;
  onStart(name: string): void;
  onDelete(name: string): void;
  onNew(): void;
  onLogout(all: boolean): void;
  onSettings(): void;
  /** the collapsed rail (desktop): the flag and its toggle, owned by the Shell */
  rail: boolean;
  onRail(): void;
  /** the Ideas count of the selected session (`chipCount`), shown on its entry */
  ideasCount?: string;
  /** the server time, ticking (Shell): the age of an agent in its state */
  now: number;
}


/** The queue answer and the cards of "My team" (that session's tree only; undefined without one): the sidebar and the More sheet show the same. */
export function useSideTeam(p: Pick<SidebarProps, "tree" | "navSession" | "now">) {
  const queue = useSignal(queueAnswer); // read only: the Shell owns the loop
  useSignal(members); // names and faces [lc94]
  const u = useSignal(usage);
  const guard = useSignal(quotaGuard);
  const last = useSignal(lastMessages); // read only: the room holds it, so "Needs you" shows here while the room page is open; elsewhere no message, no claim
  const timeline = todayAnswer(useSignal(timelineSnapshot)); // the room holds the `today` loop: the models of the agents, so a paused card is paused here too (elsewhere no model: the herdr status)
  const session = p.navSession;
  const feed = feedOf(useSignal(feeds), session ?? ""); // read only: the room holds it; it names the lead pane, without which an ask marks nobody [lc85]
  const hidden = hiddenFor(useSignal(hiddenAsks), session ?? ""); // an ask the owner just answered is gone here too
  const shown = session !== undefined && p.tree !== undefined && p.tree.instance !== "" && p.tree.name === session;
  return { queue, cards: shown ? cardsFor(p.tree, queue, session, p.now, { timeline, usage: u, guard, last, hidden, ...(feed !== undefined ? { feed } : {}) }) : undefined };
}

/** The spaces of the selected session; nothing when they only repeat its row. */
export function SideSpaces({ tree, sel, onNavigate }: { tree: SessionTree | undefined; sel: Selection; onNavigate(): void }) {
  const spaces = spaceRows(tree, sel);
  if (!showSpaces(spaces, sel.session === undefined ? undefined : sanitizeLabel(sel.session))) return null; // the labels are sanitized: compare like with like
  return (
    <section class="side-nav" aria-label="spaces">
      <div class="side-sec"><span class="lbl">Spaces</span></div>
      {spaces.map((w) => (
        <a
          key={w.workspaceId} class={`side-i${w.selected ? " is-on" : ""}`} data-testid="space-row" data-space={w.workspaceId}
          href={w.firstTab !== undefined && sel.session !== undefined ? tabHref(sel.session, w.firstTab) : "#/"} aria-current={w.selected ? "true" : undefined} onClick={onNavigate}
        >
          {w.dot !== undefined ? <Dot state={w.dot} /> : <span class="dot" data-st="stopped" aria-hidden="true" />}
          <span class="lbl">{w.label}</span>
          <span class="side-bdg">{w.tabCount}<span class="sr-only"> {w.tabCount === 1 ? "tab" : "tabs"}</span></span>
        </a>
      ))}
    </section>
  );
}

export function Sidebar(p: SidebarProps) {
  const { queue, cards } = useSideTeam(p);
  const aside = useRef<HTMLElement>(null);
  useEffect(() => { if (p.open) aside.current?.querySelector<HTMLElement>("a, button")?.focus(); }, [p.open]); // the opened drawer takes focus
  const session = p.navSession;
  const input = navInputOf({ sessions: p.sessions, sel: { ...p.sel, session }, ideasCount: p.ideasCount, queue });
  const home = homeEntry(p.sel);

  return (
    <aside ref={aside} class={`sidebar drawer${p.open ? " open" : ""}`} data-testid="sidebar" aria-label="Main navigation">
      <div class="side-brand">
        {session !== undefined && p.sessions.some((s) => s.name === session) ? <SessionIcon name={session} size="brand" /> : <Logo />}
        <b class="lbl">herdr relay</b>
        <span class="side-grow" />
        <button type="button" class="side-sec-btn side-collapse" data-testid="side-collapse" aria-pressed={p.rail} aria-label={p.rail ? "Expand sidebar" : "Collapse sidebar"} onClick={p.onRail}><Icon name="panel" /></button>
      </div>
      <div class="side-scroll">
        <section class="side-nav" aria-label="home">
          <a class={`side-i${home.current ? " is-on" : ""}`} data-testid={home.testid} href={home.href} aria-current={home.current ? "page" : undefined} onClick={p.onNavigate}>
            <Icon name={home.icon} />
            <span class="lbl">{home.label}</span>
          </a>
        </section>
        <SessionList
          sessions={p.sessions} order={p.order} loaded={p.loaded} selected={p.sel.session} rail={p.rail} progress={p.progress}
          onNavigate={p.onNavigate} onStop={p.onStop} onStart={p.onStart} onDelete={p.onDelete} onNew={p.onNew}
        />
        <div class="side-rule" />
        <SidebarNav entries={workspaceEntries(input)} onNavigate={p.onNavigate} />
        <SideSpaces tree={p.tree} sel={p.sel} onNavigate={p.onNavigate} />
        {cards !== undefined && session !== undefined && (
          <>
            <div class="side-rule" />
            <SidebarTeam session={session} cards={cards} now={p.now} roomHome={onRoomHome(p.sel)} onNavigate={p.onNavigate} rail={p.rail} />
          </>
        )}
      </div>
      <SidebarFoot terminals={terminalsEntry(input)} browsers={p.browsers} usageCurrent={p.sel.usage === true} onSettings={p.onSettings} onLogout={p.onLogout} onNavigate={p.onNavigate} />
    </aside>
  );
}
