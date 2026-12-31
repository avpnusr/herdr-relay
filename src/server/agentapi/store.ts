// w114e39fb-b2: the only reader/writer of the agent API private files (design 2, 8.1; A2, A15).
// Every file: own uid, 0600 in 0700 dirs, O_NOFOLLOW, bounded, strict parsers, atomic replace with
// fsync. While running, memory decides: disk differences are reported and overwritten on the next
// owner write, never loaded live.
import { constants as fsConstants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { join } from "node:path";
import { readPrivateBuffer, writePrivateFile } from "../privatefile.ts";
import {
  AGENT_API_SCOPES, ARTIFACT_ID_RE, CANCELLATION_EFFECTS, CANCELLATION_STOPPED,
  INTEGRATION_ID_PATTERN, INTEGRATION_ID_RE, MEDIA_TYPE_RE, REQUEST_ID_PATTERN, REQUEST_ID_RE, SESSION_ID_RE, checkAssignmentText, isTerminalRequestState,
  type AgentScope, type RequestState,
} from "../../shared/agentapi.ts";
import { TITLE_RE, isDeliverName } from "../../shared/queueassign.ts";
import { TOKEN_DAY_MS, TOKEN_TTL_MAX_DAYS } from "./tokens.ts";

export const INTEGRATIONS_FILE = "integrations.json";
export const AGENT_API_SUBDIR = "agent-api";
export const REQUESTS_SUBDIR = "requests";
export const TOMBS_SUBDIR = "tombs";
export const AUDIT_FILE = "audit.jsonl";
export const AUDIT_PREV_FILE = "audit.jsonl.1";
export const LAST_USE_FILE = "last-use.json";

export const INTEGRATIONS_MAX_BYTES = 256 * 1024;
export const REQUEST_MAX_BYTES = 512 * 1024;
export const REQUESTS_MAX = 1_000;
export const TOMB_MAX_BYTES = 2 * 1024 * 1024;
export const AUDIT_MAX_BYTES = 1024 * 1024;
export const LAST_USE_MAX_BYTES = 16 * 1024;
export const INTEGRATIONS_MAX = 10;
export const GRANTS_MAX_PER_INTEGRATION = 5;
export const PROXIES_MAX = 4;
export const SESSIONS_MAX = 200;
export const CREDENTIALS_MAX_PER_INTEGRATION = 4;
export const RELEASES_MAX = 40;
export const LAST_USE_MAX_ENTRIES = 512;
export const AGENT_PORT_MIN = 1024;
export const AGENT_PORT_MAX = 32767;
export const CLOSED_REQUEST_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const LAST_USE_WRITE_INTERVAL_MS = 10 * 60 * 1000;

export type StoreReason =
  | "missing" | "too_large" | "not_a_file" | "unreadable" | "foreign_owner" | "wrong_mode"
  | "corrupt" | "unknown_key" | "write_failed" | "backlog-full" | "exists" | "not_found" | "stale";

export type StoreWriteResult = { readonly ok: true; readonly foreignChanged: boolean } | { readonly ok: false; readonly reason: StoreReason };
export type StoreUseResult = { readonly ok: true; readonly wrote: boolean } | { readonly ok: false; readonly reason: StoreReason };
export type StoreMaintainResult =
  | { readonly ok: true; readonly tombstoned: number; readonly tombstonesPruned: number; readonly auditDropped: number }
  | { readonly ok: false; readonly reason: StoreReason };

export interface AgentListen { port: number; publicName?: string; proxies: string[] }
export interface AgentSession { sid: string; name: string; dir: string; ino: string; birthNs: string; endedAt: number | null }
export interface AgentCredential { lookup: string; sha256: string; createdAt: number; expiresAt: number; revokedAt: number | null }
export interface AgentGrant { sid: string; scopes: AgentScope[]; at: number }
export interface AgentLimits { open: number; perDay: number }
export interface AgentIntegration {
  id: string; label: string; createdAt: number; expiresAt: number; revokedAt: number | null; rev: number;
  /** [w114e39fb-b8af] rotation/limits form counter; shown rev = rev + formRev (A34). */
  formRev?: number;
  credentials: AgentCredential[]; grants: AgentGrant[]; limits: AgentLimits;
}
export interface IntegrationsFile {
  v: 1; on: boolean; remote: boolean; loginFp: string; listen: AgentListen;
  sessions: AgentSession[]; integrations: AgentIntegration[];
}

export type RequestPhase = "pending" | "approved" | "dispatching" | "dispatched" | "held" | "closed";
export type RequestOutcome = "completed" | "cancelled" | "rejected" | "expired" | "failed";
export type TerminalRequestOutcome = RequestOutcome;
export type RequestPriority = "normal" | "low";
export interface RequestContent { title: string; brief: string; expectedOutcome: string; priority: RequestPriority; review: boolean }
export interface RequestApproval {
  digest: string; at: number; login: string; assignment: string; closeApproval: boolean; reviewer: string | null;
}
export interface RequestCancel {
  at: number; by: "owner" | "client"; effect?: string; stopped?: string; stopAt?: number;
}
export interface RequestRelease {
  artifactId: string; assignment: string; version: number; index: number; sha256: string; name: string;
  size: number; mediaType: string; releasedAt: number; withdrawnAt?: number;
}
export interface RequestRecord {
  v: 1; id: string; rev: number; integration: string; sid: string; createdAt: number; expiresAt: number; closedAt: number | null;
  key: string; payload: string; content: RequestContent; phase: RequestPhase; outcome: RequestOutcome | null;
  approval: RequestApproval | null; dispatchAt: number | null; delivery: "typed" | "unconfirmed" | null;
  cancel: RequestCancel | null; releases: RequestRelease[];
}
/** [w114e39fb-b2h] A27: an on-disk record may carry content: null only in phase held or closed. */
export type LoadedRequestRecord = Omit<RequestRecord, "content"> & { content: RequestContent | null };
/** [w114e39fb-b2g] what stays in memory: the record without its text (design 2.3). */
export type StoredRequestRecord = Omit<RequestRecord, "content">;
/** [w114e39fb-b2h] settings snapshot with the in-memory change counter (not serialised). */
export type IntegrationsView = IntegrationsFile & { readonly counter: number };
export interface Tombstone { sid: string; key: string; payload: string; request: string; state: RequestOutcome; at: number }
export type AuditValue = string | number | boolean;
export interface AgentAuditEntry { at: number; event: string; correlationId: string; fields: Record<string, AuditValue> }
export interface AgentAuditInput { at?: number; event: string; correlationId: string; fields?: Record<string, AuditValue> }
/** [w114e39fb-b2g] A17/R58: fixed events and the fields each event may carry (no title, brief, file name, label, token or raw error). */
export const AUDIT_EVENT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  integration_created: ["integration", "action", "via"],
  integration_changed: ["integration", "action", "state", "reason", "via"],
  integration_rotated: ["integration", "credential", "via"],
  integration_revoked: ["integration", "action", "reason", "via"],
  integration_deleted: ["integration", "via"],
  credential_issued: ["integration", "credential", "action", "via"],
  credential_revoked: ["integration", "credential", "reason", "via"],
  grant_added: ["integration", "session", "action", "via"],
  grant_removed: ["integration", "session", "reason", "via"],
  request_created: ["integration", "session", "request", "state"],
  request_approved: ["integration", "session", "request", "assignment", "state", "via"],
  request_rejected: ["integration", "session", "request", "state", "reason", "via"],
  request_cancelled: ["integration", "session", "request", "assignment", "state", "reason", "via"],
  request_expired: ["integration", "session", "request", "state", "reason"],
  request_closed: ["integration", "session", "request", "assignment", "state", "reason"],
  request_held: ["integration", "session", "request", "assignment", "state", "reason"],
  owner_approved: ["integration", "session", "request", "assignment", "state", "via"],
  owner_denied: ["integration", "session", "request", "reason", "via"],
  owner_decision: ["integration", "session", "request", "assignment", "state", "reason", "via"],
  dispatch_queued: ["integration", "session", "request", "assignment", "state"],
  dispatch_started: ["integration", "session", "request", "assignment", "state"],
  dispatch_refused: ["integration", "session", "request", "assignment", "reason", "state", "via"],
  dispatch_done: ["integration", "session", "request", "assignment", "state", "reason"],
  release_added: ["integration", "session", "request", "assignment", "artifact", "version", "via"],
  release_withdrawn: ["integration", "session", "request", "assignment", "artifact", "version", "via", "reason"],
  deliverable_downloaded: ["integration", "session", "request", "assignment", "artifact", "via"],
  download_refused: ["integration", "session", "request", "artifact", "reason", "via"],
  auth_denied: ["integration", "action", "reason", "via", "peer"],
  denial: ["integration", "session", "request", "action", "reason", "via", "peer"],
  switch_changed: ["action", "state", "via", "reason"],
  remote_changed: ["action", "state", "via", "reason", "integration"],
  foreign_change: ["integration", "session", "request", "assignment", "artifact", "action", "reason"],
  outside_orphan: ["integration", "session", "request", "assignment", "reason"],
};
export type LastUsePeer = "loopback" | "proxy";
export interface LastUseEntry { lookup: string; at: number; peer: LastUsePeer }

