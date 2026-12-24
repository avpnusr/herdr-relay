// lc67 B4a: pure state truth table for a team card (importless except types; time is an input).
import type { AssignmentView } from "./assignview.ts";
import type { QueueWaitView, WorkerStatus } from "./queueview.ts";

export const WAITING_STUCK_MS = 15 * 60_000;       // "Waiting for N min" is shown as stuck context from here
export const STARTED_FUTURE_SLACK_MS = 60_000;    // same slack as WAIT_FUTURE_SLACK_MS (web/src/room/waitlive.ts)
export const DONE_LOOKBACK_MS = 24 * 3_600_000;
export const COMPLETED_MAX_MS = 7 * 24 * 3_600_000; // the "Completed <title>" line of an available worker [lc94]

export interface CardStateInput {
  status: WorkerStatus;
  now: number;
  role: string;
  assigns: readonly AssignmentView[];
  runningTask?: string;
  wait?: Pick<QueueWaitView, "on" | "text" | "since">;
  relaunchedAt?: number;
  reportedDone?: { task: string; at: number };
  startedAt?: number;
  providerPausedUntil?: number;
  /** when the pane entered its status (herdr `done` is "finished" only for `doneWindowMs` after it); unknown after a web-server restart */
  since?: number;
  doneWindowMs?: number;
}
export type CardVariant = "working" | "finished" | "waiting" | "idle" | "needs" | "paused" | "unknown";
export type CardLine = "current" | "last" | "next" | "waiting" | "needs" | "available" | "unavailable";
export type CardBucket = "working" | "needs" | "finished" | "idle" | "waiting";
export interface CardTask {
  task: string; title: string; summary?: string; assignedBy: string; recordedFor: boolean; since: number;
  kind: "task" | "review"; more: number; brief?: string; report?: string; verdict?: "approved" | "changes";
  doneSummary?: string; doneAt?: number; startedAt?: number; workerMade: boolean; leadSelf?: true;
}
export interface CardState {
  variant: CardVariant; line: CardLine; bucket: CardBucket;
  task?: CardTask;
  waitingFor?: { role: string; text?: string; since: number; via: "wait" | "dependsOn" };
  paused?: { until: number; kind: "waiting" | "neutral" };
  reportedDone?: true;
  /** idle with an open assignment: never "available" */
  assigned?: true;
  /** a declared wait of WAITING_STUCK_MS or more */
  stuck?: true;
  /** what an available worker did last, from a queue record only */
  completed?: { title: string; at: number };
}

const STATUSES: readonly WorkerStatus[] = ["idle", "done", "working", "blocked", "unknown"];
const isFin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const normStatus = (s: unknown): WorkerStatus => STATUSES.includes(s as WorkerStatus) ? (s as WorkerStatus) : "unknown";

/** The one relaunch rule: a role started hides assignments older than it (a.at < started); a future started (> now + 60 s) is ignored. */
export function relaunchStarted(started: unknown, now: unknown): number | undefined {
  if (!isFin(started) || started < 0) return undefined;
  if (isFin(now) && now >= 0 && started > now + STARTED_FUTURE_SLACK_MS) return undefined;
  return started;
}

interface Ctx {
  status: WorkerStatus;
  pausedUntil?: number;
  pausedActive: boolean;
  open: AssignmentView[];
  current?: AssignmentView;
  currentTask?: CardTask;
  last?: AssignmentView;
  lastTask?: CardTask;
  freshLast: boolean;
  wait?: { on: string; text?: string; since: number };
  openDepRole?: string;
}

const taskView = (a: AssignmentView, more: number, startedAt?: number): CardTask => ({
  task: a.task, title: a.title, assignedBy: a.from, recordedFor: a.recordedFor === true, since: a.at, kind: a.kind, more,
  ...(a.summary !== undefined ? { summary: a.summary } : {}),
  ...(a.brief !== undefined ? { brief: a.brief } : {}),
  ...(a.report !== undefined ? { report: a.report } : {}),
  ...(a.verdict !== undefined ? { verdict: a.verdict } : {}),
  ...(a.doneSummary !== undefined ? { doneSummary: a.doneSummary } : {}),
  ...(a.doneAt !== undefined ? { doneAt: a.doneAt } : {}),
  ...(startedAt !== undefined ? { startedAt } : {}),
  workerMade: a.by === "worker",
  ...(isLeadSelf(a) ? { leadSelf: true as const } : {}),
});

const isLeadSelf = (a: AssignmentView): boolean => a.worker === "lead" && a.from === "lead";

