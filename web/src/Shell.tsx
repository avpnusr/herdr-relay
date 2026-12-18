// The workspace screen: sidebar | tab strip over the main area, status bar below. It owns the connection of one login, applies the resolved
// route (entry points redirect once with location.replace) and wires stop. Selection is the URL; herdr's own focus never moves the view.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { stillAuthed } from "./auth.ts";
import "./settingsstore.ts"; // registers the handlers of the settings messages (the palette follows the server)
import { chipCounts, followIdeas, ideaLists } from "./ideas.ts";
import { chipCount } from "./ideasview.ts";
import { containerFlag, containersStatus, requestContainersStatus } from "./containers.ts";
import { IdeasView } from "./IdeasView.tsx";
import { TimelineView } from "./TimelineView.tsx";
import { MainArea } from "./MainArea.tsx";
import { resolveRoute } from "./nav.ts";
import { closeRenameUnlessRoute } from "./tabrename.ts";
import { sessionOrder, settingsLoaded, syncDraft } from "./sessionorder.ts";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { decideReply, pendingReply, replyTimeLeft } from "./pendingreply.ts";
import { parseRoute, tabHref } from "./route.ts";
import { Sidebar } from "./Sidebar.tsx";
import { browserStore, clearWidth, commitWidth, readWidth, showHandle } from "./sidebarwidth.ts";
import { blockedBadge, emptyMessage, RedirectGate, selectionOf, statusBarText, tabRows } from "./shellstate.ts";
import { StatusBar } from "./StatusBar.tsx";
import { SettingsPanel } from "./SettingsPanel.tsx";
import { initPanel, openPanel, panelOpen } from "./panelstate.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { NewSessionDialog } from "./NewSessionDialog.tsx";
import { codeText, requestErrorText, suggestDirs } from "./lifecycle.ts";
import { canStart, failedProgress } from "./sessions.ts";
import { startBadgeSync, realBadgeEnv } from "./badge.ts";
import { applyServerMsg, connection, dismissProgress, lastError, progress, send, sendDeleteSession, sendNewSession, sendStartSession, sessions, sessionsLoaded, setConnection, setTransport, trees, wantedSubs } from "./store.ts";
import { QueuePage } from "./QueuePage.tsx";
import { TabStrip } from "./TabStrip.tsx";
import { connect, type Connection } from "./ws.ts";
import { StatusPill } from "./StatusPill.tsx";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { useAttention } from "./useAttention.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";
import { realEnv, startViewReporter } from "./viewreport.ts";

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

