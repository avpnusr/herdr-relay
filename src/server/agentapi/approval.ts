// w114e39fb-b6b: owner approval, the dispatch gate, cancel and crash recovery
// (design 1.6, 3.1-3.3, 4.1-4.3, 8.3, 9.1-9.3; A7-A14, A23, A27-A29, A31, A34).
// Everything here is synchronous except approve (createOutside awaits its history read) and
// cancelRunning (it waits for an in-flight prompt outcome, A10). The store writes are fsynced.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CliSession } from "../herdr/cli.ts";
import { isSessionName } from "../ids.ts";
import { matchLead } from "../workermatch.ts";
import {
  OTHER_PROJECT_RECORD, UNUSABLE_RECORD, appendQueue, checkBrief, listQueueSessions, queueCliInstalled, queueDir,
  readQueue, readRecord, readTeam, type RecordRead, type Team,
} from "../queuefile.ts";
import { createQueueHistory, type QueueHistory, type QueueHistoryReader } from "../queuehistory.ts";
import { createWorkStore, workDir as defaultWorkDir, type WorkStore } from "../workstore.ts";
import { readPrivateBuffer } from "../privatefile.ts";
import { createWorkWrites } from "../workwrites.ts";
import { BRIEF_MAX_BYTES, ENTRY_ID_RE, EXT_RE, ROLE_RE, isClosed, type Assign, type QueueEntry } from "../../shared/queue.ts";
import {
  APPROVED_UNSENT_PER_SESSION_MAX, BLOB_FOLDER_NEAR_FULL_PERCENT, CANCEL_STOP_PER_MINUTE, REQUEST_ID_RE,
} from "../../shared/agentapi.ts";
import { SESSION_BLOBS_MAX_BYTES } from "../blobstore.ts";
import {
  REQUEST_PENDING_TTL_MS, assignmentPayloadDigest, settle,
  type AgentAuditWriter, type CancelRunning, type CancelRunningAnswer, type CancelRunningInput,
} from "./service.ts";
import type { AgentsAction } from "../../shared/agentui.ts";
import { continuityNow, type StatDir } from "./identity.ts";
import { decide, integrationAllows, type PolicyCaller } from "./policy.ts";
import type { AgentIntegration, AgentSession, AgentStore, RequestContent, RequestRecord, StoredRequestRecord } from "./store.ts";
import { cleanWork, stateOf, type RequestWorkFacts } from "./views.ts";
import type { GateCommit, GateDropRefusal, GateOutcome, OutsideGate } from "../workerqueue.ts";
import type { SessionTree } from "../../shared/protocol.ts";

export const APPROVAL_TTL_MS = REQUEST_PENDING_TTL_MS;
export const POLICY_VERSION = 1;
export const CANCEL_STOP_WINDOW_MS = 60_000;
/** A cancel waits this long for the prompt in flight: above its screen read (3 s) plus agent.prompt (10 s). */
export const CANCEL_WAIT_MS = 20_000;
const SHA_RE = /^[0-9a-f]{64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const LOGIN_FP_RE = /^[0-9a-f]{8}$/;
const ASSIGN_RE = /^[0-9a-f]{8}$/;
const WORK_OP_RE = /^[0-9a-f]{16}$/;
const MAX_QUEUE_SESSIONS = 64;

export type ApprovalOwner = Extract<PolicyCaller, { kind: "owner" }>;
export type ApprovalErrorCode =
  | "bad_request" | "not_found" | "changed" | "off" | "needs_token" | "not_ready" | "limit" | "full"
  | "budget" | "rate" | "busy" | "write_failed" | "failed";
export type OwnerResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: ApprovalErrorCode; readonly reason?: string };

export interface ApproveOptions {
  /** The review wish of the request; no edits in this release, so it must equal the stored content. */
  readonly review: boolean;
  /** Chosen reviewer key (a team member), or null/absent for none. */
  readonly reviewer?: string | null;
  /** "My approval before closing" (queue line `approval: true`). */
  readonly askBeforeClose: boolean;
}
export type ResolveHow = "running" | "again" | "close";
export interface OwnerStopOptions {
  readonly correlationId: string;
  readonly now: number;
}
export interface OwnerStopResult { readonly status: 200 | 202 }
export type DropUnsentScope = { readonly integration: string } | { readonly session: string } | "all";

export interface ApprovalDeps {
  readonly store: AgentStore;
  readonly home: string;
  readonly now: () => number;
  readonly loginFp: () => string | undefined;
  readonly uid?: number;
  readonly gid?: number;
  readonly stat?: StatDir;
  readonly work: WorkStore;
  readonly workDir?: string;
  readonly history?: QueueHistoryReader;
  readonly record?: (session: string) => RecordRead;
  readonly team?: (session: string) => ({ ok: true } & Team) | { ok: false; why: string };
  readonly tree: (session: string) => SessionTree | undefined;
  readonly prompt: (session: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }) => Promise<void>;
  readonly paused?: (session: string, pane: string) => boolean;
  readonly pausedSessions?: () => Set<string> | undefined;
  readonly promptLimiter?: { takeLogin(fp: string): boolean; takeGlobal(): boolean };
  readonly assigns?: (session: string) => { assigns: RequestRecordQueueAssigns; incomplete: boolean } | Promise<{ assigns: RequestRecordQueueAssigns; incomplete: boolean } | undefined> | undefined;
  readonly hasQueueCli?: () => boolean;
  readonly workAudit?: (event: string, fields: Record<string, string | number>, login?: string) => void;
  /** Synchronous host session list (the host's own, never the merged hub list) for continuityNow. */
  readonly listed: () => readonly CliSession[];
  readonly sessions?: () => readonly { name: string; state: string }[];
  readonly workFacts?: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined;
  /** Optional lock/readiness seam: true when the API is loaded and the listen lock is ours. */
  readonly ready?: () => boolean;
  readonly isContainer?: (session: string) => boolean;
  readonly newAssignment?: () => string;
  readonly newCorrelation?: () => string;
  readonly audit?: AgentAuditWriter;
  readonly cancelWaitMs?: number;
}
// Structural alias for workwrites' AssignHistory (the assignments the history read returned).
export type RequestRecordQueueAssigns = Assign[];

export interface ApproveResult {
  readonly record: StoredRequestRecord;
  readonly assignment: string | null;
  readonly task?: string;
}
export interface DropUnsentResult { dropped: number; pending: number; expired: number; failed: number }
export interface RecoveryResult { settled: number; closed: number; held: number; dropped: number; pending: number; failed: number }

export interface AgentApproval {
  readonly gate: OutsideGate;
  readonly cancelRunning: CancelRunning;
  approve(owner: ApprovalOwner, requestId: string, rev: number, digest: string, options: ApproveOptions): Promise<OwnerResult<ApproveResult>>;
  reject(owner: ApprovalOwner, requestId: string, rev: number): Promise<OwnerResult<ApproveResult>>;
  /** The held and unconfirmed buttons. */
  resolve(owner: ApprovalOwner, requestId: string, rev: number, how: ResolveHow): Promise<OwnerResult<ApproveResult>>;
  /** [w114e39fb-b8a] The owner's Stop: by owner, owner login, never mode final; drops an unsent entry. */
  ownerStop(owner: ApprovalOwner, requestId: string, options: OwnerStopOptions): Promise<OwnerResult<OwnerStopResult>>;
  /** [w114e39fb-b8af] Contract `actions` for this record: the same checks the owner actions apply. */
  ownerActions(record: StoredRequestRecord, now?: number): AgentsAction[];
  dropUnsent(scope: DropUnsentScope, reason?: "login_changed"): DropUnsentResult;
  /** At start, before the first tick: an approved request with an unreadable history is held (B2). */
  recover(session?: string): RecoveryResult;
  tick(session?: string): RecoveryResult;
  reviewAllowed(session: string, requestId: string): boolean;
}

const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
const isSafeInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** The client's part of the approval (shown on the page; the browser sends it back). */
export function approvalRequestDigest(
  record: Pick<StoredRequestRecord, "id" | "integration" | "sid">,
  content: RequestContent,
  integrationRev: number,
): string {
  const body = {
    v: 1, kind: "request", requestId: record.id, integration: record.integration, integrationRev,
    sid: record.sid, target: "lead", title: content.title, brief: content.brief,
    expectedOutcome: content.expectedOutcome, priority: content.priority, review: content.review,
    policyVersion: POLICY_VERSION,
  };
  return sha256(`v1\n${JSON.stringify(body)}`);
}

/** The full approval digest stored with the owner's choices (design 9.1). */
export function approvalDigest(
  record: Pick<StoredRequestRecord, "id" | "integration" | "sid" | "expiresAt">,
  content: RequestContent,
  integrationRev: number,
  closeApproval: boolean,
  reviewer: string | null,
): string {
  const body = {
    v: 1, kind: "approval", requestId: record.id, integration: record.integration, integrationRev,
    sid: record.sid, target: "lead", title: content.title, brief: content.brief,
    expectedOutcome: content.expectedOutcome, priority: content.priority, review: content.review,
    reviewer: reviewer ?? null, closeApproval, policyVersion: POLICY_VERSION, expiresAt: record.expiresAt,
  };
  return sha256(`v1\n${JSON.stringify(body)}`);
}

const dayFolderBytes = (dir: string): number | undefined => {
  let names: string[];
  try { names = readdirSync(dir); } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? 0 : undefined; }
  let total = 0;
  for (const name of names) {
    try {
      const st = lstatSync(join(dir, name));
      if (st.isFile()) total += st.size;
      if (total > SESSION_BLOBS_MAX_BYTES) return total;
    } catch { /* a temp renamed meanwhile */ }
  }
  return total;
};