type AuditStamp = { readonly size: number; readonly mtimeMs: number; readonly ino: number };
type Plain = Record<string, unknown>;
const plain = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const has = (o: Plain, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isSafeInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
const REQUEST_FILE_RE = new RegExp(`^(${REQUEST_ID_PATTERN.slice(1, -1)})\\.json$`);
const TOMB_FILE_RE = new RegExp(`^(${INTEGRATION_ID_PATTERN.slice(1, -1)})\\.jsonl$`);
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX16_RE = /^[0-9a-f]{16}$/;
const LOGIN_FP_RE = /^[0-9a-f]{8}$/;
const ASSIGNMENT_RE = /^[0-9a-f]{8}$/;
const EVENT_RE = /^[a-z][a-z0-9_]{0,63}$/;
const CORRELATION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const FIELD_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const PUBLIC_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const SCOPES = new Set<string>(AGENT_API_SCOPES);

type Ok<T> = { readonly ok: true; readonly value: T };
type Fail = { readonly ok: false; readonly reason: StoreReason };
type Parsed<T> = Ok<T> | Fail;
const fail = (reason: StoreReason): Fail => ({ ok: false, reason });

/** Check exact keys: unknown key wins over a missing key; required keys missing is corrupt. */
function keysOf(o: Plain, required: readonly string[], allowed: readonly string[]): StoreReason | undefined {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) return "unknown_key";
  for (const k of required) if (!has(o, k)) return "corrupt";
  return undefined;
}
function str(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is string {
  if (typeof v !== "string") return false;
  if (v.length < min || v.length > max) return false;
  return true;
}

function parseListen(raw: unknown): Parsed<AgentListen> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["port", "proxies"], ["port", "publicName", "proxies"]);
  if (problem !== undefined) return fail(problem);
  const port = raw.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < AGENT_PORT_MIN || port > AGENT_PORT_MAX) return fail("corrupt");
  let publicName: string | undefined;
  if (has(raw, "publicName")) {
    if (!str(raw.publicName, 1, 253) || !PUBLIC_NAME_RE.test(raw.publicName)) return fail("corrupt");
    const lower = raw.publicName.toLowerCase();
    if (lower === "localhost" || lower === "localhost.localdomain" || lower.endsWith(".localhost")
      || lower === "ip6-localhost" || lower === "ip6-loopback" || /^127\./.test(lower)) return fail("corrupt");
    publicName = lower;
  }
  if (!Array.isArray(raw.proxies) || raw.proxies.length > PROXIES_MAX) return fail("corrupt");
  const proxies: string[] = [];
  for (const p of raw.proxies) {
    if (typeof p !== "string" || (isIP(p) !== 4 && isIP(p) !== 6) || proxies.includes(p)) return fail("corrupt");
    proxies.push(p);
  }
  return { ok: true, value: publicName === undefined ? { port, proxies } : { port, publicName, proxies } };
}

function parseSession(raw: unknown): Parsed<AgentSession> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["sid", "name", "dir", "ino", "birthNs", "endedAt"], ["sid", "name", "dir", "ino", "birthNs", "endedAt"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.sid) || !SESSION_ID_RE.test(raw.sid)) return fail("corrupt");
  if (!str(raw.name, 1, 100) || /[\x00-\x1f\x7f]/.test(raw.name)) return fail("corrupt");
  if (!str(raw.dir, 1, 4096) || !raw.dir.startsWith("/") || /[\x00-\x1f\x7f]/.test(raw.dir)) return fail("corrupt");
  if (!str(raw.ino, 1, 32) || !/^\d+$/.test(raw.ino)) return fail("corrupt");
  if (!str(raw.birthNs, 1, 32) || !/^\d+$/.test(raw.birthNs)) return fail("corrupt");
  if (raw.endedAt !== null && !isSafeInt(raw.endedAt)) return fail("corrupt");
  return { ok: true, value: { sid: raw.sid, name: raw.name, dir: raw.dir, ino: raw.ino, birthNs: raw.birthNs, endedAt: raw.endedAt as number | null } };
}

function parseCredential(raw: unknown): Parsed<AgentCredential> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["lookup", "sha256", "createdAt", "expiresAt", "revokedAt"], ["lookup", "sha256", "createdAt", "expiresAt", "revokedAt"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.lookup) || !HEX16_RE.test(raw.lookup)) return fail("corrupt");
  if (!str(raw.sha256) || !HEX64_RE.test(raw.sha256)) return fail("corrupt");
  if (!isSafeInt(raw.createdAt) || !isSafeInt(raw.expiresAt) || raw.expiresAt <= raw.createdAt) return fail("corrupt");
  if (raw.expiresAt - raw.createdAt > TOKEN_TTL_MAX_DAYS * TOKEN_DAY_MS) return fail("corrupt");
  if (raw.revokedAt !== null && !isSafeInt(raw.revokedAt)) return fail("corrupt");
  return { ok: true, value: { lookup: raw.lookup, sha256: raw.sha256, createdAt: raw.createdAt, expiresAt: raw.expiresAt, revokedAt: raw.revokedAt as number | null } };
}

function parseGrant(raw: unknown, sessionIds: Set<string>): Parsed<AgentGrant> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["sid", "scopes", "at"], ["sid", "scopes", "at"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.sid) || !sessionIds.has(raw.sid)) return fail("corrupt");
  if (!Array.isArray(raw.scopes) || raw.scopes.length < 1 || raw.scopes.length > AGENT_API_SCOPES.length) return fail("corrupt");
  const scopes: AgentScope[] = [];
  for (const s of raw.scopes) {
    if (typeof s !== "string" || !SCOPES.has(s) || scopes.includes(s as AgentScope)) return fail("corrupt");
    scopes.push(s as AgentScope);
  }
  if (!isSafeInt(raw.at)) return fail("corrupt");
  return { ok: true, value: { sid: raw.sid, scopes, at: raw.at } };
}

function parseLimits(raw: unknown): Parsed<AgentLimits> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["open", "perDay"], ["open", "perDay"]);
  if (problem !== undefined) return fail(problem);
  if (typeof raw.open !== "number" || !Number.isInteger(raw.open) || raw.open < 1 || raw.open > 10) return fail("corrupt");
  if (typeof raw.perDay !== "number" || !Number.isInteger(raw.perDay) || raw.perDay < 1 || raw.perDay > 50) return fail("corrupt");
  return { ok: true, value: { open: raw.open, perDay: raw.perDay } };
}

function parseIntegration(raw: unknown, sessionIds: Set<string>): Parsed<AgentIntegration> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["id", "label", "createdAt", "expiresAt", "revokedAt", "rev", "credentials", "grants", "limits"],
    ["id", "label", "createdAt", "expiresAt", "revokedAt", "rev", "formRev", "credentials", "grants", "limits"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.id) || !INTEGRATION_ID_RE.test(raw.id)) return fail("corrupt");
  if (!str(raw.label, 1, 80) || /[\x00-\x1f\x7f]/.test(raw.label)) return fail("corrupt");
  if (!isSafeInt(raw.createdAt) || !isSafeInt(raw.expiresAt) || raw.expiresAt <= raw.createdAt) return fail("corrupt");
  if (raw.revokedAt !== null && !isSafeInt(raw.revokedAt)) return fail("corrupt");
  if (!isPosInt(raw.rev)) return fail("corrupt");
  if (has(raw, "formRev") && !isSafeInt(raw.formRev)) return fail("corrupt");
  if (!Array.isArray(raw.credentials) || raw.credentials.length < 1 || raw.credentials.length > CREDENTIALS_MAX_PER_INTEGRATION) return fail("corrupt");
  const credentials: AgentCredential[] = [];
  for (const c of raw.credentials) {
    const p = parseCredential(c);
    if (!p.ok) return p;
    if (credentials.some((x) => x.lookup === p.value.lookup)) return fail("corrupt");
    credentials.push(p.value);
  }
  if (!Array.isArray(raw.grants) || raw.grants.length > GRANTS_MAX_PER_INTEGRATION) return fail("corrupt");
  const grants: AgentGrant[] = [];
  for (const g of raw.grants) {
    const p = parseGrant(g, sessionIds);
    if (!p.ok) return p;
    if (grants.some((x) => x.sid === p.value.sid)) return fail("corrupt");
    grants.push(p.value);
  }
  const limits = parseLimits(raw.limits);
  if (!limits.ok) return limits;
  return {
    ok: true, value: {
      id: raw.id, label: raw.label, createdAt: raw.createdAt, expiresAt: raw.expiresAt,
      revokedAt: raw.revokedAt as number | null, rev: raw.rev,
      ...(has(raw, "formRev") ? { formRev: raw.formRev as number } : {}),
      credentials, grants, limits: limits.value,
    },
  };
}

/** Strict parser for integrations.json (unknown key anywhere => unknown_key). */
export function parseIntegrations(raw: unknown): Parsed<IntegrationsFile> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["v", "on", "remote", "loginFp", "listen", "sessions", "integrations"],
    ["v", "on", "remote", "loginFp", "listen", "sessions", "integrations"]);
  if (problem !== undefined) return fail(problem);
  if (raw.v !== 1) return fail("corrupt");
  if (typeof raw.on !== "boolean" || typeof raw.remote !== "boolean") return fail("corrupt");
  if (!str(raw.loginFp) || !HEX64_RE.test(raw.loginFp)) return fail("corrupt");
  const listen = parseListen(raw.listen);
  if (!listen.ok) return listen;
  if (!Array.isArray(raw.sessions) || raw.sessions.length > SESSIONS_MAX) return fail("corrupt");
  const sessions: AgentSession[] = [];
  for (const s of raw.sessions) {
    const p = parseSession(s);
    if (!p.ok) return p;
    if (sessions.some((x) => x.sid === p.value.sid)) return fail("corrupt");
    sessions.push(p.value);
  }
  const sessionIds = new Set(sessions.map((s) => s.sid));
  if (!Array.isArray(raw.integrations) || raw.integrations.length > INTEGRATIONS_MAX) return fail("corrupt");
  const integrations: AgentIntegration[] = [];
  const lookups = new Set<string>();
  for (const i of raw.integrations) {
    const p = parseIntegration(i, sessionIds);
    if (!p.ok) return p;
    if (integrations.some((x) => x.id === p.value.id)) return fail("corrupt");
    for (const c of p.value.credentials) {
      if (lookups.has(c.lookup)) return fail("corrupt");
      lookups.add(c.lookup);
    }
    integrations.push(p.value);
  }
  return { ok: true, value: { v: 1, on: raw.on, remote: raw.remote, loginFp: raw.loginFp, listen: listen.value, sessions, integrations } };
}

/** [w114e39fb-b2h/b2i] A26: strict read of the switch and the listen block only; writes nothing (no dirs, temps
 *  or logs). Call before binding the port, bind, read again and go on only if the port is still the same, then
 *  create the store after the bind; after a late bind, create a new store. */
export function readListen(configDir: string, uid: number = process.getuid?.() ?? 0): Parsed<{ on: boolean; listen: AgentListen }> {
  const cfgCheck = checkPrivateDir(configDir, uid);
  if (!cfgCheck.ok) return fail(cfgCheck.reason);
  if (!cfgCheck.exists) return fail("missing");
  const r = readOwnedText(join(configDir, INTEGRATIONS_FILE), INTEGRATIONS_MAX_BYTES, uid);
  if (!r.ok) return fail(r.reason);
  let raw: unknown;
  try { raw = JSON.parse(r.text); } catch { return fail("corrupt"); }
  const p = parseIntegrations(raw);
  if (!p.ok) return p;
  return { ok: true, value: { on: p.value.on, listen: p.value.listen } };
}

