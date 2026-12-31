// w114e39fb-b6a: request service, the client's side (design 1.1-1.3, 3.3, 4.1-4.3, 5.2-5.5; A17, A30).
// Every method takes the Caller first, asks policy.ts on every call and injects all reads of sessions,
// work state, clock and herdr. The caller of the service only maps the typed result to HTTP.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  AGENT_API_BASE, ALL_CLIENTS_RETRY_AFTER_SECONDS, ASSIGNMENT_REQUEST_SCHEMA, CURSOR_MAX, IDEMPOTENCY_KEY_MAX, IDEMPOTENCY_KEY_RE,
  NEW_REQUESTS_DAY_ALL, OPEN_REQUESTS_ALL, POLL_AFTER_OPEN_SECONDS,
  PROBLEM_STATUS, REQUEST_ID_RE, SESSIONS_LIMIT_DEFAULT, SESSIONS_LIMIT_MAX, SESSIONS_LIMIT_MIN, SESSION_ID_RE,
  checkAssignmentText, normalizeAssignmentRequest, validateValue,
  type AgentValidationError, type ProblemCode,
} from "../../shared/agentapi.ts";
import { isSessionName } from "../ids.ts";
import type { CliSession } from "../herdr/cli.ts";
import { checkContinuity, continuityNow, type Eligibility, type StatDir } from "./identity.ts";
import { callerActive, decide, type PolicyCaller, type PolicyDecision } from "./policy.ts";
import {
  acceptedView, activeReleases, cleanWork, requestStatusView, stateOf,
  type AssignmentAcceptedView, type RequestStatusView, type RequestWorkFacts, type SessionItemView,
  type SessionsPageView,
} from "./views.ts";
import type { AgentAuditInput, AgentSession, AgentStore, RequestContent, RequestRecord, StoredRequestRecord, StoreReason } from "./store.ts";

export type { AssignmentAcceptedView, RequestResultView, RequestStatusView, RequestWorkFacts, SessionItemView, SessionsPageView } from "./views.ts";

export const REQUEST_PENDING_TTL_MS = 72 * 60 * 60 * 1000;
export const BUSY_RETRY_AFTER_SECONDS = POLL_AFTER_OPEN_SECONDS;
const LIMIT_RETRY_AFTER_SECONDS = 60;
const BACKLOG_RETRY_AFTER_SECONDS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DENIAL_AUDIT_PER_HOUR = 20;
const CORRELATION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const INTEGRATION_RE = /^int_[A-Za-z0-9_-]{22}$/;

export type AgentCaller = Extract<PolicyCaller, { kind: "client" }>;

export interface CancelRunningInput {
  caller: AgentCaller;
  requestId: string;
  correlationId: string;
  now: number;
}
export type CancelRunningAnswer =
  | { ok: true; status: 200 | 202 }
  | { ok: false; code: ProblemCode; retryAfterSeconds?: number };
export type CancelRunning = (input: CancelRunningInput) => CancelRunningAnswer | Promise<CancelRunningAnswer>;

export type AgentAuditWriter = (input: AgentAuditInput) => unknown;

export interface AgentServiceDeps {
  readonly store: AgentStore;
  readonly now: () => number;
  /** Current login fingerprint (64 hex) of the logged-in browser; undefined while paused. */
  readonly loginFp: () => string | undefined;
  readonly home: string;
  readonly uid?: number;
  readonly stat?: StatDir;
  /** The host's own `herdr session list`, never the merged hub list. */
  readonly sessions: () => readonly CliSession[] | Promise<readonly CliSession[]>;
  /** Eligibility word for a stored session (B6 wires eligibleNow with the live host facts). */
  readonly eligible: (session: AgentSession) => Eligibility;
  /** Work state and counted progress for a request's assignment; never agent-written text. */
  readonly work: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined;
  /** false = the finished request has nothing to release (release.ts). Absent = not known, so: something. */
  readonly releasable?: (record: StoredRequestRecord) => boolean;
  /** B6b: cancel a queued or delivered request (design 4.3, A10, A11). */
  readonly cancelRunning?: CancelRunning;
  /** Audit sink; defaults to store.appendAudit. */
  readonly audit?: AgentAuditWriter;
  /** Test seam for the correlation id; production uses randomUUID(). */
  readonly newCorrelation?: () => string;
}

export interface ServiceOk<T> {
  readonly ok: true;
  readonly correlationId: string;
  readonly status: 200 | 202;
  readonly value: T;
  /** Only an idempotent replay sets this to true (B7 adds Idempotency-Replayed: true). */
  readonly replayed?: true;
}
export interface ServiceError {
  readonly ok: false;
  readonly correlationId: string;
  readonly status: number;
  readonly code: ProblemCode;
  readonly errors?: readonly AgentValidationError[];
  /** Set for 429 limits and for A30 503 busy; B7 sends Retry-After. */
  readonly retryAfterSeconds?: number;
}
export type ServiceResult<T> = ServiceOk<T> | ServiceError;

