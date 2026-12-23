// The hash routes. A broken or hostile hash must never blank the app or smuggle a path into a message: it goes home.
// `#/` and `#/s/<session>` are only entry points: the shell resolves them once (nav.ts) to the room, `#/s/<session>/room` (the terminals are `#/s/<session>/terminals`).
import { isPaneId, isSessionName, isTabId } from "../../src/server/ids.ts";

export type Route =
  | { name: "home" }
  | { name: "session"; session: string }
  | { name: "tab"; session: string; tab: string; pane?: string; reply?: string } // a pane = zoomed; reply = the push tap marker (?reply=<pane>), never together with a pane
  | { name: "legacy"; session: string; pane: string } // the first version's #/s/<s>/p/<pane>
  | { name: "ideas"; session: string } // #/s/<s>/ideas: the session's idea list, no terminal
  | { name: "queue"; session: string } // #/s/<s>/queue: only an old bookmark, nav.ts redirects it to the room queue
  | { name: "room"; session: string; view?: "queue" | "messages" | "decisions" } // #/s/<s>/room: the Team Room of the session [lc62]; #/s/<s>/room/queue: the same page showing the queue
  | { name: "terminals"; session: string } // #/s/<s>/terminals [lc63 T0c]: the session's terminals: the lead's tab, or the empty state; `#/s/<s>` itself opens the room [lc63 T6]
  | { name: "usage" } // #/usage [lc67 C2]: Usage & budget, a global page like the timeline (no session)
  | { name: "timeline" }; // #/timeline: the work timeline of all sessions (not a session route, not redirected)

// The server stays the authority and re-validates every id; this only keeps garbage out of the UI and the wire.
const HOME: Route = { name: "home" };
const SEG = "([^/?#]+)";
const SESSION_RE = new RegExp(`^#/s/${SEG}$`);
// An optional query tail: any query is tolerated here (the result is the plain route), only exactly `reply=<pane>` on a tab without `/p/` is read (REPLY_RE).
const TAB_RE = new RegExp(`^#/s/${SEG}/t/${SEG}(?:/p/${SEG})?(?:\\?([^#]*))?$`);
const REPLY_RE = /^reply=([^&=?#]+)$/;
const LEGACY_RE = new RegExp(`^#/s/${SEG}/p/${SEG}$`);
const IDEAS_RE = new RegExp(`^#/s/${SEG}/ideas$`);
const QUEUE_RE = new RegExp(`^#/s/${SEG}/queue$`);
const TERMINALS_RE = new RegExp(`^#/s/${SEG}/terminals$`);
const ROOM_RE = new RegExp(`^#/s/${SEG}/room(?:/(queue|messages|decisions))?$`);
const USAGE_RE = /^#\/usage$/; // exactly, like the timeline: "#/usage/", "#/usage?x" and "#/Usage" are home
const TIMELINE_RE = /^#\/(?:timeline|activity)$/; // exactly (the old feed bookmark `#/activity` opens the timeline): "#/timeline/", "#/timeline?x" and "#/Timeline" are home

const dec = (s: string | undefined): string | undefined => {
  if (s === undefined) return undefined;
  try { return decodeURIComponent(s); } catch { return undefined; }
};

export function parseRoute(hash: string): Route {
  if (TIMELINE_RE.test(hash)) return { name: "timeline" };
  if (USAGE_RE.test(hash)) return { name: "usage" };
  let m = SESSION_RE.exec(hash);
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
  m = QUEUE_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    return isSessionName(session) ? { name: "queue", session } : HOME;
  }
  m = TERMINALS_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    return isSessionName(session) ? { name: "terminals", session } : HOME;
  }
  m = ROOM_RE.exec(hash);
  if (m) {
    const session = dec(m[1]);
    return isSessionName(session) ? { name: "room", session, ...(m[2] === "queue" || m[2] === "messages" || m[2] === "decisions" ? { view: m[2] } : {}) } : HOME;
  }
  return HOME; // "#/", "", "#/attention" (the page is gone) and everything else
}

export const timelineHref = "#/timeline";
export const usageHref = (): string => "#/usage";
export const sessionHref = (session: string): string => `#/s/${encodeURIComponent(session)}`;
export const tabHref = (session: string, tab: string, pane?: string): string =>
  `${sessionHref(session)}/t/${encodeURIComponent(tab)}${pane === undefined ? "" : `/p/${encodeURIComponent(pane)}`}`;
export const ideasHref = (session: string): string => `${sessionHref(session)}/ideas`;
export const roomHref = (session: string): string => `${sessionHref(session)}/room`;
export const roomQueueHref = (session: string): string => `${roomHref(session)}/queue`;
export const roomMessagesHref = (session: string): string => `${roomHref(session)}/messages`;
export const roomDecisionsHref = (session: string): string => `${roomHref(session)}/decisions`;
export const terminalsHref = (session: string): string => `${sessionHref(session)}/terminals`;
// The push tap: a tab address with the marker; the shell moves the marker out of the hash (one shot) and replaces the address by the room before anything else reads the route.
export const replyHref = (session: string, tab: string, pane: string): string => tabHref(session, tab) + "?reply=" + encodeURIComponent(pane);
