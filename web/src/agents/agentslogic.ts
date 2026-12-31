// [w114e39fb-f1] Words and pure builders of the Integrations tab. Server strings are shown as text only.
import { isTerminalRequestState, REQUEST_ID_RE } from "../../../src/shared/agentapi.ts";
import { deliverablesHref } from "../route.ts";
import type { AgentScope } from "../../../src/shared/agentapi.ts";
import type { AgentsAuditRow, AgentsIntegration, AgentsListen, AgentsPaused, AgentsProxy, AgentsProxyWhy, AgentsRemoteWhy, AgentsRequestMsg, AgentsRequestRow, AgentsResultCode, AgentsStateMsg } from "../../../src/shared/agentui.ts";

/** Requirements 1.5, unchanged. */
export const LIMITS_TEXT = "The agent API protects your Relay against remote clients and against each other. It does not protect it against programs that run as your own user on this computer, and that includes the agents in host sessions.";
export const APPROVAL_TEXT = "Every request needs your approval. A spend limit is only a soft brake, and the lead works with your user's rights on this computer.";

export const RIGHTS: Record<AgentScope, string> = {
  "sessions:read": "See this session",
  "requests:create": "Send requests",
  "requests:read": "Follow its requests",
  "requests:cancel": "Cancel its requests",
  "results:read": "Download released results",
};
export const rightsText = (scopes: readonly AgentScope[]): string =>
  scopes.map((s, i) => (i === 0 ? RIGHTS[s] : RIGHTS[s].charAt(0).toLowerCase() + RIGHTS[s].slice(1))).join(", ");

export const GRANT_STATE = { ready: "Ready", not_ready: "Not ready", ended: "Session ended" } as const;
/** A granted session's state word. While off, Relay keeps no session list, so only an ended one is known [w114e39fb-f12]. */
export const grantWord = (state: keyof typeof GRANT_STATE, on: boolean): string | undefined => (on || state === "ended" ? GRANT_STATE[state] : undefined);

export const PAUSED_TEXT: Record<AgentsPaused, string> = {
  login_changed: "The login token changed. Assistants are paused until you confirm with the new one. Confirming signs out every remote assistant: they have to sign in again.",
  port_in_use: "Another program uses the port, so assistants are paused. Choose another port under Port and proxy, or save the same one again when it is free. You can turn Integrations off after that.",
  files: "Relay cannot read or trust its agent API files, so assistants are paused.",
  write_failed: "Relay could not write its agent API files, so assistants are paused.",
  proxy_unavailable: "The proxy address is not available, so assistants are paused. To try again, save Port and proxy as it is.",
  not_started: "Relay could not start the agent API, so assistants are paused. To try again, save Port and proxy as it is.",
};
/** Why remote sign-in does not serve, with the way out. `files` is also said while it is off [w114e39fb-f16]. */
export const remoteWhy = (why: AgentsRemoteWhy, on: boolean): string =>
  why === "no_public_name" ? "There is no public name. Set one under Port and proxy."
    : `Relay cannot use agent-oauth.json in its settings folder. It must be your own private file; if it is damaged, move it away, then turn remote sign-in ${on ? "off and on again" : "on"}: it starts with no clients and no sign-ins.`;
export const PROXY_WHY: Record<AgentsProxyWhy, string> = {
  not_specific: "Relay's own address is not one specific IP address.",
  loopback: "Relay listens on this computer only.",
  wildcard: "Relay listens on every address.",
  not_wireguard: "Relay's own address is not on a WireGuard interface.",
};
export const RESULT_WORDS: Record<AgentsResultCode, string> = {
  bad_request: "The server did not accept the request.",
  not_found: "It no longer exists.",
  changed: "This changed meanwhile. Look again, then try again.",
  off: "Integrations is off.",
  needs_token: "This needs your login token.",
  not_ready: "The session is not ready.",
  limit: "A limit is reached.",
  full: "Relay's store is full.",
  budget: "The spend limit does not allow this.",
  rate: "Too many actions. Wait a moment.",
  busy: "Relay is busy. Try again.",
  write_failed: "Relay could not write its files.",
  failed: "Relay could not do this.",
};
export const STATE_WORDS: Record<AgentsRequestRow["state"], string> = {
  pending_approval: "Waiting for your approval",
  queued: "Queued",
  running: "Running",
  cancel_requested: "Cancel requested",
  in_review: "In review",
  needs_inspection: "Needs your check",
  completed: "Completed",
  cancelled: "Cancelled",
  rejected: "Rejected",
  expired: "Expired",
  failed: "Failed",
};
/** owner_approval says no more than the state does. */
export const ACTION_WORDS: Record<NonNullable<AgentsRequestRow["requiredAction"]>, string | undefined> = {
  owner_approval: undefined,
  owner_decision: "A question waits for you",
  owner_review: "The result waits for your review",
  owner_attention: "Needs your attention",
  // not "files wait": the row carries no file count
  owner_release: "Nothing released yet",
};