export interface AgentService {
  listSessions(caller: PolicyCaller, limit?: number, cursor?: string): Promise<ServiceResult<SessionsPageView>>;
  submit(caller: PolicyCaller, sid: string, key: string, body: unknown): Promise<ServiceResult<AssignmentAcceptedView>>;
  getRequest(caller: PolicyCaller, id: string): Promise<ServiceResult<RequestStatusView>>;
  cancel(caller: PolicyCaller, id: string): Promise<ServiceResult<RequestStatusView>>;
  selfRevoke(caller: PolicyCaller): Promise<ServiceResult<{ revoked: true }>>;
}

const sha256Hex = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
const isSafeInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Canonical payload digest (design 5.3): SHA-256 of the normalised content, defaults filled, prefixed v1. */
export function assignmentPayloadDigest(c: RequestContent): string {
  return sha256Hex(`v1\n${JSON.stringify({ brief: c.brief, expectedOutcome: c.expectedOutcome, priority: c.priority, review: c.review, title: c.title })}`);
}

/** [w114e39fb-b6af] A31: close a record whose work is done or cancelled. Done wins over a cancel mark (stateOf);
 *  a cancelled record gets its `stopped` word per A11. Pure; B6b calls the same function in its tick. */
export function settle(record: StoredRequestRecord, work: RequestWorkFacts, now: number): StoredRequestRecord | undefined {
  if (record.phase === "closed") return undefined;
  const state = stateOf(record, work);
  if (state !== "completed" && state !== "cancelled") return undefined;
  // A34: only dispatched work, or a recorded cancel, closes as cancelled; an approved one left to recovery.
  if (state === "cancelled" && record.phase !== "dispatched" && record.cancel === null) return undefined;
  let cancel = record.cancel;
  if (state === "cancelled" && cancel !== null) {
    const stopped = cancel.effect === "withdrawn" || cancel.effect === "dequeued" ? "confirmed"
      : cancel.effect === "stop_requested" && work.stopReported === true ? "reported" : "no";
    if (cancel.stopped !== stopped) cancel = { ...cancel, stopped };
  }
  return { ...record, rev: record.rev + 1, phase: "closed", outcome: state, closedAt: now, cancel };
}

