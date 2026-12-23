// lc67 e1: the Handoff model (rows 1-9 and 12 of the state machine; pure, no clock but `now`).
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { QueueAnswer, QueueWaitView, RoleFact } from "../../../src/shared/queueview.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { relaunchStarted } from "../../../src/shared/cardstate.ts";
import { reportedDoneOf } from "./reporteddone.ts";
import { isWaitLive, WAIT_FUTURE_SLACK_MS } from "./waitlive.ts";
import type { Life } from "./lifecycle.ts";
import { isNum, isStr, list, rec } from "./loose.ts";

export const HANDOFF_MAX = 20;
export const STALE_OPEN_MS = 24 * 3_600_000;
export const RESULT_WINDOW_MS = 24 * 3_600_000;
export const DONE_PER_WORKER = 3;

const MAX_AT = 8_640_000_000_000_000;
const STATE_RANK: Readonly<Record<HandoffState, number>> = { assigned: 0, waiting: 1, reported: 2, result: 3, message: 4 };

export type HandoffState = "assigned" | "waiting" | "reported" | "result" | "message";
export type HandoffRef =
  | { t: "assign"; worker: string; task: string; review: boolean; verdict?: "approved" | "changes" }
  | { t: "queue"; worker: string; task: string }
  | { t: "wait"; worker: string; on: string }
  | { t: "messages"; n: number };
export interface Handoff {
  id: string;
  from: string;
  to: string;
  subject?: string;
  state: HandoffState;
  at: number;
  ref: HandoffRef;
  /** the lifecycle this row speaks for [lc85 d1] */ life?: Life;
}
export interface HandoffModelArgs {
  session: string;
  now: number;
  queue?: QueueAnswer;
  assignments?: readonly AssignmentView[];
  waits: readonly QueueWaitView[];
  links?: TimelineAnswer;
  feed?: readonly FeedEntry[];
  leadPane?: string;
  paneOf?: ReadonlyMap<string, unknown>;
  roles?: readonly RoleFact[];
  /** row ids another row speaks for: no row and no cap slot, but still there as dependencies [lc85 d1] */
  hide?: ReadonlySet<string>;
}

const isAt = (v: unknown): v is number => isNum(v) && v >= 0 && v <= MAX_AT;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** The ONE Handoff order: at desc, state rank, then to/from/subject. */
export const compareHandoffs = (x: Handoff, y: Handoff): number =>
  (y.at - x.at)
  || (STATE_RANK[x.state] - STATE_RANK[y.state])
  || cmp(x.to, y.to)
  || cmp(x.from, y.from)
  || cmp(x.subject ?? "", y.subject ?? "");
const titleOf = (r: Record<string, unknown>, task: string): string =>
  isStr(r.title) && r.title.trim() !== "" ? r.title : task;
const verdictOf = (r: Record<string, unknown>, review: boolean): "approved" | "changes" | undefined =>
  review && (r.verdict === "approved" || r.verdict === "changes") ? r.verdict : undefined;
const assignRef = (worker: string, task: string, review: boolean, verdict?: "approved" | "changes"): HandoffRef =>
  ({ t: "assign", worker, task, review, ...(verdict !== undefined ? { verdict } : {}) });

/** A role -> pane lookup that treats more than one pane (array/Set value) as ambiguous (undefined). */
const paneFor = (paneOf: ReadonlyMap<string, unknown> | undefined, role: string): string | undefined => {
  if (paneOf === null || paneOf === undefined || typeof paneOf !== "object") return undefined;
  let v: unknown;
  try {
    const get = (paneOf as { get?: unknown }).get;
    if (typeof get !== "function") return undefined;
    v = (paneOf as ReadonlyMap<string, unknown>).get(role);
  } catch {
    return undefined;
  }
  if (isStr(v)) return v;
  if (Array.isArray(v)) {
    const strs = v.filter(isStr);
    return v.length === 1 && strs.length === 1 ? strs[0] : undefined;
  }
  if (v instanceof Set) {
    const arr = [...v];
    const strs = arr.filter(isStr);
    return arr.length === 1 && strs.length === 1 ? strs[0] : undefined;
  }
  return undefined;
};

