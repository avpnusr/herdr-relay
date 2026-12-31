// The workspace screen: sidebar | page slot (the Team room, or the tab strip over the main area, Ideas, ...), top bar above the page. It owns the connection of one login, applies the resolved
// route (entry points redirect once with location.replace) and wires stop. Selection is the URL; herdr's own focus never moves the view.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { stillAuthed } from "./auth.ts";
import "./settingsstore.ts"; // registers the handlers of the settings messages (the palette follows the server)
import { chipCounts, followIdeas, ideaLists } from "./ideas.ts";
import { chipCount } from "./ideasview.ts";
import { containerFlag, containersStatus, requestContainersStatus } from "./containers.ts";
import { IdeasView } from "./IdeasView.tsx";
import { DeliverablesPage } from "./work/DeliverablesPage.tsx";
import { MissionsPage } from "./work/MissionsPage.tsx";
import { UsagePage } from "./UsagePage.tsx";
import { ActivityPage } from "./work/ActivityPage.tsx";
import { EmptyPage } from "./EmptyPage.tsx";
import { TerminalsPage } from "./TerminalsPage.tsx";
import { pushTapPending, resolveRoute } from "./nav.ts";
import { roomFocus } from "./room/roomfocus.ts";
import { AskTitle } from "./AskTitle.tsx";
import { PhoneNav } from "./room/PhoneNav.tsx";
import { phoneCurrentOf } from "./room/phonenav.ts";
import { RoomPage } from "./room/RoomPage.tsx";
import { closeRenameUnlessRoute } from "./tabrename.ts";
import { sessionOrder, settingsLoaded, syncDraft } from "./sessionorder.ts";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { decideReply, pendingReply, replyTimeLeft } from "./pendingreply.ts";
import { parseRoute, roomHref, tabHref } from "./route.ts";
import { SetupPage, useSetupOpener } from "./setup/SetupPage.tsx";
import { Sidebar, type SidebarProps } from "./Sidebar.tsx";
import { PHONE_QUERY } from "./breakpoint.ts";
import { CommandPalette } from "./CommandPalette.tsx";
import { useCommandMenu } from "./useCommandMenu.ts";
import { goToAgent } from "./room/openagent.ts";
import { onRoomHome } from "./sidebarview.ts";
import { browserStore, clearWidth, commitWidth, readWidth, showHandle } from "./sidebarwidth.ts";
import { commitRail, readRail } from "./sidebarrail.ts";
import { RedirectGate, navSession, selectionOf, showable } from "./shellstate.ts";
import { TopBar } from "./TopBar.tsx";
import { SettingsPanel } from "./SettingsPanel.tsx";
import { initPanel, openPanel, openPanelAtHome, panelOpen } from "./panelstate.ts";
import { RequestPage } from "./agents/RequestPage.tsx";
import { assignHash, type RunDeps } from "./commandrun.ts";
import { askLogout } from "./agents/LogoutAll.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { NewSessionDialog } from "./NewSessionDialog.tsx";
import { MemberDialog } from "./MemberDialog.tsx";
import { ShellDialogs } from "./ShellDialogs.tsx";
import { addShown } from "./memberadd.ts";
import { editing } from "./memberedit.ts";
import { manager } from "./templatedraft.ts";
import { requestMembers } from "./members.ts";
import { codeText, requestErrorText, suggestDirs } from "./lifecycle.ts";
import { failedProgress } from "./sessions.ts";
import { startBadgeSync, realBadgeEnv } from "./badge.ts";
import { applyServerMsg, connection, dismissProgress, lastError, progress, send, sendDeleteSession, sendNewSession, sendStartSession, sessions, sessionsLoaded, setConnection, setTransport, trees, wantedSubs } from "./store.ts";
import { startQueue } from "./queueview.ts";
import { connect, type Connection } from "./ws.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { useAttention } from "./useAttention.ts";
import { useNow } from "./useNow.ts";
import { useHash } from "./useHash.ts";
import { HomePage } from "./HomePage.tsx";
import { useMedia } from "./usemedia.ts";
import { MoreSheet } from "./MoreSheet.tsx";
import { useSignal } from "./useSignal.ts";
import { realEnv, startViewReporter } from "./viewreport.ts";

