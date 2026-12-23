// lc67 B3a: the write side of assignments (no CLI here). Fixed whys only, never a path or input text.
import { statSync } from "node:fs";
import { newId } from "../shared/ideas.ts";
import {
  PROGRESS_LINE_MAX, PROGRESS_LOG_MAX, PROGRESS_MIN_MS, ROLE_RE, TASK_RE, encodeQueueEvent, type Assign, type QueueBy, type QueueEvent, type QueueState,
} from "../shared/queue.ts";
import {
  ASSIGN_OPEN_PER_WORKER, isAssignFrom, isBriefName, isDepends, isKind, isMission, isProgressLabel, isSummary, isTitle, isVerdict, parseProgressBody,
  type ProgressStage,
} from "../shared/queueassign.ts";
import { isSessionName } from "./ids.ts";
import {
  appendQueue, callerOf, checkDoc, ensureQueueDir, readQueue, type Team,
} from "./queuefile.ts";

export interface AssignArgs {
  dir: string; // queue dir
  session: string;
  team: Team;
  projectDir: string;
  pane: string;
  forRole?: string;
  worker: string;
  task: string;
  title: string;
  summary?: string;
  mission?: string;
  kind?: "task" | "review";
  brief?: string; // NAME only
  dependsOn?: string[];
  now: number;
  rand?: () => string;
  uid?: number;
  gid?: number;
}

const isRole = (v: unknown): v is string => typeof v === "string" && ROLE_RE.test(v);
const isTask = (v: unknown): v is string => typeof v === "string" && TASK_RE.test(v);

export function assignEntry(a: AssignArgs): { ok: true; id: string } | { ok: false; why: string; code: "refused" | "full" | "failed" } {
  const refused = (why: string): { ok: false; why: string; code: "refused" } => ({ ok: false, why, code: "refused" });
  // (1) caller
  const caller = callerOf(a.team, a.pane);
  if (caller === undefined) return refused("not allowed: this pane is not part of the team");
  let from: string;
  let by: QueueBy;
  const leadSelf = a.worker === "lead"; // the LEAD pane records its own task: worker lead, from lead, by lead
  if (caller.who === "lead") {
    if (a.forRole !== undefined) {
      if (!isAssignFrom(a.forRole) || !Object.hasOwn(a.team.roles, a.forRole) || leadSelf) return refused("unknown role");
      from = a.forRole;
    } else {
      from = "lead";
    }
    by = "lead";
  } else {
    if (a.forRole !== undefined) return refused("only the lead may record for another role");
    if (leadSelf) return refused("only the lead may record its own task");
    from = caller.role;
    by = "worker";
  }
  if (!isAssignFrom(from)) return refused("unknown role"); // parser would refuse this from/forRole
  // (2) assignee
  if (!isRole(a.worker) || (!leadSelf && !Object.hasOwn(a.team.roles, a.worker))) return refused("unknown role");
  if (a.worker === from && !leadSelf) return refused("a role cannot assign to itself");
  // (3) task/title/summary/kind/dependsOn
  if (!isTask(a.task)) return refused("bad task id");
  if (!isTitle(a.title)) return refused("bad title");
  if (a.summary !== undefined && !isSummary(a.summary)) return refused("bad summary");
  if (a.mission !== undefined && !isMission(a.mission)) return refused("bad mission");
  const kind = a.kind ?? "task";
  if (!isKind(kind)) return refused("bad kind");
  if (a.dependsOn !== undefined) {
    if (!isDepends(a.dependsOn, isTask)) return refused("bad dependencies");
    if (a.dependsOn.includes(a.task)) return refused("a task cannot depend on itself");
  }
  // (4) optional brief NAME + doc check in this project
  if (a.brief !== undefined) {
    if (!isBriefName(a.brief)) return refused("bad brief name");
    const b = checkDoc(`${a.projectDir}/.herdr-team/briefs/${a.brief}`, "briefs", { uid: a.uid, gid: a.gid });
    if (!b.ok) return refused(b.why);
    if (b.dir !== a.projectDir) return refused("brief is not in this project");
  }
  // (5) queue dir/log/cap
  if (ensureQueueDir(a.dir, a.uid) === "bad_dir") return { ok: false, why: "bad queue dir", code: "failed" };
  const r = readQueue(a.dir, a.session);
  if (r === undefined) return { ok: false, why: "queue log unreadable", code: "failed" };
  if (r.state === "too_large") return { ok: false, why: "queue log too large", code: "full" };
  const open = r.q.assigns.filter((x) => x.worker === a.worker && x.doneAt === undefined && !x.dropped).length;
  if (open >= ASSIGN_OPEN_PER_WORKER) return { ok: false, why: "the worker has too many open assignments", code: "full" };
  // (6) id + append
  const id = newId([...r.q.entries.map((e) => e.id), ...r.q.assigns.map((x) => x.id)], a.rand);
  const ev: Extract<QueueEvent, { t: "assign" }> = {
    t: "assign", id, task: a.task, worker: a.worker, from, by, kind, title: a.title,
    ...(a.summary !== undefined ? { summary: a.summary } : {}),
    ...(a.mission !== undefined ? { mission: a.mission } : {}),
    ...(a.brief !== undefined ? { brief: a.brief } : {}),
    ...(a.dependsOn !== undefined ? { dependsOn: [...a.dependsOn] } : {}),
    dir: a.projectDir, ts: a.now,
  };
  const w = appendQueue(a.dir, a.session, ev);
  if (w === "full") return { ok: false, why: "queue log is full", code: "full" };
  if (w === "failed") return { ok: false, why: "queue write failed", code: "failed" };
  return { ok: true, id };
}

