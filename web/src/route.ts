// The hash routes. A broken or hostile hash must never blank the app or smuggle a path into a message: it goes home.
// `#/` and `#/s/<session>` are only entry points: the shell resolves them once (nav.ts) to `#/s/<session>/t/<tab>`.
import { isPaneId, isSessionName, isTabId } from "../../src/server/ids.ts";

export type Route =
  | { name: "home" }
  | { name: "session"; session: string }
  | { name: "tab"; session: string; tab: string; pane?: string } // a pane = zoomed
  | { name: "legacy"; session: string; pane: string } // the first version's #/s/<s>/p/<pane>
  | { name: "ideas"; session: string } // #/s/<s>/ideas: the session's idea list, no terminal
  | { name: "activity" }; // #/activity: the alert feed of all sessions (not a session route, not redirected)

// The server stays the authority and re-validates every id; this only keeps garbage out of the UI and the wire.
const HOME: Route = { name: "home" };
const SEG = "([^/?#]+)";
const SESSION_RE = new RegExp(`^#/s/${SEG}$`);
const TAB_RE = new RegExp(`^#/s/${SEG}/t/${SEG}(?:/p/${SEG})?$`);
const LEGACY_RE = new RegExp(`^#/s/${SEG}/p/${SEG}$`);
const IDEAS_RE = new RegExp(`^#/s/${SEG}/ideas$`);
const ACTIVITY_RE = /^#\/activity$/; // exactly: "#/activity/", "#/activity/x", "#/activity?x" and "#/Activity" are home

const dec = (s: string | undefined): string | undefined => {
  if (s === undefined) return undefined;
  try { return decodeURIComponent(s); } catch { return undefined; }
};

export function parseRoute(hash: string): Route {
  if (ACTIVITY_RE.test(hash)) return { name: "activity" };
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
    if (m[3] === undefined) return { name: "tab", session, tab };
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
  return HOME; // "#/", "", "#/attention" (the page is gone) and everything else
}

export const activityHref = "#/activity";
export const sessionHref = (session: string): string => `#/s/${encodeURIComponent(session)}`;
export const tabHref = (session: string, tab: string, pane?: string): string =>
  `${sessionHref(session)}/t/${encodeURIComponent(tab)}${pane === undefined ? "" : `/p/${encodeURIComponent(pane)}`}`;
export const ideasHref = (session: string): string => `${sessionHref(session)}/ideas`;
