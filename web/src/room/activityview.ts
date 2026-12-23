// What the card's activity row says [lc65 C2, lc66 A]: pure, so the numbers and words are tested without a DOM. "Actions" = tool calls + replies from the agent's own record; nothing about success.
import { ACTIVITY_WINDOW_MS, type ActivityItem } from "../../../src/shared/teamactivity.ts";
import { ageLabel } from "../lastmessage.ts";

const LEVELS = 7; // levels 0..7: eight heights
const HOUR_BUCKETS_ON_CARD = 6; // the card's "last hour" = the last 6 ten-minute buckets
const sum = (a: readonly number[]): number => a.reduce((s, v) => s + v, 0);
const actions = (n: number): string => (n === 1 ? "1 action" : `${n} actions`);

/** Level per value. The scale never drops below 4, so one lone action does not look like a peak; 0 stays a flat baseline (level 0). */
export function barLevels(values: readonly number[]): number[] {
  const max = Math.max(4, ...values);
  return values.map((v) => (v <= 0 ? 0 : Math.max(1, Math.round((v / max) * LEVELS))));
}

export interface CardActivity { bars: number[]; summary?: string; hourLine?: string; dayLine?: string; since?: string }

const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const SEEN_MS = 5 * 60_000;
const DOING: Readonly<Record<string, string>> = { Edited: "editing files", Ran: "running commands", Read: "reading files", Searched: "searching" };

/** One quiet line from the newest tool call, at most 5 minutes old: "Last seen" says it is inferred, not reported [lc85]. */
export function lastSeen(item: ActivityItem | undefined, now: number): string | undefined {
  const last = item?.last;
  if (last === undefined || now - last.at > SEEN_MS) return undefined;
  const [verb = "", tool] = (last.newest ?? last.summary).split(" "); // [lc85-b7] newest action, not the most frequent one
  const doing = verb === "Used" ? (tool === undefined ? undefined : `using \u2068${tool}\u2069`) : Object.hasOwn(DOING, verb) ? DOING[verb] : undefined;
  const age = ageLabel(last.at, now);
  return doing === undefined || age === undefined ? undefined : `Last seen ${doing}, ${age}`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The card's row; undefined = no data (the card keeps its status line). */
export function cardActivity(item: ActivityItem | undefined, now: number): CardActivity | undefined {
  if (item === undefined) return undefined;
  const out: CardActivity = { bars: barLevels(item.recent) };
  const age = item.last !== undefined && now - item.last.at <= ACTIVITY_WINDOW_MS ? ageLabel(item.last.at, now) : undefined;
  if (item.last !== undefined && age !== undefined) out.summary = `${item.last.summary} · ${age}`;
  const n = sum(item.recent.slice(-HOUR_BUCKETS_ON_CARD));
  if (n > 0) out.hourLine = `${actions(n)} in the last hour`;
  const c = item.counts;
  if (c.tools + c.replies > 0) out.dayLine = `24 h: ${plural(c.tools, "tool call", "tool calls")} · ${plural(c.replies, "reply", "replies")}`;
  if (item.since !== undefined) out.since = `Counted since ${hhmm(item.since)}`; // the server hit its action cap for this pane: the numbers start there, not 24 h ago
  return out;
}