/** [w114e39fb-b2f] A value may not undo a revocation or endedAt, or lower an integration's rev. */
function isStaleIntegrations(cur: IntegrationsFile, next: IntegrationsFile): boolean {
  const curInt = new Map(cur.integrations.map((i) => [i.id, i]));
  const curCred = new Map<string, AgentCredential>();
  for (const i of cur.integrations) for (const c of i.credentials) curCred.set(c.lookup, c);
  for (const ni of next.integrations) {
    const ci = curInt.get(ni.id);
    if (ci !== undefined) {
      if (ci.revokedAt !== null && ni.revokedAt !== ci.revokedAt) return true;
      if (ni.rev < ci.rev) return true;
      if ((ni.formRev ?? 0) < (ci.formRev ?? 0)) return true;
    }
    for (const nc of ni.credentials) {
      const cc = curCred.get(nc.lookup);
      if (cc !== undefined && cc.revokedAt !== null && nc.revokedAt !== cc.revokedAt) return true;
    }
  }
  const curSes = new Map(cur.sessions.map((s) => [s.sid, s]));
  for (const ns of next.sessions) {
    const cs = curSes.get(ns.sid);
    if (cs !== undefined && cs.endedAt !== null && ns.endedAt !== cs.endedAt) return true;
  }
  return false;
}

const PHASES = new Set<string>(["pending", "approved", "dispatching", "dispatched", "held", "closed"]);
const OUTCOMES = new Set<string>(["completed", "cancelled", "rejected", "expired", "failed"]);
const PEERS = new Set<string>(["loopback", "proxy"]);
const CANCEL_EFFECTS = new Set<string>(CANCELLATION_EFFECTS);
const CANCEL_STOPPED = new Set<string>(CANCELLATION_STOPPED);

function parseContent(raw: unknown): Parsed<RequestContent> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["title", "brief", "expectedOutcome", "priority", "review"],
    ["title", "brief", "expectedOutcome", "priority", "review"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.title, 1, 80) || !TITLE_RE.test(raw.title) || !str(raw.brief) || !str(raw.expectedOutcome)) return fail("corrupt");
  if ((raw.priority !== "normal" && raw.priority !== "low") || typeof raw.review !== "boolean") return fail("corrupt");
  const check = checkAssignmentText({
    title: raw.title,
    brief: raw.brief,
    expectedOutcome: raw.expectedOutcome === "" ? undefined : raw.expectedOutcome,
  });
  if (!check.ok) return fail("corrupt");
  if (check.value.title !== raw.title || check.value.brief !== raw.brief || check.value.expectedOutcome !== raw.expectedOutcome) return fail("corrupt");
  return { ok: true, value: { title: raw.title, brief: raw.brief, expectedOutcome: raw.expectedOutcome, priority: raw.priority, review: raw.review } };
}

function parseApproval(raw: unknown): Parsed<RequestApproval> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["digest", "at", "login", "assignment", "closeApproval", "reviewer"],
    ["digest", "at", "login", "assignment", "closeApproval", "reviewer"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.digest) || !HEX64_RE.test(raw.digest)) return fail("corrupt");
  if (!isSafeInt(raw.at)) return fail("corrupt");
  if (!str(raw.login) || !LOGIN_FP_RE.test(raw.login)) return fail("corrupt");
  if (!str(raw.assignment) || !ASSIGNMENT_RE.test(raw.assignment)) return fail("corrupt");
  if (typeof raw.closeApproval !== "boolean") return fail("corrupt");
  if (raw.reviewer !== null && (!str(raw.reviewer, 1, 128) || /[\x00-\x1f\x7f]/.test(raw.reviewer))) return fail("corrupt");
  return {
    ok: true, value: {
      digest: raw.digest, at: raw.at, login: raw.login, assignment: raw.assignment,
      closeApproval: raw.closeApproval, reviewer: raw.reviewer as string | null,
    },
  };
}

function parseCancel(raw: unknown): Parsed<RequestCancel> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["at", "by"], ["at", "by", "effect", "stopped", "stopAt"]);
  if (problem !== undefined) return fail(problem);
  if (!isSafeInt(raw.at)) return fail("corrupt");
  if (raw.by !== "owner" && raw.by !== "client") return fail("corrupt");
  const out: RequestCancel = { at: raw.at, by: raw.by };
  if (has(raw, "effect")) {
    if (typeof raw.effect !== "string" || !CANCEL_EFFECTS.has(raw.effect)) return fail("corrupt");
    out.effect = raw.effect;
  }
  if (has(raw, "stopped")) {
    if (typeof raw.stopped !== "string" || !CANCEL_STOPPED.has(raw.stopped)) return fail("corrupt");
    out.stopped = raw.stopped;
  }
  if (has(raw, "stopAt")) {
    if (!isSafeInt(raw.stopAt)) return fail("corrupt");
    out.stopAt = raw.stopAt;
  }
  return { ok: true, value: out };
}

function parseRelease(raw: unknown): Parsed<RequestRelease> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["artifactId", "assignment", "version", "index", "sha256", "name", "size", "mediaType", "releasedAt"],
    ["artifactId", "assignment", "version", "index", "sha256", "name", "size", "mediaType", "releasedAt", "withdrawnAt"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.artifactId) || !ARTIFACT_ID_RE.test(raw.artifactId)) return fail("corrupt");
  if (!str(raw.assignment) || !ASSIGNMENT_RE.test(raw.assignment)) return fail("corrupt");
  if (!isPosInt(raw.version) || !isSafeInt(raw.index)) return fail("corrupt");
  if (!str(raw.sha256) || !HEX64_RE.test(raw.sha256)) return fail("corrupt");
  if (typeof raw.name !== "string" || !isDeliverName(raw.name)) return fail("corrupt");
  if (!isSafeInt(raw.size)) return fail("corrupt");
  if (!str(raw.mediaType, 1, 100) || !MEDIA_TYPE_RE.test(raw.mediaType)) return fail("corrupt");
  if (!isSafeInt(raw.releasedAt)) return fail("corrupt");
  const out: RequestRelease = {
    artifactId: raw.artifactId, assignment: raw.assignment, version: raw.version, index: raw.index,
    sha256: raw.sha256, name: raw.name, size: raw.size, mediaType: raw.mediaType, releasedAt: raw.releasedAt,
  };
  if (has(raw, "withdrawnAt")) {
    if (!isSafeInt(raw.withdrawnAt)) return fail("corrupt");
    out.withdrawnAt = raw.withdrawnAt;
  }
  return { ok: true, value: out };
}

/** Strict parser for one request record file (design 2.1 / 2.2; A27 allows content: null only for held/closed). */
export function parseRequestRecord(raw: unknown): Parsed<LoadedRequestRecord> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw,
    ["v", "id", "rev", "integration", "sid", "createdAt", "expiresAt", "closedAt", "key", "payload", "content", "phase", "outcome", "approval", "dispatchAt", "delivery", "cancel", "releases"],
    ["v", "id", "rev", "integration", "sid", "createdAt", "expiresAt", "closedAt", "key", "payload", "content", "phase", "outcome", "approval", "dispatchAt", "delivery", "cancel", "releases"]);
  if (problem !== undefined) return fail(problem);
  if (raw.v !== 1) return fail("corrupt");
  if (!str(raw.id) || !REQUEST_ID_RE.test(raw.id)) return fail("corrupt");
  if (!isPosInt(raw.rev)) return fail("corrupt");
  if (!str(raw.integration) || !INTEGRATION_ID_RE.test(raw.integration)) return fail("corrupt");
  if (!str(raw.sid) || !SESSION_ID_RE.test(raw.sid)) return fail("corrupt");
  if (!isSafeInt(raw.createdAt) || !isSafeInt(raw.expiresAt) || raw.expiresAt <= raw.createdAt) return fail("corrupt");
  if (raw.closedAt !== null && !isSafeInt(raw.closedAt)) return fail("corrupt");
  if (!str(raw.key) || !HEX64_RE.test(raw.key) || !str(raw.payload) || !HEX64_RE.test(raw.payload)) return fail("corrupt");
  if (typeof raw.phase !== "string" || !PHASES.has(raw.phase)) return fail("corrupt");
  let content: RequestContent | null = null;
  if (raw.content === null) {
    if (raw.phase !== "held" && raw.phase !== "closed") return fail("corrupt");
  } else {
    const parsedContent = parseContent(raw.content);
    if (!parsedContent.ok) return parsedContent;
    content = parsedContent.value;
  }
  if (raw.outcome !== null && (typeof raw.outcome !== "string" || !OUTCOMES.has(raw.outcome))) return fail("corrupt");
  if ((raw.phase === "closed") !== (raw.outcome !== null)) return fail("corrupt");
  if ((raw.phase === "closed") !== (raw.closedAt !== null)) return fail("corrupt");
  let approval: RequestApproval | null = null;
  if (raw.approval !== null) {
    const p = parseApproval(raw.approval);
    if (!p.ok) return p;
    approval = p.value;
  }
  if (raw.dispatchAt !== null && !isSafeInt(raw.dispatchAt)) return fail("corrupt");
  if (raw.delivery !== null && raw.delivery !== "typed" && raw.delivery !== "unconfirmed") return fail("corrupt");
  let cancel: RequestCancel | null = null;
  if (raw.cancel !== null) {
    const p = parseCancel(raw.cancel);
    if (!p.ok) return p;
    cancel = p.value;
  }
  if (!Array.isArray(raw.releases) || raw.releases.length > RELEASES_MAX) return fail("corrupt");
  const releases: RequestRelease[] = [];
  for (const r of raw.releases) {
    const p = parseRelease(r);
    if (!p.ok) return p;
    if (releases.some((x) => x.artifactId === p.value.artifactId)) return fail("corrupt");
    releases.push(p.value);
  }
  return {
    ok: true, value: {
      v: 1, id: raw.id, rev: raw.rev, integration: raw.integration, sid: raw.sid,
      createdAt: raw.createdAt, expiresAt: raw.expiresAt, closedAt: raw.closedAt as number | null, key: raw.key, payload: raw.payload,
      content, phase: raw.phase as RequestPhase, outcome: raw.outcome as RequestOutcome | null,
      approval, dispatchAt: raw.dispatchAt as number | null, delivery: raw.delivery as "typed" | "unconfirmed" | null,
      cancel, releases,
    },
  };
}

