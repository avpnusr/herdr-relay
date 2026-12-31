// w114e39fb-b8c: the owner's messages for Integrations (design 8.1-8.3, 9.1, 10, 11; A3, A8). Browser-safe, pure.
// ws client `agents.*`, ws server `agents.state|request|result`, and POST /api/agents/change.
// Strict both ways: unknown fields refused, every list and string bounded. The client token travels in the
// change answer only: no ws message has a field for one, and a token-shaped string is refused in any of them.
// One exception, server messages only: a bad value that came from a client (row title, content, file name,
// audit row) is taken out instead of refusing the message, so it cannot make the owner's page unreadable.
import {
  AGENT_API_SCOPES, ARTIFACT_ID_RE, ASSIGNMENT_TEXT_MAX, CANCELLATION_EFFECTS, CANCELLATION_STOPPED,
  INTEGRATION_ID_RE, MEDIA_TYPE_RE, OPEN_REQUESTS_CLIENT_MAX, NEW_REQUESTS_DAY_CLIENT_MAX, PRIORITIES, REQUEST_ID_RE,
  REQUEST_STATES, REQUIRED_ACTIONS, SESSION_ID_RE, checkAssignmentText,
  type AgentScope, type RequestState,
} from "./agentapi.ts";
import { DELIVER_SHA_RE, ROLE_RE, isDeliverName, isTitle } from "./queueassign.ts";
import { WORK_ASSIGN_ID_RE, WORK_OP_RE } from "./work.ts";
import { isSessionName } from "../server/ids.ts";

// --- caps ---------------------------------------------------------------------------------------
/** ws frames have no server-to-client limit of their own (the 4 MiB maxPayload is the other way); each
 *  family caps its messages. Same cap as the work answers. */
export const AGENTS_SERVER_MAX_BYTES = 512 * 1024;
export const AGENTS_CLIENT_MAX_BYTES = 16 * 1024;
export const AGENTS_CHANGE_MAX_BYTES = 8 * 1024;
export const AGENTS_CHANGE_PATH = "/api/agents/change";
export const AGENTS_INTEGRATIONS_MAX = 10;
export const AGENTS_GRANTS_MAX = 5;
export const AGENTS_SESSIONS_MAX = 100;
export const AGENTS_REQUESTS_MAX = 50;
export const AGENTS_AUDIT_MAX = 100;
export const AGENTS_FILES_MAX = 200;
export const AGENTS_RELEASES_MAX = 40;
export const AGENTS_REVIEWERS_MAX = 32;
export const AGENTS_PROXIES_MAX = 4;
export const AGENTS_LABEL_MAX = 80;
export const AGENTS_PORT_MIN = 1024;
export const AGENTS_PORT_MAX = 32767;
export const AGENTS_DAYS_MAX = 365;
export const AGENTS_OVERLAP_HOURS = [0, 1, 24] as const;
export const AGENTS_LOGIN_TOKEN_MAX = 512;
/** Remote assistants (design 12.5): clients the owner registered for the sign-in server. */
export const AGENTS_CLIENTS_MAX = 20;
export const AGENTS_REDIRECT_MAX = 512;
export const AGENTS_CLIENT_ID_RE = /^cli_[A-Za-z0-9_-]{22}$/;
export const AGENTS_REMOTE_WHY = ["no_public_name", "files"] as const;
export type AgentsRemoteWhy = (typeof AGENTS_REMOTE_WHY)[number];

export const AGENTS_PAUSED = ["login_changed", "port_in_use", "files", "write_failed", "proxy_unavailable", "not_started"] as const;
export type AgentsPaused = (typeof AGENTS_PAUSED)[number];
export const AGENTS_PROXY_WHY = ["not_specific", "loopback", "wildcard", "not_wireguard"] as const;
export type AgentsProxyWhy = (typeof AGENTS_PROXY_WHY)[number];
export const AGENTS_NOTES = ["relay_stopped", "queue_full", "waited", "switched_off", "login_changed", "session_ended", "not_started", "access_ended"] as const;
export type AgentsNote = (typeof AGENTS_NOTES)[number];
export const AGENTS_ACTIONS = ["approve", "reject", "running", "again", "close", "stop", "release"] as const;
export type AgentsAction = (typeof AGENTS_ACTIONS)[number];
export const AGENTS_AUDIT_FIELD_KEYS = [
  "integration", "action", "via", "state", "reason", "credential", "session", "request", "assignment", "artifact", "version", "peer",
] as const;
export type AgentsAuditFieldKey = (typeof AGENTS_AUDIT_FIELD_KEYS)[number];
export const AGENTS_RESULT_CODES = [
  "bad_request", "not_found", "changed", "off", "needs_token", "not_ready", "limit", "full", "budget", "rate", "busy",
  "write_failed", "failed",
] as const;
export type AgentsResultCode = (typeof AGENTS_RESULT_CODES)[number];
export const AGENTS_CHANGE_REASONS = [
  "bad_request", "bad_token", "rate_limited", "changed", "not_found", "limit", "not_ready", "off", "paused",
  "port_in_use", "proxy_refused", "no_public_name", "files", "write_failed", "failed",
] as const;
export type AgentsChangeReason = (typeof AGENTS_CHANGE_REASONS)[number];

