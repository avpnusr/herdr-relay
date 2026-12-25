// lc67 B1a: assignment-event validators and constants for the shared queue model.
// Browser-safe and pure: this module imports NOTHING (no fs, no process, no timers).
export const TITLE_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,80}$/u;
export const SUMMARY_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,200}$/u;
export const MISSION_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,60}$/u;
export const PROGRESS_LABEL_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,60}$/u;
export const ASSIGN_KINDS = ["task", "review"] as const;
export const VERDICTS = ["approved", "changes"] as const;
export const DEPENDS_MAX = 5;
export const ASSIGN_OPEN_PER_WORKER = 20;
export const QUEUE_PRIORITIES = ["high", "low"] as const;
export type QueuePriority = (typeof QUEUE_PRIORITIES)[number];
export const DELIVER_NAME_MAX = 120;
export const ASK_OPTION_MAX = 40;
export const ASK_OPTIONS_MAX = 4;
const ASK_OPTION_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,40}$/u;
export const briefLine = (task: string, title: string): string => `BRIEF ${task}: ${title}`;
export const ROLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/; // also the prefix rule
/** The parser's `from` predicate: exactly "lead" or a lowercase ROLE_RE role. */
export const isAssignFrom = (v: unknown): v is string =>
  typeof v === "string" && (v === "lead" || (ROLE_RE.test(v) && v === v.toLowerCase()));
export const BRIEF_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.md$/; // one definition; queue.ts re-exports it

const BAD_TEXT = /[\u0000\n\r\t\u2028\u2029]/; // controls outside the class and line terminators ($ can match before a final one)
const isSafeString = (v: unknown): v is string => typeof v === "string" && !BAD_TEXT.test(v);

export function isTitle(v: unknown): v is string {
  return isSafeString(v) && TITLE_RE.test(v);
}
export function isSummary(v: unknown): v is string {
  return isSafeString(v) && SUMMARY_RE.test(v);
}
export function isMission(v: unknown): v is string {
  return isSafeString(v) && MISSION_RE.test(v) && v.trim() === v && !v.includes("  ") && /[\p{L}\p{N}]/u.test(v); // the queue page groups by exact label: no blank or look-alike groups
}
export function isProgressLabel(v: unknown): v is string {
  return isSafeString(v) && PROGRESS_LABEL_RE.test(v) && v.trim() === v && /[\p{L}\p{N}]/u.test(v);
}
// lc85: progress stage names use the label class without comma, 1..40
export const PROGRESS_STAGES_MIN = 2;
export const PROGRESS_STAGES_MAX = 12;
export const PROGRESS_NAME_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .:;'()\/+_&!?%#@-]{1,40}$/u;
export const PROGRESS_STAGE_STATES = ["ok", "fail", "now", "todo"] as const;
export type ProgressStageState = (typeof PROGRESS_STAGE_STATES)[number];
export interface ProgressStage { name: string; state: ProgressStageState }
export interface ProgressBody {
  label: string;
  done?: number;
  total?: number;
  failed?: number;
  stages?: ProgressStage[];
  next?: string;
  by?: "lead";
}
export interface AssignmentProgress extends ProgressBody { at: number }
export function isProgressStageName(v: unknown): v is string {
  return isSafeString(v) && PROGRESS_NAME_RE.test(v) && v.trim() === v && /[\p{L}\p{N}]/u.test(v);
}
const PROGRESS_BODY_KEYS = new Set(["label", "done", "total", "failed", "stages", "next", "by"]);
/** The ONE progress validator shared by the CLI/progressEntry, parseQueueLine and
 *  parseAssignments (lc85). Validates the body fields (without task/worker/ts/at);
 *  bad = undefined (the whole report is refused, never repaired). */
