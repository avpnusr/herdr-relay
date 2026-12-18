// [lc59 F3] The queue page as sentences: pure (no DOM, no signals, no clock of its own). Every string that comes from the answer is a task id
// (regex-checked by the shared parser) and is returned untouched; the component renders each one as a text node.
import type { EntryView, QueueAnswer, QueueWorkerView } from "../../src/shared/queueview.ts";
import { ageText } from "./age.ts";

export interface EntryLine { id: string; task: string; text: string }
export interface WorkerBlock { worker: string; held: boolean; pane: string; status?: string; running?: { task: string; text: string }; warnings: string[]; queued: EntryLine[]; more?: string; done?: string }
export interface PageView { notes: string[]; blocks: WorkerBlock[]; message?: string }

/** "5 min ago", and "just now" where the formatter says "now" (under a minute). */
const ago = (ms: number): string => { const t = ageText(ms); return t === "now" ? "just now" : `${t} ago`; };

const PANE = { ok: "agent running", absent: "agent not running", duplicate: "two agent panes", unknown: "agent unknown" } as const;
const MESSAGE = {
  container: "The queue is not available for container sessions.",
  unknown: "This session is not running, so there is no queue to show.",
  none: "No queue yet.",
  too_large: "The queue log is too large to show.",
  ok: "No queue yet.", // only when there are no workers
} as const;

function block(w: QueueWorkerView, now: number): WorkerBlock {
  const warnings: string[] = [];
  let running: WorkerBlock["running"];
  if (w.running !== undefined) {
    const r: EntryView = w.running;
    running = { task: r.task, text: r.dropped === true ? "dropped; the worker may still have it" : `sent ${ago(now - (r.sentAt ?? now))}, waiting for done` };
    if (w.pane === "absent") warnings.push("worker not running; this brief may be lost");
  }
  if (w.relaunched) warnings.push("This worker was restarted after this brief was sent; it may not have it.");
  const newest = w.done[0];
  return {
    worker: w.worker, held: w.held, pane: PANE[w.pane],
    ...(w.pane === "ok" && w.status !== undefined ? { status: w.status } : {}),
    ...(running !== undefined ? { running } : {}),
    warnings,
    queued: w.queued.map((e) => ({ id: e.id, task: e.task, text: `added ${ago(now - e.addedAt)}` })),
    ...(w.queuedCount > w.queued.length ? { more: `and ${w.queuedCount - w.queued.length} more` } : {}),
    ...(w.doneCount > 0 ? { done: `finished ${w.doneCount}${newest !== undefined && newest.doneAt !== undefined ? `, latest: ${newest.task}, ${ago(now - newest.doneAt)}` : ""}` } : {}),
  };
}

export function pageView(a: QueueAnswer | undefined, state: "idle" | "waiting" | "noanswer", now: number): PageView {
  if (a === undefined) return { notes: [], blocks: [], message: state === "noanswer" ? "No answer from the server." : "Loading..." };
  const notes: string[] = [];
  if (state === "noanswer") notes.push("No answer from the server; showing the last answer."); // the shown answer may be old
  if (a.state === "ok" || a.state === "none") {
    if (a.skipped > 0) notes.push(`${a.skipped} unreadable line(s) in the queue log were skipped.`);
    if (a.holdAll) notes.push("All workers are held.");
  }
  const blocks = a.state === "ok" ? a.workers.map((w) => block(w, now)) : [];
  return { notes, blocks, ...(blocks.length === 0 ? { message: MESSAGE[a.state] } : {}) };
}
