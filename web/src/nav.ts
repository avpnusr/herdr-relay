// Pure navigation helpers: what a route means for the current trees, state roll-ups for dots, and the agents list.
import type { AgentStatus, PaneNode, SessionSummary, SessionTree, TabNode } from "../../src/shared/protocol.ts";
import { isLeadPane } from "../../src/shared/push.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { AttentionItem } from "./attention.ts";
import { isAgentPane, paneLabel } from "./panes.ts";
import { tabHref, type Route } from "./route.ts";
import { sortSessions } from "./sessions.ts";

export type Resolved =
  | { kind: "redirect"; hash: string } // apply once with location.replace
  | { kind: "view"; session: string; tab: string; pane?: string }
  | { kind: "ideas"; session: string } // the idea list of a running session: it needs no tree
  | { kind: "queue"; session: string } // the worker queue of a running session: it needs no tree
  | { kind: "timeline" } // the work timeline: no session, no tree, never redirected
  | { kind: "empty" } // nothing to show: the sidebar lists the (stopped) sessions
  | { kind: "wait" }; // the tree this route needs has not arrived yet

/** A tree that carries data: the server answers tree.sub for a stopped or missing session with an empty tree whose instance is "". */
const real = (t: SessionTree | undefined): t is SessionTree => t !== undefined && t.instance !== "";

const allTabs = (t: SessionTree): TabNode[] => t.workspaces.flatMap((w) => w.tabs);

/**
 * The tab a session opens on: the first tab (tree order) that holds a lead pane (the push alerts' definition: an agent pane with no herdr name or named
 * "lead"), else herdr's focused tab when it exists in the tree, else the first space's first tab. The browser only reads herdr's focus, never sets it.
 */
function defaultTab(t: SessionTree): string | undefined {
  const tabs = allTabs(t);
  const lead = tabs.find((x) => x.paneIds.some((id) => { const p = t.panes[id]; return p !== undefined && isLeadPane(p); }));
  if (lead !== undefined) return lead.tabId;
  if (t.focusedTabId !== undefined && tabs.some((x) => x.tabId === t.focusedTabId)) return t.focusedTabId;
  return tabs[0]?.tabId;
}

const tabOfPane = (t: SessionTree, pane: string): string | undefined =>
  allTabs(t).find((x) => x.paneIds.includes(pane))?.tabId;

/**
 * What a route shows. `sessions` must already be loaded (an empty list = a host without sessions = `empty`); the tree is what may still be missing.
 * `order` is the owner's session order; `undefined` = the first `settings` message has not arrived, so only `#/` waits (it must not open a session by the automatic order and then jump).
 * Only `#/`, `#/s/<s>`, a tab that vanished and the legacy route redirect; a view that names an existing tab never follows herdr's focus or the lead rule.
 */
export function resolveRoute(route: Route, trees: ReadonlyMap<string, SessionTree>, sessions: SessionSummary[], order: readonly string[] | undefined): Resolved {
  const runningTree = (name: string): SessionTree | "empty" | "wait" => {
    const s = sessions.find((x) => x.name === name);
    if (s === undefined || (s.state !== "running" && s.state !== "disconnected")) return "empty";
    const t = trees.get(name);
    return real(t) ? t : "wait";
  };
  const toDefault = (t: SessionTree): Resolved => {
    const tab = defaultTab(t);
    return tab === undefined ? { kind: "empty" } : { kind: "redirect", hash: tabHref(t.name, tab) };
  };

  if (route.name === "timeline") return { kind: "timeline" }; // BEFORE the home branch: never a redirect to the first session, never waits for a tree or the order

  if (route.name === "home") {
    if (order === undefined) return { kind: "wait" };
    const first = sortSessions(sessions, order).find((s) => s.state === "running");
    if (first === undefined) return { kind: "empty" };
    const t = runningTree(first.name);
    return t === "empty" || t === "wait" ? { kind: t } : toDefault(t);
  }

  if (route.name === "ideas") { // the same predicate as the server's: running or disconnected; the tree is not needed
    const s = sessions.find((x) => x.name === route.session);
    return s !== undefined && (s.state === "running" || s.state === "disconnected") ? { kind: "ideas", session: route.session } : { kind: "empty" };
  }
  if (route.name === "queue") { // the same predicate as ideas
    const s = sessions.find((x) => x.name === route.session);
    return s !== undefined && (s.state === "running" || s.state === "disconnected") ? { kind: "queue", session: route.session } : { kind: "empty" };
  }
  const t = runningTree(route.session);
  if (t === "empty" || t === "wait") return { kind: t };

  switch (route.name) {
    case "session":
      return toDefault(t);
    case "legacy": {
      const tab = tabOfPane(t, route.pane);
      return tab === undefined ? toDefault(t) : { kind: "redirect", hash: tabHref(route.session, tab, route.pane) };
    }
    case "tab": {
      const tab = allTabs(t).find((x) => x.tabId === route.tab);
      const real_ = route.pane === undefined ? undefined : tabOfPane(t, route.pane);
      if (tab === undefined) return real_ !== undefined ? { kind: "redirect", hash: tabHref(route.session, real_, route.pane) } : toDefault(t);
      if (route.pane === undefined) return { kind: "view", session: route.session, tab: route.tab };
      if (real_ === route.tab) return { kind: "view", session: route.session, tab: route.tab, pane: route.pane };
      return { kind: "redirect", hash: real_ !== undefined ? tabHref(route.session, real_, route.pane) : tabHref(route.session, route.tab) };
    }
  }
}