const reportedMatch = (i: CardStateInput, a: AssignmentView | undefined): boolean => {
  const rd = i.reportedDone;
  if (a === undefined || rd === undefined || rd === null || typeof rd !== "object") return false;
  return typeof rd.task === "string" && rd.task === a.task && isFin(rd.at) && rd.at >= 0 && isFin(a.at) && rd.at >= a.at;
};

const newestByAt = (list: AssignmentView[]): AssignmentView | undefined => {
  let best: AssignmentView | undefined;
  for (const a of list) if (best === undefined || a.at >= best.at) best = a;
  return best;
};

const buildCtx = (i: CardStateInput): Ctx => {
  const status = normStatus(i.status);
  const role = i.role;
  const nowOk = isFin(i.now) && i.now >= 0;
  const relaunchedAt = relaunchStarted(i.relaunchedAt, i.now);
  const all = Array.isArray(i.assigns) ? i.assigns : [];
  const visible = all.filter((a) =>
    a !== null && a !== undefined && a.worker === role && isFin(a.at) && a.at >= 0
    && !(isLeadSelf(a) && a.state !== "done" && nowOk && i.now - a.at > DONE_LOOKBACK_MS) // no relaunch fact for the lead: an open self task older than 24 h is ignored
    && (relaunchedAt === undefined || a.at >= relaunchedAt));
  const open = visible.filter((a) => a.state !== "done");
  // lead-made open assigns win over worker-made ones; runningTask only competes within that same class
  const leadOpen = open.filter((a) => a.by === "lead");
  const pool = leadOpen.length > 0 ? leadOpen : open;
  let current = newestByAt(pool);
  if (typeof i.runningTask === "string") {
    const running = newestByAt(pool.filter((a) => a.task === i.runningTask));
    if (running !== undefined && !pool.some((a) => a.at > running.at)) current = running;
  }
  let last: AssignmentView | undefined;
  for (const a of visible) {
    if (a.state !== "done" || !isFin(a.doneAt)) continue;
    if (last === undefined || a.doneAt >= last.doneAt!) last = a;
  }
  const startedOk = isFin(i.startedAt) && i.startedAt >= 0 && current !== undefined && i.startedAt >= current.at
    && (!nowOk || i.startedAt <= i.now + STARTED_FUTURE_SLACK_MS);
  const currentTask = current !== undefined ? taskView(current, Math.max(0, open.length - 1), startedOk ? i.startedAt : undefined) : undefined;
  const lastTask = last !== undefined ? taskView(last, 0) : undefined;
  const freshLast = last !== undefined && nowOk && last.doneAt !== undefined && last.doneAt >= i.now - DONE_LOOKBACK_MS;
  const rw = i.wait;
  const wait = rw !== undefined && rw !== null && typeof rw === "object" && typeof rw.on === "string" && isFin(rw.since) && rw.since >= 0
    ? { on: rw.on, ...(typeof rw.text === "string" ? { text: rw.text } : {}), since: rw.since }
    : undefined;
  let openDepRole: string | undefined;
  if (current !== undefined && Array.isArray(current.dependsOn)) {
    for (const depTask of current.dependsOn) {
      if (typeof depTask !== "string") continue;
      const dep = all.find((a) => a !== null && a !== undefined && a.task === depTask && a.state !== "done" && a.worker !== role);
      if (dep !== undefined) { openDepRole = dep.worker; break; }
    }
  }
  const pausedUntil = isFin(i.providerPausedUntil) && i.providerPausedUntil >= 0 ? i.providerPausedUntil : undefined;
  const pausedActive = pausedUntil !== undefined && nowOk && pausedUntil > i.now;
  return { status, pausedUntil, pausedActive, open, current, currentTask, last, lastTask, freshLast, wait, openDepRole };
};

type LineParts = { line: CardLine; task?: CardTask; reportedDone?: true };
const finishedParts = (i: CardStateInput, c: Ctx): LineParts => {
  if (c.current !== undefined && c.currentTask !== undefined) {
    return { line: "current", task: c.currentTask, ...(reportedMatch(i, c.current) ? { reportedDone: true as const } : {}) };
  }
  if (c.last !== undefined && c.lastTask !== undefined) {
    return { line: "last", task: c.lastTask, ...(reportedMatch(i, c.last) ? { reportedDone: true as const } : {}) };
  }
  return { line: "unavailable" };
};
const idleParts = (i: CardStateInput, c: Ctx): LineParts => {
  if (c.current !== undefined && c.currentTask !== undefined) {
    // the lead's own task is always its Current task while open, also when the lead pane is idle
    const line: CardLine = isLeadSelf(c.current) ? "current" : "next";
    return { line, task: c.currentTask, ...(reportedMatch(i, c.current) ? { reportedDone: true as const } : {}) };
  }
  if (c.last !== undefined && c.lastTask !== undefined && c.freshLast) {
    return { line: "last", task: c.lastTask, ...(reportedMatch(i, c.last) ? { reportedDone: true as const } : {}) };
  }
  return { line: "available" };
};