export function parseTombstoneLine(line: string): Parsed<Tombstone> {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { return fail("corrupt"); }
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["sid", "key", "payload", "request", "state", "at"], ["sid", "key", "payload", "request", "state", "at"]);
  if (problem !== undefined) return fail(problem);
  if (!str(raw.sid) || !SESSION_ID_RE.test(raw.sid)) return fail("corrupt");
  if (!str(raw.key) || !HEX64_RE.test(raw.key) || !str(raw.payload) || !HEX64_RE.test(raw.payload)) return fail("corrupt");
  if (!str(raw.request) || !REQUEST_ID_RE.test(raw.request)) return fail("corrupt");
  if (typeof raw.state !== "string" || !OUTCOMES.has(raw.state) || !isTerminalRequestState(raw.state as RequestState)) return fail("corrupt");
  if (!isSafeInt(raw.at)) return fail("corrupt");
  return { ok: true, value: { sid: raw.sid, key: raw.key, payload: raw.payload, request: raw.request, state: raw.state as RequestOutcome, at: raw.at } };
}

const AUDIT_REASON_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const AUDIT_ACTION_RE = /^[a-z][A-Za-z0-9_-]{0,63}$/;

/** [w114e39fb-b2h] Loader shape: bytes, length and hrat_ only; the event/field table is enforced on writing. */
function parseAuditShape(raw: unknown): Parsed<AgentAuditEntry> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["at", "event", "correlationId", "fields"], ["at", "event", "correlationId", "fields"]);
  if (problem !== undefined) return fail(problem);
  if (!isSafeInt(raw.at)) return fail("corrupt");
  if (!str(raw.event, 1, 64) || /[\x00-\x1f\x7f]/.test(raw.event) || raw.event.includes("hrat_")) return fail("corrupt");
  if (!str(raw.correlationId, 1, 128) || /[\x00-\x1f\x7f]/.test(raw.correlationId) || raw.correlationId.includes("hrat_")) return fail("corrupt");
  if (!plain(raw.fields)) return fail("corrupt");
  const keys = Object.keys(raw.fields);
  if (keys.length > 32) return fail("corrupt");
  const fields: Record<string, AuditValue> = {};
  for (const k of keys) {
    if (k.length < 1 || k.length > 32 || /[\x00-\x1f\x7f]/.test(k)) return fail("corrupt");
    const v = raw.fields[k];
    if (typeof v === "string") {
      if (v.length > 200 || /[\x00-\x1f\x7f]/.test(v) || v.includes("hrat_")) return fail("corrupt");
      fields[k] = v;
    } else if (typeof v === "number") {
      if (!Number.isFinite(v) || Math.abs(v) > 1e15) return fail("corrupt");
      fields[k] = v;
    } else if (typeof v === "boolean") {
      fields[k] = v;
    } else return fail("corrupt");
  }
  return { ok: true, value: { at: raw.at, event: raw.event, correlationId: raw.correlationId, fields } };
}

export function parseAuditLine(line: string): Parsed<AgentAuditEntry> {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { return fail("corrupt"); }
  return parseAuditShape(raw);
}

export function parseAuditInput(input: unknown): Parsed<AgentAuditEntry> {
  if (!plain(input)) return fail("corrupt");
  const problem = keysOf(input, ["event", "correlationId"], ["at", "event", "correlationId", "fields"]);
  if (problem !== undefined) return fail(problem);
  if (has(input, "at") && !isSafeInt(input.at)) return fail("corrupt");
  const probe: Plain = {
    at: has(input, "at") ? input.at : 0,
    event: input.event,
    correlationId: input.correlationId,
    fields: has(input, "fields") ? input.fields : {},
  };
  const shape = parseAuditShape(probe);
  if (!shape.ok) return shape;
  const e = shape.value;
  if (!EVENT_RE.test(e.event) || !Object.hasOwn(AUDIT_EVENT_FIELDS, e.event)) return fail("corrupt");
  if (!CORRELATION_RE.test(e.correlationId)) return fail("corrupt");
  const allowed = new Set(AUDIT_EVENT_FIELDS[e.event]!);
  for (const k of Object.keys(e.fields)) {
    if (!allowed.has(k)) return fail("unknown_key");
  }
  for (const [k, re] of [["reason", AUDIT_REASON_RE], ["action", AUDIT_ACTION_RE]] as const) {
    const v = e.fields[k];
    if (v !== undefined && (typeof v !== "string" || !re.test(v))) return fail("corrupt");
  }
  return { ok: true, value: { ...e, at: has(input, "at") ? (input.at as number) : 0 } };
}

export function parseLastUse(raw: unknown): Parsed<LastUseEntry[]> {
  if (!plain(raw)) return fail("corrupt");
  const problem = keysOf(raw, ["v", "uses"], ["v", "uses"]);
  if (problem !== undefined) return fail(problem);
  if (raw.v !== 1 || !Array.isArray(raw.uses) || raw.uses.length > LAST_USE_MAX_ENTRIES) return fail("corrupt");
  const uses: LastUseEntry[] = [];
  for (const u of raw.uses) {
    if (!plain(u)) return fail("corrupt");
    const p = keysOf(u, ["lookup", "at", "peer"], ["lookup", "at", "peer"]);
    if (p !== undefined) return fail(p);
    if (!str(u.lookup) || !HEX16_RE.test(u.lookup) || !isSafeInt(u.at) || typeof u.peer !== "string" || !PEERS.has(u.peer)) return fail("corrupt");
    if (uses.some((x) => x.lookup === u.lookup)) return fail("corrupt");
    uses.push({ lookup: u.lookup, at: u.at, peer: u.peer as LastUsePeer });
  }
  return { ok: true, value: uses };
}

type DirCheck = { readonly ok: true; readonly exists: boolean } | Fail;
function checkPrivateDir(path: string, uid: number): DirCheck {
  let st;
  try { st = lstatSync(path); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, exists: false };
    return fail("unreadable");
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return fail("not_a_file");
  if (st.uid !== uid) return fail("foreign_owner");
  if ((st.mode & 0o777) !== 0o700) return fail("wrong_mode");
  return { ok: true, exists: true };
}
function ensurePrivateDir(path: string, uid: number): { readonly ok: true } | Fail {
  const check = checkPrivateDir(path, uid);
  if (!check.ok) return check;
  if (check.exists) return { ok: true };
  try { mkdirSync(path, { recursive: true, mode: 0o700 }); } catch { return fail("write_failed"); }
  const after = checkPrivateDir(path, uid);
  if (!after.ok) return after;
  return after.exists ? { ok: true } : fail("write_failed");
}
function mapReadReason(r: "missing" | "not a regular file" | "too large" | "unreadable" | "foreign owner" | "wrong mode"): StoreReason {
  switch (r) {
    case "missing": return "missing";
    case "not a regular file": return "not_a_file";
    case "too large": return "too_large";
    case "unreadable": return "unreadable";
    case "foreign owner": return "foreign_owner";
    case "wrong mode": return "wrong_mode";
  }
}
type ReadText = { readonly ok: true; readonly text: string; readonly bytes: Buffer } | Fail;
function readOwnedText(file: string, maxBytes: number, uid: number): ReadText {
  const r = readPrivateBuffer(file, maxBytes, { requireUid: uid, requireMode: 0o600 });
  if (!r.ok) return fail(mapReadReason(r.reason));
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(r.data); } catch { return fail("corrupt"); }
  return { ok: true, text, bytes: r.data };
}

const sha256Hex = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");
function diskChanged(previous: Buffer | string | undefined, file: string, maxBytes: number): boolean {
  const r = readPrivateBuffer(file, maxBytes);
  if (previous === undefined) return !(r.ok === false && r.reason === "missing");
  if (!r.ok) return true;
  return typeof previous === "string" ? sha256Hex(r.data) !== previous : !r.data.equals(previous);
}

/** Validate a filename in a private directory: ignore our stale temp files, reject anything unknown. */
const TEMP_RE = /^\..*\.[0-9a-f]{12}\.tmp$/;

export interface AgentStoreOptions {
  readonly configDir: string;
  readonly dataDir: string;
  readonly uid?: number;
  readonly now?: () => number;
  readonly log?: (event: string, fields: Readonly<Record<string, string | number | boolean>>) => void;
  /** Test seam: replaces atomic private writes (and can simulate a full disk). */
  readonly writePrivate?: (dir: string, base: string, text: string, o?: { fsyncDir?: boolean }) => void;
  /** Test seams; production always uses the design bounds. */
  readonly maxRequests?: number;
  readonly maxTombBytes?: number;
  readonly maxAuditBytes?: number;
}

