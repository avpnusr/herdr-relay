// Pure view state of the workspace shell: what is selected (derived from the resolved route, never from herdr's focus), the sidebar's spaces,
// the tab strip, the roll-up dots and the status bar text. The components only render it.
import type { AgentStatus, SessionSummary, SessionTree, TabNode, WorkspaceNode } from "../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { QueueAnswer } from "../../src/shared/queueview.ts";
import { rollup, type Resolved } from "./nav.ts";
import { sortSessions } from "./sessions.ts";
import { asksOf } from "./room/askview.ts";
import type { Route } from "./route.ts";
import type { SessionSummary as Summary } from "../../src/shared/protocol.ts";

export interface Selection { session?: string; workspaceId?: string; tab?: string; pane?: string; ideas?: true; room?: true; roomQueue?: true; roomMessages?: true; roomDecisions?: true; missions?: true; deliverables?: true; timeline?: true; usage?: true; home?: true }

const real = (t: SessionTree | undefined): t is SessionTree => t !== undefined && t.instance !== "";

/**
 * The selection follows the URL: a resolved view names session, tab and (zoomed) pane; the space is the one that holds the tab.
 * While the route is only an entry point (redirect, wait) the session it names is already highlighted. A tree push never changes this.
 */
export function selectionOf(route: Route, resolved: Resolved, trees: ReadonlyMap<string, SessionTree>, lastSpace: ReadonlyMap<string, string> = new Map()): Selection {
  if (resolved.kind === "ideas") { // no tab (nothing is highlighted in the strip); the space is the last one of this session, else the first
    const tree = trees.get(resolved.session);
    const spaces = real(tree) ? tree.workspaces : [];
    const kept = lastSpace.get(resolved.session);
    const ws = spaces.find((w) => w.workspaceId === kept) ?? spaces[0];
    return { session: resolved.session, ideas: true, ...(ws ? { workspaceId: ws.workspaceId } : {}) };
  }
  if (resolved.kind === "room") return { session: resolved.session, room: true, ...(resolved.view === "queue" ? { roomQueue: true as const } : {}), ...(resolved.view === "messages" ? { roomMessages: true as const } : {}), ...(resolved.view === "decisions" ? { roomDecisions: true as const } : {}) }; // the room has no tab and no space
  if (resolved.kind === "missions" || resolved.kind === "deliverables") return { session: resolved.session, [resolved.kind]: true };
  if (resolved.kind === "view") {
    const tree = trees.get(resolved.session);
    const ws = real(tree) ? tree.workspaces.find((w) => w.tabs.some((t) => t.tabId === resolved.tab)) : undefined;
    return { session: resolved.session, ...(ws ? { workspaceId: ws.workspaceId } : {}), tab: resolved.tab, ...(resolved.pane !== undefined ? { pane: resolved.pane } : {}) };
  }
  if (route.name === "usage") return { usage: true }; // like the timeline: no session is highlighted
  if (route.name === "agents") return {};
  if (route.name === "timeline") return { timeline: true }; // no session is highlighted; the sidebar's timeline row is the current page
  return route.name === "home" ? { home: true } : { session: route.session };
}

/** A session the navigation and the server's lists can show: running or disconnected. */
export const showable = (sessions: readonly SessionSummary[], name: string | undefined): boolean =>
  sessions.some((s) => s.name === name && (s.state === "running" || s.state === "disconnected"));

/**
 * The session the navigation points at [lc76-p3]: the selected one; on a page without one (Activity, Usage) the last one shown while it is still showable,
 * else the first running one (it waits for the owner's order, so the links do not jump). `Selection` is untouched: nothing gets marked current.
 */
export function navSession(selected: string | undefined, last: string | undefined, sessions: readonly SessionSummary[], order: readonly string[] | undefined): string | undefined {
  if (selected !== undefined) return selected;
  if (showable(sessions, last)) return last;
  return order === undefined ? undefined : sortSessions([...sessions], order).find((s) => s.state === "running")?.name;
}

const text = (s: string, fallback: string): string => sanitizeLabel(s) || fallback;
const statusesOf = (tree: SessionTree, tab: TabNode): (AgentStatus | undefined)[] =>
  tab.paneIds.map((id) => (Object.hasOwn(tree.panes, id) ? tree.panes[id].status : undefined));

