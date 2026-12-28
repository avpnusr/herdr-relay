// Pure navigation helpers: what a route means for the current trees, state roll-ups for dots, and the agents list.
import type { AgentStatus, PaneNode, SessionSummary, SessionTree, TabNode } from "../../src/shared/protocol.ts";
import { isLeadPane } from "../../src/shared/push.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { roomHref, roomQueueHref, tabHref, type Route } from "./route.ts";
import { sortSessions } from "./sessions.ts";

export type Resolved =
  | { kind: "redirect"; hash: string } // apply once with location.replace
  | { kind: "view"; session: string; tab: string; pane?: string }
  | { kind: "ideas"; session: string } // the idea list of a running session: it needs no tree
  | { kind: "missions"; session: string; id?: string } // like the room: no tree
  | { kind: "deliverables"; session: string; id?: string; query?: string }
  | { kind: "room"; session: string; view?: "queue" | "messages" | "decisions"; item?: string; scope?: "all" } // the Team Room of a running or disconnected session: it needs no tree; the home of a session
  | { kind: "setup" } // the setup wizard: no session, no tree, never redirected
  | { kind: "usage"; limit?: string; meter?: "claude" | "ollama" } // Usage & budget [lc67 C2]: no session, no tree, never redirected
  | { kind: "timeline"; activity?: true; query?: string } // the Activity page: no session, no tree, never redirected
  | { kind: "empty" } // nothing to show: the sidebar lists the (stopped) sessions
  | { kind: "wait" }; // the tree this route needs has not arrived yet

/** A tree that carries data: the server answers tree.sub for a stopped or missing session with an empty tree whose instance is "". */
const real = (t: SessionTree | undefined): t is SessionTree => t !== undefined && t.instance !== "";

const allTabs = (t: SessionTree): TabNode[] => t.workspaces.flatMap((w) => w.tabs);

/** The first tab (tree order) that holds a lead pane (the push alerts' definition: an agent pane with no herdr name or named "lead"); the one rule of the terminals entry and of the view report. */
export function leadTabOf(t: SessionTree | undefined): string | undefined {
  return t === undefined ? undefined : allTabs(t).find((x) => x.paneIds.some((id) => { const p = Object.hasOwn(t.panes, id) ? t.panes[id] : undefined; return p !== undefined && isLeadPane(p); }))?.tabId;
}

/** A tab route that carries the push tap's `?reply=<pane>` marker: the Shell is about to replace it by the room, so that commit renders no terminals page (a warm tap would open a stream for one frame). */
export const pushTapPending = (route: Route): boolean => route.name === "tab" && route.reply !== undefined;

/**
 * The tab a session opens on: the first tab (tree order) that holds a lead pane (the push alerts' definition: an agent pane with no herdr name or named
 * "lead"), else herdr's focused tab when it exists in the tree, else the first space's first tab. The browser only reads herdr's focus, never sets it.
 */
function defaultTab(t: SessionTree): string | undefined {
  const tabs = allTabs(t);
  const lead = leadTabOf(t);
  if (lead !== undefined) return lead;
  if (t.focusedTabId !== undefined && tabs.some((x) => x.tabId === t.focusedTabId)) return t.focusedTabId;
  return tabs[0]?.tabId;
}

const tabOfPane = (t: SessionTree, pane: string): string | undefined =>
  allTabs(t).find((x) => x.paneIds.includes(pane))?.tabId;

/**
 * What a route shows. `sessions` must already be loaded (an empty list = a host without sessions = `empty`); the tree is what may still be missing.
 * `order` is the owner's session order; `undefined` = the first `settings` message has not arrived, so only `#/` waits (it must not open a session by the automatic order and then jump).
 * `#/` and `#/s/<s>` redirect to the room [lc63 T6] (no tree needed); `#/s/<s>/queue` (an old bookmark) redirects to the room's queue; `#/s/<s>/terminals`, a tab that vanished and the legacy route redirect
 * to a tab; a view that names an existing tab never follows herdr's focus or the lead rule.
 */
export function resolveRoute(route: Route, trees: ReadonlyMap<string, SessionTree>, sessions: SessionSummary[], order: readonly string[] | undefined): Resolved {
  const runningTree = (name: string): SessionTree | "empty" | "wait" => {
    const s = sessions.find((x) => x.name === name);
    if (s === undefined || (s.state !== "running" && s.state !== "disconnected")) return "empty";
    const t = trees.get(name);
    return real(t) ? t : "wait";
  };
  const live = (name: string): boolean => { const s = sessions.find((x) => x.name === name); return s !== undefined && (s.state === "running" || s.state === "disconnected"); }; // the predicate of ideas, the room and the queue bookmark
  const toDefault = (t: SessionTree): Resolved => {
    const tab = defaultTab(t);
    return tab === undefined ? { kind: "empty" } : { kind: "redirect", hash: tabHref(t.name, tab) };
  };

  if (route.name === "setup") return { kind: "setup" };
  if (route.name === "usage") { const { name, ...land } = route; return { kind: name, ...land }; } // like the timeline: BEFORE the home branch
  if (route.name === "timeline") return { kind: "timeline", ...(route.activity ? { activity: route.activity } : {}), ...(route.query !== undefined ? { query: route.query } : {}) }; // BEFORE the home branch: never a redirect to the first session, never waits for a tree or the order

  if (route.name === "home") {
    if (order === undefined) return { kind: "wait" };
    const first = sortSessions(sessions, order).find((s) => s.state === "running");
    if (first === undefined) return { kind: "empty" };
    return { kind: "redirect", hash: roomHref(first.name) };
  }

  if (route.name === "ideas") return live(route.session) ? { kind: "ideas", session: route.session } : { kind: "empty" }; // the tree is not needed
  if (route.name === "missions" || route.name === "deliverables") return live(route.session) ? { kind: route.name, session: route.session, ...(route.id !== undefined ? { id: route.id } : {}), ...("query" in route ? { query: route.query } : {}) } : { kind: "empty" };
  if (route.name === "session") return live(route.session) ? { kind: "redirect", hash: roomHref(route.session) } : { kind: "empty" }; // the home of a session is its room
  if (route.name === "queue") { // without an id it is the bookmark of the old queue page; with one the address keeps it [lc98]
    if (!live(route.session)) return { kind: "empty" };
    return route.id === undefined ? { kind: "redirect", hash: roomQueueHref(route.session) } : { kind: "room", session: route.session, view: "queue", item: route.id };
  }
  if (route.name === "room") return live(route.session) ? { kind: "room", session: route.session, ...(route.view !== undefined ? { view: route.view } : {}), ...(route.scope !== undefined ? { scope: route.scope } : {}) } : { kind: "empty" };
  const t = runningTree(route.session);
  if (t === "empty" || t === "wait") return { kind: t };

  switch (route.name) {
    case "terminals": // the explicit terminals entry: the lead's tab (see defaultTab), or the empty state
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
