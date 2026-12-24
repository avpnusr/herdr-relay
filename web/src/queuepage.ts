// [lc59 F3 -> lc76 3c] The queue page as sentences: pure (no DOM, no signals, no clock of its own). Task titles come from the assignment view when they exist;
// a task id is only the fallback, and every string is rendered as a text node.
import type { AssignmentView } from "../../src/shared/assignview.ts";
import type { EntryView, QueueAnswer, QueueWaitView, QueueWorkerView } from "../../src/shared/queueview.ts";
import { ageText } from "./age.ts";
import { roleIn } from "./members.ts";
import { roleLabel } from "./room/rolelabel.ts";

/** `at` is the moment behind the age in `text` (absent when none was recorded). */
export interface EntryLine { id: string; task: string; text: string; at?: number }
export interface FinishedLine { title: string; summary?: string; text?: string; at?: number }
export interface WorkerBlock {
  worker: string; held: boolean; pane: string; status?: string;
  running?: { task: string; text: string; at?: number };
  warnings: string[]; queued: EntryLine[]; more?: string;
  waiting?: string[]; done?: string; recent?: FinishedLine[];
}
export interface PageView { notes: string[]; blocks: WorkerBlock[]; message?: string }

/** "5 min ago", and "just now" where the formatter says "now" (under a minute). */
export const ago = (ms: number): string => { const t = ageText(ms); return t === "now" ? "just now" : `${t} ago`; };

const PANE = { ok: "agent running", absent: "agent not running", duplicate: "two agent panes", unknown: "agent unknown" } as const;
const MESSAGE = {
  container: "The queue is not available for container sessions.",
  unknown: "This session is not running, so there is no queue to show.",
  none: "No queue yet.",
  too_large: "The queue log is too large to show.",
  ok: "No queue yet.", // only when there are no workers
} as const;

const keyOf = (r: string): string => r.trim().toLowerCase();

function waitingFor(worker: string, waits: readonly QueueWaitView[], assigns: readonly AssignmentView[], session: string | undefined): string[] {
  const roleName = (r: string): string => roleLabel(roleIn(session, r));
  const key = keyOf(worker);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: string): void => { if (!seen.has(t)) { seen.add(t); out.push(t); } };
  for (const w of waits) if (keyOf(w.worker) === key) add(`waiting for ${roleName(w.on)}: ${w.text}`);
  for (const a of assigns) {
    if (keyOf(a.worker) !== key || a.state === "done" || a.state === "queued") continue;
    for (const dep of a.dependsOn) {
      const d = assigns.find((x) => x.task === dep && x.state !== "done" && x.worker !== worker);
      if (d !== undefined) add(`waiting for ${roleName(d.worker)}: ${d.title}`);
    }
  }
  return out;
}

function summaryOf(a: AssignmentView | undefined): string | undefined {
  if (a === undefined) return undefined;
  const s = a.doneSummary ?? a.summary;
  return s === undefined || s === "" ? undefined : s;
}

function block(w: QueueWorkerView, now: number, assigns: readonly AssignmentView[], waits: readonly QueueWaitView[], session: string | undefined): WorkerBlock {
  const key = keyOf(w.worker);
  const title = (task: string): string => assigns.find((a) => keyOf(a.worker) === key && a.task === task)?.title ?? task;
  const warnings: string[] = [];
  let running: WorkerBlock["running"];
  if (w.running !== undefined) {
    const r: EntryView = w.running;
    running = { task: title(r.task), text: r.dropped === true ? "dropped; the worker may still have it" : `sent ${ago(now - (r.sentAt ?? now))}`, ...(r.dropped !== true && r.sentAt !== undefined ? { at: r.sentAt } : {}) };
    if (w.pane === "absent") warnings.push("worker not running; this brief may be lost");
  }
  if (w.relaunched) warnings.push("This worker was restarted after this brief was sent; it may not have it.");
  if (w.waiting === "draft") warnings.push("Waiting: unsent text or an open dialog in this agent's terminal.");
  if (w.waiting === "no_editor") warnings.push("Waiting: this agent's input box is not visible (scrolled, or something is open).");
  const waiting = waitingFor(w.worker, waits, assigns, session);
  const recent: FinishedLine[] = w.done.map((e) => {
    const a = assigns.find((x) => keyOf(x.worker) === key && x.task === e.task && x.state === "done" && x.doneAt === e.doneAt);
    const summary = summaryOf(a);
    return {
      title: a?.title ?? e.task,
      ...(summary !== undefined ? { summary } : {}),
      ...(e.doneAt !== undefined ? { text: ago(now - e.doneAt), at: e.doneAt } : {}),
    };
  });
  return {
    worker: w.worker, held: w.held, pane: PANE[w.pane],
    ...(w.pane === "ok" && w.status !== undefined ? { status: w.status } : {}),
    ...(running !== undefined ? { running } : {}),
    warnings,
    queued: w.queued.map((e) => ({ id: e.id, task: title(e.task), text: `added ${ago(now - e.addedAt)}`, at: e.addedAt })),
    ...(w.queuedCount > w.queued.length ? { more: `and ${w.queuedCount - w.queued.length} more` } : {}),
    ...(waiting.length > 0 ? { waiting } : {}),
    ...(w.doneCount > 0 ? { done: `finished ${w.doneCount}` } : {}),
    ...(recent.length > 0 ? { recent } : {}),
  };
}

export function pageView(a: QueueAnswer | undefined, state: "idle" | "waiting" | "noanswer", now: number, session?: string): PageView {
  if (a === undefined) return { notes: [], blocks: [], message: state === "noanswer" ? "No answer from the server." : "Loading..." };
  const notes: string[] = [];
  if (state === "noanswer") notes.push("No answer from the server; showing the last answer."); // the shown answer may be old
  if (a.state === "ok" || a.state === "none") {
    if (a.skipped > 0) notes.push(`${a.skipped} unreadable line(s) in the queue log were skipped.`);
    if (a.holdAll) notes.push("All workers are held.");
  }
  const waits = a.waits ?? [];
  const assigns = a.assignments ?? [];
  const blocks = a.state === "ok" ? a.workers.map((w) => block(w, now, assigns, waits, session)) : [];
  if (a.state === "ok") {
    const listed = new Set(a.workers.map((w) => keyOf(w.worker)));
    const seen = new Set<string>();
    const addWaiting = (worker: string): void => {
      const key = keyOf(worker);
      if (listed.has(key) || seen.has(key)) return;
      seen.add(key);
      const waiting = waitingFor(worker, waits, assigns, session);
      if (waiting.length > 0) blocks.push({ worker, held: false, pane: PANE.unknown, warnings: [], queued: [], waiting });
    };
    for (const w of waits) addWaiting(w.worker);
    for (const as of assigns) if (as.state !== "done") addWaiting(as.worker);
  }
  return { notes, blocks, ...(blocks.length === 0 ? { message: MESSAGE[a.state] } : {}) };
}
