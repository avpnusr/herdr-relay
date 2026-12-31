// w114e39fb-b8a: the owner's side of the agent API (design 8, 11; A3, A33, A34).
// Everything is injected: the real store in a temp dir and fakes for approval, switch, release, sessions and facts.
// Every outgoing message is sent through the contract's own server parser; no token or login token is logged.
import { randomBytes, randomUUID } from "node:crypto";
import {
  AGENTS_AUDIT_FIELD_KEYS, AGENTS_AUDIT_MAX, AGENTS_CHANGE_MAX_BYTES, AGENTS_FILES_MAX, AGENTS_GRANTS_MAX,
  AGENTS_INTEGRATIONS_MAX, AGENTS_NOTES, AGENTS_PAUSED, AGENTS_PROXY_WHY, AGENTS_RELEASES_MAX, AGENTS_REQUESTS_MAX,
  AGENTS_RESULT_CODES, AGENTS_REVIEWERS_MAX, AGENTS_SESSIONS_MAX, carriesToken, parseAgentsChangeAnswer,
  parseAgentsChangeBody, parseAgentsServerMsg,
  type AgentsAction, type AgentsAuditFieldKey, type AgentsAuditRow, type AgentsChange, type AgentsChangeAnswer, type AgentsChangeReason,
  type AgentsClientMsg, type AgentsContent, type AgentsGrant, type AgentsIntegration, type AgentsListen, type AgentsNote,
  type AgentsPaused, type AgentsProxy, type AgentsReleasable, type AgentsReleaseRef, type AgentsReleased,
  type AgentsRequestMsg, type AgentsRequestRow, type AgentsResultCode, type AgentsResultMsg, type AgentsServerMsg,
  type AgentsStateMsg,
} from "../../shared/agentui.ts";
import {
  AGENT_API_SCOPES, ARTIFACT_ID_RE, CANCELLATION_EFFECTS, CANCELLATION_STOPPED, INTEGRATION_ID_RE, MEDIA_TYPE_RE,
  NEW_REQUESTS_DAY_ALL, NEW_REQUESTS_DAY_CLIENT, OPEN_REQUESTS_ALL, OPEN_REQUESTS_CLIENT, PRIORITIES, REQUEST_ID_RE,
  REQUIRED_ACTIONS, SESSION_ID_RE, checkAssignmentText, type AgentScope, type RequestState,
} from "../../shared/agentapi.ts";
import { DELIVER_SHA_RE, ROLE_RE, isDeliverName, isTitle } from "../../shared/queueassign.ts";
import { WORK_ASSIGN_ID_RE } from "../../shared/work.ts";
import { isSessionName } from "../ids.ts";
import { approvalRequestDigest, type AgentApproval, type ApprovalOwner } from "./approval.ts";
import { continuityNow, dirIdentity, newAgentSession, type EndStore, type StatDir } from "./identity.ts";
import type { CliSession } from "../herdr/cli.ts";
import { decide, type PolicyAction } from "./policy.ts";
import type { OwnerRemote } from "./remote.ts";
import { issueToken, TOKEN_DAY_MS, TOKEN_TTL_DEFAULT_DAYS, TOKEN_TTL_MAX_DAYS } from "./tokens.ts";
import { activeReleases, cleanWork, requiredActionOf, stateOf, updatedAtOf, type RequestWorkFacts } from "./views.ts";
import {
  CREDENTIALS_MAX_PER_INTEGRATION, GRANTS_MAX_PER_INTEGRATION, INTEGRATIONS_MAX, SESSIONS_MAX,
  type AgentCredential, type AgentIntegration, type AgentSession, type AgentStore, type AuditValue,
  type AgentGrant, type IntegrationsFile, type IntegrationsView, type RequestContent, type StoredRequestRecord,
  type StoreReason,
  remoteUseKey,
} from "./store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX8_RE = /^[0-9a-f]{8}$/;
const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const CORR_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const RESULT_CODES = new Set<string>(AGENTS_RESULT_CODES);
const CHANGE_REASONS = new Set<string>([
  "bad_request", "bad_token", "rate_limited", "changed", "not_found", "limit", "not_ready", "off", "paused",
  "port_in_use", "proxy_refused", "no_public_name", "files", "write_failed", "failed",
]);
const ACTION_ORDER: readonly AgentsAction[] = ["approve", "reject", "running", "again", "close", "stop", "release"];
const NOTE_BY_REASON: Readonly<Record<string, AgentsNote>> = {
  switched_off: "switched_off",
  login_changed: "login_changed",
  queue_full: "queue_full",
  waited: "waited",
  session_ended: "session_ended",
  not_started: "not_started",
  relay_stopped: "relay_stopped",
  integration_revoked: "access_ended",
  integration_expired: "access_ended",
  grant_removed: "access_ended",
  access_changed: "access_ended",
};

export interface OwnerGrantableSession {
  readonly name: string;
  readonly ready: boolean;
  readonly projectDir: string;
  readonly herdrDir: string;
}
export type OwnerSwitchResult = { readonly ok: true } | { readonly ok: false; readonly reason: AgentsChangeReason };
export interface OwnerSwitchPause { readonly paused?: AgentsPaused; readonly notice?: "foreign_change" }
export interface OwnerSwitch {
  /** Load the store under the port lock when the start loaded none; undefined = loaded (or nothing to load). */
  load?(port?: number): Promise<"port_in_use" | "files" | undefined>;
  /** Turn on per A26: bind the port, load the store, approval.dropUnsent("all") (refuse if failed > 0), write on:true. */
  on(loginFp: string): OwnerSwitchResult | Promise<OwnerSwitchResult>;
  /** Turn off: stop the listener and write on:false. Unsent entries are dropped by the caller right after. */
  off(): OwnerSwitchResult | Promise<OwnerSwitchResult>;
  paused(): OwnerSwitchPause | AgentsPaused | undefined;
  restartListener(listen: AgentsListen): OwnerSwitchResult | Promise<OwnerSwitchResult>;
}
export interface OwnerReleaseAddInput {
  readonly owner: ApprovalOwner;
  readonly requestId: string;
  readonly rev: number;
  readonly files: readonly AgentsReleaseRef[];
}
export interface OwnerReleaseWithdrawInput {
  readonly owner: ApprovalOwner;
  readonly requestId: string;
  readonly artifactId: string;
}
export type OwnerReleaseAnswer = { readonly ok: true } | { readonly ok: false; readonly code: string };
export interface OwnerReleaser {
  add?(input: OwnerReleaseAddInput): OwnerReleaseAnswer | Promise<OwnerReleaseAnswer>;
  withdraw?(input: OwnerReleaseWithdrawInput): OwnerReleaseAnswer | Promise<OwnerReleaseAnswer>;
  files?(input: { readonly record: StoredRequestRecord; readonly session: AgentSession | undefined }): readonly AgentsReleasable[] | undefined;
}
export interface OwnerApiDeps {
  /** [w114e39fb-b8af] getter: turning the API on loads a new store (A26). */
  readonly store: () => AgentStore;
  readonly approval: AgentApproval;
  readonly now: () => number;
  /** 64 hex current login-token hash fingerprint, compared with integrations.json loginFp. */
  readonly loginFp: () => string | undefined;
  /** Checks a login token with the hash kept in memory (scrypt); its limiter lives here. */
  readonly verifyLoginToken: (token: string) => boolean | Promise<boolean>;
  readonly sessions: () => readonly OwnerGrantableSession[];
  /** Optional continuity sources: host home and host's own session list (b8af finding 13). */
  readonly home?: string;
  readonly listed?: () => readonly CliSession[];
  readonly proxy?: () => AgentsProxy;
  readonly switch: OwnerSwitch;
  /** [w114e39fb-m2] remote access (`/mcp` and sign-in); absent = it cannot be turned on. */
  readonly remote?: OwnerRemote;
  readonly release?: OwnerReleaser;
  /** release.ts `releasable`. */
  readonly releasable?: (record: StoredRequestRecord) => boolean;
  readonly work?: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined;
  readonly reviewers?: (session: AgentSession) => readonly { key: string; name: string; role: string }[] | undefined;
  readonly stat?: StatDir;
  readonly uid?: number;
  readonly log?: (event: string, fields: Readonly<Record<string, string | number | boolean>>) => void;
  readonly newCorrelation?: () => string;
  readonly newIntegrationId?: () => string;
}
export interface OwnerApi {
  state(): AgentsStateMsg;
  message(msg: AgentsClientMsg, login?: string): Promise<AgentsServerMsg>;
  change(body: unknown, login?: string): Promise<AgentsChangeAnswer>;
}

interface ParsedFile { readonly ints?: IntegrationsView; readonly off?: StoreReason; readonly hard?: boolean; readonly switch?: { readonly on: boolean; readonly listen: AgentsListen } }

const isSafeInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isPosInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
const validLabel = (s: unknown): s is string =>
  typeof s === "string" && s.length >= 1 && s.length <= 80 && !UNSAFE_RE.test(s) && !s.includes("hrat_");
const validNote = (s: unknown): s is AgentsNote => typeof s === "string" && (AGENTS_NOTES as readonly string[]).includes(s);

function currentCredential(i: AgentIntegration): AgentCredential {
  let best = i.credentials[0]!;
  for (const c of i.credentials) if (c.createdAt >= best.createdAt) best = c;
  return best;
}
const shownExpiry = (i: AgentIntegration): number => Math.min(i.expiresAt, currentCredential(i).expiresAt);
function activeScopes(scopes: readonly string[]): AgentScope[] {
  const out: AgentScope[] = [];
  for (const s of scopes) if ((AGENT_API_SCOPES as readonly string[]).includes(s) && !out.includes(s as AgentScope)) out.push(s as AgentScope);
  return out;
}
function validContent(c: RequestContent | undefined): c is RequestContent {
  if (c === undefined || c === null || typeof c !== "object") return false;
  if (!isTitle(c.title) || carriesToken(c.title) || typeof c.brief !== "string" || typeof c.expectedOutcome !== "string") return false;
  if (!(PRIORITIES as readonly string[]).includes(c.priority) || typeof c.review !== "boolean") return false;
  if (c.brief.length > 64000 || c.expectedOutcome.length > 64000) return false;
  if ([c.title, c.brief, c.expectedOutcome].some(carriesToken)) return false;
  const check = checkAssignmentText({ title: c.title, brief: c.brief, expectedOutcome: c.expectedOutcome || undefined });
  return check.ok && check.value.brief === c.brief && check.value.expectedOutcome === c.expectedOutcome;
}
function validCancel(rec: StoredRequestRecord): AgentsRequestMsg["cancel"] | undefined {
  const c = rec.cancel;
  if (c === null || (c.by !== "owner" && c.by !== "client") || !isSafeInt(c.at)) return undefined;
  const out: NonNullable<AgentsRequestMsg["cancel"]> = { at: c.at, by: c.by };
  if (typeof c.effect === "string" && (CANCELLATION_EFFECTS as readonly string[]).includes(c.effect)) {
    out.effect = c.effect as NonNullable<AgentsRequestMsg["cancel"]>["effect"];
  }
  if (typeof c.stopped === "string" && (CANCELLATION_STOPPED as readonly string[]).includes(c.stopped)) {
    out.stopped = c.stopped as NonNullable<AgentsRequestMsg["cancel"]>["stopped"];
  }
  return out;
}
function validApproval(rec: StoredRequestRecord): AgentsRequestMsg["approval"] | undefined {
  const a = rec.approval;
  if (a === null || !isSafeInt(a.at) || typeof a.closeApproval !== "boolean") return undefined;
  const out: NonNullable<AgentsRequestMsg["approval"]> = { at: a.at, closeApproval: a.closeApproval };
  if (typeof a.reviewer === "string" && ROLE_RE.test(a.reviewer)) out.reviewer = a.reviewer;
  return out;
}

