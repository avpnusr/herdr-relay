// [lc85 d1] Activity beside the chart: the event list, the agent filter and the summary, from the same timeline answer. Pure (no DOM, no clock of its own).
import type { QueueAnswer } from "../../src/shared/queueview.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { TimelineAnswer, TimelineLane } from "../../src/shared/timeline.ts";
import { fmtClock, fmtDuration, GROUP_H, type Row, ROW_H } from "./timelinelayout.ts";

export const FEED_MAX = 200;

/** A lane across answers: the indexes move between polls, this does not (names hold no "/"). */
export const laneKey = (l: TimelineLane): string => `${l.plain === true ? "p" : "t"}/${l.group}/${l.role}`;

export const EVENT_KINDS = [["all", "All events"], ["work", "Work"], ["handoff", "Handoffs"], ["blocked", "Needs you"], ["finished", "Finished"]] as const;
export type EventKind = (typeof EVENT_KINDS)[number][0];

export interface FeedEvent { ts: number; kind: Exclude<EventKind, "all">; lane: number; to?: number; end?: number; delegated?: true; cancelled?: true }

/** The events of the chosen lanes, newest first; `total` is the count before the cap. */
export function feedOf(a: TimelineAnswer, lanes: ReadonlySet<number>, kind: EventKind = "all"): { events: FeedEvent[]; total: number } {
  const out: FeedEvent[] = [];
  a.lanes.forEach((l, lane) => {
    if (!lanes.has(lane)) return;
    for (const b of l.bars) out.push({ ts: b.s, kind: "work", lane, end: b.e, ...(b.delegated ? { delegated: true as const } : {}), ...(b.cancelled ? { cancelled: true as const } : {}) });
    for (const m of l.marks) out.push({ ts: m.ts, kind: m.kind, lane });
  });
  for (const k of a.links) if (lanes.has(k.a) || lanes.has(k.b)) out.push({ ts: k.as, kind: "handoff", lane: k.a, to: k.b });
  const kept = kind === "all" ? out : out.filter((e) => e.kind === kind);
  kept.sort((x, y) => y.ts - x.ts);
  return { events: kept.slice(0, FEED_MAX), total: kept.length };
}

export function feedText(e: FeedEvent, name: (lane: number) => string): string {
  if (e.kind === "blocked") return "Needs you";
  if (e.kind === "finished") return "Finished";
  if (e.kind === "handoff") return `Handoff to ${name(e.to ?? -1)}`;
  return `Activity for ${fmtDuration((e.end ?? e.ts) - e.ts)}${e.delegated ? ", delegated" : ""}${e.cancelled ? ", cancelled" : ""}`;
}

/** HH:MM on the day of `now`, else "D Mon HH:MM" (fixed English, like the axis). */
export function fmtWhen(ts: number, now: number): string {
  const d = new Date(ts);
  if (d.toDateString() === new Date(now).toDateString()) return fmtClock(ts);
  return `${d.getDate()} ${d.toDateString().slice(4, 7)} ${fmtClock(ts)}`;
}

/** `lanes`: only those (what the filter shows). */
export const workedCount = (a: TimelineAnswer, lanes?: ReadonlySet<number>): number => a.lanes.filter((l, i) => l.bars.length > 0 && lanes?.has(i) !== false).length;

/** A plain (not team) group says so wherever it is named. */
export const groupText = (group: string, plain?: boolean): string => `${group}${plain === true ? " (plain)" : ""}`;

/** Only these lanes, each under its group header; none of them in `rows` leaves the rows. */
export function laneRows(rows: Row[], lanes: ReadonlySet<number>): Row[] {
  const out: Row[] = [];
  let head: Row | undefined, y = 0;
  for (const r of rows) {
    if (r.kind === "group") { head = r; continue; }
    if (!lanes.has(r.lane)) continue;
    if (head !== undefined) { out.push({ ...head, y }); y += GROUP_H; head = undefined; }
    out.push({ ...r, y });
    y += ROW_H;
  }
  return out.length === 0 ? rows : out;
}

/** The timeline answer's `skipped`: LINES too long to read (not files). */
export const skippedText = (n: number): string | undefined => (n <= 0 ? undefined : n === 1 ? "1 line was too long to read and was skipped." : `${n} lines were too long to read and were skipped.`);

/** What can honestly be counted for one session today: the recorded assignments, "at least" (only the newest finished ones are kept in the answer). Decisions are never recorded, so never counted. */
export function sessionCountsText(session: string, q: QueueAnswer | undefined, now: number): string | undefined {
  if (q?.state !== "ok") return undefined;
  const since = new Date(now).setHours(0, 0, 0, 0);
  const today = (q.assignments ?? []).filter((x) => x.at >= since);
  const n = today.length, reviews = today.filter((x) => x.kind === "review").length;
  if (n === 0) return undefined;
  return `${sanitizeLabel(session)}, today: at least ${n} ${n === 1 ? "assignment" : "assignments"} recorded${reviews === 0 ? "" : `, ${reviews} of them ${reviews === 1 ? "a review" : "reviews"}`}.`;
}
