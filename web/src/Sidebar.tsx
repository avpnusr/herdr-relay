// The left sidebar: sessions, spaces of the selected session, and its agents (grouped or flat). Every name from herdr is sanitized text.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import type { AttentionItem } from "./attention.ts";
import { isContainerSession, containersStatus } from "./containers.ts";
import { Dot } from "./Dot.tsx";
import { rowAge } from "./age.ts";
import { agentRows, groupAgentRows } from "./nav.ts";
import { activityLabel } from "./activityview.ts";
import { activityHref, sessionHref, tabHref } from "./route.ts";
import { canDelete, canStart, pendingRows, sortSessions } from "./sessions.ts";
import { stepText } from "./lifecycle.ts";
import type { Progress } from "./store.ts";
import { blockedBadge, sessionDot, spaceRows, type Selection } from "./shellstate.ts";
import { useDismiss } from "./useDismiss.ts";
import { focusAfterMove, movedText, orderRowView } from "./orderview.ts";
import { beginEdit, doneEdit, moveSession, orderDraft, orderStatus, resetOrder, settingsLoaded } from "./sessionorder.ts";
import { useSignal } from "./useSignal.ts";
import { agentLine, groupHeadShown, showSpaces } from "./sidebarview.ts";

export interface SidebarProps {
  sessions: SessionSummary[];
  /** the owner's session order ([] = automatic) */
  order: readonly string[];
  loaded: boolean;
  tree: SessionTree | undefined;
  sel: Selection;
  items: AttentionItem[];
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
  /** the server time, ticking (Shell): the age of an agent in its state */
  now: number;
  /** the unread count of the activity feed on this device (0 = nothing new) */
  activityCount: number;
}

interface RowProps { s: SessionSummary; container: boolean; selected: boolean; starting: boolean; onNavigate(): void; onStop(): void; onStart(): void; onDelete(): void }