export function createOwnerApi(d: OwnerApiDeps): OwnerApi {
  const st = (): AgentStore => d.store();
  const loginHits = new Map<string, { count: number; start: number }>();
  const LOGIN_WINDOW_MS = 10 * 60_000;
  const LOGIN_MAX = 5;
  /** [w114e39fb-b8af] per-browser fixed window; a correct token clears its own count. */
  function loginAllow(key: string, now: number): boolean {
    let e = loginHits.get(key);
    if (e !== undefined && now - e.start >= LOGIN_WINDOW_MS) e = undefined;
    if (e === undefined) {
      if (loginHits.size >= 10_000) {
        for (const [k, v] of loginHits) if (now - v.start >= LOGIN_WINDOW_MS) loginHits.delete(k);
        if (loginHits.size >= 10_000) return false;
      }
      e = { count: 0, start: now };
      loginHits.set(key, e);
    }
    e.count++;
    return e.count <= LOGIN_MAX;
  }
  let switchChain: Promise<unknown> = Promise.resolve();
  /** [w114e39fb-b8af] on, off, listen and continue run one at a time, reading the file inside the turn. */
  function serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = switchChain.then(fn, () => fn());
    switchChain = run.then(() => undefined, () => undefined);
    return run;
  }

  function clockNow(): number | undefined {
    try { const t = d.now(); return isSafeInt(t) ? t : undefined; } catch { return undefined; }
  }
  function logEvent(event: string, fields: Readonly<Record<string, string | number | boolean>>): void {
    try { d.log?.(event, fields); } catch { /* logging never breaks an answer */ }
  }
  function correlation(): string {
    try {
      const c = d.newCorrelation !== undefined ? d.newCorrelation() : randomUUID();
      if (typeof c === "string" && CORR_RE.test(c) && !carriesToken(c)) return c;
    } catch { /* fall through */ }
    return randomUUID();
  }
  function audit(event: string, fields: Record<string, string | number | boolean>, at: number): void {
    try { st().appendAudit({ at, event, correlationId: correlation(), fields }); } catch { /* audit never breaks an answer */ }
  }
  function flush(): void {
    try { const s = st(); if (s.unsaved()) s.flush(); } catch { /* owed write retries later */ }
  }
  function loginFpNow(): string | undefined {
    try { const fp = d.loginFp(); return typeof fp === "string" && HEX64_RE.test(fp) ? fp : undefined; } catch { return undefined; }
  }
  function callerLogin(login: unknown): string | undefined {
    return typeof login === "string" && HEX8_RE.test(login) ? login : undefined;
  }
  function ownerCaller(login: unknown, fresh: boolean): ApprovalOwner | undefined {
    const l = callerLogin(login);
    return l === undefined ? undefined : { kind: "owner", login: l, fresh };
  }
  function parseFile(): ParsedFile {
    let off: StoreReason | undefined;
    try { off = st().offReason(); } catch { off = "unreadable"; }
    if (off !== undefined && off !== "missing") {
      let sw: { on: boolean; listen: AgentsListen } | undefined;
      try { sw = st().switchState(); } catch { sw = undefined; }
      return { off, hard: true, ...(sw !== undefined ? { switch: { on: sw.on, listen: { ...sw.listen, proxies: [...sw.listen.proxies] } } } : {}) };
    }
    let ints: IntegrationsView | undefined;
    try { ints = st().integrations(); } catch { ints = undefined; }
    if (ints === undefined) return { off: off ?? "missing" };
    return { ints };
  }
  function choiceReady(name: string): boolean {
    try {
      const raw = d.sessions();
      if (!Array.isArray(raw)) return false;
      for (const s of raw) {
        if (typeof s === "object" && s !== null && s.name === name) return s.ready === true;
      }
    } catch { /* unavailable facts count as not ready */ }
    return false;
  }
  function sessionsNow(): readonly { name: string; ready: boolean }[] {
    let raw: readonly OwnerGrantableSession[] = [];
    try { raw = d.sessions(); } catch { raw = []; }
    if (!Array.isArray(raw)) raw = [];
    const out: { name: string; ready: boolean }[] = [];
    const seen = new Set<string>();
    for (const s of raw) {
      if (typeof s !== "object" || s === null || !isSessionName(s.name) || seen.has(s.name)) continue;
      seen.add(s.name);
      out.push({ name: s.name, ready: s.ready === true });
      if (out.length >= AGENTS_SESSIONS_MAX) break;
    }
    return out;
  }
  /** false = the finished request has nothing to release. Asked only when it matters: it walks the history. */
  const releasableOf = (record: StoredRequestRecord, state: string, active: number): boolean => {
    if (state !== "completed" || active > 0) return true;
    try { return d.releasable?.(record) ?? true; } catch { return true; }
  };
  function releaseFiles(record: StoredRequestRecord, session: AgentSession | undefined): { files: AgentsReleasable[]; more: boolean } {
    let raw: readonly AgentsReleasable[] | undefined;
    try { raw = d.release?.files?.({ record, session }); } catch { raw = undefined; }
    // unknown (history unreadable) must not look like "no files": the page then says not everything is listed
    if (!Array.isArray(raw)) return { files: [], more: raw === undefined && d.release?.files !== undefined };
    const out: AgentsReleasable[] = [];
    const seen = new Set<string>();
    let dropped = false;
    for (const f of raw) {
      if (typeof f !== "object" || f === null) { dropped = true; continue; }
      const ok = typeof f.assignment === "string" && WORK_ASSIGN_ID_RE.test(f.assignment) && isPosInt(f.version)
        && isSafeInt(f.index) && typeof f.hash === "string" && DELIVER_SHA_RE.test(f.hash)
        && isDeliverName(f.name) && !carriesToken(f.name) && isSafeInt(f.size);
      const key = `${f.assignment}/${f.version}/${f.index}`;
      if (!ok || seen.has(key)) { dropped = true; continue; }
      seen.add(key);
      out.push({ assignment: f.assignment, version: f.version, index: f.index, hash: f.hash, name: f.name, size: f.size });
    }
    out.sort((a, b) => b.version - a.version); // newest version first (parser also keeps this order)
    if (out.length > AGENTS_FILES_MAX) { out.length = AGENTS_FILES_MAX; dropped = true; }
    return { files: out, more: dropped };
  }
  function releaseView(record: StoredRequestRecord): { releases: AgentsReleased[]; more: boolean } {
    const out: AgentsReleased[] = [];
    let dropped = false;
    for (const r of record.releases) {
      const ok = typeof r.artifactId === "string" && ARTIFACT_ID_RE.test(r.artifactId)
        && typeof r.assignment === "string" && WORK_ASSIGN_ID_RE.test(r.assignment)
        && isPosInt(r.version) && isSafeInt(r.index) && isDeliverName(r.name) && !carriesToken(r.name)
        && isSafeInt(r.size) && typeof r.mediaType === "string" && r.mediaType.length <= 100
        && MEDIA_TYPE_RE.test(r.mediaType) && !r.mediaType.includes("hrat_") && isSafeInt(r.releasedAt)
        && (r.withdrawnAt === undefined || isSafeInt(r.withdrawnAt));
      if (!ok) { dropped = true; continue; }
      const row: AgentsReleased = {
        artifactId: r.artifactId, assignment: r.assignment, version: r.version, index: r.index, name: r.name,
        size: r.size, mediaType: r.mediaType, hash: r.sha256, releasedAt: r.releasedAt,
        ...(r.withdrawnAt !== undefined ? { withdrawnAt: r.withdrawnAt } : {}),
      };
      out.push(row);
    }
    if (out.length > AGENTS_RELEASES_MAX) { out.length = AGENTS_RELEASES_MAX; dropped = true; }
    return { releases: out, more: dropped };
  }
  function reviewersFor(session: AgentSession): { key: string; name: string; role: string }[] {
    let raw: readonly { key: string; name: string; role: string }[] | undefined;
    try { raw = d.reviewers?.(session); } catch { raw = undefined; }
    if (!Array.isArray(raw)) return [];
    const out: { key: string; name: string; role: string }[] = [];
    const seen = new Set<string>();
    const clean = (v: unknown): v is string =>
      typeof v === "string" && v.length >= 1 && v.length <= 40 && !UNSAFE_RE.test(v) && !v.includes("hrat_");
    for (const r of raw) {
      if (typeof r !== "object" || r === null || !clean(r.name) || !clean(r.role)) continue;
      if (typeof r.key !== "string" || !ROLE_RE.test(r.key) || seen.has(r.key)) continue;
      seen.add(r.key);
      out.push({ key: r.key, name: r.name, role: r.role });
      if (out.length >= AGENTS_REVIEWERS_MAX) break;
    }
    return out;
  }
  function workFor(session: AgentSession | undefined, rec: StoredRequestRecord): RequestWorkFacts | undefined {
    const assignment = rec.approval?.assignment;
    if (assignment === undefined || session === undefined || d.work === undefined) return {};
    try {
      const raw = d.work(session, assignment);
      return raw === undefined || raw === null ? undefined : cleanWork(raw);
    } catch { return undefined; }
  }
  function labelFor(ints: IntegrationsView | undefined, id: string): string | undefined {
    const label = ints?.integrations.find((i) => i.id === id)?.label;
    return validLabel(label) ? label : undefined;
  }
  const NOTE_EVENTS = new Set(["dispatch_refused", "request_expired", "request_closed", "request_held"]);
  function latestReasons(entries: readonly { event?: string; fields: Record<string, AuditValue> }[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const e of entries) {
      if (typeof e.event !== "string" || !NOTE_EVENTS.has(e.event)) continue;
      const rid = e.fields.request;
      const reason = e.fields.reason;
      if (typeof rid === "string" && typeof reason === "string") out.set(rid, reason);
    }
    return out;
  }
  function readAuditOnce(at: number): ReturnType<AgentStore["readAudit"]> {
    try { return st().readAudit(at); } catch { return []; }
  }
  function noteFor(rec: StoredRequestRecord, state: RequestState, reason: string | undefined): AgentsNote | undefined {
    if (reason === undefined) return undefined;
    const note = NOTE_BY_REASON[reason];
    if (note === undefined || !validNote(note)) return undefined;
    if (state === "pending_approval") {
      return note === "queue_full" || note === "waited" || note === "relay_stopped" || note === "switched_off" || note === "login_changed" ? note : undefined;
    }
    if (state === "needs_inspection" || state === "cancelled" || state === "expired" || state === "failed") return note;
    return undefined;
  }
  const AUDIT_ID_RE: Partial<Record<AgentsAuditFieldKey, RegExp>> = {
    integration: INTEGRATION_ID_RE, session: SESSION_ID_RE, request: REQUEST_ID_RE,
    assignment: WORK_ASSIGN_ID_RE, artifact: ARTIFACT_ID_RE, credential: /^[0-9a-f]{16}$/,
  };
  const AUDIT_WORD_RE = /^[a-z][a-z0-9_-]{0,31}$/;
  const AUDIT_ACTION_RE = /^[a-z][A-Za-z0-9_-]{0,31}$/;
  function auditFieldOk(k: AgentsAuditFieldKey, v: string | number): boolean {
    if (k === "version") return isPosInt(v);
    if (typeof v !== "string") return false;
    const pattern = AUDIT_ID_RE[k];
    if (pattern !== undefined) return pattern.test(v);
    if (k === "action") return AUDIT_ACTION_RE.test(v);
    return AUDIT_WORD_RE.test(v);
  }
  function auditView(at: number, raw: ReturnType<AgentStore["readAudit"]>): AgentsAuditRow[] {
    const out: AgentsAuditRow[] = [];
    for (let i = raw.length - 1; i >= 0 && out.length < AGENTS_AUDIT_MAX; i--) {
      const e = raw[i]!;
      if (!isSafeInt(e.at) || !/^[a-z][a-z0-9_]{0,63}$/.test(e.event)
        || !CORR_RE.test(e.correlationId) || carriesToken(e.correlationId)) continue;
      const fields: Partial<Record<AgentsAuditFieldKey, string | number>> = {};
      let ok = true;
      for (const k of AGENTS_AUDIT_FIELD_KEYS) {
        if (!Object.hasOwn(e.fields, k)) continue;
        const v = e.fields[k];
        if ((typeof v !== "string" && typeof v !== "number") || !auditFieldOk(k, v)) { ok = false; break; }
        fields[k] = v;
      }
      if (ok) out.push({ at: e.at, event: e.event, correlationId: e.correlationId, fields });
    }
    return out;
  }
  function buildState(): AgentsStateMsg {
    const now = clockNow() ?? 0;
    const pf = parseFile();
    const ints = pf.ints;
    const off = pf.off;
    const reqs: StoredRequestRecord[] = (() => { try { return pf.hard ? [] : st().requests(); } catch { return []; } })();
    const auditEntries = readAuditOnce(now);
    const latest = latestReasons(auditEntries);
    const sessionOf = (sid: string): AgentSession | undefined => ints?.sessions.find((s) => s.sid === sid);
    const rowOf = (rec: StoredRequestRecord): AgentsRequestRow | undefined => {
      const stored = sessionOf(rec.sid);
      if (stored === undefined || !isSessionName(stored.name)) return undefined;
      const work = workFor(stored, rec);
      const unread = work === undefined;
      const state = unread
        ? (rec.phase === "pending" ? "pending_approval"
          : rec.phase === "closed"
            ? (rec.outcome === "completed" ? "completed" : rec.outcome === "cancelled" ? "cancelled" : rec.outcome === "rejected" ? "rejected" : rec.outcome === "expired" ? "expired" : rec.outcome === "failed" ? "failed" : "needs_inspection")
            : rec.phase === "approved" || rec.phase === "dispatching" ? "queued" : "needs_inspection")
        : stateOf(rec, work);
      const active = activeReleases(rec).length;
      const requiredAction = unread
        ? (state === "pending_approval" ? "owner_approval" : state === "needs_inspection" ? "owner_attention" : null)
        : requiredActionOf(state, work, active > 0, releasableOf(rec, state, active));
      const updatedAt = updatedAtOf(rec, work ?? {});
      const expiresAt = rec.phase === "pending" || state === "pending_approval" || state === "queued" ? rec.expiresAt : null;
      let content: RequestContent | undefined;
      try { content = st().requestContent(rec.id); } catch { content = undefined; }
      const title = content !== undefined && isTitle(content.title) && !carriesToken(content.title) ? content.title : undefined;
      const label = labelFor(ints, rec.integration);
      const assignment = rec.approval?.assignment;
      const note = noteFor(rec, state, latest.get(rec.id));
      const row: AgentsRequestRow = {
        id: rec.id, rev: rec.rev, integration: rec.integration,
        ...(label !== undefined ? { label } : {}),
        sid: rec.sid, session: stored.name,
        ...(title !== undefined ? { title } : {}),
        state, createdAt: rec.createdAt, updatedAt,
        expiresAt: expiresAt !== null && isSafeInt(expiresAt) ? expiresAt : null,
        requiredAction,
        ...(assignment !== undefined && WORK_ASSIGN_ID_RE.test(assignment) ? { assignment } : {}),
        ...(rec.delivery === "typed" || rec.delivery === "unconfirmed" ? { delivery: rec.delivery } : {}),
        released: Math.min(active, AGENTS_RELEASES_MAX),
        ...(unread ? { workUnread: true as const } : {}),
        ...(note !== undefined ? { note } : {}),
      };
      return row;
    };
    const open = reqs.filter((r) => r.phase !== "closed").sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const closed = reqs.filter((r) => r.phase === "closed").sort((a, b) =>
      (b.closedAt ?? b.createdAt) - (a.closedAt ?? a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const ordered = [...open, ...closed];
    const rows: AgentsRequestRow[] = [];
    let rowsMore = ordered.length > AGENTS_REQUESTS_MAX;
    for (const rec of ordered) {
      if (rows.length >= AGENTS_REQUESTS_MAX) break;
      const row = rowOf(rec);
      if (row === undefined) { rowsMore = true; continue; }
      rows.push(row);
    }
    const lastUses = (() => { try { return st().lastUse(); } catch { return []; } })();
    const integrations: AgentsIntegration[] = [];
    for (const i of ints?.integrations ?? []) {
      if (!INTEGRATION_ID_RE.test(i.id)) continue;
      const label = validLabel(i.label) ? i.label : "Unnamed assistant";
      const current = currentCredential(i);
      const expiry = shownExpiry(i);
      const grants: AgentsGrant[] = [];
      const grantSeen = new Set<string>();
      for (const g of i.grants) {
        if (!SESSION_ID_RE.test(g.sid) || grantSeen.has(g.sid)) continue;
        const stored = sessionOf(g.sid);
        if (stored === undefined || !isSessionName(stored.name)) continue;
        const scopes = activeScopes(g.scopes);
        if (scopes.length === 0) continue;
        const state = stored.endedAt !== null ? "ended" : choiceReady(stored.name) ? "ready" : "not_ready";
        grantSeen.add(g.sid);
        grants.push({ sid: g.sid, session: stored.name, scopes, state });
        if (grants.length >= AGENTS_GRANTS_MAX) break;
      }
      // [w114e39fb-b12] use over `/mcp` counts too
      const lookups = new Set([...i.credentials.map((c) => c.lookup), remoteUseKey(i.id)]);
      let last: { at: number; peer: "loopback" | "proxy" } | undefined;
      for (const u of lastUses) {
        if (!lookups.has(u.lookup) || (u.peer !== "loopback" && u.peer !== "proxy") || !isSafeInt(u.at)) continue;
        if (last === undefined || u.at > last.at) last = { at: u.at, peer: u.peer };
      }
      let previous: number | undefined;
      for (const c of i.credentials) {
        if (c.lookup === current.lookup || c.revokedAt !== null || !isSafeInt(c.expiresAt) || c.expiresAt <= now) continue;
        if (previous === undefined || c.expiresAt > previous) previous = c.expiresAt;
      }
      const openNow = reqs.filter((r) => r.integration === i.id && r.phase !== "closed").length;
      const dayNow = reqs.filter((r) => r.integration === i.id && now - r.createdAt < DAY_MS).length;
      const limits = { open: Math.min(Math.max(i.limits.open, 1), 10), perDay: Math.min(Math.max(i.limits.perDay, 1), 50) };
      const entry: AgentsIntegration = {
        id: i.id, rev: i.rev + (i.formRev ?? 0), label, createdAt: i.createdAt,
        expiresAt: expiry, revokedAt: i.revokedAt,
        ...(previous !== undefined ? { previousTokenEndsAt: previous } : {}),
        ...(last !== undefined ? { lastUse: last } : {}),
        limits, openNow, dayNow, grants,
      };
      integrations.push(entry);
      if (integrations.length >= AGENTS_INTEGRATIONS_MAX) break;
    }
    let proxy: AgentsProxy = { usable: false, why: "not_specific" };
    try {
      const raw = d.proxy?.();
      if (raw !== undefined && typeof raw === "object" && raw !== null && typeof raw.usable === "boolean") {
        const addrOk = raw.address === undefined
          || (typeof raw.address === "string" && raw.address.length >= 1 && raw.address.length <= 253
            && /^[\x21-\x7e]+$/.test(raw.address) && !raw.address.includes("hrat_"));
        if (addrOk && raw.usable === true && raw.why === undefined) {
          proxy = { usable: true, ...(raw.address !== undefined ? { address: raw.address } : {}) };
        } else if (addrOk && raw.usable === false && typeof raw.why === "string"
          && (AGENTS_PROXY_WHY as readonly string[]).includes(raw.why)) {
          proxy = { usable: false, why: raw.why as AgentsProxy["why"], ...(raw.address !== undefined ? { address: raw.address } : {}) };
        }
      }
    } catch { /* default facts */ }
    let paused: AgentsPaused | undefined;
    let notice: "foreign_change" | undefined;
    try {
      const p = d.switch.paused();
      if (typeof p === "string") {
        if ((AGENTS_PAUSED as readonly string[]).includes(p)) paused = p as AgentsPaused;
      } else if (typeof p === "object" && p !== null) {
        if (typeof p.paused === "string" && (AGENTS_PAUSED as readonly string[]).includes(p.paused)) paused = p.paused;
        if (p.notice === "foreign_change") notice = "foreign_change";
      }
    } catch { /* switch facts unavailable */ }
    if (pf.hard) paused = paused ?? "files";
    else if (ints !== undefined && ints.on !== true) paused = undefined;
    const block = ints?.listen ?? pf.switch?.listen;
    const listen = block !== undefined
      ? { port: block.port, ...(block.publicName !== undefined ? { publicName: block.publicName } : {}), proxies: [...block.proxies] }
      : undefined;
    const onFlag = ints?.on === true || (pf.hard && pf.switch?.on === true) || false;
    const aheadNow = (() => {
      try { return st().ahead(); } catch { return false; }
    })();
    const state: AgentsStateMsg = {
      t: "agents.state",
      on: onFlag,
      ...(paused !== undefined ? { paused } : {}),
      ...(notice !== undefined ? { notice } : {}),
      ...(aheadNow ? { unsaved: true as const } : {}),
      ...(listen !== undefined ? { listen } : {}),
      ...(ints !== undefined && d.remote !== undefined ? { remote: d.remote.view(ints) } : {}),
      proxy,
      limits: {
        openAll: OPEN_REQUESTS_ALL,
        openNow: reqs.filter((r) => r.phase !== "closed").length,
        perDayAll: NEW_REQUESTS_DAY_ALL,
        dayNow: reqs.filter((r) => now - r.createdAt < DAY_MS).length,
      },
      integrations,
      sessions: [...sessionsNow()],
      requests: rows,
      ...(rowsMore ? { more: true as const } : {}),
      audit: auditView(now, auditEntries),
    };
    return state;
  }
  function fallbackState(raw: AgentsStateMsg | undefined): AgentsStateMsg {
    const onFallback = (() => { try { return st().switchState()?.on === true; } catch { return false; } })();
    const base: AgentsStateMsg = raw !== undefined
      ? (() => { const { more: _m, ...rest } = raw; return { ...rest, requests: [], audit: [] } as AgentsStateMsg; })()
      : {
          t: "agents.state", on: onFallback, paused: "files", proxy: { usable: false, why: "not_specific" },
          limits: { openAll: OPEN_REQUESTS_ALL, openNow: 0, perDayAll: NEW_REQUESTS_DAY_ALL, dayNow: 0 },
          integrations: [], sessions: [], requests: [], audit: [],
        };
    const parsed = parseAgentsServerMsg(JSON.stringify(base));
    if (parsed !== undefined && parsed.t === "agents.state") return parsed;
    const kept: AgentsIntegration[] = [];
    for (const it of base.integrations) {
      const p = parseAgentsServerMsg(JSON.stringify({ ...base, integrations: [it] }));
      if (p !== undefined && p.t === "agents.state") kept.push(it);
    }
    const reduced: AgentsStateMsg = { ...base, integrations: kept, sessions: [] };
    const p2 = parseAgentsServerMsg(JSON.stringify(reduced));
    if (p2 !== undefined && p2.t === "agents.state") return p2;
    const last: AgentsStateMsg = { ...base, paused: base.paused ?? "files", integrations: [], sessions: [], proxy: { usable: false, why: "not_specific" } };
    const p3 = parseAgentsServerMsg(JSON.stringify(last));
    return p3 !== undefined && p3.t === "agents.state" ? p3 : last;
  }
  function state(): AgentsStateMsg {
    let raw: AgentsStateMsg | undefined;
    try { raw = buildState(); } catch { raw = undefined; }
    if (raw !== undefined) {
      const parsed = parseAgentsServerMsg(JSON.stringify(raw));
      if (parsed !== undefined && parsed.t === "agents.state") return parsed;
    }
    logEvent("agent_owner_state", { action: "state", reason: "refused" });
    return fallbackState(raw);
  }
  // ---- request view ------------------------------------------------------------------------
  function resultOf(ok: boolean, code: AgentsResultCode, extra: { op?: string; id?: string } = {}): AgentsResultMsg {
    const c: AgentsResultMsg = ok
      ? { t: "agents.result", ok: true, op: extra.op ?? "" }
      : { t: "agents.result", ok: false, code, ...(extra.op !== undefined ? { op: extra.op } : {}), ...(extra.id !== undefined ? { id: extra.id } : {}) };
    const p = parseAgentsServerMsg(JSON.stringify(c));
    if (p !== undefined && p.t === "agents.result") return p;
    const fb: AgentsResultMsg = { t: "agents.result", ok: false, code: "failed", ...(extra.op !== undefined ? { op: extra.op } : {}), ...(extra.id !== undefined ? { id: extra.id } : {}) };
    const fp = parseAgentsServerMsg(JSON.stringify(fb));
    return fp !== undefined && fp.t === "agents.result" ? fp : { t: "agents.result", ok: false, code: "failed" };
  }
  function requestView(id: string): AgentsRequestMsg | AgentsResultMsg {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { id });
    let rec: StoredRequestRecord | undefined;
    try { rec = st().request(id); } catch { rec = undefined; }
    if (rec === undefined) return resultOf(false, "not_found", { id });
    const pf = parseFile();
    if (pf.hard) return resultOf(false, pf.off === "missing" ? "off" : "failed", { id });
    const ints = pf.ints;
    const storedSession = ints?.sessions.find((s) => s.sid === rec!.sid);
    if (storedSession === undefined || !isSessionName(storedSession.name)) return resultOf(false, "failed", { id });
    const workRead = workFor(storedSession, rec);
    if (workRead === undefined && rec.phase !== "held" && rec.phase !== "closed") return resultOf(false, "busy", { id });
    const work = workRead ?? {};
    const state = stateOf(rec, work);
    const active = activeReleases(rec).length;
    const requiredAction = requiredActionOf(state, work, active > 0, releasableOf(rec, state, active));
    let rawContent: RequestContent | undefined;
    try { rawContent = st().requestContent(id); } catch { rawContent = undefined; }
    const content = rawContent !== undefined && validContent(rawContent) ? rawContent : null;
    const storedInt = ints?.integrations.find((i) => i.id === rec!.integration);
    const shownLabel = validLabel(storedInt?.label) ? storedInt!.label : undefined;
    const shownFiles = releaseFiles(rec, storedSession);
    const shownReleases = releaseView(rec);
    const actionsSet = new Set<AgentsAction>();
    let fromApproval: AgentsAction[] = [];
    try { fromApproval = d.approval.ownerActions(rec, now); } catch { fromApproval = []; }
    for (const a of fromApproval) actionsSet.add(a);
    if (content === null) actionsSet.delete("approve");
    if (shownFiles.files.length > 0 && state === "completed"
      && storedInt !== undefined && storedInt.revokedAt === null && now < storedInt.expiresAt) actionsSet.add("release");
    const actions = ACTION_ORDER.filter((a) => actionsSet.has(a));
    const expiresAt = rec.phase === "pending" || state === "pending_approval" || state === "queued" ? rec.expiresAt : null;
    const assignment = rec.approval?.assignment;
    const auditEntries = readAuditOnce(now);
    const latest = latestReasons(auditEntries);
    const note = noteFor(rec, state, latest.get(rec.id));
    const cancel = validCancel(rec);
    const approval = validApproval(rec);
    const reviewers = reviewersFor(storedSession);
    const progress = work.progress !== undefined && work.progress !== null
      && isSafeInt(work.progress.partsDone) && isSafeInt(work.progress.partsTotal)
      ? { partsDone: work.progress.partsDone, partsTotal: work.progress.partsTotal } : undefined;
    const view: AgentsRequestMsg = {
      t: "agents.request", id: rec.id, rev: rec.rev, integration: rec.integration,
      ...(shownLabel !== undefined ? { label: shownLabel } : {}),
      sid: rec.sid, session: storedSession.name, state,
      createdAt: rec.createdAt, updatedAt: updatedAtOf(rec, work),
      expiresAt: expiresAt !== null && isSafeInt(expiresAt) ? expiresAt : null,
      content: content === null ? null : {
        title: content.title, brief: content.brief, expectedOutcome: content.expectedOutcome,
        priority: content.priority, review: content.review,
      },
      ...(actions.includes("approve") && content !== null && storedInt !== undefined
        ? { digest: approvalRequestDigest(rec, rawContent!, storedInt.rev) } : {}),
      reviewers, actions, requiredAction,
      ...(assignment !== undefined && WORK_ASSIGN_ID_RE.test(assignment) ? { assignment } : {}),
      delivery: rec.delivery === "typed" || rec.delivery === "unconfirmed" ? rec.delivery : null,
      ...(progress !== undefined ? { progress } : {}),
      ...(cancel !== undefined ? { cancel } : {}),
      ...(approval !== undefined ? { approval } : {}),
      files: shownFiles.files, releases: shownReleases.releases,
      ...(note !== undefined ? { note } : {}),
      ...(shownFiles.more || shownReleases.more ? { more: true as const } : {}),
    };
    const parsed = parseAgentsServerMsg(JSON.stringify(view));
    if (parsed !== undefined && parsed.t === "agents.request") return parsed;
    logEvent("agent_owner_message", { action: "request", reason: "refused" });
    return resultOf(false, "failed", { id });
  }

  // ---- owner gates and small helpers ---------------------------------------------------------
  function ownerFor(action: PolicyAction, login: unknown, fresh: boolean, now: number): { owner: ApprovalOwner } | { code: AgentsResultCode } {
    const owner = ownerCaller(login, fresh);
    if (owner === undefined) return { code: "bad_request" };
    const verdict = decide(owner, action, null, now);
    if (verdict === "allow") return { owner };
    return { code: verdict === "fresh_login" ? "needs_token" : "bad_request" };
  }
  function resultCode(code: unknown): AgentsResultCode {
    return typeof code === "string" && RESULT_CODES.has(code) ? code as AgentsResultCode : "failed";
  }
  function resultFromStore(pf: ParsedFile): AgentsResultCode {
    if (pf.hard) return pf.off === "missing" ? "off" : "failed";
    return "off";
  }
  function storeFailCode(reason: StoreReason | undefined): AgentsResultCode {
    switch (reason) {
      case "stale": case "exists": return "changed";
      case "not_found": return "not_found";
      case "backlog-full": case "too_large": return "limit";
      case "write_failed": return "write_failed";
      case "missing": return "off";
      default: return "failed";
    }
  }
  function fileOf(ints: IntegrationsFile): IntegrationsFile {
    return {
      v: 1, on: ints.on, remote: ints.remote, loginFp: ints.loginFp,
      listen: { port: ints.listen.port, ...(ints.listen.publicName !== undefined ? { publicName: ints.listen.publicName } : {}), proxies: [...ints.listen.proxies] },
      sessions: ints.sessions.map((s) => ({ ...s })),
      integrations: ints.integrations.map((i) => ({
        ...i, credentials: i.credentials.map((c) => ({ ...c })), grants: i.grants.map((g) => ({ ...g, scopes: [...g.scopes] })),
        limits: { ...i.limits },
      })),
    };
  }
  const sameScopes = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && b.every((s) => a.includes(s));

  // ---- agents.* messages --------------------------------------------------------------------
  async function narrowAction(msg: Extract<AgentsClientMsg, { t: "agents.narrow" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const who = ownerFor("narrowIntegration", login, false, now);
    if ("code" in who) return resultOf(false, who.code, { op: msg.op });
    const pf = parseFile();
    if (pf.hard || pf.ints === undefined) return resultOf(false, resultFromStore(pf), { op: msg.op });
    const ints = pf.ints;
    const storedInt = ints.integrations.find((i) => i.id === msg.integration);
    if (storedInt === undefined) return resultOf(false, "not_found", { op: msg.op });
    const expiryNow = shownExpiry(storedInt);
    const displayRev = storedInt.rev + (storedInt.formRev ?? 0);
    let changed = false;
    let nextGrants: AgentGrant[] = storedInt.grants.map((g) => ({ ...g, scopes: [...g.scopes] }));
    let nextLimits = { ...storedInt.limits };
    let nextExpiry = storedInt.expiresAt;
    if (msg.grants !== undefined) {
      const current = new Map(storedInt.grants.map((g) => [g.sid, g]));
      for (const g of msg.grants) {
        const cur = current.get(g.sid);
        if (cur === undefined || g.scopes.some((s) => !cur.scopes.includes(s))) return resultOf(false, "changed", { op: msg.op });
      }
      const same = msg.grants.length === storedInt.grants.length
        && msg.grants.every((g) => { const cur = current.get(g.sid); return cur !== undefined && sameScopes(cur.scopes, g.scopes); });
      if (!same) {
        changed = true;
        nextGrants = msg.grants.map((g) => ({ sid: g.sid, scopes: [...g.scopes], at: current.get(g.sid)!.at }));
      }
    }
    if (msg.limits !== undefined) {
      if (msg.limits.open > storedInt.limits.open || msg.limits.perDay > storedInt.limits.perDay) return resultOf(false, "changed", { op: msg.op });
      if (msg.limits.open !== storedInt.limits.open || msg.limits.perDay !== storedInt.limits.perDay) {
        changed = true;
        nextLimits = { open: msg.limits.open, perDay: msg.limits.perDay };
      }
    }
    if (msg.expiresAt !== undefined) {
      if (msg.expiresAt < expiryNow) { changed = true; nextExpiry = msg.expiresAt; }
      else if (msg.expiresAt > expiryNow) {
        // [w114e39fb-b8af] a second tap of "End it sooner" sends a slightly later end with the old rev:
        // with nothing else to take away that is nothing left to take away, not a stale form.
        if (msg.rev !== displayRev && !changed) return resultOf(true, "failed", { op: msg.op });
        return resultOf(false, "changed", { op: msg.op });
      }
    }
    if (!changed) return resultOf(true, "failed", { op: msg.op });
    if (msg.rev !== displayRev) return resultOf(false, "changed", { op: msg.op });
    const removed: string[] = [];
    const nextById = new Map(nextGrants.map((g) => [g.sid, g]));
    for (const old of storedInt.grants) {
      if (!nextById.has(old.sid)) removed.push(old.sid);
    }
    const nextFile = fileOf(ints);
    const target = nextFile.integrations.find((i) => i.id === storedInt.id)!;
    target.grants = nextGrants;
    target.limits = nextLimits;
    target.expiresAt = nextExpiry;
    target.rev = storedInt.rev + 1;
    const res = st().restrictIntegrations(nextFile, ints.counter);
    const fresh = st().integrations()?.integrations.find((i) => i.id === storedInt.id);
    if (fresh === undefined || fresh.rev !== storedInt.rev + 1) return resultOf(false, storeFailCode(res.ok ? "stale" : res.reason), { op: msg.op });
    flush();
    audit("integration_changed", { integration: storedInt.id, action: "narrowIntegration", state: "updated", via: "browser" }, now);
    for (const sid of removed) audit("grant_removed", { integration: storedInt.id, session: sid, reason: "narrow", via: "browser" }, now);
    flush();
    return resultOf(true, "failed", { op: msg.op });
  }
  async function revokeAction(msg: Extract<AgentsClientMsg, { t: "agents.revoke" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const who = ownerFor("revokeIntegration", login, false, now);
    if ("code" in who) return resultOf(false, who.code, { op: msg.op });
    const pf = parseFile();
    if (pf.hard || pf.ints === undefined) return resultOf(false, resultFromStore(pf), { op: msg.op });
    const target = pf.ints.integrations.find((i) => i.id === msg.integration);
    if (target === undefined) return resultOf(false, "not_found", { op: msg.op });
    const drop = (): number => {
      try { return d.approval.dropUnsent({ integration: msg.integration }).failed; } catch { return 1; }
    };
    // [w114e39fb-b12] an unreadable sign-in file serves nobody and never blocks a revoke; an unsaved removal is said
    const endRemote = async (): Promise<number> => (await d.remote?.endIntegration(msg.integration)) === "write_failed" ? 1 : 0;
    if (target.revokedAt !== null) {
      const failed = drop() + await endRemote();
      flush();
      return failed > 0 ? resultOf(false, "write_failed", { op: msg.op }) : resultOf(true, "failed", { op: msg.op });
    }
    let res: ReturnType<AgentStore["revokeIntegration"]>;
    try { res = st().revokeIntegration(msg.integration, now); } catch { res = { ok: false, reason: "write_failed" }; }
    const fresh = st().integrations()?.integrations.find((i) => i.id === msg.integration);
    if (fresh === undefined || fresh.revokedAt === null) return resultOf(false, storeFailCode(res.ok ? "stale" : res.reason), { op: msg.op });
    const dropFailed = drop() + await endRemote();
    flush();
    audit("integration_revoked", { integration: msg.integration, action: "revokeIntegration", reason: res.ok ? "owner" : "unsaved", via: "browser" }, now);
    flush();
    return dropFailed > 0 ? resultOf(false, "write_failed", { op: msg.op }) : resultOf(true, "failed", { op: msg.op });
  }
  async function deleteAction(msg: Extract<AgentsClientMsg, { t: "agents.delete" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const who = ownerFor("deleteIntegration", login, false, now);
    if ("code" in who) return resultOf(false, who.code, { op: msg.op });
    const pf = parseFile();
    if (pf.hard || pf.ints === undefined) return resultOf(false, resultFromStore(pf), { op: msg.op });
    const target = pf.ints.integrations.find((i) => i.id === msg.integration);
    if (target === undefined) return resultOf(false, "not_found", { op: msg.op });
    const endedNow = target.revokedAt !== null || now >= shownExpiry(target);
    let dropFailed = 0;
    if (endedNow) {
      try { dropFailed = d.approval.dropUnsent({ integration: msg.integration }).failed; } catch { dropFailed = 1; }
      if (dropFailed > 0) { flush(); return resultOf(false, "write_failed", { op: msg.op }); }
    }
    let res: ReturnType<AgentStore["deleteIntegration"]>;
    try { res = st().deleteIntegration(msg.integration, now); } catch { res = { ok: false, reason: "write_failed" }; }
    const still = st().integrations()?.integrations.find((i) => i.id === msg.integration);
    if (still !== undefined) return resultOf(false, storeFailCode(res.ok ? "stale" : res.reason), { op: msg.op });
    if (await d.remote?.endIntegration(msg.integration) === "write_failed") dropFailed++;
    flush();
    audit("integration_deleted", { integration: msg.integration, via: "browser" }, now);
    flush();
    return dropFailed > 0 ? resultOf(false, "write_failed", { op: msg.op }) : resultOf(true, "failed", { op: msg.op });
  }
  async function offAction(msg: Extract<AgentsClientMsg, { t: "agents.off" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const who = ownerFor("switchOff", login, false, now);
    if ("code" in who) return resultOf(false, who.code, { op: msg.op });
    const pf = parseFile();
    if (pf.hard && pf.switch === undefined) return resultOf(false, resultFromStore(pf), { op: msg.op });
    const wasOn = pf.ints !== undefined ? pf.ints.on === true : pf.switch?.on === true;
    let res: OwnerSwitchResult = { ok: true };
    // [w114e39fb-b12] off holds anyway; the owner is told when the remote sign-ins could not be ended in the file
    const signInsLeft = async (): Promise<boolean> => (await d.remote?.endAll() ?? "ok") !== "ok";
    if (wasOn) {
      try { res = await d.switch.off(); } catch { res = { ok: false, reason: "failed" }; }
      let onNow: boolean | undefined;
      try { onNow = st().switchState()?.on; } catch { onNow = undefined; }
      if (onNow === true) {
        // the switch returned without writing memory (or failed); memory-first store still turns it off
        try { st().switchOff(); } catch { /* observed below */ }
        try { onNow = st().switchState()?.on; } catch { onNow = undefined; }
      }
      if (onNow === undefined) return resultOf(false, "failed", { op: msg.op });
      if (onNow === true) return resultOf(false, resultCode(res.ok ? "failed" : res.reason), { op: msg.op });
      if (!pf.hard) {
        let dropFailed = 0;
        try { dropFailed = d.approval.dropUnsent("all").failed; } catch { dropFailed = 1; }
        flush();
        const fields: Record<string, string> = { action: "switchOff", state: "off", via: "browser" };
        if (!res.ok) fields.reason = "unsaved";
        audit("switch_changed", fields, now);
        flush();
        if (await signInsLeft() || dropFailed > 0) return resultOf(false, "write_failed", { op: msg.op });
        return resultOf(true, "failed", { op: msg.op });
      }
      // hard off: clean-up cannot read the store; the switch memory/disk write is the point
      flush();
      let owed = false;
      try { owed = st().ahead(); } catch { owed = false; }
      return owed ? resultOf(false, "write_failed", { op: msg.op }) : resultOf(true, "failed", { op: msg.op });
    }
    // already off in memory: drop unsent again and flush an owed write (sec review 14/15)
    if (pf.hard) {
      flush();
      let owed = false;
      try { owed = st().ahead(); } catch { owed = false; }
      return owed ? resultOf(false, "write_failed", { op: msg.op }) : resultOf(true, "failed", { op: msg.op });
    }
    let dropFailed = 0;
    try { dropFailed = d.approval.dropUnsent("all").failed; } catch { dropFailed = 1; }
    flush();
    if (await signInsLeft() || dropFailed > 0) return resultOf(false, "write_failed", { op: msg.op });
    return resultOf(true, "failed", { op: msg.op });
  }
  /** Taking access away: the logged-in browser is enough, and memory holds it even when the disk does not. */
  async function remoteOffAction(msg: Extract<AgentsClientMsg, { t: "agents.remote_off" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const who = ownerFor("switchOff", login, false, now);
    if ("code" in who) return resultOf(false, who.code, { op: msg.op });
    const pf = parseFile();
    if (pf.hard || pf.ints === undefined) return resultOf(false, resultFromStore(pf), { op: msg.op });
    const wasOn = pf.ints.remote === true;
    if (wasOn) {
      const next = fileOf(pf.ints);
      next.remote = false;
      const res = st().restrictIntegrations(next, pf.ints.counter);
      if (st().integrations()?.remote !== false) return resultOf(false, storeFailCode(res.ok ? "stale" : res.reason), { op: msg.op });
    }
    const ended = await d.remote?.endAll();
    flush();
    if (wasOn) audit("remote_changed", { action: "remoteSwitch", state: "off", via: "browser" }, now);
    flush();
    let owed = false;
    try { owed = st().ahead(); } catch { owed = false; }
    return owed || (ended !== undefined && ended !== "ok") ? resultOf(false, "write_failed", { op: msg.op }) : resultOf(true, "failed", { op: msg.op });
  }
  async function clientRemoveAction(msg: Extract<AgentsClientMsg, { t: "agents.client_remove" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const who = ownerFor("revokeIntegration", login, false, now);
    if ("code" in who) return resultOf(false, who.code, { op: msg.op });
    const pf = parseFile();
    if (pf.hard || pf.ints === undefined) return resultOf(false, resultFromStore(pf), { op: msg.op });
    if (d.remote === undefined) return resultOf(false, "failed", { op: msg.op });
    const known = d.remote.view(pf.ints).clients.find((c) => c.clientId === msg.client);
    const removed = await d.remote.removeClient(msg.client);
    // traced at once, saved or not: a removal the tick writes later has no other moment
    if (known !== undefined) {
      const unsaved: Record<string, string> = removed === "ok" ? {} : { reason: "unsaved" };
      audit("remote_changed", { action: "removeOAuthClient", integration: known.integration, state: "removed", via: "browser", ...unsaved }, now);
    }
    flush();
    if (removed !== "ok") return resultOf(false, "write_failed", { op: msg.op });
    return resultOf(true, "failed", { op: msg.op });
  }
  async function stopAction(msg: Extract<AgentsClientMsg, { t: "agents.stop" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const owner = ownerCaller(login, false);
    if (owner === undefined) return resultOf(false, "bad_request", { op: msg.op });
    let out: Awaited<ReturnType<AgentApproval["ownerStop"]>>;
    try { out = await d.approval.ownerStop(owner, msg.id, { correlationId: correlation(), now }); } catch { out = { ok: false, code: "failed" }; }
    if (out.ok) { flush(); return resultOf(true, "failed", { op: msg.op }); }
    return resultOf(false, resultCode(out.code), { op: msg.op });
  }
  async function approvalAction(msg: Extract<AgentsClientMsg, { t: "agents.approve" | "agents.reject" | "agents.resolve" | "agents.release" | "agents.unrelease" }>, login: unknown): Promise<AgentsResultMsg> {
    const now = clockNow();
    if (now === undefined) return resultOf(false, "failed", { op: msg.op });
    const owner = ownerCaller(login, false);
    if (owner === undefined) return resultOf(false, "bad_request", { op: msg.op });
    try {
      if (msg.t === "agents.approve") {
        let raw: RequestContent | undefined;
        try { raw = st().requestContent(msg.id); } catch { raw = undefined; }
        const review = raw !== undefined && validContent(raw) ? raw.review : false;
        const out = await d.approval.approve(owner, msg.id, msg.rev, msg.digest, {
          review, reviewer: msg.reviewer ?? null, askBeforeClose: msg.closeApproval,
        });
        if (out.ok) { flush(); return resultOf(true, "failed", { op: msg.op }); }
        return resultOf(false, resultCode(out.code), { op: msg.op });
      }
      if (msg.t === "agents.reject") {
        const out = await d.approval.reject(owner, msg.id, msg.rev);
        if (out.ok) { flush(); return resultOf(true, "failed", { op: msg.op }); }
        return resultOf(false, resultCode(out.code), { op: msg.op });
      }
      if (msg.t === "agents.resolve") {
        const out = await d.approval.resolve(owner, msg.id, msg.rev, msg.how);
        if (out.ok) { flush(); return resultOf(true, "failed", { op: msg.op }); }
        return resultOf(false, resultCode(out.code), { op: msg.op });
      }
      if (msg.t === "agents.release") {
        if (d.release?.add === undefined) return resultOf(false, "failed", { op: msg.op });
        const out = await d.release.add({ owner, requestId: msg.id, rev: msg.rev, files: msg.files.map((f) => ({ ...f })) });
        if (out.ok === true) { flush(); return resultOf(true, "failed", { op: msg.op }); }
        return resultOf(false, resultCode(out.code), { op: msg.op });
      }
      if (d.release?.withdraw === undefined) return resultOf(false, "failed", { op: msg.op });
      const out = await d.release.withdraw({ owner, requestId: msg.id, artifactId: msg.artifact });
      if (out.ok === true) { flush(); return resultOf(true, "failed", { op: msg.op }); }
      return resultOf(false, resultCode(out.code), { op: msg.op });
    } catch {
      flush();
      return resultOf(false, "failed", { op: msg.op });
    }
  }
  async function message(msg: AgentsClientMsg, login?: string): Promise<AgentsServerMsg> {
    try {
      if (msg.t !== "agents.sub" && msg.t !== "agents.request") await d.switch.load?.();
      switch (msg.t) {
        case "agents.sub": return state();
        case "agents.request": return requestView(msg.id);
        case "agents.approve": case "agents.reject": case "agents.resolve":
        case "agents.release": case "agents.unrelease":
          return await approvalAction(msg, login);
        case "agents.stop": return await stopAction(msg, login);
        case "agents.narrow": return await narrowAction(msg, login);
        case "agents.revoke": return await revokeAction(msg, login);
        case "agents.delete": return await deleteAction(msg, login);
        case "agents.off": return await serial(() => offAction(msg, login));
        case "agents.remote_off": return await serial(() => remoteOffAction(msg, login));
        case "agents.client_remove": return await serial(() => clientRemoveAction(msg, login));
        default: return resultOf(false, "failed");
      }
    } catch {
      flush();
      const op = "op" in msg && typeof msg.op === "string" ? msg.op : undefined;
      const id = "id" in msg && typeof msg.id === "string" ? msg.id : undefined;
      return resultOf(false, "failed", { ...(op !== undefined ? { op } : {}), ...(id !== undefined ? { id } : {}) });
    }
  }

  // ---- change (POST /api/agents/change logic) ------------------------------------------------
  function changeFail(reason: StoreReason | undefined): AgentsChangeReason {
    switch (reason) {
      case "missing": return "off";
      case "stale": case "exists": return "changed";
      case "not_found": return "not_found";
      case "backlog-full": case "too_large": return "limit";
      case "write_failed": return "write_failed";
      default: return "files";
    }
  }
  function changeReason(reason: unknown): AgentsChangeReason {
    return typeof reason === "string" && CHANGE_REASONS.has(reason) ? reason as AgentsChangeReason : "failed";
  }
  function listenOf(ints: IntegrationsFile): AgentsListen {
    return { port: ints.listen.port, ...(ints.listen.publicName !== undefined ? { publicName: ints.listen.publicName } : {}), proxies: [...ints.listen.proxies] };
  }
  function rawChoices(): readonly OwnerGrantableSession[] {
    try { const raw = d.sessions(); return Array.isArray(raw) ? raw : []; } catch { return []; }
  }
  function cleanChoiceDir(v: unknown): v is string {
    return typeof v === "string" && v.length >= 1 && v.length <= 4096 && v.startsWith("/") && !/[\x00-\x1f\x7f]/.test(v);
  }
  function choiceFor(name: string): OwnerGrantableSession | undefined {
    const raw = rawChoices();
    const found = raw.find((c) =>
      typeof c === "object" && c !== null && c.name === name
      && cleanChoiceDir(c.projectDir) && cleanChoiceDir(c.herdrDir));
    return found;
  }
  function continuityAdapter(file: IntegrationsFile): EndStore {
    return {
      integrations: () => ({ ...file, counter: 1 } as IntegrationsView),
      restrictIntegrations: (nf: IntegrationsFile) => {
        file.sessions = nf.sessions.map((x) => ({ ...x }));
        return { ok: true, foreignChanged: false };
      },
    };
  }
  function reuseSession(file: IntegrationsFile, active: AgentSession, choice: OwnerGrantableSession, now: number): { ok: true } | { ok: false; reason: AgentsChangeReason } {
    if (d.home !== undefined && d.listed !== undefined) {
      let verdict: ReturnType<typeof continuityNow>;
      try {
        verdict = continuityNow(active.sid, d.listed(), {
          home: d.home, now: () => now, store: continuityAdapter(file),
          ...(d.stat !== undefined ? { stat: d.stat } : {}),
          ...(d.uid !== undefined ? { uid: d.uid } : {}),
        });
      } catch { verdict = "not_ready"; }
      if (verdict === "same") return { ok: true };
      if (verdict === "not_ready") return { ok: false, reason: "not_ready" };
      // continuityNow ended the stored session; mirror it in the copy we are editing
      const ended = file.sessions.find((x) => x.sid === active.sid);
      if (ended !== undefined && ended.endedAt === null) ended.endedAt = now;
      return { ok: true };
    }
    const id = dirIdentity(choice.herdrDir, d.stat);
    if (!id.ok) return { ok: false, reason: "not_ready" };
    if (id.value.ino !== active.ino || id.value.birthNs !== active.birthNs) {
      const ended = file.sessions.find((x) => x.sid === active.sid);
      if (ended !== undefined) ended.endedAt = now;
      return { ok: true };
    }
    return { ok: true };
  }
  function ensureSessionIn(file: IntegrationsFile, name: string, now: number): { ok: true; session: AgentSession; created: boolean } | { ok: false; reason: AgentsChangeReason } {
    const choice = choiceFor(name);
    if (choice === undefined) return { ok: false, reason: "not_ready" };
    const active = file.sessions.find((s) => s.name === name && s.endedAt === null);
    if (active !== undefined) {
      const r = reuseSession(file, active, choice, now);
      if (!r.ok) return r;
      const still = file.sessions.find((s) => s.sid === active.sid);
      if (still !== undefined && still.endedAt === null) return { ok: true, session: still, created: false };
    }
    if (file.sessions.length >= SESSIONS_MAX) return { ok: false, reason: "limit" };
    const made = newAgentSession({
      name, projectDir: choice.projectDir, herdrDir: choice.herdrDir,
      ...(d.stat !== undefined ? { stat: d.stat } : {}),
    });
    if (!made.ok) return { ok: false, reason: "not_ready" };
    file.sessions.push(made.value);
    return { ok: true, session: made.value, created: true };
  }
  /** [w114e39fb-b8af] ended grants are cleaned on the assistant being changed, never on another one. */
  function dropEndedGrantsFor(target: AgentIntegration, file: IntegrationsFile, _name: string): string[] {
    const ended = new Set(file.sessions.filter((s) => s.endedAt !== null).map((s) => s.sid));
    if (ended.size === 0) return [];
    const removed: string[] = [];
    const keep: AgentGrant[] = [];
    for (const g of target.grants) {
      if (ended.has(g.sid)) removed.push(g.sid);
      else keep.push(g);
    }
    target.grants = keep;
    return removed;
  }
  function newIntegrationId(file: IntegrationsFile): string | undefined {
    for (let i = 0; i < 32; i++) {
      let c: unknown;
      try { c = d.newIntegrationId !== undefined ? d.newIntegrationId() : `int_${randomBytes(16).toString("base64url")}`; } catch { c = undefined; }
      if (typeof c === "string" && INTEGRATION_ID_RE.test(c) && !file.integrations.some((x) => x.id === c)) return c;
    }
    return undefined;
  }
  function switchPausedNow(): boolean {
    try {
      const p: unknown = d.switch.paused();
      if (p === undefined || p === null || p === false) return false;
      if (typeof p === "string") return p.length > 0;
      if (typeof p === "object" && "paused" in p) return (p as { paused?: unknown }).paused !== undefined;
      return false;
    } catch { return false; }
  }
  async function changeOn(now: number): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints !== undefined && pf.ints.on === true) {
      if (pf.ints.loginFp !== fp) return { ok: false, reason: "paused" };
      return { ok: true };
    }
    if (switchPausedNow()) return { ok: false, reason: "paused" };
    if (pf.ints !== undefined) {
      flush();
      if (st().ahead()) return { ok: false, reason: "write_failed" };
    }
    let res: OwnerSwitchResult;
    try { res = await d.switch.on(fp); } catch { res = { ok: false, reason: "failed" }; }
    if (!res.ok) return { ok: false, reason: changeReason(res.reason) };
    flush();
    audit("switch_changed", { action: "switchOn", state: "on", via: "browser" }, now);
    flush();
    return { ok: true };
  }
  async function changeContinue(now: number): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) return { ok: false, reason: "off" };
    const ints = pf.ints;
    if (ints.loginFp === fp) {
      // [w114e39fb-b8af] retry after a failed start: an on file that reports a pause starts the listener again
      if (ints.on === true && switchPausedNow()) {
        let res: OwnerSwitchResult;
        try { res = await d.switch.restartListener(listenOf(ints)); } catch { res = { ok: false, reason: "failed" }; }
        if (!res.ok) return { ok: false, reason: changeReason(res.reason) };
        flush();
        audit("switch_changed", { action: "continueAfterLogin", state: "on", via: "browser" }, now);
        flush();
      }
      return { ok: true };
    }
    // sec P1-1: approvals made under the old login must not be dispatched after a login token change
    let dropFailed = 0;
    try { dropFailed = d.approval.dropUnsent("all", "login_changed").failed; } catch { dropFailed = 1; }
    if (dropFailed > 0) { flush(); return { ok: false, reason: "write_failed" }; }
    // [w114e39fb-b14] a sign-in made with the old (perhaps leaked) login token does not survive the change
    const ended = await d.remote?.endAll();
    if (ended === "write_failed") { flush(); return { ok: false, reason: "write_failed" }; }
    const after = parseFile();
    if (after.hard) return { ok: false, reason: "files" };
    if (after.ints === undefined) return { ok: false, reason: "off" };
    const next = fileOf(after.ints);
    next.loginFp = fp;
    // a sign-in file that cannot be read cannot be ended: the owner turns remote access on again, which checks it
    if (ended === "files") next.remote = false;
    const w = st().putIntegrations(next, after.ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    audit("switch_changed", { action: "continueAfterLogin", state: ints.on === true ? "on" : "off", via: "browser" }, now);
    flush();
    if (ints.on === true) {
      let res: OwnerSwitchResult;
      try { res = await d.switch.restartListener(listenOf(ints)); } catch { res = { ok: false, reason: "failed" }; }
      if (!res.ok) return { ok: false, reason: changeReason(res.reason) };
      flush();
    }
    return { ok: true };
  }
  async function changeListen(now: number, change: Extract<AgentsChange, { kind: "listen" }>, loginToken: string): Promise<AgentsChangeAnswer> {
    if (change.publicName !== undefined && change.publicName.toLowerCase().includes(loginToken.toLowerCase())) {
      return { ok: false, reason: "bad_request" };
    }
    const listen: AgentsListen = {
      port: change.port,
      ...(change.publicName !== undefined ? { publicName: change.publicName } : {}),
      proxies: [...change.proxies],
    };
    if (listen.proxies.length > 0) {
      let usable = false;
      try { usable = d.proxy?.().usable === true; } catch { usable = false; }
      if (!usable) return { ok: false, reason: "proxy_refused" };
    }
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    // nothing loaded (the saved port was taken): the chosen port is the lock under which the store is read
    const unloaded = await d.switch.load?.(listen.port);
    if (unloaded !== undefined) return { ok: false, reason: unloaded };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) {
      if (pf.off !== "missing") return { ok: false, reason: "files" };
      const init: IntegrationsFile = {
        v: 1, on: false, remote: false, loginFp: fp, listen, sessions: [], integrations: [],
      };
      const w = st().initializeIntegrations(init);
      if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
      flush();
      audit("switch_changed", { action: "listenSettings", state: "off", via: "browser" }, now);
      flush();
      return { ok: true };
    }
    const ints = pf.ints;
    if (ints.loginFp !== fp) return { ok: false, reason: "paused" };
    const oldListen = listenOf(ints);
    if (oldListen.publicName !== listen.publicName) {
      const ended = await d.remote?.endAll();
      if (ended === "write_failed") return { ok: false, reason: ended };
    }
    if (ints.on === true) {
      let res: OwnerSwitchResult;
      try { res = await d.switch.restartListener(listen); } catch { res = { ok: false, reason: "failed" }; }
      if (!res.ok) return { ok: false, reason: changeReason(res.reason) };
    }
    // [rev1 P1-3] the restart loaded the store again and its change counter began anew: save on that copy
    const loaded = parseFile().ints;
    if (loaded === undefined || loaded.on !== ints.on || loaded.loginFp !== ints.loginFp) {
      if (ints.on === true) {
        try { await d.switch.restartListener(oldListen); } catch { /* the next start follows the file */ }
      }
      return { ok: false, reason: "changed" };
    }
    const next = fileOf(loaded);
    next.listen = listen;
    const w = st().putIntegrations(next, loaded.counter);
    if (!w.ok) {
      if (ints.on === true) {
        try { await d.switch.restartListener(oldListen); } catch { /* recorded listener is unchanged; next start follows it */ }
      }
      return { ok: false, reason: changeFail(w.reason) };
    }
    flush();
    audit("switch_changed", { action: "listenSettings", state: ints.on === true ? "on" : "off", via: "browser" }, now);
    flush();
    return { ok: true };
  }
  async function changeCreate(now: number, change: Extract<AgentsChange, { kind: "create" }>): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) return { ok: false, reason: "off" };
    const ints = pf.ints;
    if (ints.loginFp !== fp) return { ok: false, reason: "paused" };
    if (ints.integrations.length >= INTEGRATIONS_MAX) return { ok: false, reason: "limit" };
    const next = fileOf(ints);
    const grants: AgentGrant[] = [];
    for (const g of change.grants) {
      const s = ensureSessionIn(next, g.session, now);
      if (!s.ok) return { ok: false, reason: s.reason };
      grants.push({ sid: s.session.sid, scopes: [...g.scopes], at: now });
    }
    const id = newIntegrationId(next);
    if (id === undefined) return { ok: false, reason: "failed" };
    let issued: ReturnType<typeof issueToken>;
    try { issued = issueToken({ now, ttlDays: change.days }); } catch { return { ok: false, reason: "failed" }; }
    const limits = change.limits !== undefined ? { open: change.limits.open, perDay: change.limits.perDay } : { open: OPEN_REQUESTS_CLIENT, perDay: NEW_REQUESTS_DAY_CLIENT };
    const integration: AgentIntegration = {
      id, label: change.label, createdAt: now, expiresAt: issued.credential.expiresAt, revokedAt: null, rev: 1, formRev: 0,
      credentials: [issued.credential], grants, limits,
    };
    next.integrations.push(integration);
    const w = st().putIntegrations(next, ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    audit("integration_created", { integration: id, action: "createIntegration", via: "browser" }, now);
    audit("credential_issued", { integration: id, credential: issued.credential.lookup, action: "createIntegration", via: "browser" }, now);
    for (const g of grants) audit("grant_added", { integration: id, session: g.sid, action: "createIntegration", via: "browser" }, now);
    flush();
    return { ok: true, integration: id, clientToken: issued.token, expiresAt: issued.credential.expiresAt };
  }
  async function changeWiden(now: number, change: Extract<AgentsChange, { kind: "widen" }>): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) return { ok: false, reason: "off" };
    const ints = pf.ints;
    if (ints.loginFp !== fp) return { ok: false, reason: "paused" };
    const target = ints.integrations.find((i) => i.id === change.integration);
    if (target === undefined) return { ok: false, reason: "not_found" };
    if (target.revokedAt !== null) return { ok: false, reason: "changed" };
    const displayRev = target.rev + (target.formRev ?? 0);
    if (change.rev !== displayRev) return { ok: false, reason: "changed" };
    const next = fileOf(ints);
    const targetNext = next.integrations.find((i) => i.id === target.id)!;
    const removed: string[] = [];
    const added: string[] = [];
    for (const g of change.grants) {
      for (const sid of dropEndedGrantsFor(targetNext, next, g.session)) removed.push(sid);
      const s = ensureSessionIn(next, g.session, now);
      if (!s.ok) return { ok: false, reason: s.reason };
      for (const sid of dropEndedGrantsFor(targetNext, next, g.session)) if (!removed.includes(sid)) removed.push(sid);
      const existing = targetNext.grants.find((x) => x.sid === s.session.sid);
      if (existing !== undefined) {
        const union = existing.scopes.slice();
        for (const sc of g.scopes) if (!union.includes(sc)) union.push(sc);
        if (union.length !== existing.scopes.length) { existing.scopes = union; added.push(existing.sid); }
      } else {
        if (targetNext.grants.length >= GRANTS_MAX_PER_INTEGRATION) return { ok: false, reason: "limit" };
        targetNext.grants.push({ sid: s.session.sid, scopes: [...g.scopes], at: now });
        added.push(s.session.sid);
      }
    }
    if (added.length === 0 && removed.length === 0) return { ok: true };
    targetNext.rev = target.rev + 1;
    const w = st().putIntegrations(next, ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    for (const sid of removed) audit("grant_removed", { integration: target.id, session: sid, reason: "grant_ended", via: "browser" }, now);
    audit("integration_changed", { integration: target.id, action: "widenIntegration", state: "updated", via: "browser" }, now);
    for (const sid of added) audit("grant_added", { integration: target.id, session: sid, action: "widenIntegration", via: "browser" }, now);
    flush();
    return { ok: true };
  }
  async function changeLimits(now: number, change: Extract<AgentsChange, { kind: "limits" }>): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) return { ok: false, reason: "off" };
    const ints = pf.ints;
    if (ints.loginFp !== fp) return { ok: false, reason: "paused" };
    const target = ints.integrations.find((i) => i.id === change.integration);
    if (target === undefined) return { ok: false, reason: "not_found" };
    if (target.revokedAt !== null) return { ok: false, reason: "changed" };
    const displayRev = target.rev + (target.formRev ?? 0);
    if (change.rev !== displayRev) return { ok: false, reason: "changed" };
    if (target.limits.open === change.open && target.limits.perDay === change.perDay) return { ok: true };
    const next = fileOf(ints);
    const targetNext = next.integrations.find((i) => i.id === target.id)!;
    targetNext.limits = { open: change.open, perDay: change.perDay };
    targetNext.formRev = (target.formRev ?? 0) + 1;
    const lowered = change.open < target.limits.open || change.perDay < target.limits.perDay;
    const w = st().putIntegrations(next, ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    audit("integration_changed", { integration: target.id, action: lowered ? "lowerLimits" : "raiseLimits", state: "updated", via: "browser" }, now);
    flush();
    return { ok: true };
  }
  async function changeExtend(now: number, change: Extract<AgentsChange, { kind: "extend" }>): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) return { ok: false, reason: "off" };
    const ints = pf.ints;
    if (ints.loginFp !== fp) return { ok: false, reason: "paused" };
    const target = ints.integrations.find((i) => i.id === change.integration);
    if (target === undefined) return { ok: false, reason: "not_found" };
    if (target.revokedAt !== null) return { ok: false, reason: "changed" };
    const displayRev = target.rev + (target.formRev ?? 0);
    if (change.rev !== displayRev) return { ok: false, reason: "changed" };
    const current = currentCredential(target);
    if (current.revokedAt !== null) return { ok: false, reason: "changed" };
    const shown = Math.min(target.expiresAt, current.expiresAt);
    const desired = now + change.days * TOKEN_DAY_MS;
    const cap = current.createdAt + TOKEN_TTL_MAX_DAYS * TOKEN_DAY_MS;
    const targetEnd = Math.min(desired, cap);
    if (targetEnd <= shown) return { ok: false, reason: "limit" };
    const next = fileOf(ints);
    const targetNext = next.integrations.find((i) => i.id === target.id)!;
    targetNext.expiresAt = Math.max(target.expiresAt, targetEnd);
    const credNext = targetNext.credentials.find((c) => c.lookup === current.lookup)!;
    credNext.expiresAt = Math.max(current.expiresAt, targetEnd);
    targetNext.rev = target.rev + 1;
    const w = st().putIntegrations(next, ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    audit("integration_changed", { integration: target.id, action: "extendIntegration", state: "updated", via: "browser" }, now);
    flush();
    return { ok: true };
  }
  async function changeRotate(now: number, change: Extract<AgentsChange, { kind: "rotate" }>): Promise<AgentsChangeAnswer> {
    const fp = loginFpNow();
    if (fp === undefined) return { ok: false, reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { ok: false, reason: "files" };
    if (pf.ints === undefined) return { ok: false, reason: "off" };
    const ints = pf.ints;
    if (ints.loginFp !== fp) return { ok: false, reason: "paused" };
    const target = ints.integrations.find((i) => i.id === change.integration);
    if (target === undefined) return { ok: false, reason: "not_found" };
    if (target.revokedAt !== null) return { ok: false, reason: "changed" };
    if (now >= target.expiresAt) return { ok: false, reason: "limit" };
    const displayRev = target.rev + (target.formRev ?? 0);
    if (change.rev !== displayRev) return { ok: false, reason: "changed" };
    const current = currentCredential(target);
    let issued: ReturnType<typeof issueToken>;
    try { issued = issueToken({ now, ttlDays: change.days ?? TOKEN_TTL_DEFAULT_DAYS }); } catch { return { ok: false, reason: "failed" }; }
    const next = fileOf(ints);
    const targetNext = next.integrations.find((i) => i.id === target.id)!;
    const revokedNow: string[] = [];
    for (const c of targetNext.credentials) {
      if (c.lookup === current.lookup) {
        if (change.overlapHours === 0) {
          if (c.revokedAt === null) { c.revokedAt = now; revokedNow.push(c.lookup); }
          else if (c.revokedAt > now) c.revokedAt = now;
        } else {
          const stopAt = Math.min(c.expiresAt, now + change.overlapHours * HOUR_MS);
          if (stopAt <= now) {
            if (c.revokedAt === null) { c.revokedAt = now; revokedNow.push(c.lookup); }
          } else if (c.revokedAt === null) {
            c.expiresAt = stopAt;
          }
        }
        continue;
      }
      if (c.revokedAt === null) { c.revokedAt = now; revokedNow.push(c.lookup); }
    }
    targetNext.credentials.push(issued.credential);
    while (targetNext.credentials.length > CREDENTIALS_MAX_PER_INTEGRATION) {
      const old = targetNext.credentials.findIndex((c) => c.lookup !== issued.credential.lookup && (c.revokedAt !== null || c.expiresAt <= now));
      if (old >= 0) targetNext.credentials.splice(old, 1);
      else {
        const first = targetNext.credentials.findIndex((c) => c.lookup !== issued.credential.lookup);
        if (first >= 0) targetNext.credentials.splice(first, 1);
        else break;
      }
    }
    targetNext.formRev = (target.formRev ?? 0) + 1;
    const w = st().putIntegrations(next, ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    audit("integration_rotated", { integration: target.id, credential: issued.credential.lookup, via: "browser" }, now);
    for (const lookup of revokedNow) audit("credential_revoked", { integration: target.id, credential: lookup, reason: "rotated", via: "browser" }, now);
    flush();
    return { ok: true, integration: target.id, clientToken: issued.token, expiresAt: Math.min(target.expiresAt, issued.credential.expiresAt) };
  }
  /** The settings for a remote change, or why there is none. */
  function remoteReady(): { readonly ints: IntegrationsView } | { readonly reason: AgentsChangeReason } {
    const fp = loginFpNow();
    if (fp === undefined) return { reason: "paused" };
    const pf = parseFile();
    if (pf.hard) return { reason: "files" };
    if (pf.ints === undefined) return { reason: "off" };
    if (pf.ints.loginFp !== fp) return { reason: "paused" };
    if (pf.ints.on !== true) return { reason: "off" };
    return pf.ints.listen.publicName === undefined ? { reason: "no_public_name" } : { ints: pf.ints };
  }
  async function changeRemoteOn(now: number): Promise<AgentsChangeAnswer> {
    const before = remoteReady();
    if ("reason" in before) return { ok: false, reason: before.reason };
    if (before.ints.remote === true) return { ok: true };
    if (d.remote === undefined) return { ok: false, reason: "failed" };
    // nothing signed in earlier comes back with the switch
    const ended = await d.remote.endAll();
    if (ended !== "ok") return { ok: false, reason: ended };
    const after = remoteReady();
    if ("reason" in after) return { ok: false, reason: after.reason };
    const next = fileOf(after.ints);
    next.remote = true;
    const w = st().putIntegrations(next, after.ints.counter);
    if (!w.ok) return { ok: false, reason: changeFail(w.reason) };
    flush();
    audit("remote_changed", { action: "remoteSwitch", state: "on", via: "browser" }, now);
    flush();
    return { ok: true };
  }
  async function changeClientAdd(now: number, change: Extract<AgentsChange, { kind: "client_add" }>): Promise<AgentsChangeAnswer> {
    const ready = remoteReady();
    if ("reason" in ready) return { ok: false, reason: ready.reason };
    if (ready.ints.remote !== true) return { ok: false, reason: "off" };
    const target = ready.ints.integrations.find((i) => i.id === change.integration);
    if (target === undefined) return { ok: false, reason: "not_found" };
    if (target.revokedAt !== null || change.rev !== target.rev + (target.formRev ?? 0)) return { ok: false, reason: "changed" };
    if (now >= shownExpiry(target)) return { ok: false, reason: "limit" };
    if (d.remote === undefined) return { ok: false, reason: "failed" };
    const made = await d.remote.addClient({ integration: target.id, label: change.label, redirectUri: change.redirectUri });
    if (!made.ok) {
      const reason: AgentsChangeReason = made.reason === "limit" || made.reason === "write_failed" || made.reason === "files" ? made.reason
        : made.reason === "unknown_integration" ? "changed" : "bad_request";
      return { ok: false, reason };
    }
    audit("remote_changed", { action: "registerOAuthClient", integration: target.id, state: "added", via: "browser" }, now);
    flush();
    return { ok: true, integration: target.id, clientId: made.clientId };
  }
  async function change(body: unknown, login?: string): Promise<AgentsChangeAnswer> {
    const answer = (a: AgentsChangeAnswer): AgentsChangeAnswer => {
      const p = parseAgentsChangeAnswer(JSON.stringify(a));
      if (p !== undefined) return p;
      logEvent("agent_owner_change", { action: "answer", reason: "refused" });
      const fb = parseAgentsChangeAnswer(JSON.stringify({ ok: false, reason: "failed" }));
      return fb !== undefined ? fb : { ok: false, reason: "failed" };
    };
    if (typeof body !== "string") return answer({ ok: false, reason: "bad_request" });
    if (Buffer.byteLength(body, "utf8") > AGENTS_CHANGE_MAX_BYTES) {
      logEvent("agent_owner_change", { action: "parse", reason: "too_large" });
      return answer({ ok: false, reason: "bad_request" });
    }
    const parsed = parseAgentsChangeBody(body);
    if (parsed === undefined) {
      logEvent("agent_owner_change", { action: "parse", reason: "bad_request" });
      return answer({ ok: false, reason: "bad_request" });
    }
    const now = clockNow();
    if (now === undefined) return answer({ ok: false, reason: "failed" });
    const key = callerLogin(login) ?? "invalid";
    if (!loginAllow(key, now)) {
      logEvent("agent_owner_change", { action: "login", reason: "rate_limited" });
      return answer({ ok: false, reason: "rate_limited" });
    }
    let verified = false;
    try { verified = (await d.verifyLoginToken(parsed.loginToken)) === true; } catch { verified = false; }
    if (!verified) {
      audit("auth_denied", { action: "changeLogin", reason: "bad_token", via: "browser" }, now);
      logEvent("agent_owner_change", { action: "login", reason: "bad_token" });
      return answer({ ok: false, reason: "bad_token" });
    }
    if (key !== "invalid") loginHits.delete(key);
    const owner = ownerCaller(login, true);
    if (owner === undefined) return answer({ ok: false, reason: "failed" });
    const actionOf: Record<AgentsChange["kind"], PolicyAction> = {
      on: "switchOn", create: "createIntegration", widen: "widenIntegration", extend: "extendIntegration",
      rotate: "rotateIntegration", limits: "raiseLimits", listen: "listenSettings", continue: "continueAfterLogin",
      remote_on: "remoteSwitch", client_add: "registerOAuthClient",
    };
    const verdict = decide(owner, actionOf[parsed.change.kind], null, now);
    if (verdict !== "allow") return answer({ ok: false, reason: verdict === "fresh_login" ? "bad_token" : "failed" });
    try {
      const kind = parsed.change.kind;
      // a start that loaded nothing tries again under the saved port (a changed port loads under the new one)
      const unloaded = kind === "listen" ? undefined : await d.switch.load?.();
      let out: AgentsChangeAnswer;
      if (unloaded !== undefined) out = { ok: false, reason: unloaded };
      else if (kind === "on") out = await serial(() => changeOn(now));
      else if (kind === "continue") out = await serial(() => changeContinue(now));
      else if (kind === "listen") out = await serial(() => changeListen(now, parsed.change as Extract<AgentsChange, { kind: "listen" }>, parsed.loginToken));
      else if (kind === "create") out = await changeCreate(now, parsed.change);
      else if (kind === "widen") out = await changeWiden(now, parsed.change);
      else if (kind === "limits") out = await changeLimits(now, parsed.change);
      else if (kind === "extend") out = await changeExtend(now, parsed.change);
      else if (kind === "rotate") out = await changeRotate(now, parsed.change);
      else if (kind === "remote_on") out = await serial(() => changeRemoteOn(now));
      else if (kind === "client_add") out = await serial(() => changeClientAdd(now, parsed.change as Extract<AgentsChange, { kind: "client_add" }>));
      else out = { ok: false, reason: "bad_request" };
      if (out.ok) logEvent("agent_owner_change", { action: parsed.change.kind, state: "ok" });
      return answer(out);
    } catch {
      flush();
      logEvent("agent_owner_change", { action: parsed.change.kind, reason: "failed" });
      return answer({ ok: false, reason: "failed" });
    }
  }
  return { state, message, change };
}