export function createAgentService(d: AgentServiceDeps): AgentService {
  const denialSecond = new Map<string, number>();
  const denialTimes = new Map<string, number[]>();

  const clockNow = (): number | undefined => {
    try {
      const t = d.now();
      return isSafeInt(t) ? t : undefined;
    } catch { return undefined; }
  };
  const loginFpNow = (): string | undefined => {
    try {
      const fp = d.loginFp();
      return typeof fp === "string" ? fp : undefined;
    } catch { return undefined; }
  };
  const newCorrelation = (): string => {
    try {
      const c = d.newCorrelation !== undefined ? d.newCorrelation() : randomUUID();
      if (typeof c === "string" && CORRELATION_RE.test(c)) return c;
    } catch { /* fall through */ }
    return randomUUID();
  };
  const audit = (input: AgentAuditInput): void => {
    try {
      if (d.audit !== undefined) d.audit(input);
      else d.store.appendAudit(input, input.at);
    } catch { /* audit never breaks an answer */ }
  };
  const cleanField = (v: unknown, max: number, re?: RegExp): string | undefined => {
    if (typeof v !== "string" || v.length < 1 || v.length > max) return undefined;
    if (/[\x00-\x1f\x7f]/.test(v) || v.includes("hrat_")) return undefined;
    if (re !== undefined && !re.test(v)) return undefined;
    return v;
  };
  /** A17/A32: at most one denial line per integration, reason and second, and 20 an hour. */
  const denialAudit = (
    event: "auth_denied" | "denial", reason: string, action: string,
    fields: { integration?: unknown; session?: unknown; request?: unknown; via?: unknown },
    now: number, correlationId: string,
  ): void => {
    const f: Record<string, string> = {};
    const integration = cleanField(fields.integration, 64, INTEGRATION_RE);
    if (integration !== undefined) f.integration = integration;
    const session = cleanField(fields.session, 64, SESSION_ID_RE);
    if (session !== undefined) f.session = session;
    const request = cleanField(fields.request, 64, REQUEST_ID_RE);
    if (request !== undefined) f.request = request;
    if (fields.via === "rest" || fields.via === "mcp") f.via = fields.via;
    f.action = action;
    f.reason = reason;
    const key = `${integration ?? "unknown"}|${reason}`;
    const second = Math.floor(now / 1000);
    if (denialSecond.get(key) === second) return;
    denialSecond.set(key, second);
    const times = (denialTimes.get(key) ?? []).filter((t) => now - t < HOUR_MS);
    if (times.length >= DENIAL_AUDIT_PER_HOUR) {
      denialTimes.set(key, times);
      return;
    }
    times.push(now);
    denialTimes.set(key, times);
    audit({ at: now, event, correlationId, fields: f });
  };
  const err = (correlationId: string, code: ProblemCode, extra?: { errors?: readonly AgentValidationError[]; retryAfterSeconds?: number }): ServiceError => ({
    ok: false, correlationId, status: PROBLEM_STATUS[code], code,
    ...(extra?.errors !== undefined ? { errors: extra.errors } : {}),
    ...(extra?.retryAfterSeconds !== undefined ? { retryAfterSeconds: extra.retryAfterSeconds } : {}),
  });
  const ok = <T>(correlationId: string, status: 200 | 202, value: T, replayed?: true): ServiceOk<T> => ({
    ok: true, correlationId, status, value, ...(replayed === true ? { replayed: true as const } : {}),
  });

  const requireClient = (
    caller: PolicyCaller, action: string, now: number, correlationId: string,
  ): { caller: AgentCaller } | { error: ServiceError } => {
    const obj = caller !== null && typeof caller === "object" ? caller as unknown as Record<string, unknown> : undefined;
    if (obj === undefined || obj.kind !== "client" || !callerActive(d.store, caller, loginFpNow(), now)) {
      denialAudit("auth_denied", "invalid", action, { integration: obj?.integration, via: obj?.via }, now, correlationId);
      return { error: err(correlationId, "invalid-credential") };
    }
    return { caller: caller as AgentCaller };
  };
  const deny = (
    caller: AgentCaller, action: string, decision: PolicyDecision,
    fields: { session?: unknown; request?: unknown }, now: number, correlationId: string,
  ): ServiceError => {
    const base = { integration: caller.integration, via: caller.via, ...fields };
    if (decision === "scope") {
      denialAudit("denial", "scope", action, base, now, correlationId);
      return err(correlationId, "insufficient-scope");
    }
    if (decision === "fresh_login") {
      denialAudit("auth_denied", "fresh_login", action, base, now, correlationId);
      return err(correlationId, "invalid-credential");
    }
    denialAudit("denial", "not_found", action, base, now, correlationId);
    return err(correlationId, "not-found");
  };
  const storeFailure = (reason: StoreReason, correlationId: string): ServiceError => {
    if (reason === "backlog-full") return err(correlationId, "backlog-full", { retryAfterSeconds: BACKLOG_RETRY_AFTER_SECONDS });
    if (reason === "missing") return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    return err(correlationId, "internal");
  };
  const continuityDeps = () => ({
    store: d.store,
    home: d.home,
    ...(d.stat !== undefined ? { stat: d.stat } : {}),
    now: d.now,
    ...(d.uid !== undefined ? { uid: d.uid } : {}),
    list: d.sessions,
  });
  const readContinuity = async (sid: string) => {
    try { return await checkContinuity(sid, continuityDeps()); } catch { return "not_ready" as const; }
  };
  type WorkRead = { ok: true; facts: RequestWorkFacts } | { ok: false };
  const readWorkFor = (record: StoredRequestRecord): WorkRead => {
    if (record.phase === "closed") return { ok: true, facts: {} };
    const assignment = record.approval?.assignment;
    if (typeof assignment !== "string" || !/^[0-9a-f]{8}$/.test(assignment)) return { ok: true, facts: {} };
    let session: AgentSession | undefined;
    try { session = d.store.integrations()?.sessions.find((s) => s.sid === record.sid); } catch { session = undefined; }
    if (session === undefined) return { ok: false };
    try {
      const raw = d.work(session, assignment);
      if (raw === undefined || raw === null) return { ok: false };
      const facts = cleanWork(raw);
      // A31: dispatched work needs a real work state; {} or an unknown state is unreadable, never running.
      if (record.phase === "dispatched" && facts.state === undefined) return { ok: false };
      return { ok: true, facts };
    } catch { return { ok: false }; }
  };
  type Prepared = { ok: true; record: StoredRequestRecord; work: RequestWorkFacts } | { ok: false; error: ServiceError };
  const prepareRecord = (record: StoredRequestRecord, now: number, correlationId: string): Prepared => {
    if (record.phase === "closed") return { ok: true, record, work: {} };
    const w = readWorkFor(record);
    if (!w.ok) {
      if (record.phase === "dispatched") {
        return { ok: false, error: err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS }) };
      }
      return { ok: true, record, work: {} };
    }
    const head = settle(record, w.facts, now);
    if (head === undefined) return { ok: true, record, work: w.facts };
    const wr = d.store.updateRequest(head);
    if (!wr.ok) {
      if (wr.reason === "stale" || wr.reason === "not_found") {
        const fresh = d.store.request(record.id);
        if (fresh !== undefined && fresh.phase === "closed") return { ok: true, record: fresh, work: {} };
        return { ok: false, error: err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS }) };
      }
      return { ok: false, error: storeFailure(wr.reason, correlationId) };
    }
    audit({
      at: now, event: "request_closed", correlationId,
      fields: {
        integration: head.integration, session: head.sid, request: head.id,
        ...(head.approval?.assignment !== undefined ? { assignment: head.approval.assignment } : {}),
        state: head.outcome ?? "needs_inspection",
      },
    });
    return { ok: true, record: head, work: {} };
  };
  const canListResults = (caller: AgentCaller, record: StoredRequestRecord, continuity: "same", now: number): boolean =>
    decide(caller, "listResults", { store: d.store, loginFp: loginFpNow(), continuity, requestId: record.id }, now) === "allow";
  const statusFor = (
    caller: AgentCaller, record: StoredRequestRecord, work: RequestWorkFacts, continuity: "same", now: number,
  ): RequestStatusView =>
    requestStatusView(record, work, canListResults(caller, record, continuity, now),
      // asked only when the answer depends on it: it walks the history
      stateOf(record, work) === "completed" && activeReleases(record).length === 0 ? d.releasable?.(record) ?? true : true);

  type RequestAuth =
    | { ok: true; caller: AgentCaller; record: StoredRequestRecord; work: RequestWorkFacts; continuity: "same"; now: number }
    | { ok: false; error: ServiceError };
  const authorizeRequest = async (
    caller: PolicyCaller, action: "getRequest" | "cancelRequest", requestId: string, correlationId: string,
  ): Promise<RequestAuth> => {
    const now0 = clockNow();
    if (now0 === undefined) return { ok: false, error: err(correlationId, "internal") };
    const pre = requireClient(caller, action, now0, correlationId);
    if ("error" in pre) return { ok: false, error: pre.error };
    const c = pre.caller;
    const first = typeof requestId === "string" && REQUEST_ID_RE.test(requestId) ? d.store.request(requestId) : undefined;
    if (first === undefined || first.integration !== c.integration) {
      const decision = decide(c, action, { store: d.store, loginFp: loginFpNow(), continuity: "same", requestId }, now0);
      return { ok: false, error: deny(c, action, decision, { request: requestId }, now0, correlationId) };
    }
    const continuity = await readContinuity(first.sid);
    const now = clockNow();
    if (now === undefined) return { ok: false, error: err(correlationId, "internal") };
    const pre2 = requireClient(caller, action, now, correlationId);
    if ("error" in pre2) return { ok: false, error: pre2.error };
    const c2 = pre2.caller;
    const current = d.store.request(requestId);
    if (current === undefined || current.integration !== c2.integration || current.sid !== first.sid) {
      const decision = decide(c2, action, { store: d.store, loginFp: loginFpNow(), continuity: "same", requestId }, now);
      return { ok: false, error: deny(c2, action, decision, { request: requestId }, now, correlationId) };
    }
    const fields = { session: current.sid, request: requestId };
    if (continuity === "not_ready") {
      // A30: the caller's own request in a granted, not ended session is 503 busy, not 404.
      const wouldAllow = decide(c2, action, { store: d.store, loginFp: loginFpNow(), continuity: "same", requestId }, now);
      if (wouldAllow === "allow") return { ok: false, error: err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS }) };
      return { ok: false, error: deny(c2, action, wouldAllow, fields, now, correlationId) };
    }
    const decision = decide(c2, action, { store: d.store, loginFp: loginFpNow(), continuity, requestId }, now);
    if (decision !== "allow") return { ok: false, error: deny(c2, action, decision, fields, now, correlationId) };
    const prep = prepareRecord(current, now, correlationId);
    if (!prep.ok) return { ok: false, error: prep.error };
    return { ok: true, caller: c2, record: prep.record, work: prep.work, continuity: "same", now };
  };

  const parseCursor = (raw: string, integration: string): { n: string; s: string } | undefined => {
    let obj: unknown;
    try {
      const text = Buffer.from(raw, "base64url").toString("utf8");
      obj = JSON.parse(text);
    } catch { return undefined; }
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return undefined;
    const o = obj as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length !== 4 || !keys.includes("v") || !keys.includes("i") || !keys.includes("n") || !keys.includes("s")) return undefined;
    if (o.v !== 1 || o.i !== integration) return undefined;
    if (typeof o.n !== "string" || o.n.length < 1 || o.n.length > 100 || /[\x00-\x1f\x7f]/.test(o.n)) return undefined;
    if (typeof o.s !== "string" || !SESSION_ID_RE.test(o.s)) return undefined;
    return { n: o.n, s: o.s };
  };
  const makeCursor = (integration: string, n: string, s: string): string =>
    Buffer.from(JSON.stringify({ v: 1, i: integration, n, s }), "utf8").toString("base64url");

  const nextRequestId = (): string => {
    for (let i = 0; i < 8; i++) {
      const id = `req_${randomBytes(16).toString("base64url")}`;
      if (REQUEST_ID_RE.test(id) && d.store.request(id) === undefined) return id;
    }
    throw new Error("agent service: could not generate a unique request id");
  };
  const retryAfterDay = (requests: readonly StoredRequestRecord[], now: number, match?: (r: StoredRequestRecord) => boolean): number => {
    let oldest: number | undefined;
    for (const r of requests) {
      if (match !== undefined && !match(r)) continue;
      if (now - r.createdAt >= DAY_MS) continue;
      if (oldest === undefined || r.createdAt < oldest) oldest = r.createdAt;
    }
    if (oldest === undefined) return LIMIT_RETRY_AFTER_SECONDS;
    return Math.max(1, Math.ceil((oldest + DAY_MS - now) / 1000));
  };

  const storeReady = (): boolean => {
    try { return d.store.offReason() === undefined; } catch { return false; }
  };

  async function listSessionsInner(
    correlationId: string, caller: PolicyCaller, limitInput?: number, cursor?: string,
  ): Promise<ServiceResult<SessionsPageView>> {
    const now0 = clockNow();
    if (now0 === undefined) return err(correlationId, "internal");
    if (!storeReady()) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const pre = requireClient(caller, "listSessions", now0, correlationId);
    if ("error" in pre) return pre.error;

    const limit = limitInput === undefined ? SESSIONS_LIMIT_DEFAULT : limitInput;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < SESSIONS_LIMIT_MIN || limit > SESSIONS_LIMIT_MAX) {
      return err(correlationId, "bad-request");
    }
    let after: { n: string; s: string } | undefined;
    if (cursor !== undefined) {
      if (typeof cursor !== "string" || cursor.length < 1 || cursor.length > CURSOR_MAX) return err(correlationId, "bad-request");
      after = parseCursor(cursor, pre.caller.integration);
      if (after === undefined) return err(correlationId, "bad-request");
    }

    let listed: readonly CliSession[];
    try {
      const got = await d.sessions();
      listed = Array.isArray(got) ? got : [];
    } catch { listed = []; }

    const now = clockNow();
    if (now === undefined) return err(correlationId, "internal");
    const pre2 = requireClient(caller, "listSessions", now, correlationId);
    if ("error" in pre2) return pre2.error;
    const c = pre2.caller;
    const ints = d.store.integrations();
    if (ints === undefined) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const integration = ints.integrations.find((i) => i.id === c.integration);
    if (integration === undefined) return err(correlationId, "internal");

    const entries: { name: string; sid: string; item: SessionItemView }[] = [];
    let sawScope = false;
    for (const grant of integration.grants) {
      const sess = ints.sessions.find((s) => s.sid === grant.sid);
      if (sess === undefined || sess.endedAt !== null || !isSessionName(sess.name)) continue;
      if (!grant.scopes.includes("sessions:read")) { sawScope = true; continue; }
      const cont = continuityNow(sess.sid, listed, {
        store: d.store, home: d.home, ...(d.stat !== undefined ? { stat: d.stat } : {}),
        now: d.now, ...(d.uid !== undefined ? { uid: d.uid } : {}),
      });
      const decision = decide(c, "listSessions", { store: d.store, loginFp: loginFpNow(), continuity: cont, sid: sess.sid }, now);
      if (decision === "scope") { sawScope = true; continue; }
      if (decision !== "allow") continue;
      let readiness: "ready" | "not_ready" = "not_ready";
      if (cont === "same") {
        try { if (d.eligible(sess) === "ready") readiness = "ready"; } catch { readiness = "not_ready"; }
      }
      const actions: ("submit")[] = decide(c, "createAssignment", {
        store: d.store, loginFp: loginFpNow(), continuity: cont, sid: sess.sid,
      }, now) === "allow" ? ["submit"] : [];
      entries.push({ name: sess.name, sid: sess.sid, item: { id: sess.sid, name: sess.name, readiness, actions } });
    }
    if (entries.length === 0 && sawScope) {
      denialAudit("denial", "scope", "listSessions", { integration: c.integration, via: c.via }, now, correlationId);
      return err(correlationId, "insufficient-scope");
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0);
    const rest = after === undefined ? entries : entries.filter((x) => x.name > after.n || (x.name === after.n && x.sid > after.s));
    const page = rest.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rest.length > limit && last !== undefined ? makeCursor(c.integration, last.name, last.sid) : null;
    return ok(correlationId, 200, { items: page.map((p) => p.item), nextCursor });
  }

  async function submitInner(
    correlationId: string, caller: PolicyCaller, sid: string, key: string, bodyInput: unknown,
  ): Promise<ServiceResult<AssignmentAcceptedView>> {
    const now0 = clockNow();
    if (now0 === undefined) return err(correlationId, "internal");
    if (!storeReady()) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const pre = requireClient(caller, "createAssignment", now0, correlationId);
    if ("error" in pre) return pre.error;
    const c = pre.caller;

    if (typeof key !== "string" || key.length === 0) return err(correlationId, "idempotency-key-required");
    if (key.length > IDEMPOTENCY_KEY_MAX || !IDEMPOTENCY_KEY_RE.test(key)) return err(correlationId, "bad-request");

    const normalized = normalizeAssignmentRequest(bodyInput);
    const schemaErrors = validateValue(ASSIGNMENT_REQUEST_SCHEMA, normalized);
    if (schemaErrors.length > 0) return err(correlationId, "invalid-content", { errors: schemaErrors });
    const checked = checkAssignmentText(normalized);
    if (!checked.ok) return err(correlationId, "invalid-content", { errors: checked.errors });
    const raw = normalized as Record<string, unknown>;
    const content: RequestContent = {
      title: checked.value.title,
      brief: checked.value.brief,
      expectedOutcome: checked.value.expectedOutcome,
      priority: raw.priority === "low" ? "low" : "normal",
      review: raw.review === true,
    };
    const payload = assignmentPayloadDigest(content);
    const keyHash = sha256Hex(key);

    // A28/A32: ask policy before the first await, with continuity "same"; ask again after it.
    const decisionBefore = decide(c, "createAssignment", { store: d.store, loginFp: loginFpNow(), continuity: "same", sid }, now0);
    if (decisionBefore !== "allow") return deny(c, "createAssignment", decisionBefore, { session: sid }, now0, correlationId);
    const continuity = await readContinuity(sid);
    const now = clockNow();
    if (now === undefined) return err(correlationId, "internal");
    const pre2 = requireClient(caller, "createAssignment", now, correlationId);
    if ("error" in pre2) return pre2.error;
    const c2 = pre2.caller;

    // ---- sync block: key lookup, authorization/policy, limits and record write (3.3) ----
    const existing = d.store.requestByKey(c2.integration, sid, keyHash);
    if (existing !== undefined) {
      const samePayload = existing.payload === payload;
      if (continuity === "not_ready") {
        // A30: a replayed key in a granted, not ended session answers 503 busy, not 404.
        const wouldAllow = decide(c2, "createAssignment", { store: d.store, loginFp: loginFpNow(), continuity: "same", sid }, now);
        if (wouldAllow === "allow") {
          if (samePayload) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
          return err(correlationId, "idempotency-conflict");
        }
        return deny(c2, "createAssignment", wouldAllow, { session: sid }, now, correlationId);
      }
      const decision = decide(c2, "createAssignment", { store: d.store, loginFp: loginFpNow(), continuity, sid }, now);
      if (decision !== "allow") return deny(c2, "createAssignment", decision, { session: sid }, now, correlationId);
      if (!samePayload) return err(correlationId, "idempotency-conflict");
      const prep = prepareRecord(existing, now, correlationId);
      if (!prep.ok) return prep.error;
      return ok(correlationId, 202, acceptedView(prep.record, prep.work, AGENT_API_BASE), true);
    }

    if (continuity === "not_ready") {
      // A30 also covers a replayed key whose record became a tombstone (<90 days).
      const wouldAllow = decide(c2, "createAssignment", { store: d.store, loginFp: loginFpNow(), continuity: "same", sid }, now);
      if (wouldAllow === "allow") {
        const tomb = d.store.tombstone(c2.integration, sid, keyHash, now);
        if (tomb !== undefined) {
          if (tomb.payload === payload) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
          return err(correlationId, "idempotency-conflict");
        }
      }
    }
    const decision = decide(c2, "createAssignment", { store: d.store, loginFp: loginFpNow(), continuity, sid }, now);
    if (decision !== "allow") return deny(c2, "createAssignment", decision, { session: sid }, now, correlationId);

    const tomb = d.store.tombstone(c2.integration, sid, keyHash, now);
    if (tomb !== undefined) {
      return tomb.payload === payload
        ? err(correlationId, "idempotency-key-expired")
        : err(correlationId, "idempotency-conflict");
    }

    // session-not-ready (eligibleNow) is 409; continuity not_ready was already 404/503 above.
    const ints = d.store.integrations();
    if (ints === undefined) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const sess = ints.sessions.find((s) => s.sid === sid);
    const integration = ints.integrations.find((i) => i.id === c2.integration);
    if (sess === undefined || sess.endedAt !== null || integration === undefined) {
      return deny(c2, "createAssignment", "not_found", { session: sid }, now, correlationId);
    }
    let ready: Eligibility = "not_ready";
    try { ready = d.eligible(sess) === "ready" ? "ready" : "not_ready"; } catch { ready = "not_ready"; }
    if (ready !== "ready") {
      denialAudit("denial", "session_not_ready", "createAssignment", { integration: c2.integration, session: sid, via: c2.via }, now, correlationId);
      return err(correlationId, "session-not-ready");
    }

    const allRequests: StoredRequestRecord[] = [];
    for (const r of d.store.requests()) {
      const prep = prepareRecord(r, now, correlationId);
      // A34: one request whose work cannot be read (or whose close could not be written) counts as open
      // and never blocks another client's submission.
      allRequests.push(prep.ok ? prep.record : r);
    }
    const limits = integration.limits;
    const perDayClient = allRequests.filter((r) => r.integration === c2.integration && now - r.createdAt < DAY_MS).length;
    if (perDayClient >= limits.perDay) {
      denialAudit("denial", "per_day", "createAssignment", { integration: c2.integration, session: sid, via: c2.via }, now, correlationId);
      return err(correlationId, "rate-limited", { retryAfterSeconds: retryAfterDay(allRequests, now, (r) => r.integration === c2.integration) });
    }
    const perDayAll = allRequests.filter((r) => now - r.createdAt < DAY_MS).length;
    if (perDayAll >= NEW_REQUESTS_DAY_ALL) {
      denialAudit("denial", "per_day", "createAssignment", { integration: c2.integration, session: sid, via: c2.via }, now, correlationId);
      return err(correlationId, "rate-limited", { retryAfterSeconds: ALL_CLIENTS_RETRY_AFTER_SECONDS });
    }
    const openClient = allRequests.filter((r) => r.integration === c2.integration && r.phase !== "closed").length;
    if (openClient >= limits.open) {
      denialAudit("denial", "open", "createAssignment", { integration: c2.integration, session: sid, via: c2.via }, now, correlationId);
      return err(correlationId, "rate-limited", { retryAfterSeconds: LIMIT_RETRY_AFTER_SECONDS });
    }
    const openAll = allRequests.filter((r) => r.phase !== "closed").length;
    if (openAll >= OPEN_REQUESTS_ALL) {
      denialAudit("denial", "open", "createAssignment", { integration: c2.integration, session: sid, via: c2.via }, now, correlationId);
      return err(correlationId, "rate-limited", { retryAfterSeconds: ALL_CLIENTS_RETRY_AFTER_SECONDS });
    }

    let id: string;
    try { id = nextRequestId(); } catch { return err(correlationId, "internal"); }
    const record: RequestRecord = {
      v: 1, id, rev: 1, integration: c2.integration, sid, createdAt: now, expiresAt: now + REQUEST_PENDING_TTL_MS,
      closedAt: null, key: keyHash, payload, content, phase: "pending", outcome: null, approval: null,
      dispatchAt: null, delivery: null, cancel: null, releases: [],
    };
    let wrote = d.store.createRequest(record);
    if (!wrote.ok && wrote.reason === "exists") {
      // A tombstone older than 90 days still blocks createRequest until maintain prunes it (b6-notes).
      const pruned = d.store.maintain(now);
      if (!pruned.ok) return storeFailure(pruned.reason, correlationId);
      const afterPrune = d.store.requestByKey(c2.integration, sid, keyHash);
      if (afterPrune !== undefined) {
        if (afterPrune.payload === payload) {
          const prep = prepareRecord(afterPrune, now, correlationId);
          if (!prep.ok) return prep.error;
          return ok(correlationId, 202, acceptedView(prep.record, prep.work, AGENT_API_BASE), true);
        }
        return err(correlationId, "idempotency-conflict");
      }
      const tombAfter = d.store.tombstone(c2.integration, sid, keyHash, now);
      if (tombAfter !== undefined) {
        return tombAfter.payload === payload ? err(correlationId, "idempotency-key-expired") : err(correlationId, "idempotency-conflict");
      }
      wrote = d.store.createRequest(record);
    }
    if (!wrote.ok) {
      if (wrote.reason === "backlog-full") {
        denialAudit("denial", "backlog", "createAssignment", { integration: c2.integration, session: sid, via: c2.via }, now, correlationId);
      }
      return storeFailure(wrote.reason, correlationId);
    }
    audit({
      at: now, event: "request_created", correlationId,
      fields: { integration: c2.integration, session: sid, request: id, state: "pending_approval" },
    });
    return ok(correlationId, 202, acceptedView(record, {}, AGENT_API_BASE));
  }

  async function getRequestInner(correlationId: string, caller: PolicyCaller, id: string): Promise<ServiceResult<RequestStatusView>> {
    if (!storeReady()) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const auth = await authorizeRequest(caller, "getRequest", id, correlationId);
    if (!auth.ok) return auth.error;
    try {
      return ok(correlationId, 200, statusFor(auth.caller, auth.record, auth.work, auth.continuity, auth.now));
    } catch { return err(correlationId, "internal"); }
  }

  async function cancelInner(correlationId: string, caller: PolicyCaller, id: string): Promise<ServiceResult<RequestStatusView>> {
    if (!storeReady()) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const auth = await authorizeRequest(caller, "cancelRequest", id, correlationId);
    if (!auth.ok) return auth.error;
    const { caller: c, record, work, continuity, now } = auth;

    if (record.phase === "pending") {
      const head: StoredRequestRecord = {
        ...record,
        rev: record.rev + 1,
        phase: "closed",
        outcome: "cancelled",
        closedAt: now,
        cancel: { at: now, by: "client", effect: "withdrawn", stopped: "confirmed" },
      };
      const wr = d.store.updateRequest(head);
      if (!wr.ok) {
        if (wr.reason === "stale" || wr.reason === "not_found") {
          const fresh = d.store.request(id);
          if (fresh !== undefined && fresh.integration === c.integration && fresh.phase === "closed" && fresh.outcome === "cancelled") {
            try { return ok(correlationId, 200, statusFor(c, fresh, {}, continuity, now)); } catch { return err(correlationId, "internal"); }
          }
          return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
        }
        return storeFailure(wr.reason, correlationId);
      }
      const fresh = d.store.request(id) ?? head;
      audit({
        at: now, event: "request_cancelled", correlationId,
        fields: {
          integration: c.integration, session: record.sid, request: record.id,
          state: "cancelled", reason: "withdrawn", via: c.via,
        },
      });
      audit({
        at: now, event: "request_closed", correlationId, // A34: every closing writes it
        fields: { integration: c.integration, session: record.sid, request: record.id, state: "cancelled", reason: "withdrawn" },
      });
      try { return ok(correlationId, 200, statusFor(c, fresh, {}, continuity, now)); } catch { return err(correlationId, "internal"); }
    }

    if (record.phase === "closed") {
      if (record.outcome === "cancelled") {
        try { return ok(correlationId, 200, statusFor(c, record, work, continuity, now)); } catch { return err(correlationId, "internal"); }
      }
      return err(correlationId, "already-finished");
    }

    if (d.cancelRunning === undefined) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    let answer: CancelRunningAnswer;
    try {
      answer = await d.cancelRunning({ caller: c, requestId: id, correlationId, now });
    } catch { return err(correlationId, "internal"); }
    if (answer === null || typeof answer !== "object") return err(correlationId, "internal");
    if (answer.ok) {
      if (answer.status !== 200 && answer.status !== 202) return err(correlationId, "internal");
      const auth2 = await authorizeRequest(caller, "cancelRequest", id, correlationId);
      if (!auth2.ok) return auth2.error;
      try {
        return ok(correlationId, answer.status, statusFor(auth2.caller, auth2.record, auth2.work, auth2.continuity, auth2.now));
      } catch { return err(correlationId, "internal"); }
    }
    if (typeof answer.code !== "string" || !Object.hasOwn(PROBLEM_STATUS, answer.code)) return err(correlationId, "internal");
    return err(correlationId, answer.code, answer.retryAfterSeconds !== undefined ? { retryAfterSeconds: answer.retryAfterSeconds } : undefined);
  }

  async function selfRevokeInner(correlationId: string, caller: PolicyCaller): Promise<ServiceResult<{ revoked: true }>> {
    const now = clockNow();
    if (now === undefined) return err(correlationId, "internal");
    if (!storeReady()) return err(correlationId, "busy", { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS });
    const pre = requireClient(caller, "revokeCredential", now, correlationId);
    if ("error" in pre) return pre.error;
    const c = pre.caller;
    const decision = decide(c, "revokeCredential", { store: d.store, loginFp: loginFpNow(), credential: c.credential }, now);
    if (decision !== "allow") return deny(c, "revokeCredential", decision, {}, now, correlationId);
    const wr = d.store.revokeCredential(c.integration, c.credential, now);
    let revoked = false;
    try {
      const found = d.store.credential(c.credential);
      revoked = found !== undefined && found.credential.revokedAt !== null;
    } catch { revoked = false; }
    if (!wr.ok && !revoked) return storeFailure(wr.reason, correlationId);
    audit({
      at: now, event: "credential_revoked", correlationId,
      fields: { integration: c.integration, credential: c.credential, reason: wr.ok ? "self" : "self_unsaved", via: c.via },
    });
    if (!wr.ok) return storeFailure(wr.reason, correlationId);
    return ok(correlationId, 200, { revoked: true });
  }

  const guard = async <T>(fn: (correlationId: string) => Promise<ServiceResult<T>>): Promise<ServiceResult<T>> => {
    const correlationId = newCorrelation();
    try { return await fn(correlationId); } catch { return err(correlationId, "internal"); }
  };
  return {
    listSessions: (caller, limit, cursor) => guard((c) => listSessionsInner(c, caller, limit, cursor)),
    submit: (caller, sid, key, body) => guard((c) => submitInner(c, caller, sid, key, body)),
    getRequest: (caller, id) => guard((c) => getRequestInner(c, caller, id)),
    cancel: (caller, id) => guard((c) => cancelInner(c, caller, id)),
    selfRevoke: (caller) => guard((c) => selfRevokeInner(c, caller)),
  };
}