function SessionRow({ s, container, selected, starting, onNavigate, onStop, onStart, onDelete }: RowProps) {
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
  const body = (
    <>
      <Dot state={sessionDot(s)} />
      <span class="row-main"><span class="row-title">{name}</span>{starting ? <span class="row-sub">starting…</span> : !up && <span class="row-sub">{s.state}</span>}</span>
      {container && <span class="container-tag" data-testid="container-tag">container</span>}
      {blocked > 0 && <span class="badge badge-wait" title={`${blocked} blocked`}>{blocked}<span class="sr-only"> blocked</span></span>}
    </>
  );
  return (
    <div ref={wrap}>
      <div class="row-wrap">
        {up
          ? <a class={`row${selected ? " selected" : ""}`} data-testid="session-row" data-session={s.name} data-state={s.state} href={sessionHref(s.name)} aria-current={selected ? "true" : undefined} onClick={onNavigate}>{body}</a>
          : <div class="row" data-testid="session-row" data-session={s.name} data-state={s.state}>{body}</div>}
        {(s.state === "running" || canStart(s) || canDelete(s)) && !starting && (
          <button type="button" class="row-menu" ref={toggle} data-testid="session-menu" aria-label={`Menu of ${name}`} aria-expanded={menu} onClick={() => setMenu(!menu)}>⋯</button>
        )}
        {menu && (
        <div class="row-menu-body">
          {s.state === "running" && <button type="button" class="danger" data-testid="session-stop" onClick={() => { setMenu(false); onStop(); }}>Stop {name}…</button>}
          {canStart(s) && <button type="button" data-testid="session-start" onClick={() => { setMenu(false); onStart(); }}>Start {name}</button>}
          {canDelete(s) && <button type="button" class="danger" data-testid="session-delete" onClick={() => { setMenu(false); onDelete(); }}>Delete {name}…</button>}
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
        <span class="row-main"><span class="row-title">{name}</span></span>
        {blocked > 0 && <span class="badge badge-wait" title={`${blocked} blocked`}>{blocked}<span class="sr-only"> blocked</span></span>}
      </div>
      <button type="button" class="order-btn" data-testid="order-up" data-session={s.name} aria-label={`Move ${name} up`} disabled={v.upDisabled} onClick={() => onMove(-1)}>▲</button>
      <button type="button" class="order-btn" data-testid="order-down" data-session={s.name} aria-label={`Move ${name} down`} disabled={v.downDisabled} onClick={() => onMove(1)}>▼</button>
    </div>
  );
}

export function Sidebar(p: SidebarProps) {
  const cstatus = useSignal(containersStatus); // which sessions run in a container (the tag)
  const draft = useSignal(orderDraft);
  const ostatus = useSignal(orderStatus);
  const known = useSignal(settingsLoaded); // the saved order is known only after the first `settings` message
  const [moved, setMoved] = useState<{ text: string; name: string; which: "up" | "down" } | undefined>();
  const move = (name: string, dir: -1 | 1) => {
    const n = moveSession(name, dir);
    if (n === undefined || draft === undefined) return;
    setMoved({ text: movedText(n - 1, draft.length), name, which: focusAfterMove(n - 1, draft.length, dir) }); // a new object every time: the focus effect runs again
  };
  useLayoutEffect(() => { // the keyed row may have been re-inserted by the move: the focus goes back to the moved row's button
    if (moved === undefined) return;
    [...(aside.current?.querySelectorAll<HTMLElement>(`[data-testid="order-${moved.which}"]`) ?? [])].find((b) => b.dataset.session === moved.name)?.focus();
  }, [moved]);
  useEffect(() => { if (draft === undefined) setMoved(undefined); }, [draft === undefined]);
  const [grouped, setGrouped] = useState(true);
  const aside = useRef<HTMLElement>(null);
  useEffect(() => { if (p.open) aside.current?.querySelector<HTMLElement>("a, button")?.focus(); }, [p.open]); // the opened drawer takes focus
  const editing = draft !== undefined;
  const byName = new Map(p.sessions.map((x) => [x.name, x]));
  const editRows = (draft ?? []).flatMap((n) => { const x = byName.get(n); return x === undefined ? [] : [x]; });
  const spaces = spaceRows(p.tree, p.sel);
  const rows = p.tree !== undefined && p.tree.instance !== "" && p.tree.name === p.sel.session ? agentRows(p.tree, { grouped, items: p.items }) : [];
  const sname = p.sel.session === undefined ? undefined : sanitizeLabel(p.sel.session); // the labels are sanitized: compare like with like
  const groups = grouped ? groupAgentRows(rows) : [{ workspaceId: "", space: "", rows }];

  const agent = (r: (typeof rows)[number]) => {
    const selected = p.sel.pane === r.pane.paneId;
    const st = r.pane.status ?? "unknown";
    const line = agentLine(r, grouped);
    const age = rowAge(r.pane, p.now); // after the name, never inside it: the title ellipsizes first
    return (
      <a
        key={r.pane.paneId} class={`row${selected ? " selected" : ""}${st === "blocked" ? " st-blocked" : ""}`} data-testid="agent-row" data-pane={r.pane.paneId}
        href={tabHref(r.session, r.pane.tabId, r.pane.paneId)} aria-current={selected ? "true" : undefined} onClick={p.onNavigate}
      >
        <Dot state={st} />
        <span class="row-main"><span class="row-dim">{line.dim}</span> <span class="row-title">{line.main}</span></span>
        {age !== undefined && <span class="row-age">{age}</span>}
      </a>
    );
  };

  return (
    <aside ref={aside} class={`sidebar drawer${p.open ? " open" : ""}`} data-testid="sidebar" aria-label="Sessions, spaces and agents">
      <div class="brand-row">herdr-webui</div>
      <section class="sidebar-section" aria-label="sessions">
        <h2 class="section-head">
          sessions
          {editing
            ? <span class="order-ctls">
                <button type="button" class="link order-ctl" data-testid="order-reset" aria-label="Reset to automatic order" onClick={resetOrder}>Reset</button>
                <button type="button" class="link order-ctl" data-testid="order-done" onClick={doneEdit}>Done</button>
              </span>
            : <span class="order-ctls">
                {p.loaded && known && p.sessions.length >= 2 && <button type="button" class="link" data-testid="order-edit" aria-label="Edit the order of the sessions" onClick={beginEdit}>Reorder</button>}
                <button type="button" class="link" data-testid="session-new" aria-label="New session" onClick={p.onNew}>new</button>
              </span>}
        </h2>
        {editing && <p class="hint sidebar-hint order-live" data-testid="order-live" aria-live="polite">{moved?.text ?? ""}</p>}
        {(editing || ostatus.kind === "error") && ( // a failed save stays visible after Done, until the next edit
          <p class="hint sidebar-hint order-status" data-testid="order-status" data-kind={ostatus.kind} role="status">{ostatus.kind === "saving" ? "Saving…" : ostatus.text ?? ""}</p>
        )}
        {!p.loaded ? <p class="hint sidebar-hint">loading…</p>
          : p.sessions.length === 0 ? <p class="hint sidebar-hint">no herdr sessions</p>
          : editing ? editRows.map((s, i) => <OrderRow key={s.name} s={s} index={i} count={editRows.length} onMove={(dir) => move(s.name, dir)} />)
          : sortSessions(p.sessions, p.order).map((s) => (
            <SessionRow
              key={s.name} s={s} container={isContainerSession(cstatus, s.name)} selected={s.name === p.sel.session} starting={p.progress.get(s.name)?.step !== undefined && p.progress.get(s.name)?.step !== "failed"}
              onNavigate={p.onNavigate} onStop={() => p.onStop(s.name)} onStart={() => p.onStart(s.name)} onDelete={() => p.onDelete(s.name)}
            />
          ))}
        {pendingRows(p.progress, p.sessions).map((r) => (
          <div key={r.name} class="row" data-testid="session-pending" data-session={r.name} role="status">
            <span class="dot" data-st="working" aria-hidden="true" />
            <span class="row-main"><span class="row-title">{sanitizeLabel(r.name)}</span><span class="row-sub">{stepText(r.step)}…</span></span>
          </div>
        ))}
      </section>
      {showSpaces(spaces, sname) && (
        <section class="sidebar-section" aria-label="spaces">
          <h2 class="section-head">spaces</h2>
          {spaces.map((w) => (
            <a
              key={w.workspaceId} class={`row${w.selected ? " selected" : ""}`} data-testid="space-row" data-space={w.workspaceId}
              href={w.firstTab !== undefined && p.sel.session !== undefined ? tabHref(p.sel.session, w.firstTab) : "#/"} aria-current={w.selected ? "true" : undefined} onClick={p.onNavigate}
            >
              {w.dot !== undefined ? <Dot state={w.dot} /> : <span class="dot" data-st="stopped" aria-hidden="true" />}
              <span class="row-main"><span class="row-title">{w.label}</span></span>
              <span class="hint">{w.tabCount} {w.tabCount === 1 ? "tab" : "tabs"}</span>
            </a>
          ))}
        </section>
      )}
      {p.sel.session !== undefined && p.tree !== undefined && p.tree.instance !== "" && (
        <section class="sidebar-section" aria-label="agents">
          <h2 class="section-head">
            agents
            <button type="button" class="link" data-testid="agents-toggle" aria-pressed={grouped} onClick={() => setGrouped(!grouped)}>{grouped ? "grouped" : "flat"}</button>
          </h2>
          {rows.length === 0 && <p class="hint sidebar-hint">no agents</p>}
          {groups.map((g) => (
            <div key={g.workspaceId} class="agent-group">
              {groupHeadShown(grouped, groups.length, g.space, sname) && <h3 class="group-head">{g.space}</h3>}
              {g.rows.map(agent)}
            </div>
          ))}
        </section>
      )}
      <div class="sidebar-foot">
        <a class="link activity-entry" data-testid="activity-open" href={activityHref} aria-label={activityLabel(p.activityCount)} aria-current={p.sel.activity ? "page" : undefined} onClick={p.onNavigate}>activity{p.activityCount > 0 ? ` · ${p.activityCount}` : ""}</a>
        <button type="button" class="link settings-entry" data-testid="settings-open" onClick={p.onSettings}>settings</button>
        <button type="button" class="link" onClick={() => p.onLogout(false)}>log out</button>
        <button type="button" class="link" onClick={() => p.onLogout(true)}>log out all browsers{p.browsers > 0 ? ` (${p.browsers})` : ""}</button>
      </div>
    </aside>
  );
}