// Rows 1-6 in order: first matching rule wins.
const ruleBlocked = (i: CardStateInput, c: Ctx): CardState | undefined => {
  if (c.status !== "blocked") return undefined;
  const out: CardState = { variant: "needs", line: "needs", bucket: "needs" };
  if (c.current !== undefined && c.currentTask !== undefined) {
    out.task = c.currentTask;
    if (reportedMatch(i, c.current)) out.reportedDone = true;
  }
  return out;
};
const rulePaused = (i: CardStateInput, c: Ctx): CardState | undefined => {
  if (!(c.pausedActive && c.status !== "working")) return undefined;
  const parts = c.status === "done" ? finishedParts(i, c) : idleParts(i, c);
  return { variant: "paused", bucket: "waiting", ...parts, paused: { until: c.pausedUntil!, kind: "waiting" } };
};
const ruleWaiting = (i: CardStateInput, c: Ctx): CardState | undefined => {
  if (c.wait === undefined && c.openDepRole === undefined) return undefined;
  const waitingFor = c.wait !== undefined
    ? { role: c.wait.on, ...(c.wait.text !== undefined ? { text: c.wait.text } : {}), since: c.wait.since, via: "wait" as const }
    : { role: c.openDepRole!, since: c.current!.at, via: "dependsOn" as const };
  const stuck = waitingFor.via === "wait" && isFin(i.now) && i.now - waitingFor.since >= WAITING_STUCK_MS;
  return { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor, ...(stuck ? { stuck: true as const } : {}) };
};
const ruleWorking = (i: CardStateInput, c: Ctx): CardState | undefined => {
  if (c.status !== "working") return undefined;
  if (c.current !== undefined && c.currentTask !== undefined) {
    return { variant: "working", line: "current", bucket: "working", task: c.currentTask, ...(reportedMatch(i, c.current) ? { reportedDone: true as const } : {}) };
  }
  return { variant: "working", line: "unavailable", bucket: "working" };
};
// A `since` a little ahead of `now` is the page's clock tick, not the future (age.ts has the same slack). No `since`, no claim that it just finished.
const justDone = (i: CardStateInput): boolean =>
  isFin(i.now) && isFin(i.since) && i.since >= 0 && i.since <= i.now + STARTED_FUTURE_SLACK_MS && isFin(i.doneWindowMs) && i.now - i.since <= i.doneWindowMs;
const ruleFinished = (i: CardStateInput, c: Ctx): CardState | undefined => {
  if (c.status !== "done" || !justDone(i)) return undefined;
  return { variant: "finished", bucket: "finished", ...finishedParts(i, c) };
};
const ruleIdleUnknown = (i: CardStateInput, c: Ctx): CardState | undefined => {
  if (c.status !== "idle" && c.status !== "unknown" && c.status !== "done") return undefined; // done: past the window (ruleFinished)
  if (c.status === "unknown") return { variant: "unknown", bucket: "idle", ...idleParts(i, c) };
  const done = c.lastTask?.doneAt;
  const completed = c.current === undefined && done !== undefined && isFin(i.now) && i.now - done <= COMPLETED_MAX_MS ? { title: c.lastTask!.title, at: done } : undefined;
  return { variant: "idle", bucket: "idle", ...idleParts(i, c), ...(c.current !== undefined ? { assigned: true as const } : {}), ...(completed !== undefined ? { completed } : {}) };
};
const RULES: ReadonlyArray<(i: CardStateInput, c: Ctx) => CardState | undefined> = [
  ruleBlocked, rulePaused, ruleWaiting, ruleWorking, ruleFinished, ruleIdleUnknown,
];

export function cardState(i: CardStateInput): CardState {
  try {
    const src = i !== null && typeof i === "object" ? i : ({} as CardStateInput);
    const c = buildCtx(src);
    let result: CardState | undefined;
    for (const rule of RULES) {
      result = rule(src, c);
      if (result !== undefined) break;
    }
    if (result === undefined) result = { variant: "unknown", line: "available", bucket: "idle" };
    if (c.pausedActive && result.variant !== "paused") {
      result = { ...result, paused: { until: c.pausedUntil!, kind: "neutral" } };
    }
    return result;
  } catch {
    return { variant: "unknown", line: "available", bucket: "idle" };
  }
}
