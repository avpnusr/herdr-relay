// The hash routes. A broken or hostile hash must never blank the app or smuggle a path into a message: it goes home.
// `#/` and `#/s/<session>` are only entry points: the shell resolves them once (nav.ts) to the room, `#/s/<session>/room` (the terminals are `#/s/<session>/terminals`).
import { REQUEST_ID_RE } from "../../src/shared/agentapi.ts";
import { isPaneId, isSessionName, isTabId } from "../../src/server/ids.ts";

export type Route =
  | { name: "home" }
  | { name: "session"; session: string }
  | { name: "tab"; session: string; tab: string; pane?: string; reply?: string } // a pane = zoomed; reply = the push tap marker (?reply=<pane>), never together with a pane
  | { name: "legacy"; session: string; pane: string } // the first version's #/s/<s>/p/<pane>
  | { name: "ideas"; session: string } // #/s/<s>/ideas: the session's idea list, no terminal
  | { name: "missions"; session: string; id?: string } // #/s/<s>/missions[/<m-8 hex>] [lc98]
  | { name: "deliverables"; session: string; id?: string; query?: string } // #/s/<s>/deliverables[/<8 hex>][?<the library's filters>] [lc98]; work/library.ts reads the query
  | { name: "queue"; session: string; id?: string } // #/s/<s>/queue: an old bookmark, nav.ts redirects it to the room queue; /queue/<8 hex> [lc98] names one entry and stays
  | { name: "room"; session: string; view?: "queue" | "messages" | "decisions"; scope?: "all" } // #/s/<s>/room: the Team Room of the session [lc62]; #/s/<s>/room/queue: the same page showing the queue
  | { name: "terminals"; session: string } // #/s/<s>/terminals [lc63 T0c]: the session's terminals: the lead's tab, or the empty state; `#/s/<s>` itself opens the room [lc63 T6]
  | { name: "usage"; limit?: string; meter?: "claude" | "ollama" } // #/usage [lc67 C2]: Usage & budget, a global page like the timeline (no session); ?limit=<session> / ?meter=<m> = where an alert tap lands
  | { name: "agents"; id?: string; session?: undefined } // #/agents/<request id>: one request of a connected assistant [w114e39fb]; #/agents alone opens Settings > Integrations
  | { name: "setup"; session?: undefined } // #/setup: the setup wizard, a global page; its step is in the server's draft, never in the address
  | { name: "timeline"; activity?: true; query?: string }; // the Activity page, global (not a session route, not redirected): #/activity opens Highlights, #/timeline its Timeline view

