// Shared activity model (activity feed + badge spec rev 2, T1): the event shape, its
// normaliser, the log fold, the unread/badge arithmetic with the restart rule, the fixed
// vocabulary shared with the notifications, and the day grouping. Pure and browser-bundle
// safe (only the id rules, the usage windows and the quiet words as imports). Nothing a
// client sends reaches a string: every field is validated before it is used.
import { isPaneId, isSessionName, isTabId } from "../server/ids.ts";
import { USAGE_WINDOWS, type UsageWindow } from "./push.ts";
import type { QuietReason } from "./quiet.ts";

export const ACTIVITY_MAX = 500; // the ring size in memory and the file's trim target
export const ACTIVITY_LIST = 200; // the `activity` answer: the last 200 events
export const ACTIVITY_LINE_MAX = 512; // a longer line is dropped by the fold
export const SEQ_MAX = 2 ** 31 - 1;

export type ActivityOutcome = "pushed" | "snooze" | "quiet_hours";

export type ActivityEvent = { readonly v: 1; readonly seq: number; readonly ts: number; readonly outcome: ActivityOutcome } &
  (
    | { readonly kind: "blocked" | "finished"; readonly session: string; readonly tab: string; readonly pane: string }
    | { readonly kind: "usage"; readonly window: UsageWindow; readonly pct: number }
    | { readonly kind: "git_unverified" | "git_tamper"; readonly session: string } // [T9-fix2 M1e] the container git lines: fixed text, the session name only, never a path
  );

/** What a producer passes: the kind, the outcome and the ids (or window + pct) - no v/seq/ts. */
export type ActivityDraft = ActivityEvent extends infer E ? (E extends unknown ? Omit<E, "v" | "seq" | "ts"> : never) : never;

const OUTCOMES = ["pushed", "snooze", "quiet_hours"] as const;

/** The ONE mapping from the QuietReason words to the activity outcome words (nowhere else). */
export const quietOutcome = (q: QuietReason): "snooze" | "quiet_hours" => (q === "snoozed" ? "snooze" : "quiet_hours");

export function validSeq(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0 && v < 2 ** 31;
}

/**
 * One event from an untrusted source (the log file, the ws): exactly the keys of its kind,
 * the ids by the existing rules, the window by array membership, pct an integer 0..100,
 * ts a finite non-negative number, the outcome from the closed enum. A frozen copy, or
 * undefined - never a throw.
 */
export function validActivityEvent(raw: unknown): ActivityEvent | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return undefined;
  if (!validSeq(r.seq)) return undefined;
  if (typeof r.ts !== "number" || !Number.isSafeInteger(r.ts) || r.ts < 0 || r.ts > 8.64e15) return undefined; // 8.64e15 ms: new Date() stays valid, groupByDay never builds NaN labels
  if (typeof r.outcome !== "string" || !(OUTCOMES as readonly string[]).includes(r.outcome)) return undefined;
  const outcome = r.outcome as ActivityOutcome;
  if (r.kind === "blocked" || r.kind === "finished") {
    if (Object.keys(r).length !== 8) return undefined;
    if (typeof r.session !== "string" || !isSessionName(r.session)) return undefined;
    if (typeof r.tab !== "string" || !isTabId(r.tab)) return undefined;
    if (typeof r.pane !== "string" || !isPaneId(r.pane)) return undefined;
    return Object.freeze({ v: 1, seq: r.seq, ts: r.ts, kind: r.kind, outcome, session: r.session, tab: r.tab, pane: r.pane });
  }
  if (r.kind === "git_unverified" || r.kind === "git_tamper") {
    if (Object.keys(r).length !== 6) return undefined;
    if (typeof r.session !== "string" || !isSessionName(r.session)) return undefined;
    return Object.freeze({ v: 1, seq: r.seq, ts: r.ts, kind: r.kind, outcome, session: r.session });
  }
  if (r.kind === "usage") {
    if (Object.keys(r).length !== 7) return undefined;
    if (typeof r.window !== "string" || !(USAGE_WINDOWS as readonly string[]).includes(r.window)) return undefined;
    if (typeof r.pct !== "number" || !Number.isInteger(r.pct) || r.pct < 0 || r.pct > 100) return undefined;
    return Object.freeze({ v: 1, seq: r.seq, ts: r.ts, kind: "usage", outcome, window: r.window as UsageWindow, pct: r.pct });
  }
  return undefined;
}

const encoder = new TextEncoder();

/** One log line: JSON without a trailing newline; undefined when it would pass the byte cap. */
export function encodeActivityLine(e: ActivityEvent): string | undefined {
  const line = JSON.stringify(e);
  return encoder.encode(line).length <= ACTIVITY_LINE_MAX ? line : undefined;
}

/**
 * Fold a log file's text: every line through the normaliser; drops torn, garbage and
 * over-long lines and any line whose seq is not strictly greater than the previous KEPT
 * one; keeps the last ACTIVITY_MAX events.
 */
