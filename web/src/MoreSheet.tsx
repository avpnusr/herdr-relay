// The phone's "More" [lc85 §17.3]: a modal bottom sheet with every destination of the sidebar that the bottom bar (Team, Chat, Ideas) has not. Sessions, My team and Account open
// inside it, with the sidebar's own parts (so the row menus, the order mode and the spaces stay). The Shell renders it instead of the sidebar drawer and closes it on Escape.
import { OwnerAvatar } from "./OwnerAvatar.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { openPanel } from "./panelstate.ts";
import { Icon } from "./room/Icon.tsx";
import type { IconName } from "./room/icons.ts";
import { trapIndex } from "./room/drawer.ts";
import { useModalLock } from "./room/useModalLock.ts";
import { usageHref } from "./route.ts";
import { SessionList } from "./SessionList.tsx";
import { type SidebarProps, SideSpaces, useSideTeam } from "./Sidebar.tsx";
import { SidebarTeam } from "./SidebarTeam.tsx";
import { logoutAllLabel, navInputOf, onRoomHome, terminalsEntry, workspaceEntries } from "./sidebarview.ts";
import { connection } from "./store.ts";
import { useSignal } from "./useSignal.ts";

type View = "menu" | "sessions" | "team" | "account";
const TITLE: Record<View, string> = { menu: "More", sessions: "Sessions", team: "My team", account: "Account" };

function Tile({ id, icon, label, count, href, current, onClick }: { id: string; icon: IconName; label: string; count?: string; href?: string; current?: boolean; onClick(): void }) {
  const inner = <><Icon name={icon} /><span>{label}</span>{count !== undefined && <span class="side-bdg">{count}</span>}</>;
  return href === undefined
    ? <button type="button" class="more-tile" data-testid={id} onClick={onClick}>{inner}</button>
    : <a class="more-tile" data-testid={id} href={href} aria-current={current ? "page" : undefined} onClick={onClick}>{inner}</a>;
}

/** The sidebar's props; `onNavigate` closes the sheet. */
export function MoreSheet(p: SidebarProps) {
  const [view, setView] = useState<View>("menu");
  const conn = useSignal(connection);
  const { queue, cards } = useSideTeam(p);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useModalLock(root, "drawer-toggle");
  const focusables = () => [...box.current!.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input")].filter((e) => e.getClientRects().length > 0);
  useEffect(() => { focusables()[0]?.focus(); }, [view]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const els = focusables();
    const to = trapIndex(els.indexOf(document.activeElement as HTMLElement), els.length, e.shiftKey);
    if (to !== undefined) { e.preventDefault(); els[to].focus(); }
  };
  const session = p.navSession;
  const input = navInputOf({ sessions: p.sessions, sel: { ...p.sel, session }, ideasCount: p.ideasCount, queue });
  const entries = workspaceEntries(input);
  const q = entries.find((e) => e.testid === "nav-queue");
  const activity = entries.find((e) => e.testid === "timeline-open")!;
  const missions = entries.find((e) => e.testid === "nav-missions");
  const deliverables = entries.find((e) => e.testid === "nav-deliverables");
  const terminals = terminalsEntry(input);
  const panel = (section?: string) => () => { p.onNavigate(); if (section === undefined) p.onSettings(); else openPanel(section); };
  return (
    <div ref={root}>
      <div class="drawer-scrim open" onClick={p.onNavigate} aria-hidden="true" />
      <div class="sidebar more-sheet" ref={box} role="dialog" aria-modal="true" aria-label={TITLE[view]} data-testid="more-sheet" onKeyDown={onKey}>
        <div class="more-head">
          {view !== "menu" && <button type="button" class="more-btn" data-testid="more-back" aria-label="Back to More" onClick={() => setView("menu")}><Icon name="chevron-left" /></button>}
          <h2>{TITLE[view]}</h2>
          <button type="button" class="more-btn" data-testid="more-close" aria-label="Close" onClick={p.onNavigate}><Icon name="close" /></button>
        </div>
        {view === "menu" && (
          <div class="more-grid">
            <Tile id="more-sessions" icon="panel" label="Sessions" onClick={() => setView("sessions")} />
            {missions !== undefined && <Tile id="more-missions" icon={missions.icon} label="Missions" href={missions.href} current={missions.current} onClick={p.onNavigate} />}
            {q !== undefined && <Tile id="more-queue" icon={q.icon} label="Worker queue" count={q.count} href={q.href} current={q.current} onClick={p.onNavigate} />}
            {deliverables !== undefined && <Tile id="more-deliverables" icon={deliverables.icon} label="Deliverables" href={deliverables.href} current={deliverables.current} onClick={p.onNavigate} />}
            <Tile id="more-activity" icon={activity.icon} label="Activity" href={activity.href} current={activity.current} onClick={p.onNavigate} />
            <Tile id="more-usage" icon="usage" label="Usage" href={usageHref()} current={p.sel.usage === true} onClick={p.onNavigate} />
            {cards !== undefined && <Tile id="more-team" icon="team" label="My team" onClick={() => setView("team")} />}
            <Tile id="more-settings" icon="settings" label="Settings" onClick={panel()} />
            <Tile id="more-diagnostics" icon="diagnostics" label="Diagnostics" onClick={panel("diagnostics")} />
            {terminals !== undefined && <Tile id="more-terminals" icon="terminal" label="Terminals" href={terminals.href} current={terminals.current} onClick={p.onNavigate} />}
            <button type="button" class="more-tile more-wide" data-testid="more-account" onClick={() => setView("account")}><OwnerAvatar size={28} /><span>Account</span><Icon name="chevron-right" /></button>
          </div>
        )}
        {view === "sessions" && (
          <>
            <SessionList
              unfolded sessions={p.sessions} order={p.order} loaded={p.loaded} selected={p.sel.session} rail={false} progress={p.progress}
              onNavigate={p.onNavigate} onStop={p.onStop} onStart={p.onStart} onDelete={p.onDelete} onNew={p.onNew}
            />
            <SideSpaces tree={p.tree} sel={p.sel} onNavigate={p.onNavigate} />
          </>
        )}
        {view === "team" && cards !== undefined && session !== undefined && <SidebarTeam unfolded session={session} cards={cards} now={p.now} roomHome={onRoomHome(p.sel)} onNavigate={p.onNavigate} />}
        {view === "account" && (
          <div class="side-nav">
            <button type="button" class="side-i" data-testid="more-edit-profile" onClick={panel("you")}><Icon name="user" />Edit profile</button>
            <button type="button" class="side-i" data-testid="more-logout" onClick={() => p.onLogout(false)}><Icon name="logout" />Log out</button>
            <button type="button" class="side-i" data-testid="more-logout-all" onClick={() => p.onLogout(true)}><Icon name="logout" />{logoutAllLabel(p.browsers)}</button>
          </div>
        )}
        <div class={`side-conn${conn === "up" ? "" : " is-down"}`} role="status"><b aria-hidden="true" /><span>{conn === "up" ? "Connected" : "Reconnecting…"}</span></div>
      </div>
    </div>
  );
}