// --- types --------------------------------------------------------------------------------------
export interface AgentsLimits { open: number; perDay: number }
export interface AgentsReleaseRef { assignment: string; version: number; index: number; hash: string }

export type AgentsClientMsg =
  | { t: "agents.sub" }
  | { t: "agents.request"; id: string }
  | { t: "agents.approve"; op: string; id: string; rev: number; digest: string; closeApproval: boolean; reviewer?: string }
  | { t: "agents.reject"; op: string; id: string; rev: number }
  | { t: "agents.resolve"; op: string; id: string; rev: number; how: "running" | "again" | "close" }
  | { t: "agents.stop"; op: string; id: string }
  | { t: "agents.release"; op: string; id: string; rev: number; files: AgentsReleaseRef[] }
  | { t: "agents.unrelease"; op: string; id: string; artifact: string }
  | { t: "agents.narrow"; op: string; integration: string; rev: number; grants?: { sid: string; scopes: AgentScope[] }[]; limits?: AgentsLimits; expiresAt?: number }
  | { t: "agents.revoke"; op: string; integration: string }
  | { t: "agents.delete"; op: string; integration: string }
  | { t: "agents.off"; op: string }
  /** Ends every remote sign-in; no login token, like "off". Turning it on is a change (`remote_on`). */
  | { t: "agents.remote_off"; op: string }
  | { t: "agents.client_remove"; op: string; client: string };
export const AGENTS_CLIENT_TYPES = [
  "agents.sub", "agents.request", "agents.approve", "agents.reject", "agents.resolve", "agents.stop", "agents.release",
  "agents.unrelease", "agents.narrow", "agents.revoke", "agents.delete", "agents.off", "agents.remote_off",
  "agents.client_remove",
] as const satisfies readonly AgentsClientMsg["t"][];
export type AgentsClientType = (typeof AGENTS_CLIENT_TYPES)[number];

