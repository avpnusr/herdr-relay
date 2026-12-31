// The shared worker-queue model (lc56): the event types, the strict line parser, the fold
// of the append-only log and the ONE delivery-text builder. Browser-safe and pure: this
// module imports only queueassign.ts (itself importless), no fs, no process, no timers.
// Bad log lines are counted (never thrown); goText throws on PROGRAMMER input, never on
// file data. Item texts are DATA.
import { ROLE_RE, isAskOptions, isAssignFrom, isBriefName, isDeliverFiles, isDepends, isKind, isMission, isQueuePriority, isSummary, isTitle, isVerdict, parseProgressBody, type AssignmentProgress, type DeliverFile, type ProgressBody, type QueuePriority } from "./queueassign.ts";
export type { AssignmentProgress, DeliverFile, ProgressBody, ProgressStage, ProgressStageState, QueuePriority } from "./queueassign.ts";
export { ASK_OPTION_MAX, ASK_OPTIONS_MAX, ASSIGN_KINDS, BRIEF_NAME_RE, DELIVER_NAME_MAX, DELIVER_SHA_RE, DEPENDS_MAX, MISSION_RE, QUEUE_PRIORITIES, SUMMARY_RE, TITLE_RE, VERDICTS } from "./queueassign.ts";
export { ROLE_RE };