const validAssignment = (raw: unknown): Record<string, unknown> | undefined => {
  const r = rec(raw);
  if (r === undefined) return undefined;
  if (!isStr(r.worker) || !isStr(r.task) || !isStr(r.from) || !isAt(r.at)) return undefined;
  if (r.state !== "queued" && r.state !== "open" && r.state !== "done") return undefined;
  return r;
};

/** When each role was relaunched: an open assignment older than that is gone (same rule as cardstate, a future start is ignored). */
export function startedByRole(roles: unknown, now: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of list(roles)) {
    const rr = rec(raw);
    if (rr === undefined || !isStr(rr.role)) continue;
    const st = relaunchStarted(rr.started, now);
    if (st !== undefined) out.set(rr.role, st);
  }
  return out;
}

/** Build the Handoff rows for the room (assignments, queue-log fallback, declared waits). */
export function buildHandoffModel(a: HandoffModelArgs): Handoff[] {
  try {
    if (a === null || a === undefined || typeof a !== "object") return [];
    const now = isNum(a.now) ? a.now : 0;
    const queue = rec(a.queue);
    const assignmentsRaw = a.assignments !== undefined ? list(a.assignments) : list(queue?.assignments);
    const validAsgs: Record<string, unknown>[] = [];
    const assignmentKeys = new Set<string>();
    for (const raw of assignmentsRaw) {
      const r = validAssignment(raw);
      if (r === undefined) continue;
      validAsgs.push(r);
      assignmentKeys.add(`${r.worker as string}|${r.task as string}`);
    }
    const rows: Handoff[] = [];
    const results: Array<{ row: Handoff; worker: string }> = [];
    const feed = list(a.feed) as unknown as FeedEntry[];
    const leadPane = isStr(a.leadPane) ? a.leadPane : undefined;
    const startedAt = startedByRole(a.roles, now);

    for (const r of validAsgs) {
      const worker = r.worker as string;
      const task = r.task as string;
      const from = r.from as string;
      const at = r.at as number;
      const state = r.state as string;
      if (worker === "lead" && from === "lead") continue; // the lead's own task is not a handoff
      if (state === "queued") continue; // row 2: nothing handed over
      if (state === "open") { // S3: role started hides old open assigns (same rule as cardstate, future started ignored)
        const started = startedAt.get(worker);
        if (started !== undefined && started > at) continue;
      }
      const review = r.kind === "review";
      const verdict = verdictOf(r, review);
      const ref = assignRef(worker, task, review, verdict);
      const id = `a|${worker}|${task}|${at}`;
      if (a.hide?.has(id) === true) continue;
      const subject = titleOf(r, task);
      if (state === "done") {
        const doneAt = r.doneAt;
        if (!isAt(doneAt)) continue;
        if (now - doneAt > RESULT_WINDOW_MS) continue; // row 6: done older than 24 h dropped
        const row: Handoff = { id, from: worker, to: from, subject, state: "result", at: doneAt, ref };
        results.push({ row, worker });
        continue;
      }
      if (now - at > STALE_OPEN_MS) continue; // row 7: stale open assignment dropped
      let reported: { task: string; at: number } | undefined;
      const workerPane = paneFor(a.paneOf, worker);
      if (workerPane !== undefined && leadPane !== undefined) {
        reported = reportedDoneOf(feed, workerPane, leadPane); // N7: any assigner, DONE must be confirmed worker -> lead
      }
      if (reported !== undefined && reported.task === task && reported.at >= at) {
        rows.push({ id, from: worker, to: "lead", subject, state: "reported", at: reported.at, ref });
        continue;
      }
      let depWorker: string | undefined;
      let depSubject: string | undefined;
      for (const depTask of list(r.dependsOn)) {
        if (!isStr(depTask)) continue;
        const dep = validAsgs.find((x) => x.task === depTask && x.state !== "done" && x.worker !== worker);
        if (dep !== undefined && isStr(dep.worker)) {
          depWorker = dep.worker;
          depSubject = titleOf(dep, isStr(dep.task) ? dep.task : depTask);
          break;
        }
      }
      if (depWorker !== undefined) { // row 3: waiting for an existing, not-done dependency (other worker)
        rows.push({ id, from: depWorker, to: worker, subject: depSubject ?? subject, state: "waiting", at, ref });
        continue;
      }
      const rowAt = isAt(r.sentAt) ? r.sentAt : at; // row 1: sentAt ?? at
      rows.push({ id, from, to: worker, subject, state: "assigned", at: rowAt, ref });
    }

    // row 8: queue-log fallback for (worker, task) pairs with no AssignmentView
    for (const wRaw of list(queue?.workers)) {
      const v = rec(wRaw);
      if (v === undefined || !isStr(v.worker)) continue;
      const worker = v.worker;
      const fallback = (e: unknown, state: "assigned" | "result"): void => {
        const x = rec(e);
        if (x === undefined || !isStr(x.task)) return;
        const task = x.task;
        if (assignmentKeys.has(`${worker}|${task}`)) return;
        const at = state === "result"
          ? (isAt(x.doneAt) ? x.doneAt : isAt(x.sentAt) ? x.sentAt : isAt(x.addedAt) ? x.addedAt : undefined)
          : (isAt(x.sentAt) ? x.sentAt : isAt(x.addedAt) ? x.addedAt : undefined);
        if (at === undefined) return;
        if (state === "result" && now - at > RESULT_WINDOW_MS) return; // N6: same 24 h window as assign results
        const row: Handoff = {
          id: `q|${worker}|${task}|${at}`, from: "lead", to: worker, subject: task, state, at,
          ref: { t: "queue", worker, task },
        };
        if (state === "result") results.push({ row, worker });
        else rows.push(row);
      };
      if (v.running !== undefined && v.running !== null) fallback(v.running, "assigned");
      for (const d of list(v.done).slice(0, DONE_PER_WORKER)) fallback(d, "result");
    }

    // row 9: live declared waits; merge onto a dependency waiting row for the same (to, from) pair
    for (const wRaw of list(a.waits)) {
      const x = rec(wRaw);
      if (x === undefined) continue;
      if (!isWaitLive(x, now)) continue;
      const worker = x.worker as string;
      const on = x.on as string;
      const text = x.text as string;
      const since = x.since as number;
      if (!isStr(worker) || !isStr(on) || !isStr(text) || !isAt(since)) continue;
      const merge = rows.find((h) => h.state === "waiting" && h.ref.t === "assign" && h.to === worker && h.from === on);
      if (merge !== undefined) {
        // S4: the worker's own words win; render the wait form (ref/id follow the wait)
        merge.id = `w|${worker}|${on}|${since}`;
        merge.subject = text;
        merge.at = since;
        merge.ref = { t: "wait", worker, on };
        continue;
      }
      rows.push({
        id: `w|${worker}|${on}|${since}`, from: on, to: worker, subject: text, state: "waiting", at: since,
        ref: { t: "wait", worker, on },
      });
    }

    const keep = (h: Handoff): boolean => isAt(h.at) && h.at <= now + WAIT_FUTURE_SLACK_MS; // row 12
    const liveResults = results.filter((r) => keep(r.row));
    const byWorker = new Map<string, Handoff[]>();
    for (const { row, worker } of liveResults) {
      let listW = byWorker.get(worker);
      if (listW === undefined) byWorker.set(worker, listW = []);
      listW.push(row);
    }
    const capped: Handoff[] = [];
    for (const listW of byWorker.values()) {
      listW.sort((x, y) => y.at - x.at);
      capped.push(...listW.filter((h, i) => i < DONE_PER_WORKER || (h.ref.t === "assign" && h.ref.verdict === "changes"))); // requested changes are never capped away
    }
    const all = [...rows.filter(keep), ...capped];
    all.sort(compareHandoffs);
    return all.slice(0, HANDOFF_MAX);
  } catch {
    return [];
  }
}