export function createApproval(d: ApprovalDeps): AgentApproval {
  const uid = d.uid ?? process.getuid?.() ?? 0;
  const gid = d.gid ?? process.getgid?.() ?? 0;
  const dir = queueDir(d.home);
  const workDir = d.workDir ?? defaultWorkDir(d.home);
  const history: QueueHistoryReader = d.history ?? createQueueHistory({ dir, ...(d.uid !== undefined ? { uid: d.uid } : {}) });
  const audit: AgentAuditWriter = (input) => {
    try {
      if (d.audit !== undefined) d.audit(input);
      else d.store.appendAudit(input, input.at);
    } catch { /* audit never breaks an answer */ }
  };
  const newCorrelation = (): string => {
    try {
      const c = d.newCorrelation !== undefined ? d.newCorrelation() : randomUUID();
      if (typeof c === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(c)) return c;
    } catch { /* fall through */ }
    return randomUUID();
  };
  const clock = (): number | undefined => {
    try { const t = d.now(); return isSafeInt(t) ? t : undefined; } catch { return undefined; }
  };
  const loginFpNow = (): string | undefined => {
    try { const fp = d.loginFp(); return typeof fp === "string" && HEX64_RE.test(fp) ? fp : undefined; } catch { return undefined; }
  };
  const emit = (event: string, cid: string, fields: Record<string, string | number | boolean>, at?: number): void => {
    const t = at ?? clock();
    if (t === undefined) return;
    audit({ at: t, event, correlationId: cid, fields });
  };
  const flushIfUnsaved = (): void => {
    try { if (d.store.unsaved()) d.store.flush(); } catch { /* an owed write retries next time */ }
  };
  const storeReady = (): boolean => {
    try {
      if (d.store.offReason() !== undefined) return false;
      const ints = d.store.integrations();
      if (ints === undefined || ints.on !== true) return false;
      return true;
    } catch { return false; }
  };
  /** Loaded, on or off: enough to take work away. */
  const loadedStore = (): boolean => {
    try { return d.store.offReason() === undefined && d.store.integrations() !== undefined; } catch { return false; }
  };
  const gateReady = (): boolean => {
    try {
      if (!storeReady()) return false;
      if (d.ready !== undefined && d.ready() !== true) return false;
      const ints = d.store.integrations();
      const fp = loginFpNow();
      return ints !== undefined && fp !== undefined && ints.loginFp === fp;
    } catch { return false; }
  };
  const sessionOfSid = (sid: string): AgentSession | undefined => {
    try { return d.store.integrations()?.sessions.find((s) => s.sid === sid); } catch { return undefined; }
  };
  const storedByName = (name: string): AgentSession | undefined => {
    // ended ids stay in the list: the live session of this name first
    try {
      const all = d.store.integrations()?.sessions.filter((s) => s.name === name) ?? [];
      return all.find((s) => s.endedAt === null) ?? all[0];
    } catch { return undefined; }
  };
  const recordOf = (session: string): RecordRead => {
    try {
      if (d.record !== undefined) return d.record(session);
      const stored = storedByName(session);
      return stored === undefined ? UNUSABLE_RECORD : readRecord(dir, session, stored.dir, uid);
    } catch { return UNUSABLE_RECORD; }
  };
  const teamOf = (session: string): ({ ok: true } & Team) | { ok: false; why: string } => {
    try {
      if (d.team !== undefined) return d.team(session);
      const stored = storedByName(session);
      if (stored === undefined) return { ok: false, why: "no team record" };
      return readTeam(stored.dir, session, { uid });
    } catch { return { ok: false, why: "state unreadable" }; }
  };
  const listedNow = (): readonly CliSession[] | undefined => {
    try {
      const l = d.listed();
      return Array.isArray(l) ? l : undefined;
    } catch { return undefined; }
  };
  const continuityDeps = () => ({
    store: d.store, home: d.home, now: d.now,
    ...(d.stat !== undefined ? { stat: d.stat } : {}),
    ...(d.uid !== undefined ? { uid: d.uid } : {}),
  });
  const continuityFor = (sid: string): "same" | "not_ready" | "ended" => {
    const listed = listedNow();
    if (listed === undefined) return "not_ready";
    try { return continuityNow(sid, listed, continuityDeps()); } catch { return "not_ready"; }
  };
  const hasCli = (): boolean => {
    try { return d.hasQueueCli !== undefined ? d.hasQueueCli() === true : queueCliInstalled(d.home); } catch { return false; }
  };
  const assignsFn = d.assigns ?? (async (session: string) => {
    try {
      const h = await history(session);
      return { assigns: h.assigns, incomplete: h.incomplete || h.readFailed };
    } catch { return undefined; }
  });
  const works = createWorkWrites({
    dir, work: d.work, workDir,
    record: recordOf, team: teamOf, tree: d.tree, prompt: d.prompt,
    ...(d.paused !== undefined ? { paused: d.paused } : {}),
    ...(d.pausedSessions !== undefined ? { pausedSessions: d.pausedSessions } : {}),
    ...(d.promptLimiter !== undefined ? { promptLimiter: d.promptLimiter } : {}),
    assigns: assignsFn,
    sessions: d.sessions ?? (() => (listedNow() ?? []).map((s) => ({ name: s.name, state: s.running ? "running" : "stopped" }))),
    hasQueueCli: hasCli,
    ...(d.isContainer !== undefined ? { isContainer: d.isContainer } : {}),
    now: d.now, uid, gid,
    ...(d.workAudit !== undefined ? { audit: d.workAudit } : {}),
  });

  /** Record ids committed and without an outcome yet. */
  const inFlight = new Set<string>();
  /** In-flight ids whose work was withdrawn meanwhile: "unsent" must not return them to approved. */
  const voided = new Map<string, "switched_off" | "integration_revoked" | "session_ended" | "login_changed">();
  const switchedOn = (): boolean => {
    try { return d.store.integrations()?.on === true; } catch { return false; }
  };
  /** undefined: unreadable, which is not "nothing recorded" (A31). */
  const factsOf = (session: AgentSession | undefined, assignment: string | undefined): RequestWorkFacts | undefined => {
    if (d.workFacts === undefined || session === undefined || assignment === undefined) return {};
    try {
      const raw = d.workFacts(session, assignment);
      return raw === undefined || raw === null ? undefined : cleanWork(raw);
    } catch { return undefined; }
  };

  type ApproveCore = { readonly ok: true; readonly content: RequestContent; readonly integration: AgentIntegration; readonly stored: AgentSession }
    | { readonly ok: false; readonly code: ApprovalErrorCode; readonly reason?: string };
  const approveCore = (rec: StoredRequestRecord, now: number): ApproveCore => {
    if (!storeReady()) return { ok: false, code: "off", reason: "store" };
    if (!gateReady()) return { ok: false, code: "not_ready", reason: "paused" };
    if (rec.phase !== "pending") return { ok: false, code: "changed", reason: "already_decided" };
    const content = d.store.requestContent(rec.id);
    if (content === undefined || assignmentPayloadDigest(content) !== rec.payload) {
      return { ok: false, code: "changed", reason: "text" };
    }
    const ints = d.store.integrations();
    const integration = ints?.integrations.find((i) => i.id === rec.integration);
    if (ints === undefined || integration === undefined || integration.revokedAt !== null || now >= integration.expiresAt) {
      return { ok: false, code: "changed", reason: "integration" };
    }
    const stored = sessionOfSid(rec.sid);
    if (stored === undefined) return { ok: false, code: "not_ready", reason: "session" };
    const continuity = continuityFor(rec.sid);
    if (continuity === "ended") return { ok: false, code: "changed", reason: "session_ended" };
    if (continuity !== "same") return { ok: false, code: "not_ready", reason: "session" };
    if (!integrationAllows(d.store, rec.integration, rec.sid, "requests:create", loginFpNow(), continuity, now)) {
      return { ok: false, code: "changed", reason: "grant" };
    }
    const near = workLogNearFull(stored.name);
    if (near === undefined) return { ok: false, code: "write_failed", reason: "work_log" };
    if (near) return { ok: false, code: "full", reason: "work_log_full" };
    const full = blobFolderFull(stored.name);
    if (full === undefined) return { ok: false, code: "write_failed", reason: "blob_folder" };
    if (full) return { ok: false, code: "full", reason: "blobs_full" };
    const unsent = d.store.requests().filter((r) => r.sid === rec.sid && (r.phase === "approved" || r.phase === "dispatching"));
    if (unsent.length >= APPROVED_UNSENT_PER_SESSION_MAX) return { ok: false, code: "full", reason: "approved_unsent" };
    return { ok: true, content, integration, stored };
  };
  type ResolveBase = { readonly ok: true; readonly facts: RequestWorkFacts | undefined }
    | { readonly ok: false; readonly code: ApprovalErrorCode; readonly reason?: string };
  const resolveBase = (rec: StoredRequestRecord): ResolveBase => {
    if (!storeReady()) return { ok: false, code: "off", reason: "store" };
    const facts = factsOf(sessionOfSid(rec.sid), rec.approval?.assignment);
    if (rec.phase !== "held" && (rec.phase !== "dispatched" || stateOf(rec, facts ?? {}) !== "needs_inspection")) {
      return { ok: false, code: "changed", reason: "already_decided" };
    }
    return { ok: true, facts };
  };
  const runningWork = (rec: StoredRequestRecord) => {
    const name = sessionOfSid(rec.sid)?.name;
    const id = rec.approval?.assignment;
    if (name === undefined || id === undefined) return undefined;
    return liveQueue(name)?.assigns.find((x) => x.id === id || x.entryId === id) ?? historyHas(historyFor(name), id);
  };
  const runningAccepted = (rec: StoredRequestRecord): boolean => {
    const work = runningWork(rec);
    return work !== undefined && work.dropped !== true && (work.sentAt !== undefined || work.doneAt !== undefined);
  };
  const againContentOk = (rec: StoredRequestRecord): boolean => {
    const content = d.store.requestContent(rec.id);
    return content !== undefined && assignmentPayloadDigest(content) === rec.payload;
  };
  const stopAccepted = (rec: StoredRequestRecord): boolean => {
    if (!loadedStore()) return false;
    if (rec.phase !== "approved" && rec.phase !== "dispatching" && rec.phase !== "dispatched") return false;
    if (rec.cancel !== null && rec.cancel.effect === "stop_requested") return false;
    const stored = sessionOfSid(rec.sid);
    if (stored === undefined || !isSessionName(stored.name)) return false;
    const assignment = rec.approval?.assignment;
    return typeof assignment === "string" && ASSIGN_RE.test(assignment);
  };
  const ownerActions = (rec: StoredRequestRecord, nowArg?: number): AgentsAction[] => {
    const now = isSafeInt(nowArg) ? nowArg : clock();
    if (now === undefined || rec === null || typeof rec !== "object") return [];
    const out: AgentsAction[] = [];
    if (rec.phase === "pending") {
      if (approveCore(rec, now).ok) out.push("approve");
      if (storeReady()) out.push("reject");
    }
    const base = resolveBase(rec);
    if (base.ok) {
      if (runningAccepted(rec)) out.push("running");
      if (rec.cancel === null && base.facts !== undefined && againContentOk(rec)) out.push("again");
      out.push("close");
    }
    if (stopAccepted(rec)) out.push("stop");
    return out;
  };

  const requireOwner = (owner: ApprovalOwner, action: string, now: number): OwnerResult<never> | undefined => {
    const decision = decide(owner, action, {}, now);
    if (decision === "allow") return undefined;
    if (decision === "fresh_login") return { ok: false, code: "needs_token", reason: "fresh_login" };
    return { ok: false, code: "bad_request", reason: "owner" };
  };

  const validateRequestIdRev = (id: unknown, rev: unknown): OwnerResult<never> | undefined => {
    if (typeof id !== "string" || !REQUEST_ID_RE.test(id)) return { ok: false, code: "bad_request", reason: "id" };
    if (typeof rev !== "number" || !isSafeInt(rev) || rev < 1) return { ok: false, code: "bad_request", reason: "rev" };
    return undefined;
  };

  const updateHead = (head: StoredRequestRecord): boolean => {
    try { return d.store.updateRequest(head).ok; } catch { return false; }
  };
  const dropEntry = (session: string, entryId: string, now: number): boolean => {
    try { return appendQueue(dir, session, { t: "drop", id: entryId, ts: now, by: "lead" }) === "ok"; } catch { return false; }
  };
  /** The queue's "may have been typed, never again" (A36). */
  const markSent = (session: string, entryId: string, now: number): boolean => {
    try { return appendQueue(dir, session, { t: "sent", id: entryId, ts: now }) === "ok"; } catch { return false; }
  };
  const liveQueue = (session: string) => {
    try {
      const r = readQueue(dir, session);
      return r !== undefined && r.state === "ok" ? r.q : undefined;
    } catch { return undefined; }
  };
  const openEntryOf = (session: string, assignment: string): QueueEntry | undefined => {
    const q = liveQueue(session);
    if (q === undefined) return undefined;
    return q.entries.find((e) => e.id === assignment && e.dropped !== true && !isClosed(e) && e.sentAt === undefined);
  };
  const liveEntryOf = (session: string, assignment: string): QueueEntry | undefined => {
    const q = liveQueue(session);
    if (q === undefined) return undefined;
    return q.entries.find((e) => e.id === assignment);
  };
  const historyFor = (session: string): QueueHistory | undefined => {
    try { return history.readSync(session); } catch { return undefined; }
  };
  const historyHas = (h: QueueHistory | undefined, assignment: string) =>
    h?.assigns.find((a) => a.id === assignment || a.entryId === assignment);
  const historyComplete = (h: QueueHistory | undefined): boolean =>
    h !== undefined && !h.readFailed && !h.incomplete;
  const workLogNearFull = (session: string): boolean | undefined => {
    try {
      const r = d.work.read(session);
      return r.ok ? r.nearFull : undefined;
    } catch { return undefined; }
  };
  const blobFolderFull = (session: string): boolean | undefined => {
    try {
      const used = dayFolderBytes(join(workDir, session, "blobs"));
      if (used === undefined) return undefined;
      return used * 100 > SESSION_BLOBS_MAX_BYTES * BLOB_FOLDER_NEAR_FULL_PERCENT;
    } catch { return undefined; }
  };

  const closeRecord = (
    record: StoredRequestRecord, outcome: "completed" | "cancelled" | "expired" | "failed" | "rejected",
    at: number, cid: string, reason: string, specific: { event: string; fields?: Record<string, string | number | boolean> } | undefined,
    cancel?: StoredRequestRecord["cancel"],
  ): StoredRequestRecord | undefined => {
    const head: StoredRequestRecord = {
      ...record, rev: record.rev + 1, phase: "closed", outcome, closedAt: at,
      ...(cancel !== undefined ? { cancel } : {}),
    };
    if (!updateHead(head)) return undefined;
    const fields = {
      integration: head.integration, session: head.sid, request: head.id,
      ...(head.approval?.assignment !== undefined ? { assignment: head.approval.assignment } : {}),
      state: outcome,
    };
    if (specific !== undefined) {
      // the store's table has no assignment on request_expired and no state on owner_denied
      const own: Record<string, string | number | boolean> = { ...fields, ...(specific.fields ?? {}) };
      if (specific.event === "request_expired") delete own.assignment;
      if (specific.event === "owner_denied") delete own.state;
      emit(specific.event, cid, own, at);
    }
    emit("request_closed", cid, { ...fields, reason }, at);
    return head;
  };
  const toPending = (
    record: StoredRequestRecord, at: number, cid: string, reason: string, clearCancel = false,
  ): StoredRequestRecord | undefined => {
    const head: StoredRequestRecord = {
      ...record, rev: record.rev + 1, phase: "pending", outcome: null, closedAt: null, approval: null,
      dispatchAt: null, delivery: null, expiresAt: at + REQUEST_PENDING_TTL_MS,
      ...(clearCancel ? { cancel: null } : {}),
    };
    if (!updateHead(head)) return undefined;
    emit("dispatch_refused", cid, {
      integration: head.integration, session: head.sid, request: head.id,
      ...(record.approval?.assignment !== undefined ? { assignment: record.approval.assignment } : {}),
      reason, state: "pending_approval",
    }, at);
    return head;
  };
  const holdRecord = (
    record: StoredRequestRecord, at: number, cid: string, reason: string, assignment?: string,
  ): StoredRequestRecord | undefined => {
    const head: StoredRequestRecord = {
      ...record, rev: record.rev + 1, phase: "held", outcome: null, closedAt: null,
    };
    if (!updateHead(head)) return undefined;
    emit("request_held", cid, {
      integration: head.integration, session: head.sid, request: head.id,
      ...(assignment !== undefined ? { assignment } : head.approval?.assignment !== undefined ? { assignment: head.approval.assignment } : {}),
      state: "needs_inspection", reason,
    }, at);
    return head;
  };
  const expireRecord = (
    record: StoredRequestRecord, at: number, cid: string, reason: string,
  ): StoredRequestRecord | undefined => {
    return closeRecord(record, "expired", at, cid, reason, { event: "request_expired", fields: { reason } });
  };

  // ---- approval / rejection ----------------------------------------------------------------

  async function approve(
    owner: ApprovalOwner, requestId: string, rev: number, digest: string, options: ApproveOptions,
  ): Promise<OwnerResult<ApproveResult>> {
    const cid = newCorrelation();
    try {
      const now = clock();
      if (now === undefined) return { ok: false, code: "failed", reason: "clock" };
      const who = requireOwner(owner, "approveRequest", now);
      if (who !== undefined) return who;
      const arg = validateRequestIdRev(requestId, rev);
      if (arg !== undefined) return arg;
      if (typeof digest !== "string" || !HEX64_RE.test(digest)) return { ok: false, code: "bad_request", reason: "digest" };
      if (options === null || typeof options !== "object" || typeof options.review !== "boolean" || typeof options.askBeforeClose !== "boolean") {
        return { ok: false, code: "bad_request", reason: "options" };
      }
      const reviewerRaw = options.reviewer ?? null;
      if (reviewerRaw !== null && (typeof reviewerRaw !== "string" || !ROLE_RE.test(reviewerRaw))) {
        return { ok: false, code: "bad_request", reason: "reviewer" };
      }
      const reviewer = reviewerRaw === null ? null : reviewerRaw;
      if (!storeReady()) return { ok: false, code: "off", reason: "store" };
      if (!gateReady()) return { ok: false, code: "not_ready", reason: "paused" };
      const rec0 = d.store.request(requestId);
      if (rec0 === undefined) return { ok: false, code: "not_found" };
      if (rec0.rev !== rev) return { ok: false, code: "changed", reason: "already_decided" };
      const core = approveCore(rec0, now);
      if (!core.ok) {
        if (core.reason === "text") {
          const held = holdRecord(rec0, now, cid, "corrupt");
          if (held !== undefined) flushIfUnsaved();
        }
        return core;
      }
      const content = core.content;
      if (options.review !== content.review) return { ok: false, code: "changed", reason: "review" };
      const integration = core.integration;
      const shown = approvalRequestDigest(rec0, content, integration.rev);
      if (digest !== shown) return { ok: false, code: "changed", reason: "digest" };
      const stored = core.stored;
      let assignment = "";
      for (let i = 0; i < 32; i++) {
        const candidate = d.newAssignment !== undefined ? d.newAssignment() : randomBytes(4).toString("hex");
        if (typeof candidate !== "string" || !ASSIGN_RE.test(candidate)) continue;
        const taken = d.store.requests().some((r) => r.approval?.assignment === candidate)
          || liveQueue(stored.name)?.entries.some((e) => e.id === candidate)
          || d.work.isOwnerEntry(stored.name, candidate);
        if (!taken) { assignment = candidate; break; }
      }
      if (assignment === "") return { ok: false, code: "failed", reason: "assignment_id" };
      const expiresAt = now + APPROVAL_TTL_MS;
      const finalDigest = approvalDigest({ ...rec0, expiresAt }, content, integration.rev, options.askBeforeClose, reviewer);
      let commitError: OwnerResult<never> | undefined;
      let committed = false;
      const commitHook = (): boolean => {
        try {
          const t = clock();
          if (t === undefined) { commitError = { ok: false, code: "failed", reason: "clock" }; return false; }
          if (!storeReady()) { commitError = { ok: false, code: "off", reason: "store" }; return false; }
          if (!gateReady()) { commitError = { ok: false, code: "not_ready", reason: "paused" }; return false; }
          const fresh = d.store.request(requestId);
          if (fresh === undefined) { commitError = { ok: false, code: "not_found" }; return false; }
          if (fresh.rev !== rev || fresh.phase !== "pending") { commitError = { ok: false, code: "changed", reason: "already_decided" }; return false; }
          const cNow = d.store.requestContent(requestId);
          if (cNow === undefined || assignmentPayloadDigest(cNow) !== fresh.payload) {
            holdRecord(fresh, t, cid, "corrupt");
            commitError = { ok: false, code: "changed", reason: "text" };
            return false;
          }
          const iNow = d.store.integrations();
          const intNow = iNow?.integrations.find((x) => x.id === fresh.integration);
          if (iNow === undefined || intNow === undefined || intNow.revokedAt !== null || t >= intNow.expiresAt) {
            commitError = { ok: false, code: "changed", reason: "integration" };
            return false;
          }
          if (approvalRequestDigest(fresh, cNow, intNow.rev) !== digest) {
            commitError = { ok: false, code: "changed", reason: "digest" };
            return false;
          }
          const cont = continuityFor(fresh.sid);
          if (cont === "ended") { commitError = { ok: false, code: "changed", reason: "session_ended" }; return false; }
          if (cont !== "same") { commitError = { ok: false, code: "not_ready", reason: "session" }; return false; }
          if (!integrationAllows(d.store, fresh.integration, fresh.sid, "requests:create", loginFpNow(), cont, t)) {
            commitError = { ok: false, code: "changed", reason: "grant" };
            return false;
          }
          const unsent = d.store.requests().filter((r) => r.sid === fresh.sid && (r.phase === "approved" || r.phase === "dispatching"));
          if (unsent.length >= APPROVED_UNSENT_PER_SESSION_MAX) { commitError = { ok: false, code: "full", reason: "approved_unsent" }; return false; }
          const nr = workLogNearFull(stored.name);
          if (nr === undefined) { commitError = { ok: false, code: "write_failed", reason: "work_log" }; return false; }
          if (nr) { commitError = { ok: false, code: "full", reason: "work_log_full" }; return false; }
          const bf = blobFolderFull(stored.name);
          if (bf === undefined) { commitError = { ok: false, code: "write_failed", reason: "blob_folder" }; return false; }
          if (bf) { commitError = { ok: false, code: "full", reason: "blobs_full" }; return false; }
          const head: StoredRequestRecord = {
            ...fresh, rev: fresh.rev + 1, phase: "approved", expiresAt,
            approval: {
              digest: finalDigest, at: t, login: owner.login, assignment,
              closeApproval: options.askBeforeClose, reviewer,
            },
            dispatchAt: null, delivery: null, cancel: null,
          };
          const w = d.store.updateRequest(head);
          if (!w.ok) {
            commitError = w.reason === "stale" || w.reason === "not_found"
              ? { ok: false, code: "changed", reason: "already_decided" }
              : { ok: false, code: "write_failed", reason: "record" };
            return false;
          }
          committed = true;
          return true;
        } catch {
          commitError = { ok: false, code: "failed", reason: "commit" };
          return false;
        }
      };
      const res = await works.createOutside({
        session: stored.name, id: assignment, requestId, label: integration.label,
        title: content.title, text: content.brief,
        ...(content.expectedOutcome !== "" ? { expect: content.expectedOutcome } : {}),
        priority: content.priority, approval: options.askBeforeClose, review: reviewer,
        commit: commitHook,
      });
      const fresh = d.store.request(requestId);
      const entryPresent = liveQueue(stored.name)?.entries.some((e) => e.id === assignment && e.ext === requestId) === true;
      const announce = (): void => {
        emit("request_approved", cid, {
          integration: rec0.integration, session: rec0.sid, request: rec0.id, assignment, state: "queued",
        }, now);
        emit("owner_approved", cid, {
          integration: rec0.integration, session: rec0.sid, request: rec0.id, assignment, state: "queued",
        }, now);
        emit("dispatch_queued", cid, {
          integration: rec0.integration, session: rec0.sid, request: rec0.id, assignment, state: "queued",
        }, now);
      };
      if (res.ok) {
        if (!committed && !(fresh !== undefined && fresh.phase === "approved" && fresh.approval?.assignment === assignment)) {
          return commitError ?? { ok: false, code: "changed", reason: "approval" };
        }
        announce();
        flushIfUnsaved();
        const after = d.store.request(requestId) ?? fresh;
        return { ok: true, value: { record: after!, assignment, task: `w${assignment}` } };
      }
      if (committed && entryPresent && fresh !== undefined && fresh.phase === "approved") {
        announce();
        return { ok: true, value: { record: fresh, assignment, task: `w${assignment}` } };
      }
      if (commitError !== undefined) {
        flushIfUnsaved();
        return commitError;
      }
      // The commit hook accepted but createOutside failed: re-read the queue for the id; absent = back to pending.
      const cur = d.store.request(requestId);
      if (cur !== undefined && cur.phase === "approved" && cur.approval?.assignment === assignment) {
        toPending(cur, now, cid, res.code === "full" ? "queue_full" : "create_failed");
      }
      flushIfUnsaved();
      const code: ApprovalErrorCode = res.code === "full" ? "full"
        : res.code === "no_cli" ? "not_ready"
          : res.code === "member" || res.code === "leaving" || res.code === "foreign" || res.code === "joining" ? "bad_request"
            : res.code === "not_found" ? "not_found"
              : res.code === "text" ? "bad_request"
                : res.code === "failed" ? "write_failed" : "failed";
      return { ok: false, code, reason: res.code === "full" ? "queue_full" : res.code };
    } catch {
      flushIfUnsaved();
      return { ok: false, code: "failed", reason: "internal" };
    }
  }

  async function reject(owner: ApprovalOwner, requestId: string, rev: number): Promise<OwnerResult<ApproveResult>> {
    const cid = newCorrelation();
    try {
      const now = clock();
      if (now === undefined) return { ok: false, code: "failed", reason: "clock" };
      const who = requireOwner(owner, "rejectRequest", now);
      if (who !== undefined) return who;
      const arg = validateRequestIdRev(requestId, rev);
      if (arg !== undefined) return arg;
      if (!storeReady()) return { ok: false, code: "off", reason: "store" };
      const rec = d.store.request(requestId);
      if (rec === undefined) return { ok: false, code: "not_found" };
      if (rec.rev !== rev || rec.phase !== "pending") return { ok: false, code: "changed", reason: "already_decided" };
      const head = closeRecord(rec, "rejected", now, cid, "owner", {
        event: "owner_denied", fields: { reason: "owner" },
      });
      if (head === undefined) return { ok: false, code: "write_failed", reason: "record" };
      emit("request_rejected", cid, {
        integration: head.integration, session: head.sid, request: head.id, state: "rejected", reason: "owner",
      }, now);
      flushIfUnsaved();
      return { ok: true, value: { record: head, assignment: null } };
    } catch {
      return { ok: false, code: "failed", reason: "internal" };
    }
  }

  // ---- owner buttons for held --------------------------------------------------------------

  async function resolve(owner: ApprovalOwner, requestId: string, rev: number, how: ResolveHow): Promise<OwnerResult<ApproveResult>> {
    const cid = newCorrelation();
    try {
      const now = clock();
      if (now === undefined) return { ok: false, code: "failed", reason: "clock" };
      const action = how === "running" ? "resolveRunning" : how === "again" ? "resolveAgain" : how === "close" ? "resolveClose" : undefined;
      if (action === undefined) return { ok: false, code: "bad_request", reason: "how" };
      const who = requireOwner(owner, action, now);
      if (who !== undefined) return who;
      const arg = validateRequestIdRev(requestId, rev);
      if (arg !== undefined) return arg;
      const rec = d.store.request(requestId);
      if (rec === undefined) return { ok: false, code: "not_found" };
      if (rec.rev !== rev) return { ok: false, code: "changed", reason: "already_decided" };
      // A8: held, or dispatched with an unconfirmed delivery and nothing recorded (both are needs_inspection)
      const base = resolveBase(rec);
      if (!base.ok) return base;
      const facts = base.facts;
      if (how === "running") {
        // A36: only an assignment that may have been typed can be running
        if (!runningAccepted(rec)) return { ok: false, code: "changed", reason: "no_assignment" };
        const head: StoredRequestRecord = {
          ...rec, rev: rec.rev + 1, phase: "dispatched", delivery: "typed", dispatchAt: rec.dispatchAt ?? now,
        };
        if (!updateHead(head)) return { ok: false, code: "write_failed", reason: "record" };
        emit("owner_decision", cid, {
          integration: head.integration, session: head.sid, request: head.id,
          ...(head.approval?.assignment !== undefined ? { assignment: head.approval.assignment } : {}),
          state: "running", reason: "running",
        }, now);
        flushIfUnsaved();
        return { ok: true, value: { record: head, assignment: head.approval?.assignment ?? null } };
      }
      if (how === "again") {
        if (rec.cancel !== null) return { ok: false, code: "changed", reason: "cancel" }; // A36
        // the same work must not go out twice; "Close" stays the way out
        if (facts === undefined) return { ok: false, code: "busy", reason: "work" };
        if (!againContentOk(rec)) return { ok: false, code: "changed", reason: "text_lost" };
        const head: StoredRequestRecord = {
          ...rec, rev: rec.rev + 1, phase: "pending", outcome: null, closedAt: null, approval: null,
          dispatchAt: null, delivery: null, cancel: null, expiresAt: now + REQUEST_PENDING_TTL_MS,
        };
        if (!updateHead(head)) return { ok: false, code: "write_failed", reason: "record" };
        const stored = sessionOfSid(rec.sid);
        const oldApproval = rec.approval;
        if (stored !== undefined && oldApproval !== null) {
          const open = openEntryOf(stored.name, oldApproval.assignment);
          if (open !== undefined) dropEntry(stored.name, open.id, now);
        }
        emit("owner_decision", cid, {
          integration: head.integration, session: head.sid, request: head.id,
          ...(rec.approval?.assignment !== undefined ? { assignment: rec.approval.assignment } : {}),
          state: "pending_approval", reason: "again",
        }, now);
        flushIfUnsaved();
        return { ok: true, value: { record: head, assignment: null } };
      }
      const head = closeRecord(rec, "failed", now, cid, "owner", {
        event: "owner_decision", fields: { state: "failed", reason: "owner" },
      });
      if (head === undefined) return { ok: false, code: "write_failed", reason: "record" };
      const stored = sessionOfSid(rec.sid);
      const oldApproval2 = rec.approval;
      if (stored !== undefined && oldApproval2 !== null) {
        const open = openEntryOf(stored.name, oldApproval2.assignment);
        if (open !== undefined) dropEntry(stored.name, open.id, now);
      }
      flushIfUnsaved();
      return { ok: true, value: { record: head, assignment: rec.approval?.assignment ?? null } };
    } catch {
      return { ok: false, code: "failed", reason: "internal" };
    }
  }

  // ---- delivery gate -----------------------------------------------------------------------

  interface GateVerdict { verdict: "ok" | "skip" | "wait" | "end"; why: string }
  const OK: GateVerdict = { verdict: "ok", why: "" };
  const verdict = (v: "skip" | "wait" | "end", why: string): GateVerdict => ({ verdict: v, why });
  const lastWhy = new Map<string, { refusal: "end" | "wait"; why: string }>();
  const keyOf = (session: string, id: string): string => `${session}|${id}`;
  const setWhy = (session: string, id: string, refusal: "end" | "wait", why: string): void => {
    const k = keyOf(session, id);
    lastWhy.delete(k);
    lastWhy.set(k, { refusal, why });
    if (lastWhy.size > 512) lastWhy.delete(lastWhy.keys().next().value as string);
  };

  const entryMatches = (record: StoredRequestRecord, entry: QueueEntry): boolean => {
    if (entry.worker !== "lead" || entry.owner !== true) return false;
    if (typeof entry.ext !== "string" || entry.ext !== record.id) return false;
    if (record.approval === null || typeof record.approval.assignment !== "string") return false;
    if (entry.id !== record.approval.assignment) return false;
    if (!ENTRY_ID_RE.test(entry.id)) return false;
    if (entry.task !== `w${entry.id}`) return false;
    return true;
  };

  const integrationRefusal = (record: StoredRequestRecord, now: number): string => {
    try {
      const ints = d.store.integrations();
      if (ints === undefined || !Array.isArray(ints.integrations)) return "integration_revoked";
      const integration = ints.integrations.find((i) => i.id === record.integration);
      if (integration === undefined || integration.revokedAt !== null) return "integration_revoked";
      if (!isSafeInt(integration.expiresAt) || now >= integration.expiresAt) return "integration_expired";
      const session = ints.sessions.find((s) => s.sid === record.sid);
      if (session === undefined || session.endedAt !== null) return "session_ended";
      const grant = integration.grants.find((g) => g.sid === record.sid);
      if (grant === undefined) return "grant_removed";
      if (!grant.scopes.includes("requests:create")) return "grant_removed";
      return "access_changed";
    } catch { return "access"; }
  };

  const gateCheck = (record: StoredRequestRecord, entry: QueueEntry, session: string, expect: "approved" | "dispatching"): GateVerdict => {
    if (!gateReady()) return verdict("skip", "not_ready");
    const now = clock();
    if (now === undefined) return verdict("wait", "clock");
    const ints = d.store.integrations();
    const fp = loginFpNow();
    if (ints === undefined || ints.on !== true || fp === undefined || ints.loginFp !== fp) return verdict("skip", "login");
    if (!entryMatches(record, entry) || sessionOfSid(record.sid)?.name !== session) return verdict("end", "wrong_entry");
    if (d.work.isOwnerEntry(session, entry.id)) return verdict("end", "owner_proof");
    if (record.phase !== expect) return verdict("end", "state");
    if (record.cancel !== null) return verdict("end", "cancel");
    if (!isSessionName(session)) return verdict("end", "session");
    const cont = continuityFor(record.sid);
    if (cont === "ended") return verdict("end", "session_ended");
    if (cont !== "same") return verdict("wait", "session_unreadable");
    if (!integrationAllows(d.store, record.integration, record.sid, "requests:create", fp, cont, now)) {
      return verdict("end", integrationRefusal(record, now));
    }
    if (d.isContainer?.(session) === true) return verdict("end", "container");
    const recRead = recordOf(session);
    if (recRead === null || recRead === UNUSABLE_RECORD || recRead === OTHER_PROJECT_RECORD) return verdict("wait", "team");
    const team = teamOf(session);
    if (!team.ok) return verdict("wait", "team");
    const tree = d.tree(session);
    if (tree === undefined) return verdict("wait", "lead");
    try {
      if (!matchLead(tree, { pane: team.leadPane, terminal: team.leadTerminal }).matches) return verdict("wait", "lead");
    } catch { return verdict("wait", "lead"); }
    if (!hasCli()) return verdict("wait", "cli");
    let paused: Set<string> | undefined;
    try { paused = d.pausedSessions?.(); } catch { paused = undefined; }
    if (paused === undefined || paused.has(session)) return verdict("wait", "budget");
    const content = d.store.requestContent(record.id);
    if (content === undefined || assignmentPayloadDigest(content) !== record.payload) return verdict("end", "content");
    if (record.approval === null) return verdict("end", "approval");
    if (now >= record.expiresAt || record.approval.at + APPROVAL_TTL_MS <= now || record.approval.at > now) {
      return verdict("end", "expired");
    }
    const integration = ints.integrations.find((i) => i.id === record.integration);
    if (integration === undefined) return verdict("end", "integration_revoked");
    const want = approvalDigest(record, content, integration.rev, record.approval.closeApproval, record.approval.reviewer);
    if (want !== record.approval.digest) return verdict("end", "approval_changed");
    try {
      const b = checkBrief(entry.brief, { uid, gid });
      if (!b.ok || b.dir !== recRead.dir || b.task !== entry.task) return verdict("end", "brief");
      const sha = d.work.briefSha(session, entry.id);
      const file = readPrivateBuffer(entry.brief, BRIEF_MAX_BYTES, { requireUid: uid });
      if (sha === undefined || !file.ok || sha256(file.data) !== sha) return verdict("end", "brief");
    } catch { return verdict("end", "brief"); }
    return OK;
  };

  const commit = (session: string, entry: QueueEntry): GateCommit => {
    try {
      if (typeof session !== "string" || entry === null || typeof entry !== "object") return { ok: false, refusal: "end" };
      const now = clock();
      if (now === undefined) {
        setWhy(session, entry.id, "wait", "clock");
        return { ok: false, refusal: "wait" };
      }
      if (!storeReady()) return { ok: false, refusal: "skip" };
      if (!gateReady()) return { ok: false, refusal: "skip" };
      if (typeof entry.ext !== "string" || !EXT_RE.test(entry.ext)) {
        setWhy(session, entry.id, "end", "wrong_entry");
        return { ok: false, refusal: "end" };
      }
      let record: StoredRequestRecord | undefined;
      try { record = d.store.request(entry.ext); } catch { record = undefined; }
      if (record === undefined) {
        setWhy(session, entry.id, "end", "orphan");
        return { ok: false, refusal: "end" };
      }
      // A36: a dispatching mark left by a crash or a lost outcome. Maybe typed: marked sent, never dropped.
      if (((record.phase === "dispatching" && !inFlight.has(record.id)) || (record.phase === "held" && record.dispatchAt !== null))
        && entry.sentAt === undefined && entryMatches(record, entry) && sessionOfSid(record.sid)?.name === session) {
        if (record.phase === "dispatching") holdRecord(record, now, newCorrelation(), "uncertain", entry.id);
        markSent(session, entry.id, now);
        return { ok: false, refusal: "skip" };
      }
      const v = gateCheck(record, entry, session, "approved");
      if (v.verdict !== "ok") {
        if (v.verdict === "end" || v.verdict === "wait") setWhy(session, entry.id, v.verdict, v.why);
        return { ok: false, refusal: v.verdict };
      }
      const head: StoredRequestRecord = { ...record, rev: record.rev + 1, phase: "dispatching", dispatchAt: now };
      const w = d.store.updateRequest(head);
      if (!w.ok) {
        if (w.reason === "stale" || w.reason === "not_found") {
          const fresh = d.store.request(record.id);
          if (fresh === undefined || fresh.phase !== "approved" || fresh.rev !== record.rev) {
            setWhy(session, entry.id, "end", "state");
            return { ok: false, refusal: "end" };
          }
          setWhy(session, entry.id, "wait", "record");
          return { ok: false, refusal: "wait" };
        }
        if (w.reason === "corrupt" || w.reason === "not_a_file" || w.reason === "foreign_owner" || w.reason === "wrong_mode") {
          setWhy(session, entry.id, "end", "content");
          return { ok: false, refusal: "end" };
        }
        setWhy(session, entry.id, "wait", "record");
        return { ok: false, refusal: "wait" };
      }
      inFlight.add(head.id);
      lastWhy.delete(keyOf(session, entry.id));
      emit("dispatch_started", newCorrelation(), {
        integration: head.integration, session: head.sid, request: head.id, assignment: entry.id, state: "queued",
      }, now);
      return { ok: true };
    } catch {
      try { setWhy(session, entry.id, "wait", "throw"); } catch { /* ignore */ }
      return { ok: false, refusal: "wait" };
    }
  };

  const stillAllowed = (entry: QueueEntry): boolean => {
    try {
      if (entry === null || typeof entry !== "object" || typeof entry.ext !== "string" || !EXT_RE.test(entry.ext)) return false;
      if (!gateReady()) return false;
      const record = d.store.request(entry.ext);
      if (record === undefined) return false;
      if (voided.has(record.id)) return false;
      const stored = sessionOfSid(record.sid);
      if (stored === undefined) return false;
      return gateCheck(record, entry, stored.name, "dispatching").verdict === "ok";
    } catch { return false; }
  };

  const waiters = new Map<string, ((out: GateOutcome) => void)[]>();
  /** The outcome of the prompt in flight, or undefined when none came in time. */
  const waitOutcome = (requestId: string): Promise<GateOutcome | undefined> => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), d.cancelWaitMs ?? CANCEL_WAIT_MS);
    timer.unref?.();
    const list = waiters.get(requestId) ?? [];
    list.push((out) => { clearTimeout(timer); resolve(out); });
    waiters.set(requestId, list);
  });
  const resolveWaiters = (requestId: string, out: GateOutcome): void => {
    const list = waiters.get(requestId);
    if (list === undefined) return;
    waiters.delete(requestId);
    for (const w of list) w(out);
  };

  const outcome = (session: string, entry: QueueEntry, out: GateOutcome): void => {
    let ext: string | undefined;
    try {
      if (typeof session !== "string" || entry === null || typeof entry !== "object") return;
      ext = typeof entry.ext === "string" && EXT_RE.test(entry.ext) ? entry.ext : undefined;
      if (out !== "typed" && out !== "unsent" && out !== "unconfirmed") return;
      const record = ext !== undefined ? d.store.request(ext) : undefined;
      const now = clock();
      if (record !== undefined && now !== undefined && entryMatches(record, entry)) {
        if (out === "typed" && record.phase === "dispatching") {
          const head: StoredRequestRecord = { ...record, rev: record.rev + 1, phase: "dispatched", delivery: "typed" };
          if (updateHead(head)) {
            emit("dispatch_done", newCorrelation(), {
              integration: head.integration, session: head.sid, request: head.id, assignment: entry.id,
              state: "running", reason: "typed",
            }, now);
          }
        } else if (out === "unconfirmed" && record.phase === "dispatching") {
          const head: StoredRequestRecord = { ...record, rev: record.rev + 1, phase: "dispatched", delivery: "unconfirmed" };
          if (updateHead(head)) {
            emit("dispatch_done", newCorrelation(), {
              integration: head.integration, session: head.sid, request: head.id, assignment: entry.id,
              state: "needs_inspection", reason: "unconfirmed",
            }, now);
          }
        } else if (out === "unsent" && record.phase === "dispatching"
          && record.cancel === null && (voided.has(record.id) || !switchedOn())) {
          // withdrawn or switched off while the prompt was in flight: the reopened entry goes too
          const why = voided.get(record.id) ?? "switched_off";
          dropEntry(session, entry.id, now);
          if (why === "switched_off" || why === "login_changed") toPending(record, now, newCorrelation(), why);
          else expireRecord(record, now, newCorrelation(), why);
        } else if (out === "unsent" && record.phase === "dispatching") {
          const head: StoredRequestRecord = {
            ...record, rev: record.rev + 1, phase: "approved", delivery: null, dispatchAt: null,
          };
          if (updateHead(head)) {
            emit("dispatch_refused", newCorrelation(), {
              integration: head.integration, session: head.sid, request: head.id, assignment: entry.id,
              reason: "unsent", state: "queued",
            }, now);
          }
        }
      }
      flushIfUnsaved();
    } catch { /* gate callbacks never break the tick */ } finally {
      if (ext !== undefined && (out === "typed" || out === "unsent" || out === "unconfirmed")) {
        inFlight.delete(ext);
        voided.delete(ext);
        resolveWaiters(ext, out);
      }
    }
  };

  const dropped = (session: string, entry: QueueEntry, refusal: GateDropRefusal): void => {
    const cid = newCorrelation();
    try {
      const now = clock();
      if (now === undefined || entry === null || typeof entry !== "object") return;
      const ext = typeof entry.ext === "string" && EXT_RE.test(entry.ext) ? entry.ext : undefined;
      const stored = storedByName(session);
      if (ext === undefined) {
        emit("outside_orphan", cid, {
          ...(stored !== undefined ? { session: stored.sid } : {}),
          ...(ENTRY_ID_RE.test(entry.id) ? { assignment: entry.id } : {}),
          reason: "no_request",
        }, now);
        return;
      }
      const record = d.store.request(ext);
      if (record === undefined) {
        emit("outside_orphan", cid, {
          request: ext,
          ...(stored !== undefined ? { session: stored.sid } : {}),
          ...(ENTRY_ID_RE.test(entry.id) ? { assignment: entry.id } : {}),
          reason: "no_record",
        }, now);
        return;
      }
      if (record.phase !== "closed" && (!entryMatches(record, entry) || sessionOfSid(record.sid)?.name !== session)) {
        emit("outside_orphan", cid, {
          integration: record.integration, session: record.sid, request: record.id, assignment: entry.id,
          reason: "wrong_assignment",
        }, now);
        return;
      }
      const whyKey = keyOf(session, entry.id);
      const info = lastWhy.get(whyKey);
      lastWhy.delete(whyKey);
      if (record.phase === "closed" || record.phase === "held") return;
      if (record.phase === "dispatching") {
        // A7: dispatching with an open entry is always held (C2 removed).
        holdRecord(record, now, cid, "uncertain", entry.id);
        flushIfUnsaved();
        return;
      }
      if (record.phase !== "approved") return;
      if (record.cancel !== null) {
        const eff = record.cancel.effect;
        const cancel = {
          ...record.cancel,
          stopped: eff === "withdrawn" || eff === "dequeued" ? "confirmed" : "no",
        };
        closeRecord(record, "cancelled", now, cid, String(eff ?? "cancel"), {
          event: "request_cancelled", fields: { reason: String(eff ?? "cancel") },
        }, cancel);
        flushIfUnsaved();
        return;
      }
      const why = info?.why ?? "";
      if (refusal === "wait") {
        toPending(record, now, cid, "waited");
        flushIfUnsaved();
        return;
      }
      if (why === "content") {
        holdRecord(record, now, cid, "corrupt");
        flushIfUnsaved();
        return;
      }
      if (why === "expired") {
        expireRecord(record, now, cid, "not_started");
        flushIfUnsaved();
        return;
      }
      if (why === "session_ended") {
        expireRecord(record, now, cid, "session_ended");
        flushIfUnsaved();
        return;
      }
      if (why === "integration_revoked" || why === "integration_expired" || why === "grant_removed") {
        expireRecord(record, now, cid, why);
        flushIfUnsaved();
        return;
      }
      if (why === "approval_changed" || why === "brief" || why === "approval") {
        toPending(record, now, cid, why === "brief" ? "brief" : "changed");
        flushIfUnsaved();
        return;
      }
      // End without a known closed reason: the approval cannot run; return to pending after clearing it.
      const content = d.store.requestContent(record.id);
      if (content === undefined || assignmentPayloadDigest(content) !== record.payload) {
        holdRecord(record, now, cid, "corrupt");
      } else {
        toPending(record, now, cid, "changed");
      }
      flushIfUnsaved();
    } catch { /* gate callbacks never break the tick */ }
  };

  const reviewAllowed = (session: string, requestId: string): boolean => {
    try {
      if (typeof session !== "string" || typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) return false;
      const record = d.store.request(requestId);
      if (record === undefined) return false;
      if (record.approval === null || typeof record.approval.reviewer !== "string" || record.approval.reviewer === "") return false;
      const stored = d.store.integrations()?.sessions.find((s) => s.sid === record.sid);
      if (stored === undefined || stored.name !== session || stored.endedAt !== null) return false;
      return true;
    } catch { return false; }
  };

  const gate: OutsideGate = { ready: gateReady, commit, stillAllowed, outcome, dropped, reviewAllowed };

  // ---- stop limiter and cancelRunning ------------------------------------------------------

  /** [w114e39fb-b8af] Request ids with a Stop prompt being typed (client and owner share it, A10). */
  const stopInFlight = new Set<string>();
  const stopBusy = (): CancelRunningAnswer => ({ ok: false, code: "busy", retryAfterSeconds: 30 });
  const stopTimes: number[] = [];
  const takeStop = (now: number): boolean => {
    while (stopTimes.length > 0 && now - stopTimes[0]! >= CANCEL_STOP_WINDOW_MS) stopTimes.shift();
    if (stopTimes.length >= CANCEL_STOP_PER_MINUTE) return false;
    stopTimes.push(now);
    return true;
  };
  const stopLimiter = { takeLogin: (_fp: string): boolean => true, takeGlobal: (): boolean => takeStop(clock() ?? 0) };

  const busyAnswer = (): CancelRunningAnswer => ({ ok: false, code: "busy", retryAfterSeconds: 30 });

  async function cancelRunning(input: CancelRunningInput): Promise<CancelRunningAnswer> {
    const cid = input.correlationId;
    const { caller, requestId } = input;
    try {
      const now0 = clock();
      if (now0 === undefined) return busyAnswer();
      if (!storeReady()) return busyAnswer();
      const rec0 = d.store.request(requestId);
      if (rec0 === undefined) return { ok: false, code: "not-found" };
      if (rec0.phase === "closed") {
        return rec0.outcome === "cancelled" ? { ok: true, status: 200 } : { ok: false, code: "already-finished" };
      }
      if (rec0.phase === "pending") return { ok: true, status: 200 };
      const stored = sessionOfSid(rec0.sid);
      if (stored === undefined) return busyAnswer();
      const assignment = rec0.approval?.assignment;
      if (typeof assignment !== "string" || !ASSIGN_RE.test(assignment)) return { ok: false, code: "not-found" };
      const now = now0;
      const by = "client" as const;

      // A36: the lead may be working on it, so the mark is saved and the owner decides
      const keepHeld = (record: StoredRequestRecord): CancelRunningAnswer => {
        if (record.cancel !== null) return { ok: true, status: 202 };
        const cancel = { at: now, by, effect: "stop_not_delivered", stopped: "no" };
        const head: StoredRequestRecord = { ...record, rev: record.rev + 1, cancel };
        if (!updateHead(head)) return busyAnswer();
        emit("request_cancelled", cid, {
          integration: head.integration, session: head.sid, request: head.id, assignment,
          state: "needs_inspection", reason: cancel.effect, via: caller.via,
        }, now);
        flushIfUnsaved();
        return { ok: true, status: 202 };
      };
      if (rec0.phase === "held") return keepHeld(rec0);

      if (rec0.phase === "approved") {
        const entry = liveEntryOf(stored.name, assignment);
        if (entry !== undefined && entry.sentAt !== undefined) {
          // Rare race: the tick marked it sent without the record reaching dispatching. Continue to the Stop path.
        } else {
          const cancel = { at: now, by, effect: "dequeued", stopped: "confirmed" };
          const head = closeRecord(rec0, "cancelled", now, cid, "dequeued", {
            event: "request_cancelled", fields: { assignment, reason: "dequeued", via: caller.via },
          }, cancel);
          if (head === undefined) return busyAnswer();
          if (entry !== undefined && entry.dropped !== true && !isClosed(entry)) dropEntry(stored.name, entry.id, now);
          flushIfUnsaved();
          return { ok: true, status: 200 };
        }
      }

      if (rec0.phase === "dispatching") {
        if (!inFlight.has(rec0.id)) {
          // left by a crash or a lost outcome: an unreadable or missing entry says nothing
          const entry = liveEntryOf(stored.name, assignment);
          if (entry === undefined) return busyAnswer();
          if (entry.sentAt === undefined) {
            const held = holdRecord(rec0, now, cid, "uncertain", assignment);
            if (held === undefined) return busyAnswer();
            markSent(stored.name, entry.id, now);
            return keepHeld(held);
          }
          if (rec0.cancel !== null) return { ok: true, status: 202 };
          const marked: StoredRequestRecord = { ...rec0, rev: rec0.rev + 1, cancel: { at: now, by, effect: "stop_not_delivered", stopped: "no" } };
          if (!updateHead(marked)) return busyAnswer();
          return await stopAfterDelivery(marked, stored.name, assignment, caller.via, by, now, cid);
        }
        // A second cancel leaves the Stop to the first (A10: at most once).
        if (rec0.cancel !== null) return { ok: true, status: 202 };
        // A10: write the mark fsynced first; the in-flight prompt outcome decides "dequeued" vs Stop.
        const guard = { at: now, by, effect: "stop_not_delivered", stopped: "no" };
        const marked: StoredRequestRecord = { ...rec0, rev: rec0.rev + 1, cancel: guard };
        if (!updateHead(marked)) return busyAnswer();
        const out = await waitOutcome(rec0.id);
        if (out === undefined) return busyAnswer();
        const cur = d.store.request(requestId);
        if (cur === undefined) return busyAnswer();
        if (cur.phase === "closed") return cur.outcome === "cancelled" ? { ok: true, status: 200 } : { ok: false, code: "already-finished" };
        if (out === "unsent") {
          const cancel = { at: now, by, effect: "dequeued", stopped: "confirmed" };
          const head = closeRecord(cur, "cancelled", now, cid, "dequeued", {
            event: "request_cancelled", fields: { assignment, reason: "dequeued", via: caller.via },
          }, cancel);
          if (head === undefined) return busyAnswer();
          const live = liveEntryOf(stored.name, assignment);
          if (live !== undefined && live.dropped !== true && !isClosed(live) && live.sentAt === undefined) {
            dropEntry(stored.name, live.id, now);
          }
          flushIfUnsaved();
          return { ok: true, status: 200 };
        }
        return await stopAfterDelivery(cur, stored.name, assignment, caller.via, by, now, cid);
      }

      if (rec0.phase === "dispatched") {
        if (rec0.cancel !== null) {
          // Already cancelled: same recorded answer, never a second Stop (A10).
          const eff = rec0.cancel.effect;
          return { ok: true, status: eff === "withdrawn" || eff === "dequeued" ? 200 : 202 };
        }
        // Write the mark fsynced first; gate and hook refuse when it is set.
        const guard = { at: now, by, effect: "stop_not_delivered", stopped: "no" };
        const marked: StoredRequestRecord = { ...rec0, rev: rec0.rev + 1, cancel: guard };
        if (!updateHead(marked)) return busyAnswer();
        return await stopAfterDelivery(marked, stored.name, assignment, caller.via, by, now, cid);
      }
      return busyAnswer();
    } catch {
      return busyAnswer();
    }
  }

  async function stopAfterDelivery(
    base: StoredRequestRecord, session: string, assignment: string, via: "rest" | "mcp",
    by: "client", at: number, cid: string,
  ): Promise<CancelRunningAnswer> {
    const op = sha256(`cancel:${base.id}:${assignment}`).slice(0, 16);
    if (!WORK_OP_RE.test(op)) return busyAnswer();
    if (stopInFlight.has(base.id)) return stopBusy();
    stopInFlight.add(base.id);
    let typed = false;
    try {
      const res = await works.handle(
        { t: "assign.cancel", session, id: assignment, mode: "stop", op } as never,
        { login: "client", limiter: stopLimiter },
      );
      typed = res !== undefined && res.ok === true;
    } catch { typed = false; } finally { stopInFlight.delete(base.id); }
    const cancel = typed
      ? { at, by, effect: "stop_requested", stopped: "no", stopAt: clock() ?? at }
      : { at, by, effect: "stop_not_delivered", stopped: "no" };
    const fresh = d.store.request(base.id) ?? base;
    const head: StoredRequestRecord = { ...fresh, rev: fresh.rev + 1, cancel };
    const wrote = updateHead(head);
    if (wrote) {
      emit("request_cancelled", cid, {
        integration: head.integration, session: head.sid, request: head.id, assignment,
        state: "cancel_requested", reason: cancel.effect, via,
      }, at);
    }
    flushIfUnsaved();
    return { ok: true, status: 202 };
  }

  // [w114e39fb-b8a] owner Stop: uses the owner's login, not the client limiter, never mode final.
  const ownerStopGate = { takeLogin: (_login: string): boolean => true, takeGlobal: (): boolean => true };
  async function ownerStopTyped(
    base: StoredRequestRecord, session: string, assignment: string, owner: ApprovalOwner,
    at: number, cid: string,
  ): Promise<OwnerResult<OwnerStopResult>> {
    const cur = d.store.request(base.id) ?? base;
    if (cur.cancel !== null && cur.cancel.effect === "stop_requested") return { ok: true, value: { status: 202 } };
    if (stopInFlight.has(base.id)) return { ok: false, code: "busy", reason: "stop" };
    let marked = cur;
    if (cur.cancel === null || cur.cancel.effect !== "stop_not_delivered") {
      const guard = { at, by: "owner" as const, effect: "stop_not_delivered", stopped: "no" as const };
      const head: StoredRequestRecord = { ...cur, rev: cur.rev + 1, cancel: guard };
      if (!updateHead(head)) return { ok: false, code: "busy", reason: "record" };
      marked = head;
      flushIfUnsaved();
    }
    const op = sha256(`cancel:${marked.id}:${assignment}`).slice(0, 16);
    if (!WORK_OP_RE.test(op)) return { ok: false, code: "failed", reason: "op" };
    if (stopInFlight.has(base.id)) return { ok: false, code: "busy", reason: "stop" };
    stopInFlight.add(base.id);
    let typed = false;
    try {
      const res = await works.handle(
        { t: "assign.cancel", session, id: assignment, mode: "stop", op } as never,
        { login: owner.login, limiter: ownerStopGate },
      );
      typed = res !== undefined && res.ok === true;
    } catch { typed = false; } finally { stopInFlight.delete(base.id); }
    const fresh = d.store.request(marked.id) ?? marked;
    if (fresh.phase === "closed") {
      flushIfUnsaved();
      return fresh.outcome === "cancelled" ? { ok: true, value: { status: 200 } } : { ok: false, code: "changed", reason: "already_finished" };
    }
    const cancel = typed
      ? { at, by: "owner" as const, effect: "stop_requested", stopped: "no" as const, stopAt: clock() ?? at }
      : { at, by: "owner" as const, effect: "stop_not_delivered", stopped: "no" as const };
    const head: StoredRequestRecord = { ...fresh, rev: fresh.rev + 1, cancel };
    const wrote = updateHead(head);
    if (wrote) {
      emit("request_cancelled", cid, {
        integration: head.integration, session: head.sid, request: head.id, assignment,
        state: "cancel_requested", reason: cancel.effect, via: "browser",
      }, at);
    }
    flushIfUnsaved();
    if (!typed) return { ok: false, code: "busy", reason: "stop_not_delivered" };
    return { ok: true, value: { status: 202 } };
  }

  async function ownerStop(
    owner: ApprovalOwner, requestId: string, options: OwnerStopOptions,
  ): Promise<OwnerResult<OwnerStopResult>> {
    try {
      if (owner === null || typeof owner !== "object" || owner.kind !== "owner"
        || typeof owner.login !== "string" || !LOGIN_FP_RE.test(owner.login)) {
        return { ok: false, code: "bad_request", reason: "owner" };
      }
      if (typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId)) return { ok: false, code: "bad_request", reason: "id" };
      const at = isSafeInt(options?.now) ? options.now : clock();
      if (at === undefined) return { ok: false, code: "failed", reason: "clock" };
      const cid = typeof options?.correlationId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(options.correlationId)
        ? options.correlationId : newCorrelation();
      if (!loadedStore()) return { ok: false, code: "off", reason: "store" };
      const rec0 = d.store.request(requestId);
      if (rec0 === undefined) return { ok: false, code: "not_found" };
      if (rec0.phase === "closed") {
        return rec0.outcome === "cancelled"
          ? { ok: true, value: { status: 200 } }
          : { ok: false, code: "changed", reason: "already_finished" };
      }
      if (rec0.phase === "pending") return { ok: false, code: "changed", reason: "pending" };
      const stored = sessionOfSid(rec0.sid);
      if (stored === undefined || !isSessionName(stored.name)) return { ok: false, code: "not_ready", reason: "session" };
      const assignment = rec0.approval?.assignment;
      if (typeof assignment !== "string" || !ASSIGN_RE.test(assignment)) return { ok: false, code: "not_found" };
      const session = stored.name;
      if (rec0.cancel !== null && rec0.cancel.effect === "stop_requested") return { ok: true, value: { status: 202 } };

      const live = liveEntryOf(session, assignment);
      const hist = historyHas(historyFor(session), assignment);
      const liveOpenUnsent = live !== undefined && live.dropped !== true && !isClosed(live) && live.sentAt === undefined;
      const everSent = live?.sentAt !== undefined || hist?.sentAt !== undefined || rec0.phase === "dispatched";

      // An entry never sent is dropped instead of typing Stop.
      if (liveOpenUnsent && hist?.sentAt === undefined && !inFlight.has(rec0.id)
        && rec0.phase !== "dispatching" && rec0.dispatchAt === null) {
        const cancel = { at, by: "owner" as const, effect: "dequeued", stopped: "confirmed" as const };
        const head = closeRecord(rec0, "cancelled", at, cid, "dequeued", {
          event: "request_cancelled", fields: { assignment, reason: "dequeued", via: "browser" },
        }, cancel);
        if (head === undefined) return { ok: false, code: "write_failed", reason: "record" };
        dropEntry(session, live.id, at);
        flushIfUnsaved();
        return { ok: true, value: { status: 200 } };
      }
      if (rec0.phase === "approved" && !everSent) {
        const cancel = { at, by: "owner" as const, effect: "dequeued", stopped: "confirmed" as const };
        const head = closeRecord(rec0, "cancelled", at, cid, "dequeued", {
          event: "request_cancelled", fields: { assignment, reason: "dequeued", via: "browser" },
        }, cancel);
        if (head === undefined) return { ok: false, code: "write_failed", reason: "record" };
        flushIfUnsaved();
        return { ok: true, value: { status: 200 } };
      }
      if (rec0.phase === "dispatching" && inFlight.has(rec0.id)) {
        if (rec0.cancel === null) {
          const guard = { at, by: "owner" as const, effect: "stop_not_delivered", stopped: "no" as const };
          if (!updateHead({ ...rec0, rev: rec0.rev + 1, cancel: guard })) return { ok: false, code: "busy", reason: "record" };
          flushIfUnsaved();
        }
        const out = await waitOutcome(rec0.id);
        if (out === undefined) return { ok: false, code: "busy", reason: "outcome" };
        const cur = d.store.request(rec0.id);
        if (cur === undefined) return { ok: false, code: "not_found" };
        if (cur.phase === "closed") {
          return cur.outcome === "cancelled"
            ? { ok: true, value: { status: 200 } }
            : { ok: false, code: "changed", reason: "already_finished" };
        }
        if (out === "unsent") {
          const liveNow = liveEntryOf(session, assignment);
          const cancel = { at, by: "owner" as const, effect: "dequeued", stopped: "confirmed" as const };
          const head = closeRecord(cur, "cancelled", at, cid, "dequeued", {
            event: "request_cancelled", fields: { assignment, reason: "dequeued", via: "browser" },
          }, cancel);
          if (head === undefined) return { ok: false, code: "write_failed", reason: "record" };
          if (liveNow !== undefined && liveNow.dropped !== true && !isClosed(liveNow) && liveNow.sentAt === undefined) {
            dropEntry(session, liveNow.id, at);
          }
          flushIfUnsaved();
          return { ok: true, value: { status: 200 } };
        }
        return await ownerStopTyped(cur, session, assignment, owner, at, cid);
      }
      if (rec0.phase === "dispatching" && !inFlight.has(rec0.id)) {
        if (!everSent) {
          // left by a crash: maybe typed; held (A7), never another Stop
          const held = holdRecord(rec0, at, cid, "uncertain", assignment);
          if (held === undefined) return { ok: false, code: "write_failed", reason: "record" };
          if (held.cancel === null) {
            const mark = { ...held, rev: held.rev + 1, cancel: { at, by: "owner" as const, effect: "stop_not_delivered", stopped: "no" as const } };
            updateHead(mark);
          }
          if (live !== undefined) markSent(session, live.id, at);
          flushIfUnsaved();
          return { ok: false, code: "busy", reason: "uncertain" };
        }
      }
      if (rec0.phase === "held") return { ok: false, code: "changed", reason: "held" };
      return await ownerStopTyped(rec0, session, assignment, owner, at, cid);
    } catch {
      flushIfUnsaved();
      return { ok: false, code: "failed", reason: "internal" };
    }
  }

  // ---- recovery, expiry, unsent drops, settle ----------------------------------------------

  const queueSessions = (): string[] => {
    const names: string[] = [];
    try {
      for (const s of d.store.integrations()?.sessions ?? []) if (isSessionName(s.name)) names.push(s.name);
    } catch { /* off */ }
    try {
      for (const n of listQueueSessions(dir)) if (isSessionName(n)) names.push(n);
    } catch { /* none */ }
    return [...new Set(names)].slice(0, MAX_QUEUE_SESSIONS).sort();
  };

  function run(onlySession: string | undefined, atStart: boolean): RecoveryResult {
    const cid = newCorrelation();
    const res: RecoveryResult = { settled: 0, closed: 0, held: 0, dropped: 0, pending: 0, failed: 0 };
    try {
      const now = clock();
      if (now === undefined || !loadedStore()) return res;
      if (!switchedOn()) {
        // nothing unsent survives: the switch may have been written without dropUnsent
        const u = dropUnsent("all");
        return { ...res, dropped: u.dropped, pending: u.pending, closed: u.expired, failed: u.failed };
      }
      // a second process would take the running prompts for left-overs
      if (d.ready !== undefined && d.ready() !== true) return res;
      const requests = d.store.requests();
      const filterName = typeof onlySession === "string" && isSessionName(onlySession) ? onlySession : undefined;
      for (const original of requests) {
        try {
          if (original.phase === "closed") continue;
          const stored = sessionOfSid(original.sid);
          if (filterName !== undefined && stored?.name !== filterName) continue;
          let record = original;
          if (inFlight.has(record.id)) continue; // the outcome decides
          // Ended session: dispatched work is closed as failed (A34), open requests expire (design 6.2).
          if (record.phase !== "held" && record.phase !== "dispatching" && stored !== undefined
            && (stored.endedAt !== null || continuityFor(record.sid) === "ended")) {
            if (record.phase === "dispatched") {
              const h = closeRecord(record, "failed", now, cid, "session_ended", undefined);
              // closed "as failed" is the request's outcome; `failed` counts writes that did not happen
              if (h !== undefined) res.closed++; else res.failed++;
            } else {
              const assignment = record.approval?.assignment;
              if (expireRecord(record, now, cid, "session_ended") !== undefined) {
                res.closed++;
                const open = typeof assignment === "string" ? openEntryOf(stored.name, assignment) : undefined;
                if (open !== undefined && dropEntry(stored.name, open.id, now)) res.dropped++;
              }
            }
            continue;
          }
          // A31: settle done/cancelled work in the tick before recovery decides.
          if (d.workFacts !== undefined && stored !== undefined && record.approval?.assignment !== undefined) {
            let facts: RequestWorkFacts | undefined;
            try { facts = d.workFacts(stored, record.approval.assignment); } catch { facts = undefined; }
            if (facts !== undefined) {
              const head = settle(record, facts, now);
              if (head !== undefined && updateHead(head)) {
                emit("request_closed", cid, {
                  integration: head.integration, session: head.sid, request: head.id,
                  ...(head.approval?.assignment !== undefined ? { assignment: head.approval.assignment } : {}),
                  state: head.outcome ?? "needs_inspection",
                }, now);
                res.closed++;
                res.settled++;
                record = head;
                continue;
              }
            }
          }
          // Expiry: pending at expiresAt; approved 72 h or approval age.
          if (record.phase === "pending" && now >= record.expiresAt) {
            const h = expireRecord(record, now, cid, "not_started");
            if (h !== undefined) { res.closed++; }
            continue;
          }
          if (record.phase === "approved"
            && (now >= record.expiresAt || record.approval === null || now - record.approval.at >= APPROVAL_TTL_MS)) {
            const assignment = record.approval?.assignment;
            const h = expireRecord(record, now, cid, "not_started");
            if (h !== undefined) {
              res.closed++;
              if (stored !== undefined && typeof assignment === "string") {
                const open = openEntryOf(stored.name, assignment);
                if (open !== undefined && dropEntry(stored.name, open.id, now)) res.dropped++;
              }
            }
            continue;
          }
          if (stored === undefined) continue;
          const assignment = record.approval?.assignment;
          if (typeof assignment !== "string" || !ASSIGN_RE.test(assignment)) {
            if (record.phase === "dispatching" || record.phase === "dispatched") {
              if (holdRecord(record, now, cid, "no_entry") !== undefined) res.held++;
            }
            continue;
          }
          // one failed read in a tick says nothing; at start B2 applies
          if (!atStart && liveQueue(stored.name) === undefined) continue;
          const live = liveEntryOf(stored.name, assignment);
          const hist = historyFor(stored.name);
          const assign = historyHas(hist, assignment);
          const liveOpen = live !== undefined && live.dropped !== true && !isClosed(live) && live.sentAt === undefined;
          const liveSent = live !== undefined && live.sentAt !== undefined && live.dropped !== true;
          const historySent = assign !== undefined && assign.sentAt !== undefined;
          if (record.phase === "approved") {
            if (liveOpen) continue; // row A: go on, the gate checks everything again
            if (liveSent) {
              // Inconsistent queue (sent without a dispatching mark): never resend, hold for the owner.
              if (holdRecord(record, now, cid, "uncertain", assignment) !== undefined) res.held++;
              continue;
            }
            if (!historyComplete(hist)) {
              if (!atStart && (hist === undefined || hist.readFailed)) continue;
              if (holdRecord(record, now, cid, "history_unreadable", assignment) !== undefined) res.held++;
              continue;
            }
            // row B: surely not queued, clear the approval and tell the owner to ask again.
            if (toPending(record, now, cid, "relay_stopped") !== undefined) res.pending++;
            // the store takes no pending record without its text (A27): held instead
            else if (holdRecord(record, now, cid, "corrupt", assignment) !== undefined) res.held++;
            continue;
          }
          if (record.phase === "dispatching") {
            if (liveOpen) {
              // A7/A36: dispatching with an open entry is always held; the entry is marked sent.
              if (holdRecord(record, now, cid, "uncertain", assignment) !== undefined) res.held++;
              if (live !== undefined) markSent(stored.name, live.id, now);
              continue;
            }
            if (liveSent || historySent) {
              // row D: sent, maybe typed; never resent.
              const head: StoredRequestRecord = { ...record, rev: record.rev + 1, phase: "dispatched", delivery: "unconfirmed" };
              if (updateHead(head)) {
                emit("dispatch_done", cid, {
                  integration: head.integration, session: head.sid, request: head.id, assignment,
                  state: "needs_inspection", reason: "unconfirmed",
                }, now);
              }
              continue;
            }
            // row E: no entry -> held.
            if (holdRecord(record, now, cid, "no_entry", assignment) !== undefined) res.held++;
            continue;
          }
          if (record.phase === "dispatched") {
            if (live !== undefined && live.dropped !== true) continue; // running entry stays
            if (assign !== undefined) continue; // archived assignment: work facts/settle decide or session end fails it
            // unreadable now says nothing; a skipped line never heals, so that one is held (row E)
            if (hist === undefined || hist.readFailed) continue;
            if (holdRecord(record, now, cid, "no_entry", assignment) !== undefined) res.held++;
            continue;
          }
          if (record.phase === "held" && liveOpen && live !== undefined) {
            if (record.dispatchAt !== null) markSent(stored.name, live.id, now);
            else if (dropEntry(stored.name, live.id, now)) res.dropped++;
          }
        } catch { /* one bad record never stops recovery of the others */ }
      }
      // Row F (closed/pending/held open outside entry) and row G (no record, open outside entry).
      const names = filterName === undefined ? queueSessions() : [filterName];
      for (const name of names) {
        try {
          const q = liveQueue(name);
          if (q === undefined) continue;
          const stored = storedByName(name);
          // a damaged work log hides owner proof: the owner's reworks would look like outside entries
          if (d.work.text(name) === undefined) continue;
          for (const e of q.entries) {
            if (e.dropped === true || isClosed(e) || e.sentAt !== undefined) continue;
            if (typeof e.ext !== "string" || !EXT_RE.test(e.ext)) continue;
            if (d.work.isOwnerEntry(name, e.id)) continue; // A6: owner-proven work is not outside work
            const rec = d.store.request(e.ext);
            if (rec === undefined) {
              if (dropEntry(name, e.id, now)) {
                res.dropped++;
                emit("outside_orphan", cid, {
                  request: e.ext,
                  ...(stored !== undefined ? { session: stored.sid } : {}),
                  ...(ENTRY_ID_RE.test(e.id) ? { assignment: e.id } : {}),
                  reason: "no_record",
                }, now);
              }
              continue;
            }
            if (rec.phase === "held" && rec.dispatchAt !== null) { markSent(name, e.id, now); continue; }
            if (rec.phase === "closed" || rec.phase === "pending" || rec.phase === "held"
              || (rec.phase === "approved" && rec.approval?.assignment !== e.id)) {
              if (dropEntry(name, e.id, now)) res.dropped++;
            }
          }
        } catch { /* one unreadable queue never stops recovery */ }
      }
      flushIfUnsaved();
      return res;
    } catch {
      return res;
    }
  }

  function dropUnsent(scope: DropUnsentScope, reason?: "login_changed"): DropUnsentResult {
    const cid = newCorrelation();
    const out: DropUnsentResult = { dropped: 0, pending: 0, expired: 0, failed: 0 };
    try {
      const now = clock();
      if (now === undefined || !loadedStore()) { out.failed++; return out; }
      const mode: "integration" | "session" | "all" =
        scope === "all" ? "all" : scope !== null && typeof scope === "object" && "integration" in scope ? "integration"
          : scope !== null && typeof scope === "object" && "session" in scope ? "session" : "all";
      const match = (rec: StoredRequestRecord, stored: AgentSession | undefined): boolean => {
        if (mode === "all") return true;
        if (mode === "integration") return rec.integration === (scope as { integration: string }).integration;
        const sel = (scope as { session: string }).session;
        return rec.sid === sel || (stored !== undefined && stored.name === sel);
      };
      for (const rec of d.store.requests()) {
        try {
          if (rec.phase === "closed") continue;
          const stored = sessionOfSid(rec.sid);
          if (!match(rec, stored)) continue;
          const assignment = rec.approval?.assignment;
          const why = reason === "login_changed" && mode === "all" ? "login_changed"
            : mode === "all" ? "switched_off" : mode === "integration" ? "integration_revoked" : "session_ended";
          const open = stored !== undefined && typeof assignment === "string" ? openEntryOf(stored.name, assignment) : undefined;
          const drop = (): void => {
            if (stored !== undefined && open !== undefined && dropEntry(stored.name, open.id, now)) out.dropped++;
          };
          const expire = (): void => {
            if (expireRecord(rec, now, cid, why) !== undefined) out.expired++; else out.failed++;
          };
          if (rec.phase === "pending") {
            if (mode !== "all") expire();
          } else if (rec.phase === "approved") {
            drop();
            if (rec.cancel !== null) {
              // the client's cancel stands: it was never typed
              const cancel = { ...rec.cancel, effect: "dequeued", stopped: "confirmed" };
              if (closeRecord(rec, "cancelled", now, cid, "dequeued", {
                event: "request_cancelled", fields: { reason: "dequeued" },
              }, cancel) === undefined) out.failed++;
            } else if (mode === "all") {
              // the store takes no pending record without its text (A27): held instead
              if (toPending(rec, now, cid, why) !== undefined) out.pending++;
              else if (holdRecord(rec, now, cid, "corrupt") === undefined) out.failed++;
            } else expire();
          } else if (rec.phase === "dispatching") {
            if (inFlight.has(rec.id)) voided.set(rec.id, why); // the outcome decides
            else if (stored !== undefined && open !== undefined) {
              // left over: a power cut can lose the sent line, so it is maybe typed (A7/A36)
              if (holdRecord(rec, now, cid, "uncertain", assignment) === undefined) out.failed++;
              markSent(stored.name, open.id, now);
            } else if (stored !== undefined && liveQueue(stored.name) === undefined) out.failed++;
          } else if (rec.phase === "held" && open !== undefined && stored !== undefined) {
            if (rec.dispatchAt !== null) markSent(stored.name, open.id, now); else drop();
          }
          // dispatched work continues; recovery closes it when the session ends.
        } catch { out.failed++; }
      }
      flushIfUnsaved();
      return out;
    } catch {
      out.failed++;
      return out;
    }
  }

  const recover = (session?: string): RecoveryResult => run(session, true);
  const tick = (session?: string): RecoveryResult => run(session, false);

  return { gate, cancelRunning, approve, reject, resolve, ownerStop, ownerActions, dropUnsent, recover, tick, reviewAllowed };
}
