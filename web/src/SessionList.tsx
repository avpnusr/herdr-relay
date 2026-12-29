// The sessions section of the sidebar [lc63 T1a-1]: the rows with their menu (Start / Stop / Delete), the order mode and the starting rows. It folds as a whole, groups
// Running / Stopped (Stopped folded) and has a filter for long lists [lc76-2b].
// Every name from herdr is a text node. The confirm dialog and the requests stay with the Shell (the callbacks).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { SessionSummary } from "../../src/shared/protocol.ts";
import { isContainerSession, containersStatus } from "./containers.ts";
import { Dot } from "./Dot.tsx";
import { SessionIcon } from "./SessionIcon.tsx";
import { iconDialog } from "./sessionicons.ts";
import { sessionHref } from "./route.ts";
import { canDelete, canStart, pendingRows, projectDirs, sortSessions } from "./sessions.ts";
import { stepText } from "./lifecycle.ts";
import { trees, type Progress } from "./store.ts";
import { blockedBadge, sessionDot } from "./shellstate.ts";
import { useDismiss } from "./useDismiss.ts";
import { Icon } from "./room/Icon.tsx";
import { focusAfterMove, movedText, orderRowView } from "./orderview.ts";
import { beginEdit, doneEdit, moveSession, orderDraft, orderStatus, resetOrder, settingsLoaded } from "./sessionorder.ts";
import { useAskCount } from "./useAskCount.ts";
import { useSignal } from "./useSignal.ts";
import { browserStore } from "./sidebarwidth.ts";
import { commitTeamOpen, readTeamOpen } from "./sidebarteam.ts";
import { FILTER_FROM, SESSIONS_KEY, sessionGroups } from "./sidebarview.ts";

interface RowProps { s: SessionSummary; container: boolean; selected: boolean; asks: number; starting: boolean; dirs: ReturnType<typeof projectDirs>; onNavigate(): void; onStop(): void; onStart(): void; onDelete(): void }

