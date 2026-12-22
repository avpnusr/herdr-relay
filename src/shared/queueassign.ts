// lc67 B1a: assignment-event validators and constants for the shared queue model.
// Browser-safe and pure: this module imports NOTHING (no fs, no process, no timers).
export const TITLE_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,80}$/u;
export const SUMMARY_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,200}$/u;
export const PROGRESS_LABEL_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0])[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,60}$/u;
export const ASSIGN_KINDS = ["task", "review"] as const;
export const VERDICTS = ["approved", "changes"] as const;
export const DEPENDS_MAX = 5;
export const ASSIGN_OPEN_PER_WORKER = 20;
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
export function isProgressLabel(v: unknown): v is string {
  return isSafeString(v) && PROGRESS_LABEL_RE.test(v) && v.trim() === v && /[\p{L}\p{N}]/u.test(v);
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