export interface AgentsListen { port: number; publicName?: string; proxies: string[] }
/** Read-only: the proxy listener uses config.json `host`, the address Relay itself listens on. */
export interface AgentsProxy { address?: string; usable: boolean; why?: AgentsProxyWhy }
export interface AgentsGrant { sid: string; session: string; scopes: AgentScope[]; state: "ready" | "not_ready" | "ended" }
export interface AgentsIntegration {
  id: string; rev: number; label: string; createdAt: number;
  /** When access ends: the earlier of the integration's own end and its current token's. */
  expiresAt: number; revokedAt: number | null;
  /** After a rotate with an overlap: when the old token stops. */
  previousTokenEndsAt?: number;
  lastUse?: { at: number; peer: "loopback" | "proxy" };
  limits: AgentsLimits; openNow: number; dayNow: number;
  grants: AgentsGrant[];
}
export interface AgentsRequestRow {
  id: string; rev: number; integration: string;
  /** Absent when the assistant was deleted. */
  label?: string;
  sid: string; session: string;
  /** Absent when the stored text is lost or cannot be shown. */
  title?: string;
  state: RequestState; createdAt: number; updatedAt: number; expiresAt: number | null;
  requiredAction: (typeof REQUIRED_ACTIONS)[number] | null;
  assignment?: string; delivery?: "typed" | "unconfirmed";
  /** Files released and not withdrawn. */
  released: number;
  /** Why it came back to the owner or ended. */
  note?: AgentsNote;
  /** [w114e39fb-b8af] Work facts could not be read: the state is unknown, not "running" (A31). */
  workUnread?: true;
}
export interface AgentsAuditRow { at: number; event: string; correlationId: string; fields: Partial<Record<AgentsAuditFieldKey, string | number>> }
/** A registered sign-in client. Its label and redirect are what the owner typed. */
export interface AgentsClient {
  clientId: string; integration: string; label: string; redirectUri: string; createdAt: number;
  /** How many sign-ins it holds now, and when the newest was given. */
  signIns?: number;
  lastSignInAt?: number;
}
export interface AgentsRemote {
  /** The owner's switch. */
  on: boolean;
  /** The address a remote assistant is given (`https://<public name>/mcp`); absent without a public name. */
  url?: string;
  /** Why it does not serve although on; "files" also while off (nothing can be read, so nothing was ended). */
  why?: AgentsRemoteWhy;
  clients: AgentsClient[];
}
export interface AgentsStateMsg {
  t: "agents.state";
  on: boolean;
  /** Why the API does not serve although the owner did not turn it off. */
  paused?: AgentsPaused;
  notice?: "foreign_change";
  /** A change (a revoke, a removed grant) holds now but could not be saved: a restart may undo it. */
  unsaved?: true;
  /** Absent before the first turn on. */
  listen?: AgentsListen;
  /** Absent before the first turn on. */
  remote?: AgentsRemote;
  proxy: AgentsProxy;
  limits: { openAll: number; openNow: number; perDayAll: number; dayNow: number };
  integrations: AgentsIntegration[];
  /** Sessions the owner can grant. */
  sessions: { name: string; ready: boolean }[];
  /** Open requests first, then the newest closed ones. */
  requests: AgentsRequestRow[];
  more?: true;
  /** Newest first. */
  audit: AgentsAuditRow[];
}
export interface AgentsReleasable { assignment: string; version: number; index: number; hash: string; name: string; size: number }
export interface AgentsReleased {
  artifactId: string; assignment: string; version: number; index: number; name: string; size: number; mediaType: string;
  /** sha256 of the released bytes: versions move when a later hand-in arrives, the bytes do not. */
  hash: string;
  releasedAt: number; withdrawnAt?: number;
}
export interface AgentsContent { title: string; brief: string; expectedOutcome: string; priority: (typeof PRIORITIES)[number]; review: boolean }
export interface AgentsRequestMsg {
  t: "agents.request";
  id: string; rev: number; integration: string;
  /** Absent when the assistant was deleted. */
  label?: string;
  sid: string; session: string;
  state: RequestState; createdAt: number; updatedAt: number; expiresAt: number | null;
  /** null when the stored text is missing, changed or cannot be shown (then it cannot be approved). */
  content: AgentsContent | null;
  /** The approval digest; present exactly when `actions` has "approve". */
  digest?: string;
  reviewers: { key: string; name: string; role: string }[];
  /** What the server will accept now: the page shows these buttons and no others. Withdraw is not listed:
   *  it is shown for every release without `withdrawnAt`. */
  actions: AgentsAction[];
  requiredAction: (typeof REQUIRED_ACTIONS)[number] | null;
  assignment?: string;
  delivery: "typed" | "unconfirmed" | null;
  progress?: { partsDone: number; partsTotal: number };
  cancel?: { at: number; by: "owner" | "client"; effect?: (typeof CANCELLATION_EFFECTS)[number]; stopped?: (typeof CANCELLATION_STOPPED)[number] };
  approval?: { at: number; closeApproval: boolean; reviewer?: string };
  /** Newest version first (the parser keeps that order), so a list cut to the cap keeps the newest. */
  files: AgentsReleasable[];
  releases: AgentsReleased[];
  note?: AgentsNote;
  more?: true;
}
export type AgentsResultMsg =
  | { t: "agents.result"; ok: true; op: string }
  | { t: "agents.result"; ok: false; code: AgentsResultCode; op?: string; id?: string };
export type AgentsServerMsg = AgentsStateMsg | AgentsRequestMsg | AgentsResultMsg;

export interface AgentsSessionGrant { session: string; scopes: AgentScope[] }
export type AgentsChange =
  | { kind: "on" }
  | { kind: "create"; label: string; days: number; grants: AgentsSessionGrant[]; limits?: AgentsLimits }
  | { kind: "widen"; integration: string; rev: number; grants: AgentsSessionGrant[] }
  | { kind: "extend"; integration: string; rev: number; days: number }
  /** Without `days` the new token lives 90 days; the integration's own end does not move. */
  | { kind: "rotate"; integration: string; rev: number; overlapHours: (typeof AGENTS_OVERLAP_HOURS)[number]; days?: number }
  | { kind: "limits"; integration: string; rev: number; open: number; perDay: number }
  | { kind: "listen"; port: number; publicName?: string; proxies: string[] }
  | { kind: "continue" }
  | { kind: "remote_on" }
  /** `redirectUri`: exactly the one the client will use (see `isRemoteRedirect`). */
  | { kind: "client_add"; integration: string; rev: number; label: string; redirectUri: string };
export interface AgentsChangeBody { loginToken: string; change: AgentsChange }
export type AgentsChangeAnswer =
  | { ok: true; integration?: string; clientToken?: string; expiresAt?: number; clientId?: string }
  | { ok: false; reason: AgentsChangeReason };

// --- value checks -------------------------------------------------------------------------------
/** A check returns the value in its wire form, or undefined to refuse. */
type Check<T> = (v: unknown) => T | undefined;
type Shape = Record<string, Check<unknown>>;