export function foldActivity(text: string): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  let lastSeq = 0;
  for (const line of text.split("\n")) {
    if (line.length === 0 || line.length > ACTIVITY_LINE_MAX) continue; // cheap UTF-16 pre-filter (units <= bytes): a hostile 1 MiB single line is never encoded
    if (encoder.encode(line).length > ACTIVITY_LINE_MAX) continue; // BYTES, like encodeActivityLine
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    const e = validActivityEvent(raw);
    if (e === undefined || e.seq <= lastSeq) continue;
    lastSeq = e.seq;
    out.push(e);
  }
  return out.length > ACTIVITY_MAX ? out.slice(out.length - ACTIVITY_MAX) : out;
}

/** Unread count with the restart rule: a cursor above `newest` means the log restarted and every event of the new log is new. */
export function unreadCount(newest: number, cursor: number | undefined): number {
  if (cursor === undefined) return 0;
  const n = newest < cursor ? newest : newest - cursor;
  return Math.max(0, Math.min(ACTIVITY_MAX, n));
}

/**
 * The worker's badge number: undefined unless seq is valid and the cursor is a
 * non-negative integer; a result under 1 leaves the badge alone; otherwise clamped to
 * the ring size.
 */
export function badgeFor(seq: unknown, badgeSeq: unknown): number | undefined {
  if (!validSeq(seq)) return undefined;
  if (typeof badgeSeq !== "number" || !Number.isInteger(badgeSeq) || badgeSeq < 0) return undefined;
  const n = seq < badgeSeq ? seq : seq - badgeSeq; // seq < cursor: the log restarted, all of it is new
  return n < 1 ? undefined : Math.min(n, ACTIVITY_MAX);
}

// The fixed vocabulary, shared with the notification texts (never free text).
export const ACTIVITY_KIND_TEXT: Record<"blocked" | "finished" | "git_unverified" | "git_tamper", string> = Object.freeze({
  blocked: "Needs your input",
  finished: "Finished, waiting for you",
  git_unverified: "Container session stopped without the .git review completing: review the project before the next start", // [T9-fix2 M1e] fixed text, no paths
  git_tamper: "Container session flagged a .git change: review the project before the next start",
});
export const USAGE_LABELS: Record<UsageWindow, string> = Object.freeze({
  claude5h: "Claude 5-hour limit",
  claude7d: "Claude 7-day limit",
  ollamaSession: "Ollama session limit",
  ollamaWeek: "Ollama weekly limit",
  ollamaCredits: "Ollama credits",
});

/** The row text: only the fixed vocabulary and the numeric percent. */
export function eventText(e: ActivityEvent): string {
  return e.kind === "usage" ? `${USAGE_LABELS[e.window]}: ${e.pct} % used` : ACTIVITY_KIND_TEXT[e.kind];
}

/** The outcome tag: nothing for a pushed alert, the honest wording for a held-back one. */
export function outcomeTag(o: ActivityOutcome): string | undefined {
  return o === "pushed" ? undefined : o === "snooze" ? "held back: snooze" : "held back: quiet hours";
}

/** The day pieces a grouping needs from a timestamp (injected so tests can fix the table). */
export interface LocalDay { y: number; mo: number; d: number; hh: number; mm: number }
const defaultLocal = (ts: number): LocalDay => {
  const dt = new Date(ts); // the device's local getters: DST-correct by construction
  return { y: dt.getFullYear(), mo: dt.getMonth(), d: dt.getDate(), hh: dt.getHours(), mm: dt.getMinutes() };
};

export interface DayGroup { label: string; events: ActivityEvent[] } // events newest first

/**
 * Group ascending events by their local day: newest day first, newest event first inside
 * each group, labels "Today" / "Yesterday" / "YYYY-MM-DD" relative to `nowMs`.
 */
export function groupByDay(eventsAsc: readonly ActivityEvent[], nowMs: number, local: (ts: number) => LocalDay = defaultLocal): DayGroup[] {
  const serial = (p: LocalDay): number => Math.floor(Date.UTC(p.y, p.mo, p.d) / 86_400_000);
  const today = serial(local(nowMs));
  const groups = new Map<number, { label: string; events: ActivityEvent[] }>();
  for (const e of eventsAsc) {
    const p = local(e.ts);
    const s = serial(p);
    let g = groups.get(s);
    if (g === undefined) {
      const pad = (n: number): string => String(n).padStart(2, "0");
      const label = s === today ? "Today" : s === today - 1 ? "Yesterday" : `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}`;
      g = { label, events: [] };
      groups.set(s, g);
    }
    g.events.push(e);
  }
  return [...groups.keys()].sort((a, b) => b - a).map((s) => {
    const g = groups.get(s)!;
    return { label: g.label, events: g.events.slice().reverse() }; // newest first inside the day
  });
}

/**
 * The "New" divider: the seq of the OLDEST event above `seenUpTo`, but only when at least
 * one new AND at least one seen event exist (an all-new or all-seen list has no divider).
 */
export function dividerAfter(eventsDesc: readonly ActivityEvent[], seenUpTo: number): number | undefined {
  let divider: number | undefined;
  let seen = 0;
  for (const e of eventsDesc) {
    if (e.seq > seenUpTo) divider = e.seq; // the last one assigned while walking newest -> oldest is the oldest new
    else seen++;
  }
  return divider !== undefined && seen > 0 ? divider : undefined;
}