/** The LAST open assignment for a task, restricted by lead forRole or the caller's own role;
 *  a lead call without forRole seeing open assignments of this task for different workers is ambiguous. */
export function pickAssign(
  q: QueueState,
  task: string,
  caller: { who: "lead" } | { who: "role"; role: string },
  forRole?: string,
  projectDir?: string,
): Assign | undefined | "ambiguous" {
  const open = q.assigns.filter((a) => {
    if (a.task !== task || a.doneAt !== undefined || a.dropped) return false;
    if (projectDir !== undefined && a.dir !== projectDir) return false;
    if (a.entryId !== undefined) {
      const en = q.entries.find((x) => x.id === a.entryId);
      if (en !== undefined && en.sentAt === undefined) return false; // still queued, not delivered
    }
    return true;
  });
  if (caller.who === "role") {
    const want = caller.role;
    for (let i = open.length - 1; i >= 0; i--) if (open[i]!.worker === want) return open[i];
    return undefined;
  }
  if (forRole !== undefined) {
    for (let i = open.length - 1; i >= 0; i--) if (open[i]!.worker === forRole) return open[i];
    return undefined;
  }
  if (open.length === 0) return undefined;
  if (new Set(open.map((a) => a.worker)).size > 1) return "ambiguous";
  return open[open.length - 1];
}

/** Validate the optional extras of a `done` event: report is checked as a doc NAME in
 *  this project under .herdr-team/reports; a verdict is only for review assignments. */
export function doneExtras(a: {
  projectDir: string;
  assign?: Assign;
  summary?: string;
  report?: string;
  verdict?: string;
  uid?: number;
  gid?: number;
}): { ok: true; summary?: string; report?: string; verdict?: "approved" | "changes" } | { ok: false; why: string } {
  if (a.summary !== undefined && !isSummary(a.summary)) return { ok: false, why: "bad summary" };
  if (a.verdict !== undefined) {
    if (!isVerdict(a.verdict)) return { ok: false, why: "bad verdict" };
    if (a.assign?.kind !== "review") return { ok: false, why: "a verdict is only for review assignments" };
  }
  if (a.report !== undefined) {
    if (!isBriefName(a.report)) return { ok: false, why: "bad report name" };
    const c = checkDoc(`${a.projectDir}/.herdr-team/reports/${a.report}`, "reports", { uid: a.uid, gid: a.gid });
    if (!c.ok) return { ok: false, why: c.why };
    if (c.dir !== a.projectDir) return { ok: false, why: "report is not in this project" };
  }
  return {
    ok: true,
    ...(a.summary !== undefined ? { summary: a.summary } : {}),
    ...(a.report !== undefined ? { report: a.report } : {}),
    ...(a.verdict !== undefined ? { verdict: a.verdict as "approved" | "changes" } : {}),
  };
}

export interface ProgressArgs {
  dir: string; // queue dir
  session: string;
  team: Team;
  projectDir: string;
  pane: string;
  forRole?: string;
  task: string;
  done?: number;
  total?: number;
  failed?: number;
  stages?: ProgressStage[];
  next?: string;
  label: string;
  now: number;
  uid?: number;
}

export type ProgressResult =
  | { ok: true; wrote: true; worker: string }
  | { ok: true; wrote: false; why: "skipped" | "skipped (log budget used)" }
  | { ok: false; why: string; code: "refused" | "full" | "failed" };