export function parseProgressBody(raw: unknown, worker: string): ProgressBody | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return undefined;
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!PROGRESS_BODY_KEYS.has(k) || !Object.prototype.hasOwnProperty.call(o, k)) return undefined;
  if (!isProgressLabel(o.label)) return undefined;
  const hasDone = Object.prototype.hasOwnProperty.call(o, "done");
  const hasTotal = Object.prototype.hasOwnProperty.call(o, "total");
  if (hasDone !== hasTotal) return undefined;
  let done: number | undefined;
  let total: number | undefined;
  if (hasDone) {
    if (typeof o.done !== "number" || !Number.isSafeInteger(o.done) || o.done < 0) return undefined;
    if (typeof o.total !== "number" || !Number.isSafeInteger(o.total) || o.total < 1 || o.total > 1_000_000 || o.done > o.total) return undefined;
    done = o.done;
    total = o.total;
  }
  if (Object.prototype.hasOwnProperty.call(o, "failed")) {
    if (done === undefined) return undefined;
    if (typeof o.failed !== "number" || !Number.isSafeInteger(o.failed) || o.failed < 0 || o.failed > done) return undefined;
  }
  let stages: ProgressStage[] | undefined;
  if (Object.prototype.hasOwnProperty.call(o, "stages")) {
    const st = o.stages;
    if (!Array.isArray(st) || st.length < PROGRESS_STAGES_MIN || st.length > PROGRESS_STAGES_MAX || Object.keys(st).length !== st.length) return undefined;
    const seen = new Set<string>();
    stages = [];
    let now = 0;
    for (let i = 0; i < st.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(st, i)) return undefined;
      const s = st[i];
      if (typeof s !== "object" || s === null || Array.isArray(s) || Object.getPrototypeOf(s) !== Object.prototype) return undefined;
      const so = s as Record<string, unknown>;
      if (Object.keys(so).length !== 2 || !Object.prototype.hasOwnProperty.call(so, "name") || !Object.prototype.hasOwnProperty.call(so, "state")) return undefined;
      if (!isProgressStageName(so.name) || seen.has(so.name)) return undefined;
      if (typeof so.state !== "string" || !(PROGRESS_STAGE_STATES as readonly string[]).includes(so.state)) return undefined;
      if (so.state === "now") now++;
      seen.add(so.name);
      stages.push({ name: so.name, state: so.state as ProgressStageState });
    }
    if (now > 1) return undefined;
    if (done !== undefined && now !== 1) return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(o, "next") && !isProgressLabel(o.next)) return undefined;
  if (Object.prototype.hasOwnProperty.call(o, "by") && (o.by !== "lead" || worker === "lead")) return undefined;
  return {
    label: o.label,
    ...(done !== undefined ? { done, total } : {}),
    ...(Object.prototype.hasOwnProperty.call(o, "failed") ? { failed: o.failed as number } : {}),
    ...(stages !== undefined ? { stages } : {}),
    ...(Object.prototype.hasOwnProperty.call(o, "next") ? { next: o.next as string } : {}),
    ...(Object.prototype.hasOwnProperty.call(o, "by") ? { by: "lead" as const } : {}),
  };
}
export function isOption(v: unknown): v is string {
  if (!isSafeString(v) || !ASK_OPTION_RE.test(v)) return false;
  const first = v[0];
  if (first === "/" || first === "!") return false; // a tapped option must never become a pi slash/bang command
  return !v.startsWith(" ") && !v.endsWith(" ");
}
export function isAskOptions(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > ASK_OPTIONS_MAX || Object.keys(v).length !== v.length) return false;
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!Object.hasOwn(v, i)) return false;
    const x = v[i];
    if (!isOption(x) || seen.has(x)) return false;
    seen.add(x);
  }
  return true;
}
export function isKind(v: unknown): v is "task" | "review" {
  return v === "task" || v === "review";
}
export function isVerdict(v: unknown): v is "approved" | "changes" {
  return v === "approved" || v === "changes";
}
export function isDepends(v: unknown, isTask: (x: unknown) => x is string): v is string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > DEPENDS_MAX || Object.keys(v).length !== v.length) return false;
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!Object.hasOwn(v, i)) return false;
    const x = v[i];
    if (!isTask(x) || seen.has(x)) return false;
    seen.add(x);
  }
  return true;
}
export function isBriefName(v: unknown): v is string {
  return isSafeString(v) && BRIEF_NAME_RE.test(v);
}
export function isQueuePriority(v: unknown): v is QueuePriority {
  return v === "high" || v === "low";
}
/** A deliver file's shown name: 1..120 chars, no control/bidi, no path separators or dot names. */
const DELIVER_NAME_BAD_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
export function isDeliverName(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const n = Array.from(v).length;
  if (n < 1 || n > DELIVER_NAME_MAX) return false;
  if (v === "." || v === ".." || v.includes("/") || v.includes("\\")) return false;
  return !DELIVER_NAME_BAD_RE.test(v);
}
export const DELIVER_SHA_RE = /^[0-9a-f]{64}$/;
export interface DeliverFile { name: string; sha: string; size: number }
export function isDeliverFile(v: unknown): v is DeliverFile {
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return false;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length !== 3) return false;
  if (!Object.prototype.hasOwnProperty.call(o, "name") || !Object.prototype.hasOwnProperty.call(o, "sha") || !Object.prototype.hasOwnProperty.call(o, "size")) return false;
  return isDeliverName(o.name) && typeof o.sha === "string" && DELIVER_SHA_RE.test(o.sha)
    && typeof o.size === "number" && Number.isSafeInteger(o.size) && o.size >= 0;
}
export function isDeliverFiles(v: unknown): v is DeliverFile[] {
  if (!Array.isArray(v) || v.length < 1 || Object.keys(v).length !== v.length) return false;
  for (let i = 0; i < v.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(v, i) || !isDeliverFile(v[i])) return false;
  }
  return true;
}

/** Pure CLI flag parser: a token starting with -- is a flag only if its name is in `allowed`;
 *  it takes the next token as value (even one starting with -); missing value, repeat, or an
 *  unknown --x token -> undefined. Everything else is positional (order kept). Map-based. */
export function parseFlags(args: readonly string[], allowed: readonly string[]): { flags: Map<string, string>; rest: string[] } | undefined {
  const flags = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok.startsWith("--")) {
      const name = tok.slice(2);
      if (!allowed.includes(name) || flags.has(name)) return undefined;
      const val = args[i + 1];
      if (val === undefined) return undefined;
      flags.set(name, val);
      i++;
    } else {
      rest.push(tok);
    }
  }
  return { flags, rest };
}