function SessionRow({ s, container, selected, asks, starting, dirs, onNavigate, onStop, onStart, onDelete }: RowProps) {
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  const toggle = useRef<HTMLButtonElement>(null);
  useDismiss(menu, wrap, closeMenu); // Escape or a press outside closes the menu
  useEffect(() => { // Escape gives focus back to the "..." button
    if (!menu) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") toggle.current?.focus(); };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [menu]);
  useEffect(() => { if (menu) wrap.current?.querySelector<HTMLElement>(".row-menu-body button")?.focus(); }, [menu]); // the first item gets focus
  const name = sanitizeLabel(s.name);
  const up = s.state === "running" || s.state === "disconnected";
  const blocked = blockedBadge(s);
  const total = blocked + asks;
  const body = (
    <>
      <Dot state={sessionDot(s)} />
      <SessionIcon name={s.name} size="row" />
      <span class="row-main"><span class="row-title">{name}</span>{starting ? <span class="row-sub">starting…</span> : !up && <span class="row-sub">{s.state}</span>}</span>
      {container && <span class="container-tag" data-testid="container-tag">container</span>}
      {total > 0 && <span class="badge badge-wait" title={asks === 0 ? `${blocked} blocked` : `${total} waiting for you`}>{total}<span class="sr-only">{asks === 0 ? " blocked" : " waiting for you"}</span></span>}
    </>
  );
  return (
    <div ref={wrap}>
      <div class="row-wrap">
        {up
          ? <a class={`row${selected ? " selected" : ""}`} data-testid="session-row" data-session={s.name} data-state={s.state} href={sessionHref(s.name)} aria-current={selected ? "true" : undefined} onClick={onNavigate}>{body}</a>
          : <div class="row" data-testid="session-row" data-session={s.name} data-state={s.state}>{body}</div>}
        {!starting && (
          <button type="button" class="row-menu" ref={toggle} data-testid="session-menu" aria-label={`Menu of ${name}`} aria-expanded={menu} onClick={() => setMenu(!menu)}>⋯</button>
        )}
        {menu && (
        <div class="row-menu-body">
          <button type="button" data-testid="session-icon-change" onClick={() => { setMenu(false); toggle.current?.focus(); iconDialog.set(s.name); }}>Change icon…</button>
          {s.state === "running" && <button type="button" class="danger" data-testid="session-stop" onClick={() => { setMenu(false); onStop(); }}>Stop {name}…</button>}
          {canStart(s) && <button type="button" data-testid="session-start" onClick={() => { setMenu(false); onStart(); }}>Start {name}</button>}
          {canDelete(s) && <button type="button" class="danger" data-testid="session-delete" onClick={() => { setMenu(false); onDelete(); }}>Delete {name}…</button>}
          {dirs.dirs.length > 0 && (
            <div class="row-menu-info" data-testid="session-dirs">
              <span>Working directory</span>
              {dirs.dirs.map((d) => <bdi key={d} class="row-menu-dir">{d}</bdi>)}
              {dirs.more > 0 && <span>+{dirs.more} more</span>}
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
}

interface OrderRowProps { s: SessionSummary; index: number; count: number; onMove(dir: -1 | 1): void }

/** One session row in edit-order mode: a plain div (never a link, no menu, no navigation) with the two move buttons. */
function OrderRow({ s, index, count, onMove }: OrderRowProps) {
  const name = sanitizeLabel(s.name);
  const v = orderRowView(index, count);
  const blocked = blockedBadge(s);
  return (
    <div class="row-wrap order-row">
      <div class="row" data-testid="session-row" data-session={s.name} data-state={s.state}>
        <Dot state={s.state} />
        <SessionIcon name={s.name} size="row" />
        <span class="row-main"><span class="row-title">{name}</span></span>
        {blocked > 0 && <span class="badge badge-wait" title={`${blocked} blocked`}>{blocked}<span class="sr-only"> blocked</span></span>}
      </div>
      <button type="button" class="order-btn" data-testid="order-up" data-session={s.name} aria-label={`Move ${name} up`} disabled={v.upDisabled} onClick={() => onMove(-1)}>▲</button>
      <button type="button" class="order-btn" data-testid="order-down" data-session={s.name} aria-label={`Move ${name} down`} disabled={v.downDisabled} onClick={() => onMove(1)}>▼</button>
    </div>
  );
}

export interface SessionListProps {
  /** the More sheet was opened for this list: it starts open whatever the sidebar's fold says */
  unfolded?: boolean;
  sessions: SessionSummary[];
  /** the owner's session order ([] = automatic) */
  order: readonly string[];
  loaded: boolean;
  /** the session the route is on */
  selected: string | undefined;
  /** the collapsed rail: no filter field there, so no filter either */
  rail: boolean;
  progress: ReadonlyMap<string, Progress>;
  onNavigate(): void;
  onStop(name: string): void;
  onStart(name: string): void;
  onDelete(name: string): void;
  onNew(): void;
}

export function SessionList({ sessions, order, loaded, selected, rail, progress, onNavigate, onStop, onStart, onDelete, onNew, unfolded }: SessionListProps) {
  const [open, setOpen] = useState(() => unfolded === true || readTeamOpen(browserStore(), SESSIONS_KEY));
  const [stoppedOpen, setStoppedOpen] = useState(false); // folded again after a reload
  const [query, setQuery] = useState("");
  const asks = useAskCount(selected); // shortcut: one queue loop, the selected session's answer only, so the other rows show no asks; a per-session ask count needs the server summary to carry it
  const cstatus = useSignal(containersStatus); // which sessions run in a container (the tag)
  const draft = useSignal(orderDraft);
  const ostatus = useSignal(orderStatus);
  const known = useSignal(settingsLoaded); // the saved order is known only after the first `settings` message
  const treeMap = useSignal(trees);
  const [moved, setMoved] = useState<{ text: string; name: string; which: "up" | "down" } | undefined>();
  const move = (name: string, dir: -1 | 1) => {
    const n = moveSession(name, dir);
    if (n === undefined || draft === undefined) return;
    setMoved({ text: movedText(n - 1, draft.length), name, which: focusAfterMove(n - 1, draft.length, dir) }); // a new object every time: the focus effect runs again
  };
  useLayoutEffect(() => { // the keyed row may have been re-inserted by the move: the focus goes back to the moved row's button
    if (moved === undefined) return;
    [...(section.current?.querySelectorAll<HTMLElement>(`[data-testid="order-${moved.which}"]`) ?? [])].find((b) => b.dataset.session === moved.name)?.focus();
  }, [moved]);
  useEffect(() => { if (draft === undefined) setMoved(undefined); }, [draft === undefined]);
  const section = useRef<HTMLElement>(null);
  const editing = draft !== undefined;
  const byName = new Map(sessions.map((x) => [x.name, x]));
  const editRows = (draft ?? []).flatMap((n) => { const x = byName.get(n); return x === undefined ? [] : [x]; });
  const shown = open || editing;
  const filtering = sessions.length >= FILTER_FROM;
  const q = filtering && !rail ? query.trim() : "";
  const { running, stopped, stoppedTotal } = sessionGroups(sortSessions(sessions, order), { query: q, selected, stoppedOpen });
  const toggle = () => { commitTeamOpen(browserStore(), !open, SESSIONS_KEY); setOpen(!open); };
  const row = (s: SessionSummary) => (
    <SessionRow
      key={s.name} s={s} dirs={projectDirs(treeMap.get(s.name))} container={isContainerSession(cstatus, s.name)} selected={s.name === selected} asks={s.name === selected ? asks : 0} starting={progress.get(s.name)?.step !== undefined && progress.get(s.name)?.step !== "failed"}
      onNavigate={onNavigate} onStop={() => onStop(s.name)} onStart={() => onStart(s.name)} onDelete={() => onDelete(s.name)}
    />
  );
  return (
      <section ref={section} class="sidebar-section" aria-label="sessions">
        <h2 class="section-head">
          <button type="button" class="side-fold" data-testid="side-sessions-toggle" aria-expanded={shown} aria-controls="side-sessions-list" disabled={editing} onClick={toggle}>
            Sessions <Icon name={shown ? "chevron-down" : "chevron-right"} />
          </button>
          {editing
            ? <span class="order-ctls">
                <button type="button" class="link order-ctl" data-testid="order-reset" aria-label="Reset to automatic order" onClick={resetOrder}>Reset</button>
                <button type="button" class="link order-ctl" data-testid="order-done" onClick={doneEdit}>Done</button>
              </span>
            : <span class="order-ctls">
                {loaded && known && sessions.length >= 2 && <button type="button" class="link" data-testid="order-edit" aria-label="Edit the order of the sessions" onClick={beginEdit}>Reorder</button>}
                <button type="button" class="side-sec-btn" data-testid="session-new" aria-label="New session" title="New session" onClick={onNew}><Icon name="plus" /></button>
              </span>}
        </h2>
        {editing && <p class="hint sidebar-hint order-live" data-testid="order-live" aria-live="polite">{moved?.text ?? ""}</p>}
        {(editing || ostatus.kind === "error") && ( // a failed save stays visible after Done, until the next edit
          <p class="hint sidebar-hint order-status" data-testid="order-status" data-kind={ostatus.kind} role="status">{ostatus.kind === "saving" ? "Saving…" : ostatus.text ?? ""}</p>
        )}
        <div id="side-sessions-list" hidden={!shown}>
          {!loaded ? <p class="hint sidebar-hint">loading…</p>
            : sessions.length === 0 ? <p class="hint sidebar-hint">no herdr sessions</p>
            : editing ? editRows.map((s, i) => <OrderRow key={s.name} s={s} index={i} count={editRows.length} onMove={(dir) => move(s.name, dir)} />)
            : <>
                {filtering && <input type="search" class="side-filter" data-testid="session-filter" aria-label="Filter sessions" placeholder="Filter sessions" value={query} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Escape" && query !== "") { e.stopPropagation(); setQuery(""); } }} />}
                {stoppedTotal > 0 && running.length > 0 && <p class="side-group">Running</p>}
                {running.map(row)}
                {stoppedTotal > 0 && (q === ""
                  ? <button type="button" class="side-group" data-testid="side-stopped-toggle" aria-expanded={stoppedOpen} onClick={() => setStoppedOpen(!stoppedOpen)}>
                      Stopped <span class="side-bdg">{stoppedTotal}</span><Icon name={stoppedOpen ? "chevron-down" : "chevron-right"} />
                    </button>
                  : stopped.length > 0 && <p class="side-group">Stopped</p>)}
                {stopped.map(row)}
                {q !== "" && running.length + stopped.length === 0 && <p class="hint sidebar-hint">no session matches</p>}
              </>}
        </div>
        {pendingRows(progress, sessions).map((r) => (
          <div key={r.name} class="row" data-testid="session-pending" data-session={r.name} role="status">
            <span class="dot" data-st="working" aria-hidden="true" />
            <span class="row-main"><span class="row-title">{sanitizeLabel(r.name)}</span><span class="row-sub">{stepText(r.step)}…</span></span>
          </div>
        ))}
      </section>
  );
}