/** Fold a progress report onto the caller's OPEN assignment in the caller's project
 *  (same caller rules as done). Writes at most once per assignment per 30 s (the first
 *  done == total is excepted); skips (wrote: false) once the log is over 512 KiB. */
export function progressEntry(a: ProgressArgs): ProgressResult {
  const refused = (why: string): ProgressResult => ({ ok: false, why, code: "refused" });
  const caller = callerOf(a.team, a.pane);
  if (caller === undefined) return refused("not allowed: this pane is not part of the team of this session");
  if (a.forRole !== undefined) {
    if (caller.who !== "lead") return refused("only the lead may name another role");
    if (a.forRole !== "lead" && (!ROLE_RE.test(a.forRole) || !Object.hasOwn(a.team.roles, a.forRole))) return refused("unknown role");
  }
  if (!isSessionName(a.session)) return { ok: false, why: "bad session", code: "failed" };
  if (!isTask(a.task)) return refused("bad task id");
  if ((a.done !== undefined || a.total !== undefined)
    && (a.done === undefined || a.total === undefined
      || !Number.isSafeInteger(a.done) || a.done < 0
      || !Number.isSafeInteger(a.total) || a.total < 1 || a.total > 1_000_000 || a.done > a.total)) {
    return refused("progress must be done/total with 0 <= done <= total <= 1000000");
  }
  if (!isProgressLabel(a.label)) return refused("label must be 1 to 60 plain characters");
  const body = parseProgressBody({
    label: a.label,
    ...(a.done !== undefined && a.total !== undefined ? { done: a.done, total: a.total } : {}),
    ...(a.failed !== undefined ? { failed: a.failed } : {}),
    ...(a.stages !== undefined ? { stages: a.stages } : {}),
    ...(a.next !== undefined ? { next: a.next } : {}),
  }, "");
  if (body === undefined) return refused("bad progress report");
  if (ensureQueueDir(a.dir, a.uid) !== "ok") return { ok: false, why: "bad queue dir", code: "failed" };
  let size = 0;
  try { size = statSync(`${a.dir}/${a.session}.jsonl`).size; } catch { /* no log yet: nothing to fold */ }
  if (size > PROGRESS_LOG_MAX) return { ok: true, wrote: false, why: "skipped (log budget used)" };
  const r = readQueue(a.dir, a.session);
  if (r === undefined) return { ok: false, why: "queue log unreadable", code: "failed" };
  if (r.state === "too_large") return { ok: false, why: "queue log too large", code: "full" };
  const picked = pickAssign(r.q, a.task, caller, a.forRole, a.projectDir);
  if (picked === undefined) return refused("not found (that brief was never sent)");
  if (picked === "ambiguous") return refused("several roles have this task: pass --for <role>");
  const assign = picked;
  const prev = assign.progress;
  if (a.now < assign.ts || (prev !== undefined && a.now < prev.at)) {
    return { ok: true, wrote: false, why: "skipped" };
  }
  // done === total is also true when both are undefined: only real counts complete
  const firstComplete = a.done !== undefined && a.total !== undefined && a.done === a.total && assign.progressComplete !== true;
  if (prev !== undefined && a.now - prev.at < PROGRESS_MIN_MS && !firstComplete) {
    return { ok: true, wrote: false, why: "skipped" };
  }
  // by:"lead" is written only when the lead reported for another role
  const by: "lead" | undefined = caller.who === "lead" && assign.worker !== "lead" ? "lead" : undefined;
  const ev: Extract<QueueEvent, { t: "progress" }> = {
    t: "progress", task: a.task, worker: assign.worker, label: body.label,
    ...(body.done !== undefined ? { done: body.done, total: body.total } : {}),
    ...(body.failed !== undefined ? { failed: body.failed } : {}),
    ...(body.stages !== undefined ? { stages: body.stages } : {}),
    ...(body.next !== undefined ? { next: body.next } : {}),
    ...(by !== undefined ? { by } : {}),
    ts: a.now,
  };
  if (new TextEncoder().encode(encodeQueueEvent(ev)).length > PROGRESS_LINE_MAX) return refused("progress line is too long");
  const w = appendQueue(a.dir, a.session, ev);
  if (w === "full") return { ok: false, why: "queue log is full", code: "full" };
  if (w === "failed") return { ok: false, why: "queue write failed", code: "failed" };
  return { ok: true, wrote: true, worker: assign.worker };
}