export interface SpaceRow { workspaceId: string; label: string; tabCount: number; dot?: AgentStatus; selected: boolean; firstTab?: string }

/** The spaces of the selected session (only that one), each with a dot rolled up over its agents. */
export function spaceRows(tree: SessionTree | undefined, sel: Selection): SpaceRow[] {
  if (!real(tree) || tree.name !== sel.session) return [];
  return tree.workspaces.map((w: WorkspaceNode) => ({
    workspaceId: w.workspaceId,
    label: text(w.label, w.workspaceId),
    tabCount: w.tabs.length,
    dot: rollup(w.tabs.flatMap((t) => statusesOf(tree, t))),
    selected: w.workspaceId === sel.workspaceId,
    firstTab: w.tabs[0]?.tabId,
  }));
}

export interface TabRow { tabId: string; label: string; dot?: AgentStatus; selected: boolean }

/** The tab strip: the tabs of the selected space. */
export function tabRows(tree: SessionTree | undefined, sel: Selection): TabRow[] {
  if (!real(tree) || tree.name !== sel.session) return [];
  const ws = tree.workspaces.find((w) => w.workspaceId === sel.workspaceId);
  return (ws?.tabs ?? []).map((t) => ({ tabId: t.tabId, label: text(t.label, t.tabId), dot: rollup(statusesOf(tree, t)), selected: t.tabId === sel.tab }));
}

/** The dot of a session row: a running session shows its worst agent state (blocked, then working, else the green "running" dot); stopped and disconnected keep their own icon (their counts are empty or stale). */
export const sessionDot = (s: SessionSummary): string => s.state !== "running" ? s.state : s.counts.blocked > 0 ? "blocked" : s.counts.working > 0 ? "working" : "running";

/** Blocked agents of a session, from the server's summary (not recounted on the client). */
export const blockedBadge = (s: SessionSummary): number => s.counts.blocked;

/** The owner's open asks of `session`, from the queue answer of THAT session (another session's answer, none, or a state that is not ok count 0); `hidden` = asks already answered here. */
export const askBadge = (qa: { a: QueueAnswer; session: string } | undefined, session: string | undefined, hidden?: ReadonlySet<string>): number =>
  session === undefined ? 0 : asksOf(qa, session, hidden).length;

/** The hash to `location.replace` to, or undefined: a redirect is applied once per hash and never to itself. */
export function shouldApplyRedirect(applied: string | undefined, hash: string, r: Resolved): string | undefined {
  if (r.kind !== "redirect" || applied === hash || r.hash === hash) return undefined;
  return r.hash;
}

/**
 * Applies a redirect once per route change: `next` remembers the hash it redirected from, and EVERY hashchange clears that memory, so
 * clicking the current session row again (`#/s/a` after `#/s/a/t/w1:t1`) redirects again instead of leaving "Loading session..." forever.
 */
export class RedirectGate {
  private applied: string | undefined;
  onHashChange(): void { this.applied = undefined; }
  next(hash: string, r: Resolved): string | undefined {
    const to = shouldApplyRedirect(this.applied, hash, r);
    if (to !== undefined) this.applied = hash;
    return to;
  }
}

/** What the main area says when there is nothing to show, per case (a stopped session in the URL while others run is not "no session is running"). */
export function emptyMessage(route: Route, sessions: Summary[]): string {
  if (route.name === "session" || route.name === "terminals" || route.name === "tab" || route.name === "legacy" || route.name === "ideas" || route.name === "queue" || route.name === "room" || route.name === "missions" || route.name === "deliverables") {
    const name = sanitizeLabel(route.session);
    const s = sessions.find((x) => x.name === route.session);
    if (s === undefined) return `Session ${name} was not found.`;
    if (s.state === "stopped") return `Session ${name} is stopped. Start it below or from the sidebar.`;
    if (s.state === "incompatible") return `Session ${name} runs an incompatible herdr version.`;
    return `Session ${name} has no tabs to show.`;
  }
  if (sessions.length === 0) return "No herdr sessions were found on this host.";
  return "No herdr session is running. Start a stopped one below or create a new session.";
}
