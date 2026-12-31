// w114e39fb-b6a: pure public views of the agent API (design 4.1-4.4, 5.2). No fs, clock or policy.
import {
  CANCELLATION_EFFECTS, CANCELLATION_STOPPED, POLL_AFTER_OPEN_SECONDS, POLL_AFTER_RELEASE_SECONDS,
  REQUEST_STATE_TERMINAL, REQUIRED_ACTIONS, type RequestState,
} from "../../shared/agentapi.ts";
import { WORK_STATES, type WorkStateName } from "../../shared/workstate.ts";
import type { StoredRequestRecord, RequestCancel } from "./store.ts";

export type RequiredAction = (typeof REQUIRED_ACTIONS)[number];
export interface ProgressView { partsDone: number; partsTotal: number }
export interface CancellationView { effect: (typeof CANCELLATION_EFFECTS)[number]; stopped: (typeof CANCELLATION_STOPPED)[number] }
export interface RequestResultView {
  artifactId: string; name: string; size: number; mediaType: string; version: number; releasedAt: string;
}
export interface RequestStatusView {
  id: string;
  sessionId: string;
  state: RequestState;
  terminal: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  assignment: { id: string } | null;
  delivery: "typed" | "unconfirmed" | null;
  progress: ProgressView | null;
  requiredAction: RequiredAction | null;
  cancellation: CancellationView | null;
  results: RequestResultView[];
  pollAfterSeconds: number | null;
}
export interface SessionItemView {
  id: string; name: string; readiness: "ready" | "not_ready"; actions: ("submit")[];
}
export interface SessionsPageView { items: SessionItemView[]; nextCursor: string | null }
export interface AssignmentAcceptedView { id: string; state: RequestState; statusUrl: string; pollAfterSeconds: number | null }

/** Facts read from the injected work reader (workservice / workState). No agent text crosses this boundary. */
export interface RequestWorkFacts {
  /** workState() of the assignment's task chain, when an assignment exists. */
  state?: WorkStateName;
  /** True when anything was recorded for the assignment: progress line, part with this parent, hand-in, done. */
  recorded?: boolean;
  /** True when an open question (ask) belongs to this assignment. */
  openQuestion?: boolean;
  /** [w114e39fb-b6b] A34/A11: the agent closed the work after a stop (assignment has cancelTs and doneAt). */
  stopReported?: true;
  /** Parts counted by Relay from recorded parts, or null. */
  progress?: ProgressView | null;
  /** Optional change time of the work facts (ms); B6b fills it from the latest assignment line. */
  updatedAt?: number;
}

const WORK_STATE_SET: ReadonlySet<string> = new Set(WORK_STATES);
const EFFECT_SET: ReadonlySet<string> = new Set(CANCELLATION_EFFECTS);
const STOPPED_SET: ReadonlySet<string> = new Set(CANCELLATION_STOPPED);
const isSafeInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function cleanWork(raw: unknown): RequestWorkFacts {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const out: RequestWorkFacts = {};
  if (typeof o.state === "string" && WORK_STATE_SET.has(o.state)) out.state = o.state as WorkStateName;
  if (o.recorded === true) out.recorded = true;
  if (o.openQuestion === true) out.openQuestion = true;
  if (o.stopReported === true) out.stopReported = true;
  if (o.progress === null) out.progress = null;
  else if (typeof o.progress === "object" && o.progress !== null) {
    const p = o.progress as Record<string, unknown>;
    if (isSafeInt(p.partsDone) && isSafeInt(p.partsTotal)) out.progress = { partsDone: p.partsDone, partsTotal: p.partsTotal };
  }
  if (isSafeInt(o.updatedAt)) out.updatedAt = o.updatedAt;
  return out;
}

export const iso = (ms: number): string => new Date(ms).toISOString();

export function activeReleases(record: StoredRequestRecord): StoredRequestRecord["releases"] {
  return record.releases.filter((r) => r.withdrawnAt === undefined);
}

export function cancellationOf(record: StoredRequestRecord): CancellationView | null {
  const c: RequestCancel | null = record.cancel;
  if (c === null) return null;
  if (typeof c.effect !== "string" || !EFFECT_SET.has(c.effect)) return null;
  if (typeof c.stopped !== "string" || !STOPPED_SET.has(c.stopped)) return null;
  return { effect: c.effect as CancellationView["effect"], stopped: c.stopped as CancellationView["stopped"] };
}

export function updatedAtOf(record: StoredRequestRecord, work?: RequestWorkFacts): number {
  let at = record.createdAt;
  const take = (t: number | null | undefined): void => { if (isSafeInt(t) && t > at) at = t; };
  take(record.closedAt);
  take(record.approval?.at);
  take(record.dispatchAt);
  take(record.cancel?.at);
  take(record.cancel?.stopAt);
  for (const r of record.releases) {
    take(r.releasedAt);
    take(r.withdrawnAt);
  }
  take(work?.updatedAt);
  return at;
}

