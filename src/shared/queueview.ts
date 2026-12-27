// lc59 Q4a: the shared queue-page view types and the PURE builder buildWorkers.
// Browser-safe and pure: imports ONLY ./queue.ts (no fs, no process, no timers).
import { ASKS_MAX, ENTRY_ID_RE, QUEUE_WORKERS, QUEUE_WORKERS_MAX, TASK_RE, TIME_MAX, WAIT_TEXT_RE, isClosed, isHeld, lastSent, openEntries, type Ask, type QueueBy, type QueueEntry, type QueueState } from "./queue.ts";
import { ROLE_RE, isAskOptions, isSummary } from "./queueassign.ts";
import { parseAssignments, type AssignmentView } from "./assignview.ts";
import { TEAM_MODEL_RE } from "./team.ts";

export const QUEUE_QUEUED_SHOWN = 20;
export const QUEUE_DONE_SHOWN = 3;
export const WAITS_MAX = 16;
export const WAIT_GRACE_MS = 30_000;
export const WAIT_MAX_AGE_MS = 6 * 3_600_000; // [lc62 W1.R] the server-side 6 h bound
export { ASKS_MAX }; // [lc113-wholefix] queue.ts owns ASKS_MAX (8 shown) and ASKS_KEPT (32 kept)
export const ASK_MAX_AGE_MS = 72 * 3_600_000; // [lc113-a1] covers a weekend

export type PaneView = "ok" | "absent" | "duplicate" | "unknown";
export type WorkerStatus = "idle" | "done" | "working" | "blocked" | "unknown";
export type QueueWaiting = "draft" | "no_editor";

export interface EntryView { id: string; task: string; by: QueueBy; addedAt: number; sentAt?: number; doneAt?: number; dropped?: true }
export interface QueueWorkerView {
  worker: string; held: boolean; pane: PaneView; status?: WorkerStatus; running?: EntryView;
  relaunched: boolean; queued: EntryView[]; queuedCount: number; doneCount: number; done: EntryView[];
  waiting?: QueueWaiting;
}
export type QueueAnswerState = "ok" | "none" | "too_large" | "unknown" | "container";
export interface RoleFact { role: string; started?: number; workedAt?: number; model?: string }
export interface AskView { id: string; text: string; options?: string[]; task?: string; since: number }
export interface QueueAnswer { state: QueueAnswerState; holdAll: boolean; skipped: number; workers: QueueWorkerView[]; waits?: QueueWaitView[]; assignments?: AssignmentView[]; roles?: RoleFact[]; asks?: AskView[] }
export interface WorkerPaneFacts { pane: PaneView; status?: WorkerStatus; started?: number; workedAt?: number; model?: string }
export type QueueWaitView = { worker: string; on: string; text: string; by: QueueBy; since: number };

export function emptyAnswer(state: QueueAnswerState): QueueAnswer {
  return { state, holdAll: false, skipped: 0, workers: [] };
}

// no brief or dir in the view; optional keys are SPREAD only when set (never written as undefined)
const view = (e: QueueEntry): EntryView => ({
  id: e.id, task: e.task, by: e.by, addedAt: e.ts,
  ...(e.sentAt !== undefined ? { sentAt: e.sentAt } : {}),
  ...(e.doneAt !== undefined ? { doneAt: e.doneAt } : {}),
  ...(e.dropped ? { dropped: true as const } : {}),
});

