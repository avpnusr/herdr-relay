// The progress an agent reported for its open assignment [lc76 design C, secrules 11-20]: pure. No report = nothing; no counts = no bar. Labels, stage names and `next` are agent text: the views show it as a text node, never parsed.
import type { AssignmentProgress, AssignmentView } from "../../../src/shared/assignview.ts";
import { ageLabel } from "../lastmessage.ts";

export const PROGRESS_OLD_MS = 15 * 60_000;
const SKEW_MS = 60_000; // further ahead than this and the time is not believed: nobody can pin a bar as fresh

export interface ProgressView { label: string; reported: string; old: boolean; done?: number; total?: number; failed?: number; stages?: AssignmentProgress["stages"]; next?: string; by?: "lead" }

/** "222 of 400, 14 failed"; undefined without counts. The ONE place that writes the numbers: a template elsewhere would print "undefined of undefined". */
export function countText(p: { done?: number; total?: number; failed?: number }): string | undefined {
  if (p.done === undefined || p.total === undefined) return undefined;
  return `${p.done} of ${p.total}${p.failed !== undefined && p.failed > 0 ? `, ${p.failed} failed` : ""}`;
}

/** `working` false = the agent is not working, so the report is not live, however new. */
export function progressView(p: AssignmentProgress | undefined, now: number, working = true): ProgressView | undefined {
  if (p === undefined) return undefined;
  const age = p.at > now + SKEW_MS ? undefined : ageLabel(p.at, now);
  const old = age === undefined || !working || now - p.at > PROGRESS_OLD_MS;
  return {
    label: p.label, reported: age === undefined ? "report time unknown" : `${old ? "last " : ""}reported ${age}`, old,
    ...(p.done !== undefined && p.total !== undefined ? { done: p.done, total: p.total } : {}),
    ...(p.failed !== undefined ? { failed: p.failed } : {}), ...(p.stages !== undefined ? { stages: p.stages } : {}),
    ...(p.next !== undefined ? { next: p.next } : {}), ...(p.by !== undefined ? { by: p.by } : {}),
  };
}

const norm = (r: string): string => r.trim().toLowerCase();

/** The report on this worker's OPEN assignment `task` (a card's current task). */
export function progressOf(assignments: readonly AssignmentView[] | undefined, role: string, task: string | undefined): AssignmentProgress | undefined {
  if (task === undefined) return undefined;
  return assignments?.find((a) => a.state === "open" && a.task === task && norm(a.worker) === norm(role))?.progress;
}