export interface AgentStore {
  offReason(): StoreReason | undefined;
  /** [w114e39fb-b2f] true while a write of integrations.json is owed. */
  unsaved(): boolean;
  /** [w114e39fb-b8af] true when memory holds an integrations change not confirmed on disk. */
  ahead(): boolean;
  /** [w114e39fb-b8af] the switch block even while another agent-api file keeps the store hard off. */
  switchState(): { readonly on: boolean; readonly listen: AgentListen } | undefined;
  /** [w114e39fb-b8af] memory-first off, also while another file keeps the store hard off; flush retries the disk write. */
  switchOff(): StoreWriteResult;
  /** Snapshot with the current change counter; read, change and write in one block without `await`. */
  integrations(): IntegrationsView | undefined;
  initializeIntegrations(value: IntegrationsFile): StoreWriteResult;
  /** [w114e39fb-b2h] A27: read `integrations()`, change and write in one block without `await`; an older counter is `stale`. */
  putIntegrations(value: IntegrationsFile, counter: number): StoreWriteResult;
  /** [w114e39fb-b2f/b2i] Memory first: for off, narrowing, deletion, proxy removal and endedAt (taking access away
   *  only); takes the current counter from `integrations()`, an older copy is `stale` before parsing or writing. */
  restrictIntegrations(value: IntegrationsFile, counter: number): StoreWriteResult;
  /** [w114e39fb-b2h] Writes the current memory even while another file turned the store off (owed-write retry). */
  flush(): StoreWriteResult;
  revokeIntegration(integrationId: string, at: number): StoreWriteResult;
  /** [w114e39fb-b8a] Delete a revoked or expired integration; memory first like restrictIntegrations. */
  deleteIntegration(integrationId: string, at: number): StoreWriteResult;
  revokeCredential(integrationId: string, lookup: string, at: number): StoreWriteResult;
  /** Records without their text; design 2.3 reads the text from disk on demand. */
  requests(): StoredRequestRecord[];
  request(id: string): StoredRequestRecord | undefined;
  /** [w114e39fb-b2g] Lookup by idempotency scope without copying the text. */
  requestByKey(integration: string, sid: string, key: string): StoredRequestRecord | undefined;
  /** [w114e39fb-b2g] Text from disk, only when its digest still matches memory (A12). */
  requestContent(id: string): RequestContent | undefined;
  /** [w114e39fb-b2g] Credential and its integration by lookup; the caller still checks both revocations and expiry. */
  credential(lookup: string): { integration: AgentIntegration; credential: AgentCredential } | undefined;
  createRequest(record: RequestRecord): StoreWriteResult;
  /** [w114e39fb-b2h/b2i] A27: updates a request from its head; rev = stored + 1, identity fixed. A closed
   *  request never reopens or changes its outcome or other fields; only releases may be added or newly withdrawn. */
  updateRequest(head: StoredRequestRecord): StoreWriteResult;
  removeRequest(id: string): StoreWriteResult;
  /** [w114e39fb-b2g] Tombstones a closed record; the state comes from the record. */
  tombstoneRequest(id: string, now?: number): StoreWriteResult;
  tombstone(integration: string, sid: string, key: string, now?: number): Tombstone | undefined;
  tombstones(integration: string): Tombstone[];
  deleteTombstones(integration: string): StoreWriteResult;
  maintain(now?: number): StoreMaintainResult;
  appendAudit(input: AgentAuditInput, now?: number): StoreWriteResult;
  readAudit(now?: number): AgentAuditEntry[];
  lastUse(): LastUseEntry[];
  recordUse(lookup: string, peer: LastUsePeer, now?: number): StoreUseResult;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Effective end shown to the owner: earlier of the integration end and its newest token end. */
function effectiveExpiry(i: AgentIntegration): number {
  let current = i.credentials[0]!;
  for (const c of i.credentials) if (c.createdAt >= current.createdAt) current = c;
  return Math.min(i.expiresAt, current.expiresAt);
}
const DUMMY_CONTENT: RequestContent = { title: "Task", brief: "Text", expectedOutcome: "Done", priority: "normal", review: false };

/** [w114e39fb-b2i] A27: on a closed request every field except rev and releases is fixed; releases may be added,
 *  and an existing release may only gain a withdrawnAt. */
function closedUpdateOk(cur: StoredRequestRecord, next: StoredRequestRecord): boolean {
  const { rev: _cr, releases: _cl, ...curRest } = cur;
  const { rev: _nr, releases: _nl, ...nextRest } = next;
  if (JSON.stringify(curRest) !== JSON.stringify(nextRest)) return false;
  const byId = new Map(next.releases.map((r) => [r.artifactId, r]));
  for (const oldR of cur.releases) {
    const nr = byId.get(oldR.artifactId);
    if (nr === undefined) return false;
    if (oldR.withdrawnAt !== undefined && nr.withdrawnAt !== oldR.withdrawnAt) return false;
    const { withdrawnAt: _ow, ...oldRest } = oldR;
    const { withdrawnAt: _nw, ...newRest } = nr;
    if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) return false;
  }
  return true;
}

/** [w114e39fb-b2h/b2i] A26: load only after taking the listen lock. First call `readListen(configDir)` (strict,
 *  writes nothing), bind `listen.port`, read again and go on only if `on` and the port are unchanged, then create
 *  this store; loading removes leftover temp files, so a second Relay process must not load before it holds the
 *  lock. When turning on: bind first, load again, then write `on`. After a late bind, create a new store. */
