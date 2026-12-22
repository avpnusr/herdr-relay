// The progress an agent reported for its open assignment [lc76 design C, secrules 11-20]: pure. No report = no bar. The label is agent text: the views show it as a text node, never parsed.
import type { AssignmentProgress, AssignmentView } from "../../../src/shared/assignview.ts";
import { ageLabel } from "../lastmessage.ts";

export const PROGRESS_OLD_MS = 15 * 60_000;
const SKEW_MS = 60_000; // further ahead than this and the time is not believed: nobody can pin a bar as fresh

export interface ProgressView { done: number; total: number; label: string; reported: string; old: boolean }

export function progressView(p: AssignmentProgress | undefined, now: number): ProgressView | undefined {
  if (p === undefined) return undefined;
  const age = p.at > now + SKEW_MS ? undefined : ageLabel(p.at, now);
  return { done: p.done, total: p.total, label: p.label, reported: age === undefined ? "report time unknown" : `reported ${age}`, old: age === undefined || now - p.at > PROGRESS_OLD_MS };
}

const norm = (r: string): string => r.trim().toLowerCase();

/** The report on this worker's OPEN assignment `task` (a card's current task). */
export function progressOf(assignments: readonly AssignmentView[] | undefined, role: string, task: string | undefined): AssignmentProgress | undefined {
  if (task === undefined) return undefined;
  return assignments?.find((a) => a.state === "open" && a.task === task && norm(a.worker) === norm(role))?.progress;
}