/** Why a request came back to the owner or ended. */
export const NOTE_WORDS: Record<NonNullable<AgentsRequestRow["note"]>, string> = {
  relay_stopped: "Relay stopped meanwhile",
  queue_full: "The work queue was full",
  waited: "It waited too long to be sent",
  switched_off: "Integrations was turned off",
  login_changed: "The login token changed",
  session_ended: "The session ended",
  not_started: "The work did not start",
  access_ended: "Its access ended",
};

export const CANCEL_EFFECT: Record<NonNullable<NonNullable<AgentsRequestMsg["cancel"]>["effect"]>, string> = {
  withdrawn: "Withdrawn before it was approved.",
  dequeued: "Taken out of the queue; it was not sent.",
  stop_requested: "A stop was sent to the lead.",
  stop_not_delivered: "The stop could not be typed.",
};
export const CANCEL_STOPPED: Record<NonNullable<NonNullable<AgentsRequestMsg["cancel"]>["stopped"]>, string> = {
  confirmed: "It is stopped.",
  reported: "The agent closed it after the stop.",
  no: "It is not confirmed as stopped.",
};
export const sizeText = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

/** An unreadable work record says nothing about the work: no state word, least of all "Running". */
export const stateWords = (state: AgentsRequestRow["state"], workUnread?: true): string =>
  workUnread ? "The work record cannot be read right now" : STATE_WORDS[state];
/** The record keeps the mark after progress was seen: it matters only while the request is held. */
export const unconfirmed = (state: AgentsRequestRow["state"], delivery: AgentsRequestRow["delivery"] | null): string | undefined =>
  state === "needs_inspection" && delivery === "unconfirmed" ? "delivery not confirmed" : undefined;