export function Shell({ browsers, onLogout, onExpired }: { browsers: number; onLogout(all: boolean, agentsOff?: true): void; onExpired(): void }) {
  const hash = useHash();
  const route = parseRoute(hash);
  const conn = useSignal(connection);
  const list = useSignal(sessions);
  const loaded = useSignal(sessionsLoaded);
  const all = useSignal(trees);
  const err = useSignal(lastError);
  const [now] = useNow(30_000); // the one server-clock tick: the age of an agent in its state and the done window
  useAttention(now); // follows the trees of every running session in the background (the session rows read them); the list it returns is no longer shown
  const wsRef = useRef<Connection | null>(null);
  const gate = useRef(new RedirectGate());
  const lastSpace = useRef(new Map<string, string>());
  const lastShown = useRef<string | undefined>(undefined);
  useEffect(() => {
    const clear = () => gate.current.onHashChange(); // every hashchange re-arms the redirect gate
    addEventListener("hashchange", clear);
    return () => removeEventListener("hashchange", clear);
  }, []);
  const [drawer, setDrawer] = useState(false);
  const phone = useMedia(PHONE_QUERY);
  const open = useSignal(panelOpen); // the settings panel: not a route, an overlay outside .shell; .shell is inert while it is open
  useEffect(() => initPanel(window), []);
  useEffect(() => { if (route.name === "agents" && route.id === undefined) openPanelAtHome("integrations"); }, [hash]); // after initPanel
  useEffect(() => startBadgeSync(realBadgeEnv), []); // the cursors and the app icon badge (the activity head handler registers when activity.ts is imported, which badge.ts does)
  useEffect(() => startViewReporter(realEnv), []); // tells the server which tab is on screen, so a push is not sent for it
  const wasOpen = useRef(false);
  useEffect(() => { // focus goes back to where the panel was opened: the entry button, or on a phone (the drawer is closed by then) the drawer toggle
    if (open) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const sel = matchMedia(PHONE_QUERY).matches ? '[data-testid="drawer-toggle"]' : '[data-testid="settings-open"]'; // every phone route has exactly one drawer toggle (the bar's Menu, or the tab strip's)
    document.querySelector<HTMLElement>(sel)?.focus();
  }, [open]);
  useLayoutEffect(() => { // Escape closes the phone drawer and gives focus back to its toggle (an outside press is the scrim); attached with the drawer, not after the paint
    if (!drawer) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDrawer(false);
      document.querySelector<HTMLElement>('[data-testid="drawer-toggle"]')?.focus();
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [drawer]);
  // sidebar width: undefined = the CSS default (16.75rem); a stored number is applied as --sidebar-user on <html>, where --sidebar-w is defined.
  // `sbw` is the REAL rendered width (CSS clamps included), measured after every change, so the handle's ARIA values are never a guess.
  const [rail, setRail] = useState(() => readRail(browserStore())); // the collapsed rail (desktop only: CSS), stored like the width
  const [userWidth, setUserWidth] = useState(() => readWidth(browserStore()));
  const [vw, setVw] = useState(innerWidth);
  const [sbw, setSbw] = useState(0);
  useEffect(() => {
    const on = () => setVw(innerWidth);
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, []);
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    if (userWidth === undefined) root.removeProperty("--sidebar-user"); else root.setProperty("--sidebar-user", `${userWidth}px`);
    setSbw(Math.round(document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().width ?? 0));
  }, [userWidth, vw]);
  useEffect(() => () => document.documentElement.style.removeProperty("--sidebar-user"), []);
  const [confirm, setConfirm] = useState<{ kind: "stop" | "delete"; name: string } | undefined>();
  const [newOpen, setNewOpen] = useState(false);
  const [offline, setOffline] = useState<string | undefined>(); // a Start that could not be sent
  const prog = useSignal(progress);
  const [notSent, setNotSent] = useState(false);
  const cstatus = useSignal(containersStatus); // the pre-flight status of container sessions (undefined until the first answer): the sidebar tag, the dialog row, the reply dialog
  useEffect(() => { if (conn === "up") requestContainersStatus(); }, [conn]); // every (re)connect asks for the status: the server pushes later changes itself

  // one connection per login; it replays only the read subscriptions after a reconnect (never term.*)
  useEffect(() => {
    const ws = connect({
      onMsg: applyServerMsg,
      onState: (s) => {
        setConnection(s === "open" ? "up" : "down");
        // an expired login shows as a socket that keeps dying: probe instead of reconnecting forever
        if (s === "closed") void stillAuthed().then((ok) => { if (!ok) onExpired(); });
      },
      replay: wantedSubs,
    });
    wsRef.current = ws;
    setTransport(ws);
    return () => { setTransport(undefined); wsRef.current = null; ws.close(); };
  }, []);

  // the list must have arrived before a route can mean "no sessions"
  useSetupOpener(conn, route.name);
  const order = useSignal(sessionOrder);
  const orderKnown = useSignal(settingsLoaded);
  useEffect(() => syncDraft(), [list]); // a session that appears or vanishes while the order is edited
  const resolved = loaded || route.name === "home" || route.name === "agents" ? resolveRoute(route, all, list) : ({ kind: "wait" } as const); // Home draws its frame before the list arrives
  const to = resolved.kind === "redirect" && resolved.hash !== hash ? resolved.hash : undefined;
  // A push tap (`?reply=<pane>`): the marker moves into memory and out of the address bar at once, BEFORE any redirect below applies (a newer tap replaces an older marker).
  useEffect(() => {
    if (route.name !== "tab" || !hash.includes("?")) return; // any query on a tab route is dropped from the address bar; only a valid marker is kept, in memory
    if (route.reply !== undefined) pendingReply.set({ session: route.session, pane: route.reply, at: Date.now(), open: false });
    location.replace(route.reply !== undefined ? roomHref(route.session) : tabHref(route.session, route.tab, route.pane)); // a push tap lands on the room directly: no terminal tab (no streams, no history entry)
  }, [hash]);
  useEffect(() => {
    if (route.name === "tab" && hash.includes("?")) return; // the effect above replaces this hash; the redirect decides on the plain one
    const target = gate.current.next(hash, resolved);
    if (target !== undefined) location.replace(target);
  }, [to, hash]);

  // The marker waits for its pane, then the room takes the tap (RoomPage: the hero or the card, its composer open for a pane that is not blocked). It expires, so nothing pops open later.
  const pending = useSignal(pendingReply);
  useEffect(() => {
    if (pending === undefined) return;
    const tree = all.get(pending.session);
    const real = list.some((s) => s.name === pending.session && s.state === "running") && tree !== undefined && tree.instance !== "";
    const d = decideReply(pending, tree, real, Date.now());
    if (d.kind === "drop") { pendingReply.set(undefined); return; }
    if (d.kind === "wait") return;
    roomFocus.set({ session: pending.session, pane: pending.pane, at: pending.at, compose: d.open });
    pendingReply.set(undefined);
  }, [pending, all, list]);
  useEffect(() => {
    if (pending === undefined) return;
    const t = setTimeout(() => pendingReply.set(undefined), replyTimeLeft(pending, Date.now()));
    return () => clearTimeout(t);
  }, [pending?.at, pending?.pane, pending?.session]);

  const sel = selectionOf(route, resolved, all, lastSpace.current);
  if (!sel.ideas && sel.session !== undefined && sel.workspaceId !== undefined) lastSpace.current.set(sel.session, sel.workspaceId); // the Ideas view opens on the space you came from
  const navName = navSession(sel.session, lastShown.current, list, orderKnown ? order : undefined); // Activity and Usage keep the navigation of the session you came from [lc76-p3]
  if (showable(list, navName)) lastShown.current = navName;
  const ideaItems = useSignal(ideaLists).get(navName ?? "")?.items;
  const ideaSession = showable(list, navName) ? navName : undefined; // the server answers a stopped session with an error
  useEffect(() => (ideaSession === undefined ? undefined : startQueue(ideaSession)), [ideaSession]); // the ONE queue loop of the app (a singleton): the room, the queue page and the sidebar badge only read its answer
  const adds = useSignal(addShown); // "Add team member" is hosted here: it must outlive the phone drawer and the More sheet [lc94-p11a]
  const edits = useSignal(editing) !== undefined; // the same dialog for editing and for the templates alone [p10b]
  const templatesOnly = useSignal(manager).only === true;
  useEffect(() => { if (conn === "up" && ideaSession !== undefined) requestMembers(ideaSession); }, [conn, ideaSession]);
  useEffect(() => followIdeas(ideaSession), [ideaSession]); // follows the list of the selected session while the page is visible (the sidebar's Ideas count, the view)
  useEffect(() => closeRenameUnlessRoute(sel.session, sel.tab), [sel.session, sel.tab]); // the rename field goes with its tab
  const tree = navName !== undefined ? all.get(navName) : undefined;
  const view = resolved.kind === "view" && !pushTapPending(route) ? resolved : undefined;
  const phoneNav = resolved.kind !== "view"; // the tab routes keep the tab strip's ☰ (one drawer toggle per route); every other route gets the bottom bar on a phone
  const phoneCurrent = phoneCurrentOf(sel);
  const sheet = drawer && phoneNav && phone; // More on a phone is its own sheet [lc85]; the tab routes keep the sidebar drawer

  const confirmed = (typedName: string) => {
    if (confirm === undefined) return;
    lastError.set(undefined);
    const sent = confirm.kind === "stop" ? send({ t: "session.stop", name: confirm.name, typedName }) : sendDeleteSession(confirm.name, typedName);
    if (!sent) { setNotSent(true); return; } // offline: keep the dialog, nothing was sent
    setNotSent(false);
    setConfirm(undefined);
  };
  const start = (name: string) => {
    lastError.set(undefined);
    dismissProgress(name);
    setOffline(sendStartSession(name) ? undefined : `Not connected: ${sanitizeLabel(name)} was not started.`); // nothing was sent: the row stays usable
  };
  const ask = (kind: "stop" | "delete", name: string) => { setNotSent(false); setConfirm({ kind, name }); };

  const cmd = useCommandMenu(open || newOpen || confirm !== undefined); // the command menu (Ctrl/Cmd+K, the top bar's Search): an overlay outside .shell; its close gives focus back unless an action opened another overlay
  const deps: RunDeps = { // what a chosen item does; every command closes the phone drawer
    setHash: (h) => { setDrawer(false); assignHash(h); },
    newSession: () => { setDrawer(false); setNewOpen(true); },
    settings: () => { setDrawer(false); openPanel(); },
    panel: (section) => { setDrawer(false); openPanel(section); },
    signOut: () => onLogout(false),
    agent: (s, p) => goToAgent(s, p, onRoomHome(sel)),
  };

  const newDialog = newOpen && ( // the dialog opens over the room as well as over the terminals
    <NewSessionDialog existing={list.map((s) => s.name)} dirs={suggestDirs(all)} onSubmit={(n, d, r, c, m, one, extras, extraModel) => sendNewSession(n, d, r, containerFlag(c === true, cstatus), m, one, extras, extraModel)} onCancel={() => setNewOpen(false)} />
  );

  const side: SidebarProps = {
    sessions: list, order, loaded, tree, sel, navSession: navName, now, open: drawer, browsers,
    ideasCount: chipCount(ideaItems !== undefined ? chipCounts(ideaItems) : undefined),
    progress: prog, onNavigate: () => setDrawer(false), onStop: (n) => ask("stop", n), onDelete: (n) => ask("delete", n),
    onStart: start, onNew: () => setNewOpen(true), onLogout: (all) => { setDrawer(false); askLogout(all, onLogout); }, onSettings: () => { setDrawer(false); openPanel(); },
    rail, onRail: () => { commitRail(browserStore(), !rail); setRail(!rail); },
  };

  return (
    <>
    <div class={`shell${rail ? " is-rail" : ""}`} data-testid="shell" inert={open || cmd ? true : undefined}>
      {!sheet && <Sidebar {...side} open={drawer} />}
      {showHandle(vw) && !rail && (
        <ResizeHandle
          width={sbw}
          onWidth={setUserWidth}
          onCommit={(n) => commitWidth(browserStore(), n, innerWidth)}
          onCancel={() => setUserWidth(readWidth(browserStore()))}
          onReset={() => { clearWidth(browserStore()); setUserWidth(undefined); }}
        />
      )}
      {drawer && !sheet && <div class="drawer-scrim open" onClick={() => setDrawer(false)} aria-hidden="true" />}
      {sheet && <MoreSheet {...side} />}
      <div class="work">
        <TopBar sessions={list} order={order} selected={sel.session} />
        {conn === "down" && (
          <div class="banner" role="status">
            <span>Disconnected, reconnecting…</span>
            <button type="button" onClick={() => wsRef.current?.reconnect()}>Retry now</button>
          </div>
        )}
        {err && (
          <p class="banner" role="alert">
            <span>{requestErrorText(err.code, err.ref)}</span> <button type="button" onClick={() => lastError.set(undefined)}>Dismiss</button>
          </p>
        )}
        {offline && (
          <p class="banner" role="alert" data-testid="start-offline">
            <span>{offline}</span> <button type="button" onClick={() => setOffline(undefined)}>Dismiss</button>
          </p>
        )}
        {!newOpen && failedProgress(prog).map(([name, p]) => (
          <p key={name} class="banner" role="alert" data-testid="progress-failed">
            <span>{sanitizeLabel(name)}: {codeText(p.code)}</span> <button type="button" onClick={() => dismissProgress(name)}>Dismiss</button>
          </p>
        ))}
        {resolved.kind === "room" ? <RoomPage session={resolved.session} view={resolved.view} item={resolved.item} scope={resolved.scope} onNewSession={() => setNewOpen(true)} dialogOpen={newOpen} />
          : view ? <TerminalsPage session={view.session} tab={view.tab} pane={view.pane} tree={tree} sel={sel} drawerOpen={drawer} onDrawer={() => setDrawer(!drawer)} />
          : resolved.kind === "ideas" ? <IdeasView session={resolved.session} />
          : resolved.kind === "missions" ? <MissionsPage session={resolved.session} id={resolved.id} />
          : resolved.kind === "deliverables" ? <DeliverablesPage session={resolved.session} id={resolved.id} query={resolved.query} />
          : resolved.kind === "timeline" ? <ActivityPage activity={resolved.activity} query={resolved.query} />
          : resolved.kind === "usage" ? <UsagePage limit={resolved.limit} meter={resolved.meter} /> : resolved.kind === "setup" ? <SetupPage /> : resolved.kind === "agents" ? <RequestPage key={resolved.id} id={resolved.id} />
          : resolved.kind === "home" ? <HomePage sessions={list} order={order} trees={all} progress={prog} now={now} loaded={loaded && orderKnown} up={conn === "up"} phone={phone} onStart={start} onNew={() => setNewOpen(true)} />
          : resolved.kind === "empty" ? <EmptyPage route={route} list={list} prog={prog} onStart={start} />
          : <div class="main-area"><p class="empty" role="status">{loaded ? "Loading session…" : "Loading sessions…"}</p></div>}
      </div>
      <AskTitle session={ideaSession} />
      {phoneNav && <PhoneNav session={ideaSession} current={phoneCurrent} drawerOpen={drawer} onMenu={() => setDrawer(!drawer)} />}
      {confirm !== undefined && (
        <ConfirmDialog
          title={confirm.kind === "stop" ? "Stop session?" : "Delete session?"}
          body={confirm.kind === "stop"
            ? `This stops the herdr server of ${sanitizeLabel(confirm.name)} and ends every agent and shell in it. Type the session name to confirm.`
            : `This removes the saved layout of ${sanitizeLabel(confirm.name)} for good. Type the session name to confirm.`}
          confirmLabel={confirm.kind === "stop" ? "Stop session" : "Delete session"} name={confirm.name} danger
          onConfirm={confirmed} onCancel={() => { setConfirm(undefined); setNotSent(false); }}
          notice={notSent ? `Not connected: the ${confirm.kind} request was not sent.` : undefined}
        />
      )}
      {newDialog}
      {(adds || edits || templatesOnly) && <MemberDialog />}
      <ShellDialogs />
    </div>
    {open && <SettingsPanel />}
    {cmd && <CommandPalette sources={{ sessions: list, order, sel, ideasCount: chipCount(ideaItems !== undefined ? chipCounts(ideaItems) : undefined), tree, ideas: ideaItems ?? [], now }} deps={deps} />}
    </>
  );
}
