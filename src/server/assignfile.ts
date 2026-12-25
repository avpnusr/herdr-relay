// lc67 B3a: the write side of assignments (no CLI here). Fixed whys only, never a path or input text.
import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { newId } from "../shared/ideas.ts";
import {
  PROGRESS_LINE_MAX, PROGRESS_LOG_MAX, PROGRESS_MIN_MS, QUEUE_LINE_MAX, ROLE_RE, TASK_RE, encodeQueueEvent, isClosed, type Assign, type QueueBy, type QueueEvent, type QueueState,
} from "../shared/queue.ts";
import {
  ASSIGN_OPEN_PER_WORKER, isAssignFrom, isBriefName, isDepends, isKind, isMission, isProgressLabel, isSummary, isTitle, isVerdict, parseProgressBody,
  type ProgressStage,
} from "../shared/queueassign.ts";
import { isSessionName } from "./ids.ts";
import { REVISION_FILES_MAX, ingestFiles, type IngestRefusal } from "./blobstore.ts";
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
  parent?: string; // the lead's open task this is a part of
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
  const open = r.q.assigns.filter((x) => x.worker === a.worker && !isClosed(x) && !x.dropped).length;
  if (open >= ASSIGN_OPEN_PER_WORKER) return { ok: false, why: "the worker has too many open assignments", code: "full" };
  let mission = a.mission;
  if (a.parent !== undefined) {
    const p = parentOf(r.q, a.parent, a.projectDir, a.task);
    if (!p.ok) return refused(p.why);
    mission ??= p.mission;
  }
  // (6) id + append
  const id = newId([...r.q.entries.map((e) => e.id), ...r.q.assigns.map((x) => x.id)], a.rand);
  const ev: Extract<QueueEvent, { t: "assign" }> = {
    t: "assign", id, task: a.task, worker: a.worker, from, by, kind, title: a.title,
    ...(a.summary !== undefined ? { summary: a.summary } : {}),
    ...(mission !== undefined ? { mission } : {}),
    ...(a.brief !== undefined ? { brief: a.brief } : {}),
    ...(a.dependsOn !== undefined ? { dependsOn: [...a.dependsOn] } : {}),
    ...(a.parent !== undefined ? { parent: a.parent } : {}),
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
    if (a.task !== task || isClosed(a) || a.dropped) return false;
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

/** `--parent`: the lead's own open task of this project. Parts do not nest, so no cycle can lock a task open. */
export function parentOf(q: QueueState, parent: string, projectDir: string, task: string): { ok: true; mission?: string } | { ok: false; why: string } {
  if (!isTask(parent)) return { ok: false, why: "bad parent task id" };
  if (parent === task) return { ok: false, why: "a task cannot be its own parent" };
  const p = q.assigns.filter((a) => a.worker === "lead" && a.task === parent && a.dir === projectDir && !a.dropped && !isClosed(a) && a.parent === undefined).at(-1);
  if (p === undefined) return { ok: false, why: "--parent must name an open task of the lead" };
  return { ok: true, ...(p.mission !== undefined ? { mission: p.mission } : {}) };
}

/** How many parts of the lead's task are still open (a part not sent yet counts). */
export const openParts = (q: QueueState, a: Assign): number =>
  a.worker !== "lead" ? 0 : q.assigns.filter((x) => x.parent === a.task && x.id !== a.id && x.dir === a.dir && !x.dropped && !isClosed(x)).length;

/** Was the caller's task stopped (final cancel, never done)? Asked only when no open one is left. */
export const wasCancelled = (q: QueueState, task: string, worker?: string): boolean =>
  q.assigns.some((a) => a.task === task && a.cancelFinal === true && a.doneAt === undefined && !a.dropped && (worker === undefined || a.worker === worker));

/** What `deliver` hands in to: the open assignment as for `done`, else the last one that is done (next revision). */
export function pickDelivery(
  q: QueueState,
  task: string,
  caller: { who: "lead" } | { who: "role"; role: string },
  forRole: string | undefined,
  projectDir: string,
): Assign | undefined | "ambiguous" {
  const open = pickAssign(q, task, caller, forRole, projectDir);
  if (open !== undefined) return open;
  const worker = caller.who === "role" ? caller.role : forRole;
  const done = q.assigns.filter((a) => a.task === task && a.dir === projectDir && !a.dropped && a.doneAt !== undefined && (worker === undefined || a.worker === worker));
  if (new Set(done.map((a) => a.worker)).size > 1) return "ambiguous";
  return done.at(-1);
}

const STORE_WHY: Record<IngestRefusal | "too_many" | "same_name", string> = {
  bad_session: "bad session",
  bad_dir: "the file store folder is not usable",
  too_large: "larger than 8 MiB",
  full: "the file store of this session is full (512 MiB)",
  failed: "could not store the file",
  missing: "file not found",
  outside: "not inside the project folder",
  dot_path: "a folder or file that starts with a dot (copy it to .herdr-team/reports/ first)",
  secret_name: "the name looks like a secret or key file",
  bad_name: "bad file name",
  not_file: "not a regular file",
  foreign_owner: "owned by another user",
  hardlink: "the file has several links",
  world_writable: "the file is world-writable",
  changed: "the file changed while it was read",
  too_many: `at most ${REVISION_FILES_MAX} files for one task`,
  same_name: "two files have the same name",
};

export interface DeliverArgs {
  dir: string; // queue dir; the file store is its sibling `work`
  session: string;
  assign: Assign; // picked with the project dir of the caller's team, never one taken from the log
  by: QueueBy;
  paths: string[]; // absolute
  now: number;
  rand?: () => string;
}

export type DeliverResult =
  | { ok: true; wrote: boolean; count: number; replaced: string[] }
  | { ok: false; why: string; code: "refused" | "full" | "failed" };

/** Copies the files into the store and records them as ONE `deliver` event: all of them or none. */
export function deliverEntry(a: DeliverArgs): DeliverResult {
  const refused = (why: string): DeliverResult => ({ ok: false, why, code: "refused" });
  const had = new Map((a.assign.files ?? []).map((f) => [f.name, f.sha]));
  // the limit holds for the whole revision, so it is checked before anything is copied
  if (new Set([...had.keys(), ...a.paths.map((p) => basename(resolve(p)))]).size > REVISION_FILES_MAX) return refused(STORE_WHY.too_many);
  const got = ingestFiles(`${dirname(a.dir)}/work`, a.session, a.assign.dir, a.paths);
  if (!got.ok) {
    const code = got.why === "full" ? "full" : got.why === "failed" || got.why === "bad_dir" ? "failed" : "refused";
    return { ok: false, why: `${got.index === undefined ? "" : `file ${got.index + 1}: `}${STORE_WHY[got.why]}`, code };
  }
  const files = got.files.filter((f) => had.get(f.name) !== f.sha);
  if (files.length === 0) return { ok: true, wrote: false, count: 0, replaced: [] };
  const r = readQueue(a.dir, a.session);
  if (r === undefined) return { ok: false, why: "queue log unreadable", code: "failed" };
  if (r.state === "too_large") return { ok: false, why: "queue log too large", code: "full" };
  const ev: Extract<QueueEvent, { t: "deliver" }> = {
    t: "deliver", id: newId([...r.q.entries.map((e) => e.id), ...r.q.assigns.map((x) => x.id)], a.rand),
    task: a.assign.task, worker: a.assign.worker, a: a.assign.id, files, by: a.by, dir: a.assign.dir, ts: a.now,
  };
  // never split: after `done` every event is a revision of its own
  if (new TextEncoder().encode(encodeQueueEvent(ev)).length > QUEUE_LINE_MAX) return refused("too many or too long file names for one hand-in: hand in fewer at once");
  const w = appendQueue(a.dir, a.session, ev);
  if (w === "full") return { ok: false, why: "queue log is full", code: "full" };
  if (w === "failed") return { ok: false, why: "queue write failed", code: "failed" };
  return { ok: true, wrote: true, count: files.length, replaced: files.filter((f) => had.has(f.name)).map((f) => f.name) };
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