export function buildWorkers(
  q: QueueState,
  facts: Readonly<Record<string, WorkerPaneFacts>>,
  names: readonly string[] = QUEUE_WORKERS,
  waitingOf?: (worker: string) => QueueWaiting | undefined,
): QueueWorkerView[] {
  const out: QueueWorkerView[] = [];
  for (const worker of names) {
    // listed only with an entry (any state) or a specific hold; holdAll alone lists nobody
    if (!q.entries.some((e) => e.worker === worker) && !q.holds.has(worker)) continue;
    const fact = Object.hasOwn(facts, worker) ? facts[worker] : undefined;
    const pane: PaneView = fact?.pane ?? "unknown";
    const ls = lastSent(q, worker);
    // running = the last sent entry while it is still open (an older unacked sent one is not running)
    const running = ls !== undefined && !isClosed(ls) ? view(ls) : undefined;
    const open = openEntries(q, worker);
    const waitRaw = open.length > 0 && waitingOf !== undefined ? waitingOf(worker) : undefined;
    const waiting: QueueWaiting | undefined = waitRaw === "draft" || waitRaw === "no_editor" ? waitRaw : undefined;
    const doneAll = q.entries.filter((e) => e.worker === worker && e.doneAt !== undefined);
    // newest first by doneAt; ties: the entry later in q.entries first
    const newest = doneAll
      .map((e, i) => ({ e, i }))
      .sort((a, b) => (b.e.doneAt! - a.e.doneAt!) || (b.i - a.i))
      .map((x) => view(x.e));
    out.push({
      worker,
      held: isHeld(q, worker),
      pane,
      ...(pane === "ok" && fact?.status !== undefined ? { status: fact.status } : {}),
      ...(running !== undefined ? { running } : {}),
      relaunched: pane === "ok" && running !== undefined && fact?.started !== undefined &&
        running.sentAt !== undefined && running.sentAt < fact.started,
      queued: open.slice(0, QUEUE_QUEUED_SHOWN).map(view),
      queuedCount: open.length,
      doneCount: doneAll.length,
      done: newest.slice(0, QUEUE_DONE_SHOWN),
      ...(waiting !== undefined ? { waiting } : {}),
    });
  }
  return out;
}

/** [lc62 W1.2] the declared waits that are still live (pure): dropped when older than 6 h,
 *  when the worker worked after declaring (+ grace) or was relaunched after declaring;
 *  the age filter runs BEFORE the cap of 16; sorted by worker, capped. */
export function liveWaits(
  waits: QueueState["waits"],
  facts: Readonly<Record<string, WorkerPaneFacts>>,
  now: number,
): QueueWaitView[] {
  const out: QueueWaitView[] = [];
  for (const [worker, w] of waits) {
    const fact = Object.hasOwn(facts, worker) ? facts[worker] : undefined;
    if (fact !== undefined) {
      if (fact.workedAt !== undefined && fact.workedAt > w.ts + WAIT_GRACE_MS) continue;
      if (fact.started !== undefined && fact.started > w.ts) continue;
    }
    if (now - w.ts > WAIT_MAX_AGE_MS) continue; // [lc62 W1.R] the 6 h server bound (future ts kept)
    out.push({ worker, on: w.on, text: w.text, by: w.by, since: w.ts });
  }
  out.sort((a, b) => (a.worker < b.worker ? -1 : a.worker > b.worker ? 1 : 0));
  return out.slice(0, WAITS_MAX);
}

/** [lc67 p5] Live asks (pure): closed only by a recorded decision id or 72 h age; newest first, capped ASKS_MAX.
 *  [lc113-a1] owner input and lead work clear nothing. An unknown lead still gives []. */
export function liveAsks(
  asks: ReadonlyMap<string, Ask>,
  lead: { decided: ReadonlySet<string> } | undefined,
  now: number,
): AskView[] {
  if (lead === undefined) return [];
  const out: AskView[] = [];
  for (const [key, a] of asks) {
    if (a.ts > now + 60_000) continue; // future ask (same 60 s slack)
    if (lead.decided.has(a.id)) continue; // only its own confirmed answer closes it
    if (now - a.ts > ASK_MAX_AGE_MS) continue;
    const task = a.task !== undefined ? a.task : key !== "" ? key : undefined;
    out.push({
      id: a.id, text: a.text,
      ...(a.options !== undefined ? { options: [...a.options] } : {}),
      ...(task !== undefined ? { task } : {}),
      since: a.ts,
    });
  }
  out.sort((a, b) => b.since - a.since);
  const seen = new Set<string>();
  const unique = out.filter((a) => { if (seen.has(a.id)) return false; seen.add(a.id); return true; }); // [lc116-sfix] a forged duplicate id shows once (newest)
  return unique.slice(0, ASKS_MAX);
}