/** So that text hidden between empty lines, or stacked onto one line, is noticed. */
export function textSize(text: string): string {
  const n = (count: number, word: string) => `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;
  return `${n(text.split("\n").length, "line")}, ${n(Array.from(text).length, "character")}`;
}

export const previewHref = (session: string, root: string, version: number, index: number, req: string): string =>
  deliverablesHref(session, root, `v=${version}&f=${index}&req=${req}`);

/** What such a link adds to a deliverable's address; `query` is the rest, the library's filters. */
export function previewOf(query: string | undefined): { rev?: number; file?: number; req?: string; query?: string } {
  const p = new URLSearchParams(query ?? "");
  if (!["v", "f", "req"].some((k) => p.has(k))) return query ? { query } : {};
  const v = p.get("v") ?? "", f = p.get("f") ?? "", req = p.get("req") ?? "";
  for (const k of ["v", "f", "req"]) p.delete(k);
  return {
    ...(/^[1-9]\d{0,5}$/.test(v) ? { rev: Number(v) } : {}),
    ...(/^\d{1,3}$/.test(f) ? { file: Number(f) } : {}),
    ...(REQUEST_ID_RE.test(req) ? { req } : {}),
    ...(p.size > 0 ? { query: p.toString() } : {}),
  };
}

/** The one address a client is told to use (A4): the public name, else this computer only. */
export const addressText = (listen: AgentsListen | undefined): string | undefined =>
  listen === undefined ? undefined : listen.publicName !== undefined ? `https://${listen.publicName}` : `http://127.0.0.1:${listen.port}`;

export const dateText = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
export const timeText = (ms: number): string => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export type Life = "active" | "expired" | "revoked";
export const lifeOf = (i: AgentsIntegration, now: number): Life => (i.revokedAt !== null ? "revoked" : i.expiresAt <= now ? "expired" : "active");

/** The remote sign-in rows in words: each with the field values it stands for. Every other row lists its fields. */
const AUDIT_WORDS: readonly [event: string, fields: Partial<AgentsAuditRow["fields"]>, words: string][] = [
  ["remote_changed", { action: "sign_in", state: "granted" }, "Remote sign-in allowed"],
  ["remote_changed", { action: "sign_in", state: "ended", reason: "replayed" }, "Remote sign-in ended: a sign-in code or key was used again"],
  ["auth_denied", { action: "consent" }, "Wrong login token on the sign-in page"],
  ["auth_denied", { action: "mcp" }, "Refused token at the remote address"],
];
/** Said by the words above, or the same on each such row. */
const AUDIT_SAID = new Set(["action", "state", "reason", "via", "peer"]);
export function auditText(r: AgentsAuditRow): string {
  const words = AUDIT_WORDS.find(([event, fields]) => r.event === event && Object.entries(fields).every(([k, v]) => r.fields[k as keyof typeof r.fields] === v))?.[2];
  const rest = Object.entries(r.fields).filter(([k]) => words === undefined || !AUDIT_SAID.has(k)).map(([k, v]) => `${k} ${v}`);
  return [words ?? r.event.replaceAll("_", " "), ...rest].join(" · ");
}

/** What blocks comes first; a completed request with nothing released blocks nothing. */
export const waitingRows = (s: AgentsStateMsg): AgentsRequestRow[] =>
  s.requests.filter((r) => r.requiredAction !== null).sort((a, b) => Number(a.requiredAction === "owner_release") - Number(b.requiredAction === "owner_release"));
export const recentRows = (s: AgentsStateMsg): AgentsRequestRow[] => s.requests.filter((r) => r.requiredAction === null);

/** Home's list [11.1]: what waits for the owner, then what still runs. Empty while Integrations is off. */
export const homeRequests = (s: AgentsStateMsg | undefined): { waiting: AgentsRequestRow[]; running: AgentsRequestRow[] } =>
  s?.on === true ? { waiting: waitingRows(s), running: recentRows(s).filter((r) => !isTerminalRequestState(r.state)) } : { waiting: [], running: [] };

/** A request's status line, as Home and the lists show it. */
export const rowWords = (r: AgentsRequestRow): string =>
  [stateWords(r.state, r.workUnread), r.requiredAction === null ? undefined : ACTION_WORDS[r.requiredAction], unconfirmed(r.state, r.delivery)].filter(Boolean).join(" · ");
/** Whether "no request waits" may be said [w114e39fb-f4]. Not while Relay may have loaded none of its requests: `files`, "off" with a reason [f7],
 *  or a pause with an empty list other than for a changed login token [f8]. Nor when open requests are counted and none listed [f11]: the server's
 *  fallback answer. A refused subscription brings no state. */
export type RequestsRead = "read" | "pending" | "cannot";
const notLoaded = (s: AgentsStateMsg): boolean => (s.paused !== undefined && (s.paused === "files" || !s.on || (s.paused !== "login_changed" && s.requests.length === 0)))
  || (s.on && s.requests.length === 0 && s.limits.openNow > 0);
export const requestsRead = (v: { state?: AgentsStateMsg | undefined; unreadable?: boolean | undefined; refused?: unknown }): RequestsRead =>
  v.unreadable === true || (v.state === undefined ? v.refused !== undefined : notLoaded(v.state)) ? "cannot" : v.state === undefined ? "pending" : "read";
/** Whether to speak of assistants at all [w114e39fb-f6]: not when Integrations was read, on this connection, as off. */
export const assistantsMayStay = (v: Parameters<typeof requestsRead>[0], up: boolean): boolean => !(up && requestsRead(v) === "read" && v.state?.on === false);
export interface Waiting { read: RequestsRead; rows: AgentsRequestRow[] }
export function waitingOf(v: Parameters<typeof requestsRead>[0], up: boolean): Waiting {
  const rows = homeRequests(v.state).waiting, read = requestsRead(v);
  // without the connection an empty list is old news; with Integrations off nothing changes
  return { read: read === "read" && !up && v.state?.on === true && rows.length === 0 ? "pending" : read, rows };
}
export const forSession = (w: Waiting, session: string): Waiting => ({ read: w.read, rows: w.rows.filter((r) => r.session === session) });
export const noneWaiting = (w: Waiting): boolean => w.read === "read" && w.rows.length === 0;
export const UNREAD_TEXT: Record<"pending" | "cannot", string> = { pending: "Checking requests from assistants…", cannot: "Requests from assistants cannot be read." };

/** A whole number in min..max, or undefined. */
export function whole(text: string, min: number, max: number): number | undefined {
  const n = Number(text.trim());
  return /^\d+$/.test(text.trim()) && n >= min && n <= max ? n : undefined;
}
export const addresses = (text: string): string[] => [...new Set(text.split(/[\s,]+/).filter((a) => a !== ""))];