export function stateOf(record: StoredRequestRecord, work: RequestWorkFacts): RequestState {
  if (record.phase === "pending") return "pending_approval";
  if (record.phase === "held") return "needs_inspection";
  if (record.phase === "closed") {
    switch (record.outcome) {
      case "completed": return "completed";
      case "cancelled": return "cancelled";
      case "rejected": return "rejected";
      case "expired": return "expired";
      case "failed": return "failed";
      default: return "needs_inspection";
    }
  }
  // A31: done wins over a cancel mark (a Stop that could not be typed, or arrived after the work was done).
  if (work.state === "done") return "completed";
  // A34: only dispatched work, or a recorded cancel, is cancelled; an approved or dispatching entry
  // that the queue dropped is left to recovery (queued until then).
  if (work.state === "cancelled") {
    if ((record.phase === "approved" || record.phase === "dispatching") && record.cancel === null) return "queued";
    return "cancelled";
  }
  // A8: unconfirmed and nothing recorded for the assignment is needs_inspection; a busy lead is not evidence.
  if (record.delivery === "unconfirmed" && work.recorded !== true) return "needs_inspection";
  if (record.cancel !== null) return "cancel_requested";
  if ((record.phase === "approved" || record.phase === "dispatching")
    && (work.state === undefined || work.state === "queued")) return "queued";
  switch (work.state) {
    case "queued": return "queued";
    case "delivered":
    case "working":
    case "no_result":
    case "open": return "running";
    case "stopping": return "cancel_requested";
    case "in_review":
    case "ready_for_review":
    case "changes_requested": return "in_review";
    default: return record.phase === "approved" || record.phase === "dispatching" ? "queued" : "running";
  }
}

export function requiredActionOf(
  state: RequestState, work: RequestWorkFacts, hasActiveRelease: boolean, releasable = true,
): RequiredAction | null {
  if (state === "pending_approval") return "owner_approval";
  // nothing the owner could release = nothing to wait for him for
  if (state === "completed") return hasActiveRelease || !releasable ? null : "owner_release";
  if (state === "cancelled" || state === "rejected" || state === "expired" || state === "failed") return null;
  if (work.openQuestion === true) return "owner_decision";
  if (state === "in_review" && (work.state === "ready_for_review" || work.state === "changes_requested")) return "owner_review";
  if (state === "needs_inspection" || work.state === "no_result") return "owner_attention";
  return null;
}

/** null = nothing more will come (design 4.4). Files can be handed in and released after done, so a finished
 *  request with nothing released is still polled, slowly. */
export function pollAfterOf(state: RequestState, hasActiveRelease: boolean): number | null {
  if (!REQUEST_STATE_TERMINAL[state]) return POLL_AFTER_OPEN_SECONDS;
  if (state === "completed" && !hasActiveRelease) return POLL_AFTER_RELEASE_SECONDS;
  return null;
}

export function requestStatusView(
  record: StoredRequestRecord, work: RequestWorkFacts, includeResults: boolean, releasable = true,
): RequestStatusView {
  const active = activeReleases(record);
  const state = stateOf(record, work);
  const hasActiveRelease = active.length > 0;
  const requiredAction = requiredActionOf(state, work, hasActiveRelease, releasable);
  const progress = work.progress !== undefined && work.progress !== null && isSafeInt(work.progress.partsDone) && isSafeInt(work.progress.partsTotal)
    ? { partsDone: work.progress.partsDone, partsTotal: work.progress.partsTotal } : null;
  const expiresAt = record.phase === "pending" || state === "pending_approval" || state === "queued"
    ? iso(record.expiresAt) : null;
  const results: RequestResultView[] = includeResults ? active.map((r) => ({
    artifactId: r.artifactId, name: r.name, size: r.size, mediaType: r.mediaType, version: r.version,
    releasedAt: iso(r.releasedAt),
  })) : [];
  return {
    id: record.id,
    sessionId: record.sid,
    state,
    terminal: REQUEST_STATE_TERMINAL[state],
    createdAt: iso(record.createdAt),
    updatedAt: iso(updatedAtOf(record, work)),
    expiresAt,
    assignment: record.approval === null ? null : { id: `w${record.approval.assignment}` },
    delivery: record.delivery,
    progress,
    requiredAction,
    cancellation: cancellationOf(record),
    results,
    pollAfterSeconds: pollAfterOf(state, hasActiveRelease),
  };
}

export function acceptedView(record: StoredRequestRecord, work: RequestWorkFacts, base: string): AssignmentAcceptedView {
  const state = stateOf(record, work);
  return {
    id: record.id, state,
    statusUrl: `${base}/requests/${record.id}`,
    pollAfterSeconds: pollAfterOf(state, activeReleases(record).length > 0),
  };
}
