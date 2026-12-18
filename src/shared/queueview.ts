// lc59 Q4a: the shared queue-page view types and the PURE builder buildWorkers.
// Browser-safe and pure: imports ONLY ./queue.ts (no fs, no process, no timers).
import { ENTRY_ID_RE, QUEUE_WORKERS, TASK_RE, isHeld, lastSent, openEntries, type QueueBy, type QueueEntry, type QueueState } from "./queue.ts";

export const QUEUE_QUEUED_SHOWN = 20;
export const QUEUE_DONE_SHOWN = 3;

export type PaneView = "ok" | "absent" | "duplicate" | "unknown";
export type WorkerStatus = "idle" | "done" | "working" | "blocked" | "unknown";

export interface EntryView { id: string; task: string; by: QueueBy; addedAt: number; sentAt?: number; doneAt?: number; dropped?: true }
export interface QueueWorkerView {
  worker: string; held: boolean; pane: PaneView; status?: WorkerStatus; running?: EntryView;
  relaunched: boolean; queued: EntryView[]; queuedCount: number; doneCount: number; done: EntryView[];
}
export type QueueAnswerState = "ok" | "none" | "too_large" | "unknown" | "container";
export interface QueueAnswer { state: QueueAnswerState; holdAll: boolean; skipped: number; workers: QueueWorkerView[] }
export interface WorkerPaneFacts { pane: PaneView; status?: WorkerStatus; started?: number }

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

export function buildWorkers(q: QueueState, facts: Readonly<Record<string, WorkerPaneFacts>>): QueueWorkerView[] {
  const out: QueueWorkerView[] = [];
  for (const worker of QUEUE_WORKERS) {
    // listed only with an entry (any state) or a specific hold; holdAll alone lists nobody
    if (!q.entries.some((e) => e.worker === worker) && !q.holds.has(worker)) continue;
    const fact = Object.hasOwn(facts, worker) ? facts[worker] : undefined;
    const pane: PaneView = fact?.pane ?? "unknown";
    const ls = lastSent(q, worker);
    // running = the last sent entry when it has no doneAt (an older unacked sent one is not running)
    const running = ls !== undefined && ls.doneAt === undefined ? view(ls) : undefined;
    const open = openEntries(q, worker);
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
    });
  }
  return out;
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
const TIME_MAX = 8_640_000_000_000_000; // the JS Date max: larger times are unusable
const ENTRY_KEYS = ["id", "task", "by", "addedAt", "sentAt", "doneAt", "dropped"] as const;
const WORKER_KEYS = ["worker", "held", "pane", "status", "running", "relaunched", "queued", "queuedCount", "doneCount", "done"] as const;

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
  if (typeof worker !== "string" || !(QUEUE_WORKERS as readonly string[]).includes(worker) || seen.has(worker)) return undefined;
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
  };
};

export function parseQueueAnswer(v: unknown): QueueAnswer | undefined {
  try {
    if (!isRec(v) || !exactlyKeys(v, ["state", "holdAll", "skipped", "workers"])) return undefined;
    const { state, holdAll, skipped, workers } = v;
    if (!ANSWER_STATES.includes(state) || typeof holdAll !== "boolean" || !isSafeInt(skipped, COUNT_MAX)) return undefined;
    if (!Array.isArray(workers) || workers.length > QUEUE_WORKERS.length) return undefined;
    if (state !== "ok" && workers.length > 0) return undefined; // only an ok answer carries workers
    const seen = new Set<string>();
    const ws: QueueWorkerView[] = [];
    for (const w of workers) {
      const p = parseWorker(w, seen);
      if (p === undefined) return undefined;
      ws.push(p);
    }
    return { state: state as QueueAnswerState, holdAll, skipped, workers: ws };
  } catch {
    return undefined;
  }
}