const ROLLUP: AgentStatus[] = ["blocked", "working", "done", "idle", "unknown"];

/** One dot for a space or tab: blocked > working > done > idle > unknown. Shell panes (undefined) never count; no agents = undefined. */
export function rollup(statuses: (AgentStatus | undefined)[]): AgentStatus | undefined {
  return ROLLUP.find((s) => statuses.includes(s));
}

export interface AgentRow { session: string; pane: PaneNode; space: string; tab: string; label: string }

const text = (s: string | undefined): string => sanitizeLabel(s ?? "");

/**
 * The agents list of one session. Shells are not listed. Order: blocked first, then panes that turned done recently
 * (`items` = attentionItems(...), newest first), then the rest in tree order. `grouped` keeps each space together (spaces in tree order)
 * with the same priority inside; flat applies it across the whole session.
 */
export function agentRows(tree: SessionTree, opts: { grouped: boolean; items: AttentionItem[] }): AgentRow[] {
  const recent = new Map<string, number>();
  opts.items.forEach((it, i) => { if (it.session === tree.name && it.pane.status === "done") recent.set(it.pane.paneId, i); });
  const rank = (p: PaneNode): number => (p.status === "blocked" ? 0 : recent.has(p.paneId) ? 1 : 2);
  const sortKey = (a: AgentRow, b: AgentRow, ai: number, bi: number) =>
    rank(a.pane) - rank(b.pane) || (rank(a.pane) === 1 ? recent.get(a.pane.paneId)! - recent.get(b.pane.paneId)! : 0) || ai - bi;

  const groups = tree.workspaces.map((w) => {
    const rows: AgentRow[] = [];
    for (const tab of w.tabs) {
      for (const id of tab.paneIds) {
        const pane = Object.hasOwn(tree.panes, id) ? tree.panes[id] : undefined;
        if (!pane || !isAgentPane(pane)) continue;
        rows.push({ session: tree.name, pane, space: text(w.label) || w.workspaceId, tab: text(tab.label) || tab.tabId, label: paneLabel(pane) });
      }
    }
    return rows;
  });
  const order = (rows: AgentRow[]) => rows.map((r, i) => [r, i] as const).sort(([a, ai], [b, bi]) => sortKey(a, b, ai, bi)).map(([r]) => r);
  return opts.grouped ? groups.flatMap(order) : order(groups.flat());
}

export interface AgentGroup { workspaceId: string; space: string; rows: AgentRow[] }

/** The rows of `agentRows(..., {grouped: true})` as groups, keyed by workspace id (two spaces may share a label). */
export function groupAgentRows(rows: AgentRow[]): AgentGroup[] {
  const out: AgentGroup[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last !== undefined && last.workspaceId === r.pane.workspaceId) last.rows.push(r);
    else out.push({ workspaceId: r.pane.workspaceId, space: r.space, rows: [r] });
  }
  return out;
}