// ---- lc59 Q4b: the strict parser of the queue answer BODY ({ state, holdAll, skipped, workers }) ----
// Rebuilds the object field by field, never returns the input, refuses any unknown shape and never throws.
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const onlyKeys = (o: Rec, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const exactlyKeys = (o: Rec, keys: readonly string[]): boolean => Object.keys(o).length === keys.length && onlyKeys(o, keys);
const isSafeInt = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max;

const ANSWER_STATES: readonly unknown[] = ["ok", "none", "too_large", "unknown", "container"];
const PANE_VIEWS: readonly unknown[] = ["ok", "absent", "duplicate", "unknown"];
export const WORKER_STATUSES: readonly unknown[] = ["idle", "done", "working", "blocked", "unknown"];
const COUNT_MAX = 1_000_000;
export { TIME_MAX }; // the JS Date max (defined in queue.ts: the installed queue CLI copies queue.ts, not this file)
const ENTRY_KEYS = ["id", "task", "by", "addedAt", "sentAt", "doneAt", "dropped"] as const;
const WORKER_KEYS = ["worker", "held", "pane", "status", "running", "relaunched", "queued", "queuedCount", "doneCount", "done", "waiting"] as const;
const WAIT_KEYS = ["worker", "on", "text", "by", "since"] as const;
const ROLE_FACT_KEYS = ["role", "started", "workedAt", "model"] as const;
const ASK_KEYS = ["id", "text", "options", "task", "since"] as const;
export const ROLES_MAX = QUEUE_WORKERS_MAX + 1; // the workers and the lead

const parseEntry = (raw: unknown): EntryView | undefined => {
  if (!isRec(raw) || !onlyKeys(raw, ENTRY_KEYS)) return undefined;
  const { id, task, by, addedAt } = raw;
  if (typeof id !== "string" || !ENTRY_ID_RE.test(id)) return undefined;
  if (typeof task !== "string" || !TASK_RE.test(task)) return undefined;
  if (by !== "lead" && by !== "worker") return undefined;
  if (!isSafeInt(addedAt, TIME_MAX)) return undefined;
  if (own(raw, "sentAt") && !isSafeInt(raw.sentAt, TIME_MAX)) return undefined;
  if (own(raw, "doneAt") && !isSafeInt(raw.doneAt, TIME_MAX)) return undefined;
  if (own(raw, "dropped") && raw.dropped !== true) return undefined;
  return {
    id, task, by, addedAt,
    ...(own(raw, "sentAt") ? { sentAt: raw.sentAt as number } : {}),
    ...(own(raw, "doneAt") ? { doneAt: raw.doneAt as number } : {}),
    ...(own(raw, "dropped") ? { dropped: true as const } : {}),
  };
};

const parseWorker = (raw: unknown, seen: Set<string>): QueueWorkerView | undefined => {
  if (!isRec(raw) || !onlyKeys(raw, WORKER_KEYS)) return undefined;
  const { worker, held, pane, relaunched, queued, queuedCount, doneCount, done } = raw;
  if (typeof worker !== "string" || !ROLE_RE.test(worker) || worker === "lead" || seen.has(worker)) return undefined;
  if (typeof held !== "boolean" || typeof relaunched !== "boolean" || !PANE_VIEWS.includes(pane)) return undefined;
  if (!isSafeInt(queuedCount, COUNT_MAX) || !isSafeInt(doneCount, COUNT_MAX)) return undefined;
  if (!Array.isArray(queued) || queued.length > QUEUE_QUEUED_SHOWN || queuedCount < queued.length) return undefined;
  if (!Array.isArray(done) || done.length > QUEUE_DONE_SHOWN || doneCount < done.length) return undefined;
  let status: WorkerStatus | undefined;
  if (own(raw, "status")) {
    if (pane !== "ok" || !WORKER_STATUSES.includes(raw.status)) return undefined;
    status = raw.status as WorkerStatus;
  }
  let running: EntryView | undefined;
  if (own(raw, "running")) {
    running = parseEntry(raw.running);
    // a running entry is a sent, not-done entry (buildWorkers always sets both)
    if (running === undefined || running.doneAt !== undefined || running.sentAt === undefined) return undefined;
  }
  if (relaunched && (pane !== "ok" || running === undefined || running.sentAt === undefined)) return undefined;
  let waiting: QueueWaiting | undefined;
  if (own(raw, "waiting")) {
    if (queuedCount === 0 || (raw.waiting !== "draft" && raw.waiting !== "no_editor")) return undefined;
    waiting = raw.waiting;
  }
  const qs: EntryView[] = [];
  for (const e of queued) {
    const p = parseEntry(e);
    // a queued entry is open: never dropped, never sent, never done
    if (p === undefined || p.dropped !== undefined || p.sentAt !== undefined || p.doneAt !== undefined) return undefined;
    qs.push(p);
  }
  const ds: EntryView[] = [];
  for (const e of done) { const p = parseEntry(e); if (p === undefined) return undefined; ds.push(p); }
  seen.add(worker);
  return {
    worker, held, pane: pane as PaneView,
    ...(status !== undefined ? { status } : {}),
    ...(running !== undefined ? { running } : {}),
    relaunched, queued: qs, queuedCount, doneCount, done: ds,
    ...(waiting !== undefined ? { waiting } : {}),
  };
};

const parseRoleFact = (raw: unknown): RoleFact | undefined => {
  if (!isRec(raw) || !onlyKeys(raw, ROLE_FACT_KEYS)) return undefined;
  const role = raw.role;
  if (!own(raw, "role") || typeof role !== "string" || !ROLE_RE.test(role)) return undefined;
  if (own(raw, "started") && !isSafeInt(raw.started, TIME_MAX)) return undefined;
  if (own(raw, "workedAt") && !isSafeInt(raw.workedAt, TIME_MAX)) return undefined;
  if (own(raw, "model") && (typeof raw.model !== "string" || !TEAM_MODEL_RE.test(raw.model))) return undefined;
  return {
    role,
    ...(own(raw, "started") ? { started: raw.started as number } : {}),
    ...(own(raw, "workedAt") ? { workedAt: raw.workedAt as number } : {}),
    ...(own(raw, "model") ? { model: raw.model as string } : {}),
  };
};

const parseWait = (raw: unknown): QueueWaitView | undefined => {
  if (!isRec(raw) || !exactlyKeys(raw, WAIT_KEYS)) return undefined;
  const { worker, on, text, by, since } = raw;
  if (typeof worker !== "string" || !ROLE_RE.test(worker)) return undefined;
  if (typeof on !== "string" || !ROLE_RE.test(on) || on === worker) return undefined;
  if (typeof text !== "string" || !WAIT_TEXT_RE.test(text)) return undefined;
  if (by !== "lead" && by !== "worker") return undefined;
  if (!isSafeInt(since, TIME_MAX)) return undefined;
  return { worker, on, text, by, since };
};

export const parseAsk = (raw: unknown): AskView | undefined => {
  if (!isRec(raw) || !onlyKeys(raw, ASK_KEYS)) return undefined;
  const { id, text, options, task, since } = raw;
  if (!own(raw, "id") || typeof id !== "string" || !ENTRY_ID_RE.test(id)) return undefined;
  if (!own(raw, "text") || !isSummary(text)) return undefined;
  if (own(raw, "options") && !isAskOptions(options)) return undefined;
  if (own(raw, "task") && (typeof task !== "string" || !TASK_RE.test(task))) return undefined;
  if (!own(raw, "since") || !isSafeInt(since, TIME_MAX)) return undefined;
  return {
    id, text,
    ...(own(raw, "options") ? { options: [...(options as string[])] } : {}),
    ...(own(raw, "task") ? { task: task as string } : {}),
    since,
  };
};

/** Stated limit [lc62 W1.3, lc76]: an OLD client with the strict key set
 *  (state, holdAll, skipped, workers) refuses an answer that carries `waits`, `assignments`
 *  (including `progress`) or `roles` (including `model`) until it reloads. */
export function parseQueueAnswer(v: unknown): QueueAnswer | undefined {
  try {
    if (!isRec(v)) return undefined;
    if (!own(v, "state") || !own(v, "holdAll") || !own(v, "skipped") || !own(v, "workers")) return undefined;
    if (!onlyKeys(v, ["state", "holdAll", "skipped", "workers", "waits", "assignments", "roles", "asks"])) return undefined;
    const { state, holdAll, skipped, workers } = v;
    if (!ANSWER_STATES.includes(state) || typeof holdAll !== "boolean" || !isSafeInt(skipped, COUNT_MAX)) return undefined;
    if (!Array.isArray(workers) || workers.length > QUEUE_WORKERS_MAX) return undefined;
    if (state !== "ok" && workers.length > 0) return undefined; // only an ok answer carries workers
    const seen = new Set<string>();
    const ws: QueueWorkerView[] = [];
    for (const w of workers) {
      const p = parseWorker(w, seen);
      if (p === undefined) return undefined;
      ws.push(p);
    }
    let parsedWaits: QueueWaitView[] | undefined;
    if (own(v, "waits")) {
      if (state !== "ok") return undefined; // only an ok answer carries waits (like workers)
      const rawWaits = v.waits;
      if (!Array.isArray(rawWaits) || rawWaits.length < 1 || rawWaits.length > WAITS_MAX) return undefined;
      const seenWorkers = new Set<string>();
      parsedWaits = [];
      for (const w of rawWaits) {
        const p = parseWait(w);
        if (p === undefined || seenWorkers.has(p.worker)) return undefined;
        seenWorkers.add(p.worker);
        parsedWaits.push(p);
      }
    }
    let parsedAssignments: AssignmentView[] | undefined;
    if (own(v, "assignments")) {
      if (state !== "ok") return undefined; // only an ok answer carries assignments (like waits)
      const rawAssignments = v.assignments;
      if (!Array.isArray(rawAssignments) || rawAssignments.length < 1) return undefined;
      const parsed = parseAssignments(rawAssignments);
      if (parsed === undefined) return undefined;
      parsedAssignments = parsed;
    }
    let parsedRoles: RoleFact[] | undefined;
    if (own(v, "roles")) {
      if (state !== "ok") return undefined; // only an ok answer carries roles (like waits)
      const rawRoles = v.roles;
      if (!Array.isArray(rawRoles) || rawRoles.length < 1 || rawRoles.length > ROLES_MAX) return undefined;
      const seenRoles = new Set<string>();
      parsedRoles = [];
      for (const r of rawRoles) {
        const p = parseRoleFact(r);
        if (p === undefined || seenRoles.has(p.role)) return undefined;
        seenRoles.add(p.role);
        parsedRoles.push(p);
      }
    }
    let parsedAsks: AskView[] | undefined;
    if (own(v, "asks")) {
      if (state !== "ok") return undefined;
      const rawAsks = v.asks;
      if (!Array.isArray(rawAsks) || rawAsks.length < 1 || rawAsks.length > ASKS_MAX) return undefined;
      const seenIds = new Set<string>();
      parsedAsks = [];
      for (const a of rawAsks) {
        const p = parseAsk(a);
        if (p === undefined || seenIds.has(p.id)) return undefined;
        seenIds.add(p.id);
        parsedAsks.push(p);
      }
    }
    return {
      state: state as QueueAnswerState, holdAll, skipped, workers: ws,
      ...(parsedWaits !== undefined ? { waits: parsedWaits } : {}),
      ...(parsedAssignments !== undefined ? { assignments: parsedAssignments } : {}),
      ...(parsedRoles !== undefined ? { roles: parsedRoles } : {}),
      ...(parsedAsks !== undefined ? { asks: parsedAsks } : {}),
    };
  } catch {
    return undefined;
  }
}