export function createAgentStore(o: AgentStoreOptions): AgentStore {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const clock = (): number => {
    const t = o.now?.() ?? Date.now();
    if (!Number.isSafeInteger(t) || t < 0) throw new Error("agent store: now() must return a non-negative safe integer");
    return t;
  };
  const writeFile = o.writePrivate ?? writePrivateFile;
  const maxRequests = o.maxRequests ?? REQUESTS_MAX;
  const maxTombBytes = o.maxTombBytes ?? TOMB_MAX_BYTES;
  const maxAuditBytes = o.maxAuditBytes ?? AUDIT_MAX_BYTES;
  const configDir = o.configDir;
  const apiDir = join(o.dataDir, AGENT_API_SUBDIR);
  const requestsDir = join(apiDir, REQUESTS_SUBDIR);
  const tombsDir = join(apiDir, TOMBS_SUBDIR);
  const integrationsPath = join(configDir, INTEGRATIONS_FILE);
  const auditPath = join(apiDir, AUDIT_FILE);
  const auditPrevPath = join(apiDir, AUDIT_PREV_FILE);
  const lastUsePath = join(apiDir, LAST_USE_FILE);

  let hardOff: StoreReason | undefined;
  let integrationsMissing = false;
  let intState: IntegrationsFile | undefined;
  let intCounter = 0; // [w114e39fb-b2h] rises on every accepted settings change
  let intLast: Buffer | undefined;
  let intUnsaved = false; // [w114e39fb-b2f] memory holds a change not confirmed on disk
  let intAhead = false; // [w114e39fb-b8af] memory is ahead of the disk (not only an owed rewrite)
  const reqMem = new Map<string, StoredRequestRecord>();
  const reqLast = new Map<string, string>(); // sha256 of the last written file bytes
  const tombMem = new Map<string, Tombstone[]>();
  const tombLast = new Map<string, Buffer>();
  // [w114e39fb-b2g] one audit list (prev file then current file), boundary count, only sizes on disk
  let auditEntries: AgentAuditEntry[] = [];
  let auditPrevCount = 0;
  let auditPrevStamp: AuditStamp | undefined;
  let auditCurStamp: AuditStamp | undefined;
  let auditCurTorn = false;
  let uses: LastUseEntry[] = [];
  let usesLast: Buffer | undefined;
  let useWriteAt: number | undefined;

  const setOff = (reason: StoreReason): void => { if (hardOff === undefined) hardOff = reason; };
  const logEvent = (event: string, fields: Readonly<Record<string, string | number | boolean>>): void => {
    try { o.log?.(event, fields); } catch { /* logging is never fatal */ }
  };

  const auditFileStamp = (path: string): AuditStamp | undefined => {
    try {
      const st = lstatSync(path);
      return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino } : undefined;
    } catch {
      return undefined;
    }
  };
  const auditStampChanged = (expected: AuditStamp | undefined, path: string): boolean => {
    const actual = auditFileStamp(path);
    if (expected === undefined) return actual !== undefined;
    if (actual === undefined) return true;
    return actual.size !== expected.size || actual.ino !== expected.ino || actual.mtimeMs !== expected.mtimeMs;
  };

  // ---- load once (constructor) ----
  const loadFile = (file: string, maxBytes: number): ReadText | { ok: false; reason: "missing" } => readOwnedText(file, maxBytes, uid);

  // config dir + integrations
  const cfgCheck = checkPrivateDir(configDir, uid);
  if (!cfgCheck.ok) setOff(cfgCheck.reason);
  else if (!cfgCheck.exists) integrationsMissing = true;
  else {
    const r = loadFile(integrationsPath, INTEGRATIONS_MAX_BYTES);
    if (!r.ok) {
      if (r.reason === "missing") integrationsMissing = true;
      else setOff(r.reason);
    } else {
      let raw: unknown;
      try { raw = JSON.parse(r.text); } catch { setOff("corrupt"); }
      if (hardOff === undefined) {
        const p = parseIntegrations(raw);
        if (!p.ok) setOff(p.reason);
        else { intState = p.value; intLast = r.bytes; }
      }
    }
  }

  // data dirs; a missing agent-api directory is fine (no files yet)
  const apiCheck = checkPrivateDir(apiDir, uid);
  if (!apiCheck.ok) setOff(apiCheck.reason);
  const reqDirCheck = checkPrivateDir(requestsDir, uid);
  if (!reqDirCheck.ok) setOff(reqDirCheck.reason);
  const tombDirCheck = checkPrivateDir(tombsDir, uid);
  if (!tombDirCheck.ok) setOff(tombDirCheck.reason);

  // [w114e39fb-b2f] remove our own leftover temp files from a crash; only regular files, never symlinks
  const cleanTemps = (dir: string): void => {
    let names: string[];
    try { names = readdirSync(dir); } catch { setOff("unreadable"); return; }
    for (const name of names) {
      if (!TEMP_RE.test(name)) continue;
      const path = join(dir, name);
      try { if (lstatSync(path).isFile()) unlinkSync(path); } catch { /* gone or raced */ }
    }
  };
  if (apiCheck.ok && apiCheck.exists) cleanTemps(apiDir);
  if (apiCheck.ok && apiCheck.exists && reqDirCheck.ok && reqDirCheck.exists) cleanTemps(requestsDir);
  if (apiCheck.ok && apiCheck.exists && tombDirCheck.ok && tombDirCheck.exists) cleanTemps(tombsDir);

  if (apiCheck.ok && apiCheck.exists && reqDirCheck.ok && reqDirCheck.exists) {
    let names: string[] = [];
    try { names = readdirSync(requestsDir).sort(); } catch { setOff("unreadable"); }
    const reqKeys = new Set<string>();
    for (const name of names) {
      if (TEMP_RE.test(name)) continue;
      const m = REQUEST_FILE_RE.exec(name);
      if (m === null) { setOff("corrupt"); break; }
      const r = loadFile(join(requestsDir, name), REQUEST_MAX_BYTES);
      if (!r.ok) { setOff(r.reason); break; }
      let raw: unknown;
      try { raw = JSON.parse(r.text); } catch { setOff("corrupt"); break; }
      const p = parseRequestRecord(raw);
      if (!p.ok) { setOff(p.reason); break; }
      const rk = `${p.value.integration}\u0000${p.value.sid}\u0000${p.value.key}`;
      if (p.value.id !== m[1] || reqMem.has(p.value.id) || reqKeys.has(rk) || reqMem.size >= maxRequests) { setOff("corrupt"); break; }
      reqKeys.add(rk);
      const { content: _content, ...head } = p.value;
      reqMem.set(p.value.id, head);
      reqLast.set(p.value.id, sha256Hex(r.bytes));
    }
  }

  if (apiCheck.ok && apiCheck.exists && tombDirCheck.ok && tombDirCheck.exists) {
    let names: string[] = [];
    try { names = readdirSync(tombsDir).sort(); } catch { setOff("unreadable"); }
    for (const name of names) {
      if (TEMP_RE.test(name)) continue;
      const m = TOMB_FILE_RE.exec(name);
      if (m === null) { setOff("corrupt"); break; }
      const r = loadFile(join(tombsDir, name), maxTombBytes);
      if (!r.ok) { if (r.reason === "missing") continue; setOff(r.reason); break; }
      let lines = r.text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      if (lines.some((l) => l === "")) { setOff("corrupt"); break; }
      const list: Tombstone[] = [];
      for (const line of lines) {
        const p = parseTombstoneLine(line);
        if (!p.ok) { setOff(p.reason); break; }
        // a crash can leave a duplicate line (record wins, then the request is tombstoned again):
        // the later line wins and the rest of the file is still checked strictly
        const at = list.findIndex((t) => t.request === p.value.request);
        if (at >= 0) list[at] = p.value; else list.push(p.value);
      }
      if (hardOff !== undefined) break;
      const seenKeys = new Set<string>();
      for (const t of list) {
        const tk = `${t.sid}\u0000${t.key}`;
        if (seenKeys.has(tk)) { setOff("corrupt"); break; }
        seenKeys.add(tk);
      }
      if (hardOff !== undefined) break;
      if (list.length > 0) tombMem.set(m[1]!, list);
      tombLast.set(m[1]!, r.bytes);
    }
  }

  if (apiCheck.ok && apiCheck.exists) {
    // audit.jsonl.1 then audit.jsonl; one torn last line (no trailing newline) is dropped
    const readAuditFile = (file: string, maxBytes: number, allowMissing: boolean): { entries: AgentAuditEntry[]; torn: boolean } | undefined => {
      const r = loadFile(file, maxBytes);
      if (!r.ok) {
        if (allowMissing && r.reason === "missing") return { entries: [], torn: false };
        setOff(r.reason);
        return undefined;
      }
      const endsNl = r.text.endsWith("\n");
      const lines = r.text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      const out: AgentAuditEntry[] = [];
      // [w114e39fb-b2h] N4: any last line without a newline is torn, even when it parses
      const torn = !endsNl && r.text.length > 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const last = i === lines.length - 1 && !endsNl;
        if (line === "") {
          if (last) break;
          setOff("corrupt");
          return undefined;
        }
        const p = parseAuditLine(line);
        if (!p.ok) {
          if (last) break;
          setOff(p.reason);
          return undefined;
        }
        out.push(p.value);
      }
      return { entries: out, torn };
    };
    const prev = readAuditFile(auditPrevPath, AUDIT_MAX_BYTES, true);
    const cur = prev === undefined ? undefined : readAuditFile(auditPath, AUDIT_MAX_BYTES, true);
    if (prev !== undefined && cur !== undefined) {
      auditEntries = [...prev.entries, ...cur.entries];
      auditPrevCount = prev.entries.length;
      auditPrevStamp = auditFileStamp(auditPrevPath);
      auditCurStamp = auditFileStamp(auditPath);
      auditCurTorn = cur.torn;
    }
    const lu = loadFile(lastUsePath, LAST_USE_MAX_BYTES);
    if (lu.ok) {
      let raw: unknown;
      let reason: StoreReason | undefined;
      try { raw = JSON.parse(lu.text); } catch { reason = "corrupt"; }
      if (reason === undefined) {
        const p = parseLastUse(raw);
        if (!p.ok) reason = p.reason;
        else {
          uses = p.value;
          usesLast = lu.bytes;
          useWriteAt = uses.length > 0 ? Math.max(...uses.map((u) => u.at)) : undefined;
        }
      }
      // [w114e39fb-b2f] R11: losing last-use is harmless; start empty and log it
      if (reason !== undefined) logEvent("agent_store_last_use_reset", { reason });
    } else if (lu.reason !== "missing") {
      logEvent("agent_store_last_use_reset", { reason: lu.reason });
    }
  }

  // ---- helpers for owned writes ----
  const writeText = (dir: string, base: string, text: string): { readonly ok: true } | Fail => {
    const dirCheck = ensurePrivateDir(dir, uid);
    if (!dirCheck.ok) return dirCheck;
    try {
      writeFile(dir, base, text, { fsyncDir: true });
      return { ok: true };
    } catch {
      return fail("write_failed");
    }
  };
  const saveText = (
    dir: string, base: string, maxBytes: number, text: string, previous: Buffer | string | undefined,
  ): { readonly ok: true; readonly foreignChanged: boolean } | Fail => {
    const foreign = diskChanged(previous, join(dir, base), maxBytes);
    if (foreign) logEvent("agent_store_foreign_change", { file: base });
    const w = writeText(dir, base, text);
    return w.ok ? { ok: true, foreignChanged: foreign } : w;
  };
  const prepareApi = (): Fail | undefined => {
    const a = ensurePrivateDir(apiDir, uid);
    return a.ok ? undefined : (a as Fail);
  };
  const offOr = (): StoreReason | undefined => hardOff ?? (integrationsMissing ? "missing" : undefined);
  const renderAudit = (entries: readonly AgentAuditEntry[]): string => entries.map((e) => JSON.stringify(e) + "\n").join("");
  const renderTombstones = (entries: readonly Tombstone[]): string => entries.map((t) => JSON.stringify(t) + "\n").join("");
  const auditCurEntries = (): AgentAuditEntry[] => auditEntries.slice(auditPrevCount);
  const appendAuditLine = (line: string): Fail | undefined => {
    let fd: number;
    try {
      fd = openSync(auditPath, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK, 0o600);
    } catch {
      return fail("write_failed");
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) return fail("not_a_file");
      if (st.uid !== uid) return fail("foreign_owner");
      if ((st.mode & 0o777) !== 0o600) return fail("wrong_mode");
      const buf = Buffer.from(line, "utf8");
      for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off, buf.length - off);
      fsyncSync(fd);
      return undefined;
    } catch {
      return fail("write_failed");
    } finally {
      try { closeSync(fd); } catch { /* never fatal */ }
    }
  };
  // [w114e39fb-b2f] write memory as it stands; a failure keeps intUnsaved set so a retry really writes
  const writeIntegrationsState = (): StoreWriteResult => {
    if (intState === undefined) return fail("missing");
    const text = JSON.stringify(intState) + "\n";
    if (Buffer.byteLength(text, "utf8") > INTEGRATIONS_MAX_BYTES) { intUnsaved = true; return fail("too_large"); }
    const w = saveText(configDir, INTEGRATIONS_FILE, INTEGRATIONS_MAX_BYTES, text, intLast);
    if (!w.ok) { intUnsaved = true; return fail(w.reason); }
    intLast = Buffer.from(text, "utf8");
    intUnsaved = false;
    intAhead = false;
    return w;
  };

  return {
    offReason(): StoreReason | undefined {
      return offOr();
    },
    unsaved(): boolean {
      return intUnsaved;
    },
    ahead(): boolean {
      return intAhead;
    },
    switchState(): { readonly on: boolean; readonly listen: AgentListen } | undefined {
      if (intState === undefined) return undefined;
      return { on: intState.on, listen: clone(intState.listen) };
    },
    switchOff(): StoreWriteResult {
      if (intState === undefined) return fail(offOr() ?? "missing");
      if (intState.on === false) return intUnsaved ? writeIntegrationsState() : { ok: true, foreignChanged: false };
      const next = clone(intState);
      next.on = false;
      intState = next;
      intCounter += 1;
      intUnsaved = true;
      intAhead = true;
      return writeIntegrationsState();
    },
    integrations(): IntegrationsView | undefined {
      if (offOr() !== undefined || intState === undefined) return undefined;
      const view = clone(intState) as IntegrationsView;
      Object.defineProperty(view, "counter", { value: intCounter, enumerable: false });
      return view;
    },
    initializeIntegrations(value: IntegrationsFile): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) {
        if (off === "missing" && intState === undefined) {
          // clean first run: allowed
        } else return fail(off);
      }
      if (intState !== undefined) return fail("exists");
      const p = parseIntegrations(value);
      if (!p.ok) return fail(p.reason);
      const text = JSON.stringify(p.value) + "\n";
      if (Buffer.byteLength(text, "utf8") > INTEGRATIONS_MAX_BYTES) return fail("too_large");
      const w = saveText(configDir, INTEGRATIONS_FILE, INTEGRATIONS_MAX_BYTES, text, undefined);
      if (!w.ok) { intUnsaved = true; return fail(w.reason); }
      intState = clone(p.value);
      intCounter += 1;
      intLast = Buffer.from(text, "utf8");
      integrationsMissing = false;
      intUnsaved = false;
      intAhead = false;
      return w;
    },
    restrictIntegrations(value: IntegrationsFile, counter: number): StoreWriteResult {
      if (intState === undefined) return fail(offOr() ?? "missing");
      if (!isSafeInt(counter) || counter !== intCounter) return fail("stale");
      const p = parseIntegrations(value);
      if (!p.ok) return fail(p.reason);
      if (isStaleIntegrations(intState, p.value)) return fail("stale");
      intState = clone(p.value);
      intCounter += 1;
      intUnsaved = true;
      intAhead = true;
      return writeIntegrationsState();
    },
    putIntegrations(value: IntegrationsFile, counter: number): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      if (intState === undefined) return fail("missing");
      if (!isSafeInt(counter) || counter !== intCounter) return fail("stale");
      const p = parseIntegrations(value);
      if (!p.ok) return fail(p.reason);
      if (isStaleIntegrations(intState, p.value)) return fail("stale");
      const text = JSON.stringify(p.value) + "\n";
      if (Buffer.byteLength(text, "utf8") > INTEGRATIONS_MAX_BYTES) return fail("too_large");
      const w = saveText(configDir, INTEGRATIONS_FILE, INTEGRATIONS_MAX_BYTES, text, intLast);
      if (!w.ok) { intUnsaved = true; return fail(w.reason); }
      intState = clone(p.value);
      intCounter += 1;
      intLast = Buffer.from(text, "utf8");
      intUnsaved = false;
      intAhead = false;
      return w;
    },
    flush(): StoreWriteResult {
      return writeIntegrationsState();
    },
    revokeIntegration(integrationId: string, at: number): StoreWriteResult {
      if (intState === undefined) return fail(offOr() ?? "missing");
      if (!isSafeInt(at)) return fail("corrupt");
      const target = intState.integrations.find((i) => i.id === integrationId);
      if (target === undefined) return fail("not_found");
      if (target.revokedAt !== null) return intUnsaved ? writeIntegrationsState() : { ok: true, foreignChanged: false };
      // memory decides: mark revoked in memory before the disk write; a failed write stays revoked
      const next = clone(intState);
      const n = next.integrations.find((i) => i.id === integrationId)!;
      n.revokedAt = at;
      n.rev += 1;
      for (const c of n.credentials) if (c.revokedAt === null) c.revokedAt = at;
      intState = next;
      intCounter += 1;
      intUnsaved = true;
      intAhead = true;
      return writeIntegrationsState();
    },
    deleteIntegration(integrationId: string, at: number): StoreWriteResult {
      if (intState === undefined) return fail(offOr() ?? "missing");
      if (!isSafeInt(at) || typeof integrationId !== "string" || !INTEGRATION_ID_RE.test(integrationId)) return fail("not_found");
      const target = intState.integrations.find((i) => i.id === integrationId);
      if (target === undefined) return fail("not_found");
      if (target.revokedAt === null && at < effectiveExpiry(target)) return fail("stale");
      const next = clone(intState);
      next.integrations = next.integrations.filter((i) => i.id !== integrationId);
      intState = next;
      intCounter += 1;
      intUnsaved = true;
      intAhead = true;
      return writeIntegrationsState();
    },
    revokeCredential(integrationId: string, lookup: string, at: number): StoreWriteResult {
      if (intState === undefined) return fail(offOr() ?? "missing");
      if (!isSafeInt(at) || !HEX16_RE.test(lookup)) return fail("corrupt");
      const target = intState.integrations.find((i) => i.id === integrationId);
      if (target === undefined) return fail("not_found");
      const cred = target.credentials.find((c) => c.lookup === lookup);
      if (cred === undefined) return fail("not_found");
      if (cred.revokedAt !== null) return intUnsaved ? writeIntegrationsState() : { ok: true, foreignChanged: false };
      const next = clone(intState);
      const n = next.integrations.find((i) => i.id === integrationId)!;
      const nc = n.credentials.find((c) => c.lookup === lookup)!;
      nc.revokedAt = at;
      // A34: revoking one token leaves the integration rev alone (approval binds that rev).
      intState = next;
      intCounter += 1;
      intUnsaved = true;
      intAhead = true;
      return writeIntegrationsState();
    },
    requests(): StoredRequestRecord[] {
      if (offOr() !== undefined) return [];
      return Array.from(reqMem.values()).map(clone);
    },
    request(id: string): StoredRequestRecord | undefined {
      if (offOr() !== undefined || !REQUEST_ID_RE.test(id)) return undefined;
      const r = reqMem.get(id);
      return r === undefined ? undefined : clone(r);
    },
    requestByKey(integration: string, sid: string, key: string): StoredRequestRecord | undefined {
      if (offOr() !== undefined || !INTEGRATION_ID_RE.test(integration) || !SESSION_ID_RE.test(sid) || !HEX64_RE.test(key)) return undefined;
      for (const r of reqMem.values()) {
        if (r.integration === integration && r.sid === sid && r.key === key) return clone(r);
      }
      return undefined;
    },
    requestContent(id: string): RequestContent | undefined {
      if (offOr() !== undefined || !REQUEST_ID_RE.test(id) || !reqMem.has(id)) return undefined;
      const expected = reqLast.get(id);
      if (expected === undefined) return undefined;
      const r = readOwnedText(join(requestsDir, `${id}.json`), REQUEST_MAX_BYTES, uid);
      if (!r.ok || sha256Hex(r.bytes) !== expected) return undefined;
      let raw: unknown;
      try { raw = JSON.parse(r.text); } catch { return undefined; }
      const p = parseRequestRecord(raw);
      if (!p.ok || p.value.id !== id || p.value.content === null) return undefined;
      return p.value.content;
    },
    credential(lookup: string): { integration: AgentIntegration; credential: AgentCredential } | undefined {
      if (offOr() !== undefined || intState === undefined || !HEX16_RE.test(lookup)) return undefined;
      for (const integration of intState.integrations) {
        const credential = integration.credentials.find((c) => c.lookup === lookup);
        if (credential !== undefined) return clone({ integration, credential });
      }
      return undefined;
    },
    createRequest(record: RequestRecord): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      const p = parseRequestRecord(record);
      if (!p.ok) return fail(p.reason);
      if (p.value.content === null) return fail("corrupt");
      const next = clone(p.value) as RequestRecord;
      if (reqMem.has(next.id)) return fail("exists");
      for (const r of reqMem.values()) {
        if (r.integration === next.integration && r.sid === next.sid && r.key === next.key) return fail("exists");
      }
      if ((tombMem.get(next.integration) ?? []).some((t) => t.sid === next.sid && t.key === next.key)) return fail("exists");
      if (reqMem.size >= maxRequests) {
        const closed = Array.from(reqMem.values())
          .filter((r) => r.phase === "closed" && r.outcome !== null && r.closedAt !== null)
          .sort((a, b) => a.closedAt! - b.closedAt! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        if (closed.length === 0) return fail("backlog-full");
        let evicted = false;
        let lastReason: StoreReason = "backlog-full";
        const fullIntegrations = new Set<string>();
        for (const c of closed) {
          if (fullIntegrations.has(c.integration)) continue; // [w114e39fb-b2h] note 1: one backlog-full per integration
          const t = doTombstone(c, clock());
          if (t.ok) { evicted = true; break; }
          lastReason = t.reason;
          if (t.reason === "backlog-full") { fullIntegrations.add(c.integration); continue; }
          if (t.reason === "write_failed") return fail(t.reason);
        }
        if (!evicted) return fail(lastReason);
      }
      const path = join(requestsDir, `${next.id}.json`);
      const text = JSON.stringify(next) + "\n";
      if (Buffer.byteLength(text, "utf8") > REQUEST_MAX_BYTES) return fail("too_large");
      const w = saveText(requestsDir, `${next.id}.json`, REQUEST_MAX_BYTES, text, undefined);
      if (!w.ok) {
        // [w114e39fb-b2f] a rename before a directory fsync error leaves our new file behind: remove it
        const onDisk = readOwnedText(path, REQUEST_MAX_BYTES, uid);
        if (onDisk.ok && onDisk.text === text) {
          try { unlinkSync(path); } catch { /* left for the next report */ }
        }
        return fail(w.reason);
      }
      const { content: _content, ...head } = next;
      reqMem.set(next.id, head);
      reqLast.set(next.id, sha256Hex(text));
      return w;
    },
    updateRequest(head: StoredRequestRecord): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      if (!plain(head)) return fail("corrupt");
      const id = (head as unknown as Plain).id;
      if (typeof id !== "string" || !REQUEST_ID_RE.test(id)) return fail("not_found");
      const cur = reqMem.get(id);
      if (cur === undefined) return fail("not_found");
      // validate the head alone with a fixed valid content placeholder; the text comes from disk below
      const candidate: Plain = { ...(head as unknown as Plain), content: DUMMY_CONTENT };
      const p = parseRequestRecord(candidate);
      if (!p.ok) return fail(p.reason);
      const parsedHead = p.value;
      if (parsedHead.rev !== cur.rev + 1) return fail("stale");
      if (parsedHead.integration !== cur.integration || parsedHead.sid !== cur.sid
        || parsedHead.key !== cur.key || parsedHead.payload !== cur.payload) return fail("stale");
      const { content: _dummy, ...headOnly } = parsedHead;
      if (cur.phase === "closed" && !closedUpdateOk(cur, headOnly)) return fail("stale");
      const path = join(requestsDir, `${id}.json`);
      const expected = reqLast.get(id);
      let content: RequestContent | null = null;
      const disk = readOwnedText(path, REQUEST_MAX_BYTES, uid);
      if (disk.ok && expected !== undefined && sha256Hex(disk.bytes) === expected) {
        let raw: unknown;
        try { raw = JSON.parse(disk.text); } catch { raw = undefined; }
        if (raw !== undefined) {
          const dp = parseRequestRecord(raw);
          if (dp.ok && dp.value.id === id && dp.value.content !== null) content = dp.value.content;
        }
      }
      // A27: never adopt text found on disk when its digest does not match; null only for held and closed
      if (content === null && parsedHead.phase !== "held" && parsedHead.phase !== "closed") return fail("corrupt");
      const next: LoadedRequestRecord = { ...headOnly, content };
      const text = JSON.stringify(next) + "\n";
      if (Buffer.byteLength(text, "utf8") > REQUEST_MAX_BYTES) return fail("too_large");
      const w = saveText(requestsDir, `${id}.json`, REQUEST_MAX_BYTES, text, expected);
      if (!w.ok) {
        // [w114e39fb-b2h] S N1: a directory fsync error can come after the rename; remember the new bytes' digest
        const onDisk = readOwnedText(path, REQUEST_MAX_BYTES, uid);
        if (onDisk.ok && onDisk.text === text) reqLast.set(id, sha256Hex(text));
        return fail(w.reason);
      }
      reqMem.set(id, headOnly);
      reqLast.set(id, sha256Hex(text));
      return w;
    },
    removeRequest(id: string): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      if (!REQUEST_ID_RE.test(id)) return fail("not_found");
      if (!reqMem.has(id)) return fail("not_found");
      try { unlinkSync(join(requestsDir, `${id}.json`)); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") return fail("write_failed");
      }
      reqMem.delete(id);
      reqLast.delete(id);
      return { ok: true, foreignChanged: false };
    },
    tombstoneRequest(id: string, now?: number): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      if (!REQUEST_ID_RE.test(id)) return fail("not_found");
      const rec = reqMem.get(id);
      if (rec === undefined) return fail("not_found");
      if (rec.phase !== "closed" || rec.outcome === null || rec.closedAt === null || !isTerminalRequestState(rec.outcome)) return fail("corrupt");
      const at = now ?? clock();
      if (!isSafeInt(at)) return fail("corrupt");
      return doTombstone(rec, at);
    },
    tombstone(integration: string, sid: string, key: string, now?: number): Tombstone | undefined {
      if (offOr() !== undefined || !INTEGRATION_ID_RE.test(integration) || !SESSION_ID_RE.test(sid) || !HEX64_RE.test(key)) return undefined;
      const list = tombMem.get(integration);
      if (list === undefined) return undefined;
      const n = now ?? clock();
      if (!isSafeInt(n)) return undefined;
      const hit = [...list].reverse().find((t) => t.sid === sid && t.key === key && n - t.at < TOMBSTONE_RETENTION_MS);
      if (hit === undefined) return undefined;
      // design 2.4: if a record and a tombstone for the same request both exist after a crash, the record wins
      const live = reqMem.get(hit.request);
      if (live !== undefined && live.integration === integration && live.sid === sid && live.key === hit.key) return undefined;
      return clone(hit);
    },
    tombstones(integration: string): Tombstone[] {
      if (offOr() !== undefined || !INTEGRATION_ID_RE.test(integration)) return [];
      return (tombMem.get(integration) ?? []).map(clone);
    },
    deleteTombstones(integration: string): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      if (!INTEGRATION_ID_RE.test(integration)) return fail("corrupt");
      const held = tombMem.has(integration) || tombLast.has(integration);
      if (!held) return { ok: true, foreignChanged: false };
      const file = `${integration}.jsonl`;
      const foreign = diskChanged(tombLast.get(integration), join(tombsDir, file), maxTombBytes);
      try { unlinkSync(join(tombsDir, file)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") return fail("write_failed"); }
      tombMem.delete(integration);
      tombLast.delete(integration);
      return { ok: true, foreignChanged: foreign };
    },
    maintain(now?: number): StoreMaintainResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      const n = now ?? clock();
      if (!isSafeInt(n)) return fail("corrupt");
      let tombstoned = 0;
      let tombstonesPruned = 0;
      let auditDropped = 0;
      let firstFail: StoreReason | undefined;
      const note = (reason: StoreReason): void => { if (firstFail === undefined) firstFail = reason; };

      // prune expired tombstones first, so a full file can make room for new tombstones
      for (const [integration, list] of Array.from(tombMem.entries())) {
        const keep = list.filter((t) => n - t.at < TOMBSTONE_RETENTION_MS);
        const dropped = list.length - keep.length;
        if (dropped === 0) continue;
        const file = `${integration}.jsonl`;
        const text = keep.map((t) => JSON.stringify(t) + "\n").join("");
        const w = saveText(tombsDir, file, maxTombBytes, text, tombLast.get(integration));
        if (!w.ok) { note(w.reason); continue; }
        tombLast.set(integration, Buffer.from(text, "utf8"));
        if (keep.length === 0) tombMem.delete(integration);
        else tombMem.set(integration, keep);
        tombstonesPruned += dropped;
      }

      // prune each audit file by itself and only when its entries changed
      const curEntries = auditCurEntries();
      const keepPrev = auditEntries.slice(0, auditPrevCount).filter((e) => n - e.at < AUDIT_RETENTION_MS);
      const keepCur = curEntries.filter((e) => n - e.at < AUDIT_RETENTION_MS);
      const droppedPrev = auditPrevCount - keepPrev.length;
      const droppedCur = curEntries.length - keepCur.length;
      if (droppedPrev > 0) {
        const text = renderAudit(keepPrev);
        if (auditStampChanged(auditPrevStamp, auditPrevPath)) logEvent("agent_store_foreign_change", { file: AUDIT_PREV_FILE });
        const w = writeText(apiDir, AUDIT_PREV_FILE, text);
        if (!w.ok) note(w.reason);
        else {
          auditEntries = [...keepPrev, ...curEntries];
          auditPrevCount = keepPrev.length;
          auditPrevStamp = auditFileStamp(auditPrevPath);
          auditDropped += droppedPrev;
        }
      }
      if (droppedCur > 0) {
        const text = renderAudit(keepCur);
        if (auditStampChanged(auditCurStamp, auditPath)) logEvent("agent_store_foreign_change", { file: AUDIT_FILE });
        const w = writeText(apiDir, AUDIT_FILE, text);
        if (!w.ok) note(w.reason);
        else {
          auditEntries = [...auditEntries.slice(0, auditPrevCount), ...keepCur];
          auditCurStamp = auditFileStamp(auditPath);
          auditCurTorn = false;
          auditDropped += droppedCur;
        }
      }

      const closed = Array.from(reqMem.values())
        .filter((r) => r.phase === "closed" && r.outcome !== null && r.closedAt !== null && n - r.closedAt >= CLOSED_REQUEST_RETENTION_MS)
        .sort((a, b) => a.closedAt! - b.closedAt! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const r of closed) {
        const t = doTombstone(r, n);
        if (!t.ok) { note(t.reason); continue; }
        tombstoned += 1;
      }
      if (firstFail !== undefined) return fail(firstFail);
      return { ok: true, tombstoned, tombstonesPruned, auditDropped };
    },
    appendAudit(input: AgentAuditInput, now?: number): StoreWriteResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      const p = parseAuditInput(input);
      if (!p.ok) return fail(p.reason);
      const at = now ?? (typeof input.at === "number" ? input.at : clock());
      if (!isSafeInt(at)) return fail("corrupt");
      const entry: AgentAuditEntry = { at, event: p.value.event, correlationId: p.value.correlationId, fields: p.value.fields };
      const line = JSON.stringify(entry) + "\n";
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (lineBytes > maxAuditBytes) return fail("too_large");
      const curEntries = auditCurEntries();
      const curForeign = auditStampChanged(auditCurStamp, auditPath);
      const rotate = curEntries.length > 0 && (auditCurStamp?.size ?? 0) + lineBytes > maxAuditBytes;
      if (rotate) {
        const prevForeign = auditStampChanged(auditPrevStamp, auditPrevPath);
        if (prevForeign) logEvent("agent_store_foreign_change", { file: AUDIT_PREV_FILE });
        if (curForeign) logEvent("agent_store_foreign_change", { file: AUDIT_FILE });
        const curText = renderAudit(curEntries);
        const w1 = writeText(apiDir, AUDIT_PREV_FILE, curText);
        if (!w1.ok) return fail(w1.reason);
        const w2 = writeText(apiDir, AUDIT_FILE, line);
        if (!w2.ok) return fail(w2.reason);
        auditEntries = [...curEntries, entry];
        auditPrevCount = curEntries.length;
        auditPrevStamp = auditFileStamp(auditPrevPath);
        auditCurStamp = auditFileStamp(auditPath);
        auditCurTorn = false;
        return { ok: true, foreignChanged: prevForeign || curForeign };
      }
      if (curForeign || auditCurTorn) {
        if (curForeign) logEvent("agent_store_foreign_change", { file: AUDIT_FILE });
        const text = renderAudit(curEntries) + line;
        const w = writeText(apiDir, AUDIT_FILE, text);
        if (!w.ok) return fail(w.reason);
        auditEntries.push(entry);
        auditCurStamp = auditFileStamp(auditPath);
        auditCurTorn = false;
        return { ok: true, foreignChanged: curForeign };
      }
      const prep = prepareApi();
      if (prep !== undefined) return fail(prep.reason);
      const a = appendAuditLine(line);
      if (a !== undefined) return fail(a.reason);
      auditEntries.push(entry);
      auditCurStamp = auditFileStamp(auditPath);
      return { ok: true, foreignChanged: false };
    },
    readAudit(now?: number): AgentAuditEntry[] {
      if (offOr() !== undefined) return [];
      const n = now ?? clock();
      if (!isSafeInt(n)) return [];
      return auditEntries.filter((e) => n - e.at < AUDIT_RETENTION_MS).map(clone);
    },
    lastUse(): LastUseEntry[] {
      if (offOr() !== undefined) return [];
      return uses.map(clone);
    },
    recordUse(lookup: string, peer: LastUsePeer, now?: number): StoreUseResult {
      const off = offOr();
      if (off !== undefined) return fail(off);
      if (!HEX16_RE.test(lookup) || !PEERS.has(peer)) return fail("corrupt");
      const n = now ?? clock();
      if (!isSafeInt(n)) return fail("corrupt");
      const hit = uses.find((u) => u.lookup === lookup);
      if (hit !== undefined) { hit.at = n; hit.peer = peer; }
      else uses.push({ lookup, at: n, peer });
      if (uses.length > LAST_USE_MAX_ENTRIES) {
        uses.sort((a, b) => a.at - b.at);
        uses.splice(0, uses.length - LAST_USE_MAX_ENTRIES);
      }
      const due = useWriteAt === undefined || n - useWriteAt >= LAST_USE_WRITE_INTERVAL_MS;
      if (!due) return { ok: true, wrote: false };
      let text = JSON.stringify({ v: 1, uses }) + "\n";
      while (Buffer.byteLength(text, "utf8") > LAST_USE_MAX_BYTES && uses.length > 0) {
        uses.sort((a, b) => a.at - b.at);
        uses.shift();
        text = JSON.stringify({ v: 1, uses }) + "\n";
      }
      if (Buffer.byteLength(text, "utf8") > LAST_USE_MAX_BYTES) return fail("too_large");
      useWriteAt = n; // [w114e39fb-b2h] note 2: one write attempt per interval even when it fails
      const w = saveText(apiDir, LAST_USE_FILE, LAST_USE_MAX_BYTES, text, usesLast);
      if (!w.ok) return fail(w.reason);
      usesLast = Buffer.from(text, "utf8");
      return { ok: true, wrote: true };
    },
  };

  function doTombstone(rec: StoredRequestRecord, at: number): StoreWriteResult {
    if (rec.phase !== "closed" || rec.outcome === null || rec.closedAt === null || !isTerminalRequestState(rec.outcome)) return fail("corrupt");
    const state = rec.outcome;
    const integration = rec.integration;
    const file = `${integration}.jsonl`;
    const previous = (tombMem.get(integration) ?? []).filter((t) => t.request !== rec.id);
    const previousText = renderTombstones(previous);
    const line = JSON.stringify({ sid: rec.sid, key: rec.key, payload: rec.payload, request: rec.id, state, at }) + "\n";
    if (Buffer.byteLength(previousText + line, "utf8") > maxTombBytes) return fail("backlog-full");
    const text = previousText + line;
    const w = saveText(tombsDir, file, maxTombBytes, text, tombLast.get(integration));
    if (!w.ok) return fail(w.reason);
    const t: Tombstone = { sid: rec.sid, key: rec.key, payload: rec.payload, request: rec.id, state, at };
    tombMem.set(integration, [...previous, t]);
    tombLast.set(integration, Buffer.from(text, "utf8"));
    try {
      unlinkSync(join(requestsDir, `${rec.id}.json`));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return fail("write_failed");
    }
    reqMem.delete(rec.id);
    reqLast.delete(rec.id);
    return w;
  }
}

/** [w114e39fb-b12] Last use over `/mcp`, kept apart from the REST tokens: an OAuth sign-in has no token id. */
export const remoteUseKey = (integration: string): string => createHash("sha256").update(`mcp:${integration}`).digest("hex").slice(0, 16);
