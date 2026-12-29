// Pure rules of the sidebar declutter [lc46 U3].
import type { SessionState, SessionSummary } from "../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { deliverablesHref, ideasHref, missionsHref, roomHref, roomMessagesHref, roomQueueHref, terminalsHref, timelineHref } from "./route.ts";
import type { IconName } from "./room/icons.ts";
import type { Selection } from "./shellstate.ts";
import { queueOpenCount } from "./room/roomstate.ts";

/** The "spaces" section is a copy of the session row when there is one space with the session's name; with none there is nothing to show. */
export const showSpaces = (spaces: readonly { label: string }[], sessionName: string | undefined): boolean =>
  spaces.length > 0 && !(spaces.length === 1 && spaces[0]!.label === sessionName);

/** The plain room page, not its queue, conversations or decisions views. */
export const onRoomHome = (sel: Selection): boolean => sel.room === true && sel.roomQueue !== true && sel.roomMessages !== true && sel.roomDecisions !== true;

export interface NavEntry { testid: string; label: string; href: string; current: boolean; count?: string }

/**
 * The session navigation of the sidebar [lc63 T1a-2a]: plain links to the places of the selected session. They exist for a session the server can show
 * (running or disconnected, the predicate of the room, ideas and terminals routes). `Terminals` is the explicit route, never the entry point (`#/s/<s>` opens the room).
 */
export function navEntries(o: { session: string | undefined; state: SessionState | undefined; sel: Selection; ideasCount?: string; queueCount?: number }): NavEntry[] {
  if (o.session === undefined || (o.state !== "running" && o.state !== "disconnected")) return [];
  const s = o.session;
  return [
    { testid: "open-room", label: "Team room", href: roomHref(s), current: onRoomHome(o.sel) },
    { testid: "nav-terminals", label: "Terminals", href: terminalsHref(s), current: o.sel.tab !== undefined },
    { testid: "nav-queue", label: "Worker queue", href: roomQueueHref(s), current: o.sel.roomQueue === true, ...(o.queueCount !== undefined && o.queueCount > 0 ? { count: String(o.queueCount) } : {}) },
    { testid: "nav-messages", label: "Messages", href: roomMessagesHref(s), current: o.sel.roomMessages === true },
    { testid: "nav-missions", label: "Missions", href: missionsHref(s), current: o.sel.missions === true },
    { testid: "nav-deliverables", label: "Deliverables", href: deliverablesHref(s), current: o.sel.deliverables === true },
    { testid: "nav-ideas", label: "Ideas", href: ideasHref(s), current: o.sel.ideas === true, ...(o.ideasCount !== undefined ? { count: o.ideasCount } : {}) },
  ];
}

// The 2.0 sidebar [lc67 C1-T4a] (mounted by T4b): Terminals moves to the foot and the timeline joins the workspace list, the rest is the SAME entries, hrefs, ids and counts as above.
export interface WorkspaceEntry extends NavEntry { icon: IconName }
type NavInput = Parameters<typeof navEntries>[0];
const WORKSPACE: readonly [id: string, icon: IconName][] = [["open-room", "team"], ["nav-missions", "flag"], ["nav-messages", "chat"], ["nav-queue", "queue"], ["nav-deliverables", "copy"], ["nav-ideas", "ideas"]];

/** Home, all sessions [lc130]: global, so not one of the selected session's entries. */
export const homeEntry = (sel: Selection): WorkspaceEntry => ({ testid: "nav-home", label: "Home", icon: "home", href: "#/", current: sel.home === true });

/** Team room, Missions, Conversations, Worker queue, Deliverables, Ideas (only for a session the server can show) and Activity, the work timeline (global: always there). */
export function workspaceEntries(o: NavInput): WorkspaceEntry[] {
  const by = new Map(navEntries(o).map((e) => [e.testid, e]));
  const own = WORKSPACE.flatMap(([id, icon]) => { const e = by.get(id); return e === undefined ? [] : [{ ...e, icon, label: id === "nav-messages" ? "Conversations" : e.label }]; });
  return [...own, { testid: "timeline-open", label: "Activity", icon: "activity", href: timelineHref, current: o.sel.timeline === true }];
}

/** The input of `navEntries` from what the Shell and the sidebar both know: the sidebar and the command menu build it HERE, once. */
export function navInputOf(o: { sessions: readonly { name: string; state: SessionState }[]; sel: Selection; ideasCount?: string; queue: Parameters<typeof queueOpenCount>[0] }): NavInput {
  const session = o.sel.session;
  return { session, state: o.sessions.find((x) => x.name === session)?.state, sel: o.sel, ideasCount: o.ideasCount, queueCount: queueOpenCount(o.queue, session ?? "") };
}

/** The Terminals link of the foot: the same entry as before, or none when there is no showable session. */
export const terminalsEntry = (o: NavInput): NavEntry | undefined => navEntries(o).find((e) => e.testid === "nav-terminals");

export const logoutAllLabel = (browsers: number): string => `Log out all browsers${browsers > 0 ? ` (${browsers})` : ""}`;

/** The stored fold of the Sessions section (`readTeamOpen` / `commitTeamOpen` with this key). */
export const SESSIONS_KEY = "hw.sidebar.sessions";
/** From this many sessions on the list has a filter field. */
export const FILTER_FROM = 8;

/**
 * The Sessions list in its two groups [lc76-2b], each in the given order. Only `stopped` is Stopped; that group is folded unless opened, but the selected session
 * is always shown. A filter matches the shown name and reaches into the fold. Sessions are never guessed to be "temporary" by their name.
 */
export function sessionGroups(sorted: readonly SessionSummary[], o: { query: string; selected: string | undefined; stoppedOpen: boolean }): { running: SessionSummary[]; stopped: SessionSummary[]; stoppedTotal: number } {
  const q = o.query.trim().toLowerCase();
  const match = (s: SessionSummary): boolean => q === "" || s.name === o.selected || sanitizeLabel(s.name).toLowerCase().includes(q);
  const all = sorted.filter((s) => s.state === "stopped");
  return {
    running: sorted.filter((s) => s.state !== "stopped" && match(s)),
    stopped: all.filter((s) => (q !== "" ? match(s) : o.stoppedOpen || s.name === o.selected)),
    stoppedTotal: all.length,
  };
}
