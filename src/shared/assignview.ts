// lc67 B2a: pure AssignmentView builder over QueueState.assigns (browser-safe, no fs/process/timers).
import { DEPENDS_MAX, ROLE_RE, TASK_RE, isClosed, type QueueBy, type QueueState } from "./queue.ts";
import { isBriefName, isKind, isMission, isSummary, isTitle, isVerdict, parseProgressBody, type AssignmentProgress } from "./queueassign.ts";

export type { AssignmentProgress } from "./queueassign.ts";

export const ASSIGN_DONE_SHOWN = 20;
export const ASSIGN_VIEW_MAX = 120;

export interface AssignmentView {
  task: string;
  worker: string;
  from: string;
  by: QueueBy;
  kind: "task" | "review";
  title: string;
  summary?: string;
  mission?: string;
  brief?: string;
  report?: string;
  verdict?: "approved" | "changes";
  dependsOn: string[];
  at: number;
  state: "queued" | "open" | "done";
  sentAt?: number;
  doneAt?: number;
  doneSummary?: string;
  recordedFor: boolean;
  progress?: AssignmentProgress;
}

export function buildAssignments(q: QueueState): AssignmentView[] {
  const assigns = Array.isArray(q?.assigns) ? q.assigns : [];
  const entries = Array.isArray(q?.entries) ? q.entries : [];
  const live: AssignmentView[] = [];
  const done: Array<{ v: AssignmentView; doneAt: number; i: number }> = [];
  for (let i = 0; i < assigns.length; i++) {
    const a = assigns[i];
    if (!a || a.dropped) continue;
    if (isClosed(a) && a.doneAt === undefined) continue; // final-cancelled: closed, not live work
    const entry = a.entryId !== undefined ? entries.find((e) => e !== null && e !== undefined && e.id === a.entryId) : undefined;
    const state: AssignmentView["state"] = a.doneAt !== undefined ? "done"
      : entry !== undefined && entry.sentAt === undefined ? "queued" : "open";
    const v: AssignmentView = {
      task: a.task,
      worker: a.worker,
      from: a.from,
      by: a.by,
      kind: a.kind,
      title: a.title,
      ...(a.summary !== undefined ? { summary: a.summary } : {}),
      ...(a.mission !== undefined ? { mission: a.mission } : {}),
      ...(a.brief !== undefined ? { brief: a.brief } : {}),
      ...(a.report !== undefined ? { report: a.report } : {}),
      ...(a.verdict !== undefined && a.kind === "review" && a.doneAt !== undefined ? { verdict: a.verdict } : {}),
      dependsOn: Array.isArray(a.dependsOn) ? [...a.dependsOn] : [],
      at: a.ts,
      state,
      ...(a.sentAt !== undefined ? { sentAt: a.sentAt } : {}),
      ...(a.doneAt !== undefined ? { doneAt: a.doneAt } : {}),
      ...(a.doneSummary !== undefined ? { doneSummary: a.doneSummary } : {}),
      recordedFor: a.by === "lead" && a.from !== "lead",
      ...(state === "open" && a.progress !== undefined
        ? {
            progress: {
              label: a.progress.label,
              at: a.progress.at,
              ...(a.progress.done !== undefined && a.progress.total !== undefined
                ? { done: a.progress.done, total: a.progress.total } : {}),
              ...(a.progress.failed !== undefined ? { failed: a.progress.failed } : {}),
              ...(a.progress.stages !== undefined
                ? { stages: a.progress.stages.map((s) => ({ name: s.name, state: s.state })) } : {}),
              ...(a.progress.next !== undefined ? { next: a.progress.next } : {}),
              ...(a.progress.by !== undefined ? { by: a.progress.by } : {}),
            },
          }
        : {}),
    };
    if (state === "done") done.push({ v, doneAt: a.doneAt!, i });
    else live.push(v);
  }
  // newest done first; ties: the assignment later in the file first
  done.sort((x, y) => (y.doneAt - x.doneAt) || (y.i - x.i));
  const doneNewest = done.slice(0, ASSIGN_DONE_SHOWN).map((x) => x.v);
  // shortcut: more than 120 open assignments are cut, the queue itself caps at 20/200
  const liveCapped = live.slice(0, ASSIGN_VIEW_MAX);
  const room = Math.max(0, ASSIGN_VIEW_MAX - liveCapped.length);
  return [...liveCapped, ...doneNewest.slice(0, room)];
}


// --- lc67 B2b: strict parser for the assignments in the queue answer --------------------------------

const TIME_MAX = 8_640_000_000_000_000;
const ASSIGN_ITEM_KEYS = new Set([
  "task", "worker", "from", "by", "kind", "title", "summary", "mission", "brief", "report", "verdict",
  "dependsOn", "at", "state", "sentAt", "doneAt", "doneSummary", "recordedFor", "progress",
]);
const own = (o: Record<string, unknown>, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isSafeInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= TIME_MAX;
const isTask = (v: unknown): v is string => typeof v === "string" && TASK_RE.test(v);
const isViewDeps = (v: unknown): v is string[] => {
  if (!Array.isArray(v) || v.length > DEPENDS_MAX || Object.keys(v).length !== v.length) return false;
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(v, i)) return false;
    const x = v[i];
    if (!isTask(x) || seen.has(x)) return false;
    seen.add(x);
  }
  return true;
};