export function Shell({ browsers, onLogout, onExpired }: { browsers: number; onLogout(all: boolean): void; onExpired(): void }) {
  const hash = useHash();
  const route = parseRoute(hash);
  const conn = useSignal(connection);
  const list = useSignal(sessions);
  const loaded = useSignal(sessionsLoaded);
  const all = useSignal(trees);
  const err = useSignal(lastError);
  const [now] = useNow(30_000); // the one server-clock tick: the age of an agent in its state and the done window
  const items = useAttention(now); // follows the trees of every running session
  const wsRef = useRef<Connection | null>(null);
  const gate = useRef(new RedirectGate());
  const lastSpace = useRef(new Map<string, string>());
  useEffect(() => {
    const clear = () => gate.current.onHashChange(); // every hashchange re-arms the redirect gate
    addEventListener("hashchange", clear);
    return () => removeEventListener("hashchange", clear);
  }, []);
  const [drawer, setDrawer] = useState(false);
  const open = useSignal(panelOpen); // the settings panel: not a route, an overlay outside .shell; .shell is inert while it is open
  useEffect(() => initPanel(window), []);
  useEffect(() => startBadgeSync(realBadgeEnv), []); // the cursors and the app icon badge (the activity head handler registers when activity.ts is imported, which badge.ts does)
  useEffect(() => startViewReporter(realEnv), []); // tells the server which tab is on screen, so a push is not sent for it
  const wasOpen = useRef(false);
  useEffect(() => { // focus goes back to where the panel was opened: the entry button, or on a phone (the drawer is closed by then) the drawer toggle
    if (open) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const sel = matchMedia("(max-width: 719px)").matches ? '[data-testid="drawer-toggle"]' : '[data-testid="settings-open"]';
    document.querySelector<HTMLElement>(sel)?.focus();
  }, [open]);
  useEffect(() => { // Escape closes the phone drawer and gives focus back to its toggle (an outside press is the scrim)
    if (!drawer) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDrawer(false);
      document.querySelector<HTMLElement>('[data-testid="drawer-toggle"]')?.focus();
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [drawer]);
  // sidebar width: undefined = the CSS default (26ch); a stored number is applied as --sidebar-user on <html>, where --sidebar-w is defined.
  // `sbw` is the REAL rendered width (CSS clamps included), measured after every change, so the handle's ARIA values are never a guess.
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
  const order = useSignal(sessionOrder);
  const orderKnown = useSignal(settingsLoaded);
  useEffect(() => syncDraft(), [list]); // a session that appears or vanishes while the order is edited
  const resolved = loaded ? resolveRoute(route, all, list, orderKnown ? order : undefined) : ({ kind: "wait" } as const);
  const to = resolved.kind === "redirect" && resolved.hash !== hash ? resolved.hash : undefined;
  // A push tap (`?reply=<pane>`): the marker moves into memory and out of the address bar at once, BEFORE any redirect below applies (a newer tap replaces an older marker).
  useEffect(() => {
    if (route.name !== "tab" || !hash.includes("?")) return; // any query on a tab route is dropped from the address bar; only a valid marker is kept, in memory
    if (route.reply !== undefined) pendingReply.set({ session: route.session, pane: route.reply, at: Date.now(), open: false });
    location.replace(tabHref(route.session, route.tab, route.pane));
  }, [hash]);
  useEffect(() => {
    if (route.name === "tab" && hash.includes("?")) return; // the effect above replaces this hash; the redirect decides on the plain one
    const target = gate.current.next(hash, resolved);
    if (target !== undefined) location.replace(target);
  }, [to, hash]);

  // The marker waits for its pane, then zooms it like an agent-row click; a blocked pane stays zoom only, any other opens the Reply box (MainArea). It expires, so nothing pops open later.
  const pending = useSignal(pendingReply);
  useEffect(() => {
    if (pending === undefined || pending.navigated === true) return;
    const tree = all.get(pending.session);
    const real = list.some((s) => s.name === pending.session && s.state === "running") && tree !== undefined && tree.instance !== "";
    const d = decideReply(pending, tree, real, Date.now());
    if (d.kind === "drop") { pendingReply.set(undefined); return; }
    if (d.kind === "wait") return;
    location.hash = tabHref(pending.session, d.tab, pending.pane);
    pendingReply.set(d.open ? { ...pending, navigated: true, open: true } : undefined);
  }, [pending, all, list]);
  useEffect(() => {
    if (pending === undefined) return;
    const t = setTimeout(() => pendingReply.set(undefined), replyTimeLeft(pending, Date.now()));
    return () => clearTimeout(t);
  }, [pending?.at, pending?.pane, pending?.session]);

  const sel = selectionOf(route, resolved, all, lastSpace.current);
  if (!sel.ideas && !sel.queue && sel.session !== undefined && sel.workspaceId !== undefined) lastSpace.current.set(sel.session, sel.workspaceId); // the Ideas view opens on the space you came from
  const ideaItems = useSignal(ideaLists).get(sel.session ?? "")?.items;
  const ideaSession = list.some((s) => s.name === sel.session && (s.state === "running" || s.state === "disconnected")) ? sel.session : undefined; // the server answers a stopped session with an error
  useEffect(() => followIdeas(ideaSession), [ideaSession]); // follows the list of the selected session while the page is visible (the Ideas chip counts, the view)
  useEffect(() => closeRenameUnlessRoute(sel.session, sel.tab), [sel.session, sel.tab]); // the rename field goes with its tab
  const tree = sel.session !== undefined ? all.get(sel.session) : undefined;
  const view = resolved.kind === "view" ? resolved : undefined;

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

  return (
    <>
    <div class="shell" data-testid="shell" inert={open ? true : undefined}>
      <Sidebar
        sessions={list} order={order} loaded={loaded} tree={tree} sel={sel} items={items} now={now} open={drawer} browsers={browsers}
        progress={prog} onNavigate={() => setDrawer(false)} onStop={(n) => ask("stop", n)} onDelete={(n) => ask("delete", n)}
        onStart={start} onNew={() => setNewOpen(true)} onLogout={onLogout} onSettings={() => { setDrawer(false); openPanel(); }}
      />
      {showHandle(vw) && (
        <ResizeHandle
          width={sbw}
          onWidth={setUserWidth}
          onCommit={(n) => commitWidth(browserStore(), n, innerWidth)}
          onCancel={() => setUserWidth(readWidth(browserStore()))}
          onReset={() => { clearWidth(browserStore()); setUserWidth(undefined); }}
        />
      )}
      {drawer && <div class="drawer-scrim open" onClick={() => setDrawer(false)} aria-hidden="true" />}
      <div class="work">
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
        <TabStrip session={sel.session} tabs={tabRows(tree, sel)} sel={sel} drawerOpen={drawer} onDrawer={() => setDrawer(!drawer)} ideas={sel.session !== undefined ? { session: sel.session, count: chipCount(ideaItems !== undefined ? chipCounts(ideaItems) : undefined), active: sel.ideas === true } : undefined} queue={sel.session !== undefined && list.some((s) => s.name === sel.session && s.state === "running") ? { session: sel.session, active: sel.queue === true } : undefined} />
        {view ? <MainArea session={view.session} tab={view.tab} pane={view.pane} />
          : resolved.kind === "ideas" ? <IdeasView session={resolved.session} />
          : resolved.kind === "queue" ? <QueuePage session={resolved.session} />
          : resolved.kind === "timeline" ? <TimelineView />
          : resolved.kind === "empty" ? (
            <div class="main-area" data-testid="empty-state">
              <div class="empty">
                <p data-testid="empty-message">{emptyMessage(route, list)}</p>
                {list.length > 0 && (
                  <ul class="empty-list">
                    {list.map((s) => (
                      <li key={s.name}>
                        <span class="mono">{sanitizeLabel(s.name)}</span> <StatusPill state={s.state} /> {s.state === "running" && blockedBadge(s) > 0 ? `${blockedBadge(s)} blocked` : ""}
                        {canStart(s) && prog.get(s.name) === undefined && <button type="button" data-testid="empty-start" onClick={() => start(s.name)}>Start</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )
          : <div class="main-area"><p class="empty" role="status">{loaded ? "Loading session…" : "Loading sessions…"}</p></div>}
      </div>
      <StatusBar where={statusBarText(tree, sel)} />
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
      {newOpen && (
        <NewSessionDialog existing={list.map((s) => s.name)} dirs={suggestDirs(all)} onSubmit={(n, d, r, c, m) => sendNewSession(n, d, r, containerFlag(c === true, cstatus), m)} onCancel={() => setNewOpen(false)} />
      )}
    </div>
    {open && <SettingsPanel />}
    </>
  );
}