/** The JS Date max: a larger time is unusable; the server and the browser parser both cap times here. */
export const TIME_MAX = 8_640_000_000_000_000;
export const QUEUE_WORKERS = ["backend", "frontend", "tests", "debugger"] as const;
export const QUEUE_READ_ONLY_ROLES = ["architect", "planner", "explorer", "reviewer", "secrev"] as const;
export const QUEUE_WORKERS_MAX = 24; // [lc94] queueable workers of one session (= MEMBERS_MAX)
export const QUEUE_PER_WORKER = 20;
export const QUEUE_PER_SESSION = 200;
export const QUEUE_LINE_MAX = 4096;
export const ASKS_KEPT = 32; // [lc113-wholefix] keep enough that old unanswered questions survive newer ones
export const ASKS_MAX = 8; // the Room and queue answer show at most 8
export const BRIEF_MAX_BYTES = 256 * 1024;
export const TASK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/; // the first char is not '-' or '.' (secrev P2-3)
export const PROJECT_DIR_RE = /^\/[A-Za-z0-9._/@+:=,-]*$/; // the team script's HT_PATH_RE
export const ENTRY_ID_RE = /^[0-9a-f]{8}$/;
export const EXT_RE = /^req_[A-Za-z0-9_-]{22}$/; // [w114-b4] the request id of outside work
export const PROGRESS_MIN_MS = 30_000;
export const PROGRESS_LOG_MAX = 512 * 1024;
export const PROGRESS_LINE_MAX = 1024; // the CLI's line cap (the parser stays at QUEUE_LINE_MAX 4096)
// the delivery-text chars: no space, no newline, no "!" - the same class as PROJECT_DIR_RE
export const GO_BRIEF_RE = /^[A-Za-z0-9._/@+:=,-]+$/;
// the declared wait text [lc62 W1]: closed class, 1..80 chars, no newline/markup
export const WAIT_TEXT_RE = /^[A-Za-z0-9 .,:;'()\/+_-]{1,80}$/;

export type QueueBy = "lead" | "worker";
export type QueueEvent =
  | { t: "add"; id: string; worker: string; brief: string; task: string; dir: string; by: QueueBy; ts: number; title?: string; summary?: string; mission?: string; kind?: "task" | "review"; dependsOn?: string[]; owner?: true; parent?: string; revises?: string; replaces?: string; pri?: QueuePriority; now?: true; approval?: true; review?: string; ext?: string }
  | { t: "assign"; id: string; task: string; worker: string; from: string; by: QueueBy; kind: "task" | "review"; title: string; summary?: string; mission?: string; brief?: string; dependsOn?: string[]; owner?: true; parent?: string; revises?: string; replaces?: string; pri?: QueuePriority; now?: true; approval?: true; review?: string; ext?: string; dir: string; ts: number }
  | { t: "sent"; id: string; ts: number }
  | { t: "unsent"; id: string }
  | { t: "done"; task: string; worker: string; by: QueueBy; ts: number; summary?: string; report?: string; verdict?: "approved" | "changes" }
  | ({ t: "progress"; task: string; worker: string; ts: number } & ProgressBody)
  | { t: "drop"; id: string; ts?: number; by?: QueueBy }
  | { t: "hold"; worker: string } // a role or "*"
  | { t: "release"; worker: string } // a role or "*"
  | { t: "wait"; worker: string; on: string; text: string; dir: string; by: QueueBy; ts: number }
  | { t: "resume"; worker: string }
  | { t: "ask"; id: string; text: string; options?: string[]; task?: string; dir: string; ts: number }
  | { t: "askclear"; task?: string; ts?: number; by?: QueueBy }
  | { t: "amend"; id: string; ts: number; title?: string; summary?: string; mission?: string; pri?: QueuePriority | null }
  | { t: "cancel"; id: string; ts: number; final?: true }
  | { t: "deliver"; id: string; task: string; worker: string; a: string; files: DeliverFile[]; by: QueueBy; dir: string; ts: number; late?: true };

const encoder = new TextEncoder(); // available in Node and browsers alike
const byteLen = (s: string): number => encoder.encode(s).length;
const isStr = (s: unknown): s is string => typeof s === "string";
const isTs = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= TIME_MAX; // epoch ms, JS Date range
const isBy = (s: unknown): s is QueueBy => s === "lead" || s === "worker"; // v2.1: never "server"
const isRole = (s: unknown): s is string => isStr(s) && ROLE_RE.test(s);
const isReviewTarget = (s: unknown): s is string => s === "lead" || isRole(s);
const isId = (s: unknown): s is string => isStr(s) && ENTRY_ID_RE.test(s);
const isTask = (s: unknown): s is string => isStr(s) && TASK_RE.test(s);
const isExt = (s: unknown): s is string => isStr(s) && EXT_RE.test(s);

// a brief path: absolute, no NUL, no newline, <= 1024 chars
const isBrief = (s: unknown): s is string =>
  isStr(s) && s.startsWith("/") && s.length <= 1024 && !s.includes("\0") && !s.includes("\n") && !s.includes("\r");

// hold/release accept exactly "*"; add/done need a real role
const isWorkerOrStar = (s: unknown, allowStar: boolean): s is string =>
  isStr(s) && (s === "*" ? allowStar : ROLE_RE.test(s));

/** One JSON line + "\n", the keys in the order of the type above. */
export function encodeQueueEvent(e: QueueEvent): string {
  const o: Record<string, unknown> = { t: e.t };
  if (e.t === "add") {
    Object.assign(o, { id: e.id, worker: e.worker, brief: e.brief, task: e.task, dir: e.dir, by: e.by, ts: e.ts });
    if (e.title !== undefined) o.title = e.title;
    if (e.summary !== undefined) o.summary = e.summary;
    if (e.mission !== undefined) o.mission = e.mission;
    if (e.kind !== undefined) o.kind = e.kind;
    if (e.dependsOn !== undefined) o.dependsOn = e.dependsOn;
    if (e.owner !== undefined) o.owner = e.owner;
    if (e.parent !== undefined) o.parent = e.parent;
    if (e.revises !== undefined) o.revises = e.revises;
    if (e.replaces !== undefined) o.replaces = e.replaces;
    if (e.pri !== undefined) o.pri = e.pri;
    if (e.now !== undefined) o.now = e.now;
    if (e.approval !== undefined) o.approval = e.approval;
    if (e.review !== undefined) o.review = e.review;
    if (e.ext !== undefined) o.ext = e.ext;
  } else if (e.t === "assign") {
    o.id = e.id; o.task = e.task; o.worker = e.worker; o.from = e.from; o.by = e.by; o.kind = e.kind; o.title = e.title;
    if (e.summary !== undefined) o.summary = e.summary;
    if (e.mission !== undefined) o.mission = e.mission;
    if (e.brief !== undefined) o.brief = e.brief;
    if (e.dependsOn !== undefined) o.dependsOn = e.dependsOn;
    if (e.owner !== undefined) o.owner = e.owner;
    if (e.parent !== undefined) o.parent = e.parent;
    if (e.revises !== undefined) o.revises = e.revises;
    if (e.replaces !== undefined) o.replaces = e.replaces;
    if (e.pri !== undefined) o.pri = e.pri;
    if (e.now !== undefined) o.now = e.now;
    if (e.approval !== undefined) o.approval = e.approval;
    if (e.review !== undefined) o.review = e.review;
    if (e.ext !== undefined) o.ext = e.ext;
    o.dir = e.dir; o.ts = e.ts;
  } else if (e.t === "sent") Object.assign(o, { id: e.id, ts: e.ts });
  else if (e.t === "unsent") Object.assign(o, { id: e.id });
  else if (e.t === "done") {
    Object.assign(o, { task: e.task, worker: e.worker, by: e.by, ts: e.ts });
    if (e.summary !== undefined) o.summary = e.summary;
    if (e.report !== undefined) o.report = e.report;
    if (e.verdict !== undefined) o.verdict = e.verdict;
  } else if (e.t === "progress") {
    Object.assign(o, { task: e.task, worker: e.worker });
    if (e.done !== undefined) { o.done = e.done; o.total = e.total; }
    if (e.failed !== undefined) o.failed = e.failed;
    if (e.stages !== undefined) o.stages = e.stages.map((s) => ({ name: s.name, state: s.state }));
    o.label = e.label;
    if (e.next !== undefined) o.next = e.next;
    if (e.by !== undefined) o.by = e.by;
    o.ts = e.ts;
  }
  else if (e.t === "drop") {
    o.id = e.id;
    if (e.ts !== undefined) o.ts = e.ts;
    if (e.by !== undefined) o.by = e.by;
  } else if (e.t === "wait") Object.assign(o, { worker: e.worker, on: e.on, text: e.text, dir: e.dir, by: e.by, ts: e.ts });
  else if (e.t === "resume") Object.assign(o, { worker: e.worker });
  else if (e.t === "ask") Object.assign(o, { id: e.id, text: e.text, ...(e.options !== undefined ? { options: e.options } : {}), ...(e.task !== undefined ? { task: e.task } : {}), dir: e.dir, ts: e.ts });
  else if (e.t === "askclear") {
    if (e.task !== undefined) o.task = e.task;
    if (e.ts !== undefined) o.ts = e.ts;
    if (e.by !== undefined) o.by = e.by;
  } else if (e.t === "amend") {
    o.id = e.id; o.ts = e.ts;
    if (e.title !== undefined) o.title = e.title;
    if (e.summary !== undefined) o.summary = e.summary;
    if (e.mission !== undefined) o.mission = e.mission;
    if (e.pri !== undefined) o.pri = e.pri;
  } else if (e.t === "cancel") {
    o.id = e.id; o.ts = e.ts;
    if (e.final !== undefined) o.final = e.final;
  } else if (e.t === "deliver") {
    o.id = e.id; o.task = e.task; o.worker = e.worker; o.a = e.a;
    o.files = e.files.map((f) => ({ name: f.name, sha: f.sha, size: f.size }));
    o.by = e.by; o.dir = e.dir; o.ts = e.ts;
    if (e.late !== undefined) o.late = e.late;
  } else Object.assign(o, { worker: e.worker }); // hold | release
  return JSON.stringify(o) + "\n";
}

/** Strict line parser: undefined = refused (a bad line is skipped and counted by the fold,
 *  never thrown). One trailing CR/LF is trimmed; the cap is checked BEFORE the parse; the
 *  parsed event carries ONLY the known keys of its type (extra keys are dropped). */
export function parseQueueLine(line: string): QueueEvent | undefined {
  if (line.endsWith("\n")) line = line.slice(0, -1);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  if (byteLen(line) > QUEUE_LINE_MAX) return undefined;
  let o: any;
  try {
    o = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return undefined;
  if (Object.getPrototypeOf(o) !== Object.prototype) return undefined; // no inherited keys
  switch (o.t) {
    case "assign": {
      if (!isId(o.id) || !isTask(o.task) || !isRole(o.worker)) return undefined;
      // from is "lead" or a lowercase role ("Lead" / spaces refused)
      if (!isAssignFrom(o.from)) return undefined;
      if (!isBy(o.by) || !isKind(o.kind) || !isTitle(o.title)) return undefined;
      // the lead's own task: worker lead only with from=lead and by=lead (a worker never records for the lead)
      if (o.worker === "lead" && (o.from !== "lead" || o.by !== "lead")) return undefined;
      if (o.summary !== undefined && !isSummary(o.summary)) return undefined;
      if (o.mission !== undefined && !isMission(o.mission)) return undefined;
      if (o.brief !== undefined && !isBriefName(o.brief)) return undefined;
      if (o.dependsOn !== undefined && !isDepends(o.dependsOn, isTask)) return undefined;
      if (o.owner !== undefined && o.owner !== true) return undefined;
      if (o.parent !== undefined && !isTask(o.parent)) return undefined;
      if (o.revises !== undefined && !isId(o.revises)) return undefined;
      if (o.replaces !== undefined && !isId(o.replaces)) return undefined;
      if (o.pri !== undefined && !isQueuePriority(o.pri)) return undefined;
      if (o.now !== undefined && o.now !== true) return undefined;
      if (o.approval !== undefined && o.approval !== true) return undefined;
      if (o.review !== undefined && !isReviewTarget(o.review)) return undefined;
      if (o.ext !== undefined && !isExt(o.ext)) return undefined;
      if (!isStr(o.dir) || !PROJECT_DIR_RE.test(o.dir) || !isTs(o.ts)) return undefined;
      return {
        t: "assign", id: o.id, task: o.task, worker: o.worker, from: o.from, by: o.by, kind: o.kind, title: o.title,
        ...(o.summary !== undefined ? { summary: o.summary } : {}),
        ...(o.mission !== undefined ? { mission: o.mission } : {}),
        ...(o.brief !== undefined ? { brief: o.brief } : {}),
        ...(o.dependsOn !== undefined ? { dependsOn: o.dependsOn } : {}),
        ...(o.owner !== undefined ? { owner: true } : {}),
        ...(o.parent !== undefined ? { parent: o.parent } : {}),
        ...(o.revises !== undefined ? { revises: o.revises } : {}),
        ...(o.replaces !== undefined ? { replaces: o.replaces } : {}),
        ...(o.pri !== undefined ? { pri: o.pri } : {}),
        ...(o.now !== undefined ? { now: true } : {}),
        ...(o.approval !== undefined ? { approval: true } : {}),
        ...(o.review !== undefined ? { review: o.review } : {}),
        ...(o.ext !== undefined ? { ext: o.ext } : {}),
        dir: o.dir, ts: o.ts,
      };
    }
    case "add": {
      if (!isId(o.id) || !isRole(o.worker)) return undefined; // "*" is a hold/release-only form
      // the brief in the log must already be delivery-safe: goText can never see a worse one
      if (!isBrief(o.brief) || !GO_BRIEF_RE.test(o.brief) || !isTask(o.task)) return undefined;
      if (!isStr(o.dir) || !PROJECT_DIR_RE.test(o.dir)) return undefined;
      if (!isBy(o.by) || !isTs(o.ts)) return undefined;
      const hasExtras = o.title !== undefined || o.summary !== undefined || o.mission !== undefined || o.kind !== undefined || o.dependsOn !== undefined
        || o.owner !== undefined || o.parent !== undefined || o.revises !== undefined || o.replaces !== undefined
        || o.pri !== undefined || o.now !== undefined || o.approval !== undefined || o.review !== undefined || o.ext !== undefined;
      if (hasExtras) {
        if (o.title === undefined || !isTitle(o.title)) return undefined; // title REQUIRED with any other extra
        if (o.summary !== undefined && !isSummary(o.summary)) return undefined;
        if (o.mission !== undefined && !isMission(o.mission)) return undefined;
        if (o.kind !== undefined && !isKind(o.kind)) return undefined;
        if (o.dependsOn !== undefined && !isDepends(o.dependsOn, isTask)) return undefined;
        if (o.owner !== undefined && o.owner !== true) return undefined;
        if (o.parent !== undefined && !isTask(o.parent)) return undefined;
        if (o.revises !== undefined && !isId(o.revises)) return undefined;
        if (o.replaces !== undefined && !isId(o.replaces)) return undefined;
        if (o.pri !== undefined && !isQueuePriority(o.pri)) return undefined;
        if (o.now !== undefined && o.now !== true) return undefined;
        if (o.approval !== undefined && o.approval !== true) return undefined;
        if (o.review !== undefined && !isReviewTarget(o.review)) return undefined;
        if (o.ext !== undefined && !isExt(o.ext)) return undefined;
      }
      return {
        t: "add", id: o.id, worker: o.worker, brief: o.brief, task: o.task, dir: o.dir, by: o.by, ts: o.ts,
        ...(hasExtras ? { title: o.title } : {}),
        ...(hasExtras && o.summary !== undefined ? { summary: o.summary } : {}),
        ...(hasExtras && o.mission !== undefined ? { mission: o.mission } : {}),
        ...(hasExtras && o.kind !== undefined ? { kind: o.kind } : {}),
        ...(hasExtras && o.dependsOn !== undefined ? { dependsOn: o.dependsOn } : {}),
        ...(hasExtras && o.owner !== undefined ? { owner: true } : {}),
        ...(hasExtras && o.parent !== undefined ? { parent: o.parent } : {}),
        ...(hasExtras && o.revises !== undefined ? { revises: o.revises } : {}),
        ...(hasExtras && o.replaces !== undefined ? { replaces: o.replaces } : {}),
        ...(hasExtras && o.pri !== undefined ? { pri: o.pri } : {}),
        ...(hasExtras && o.now !== undefined ? { now: true } : {}),
        ...(hasExtras && o.approval !== undefined ? { approval: true } : {}),
        ...(hasExtras && o.review !== undefined ? { review: o.review } : {}),
        ...(hasExtras && o.ext !== undefined ? { ext: o.ext } : {}),
      };
    }
    case "sent":
      if (!isId(o.id) || !isTs(o.ts)) return undefined;
      return { t: "sent", id: o.id, ts: o.ts };
    case "unsent":
      if (!isId(o.id)) return undefined;
      return { t: "unsent", id: o.id };
    case "done":
      if (!isTask(o.task) || !isRole(o.worker)) return undefined;
      if (!isBy(o.by) || !isTs(o.ts)) return undefined;
      if (o.summary !== undefined && !isSummary(o.summary)) return undefined;
      if (o.report !== undefined && !isBriefName(o.report)) return undefined;
      if (o.verdict !== undefined && !isVerdict(o.verdict)) return undefined;
      return {
        t: "done", task: o.task, worker: o.worker, by: o.by, ts: o.ts,
        ...(o.summary !== undefined ? { summary: o.summary } : {}),
        ...(o.report !== undefined ? { report: o.report } : {}),
        ...(o.verdict !== undefined ? { verdict: o.verdict } : {}),
      };
    case "progress": {
      if (!isTask(o.task) || !isRole(o.worker) || !isTs(o.ts)) return undefined;
      const body: Record<string, unknown> = {};
      for (const k of ["label", "done", "total", "failed", "stages", "next", "by"]) {
        if (Object.prototype.hasOwnProperty.call(o, k)) body[k] = o[k];
      }
      const pb = parseProgressBody(body, o.worker);
      if (pb === undefined) return undefined;
      return { t: "progress", task: o.task, worker: o.worker, ...pb, ts: o.ts };
    }
    case "drop":
      if (!isId(o.id)) return undefined;
      if (o.ts !== undefined && !isTs(o.ts)) return undefined;
      if (o.by !== undefined && !isBy(o.by)) return undefined;
      return { t: "drop", id: o.id, ...(o.ts !== undefined ? { ts: o.ts } : {}), ...(o.by !== undefined ? { by: o.by } : {}) };
    case "hold":
    case "release":
      if (!isWorkerOrStar(o.worker, true)) return undefined;
      return o.t === "hold" ? { t: "hold", worker: o.worker } : { t: "release", worker: o.worker };
    case "wait":
      if (!isRole(o.worker) || !isRole(o.on) || o.on === o.worker) return undefined;
      if (!isStr(o.text) || !WAIT_TEXT_RE.test(o.text)) return undefined;
      if (!isStr(o.dir) || !PROJECT_DIR_RE.test(o.dir)) return undefined;
      if (!isBy(o.by) || !isTs(o.ts)) return undefined;
      return { t: "wait", worker: o.worker, on: o.on, text: o.text, dir: o.dir, by: o.by, ts: o.ts };
    case "resume":
      if (!isRole(o.worker)) return undefined;
      return { t: "resume", worker: o.worker };
    case "ask": {
      if (!isId(o.id) || !isSummary(o.text) || (o.options !== undefined && !isAskOptions(o.options))
        || (o.task !== undefined && !isTask(o.task)) || !isStr(o.dir) || !PROJECT_DIR_RE.test(o.dir) || !isTs(o.ts)) return undefined;
      return { t: "ask", id: o.id, text: o.text, ...(o.options !== undefined ? { options: [...o.options] } : {}),
        ...(o.task !== undefined ? { task: o.task } : {}), dir: o.dir, ts: o.ts };
    }
    case "askclear":
      if (o.task !== undefined && !isTask(o.task)) return undefined;
      if (o.ts !== undefined && !isTs(o.ts)) return undefined;
      if (o.by !== undefined && !isBy(o.by)) return undefined;
      return {
        t: "askclear",
        ...(o.task !== undefined ? { task: o.task } : {}),
        ...(o.ts !== undefined ? { ts: o.ts } : {}),
        ...(o.by !== undefined ? { by: o.by } : {}),
      };
    case "amend":
      if (!isId(o.id) || !isTs(o.ts)) return undefined;
      if (o.title !== undefined && !isTitle(o.title)) return undefined;
      if (o.summary !== undefined && !isSummary(o.summary)) return undefined;
      if (o.mission !== undefined && !(o.mission === "" || isMission(o.mission))) return undefined;
      if (o.pri !== undefined && o.pri !== null && !isQueuePriority(o.pri)) return undefined;
      return {
        t: "amend", id: o.id, ts: o.ts,
        ...(o.title !== undefined ? { title: o.title } : {}),
        ...(o.summary !== undefined ? { summary: o.summary } : {}),
        ...(o.mission !== undefined ? { mission: o.mission } : {}),
        ...(o.pri !== undefined ? { pri: o.pri } : {}),
      };
    case "cancel":
      if (!isId(o.id) || !isTs(o.ts)) return undefined;
      if (o.final !== undefined && o.final !== true) return undefined;
      return { t: "cancel", id: o.id, ts: o.ts, ...(o.final !== undefined ? { final: true } : {}) };
    case "deliver":
      if (!isId(o.id) || !isTask(o.task) || !isRole(o.worker) || !isId(o.a)) return undefined;
      if (!isBy(o.by) || !isStr(o.dir) || !PROJECT_DIR_RE.test(o.dir) || !isTs(o.ts)) return undefined;
      if (o.late !== undefined && o.late !== true) return undefined;
      if (!isDeliverFiles(o.files)) return undefined;
      return {
        t: "deliver", id: o.id, task: o.task, worker: o.worker, a: o.a,
        files: o.files.map((f: DeliverFile) => ({ name: f.name, sha: f.sha, size: f.size })),
        by: o.by, dir: o.dir, ts: o.ts,
        ...(o.late !== undefined ? { late: true } : {}),
      };
    default:
      return undefined;
  }
}

export interface QueueEntry {
  id: string;
  worker: string;
  brief: string;
  task: string;
  dir: string;
  by: QueueBy;
  ts: number;
  title?: string;
  summary?: string;
  mission?: string;
  owner?: true;
  parent?: string;
  revises?: string;
  replaces?: string;
  pri?: QueuePriority;
  now?: true;
  approval?: true;
  review?: string;
  ext?: string;
  sentAt?: number;
  unsent?: boolean;
  doneAt?: number;
  dropped?: boolean;
  cancelTs?: number;
  cancelFinal?: true;
}

export interface Delivery {
  ts: number;
  by: QueueBy;
  late?: true;
  files: DeliverFile[];
}

export interface Assign {
  id: string;
  task: string;
  worker: string;
  from: string;
  by: QueueBy;
  kind: "task" | "review";
  title: string;
  summary?: string;
  mission?: string;
  brief?: string;
  dependsOn: string[];
  owner?: true;
  parent?: string;
  revises?: string;
  replaces?: string;
  pri?: QueuePriority;
  now?: true;
  approval?: true;
  review?: string;
  ext?: string;
  dir: string;
  ts: number;
  entryId?: string;
  sentAt?: number;
  doneAt?: number;
  doneBy?: QueueBy;
  doneSummary?: string;
  report?: string;
  verdict?: "approved" | "changes";
  dropped?: boolean;
  cancelTs?: number;
  cancelFinal?: true;
  files?: DeliverFile[];
  deliveries?: Delivery[];
  progress?: AssignmentProgress;
  progressComplete?: true; // internal: the assignment has already reported done == total
}

export interface Ask { id: string; text: string; options?: string[]; task?: string; dir: string; ts: number }

export interface QueueState {
  entries: QueueEntry[]; // in file order (first add): the FIFO is this order
  assigns: Assign[]; // assignments, file order (first assign/add-with-title): survives the 400 cap by dropping done/dropped
  holdAll: boolean;
  holds: Set<string>;
  waits: Map<string, { on: string; text: string; dir: string; by: QueueBy; ts: number }>; // declared waits, keyed by worker
  asks: Map<string, Ask>; // asks, keyed by task or ""
  skipped: number; // invalid lines, counted
}

/** The fold of the append-only log. Only NEWLINE-TERMINATED lines are applied (an
 *  unterminated last line is a write in flight: ignored, NOT counted); empty lines are
 *  ignored; every invalid line adds 1 to skipped. The first add of an id wins. */
export function foldQueue(text: string, assignsMax: number | null = 400): QueueState {
  const s: QueueState = { entries: [], assigns: [], holdAll: false, holds: new Set(), waits: new Map(), asks: new Map(), skipped: 0 };
  const terminated = text.split("\n").slice(0, -1);
  const seen = new Set<string>(); // every add id (dropped entries included): a duplicate add is ignored
  const seenAssign = new Set<string>(); // assignment ids (separate from add entry ids)
  const seenDeliver = new Set<string>(); // deliver ids already applied: a replayed line (rotation race) is ignored
  const cap = assignsMax === null ? Number.POSITIVE_INFINITY : assignsMax;
  // [af1] indexes, so a line does not scan everything before it: a whole history is folded with no cap
  const assignsById = new Map<string, Assign[]>(); // an assign and an add line may carry the same id
  const assignByEntry = new Map<string, Assign>(); // add ids are unique and an entryId is set once
  const newestByTask = new Map<string, Assign>(); // per worker+task; only the newest can still be open
  const entryById = new Map<string, QueueEntry>();
  const entriesByTask = new Map<string, QueueEntry[]>();
  const taskKey = (worker: string, task: string): string => `${worker}\0${task}`;
  const listOf = <T>(m: Map<string, T[]>, key: string): T[] => {
    let list = m.get(key);
    if (list === undefined) m.set(key, list = []);
    return list;
  };
  const pushAssign = (a: Assign): void => {
    s.assigns.push(a);
    listOf(assignsById, a.id).push(a);
    newestByTask.set(taskKey(a.worker, a.task), a);
    if (a.entryId !== undefined) assignByEntry.set(a.entryId, a);
  };
  /** The open one: a new one is only pushed when none is open, and closed or dropped ones never open again. */
  const openAssign = (worker: string, task: string): Assign | undefined => {
    const a = newestByTask.get(taskKey(worker, task));
    return a !== undefined && !a.dropped && !isClosed(a) ? a : undefined;
  };
  /** Every assignment a line that names an id or an add id means, each once. */
  const named = (id: string): Assign[] => {
    const list = assignsById.get(id) ?? [];
    const byEntry = assignByEntry.get(id);
    return byEntry === undefined || list.includes(byEntry) ? list : [...list, byEntry];
  };
  type Meta = { owner?: true; parent?: string; revises?: string; replaces?: string; pri?: QueuePriority; now?: true; approval?: true; review?: string; ext?: string };
  const copyMeta = (dst: Meta, src: Meta): void => {
    if (dst.owner === undefined && src.owner !== undefined) dst.owner = src.owner;
    if (dst.parent === undefined && src.parent !== undefined) dst.parent = src.parent;
    if (dst.revises === undefined && src.revises !== undefined) dst.revises = src.revises;
    if (dst.replaces === undefined && src.replaces !== undefined) dst.replaces = src.replaces;
    if (dst.pri === undefined && src.pri !== undefined) dst.pri = src.pri;
    if (dst.now === undefined && src.now !== undefined) dst.now = src.now;
    if (dst.approval === undefined && src.approval !== undefined) dst.approval = src.approval;
    if (dst.review === undefined && src.review !== undefined) dst.review = src.review;
    if (dst.ext === undefined && src.ext !== undefined) dst.ext = src.ext;
  };
  const mergeAssign = (a: Assign, e: { summary?: string; mission?: string; brief?: string; dependsOn?: string[] } & Meta): void => {
    if (a.summary === undefined && e.summary !== undefined) a.summary = e.summary;
    if (a.mission === undefined && e.mission !== undefined) a.mission = e.mission;
    if (a.brief === undefined && e.brief !== undefined) a.brief = e.brief;
    if (a.dependsOn.length === 0 && e.dependsOn !== undefined) a.dependsOn = [...e.dependsOn];
    copyMeta(a, e);
  };
  const capAssigns = (): void => {
    if (s.assigns.length <= cap) return;
    let excess = s.assigns.length - cap;
    for (let i = 0; i < s.assigns.length && excess > 0; ) {
      const a = s.assigns[i]!;
      if (isClosed(a) || a.dropped) {
        s.assigns.splice(i, 1);
        excess--;
        const same = assignsById.get(a.id)!;
        same.splice(same.indexOf(a), 1); // a deliver for it must count as not applied
      }
      else i++;
    }
  };
  for (const line of terminated) {
    if (line === "") continue;
    const e = parseQueueLine(line);
    if (e === undefined) { s.skipped++; continue; }
    if (e.t === "assign") {
      if (seenAssign.has(e.id)) continue;
      seenAssign.add(e.id);
      const existing = openAssign(e.worker, e.task);
      if (existing !== undefined) {
        mergeAssign(existing, e);
      } else {
        const a: Assign = {
          id: e.id, task: e.task, worker: e.worker, from: e.from, by: e.by, kind: e.kind, title: e.title,
          dependsOn: e.dependsOn !== undefined ? [...e.dependsOn] : [], dir: e.dir, ts: e.ts,
        };
        if (e.summary !== undefined) a.summary = e.summary;
        if (e.mission !== undefined) a.mission = e.mission;
        if (e.brief !== undefined) a.brief = e.brief;
        copyMeta(a, e);
        pushAssign(a);
      }
    } else if (e.t === "add") {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const en: QueueEntry = { id: e.id, worker: e.worker, brief: e.brief, task: e.task, dir: e.dir, by: e.by, ts: e.ts };
      if (e.title !== undefined) en.title = e.title;
      if (e.summary !== undefined) en.summary = e.summary;
      if (e.mission !== undefined) en.mission = e.mission;
      copyMeta(en, e);
      s.entries.push(en);
      entryById.set(en.id, en);
      listOf(entriesByTask, taskKey(en.worker, en.task)).push(en);
      if (e.title !== undefined && (e.worker !== "lead" || e.owner === true)) {
        const base = e.brief.slice(e.brief.lastIndexOf("/") + 1);
        const brief = isBriefName(base) ? base : undefined;
        const existing = openAssign(e.worker, e.task);
        if (existing !== undefined) {
          mergeAssign(existing, {
            summary: e.summary, mission: e.mission, brief, dependsOn: e.dependsOn,
            owner: e.owner, parent: e.parent, revises: e.revises, replaces: e.replaces,
            pri: e.pri, now: e.now, approval: e.approval, review: e.review, ext: e.ext,
          });
          if (existing.entryId === undefined) { existing.entryId = e.id; assignByEntry.set(e.id, existing); }
        } else {
          const a: Assign = {
            id: e.id, task: e.task, worker: e.worker, from: "lead", by: e.by, kind: e.kind ?? "task", title: e.title,
            dependsOn: e.dependsOn !== undefined ? [...e.dependsOn] : [], dir: e.dir, ts: e.ts, entryId: e.id,
          };
          if (e.summary !== undefined) a.summary = e.summary;
          if (e.mission !== undefined) a.mission = e.mission;
          if (brief !== undefined) a.brief = brief;
          copyMeta(a, e);
          pushAssign(a);
          seenAssign.add(e.id);
        }
      }
    } else if (e.t === "sent") {
      const en = entryById.get(e.id);
      const a = assignByEntry.get(e.id);
      if (a !== undefined && a.sentAt === undefined) a.sentAt = e.ts;
      if (en === undefined || en.sentAt !== undefined) continue; // unknown id, or the first sentAt stays
      en.sentAt = e.ts;
      s.waits.delete(en.worker); // the worker got work: its declared wait is over
    } else if (e.t === "unsent") {
      const en = entryById.get(e.id);
      if (en !== undefined) en.sentAt = undefined; // the ONLY effect: the entry is open again
      delete assignByEntry.get(e.id)?.sentAt;
    } else if (e.t === "drop") {
      const en = entryById.get(e.id);
      if (en !== undefined) en.dropped = true; // sentAt stays: the worker may already have it
      const a = assignByEntry.get(e.id);
      if (a !== undefined && a.sentAt === undefined && a.doneAt === undefined) a.dropped = true;
    } else if (e.t === "done") {
      // the LAST entry of this worker with this task that is sent and not yet done
      const mine = entriesByTask.get(taskKey(e.worker, e.task)) ?? [];
      while (mine.length > 0 && mine[mine.length - 1]!.doneAt !== undefined) mine.pop(); // done stays done
      let en: QueueEntry | undefined;
      for (let i = mine.length - 1; i >= 0; i--) {
        const x = mine[i]!;
        if (x.sentAt !== undefined && x.doneAt === undefined) { en = x; break; }
      }
      if (en !== undefined) en.doneAt = e.ts;
      // close the LAST matching open assignment (done/dropped ones are not open)
      const a = openAssign(e.worker, e.task);
      if (a !== undefined) {
        a.doneAt = e.ts;
        a.doneBy = e.by;
        if (e.summary !== undefined) a.doneSummary = e.summary;
        if (e.report !== undefined) a.report = e.report;
        if (a.kind === "review" && e.verdict !== undefined) a.verdict = e.verdict;
        delete a.progress;
        delete a.progressComplete;
      }
      s.waits.delete(e.worker); // a done clears the wait even when no entry matched
    } else if (e.t === "progress") {
      let a = openAssign(e.worker, e.task);
      if (a !== undefined && a.entryId !== undefined) {
        const en = entryById.get(a.entryId);
        if (en !== undefined && en.sentAt === undefined) a = undefined; // still queued, not an open assignment
      }
      if (a !== undefined && e.ts >= a.ts && (a.progress === undefined || e.ts >= a.progress.at)) {
        // lc85: every report is a full snapshot (a report without stages clears earlier stages)
        a.progress = {
          label: e.label,
          ...(e.done !== undefined ? { done: e.done, total: e.total } : {}),
          ...(e.failed !== undefined ? { failed: e.failed } : {}),
          ...(e.stages !== undefined ? { stages: e.stages.map((s) => ({ name: s.name, state: s.state })) } : {}),
          ...(e.next !== undefined ? { next: e.next } : {}),
          ...(e.by !== undefined ? { by: e.by } : {}),
          at: e.ts,
        };
        // done === total is also true when both are undefined: only real counts complete
        if (e.done !== undefined && e.total !== undefined && e.done === e.total) a.progressComplete = true;
      }
    } else if (e.t === "amend") {
      const apply = (x: QueueEntry | Assign): void => {
        if (e.title !== undefined) x.title = e.title;
        if (e.summary !== undefined) x.summary = e.summary;
        if (e.mission !== undefined) {
          if (e.mission === "") delete x.mission;
          else x.mission = e.mission;
        }
        if (e.pri === null) delete x.pri;
        else if (e.pri !== undefined) x.pri = e.pri;
      };
      const en = entryById.get(e.id);
      if (en !== undefined) apply(en);
      for (const a of named(e.id)) apply(a);
    } else if (e.t === "cancel") {
      const apply = (x: QueueEntry | Assign): void => {
        if (x.doneAt !== undefined) return; // a cancel after done is ignored (finished work stays done)
        if (x.cancelTs === undefined) x.cancelTs = e.ts;
        if (e.final) x.cancelFinal = true;
      };
      const en = entryById.get(e.id);
      if (en !== undefined) apply(en);
      for (const a of named(e.id)) apply(a);
    } else if (e.t === "deliver") {
      if (seenDeliver.has(e.id)) continue;
      let applied = false;
      for (const a of assignsById.get(e.a) ?? []) {
        applied = true;
        const delivery: Delivery = {
          ts: e.ts, by: e.by,
          ...(e.late !== undefined ? { late: true } : {}),
          files: e.files.map((f) => ({ name: f.name, sha: f.sha, size: f.size })),
        };
        if (a.deliveries === undefined) a.deliveries = [];
        a.deliveries.push(delivery);
        const files = a.files !== undefined ? [...a.files] : [];
        for (const f of e.files) {
          const i = files.findIndex((x) => x.name === f.name);
          if (i >= 0) files[i] = { ...f };
          else files.push({ ...f });
        }
        a.files = files;
      }
      if (applied) seenDeliver.add(e.id);
    } else if (e.t === "wait") {
      s.waits.set(e.worker, { on: e.on, text: e.text, dir: e.dir, by: e.by, ts: e.ts });
    } else if (e.t === "resume") {
      s.waits.delete(e.worker);
    } else if (e.t === "ask") {
      const key = e.task ?? "";
      const ask: Ask = { id: e.id, text: e.text, dir: e.dir, ts: e.ts, ...(e.options !== undefined ? { options: [...e.options] } : {}), ...(e.task !== undefined ? { task: e.task } : {}) };
      s.asks.delete(key); // N3: an update moves the key last (eviction is insertion order, never min ts)
      s.asks.set(key, ask);
      while (s.asks.size > ASKS_KEPT) {
        const oldest = s.asks.keys().next().value;
        if (oldest === undefined) break;
        s.asks.delete(oldest);
      }
    } else if (e.t === "askclear") s.asks.delete(e.task ?? "");
    else if (e.t === "hold") {
      if (e.worker === "*") s.holdAll = true;
      else s.holds.add(e.worker);
    } else { // release
      if (e.worker === "*") s.holdAll = false; // lifts ONLY holdAll
      else s.holds.delete(e.worker); // lifts ONLY this role
    }
    if (s.assigns.length > cap) capAssigns();
  }
  return s;
}

/** Closed for delivery: done, or final-cancelled without a done. */
export const isClosed = (e: { doneAt?: number; cancelFinal?: true }): boolean =>
  e.doneAt !== undefined || e.cancelFinal === true;

/** Open = not sent, not dropped, not closed (an unsent-cancelled entry is open again).
 *  [lc98-w3a] Order: `now` first, then high, normal, low, then file order. One order for
 *  delivery and lists; logs without now/pri keep plain file order. */
const PRIO_RANK = { high: 0, normal: 1, low: 2 } as const;
export const openEntries = (s: QueueState, worker: string): QueueEntry[] =>
  s.entries
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.worker === worker && e.sentAt === undefined && !e.dropped && !isClosed(e))
    .sort((a, b) =>
      (a.e.now === true ? 0 : 1) - (b.e.now === true ? 0 : 1)
      || PRIO_RANK[a.e.pri ?? "normal"] - PRIO_RANK[b.e.pri ?? "normal"]
      || a.i - b.i)
    .map(({ e }) => e);

/** The entry SENT last (highest sentAt; in a tie the later one in the file). `now` and priorities
 *  deliver out of file order, so the file says nothing about which brief the worker has. */
export const lastSent = (s: QueueState, worker: string): QueueEntry | undefined => {
  let last: QueueEntry | undefined;
  for (const e of s.entries) if (e.worker === worker && e.sentAt !== undefined && !e.unsent && (last === undefined || e.sentAt >= last.sentAt!)) last = e;
  return last;
};

export const isHeld = (s: QueueState, worker: string): boolean => s.holdAll || s.holds.has(worker);

/** The ONE delivery-text builder. Throws on programmer input: every part that reaches the
 *  pane must pass the regexes (task, prefix) or the absolute-path char class (brief). */
export function goText(a: { task: string; brief: string; prefix: string }): string {
  if (!isTask(a.task) || !isRole(a.prefix) || !isBrief(a.brief) || !GO_BRIEF_RE.test(a.brief)) {
    throw new Error("bad goText input");
  }
  return `GO ${a.task}: read ${a.brief} and follow it. When it is DONE (not blocked), run herdr-queue done ${a.task}, then send DONE ${a.task} to ${a.prefix}.lead with intercom send.`;
}

/** [lc98-w3a] The delivery text for the lead's own objective (no prefix: the lead coordinates it). */
export function goLeadText(a: { task: string; brief: string }): string {
  if (!isTask(a.task) || !isBrief(a.brief) || !GO_BRIEF_RE.test(a.brief)) throw new Error("bad goLeadText input");
  return `GO ${a.task}: the owner gave you an objective. Read ${a.brief} and coordinate it.`;
}

/** [w114-b4] The delivery text for outside work (approved from an assistant, never the owner's objective). */
export function goOutsideText(a: { task: string; brief: string }): string {
  if (!isTask(a.task) || !isBrief(a.brief) || !GO_BRIEF_RE.test(a.brief)) throw new Error("bad goOutsideText input");
  return `GO ${a.task}: a connected assistant asked for this and the owner approved it. Read ${a.brief} and coordinate it.`;
}

/** [lc98-w3a] The delivery text for a read-only member: no shell, so it reports by intercom; with the
 *  `hand_in` tool it closes its own task first, otherwise the lead closes it with `done <task> --for <role>`. */
export function goReadOnlyText(a: { task: string; brief: string; prefix: string }): string {
  if (!isTask(a.task) || !isRole(a.prefix) || !isBrief(a.brief) || !GO_BRIEF_RE.test(a.brief)) throw new Error("bad goReadOnlyText input");
  return `GO ${a.task}: read ${a.brief} and follow it. You have no shell. Send your result with intercom to ${a.prefix}.lead, first line \`DONE ${a.task} |\`. With the hand_in tool, call it once when the result is complete to close your own task, then send DONE; without hand_in the lead closes the task.`;
}