/** Strict parser for a QueueAnswer.assignments list: refuses the WHOLE list on any bad item.
 *  Accepts exactly what buildAssignments produces; never throws. */
export function parseAssignments(raw: unknown): AssignmentView[] | undefined {
  try {
    if (!Array.isArray(raw) || raw.length > ASSIGN_VIEW_MAX || Object.keys(raw).length !== raw.length) return undefined;
    const out: AssignmentView[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(raw, i)) return undefined;
      const v = raw[i];
      if (typeof v !== "object" || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return undefined;
      const o = v as Record<string, unknown>;
      if (!Object.keys(o).every((k) => ASSIGN_ITEM_KEYS.has(k))) return undefined;
      if (!own(o, "task") || !isTask(o.task)) return undefined;
      if (!own(o, "worker") || typeof o.worker !== "string" || !ROLE_RE.test(o.worker)) return undefined;
      if (!own(o, "from") || !(o.from === "lead" || (typeof o.from === "string" && ROLE_RE.test(o.from)))) return undefined;
      if (!own(o, "by") || (o.by !== "lead" && o.by !== "worker")) return undefined;
      // the lead's own task: worker "lead" only from/by "lead" (same rule as the log parser)
      if (o.worker === "lead" && (o.from !== "lead" || o.by !== "lead")) return undefined;
      if (!own(o, "kind") || !isKind(o.kind)) return undefined;
      if (!own(o, "title") || !isTitle(o.title)) return undefined;
      if (!own(o, "dependsOn") || !isViewDeps(o.dependsOn)) return undefined;
      if (!own(o, "at") || !isSafeInt(o.at)) return undefined;
      if (!own(o, "state") || (o.state !== "queued" && o.state !== "open" && o.state !== "done")) return undefined;
      if (!own(o, "recordedFor") || typeof o.recordedFor !== "boolean"
        || o.recordedFor !== (o.by === "lead" && o.from !== "lead")) return undefined;
      if (own(o, "summary") && !isSummary(o.summary)) return undefined;
      if (own(o, "mission") && !isMission(o.mission)) return undefined;
      if (own(o, "brief") && !isBriefName(o.brief)) return undefined;
      if (own(o, "report") && !isBriefName(o.report)) return undefined;
      if (own(o, "verdict") && !isVerdict(o.verdict)) return undefined;
      if (own(o, "sentAt") && !isSafeInt(o.sentAt)) return undefined;
      if (own(o, "doneAt") && !isSafeInt(o.doneAt)) return undefined;
      if (own(o, "doneSummary") && !isSummary(o.doneSummary)) return undefined;
      const state = o.state as AssignmentView["state"];
      const hasDoneAt = own(o, "doneAt");
      if (state === "done") {
        if (!hasDoneAt) return undefined;
      } else if (hasDoneAt || own(o, "doneSummary") || own(o, "report") || own(o, "verdict")) return undefined;
      if (state === "queued" && own(o, "sentAt")) return undefined;
      if (own(o, "verdict") && !(o.kind === "review" && state === "done")) return undefined;
      let progress: AssignmentView["progress"];
      if (own(o, "progress")) {
        if (state !== "open") return undefined; // progress is only allowed on an open assignment
        const p = o.progress;
        if (typeof p !== "object" || p === null || Array.isArray(p) || Object.getPrototypeOf(p) !== Object.prototype) return undefined;
        const pr = p as Record<string, unknown>;
        if (!own(pr, "at") || !isSafeInt(pr.at)) return undefined;
        const { at, ...bodyRaw } = pr; // allowed-key check + shared validator
        const pb = parseProgressBody(bodyRaw, o.worker);
        if (pb === undefined) return undefined;
        progress = { ...pb, at: at as number };
      }
      out.push({
        task: o.task,
        worker: o.worker,
        from: o.from,
        by: o.by as QueueBy,
        kind: o.kind as "task" | "review",
        title: o.title,
        ...(own(o, "summary") ? { summary: o.summary as string } : {}),
        ...(own(o, "mission") ? { mission: o.mission as string } : {}),
        ...(own(o, "brief") ? { brief: o.brief as string } : {}),
        ...(own(o, "report") ? { report: o.report as string } : {}),
        ...(own(o, "verdict") ? { verdict: o.verdict as "approved" | "changes" } : {}),
        dependsOn: [...(o.dependsOn as string[])],
        at: o.at,
        state,
        ...(own(o, "sentAt") ? { sentAt: o.sentAt as number } : {}),
        ...(own(o, "doneAt") ? { doneAt: o.doneAt as number } : {}),
        ...(own(o, "doneSummary") ? { doneSummary: o.doneSummary as string } : {}),
        recordedFor: o.recordedFor,
        ...(progress !== undefined ? { progress } : {}),
      });
    }
    return out;
  } catch {
    return undefined;
  }
}