// The server stays the authority and re-validates every id; this only keeps garbage out of the UI and the wire.
const HOME: Route = { name: "home" };
const SEG = "([^/?#]+)";
const SESSION_RE = new RegExp(`^#/s/${SEG}$`);
// An optional query tail: any query is tolerated here (the result is the plain route), only exactly `reply=<pane>` on a tab without `/p/` is read (REPLY_RE).
const TAB_RE = new RegExp(`^#/s/${SEG}/t/${SEG}(?:/p/${SEG})?(?:\\?([^#]*))?$`);
const REPLY_RE = /^reply=([^&=?#]+)$/;
const LEGACY_RE = new RegExp(`^#/s/${SEG}/p/${SEG}$`);
const IDEAS_RE = new RegExp(`^#/s/${SEG}/ideas$`);
const MISSIONS_RE = new RegExp(`^#/s/${SEG}/missions(?:/(m-[0-9a-f]{8}))?$`);
const DELIVERABLES_RE = new RegExp(`^#/s/${SEG}/deliverables(?:/([0-9a-f]{8}))?(?:\\?([^#]*))?$`);
const QUEUE_RE = new RegExp(`^#/s/${SEG}/queue(?:/([0-9a-f]{8}))?$`);
const TERMINALS_RE = new RegExp(`^#/s/${SEG}/terminals$`);
const ROOM_RE = new RegExp(`^#/s/${SEG}/room(?:/(queue|messages|decisions(\\?scope=all)?))?$`); // [lc116] only the inbox takes a query, and only this one
const USAGE_RE = /^#\/usage(?:\?(?:limit=([^&=?#]+)|meter=(claude|ollama)))?$/; // exactly: "#/usage/", "#/Usage" and any other query are home
const TIMELINE_RE = /^#\/(?:timeline|(activity)(?:\?([^#]*))?)$/; // "#/timeline" exactly; "#/activity" with its view and filters in the query

const dec = (s: string | undefined): string | undefined => {
  if (s === undefined) return undefined;
  try { return decodeURIComponent(s); } catch { return undefined; }
};

export function parseRoute(hash: string): Route {
  if (hash === setupHref) return { name: "setup" };
  if (hash === agentsHref) return { name: "agents" };
  if (hash.startsWith(`${agentsHref}/`)) {
    const id = hash.slice(agentsHref.length + 1);
    return REQUEST_ID_RE.test(id) ? { name: "agents", id } : HOME;
  }
  const activity = TIMELINE_RE.exec(hash);
  if (activity !== null) return { name: "timeline", ...(activity[1] !== undefined ? { activity: true as const } : {}), ...(activity[2] ? { query: activity[2] } : {}) };
  let m = USAGE_RE.exec(hash);
  if (m) {
    if (m[1] === undefined) return m[2] === "claude" || m[2] === "ollama" ? { name: "usage", meter: m[2] } : { name: "usage" };
    const limit = dec(m[1]);
    return isSessionName(limit) ? { name: "usage", limit } : HOME;
  }
  m = SESSION_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    return isSessionName(session) ? { name: "session", session } : HOME;
  }
  m = TAB_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    const tab = dec(m[2]);
    const pane = dec(m[3]);
    if (!isSessionName(session) || !isTabId(tab)) return HOME;
    if (m[3] === undefined) {
      const reply = m[4] === undefined ? undefined : dec(REPLY_RE.exec(m[4])?.[1]);
      return isPaneId(reply) ? { name: "tab", session, tab, reply } : { name: "tab", session, tab }; // a bad marker is dropped, not an error
    }
    return isPaneId(pane) ? { name: "tab", session, tab, pane } : HOME;
  }
  m = LEGACY_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    const pane = dec(m[2]);
    return isSessionName(session) && isPaneId(pane) ? { name: "legacy", session, pane } : HOME;
  }
  m = IDEAS_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    return isSessionName(session) ? { name: "ideas", session } : HOME;
  }
  for (const [re, name] of [[MISSIONS_RE, "missions"], [DELIVERABLES_RE, "deliverables"], [QUEUE_RE, "queue"]] as const) {
    m = re.exec(hash);
    if (m) {
      const session = dec(m[1]);
      return isSessionName(session) ? { name, session, ...(m[2] !== undefined ? { id: m[2] } : {}), ...(m[3] ? { query: m[3] } : {}) } : HOME;
    }
  }
  m = TERMINALS_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    return isSessionName(session) ? { name: "terminals", session } : HOME;
  }
  m = ROOM_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    const view = m[3] !== undefined ? "decisions" : m[2];
    return isSessionName(session) ? { name: "room", session, ...(view === "queue" || view === "messages" || view === "decisions" ? { view } : {}), ...(m[3] !== undefined ? { scope: "all" as const } : {}) } : HOME;
  }
  return HOME; // "#/", "", "#/attention" (the page is gone) and everything else
}

export const setupHref = "#/setup";
export const agentsHref = "#/agents";
export const timelineHref = "#/activity"; // the Activity page (its old name stays in the code)
export const activityHref = (query?: string): string => `#/activity${query ? `?${query}` : ""}`;
export const usageHref = (): string => "#/usage";
export const sessionHref = (session: string): string => `#/s/${encodeURIComponent(session)}`;
export const tabHref = (session: string, tab: string, pane?: string): string =>
  `${sessionHref(session)}/t/${encodeURIComponent(tab)}${pane === undefined ? "" : `/p/${encodeURIComponent(pane)}`}`;
export const ideasHref = (session: string): string => `${sessionHref(session)}/ideas`;
export const missionsHref = (session: string, id?: string): string => `${sessionHref(session)}/missions${id === undefined ? "" : `/${id}`}`;
export const deliverablesHref = (session: string, id?: string, query?: string): string =>
  `${sessionHref(session)}/deliverables${id === undefined ? "" : `/${id}`}${query ? `?${query}` : ""}`;
export const queueItemHref = (session: string, id: string): string => `${sessionHref(session)}/queue/${id}`;
export const roomHref = (session: string): string => `${sessionHref(session)}/room`;
export const roomQueueHref = (session: string): string => `${roomHref(session)}/queue`;
export const roomMessagesHref = (session: string): string => `${roomHref(session)}/messages`;
export const roomDecisionsHref = (session: string, all = false): string => `${roomHref(session)}/decisions${all ? "?scope=all" : ""}`;
export const terminalsHref = (session: string): string => `${sessionHref(session)}/terminals`;
// The push tap: a tab address with the marker; the shell moves the marker out of the hash (one shot) and replaces the address by the room before anything else reads the route.
export const replyHref = (session: string, tab: string, pane: string): string => tabHref(session, tab) + "?reply=" + encodeURIComponent(pane);