/** An object with exactly the `req` fields plus any of the `opt` fields, each passing its check. */
function obj<T>(v: unknown, req: Shape, opt: Shape = {}): T | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return undefined;
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(o)) {
    const check = Object.hasOwn(req, k) ? req[k] : Object.hasOwn(opt, k) ? opt[k] : undefined;
    const x = check?.(o[k]);
    if (x === undefined) return undefined;
    out[k] = x;
  }
  for (const k of Object.keys(req)) if (!Object.hasOwn(o, k)) return undefined;
  return out as T;
}
function list<T>(item: Check<T>, max: number, key?: (x: T) => unknown, min = 0): Check<T[]> {
  return (v) => {
    if (!Array.isArray(v) || v.length < min || v.length > max) return undefined;
    const out: T[] = [];
    const seen = new Set<unknown>();
    for (const raw of v) {
      const x = item(raw);
      if (x === undefined || (key !== undefined && seen.has(key(x)))) return undefined;
      if (key !== undefined) seen.add(key(x));
      out.push(x);
    }
    return out;
  };
}
const when = <T>(ok: (v: unknown) => boolean): Check<T> => (v) => ok(v) ? v as T : undefined;
const oneOf = <T>(values: readonly T[]): Check<T> => when((v) => (values as readonly unknown[]).includes(v));
const nil = <T>(check: Check<T>): Check<T | null> => (v) => v === null ? null : check(v);
const bool = when<boolean>((v) => typeof v === "boolean");
const yes = oneOf([true as const]);
const int = (min: number, max = Number.MAX_SAFE_INTEGER): Check<number> =>
  when((v) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max);
const count = int(0);
const rev = int(1);
/** Milliseconds, within what Date can show. */
const time = int(0, 8_640_000_000_000_000);

const FULL_TOKEN_RE = /hrat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}/;
/** Client text with a token in it is removed by the server parser (title left out, content null, file
 *  dropped), so the server must send the PARSED message, never its original. */
export const carriesToken = (text: string): boolean => FULL_TOKEN_RE.test(text);
const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const re = (pattern: RegExp): Check<string> => when((v) => typeof v === "string" && pattern.test(v));
/** A short shown name: 1..max, no control or hidden characters, nothing that looks like a token. */
const name = (max: number): Check<string> =>
  when((v) => typeof v === "string" && v.length >= 1 && v.length <= max && !UNSAFE_RE.test(v) && !v.includes("hrat_"));
const label = name(AGENTS_LABEL_MAX);
const session = when<string>((v) => isSessionName(v));
const title = when<string>((v) => isTitle(v) && !carriesToken(v));
const fileName = when<string>((v) => isDeliverName(v) && !carriesToken(v));

const requestId = re(REQUEST_ID_RE);
const integrationId = re(INTEGRATION_ID_RE);
const sessionId = re(SESSION_ID_RE);
const artifactId = re(ARTIFACT_ID_RE);
const assignmentId = re(WORK_ASSIGN_ID_RE);
const opId = re(WORK_OP_RE);
const sha = re(DELIVER_SHA_RE);
const roleKey = re(ROLE_RE);

const scopes = list(oneOf(AGENT_API_SCOPES), AGENT_API_SCOPES.length, (s) => s, 1);
const openLimit = int(1, OPEN_REQUESTS_CLIENT_MAX);
const dayLimit = int(1, NEW_REQUESTS_DAY_CLIENT_MAX);
const limits: Check<AgentsLimits> = (v) => obj(v, { open: openLimit, perDay: dayLimit });
/** An exact HTTPS address, or HTTP to the loopback address of the client's own computer (RFC 8252 7.3): no
 *  wildcard, user name, fragment, blank or hidden character, and ASCII only (a look-alike letter from another
 *  alphabet reads as the real name; an international domain is written as `xn--`). */
export function isRemoteRedirect(v: unknown): v is string {
  if (typeof v !== "string" || v.length > AGENTS_REDIRECT_MAX || /[^\x21-\x7e]|[*#\\]/.test(v) || v.includes("hrat_")) return false;
  let url: URL;
  try { url = new URL(v); } catch { return false; }
  if (url.username !== "" || url.password !== "") return false;
  if (url.protocol === "https:") return v.startsWith("https://") && url.hostname !== "";
  return /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:[/?]|$)/.test(v);
}
const redirect = when<string>(isRemoteRedirect);
const clientKey = re(AGENTS_CLIENT_ID_RE);
const releaseKey = (f: AgentsReleaseRef): string => `${f.assignment}/${f.version}/${f.index}`;
const fileRef = { assignment: assignmentId, version: int(1), index: count, hash: sha };

const port = int(AGENTS_PORT_MIN, AGENTS_PORT_MAX);
const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
/** One public DNS name, lower case, as the store keeps it; never a name for this computer. */
const publicName: Check<string> = (v) => {
  if (typeof v !== "string" || v.length > 253 || !HOST_RE.test(v)) return undefined;
  const n = v.toLowerCase();
  if (n === "localhost" || n === "localhost.localdomain" || n.endsWith(".localhost") || n === "ip6-localhost"
    || n === "ip6-loopback" || /^127\./.test(n)) return undefined;
  return n;
};
/** One exact IP address (no CIDR, zone or wildcard), in normal form. */
const ip: Check<string> = (v) => {
  if (typeof v !== "string" || v === "0.0.0.0") return undefined;
  if (/^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(v)) return v;
  if (!v.includes(":") || !/^[0-9A-Fa-f:.]{2,45}$/.test(v)) return undefined;
  // IPv6 comes back in the normal form, which is how Node reports a peer. A mapped IPv4 or a link-local
  // address would never equal that report (Node says the plain IPv4, or adds the zone), so they are refused.
  try {
    const n = new URL(`http://[${v}]/`).hostname.slice(1, -1);
    return n === "::" || n.startsWith("::ffff:") || /^fe[89ab]/.test(n) ? undefined : n;
  } catch { return undefined; }
};
const proxies = list(ip, AGENTS_PROXIES_MAX, (p) => p);
/** A3: proxy mode needs the one public name. */
const named = <T extends { publicName?: string; proxies: string[] }>(l: T | undefined): T | undefined =>
  l !== undefined && l.proxies.length > 0 && l.publicName === undefined ? undefined : l;

// --- ws client ----------------------------------------------------------------------------------
const CLIENT: Record<AgentsClientType, Check<AgentsClientMsg>> = {
  "agents.sub": (m) => obj(m, { t: oneOf(["agents.sub"]) }),
  "agents.request": (m) => obj(m, { t: oneOf(["agents.request"]), id: requestId }),
  "agents.approve": (m) => obj(m, { t: oneOf(["agents.approve"]), op: opId, id: requestId, rev, digest: sha, closeApproval: bool }, { reviewer: roleKey }),
  "agents.reject": (m) => obj(m, { t: oneOf(["agents.reject"]), op: opId, id: requestId, rev }),
  "agents.resolve": (m) => obj(m, { t: oneOf(["agents.resolve"]), op: opId, id: requestId, rev, how: oneOf(["running", "again", "close"]) }),
  "agents.stop": (m) => obj(m, { t: oneOf(["agents.stop"]), op: opId, id: requestId }),
  "agents.release": (m) => obj(m, {
    t: oneOf(["agents.release"]), op: opId, id: requestId, rev,
    files: list((f) => obj<AgentsReleaseRef>(f, fileRef), AGENTS_RELEASES_MAX, releaseKey, 1),
  }),
  "agents.unrelease": (m) => obj(m, { t: oneOf(["agents.unrelease"]), op: opId, id: requestId, artifact: artifactId }),
  "agents.narrow": (m) => {
    const out = obj<AgentsClientMsg & { t: "agents.narrow" }>(m, { t: oneOf(["agents.narrow"]), op: opId, integration: integrationId, rev }, {
      grants: list((g) => obj<{ sid: string; scopes: AgentScope[] }>(g, { sid: sessionId, scopes }), AGENTS_GRANTS_MAX, (g) => g.sid),
      limits, expiresAt: time,
    });
    return out && (out.grants !== undefined || out.limits !== undefined || out.expiresAt !== undefined) ? out : undefined;
  },
  "agents.revoke": (m) => obj(m, { t: oneOf(["agents.revoke"]), op: opId, integration: integrationId }),
  "agents.delete": (m) => obj(m, { t: oneOf(["agents.delete"]), op: opId, integration: integrationId }),
  "agents.off": (m) => obj(m, { t: oneOf(["agents.off"]), op: opId }),
  "agents.remote_off": (m) => obj(m, { t: oneOf(["agents.remote_off"]), op: opId }),
  "agents.client_remove": (m) => obj(m, { t: oneOf(["agents.client_remove"]), op: opId, client: clientKey }),
};

export function isAgentsClientType(t: unknown): t is AgentsClientType {
  return typeof t === "string" && (AGENTS_CLIENT_TYPES as readonly string[]).includes(t);
}

const byteLength = (s: string): number => new TextEncoder().encode(s).length;
function json(raw: string, max: number): unknown {
  if (byteLength(raw) > max) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}
const typeOf = (j: unknown): unknown => typeof j === "object" && j !== null ? (j as { t?: unknown }).t : undefined;

/** Strict parser for agents.* client messages. undefined = refuse. */
export function parseAgentsClientMsg(raw: string): AgentsClientMsg | undefined {
  const j = json(raw, AGENTS_CLIENT_MAX_BYTES);
  const t = typeOf(j);
  return isAgentsClientType(t) ? CLIENT[t](j) : undefined;
}

// --- ws server ----------------------------------------------------------------------------------
const grant: Check<AgentsGrant> = (v) => obj(v, { sid: sessionId, session, scopes, state: oneOf(["ready", "not_ready", "ended"]) });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(v).every((k) => keys.includes(k));
/** The list without its droppable entries. A list over `max` is left alone, so that it is still refused. */
const dropping = (v: unknown, max: number, drop: (x: unknown) => boolean): unknown =>
  Array.isArray(v) && v.length <= max ? v.filter((x) => !drop(x)) : v;

const integration: Check<AgentsIntegration> = (v) => obj(v, {
  id: integrationId, rev, label, createdAt: time, expiresAt: time, revokedAt: nil(time), limits, openNow: count, dayNow: count,
  grants: list(grant, AGENTS_GRANTS_MAX, (g) => g.sid),
}, {
  previousTokenEndsAt: time,
  lastUse: (u) => obj(u, { at: time, peer: oneOf(["loopback", "proxy"]) }),
});
const note = oneOf(AGENTS_NOTES);
const strictRow: Check<AgentsRequestRow> = (v) => obj(v, {
  id: requestId, rev, integration: integrationId, sid: sessionId, session, state: oneOf(REQUEST_STATES),
  createdAt: time, updatedAt: time, expiresAt: nil(time), requiredAction: nil(oneOf(REQUIRED_ACTIONS)),
  released: int(0, AGENTS_RELEASES_MAX),
}, { label, title, note, assignment: assignmentId, delivery: oneOf(["typed", "unconfirmed"]), workUnread: yes });
/** A title that cannot be shown is left out. */
const row: Check<AgentsRequestRow> = (v) => {
  if (!isObject(v) || title(v.title) !== undefined) return strictRow(v);
  const { title: _bad, ...rest } = v;
  return strictRow(rest);
};

/** One check per audit key: ids by their pattern, fixed words short. Anything else is free text, which
 *  the audit must not show (a token, a login token, a path, an error). */
const word = re(/^[a-z][a-z0-9_-]{0,31}$/);
const AUDIT_VALUE: Record<AgentsAuditFieldKey, Check<string | number>> = {
  integration: integrationId, session: sessionId, request: requestId, assignment: assignmentId, artifact: artifactId,
  credential: re(/^[0-9a-f]{16}$/), version: int(1),
  action: re(/^[a-z][A-Za-z0-9_-]{0,31}$/), // the policy's action names are camelCase
  via: word, state: word, reason: word, peer: word,
};
const strictAuditRow: Check<AgentsAuditRow> = (v) => obj(v, {
  at: time, event: re(/^[a-z][a-z0-9_]{0,63}$/), correlationId: when((c) => typeof c === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(c) && !carriesToken(c)),
  fields: (f) => obj(f, {}, AUDIT_VALUE),
});
/** A row with a bad value is dropped; a row or field the contract does not know still refuses the message. */
const badAuditRow = (v: unknown): boolean => strictAuditRow(v) === undefined && (!isObject(v)
  || (onlyKeys(v, ["at", "event", "correlationId", "fields"]) && (!isObject(v.fields) || onlyKeys(v.fields, AGENTS_AUDIT_FIELD_KEYS))));

const proxy: Check<AgentsProxy> = (v) => {
  const p = obj<AgentsProxy>(v, { usable: bool }, {
    address: when((a) => typeof a === "string" && /^[\x21-\x7e]{1,253}$/.test(a) && !a.includes("hrat_")),
    why: oneOf(AGENTS_PROXY_WHY),
  });
  return p && p.usable === (p.why === undefined) ? p : undefined;
};
const remoteUrl = when<string>((v) => typeof v === "string" && v.startsWith("https://") && v.endsWith("/mcp")
  && publicName(v.slice(8, -4)) === v.slice(8, -4));
const remote: Check<AgentsRemote> = (v) => {
  const out = obj<AgentsRemote>(v, {
    on: bool,
    clients: list((c) => obj<AgentsClient>(c, { clientId: clientKey, integration: integrationId, label, redirectUri: redirect, createdAt: time },
      { signIns: count, lastSignInAt: time }),
      AGENTS_CLIENTS_MAX, (c) => c.clientId),
  }, { url: remoteUrl, why: oneOf(AGENTS_REMOTE_WHY) });
  return out && (out.on || out.why !== "no_public_name") ? out : undefined;
};
const strictState: Check<AgentsStateMsg> = (v) => obj(v, {
  t: oneOf(["agents.state"]), on: bool, proxy,
  limits: (l) => obj(l, { openAll: count, openNow: count, perDayAll: count, dayNow: count }),
  integrations: list(integration, AGENTS_INTEGRATIONS_MAX, (i) => i.id),
  sessions: list((s) => obj<{ name: string; ready: boolean }>(s, { name: session, ready: bool }), AGENTS_SESSIONS_MAX, (s) => s.name),
  requests: list(row, AGENTS_REQUESTS_MAX, (r) => r.id),
  audit: list(strictAuditRow, AGENTS_AUDIT_MAX),
}, {
  paused: oneOf(AGENTS_PAUSED), notice: oneOf(["foreign_change"]), more: yes, unsaved: yes,
  listen: (l) => named(obj<AgentsListen>(l, { port, proxies }, { publicName })),
  remote,
});
const stateMsg: Check<AgentsStateMsg> = (v) =>
  strictState(isObject(v) ? { ...v, audit: dropping(v.audit, AGENTS_AUDIT_MAX, badAuditRow) } : v);

const CONTENT_KEYS = ["title", "brief", "expectedOutcome", "priority", "review"];
/** The request's text as admission accepted it (the same scan), and no token in it: it must stay
 *  what the digest was computed over, so nothing is cleaned here. */
const content: Check<AgentsContent> = (v) => {
  const text = (x: unknown): string | undefined =>
    typeof x === "string" && x.length <= 2 * ASSIGNMENT_TEXT_MAX && !carriesToken(x) ? x : undefined;
  const c = obj<AgentsContent>(v, { title, brief: text, expectedOutcome: text, priority: oneOf(PRIORITIES), review: bool });
  if (!c) return undefined;
  const check = checkAssignmentText({ title: c.title, brief: c.brief, expectedOutcome: c.expectedOutcome || undefined });
  return check.ok && check.value.brief === c.brief && check.value.expectedOutcome === c.expectedOutcome ? c : undefined;
};
const releasable: Check<AgentsReleasable> = (v) => obj(v, { ...fileRef, name: fileName, size: count });
const released: Check<AgentsReleased> = (v) => obj(v, {
  artifactId, assignment: assignmentId, version: int(1), index: count, name: fileName, size: count,
  mediaType: when((m) => typeof m === "string" && m.length <= 100 && MEDIA_TYPE_RE.test(m) && !m.includes("hrat_")),
  hash: sha, releasedAt: time,
}, { withdrawnAt: time });
/** An entry whose only fault is its name. */
const badName = (check: Check<unknown>) => (v: unknown): boolean =>
  check(v) === undefined && isObject(v) && fileName(v.name) === undefined && check({ ...v, name: "x" }) !== undefined;
/** Takes out what came from a client and cannot be shown: the content (then it cannot be approved) and files. */
const showable = (v: unknown): unknown => {
  if (!isObject(v)) return v;
  const m = { ...v };
  const c = m.content;
  if (c !== null && c !== undefined && content(c) === undefined && !(isObject(c) && !onlyKeys(c, CONTENT_KEYS))) {
    m.content = null;
    delete m.digest;
    if (Array.isArray(m.actions)) m.actions = m.actions.filter((a) => a !== "approve");
  }
  for (const [key, max, check] of [["files", AGENTS_FILES_MAX, releasable], ["releases", AGENTS_RELEASES_MAX, released]] as const) {
    const kept = dropping(m[key], max, badName(check));
    if (Array.isArray(kept) && kept.length < (m[key] as unknown[]).length && m.more === undefined) m.more = true;
    m[key] = kept;
  }
  return m;
};
const requestMsg: Check<AgentsRequestMsg> = (v) => {
  const m = obj<AgentsRequestMsg>(showable(v), {
    t: oneOf(["agents.request"]), id: requestId, rev, integration: integrationId, sid: sessionId, session,
    state: oneOf(REQUEST_STATES), createdAt: time, updatedAt: time, expiresAt: nil(time), content: nil(content),
    reviewers: list((r) => obj<{ key: string; name: string; role: string }>(r, { key: roleKey, name: name(40), role: name(40) }), AGENTS_REVIEWERS_MAX, (r) => r.key),
    actions: list(oneOf(AGENTS_ACTIONS), AGENTS_ACTIONS.length, (a) => a),
    requiredAction: nil(oneOf(REQUIRED_ACTIONS)), delivery: nil(oneOf(["typed", "unconfirmed"])),
    files: list(releasable, AGENTS_FILES_MAX, releaseKey),
    releases: list(released, AGENTS_RELEASES_MAX, (r) => r.artifactId),
  }, {
    label, note, digest: sha, assignment: assignmentId, more: yes,
    progress: (p) => obj(p, { partsDone: count, partsTotal: count }),
    cancel: (c) => obj(c, { at: time, by: oneOf(["owner", "client"]) }, { effect: oneOf(CANCELLATION_EFFECTS), stopped: oneOf(CANCELLATION_STOPPED) }),
    approval: (a) => obj(a, { at: time, closeApproval: bool }, { reviewer: roleKey }),
  });
  if (!m) return undefined;
  const approve = m.actions.includes("approve");
  // Approval is offered only with the digest, the text it covers, and while nothing has reached an agent.
  if (approve !== (m.digest !== undefined) || (approve && (m.content === null || m.state !== "pending_approval"))) return undefined;
  m.files.sort((a, b) => b.version - a.version); // stable: the order within one version stays
  return m;
};
const resultMsg: Check<AgentsResultMsg> = (v) => {
  if (typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === true) {
    return obj(v, { t: oneOf(["agents.result"]), ok: yes, op: opId });
  }
  return obj(v, { t: oneOf(["agents.result"]), ok: oneOf([false]), code: oneOf(AGENTS_RESULT_CODES) }, { op: opId, id: requestId });
};

/** Strict parser for agents.* server messages. undefined = refuse. */
export function parseAgentsServerMsg(raw: string): AgentsServerMsg | undefined {
  const j = json(raw, AGENTS_SERVER_MAX_BYTES);
  const t = typeOf(j);
  return t === "agents.state" ? stateMsg(j) : t === "agents.request" ? requestMsg(j) : t === "agents.result" ? resultMsg(j) : undefined;
}

// --- POST /api/agents/change (design 8.2) -------------------------------------------------------
const days = int(1, AGENTS_DAYS_MAX);
const ownerLabel = when<string>((v) => label(v) !== undefined && (v as string).trim() === v);
const sessionGrants = (min: number): Check<AgentsSessionGrant[]> =>
  list((g) => obj<AgentsSessionGrant>(g, { session, scopes }), AGENTS_GRANTS_MAX, (g) => g.session, min);
const target = { integration: integrationId, rev };
const CHANGE: Record<AgentsChange["kind"], Check<AgentsChange>> = {
  on: (c) => obj(c, { kind: oneOf(["on"]) }),
  create: (c) => obj(c, { kind: oneOf(["create"]), label: ownerLabel, days, grants: sessionGrants(0) }, { limits }),
  widen: (c) => obj(c, { kind: oneOf(["widen"]), ...target, grants: sessionGrants(1) }),
  extend: (c) => obj(c, { kind: oneOf(["extend"]), ...target, days }),
  rotate: (c) => obj(c, { kind: oneOf(["rotate"]), ...target, overlapHours: oneOf(AGENTS_OVERLAP_HOURS) }, { days }),
  limits: (c) => obj(c, { kind: oneOf(["limits"]), ...target, open: openLimit, perDay: dayLimit }),
  listen: (c) => named(obj<AgentsChange & { kind: "listen" }>(c, { kind: oneOf(["listen"]), port, proxies }, { publicName })),
  continue: (c) => obj(c, { kind: oneOf(["continue"]) }),
  remote_on: (c) => obj(c, { kind: oneOf(["remote_on"]) }),
  client_add: (c) => obj(c, { kind: oneOf(["client_add"]), ...target, label: ownerLabel, redirectUri: redirect }),
};
const change: Check<AgentsChange> = (v) => {
  const kind = typeof v === "object" && v !== null ? (v as { kind?: unknown }).kind : undefined;
  return typeof kind === "string" && Object.hasOwn(CHANGE, kind) ? CHANGE[kind as AgentsChange["kind"]](v) : undefined;
};
const loginToken = when<string>((v) => typeof v === "string" && v.length >= 1 && v.length <= AGENTS_LOGIN_TOKEN_MAX && !/\p{Cc}/u.test(v));

export function parseAgentsChangeBody(raw: string): AgentsChangeBody | undefined {
  const body = obj<AgentsChangeBody>(json(raw, AGENTS_CHANGE_MAX_BYTES), { loginToken, change });
  // The login token pasted into the label field would be stored and shown everywhere.
  const c = body?.change;
  if ((c?.kind === "create" || c?.kind === "client_add") && c.label.includes(body!.loginToken)) return undefined;
  if (c?.kind === "client_add" && c.redirectUri.includes(body!.loginToken)) return undefined;
  return body;
}

const clientToken = re(new RegExp(`^${FULL_TOKEN_RE.source}$`));
export function parseAgentsChangeAnswer(raw: string): AgentsChangeAnswer | undefined {
  const j = json(raw, AGENTS_CHANGE_MAX_BYTES);
  if (typeof j === "object" && j !== null && (j as { ok?: unknown }).ok === false) {
    return obj(j, { ok: oneOf([false]), reason: oneOf(AGENTS_CHANGE_REASONS) });
  }
  const a = obj<AgentsChangeAnswer & { ok: true }>(j, { ok: yes }, { integration: integrationId, clientToken, expiresAt: time, clientId: clientKey });
  if (!a) return undefined;
  // A new token always says for which integration and until when.
  if ((a.clientToken === undefined) !== (a.expiresAt === undefined)) return undefined;
  if ((a.clientToken !== undefined || a.clientId !== undefined) && a.integration === undefined) return undefined;
  return a;
}
