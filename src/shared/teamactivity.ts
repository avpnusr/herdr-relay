// lc65 A2b: shared activity window/entry constants (server scanner + service + wire).
export const ACTIVITY_WINDOW_MS = 24 * 60 * 60_000;
export const ACTIVITY_MAX_TICKS = 4000;

export interface ActivityCounts { tools: number; replies: number; prompts: number; msgIn: number; msgOut: number }
export interface ActivityItem { pane: string; at?: number; since?: number; recent: number[]; hourly: number[]; counts: ActivityCounts; last?: { at: number; summary: string; newest?: string } }
export const ACTIVITY_RECENT_BUCKETS = 12;
export const ACTIVITY_RECENT_BUCKET_MS = 10 * 60_000;
export const ACTIVITY_HOURLY_BUCKETS = 24;
export const ACTIVITY_HOURLY_MS = 60 * 60_000;
export const ACTIVITY_SUMMARY_WINDOW_MS = 30 * 60_000;
export const ACTIVITY_ANSWER_MAX = 64 * 1024;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: Rec, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) && v >= 0;
const onlyKeys = (v: Rec, allowed: ReadonlySet<string>): boolean => Object.keys(v).every((k) => allowed.has(k));
const isBucketArray = (v: unknown, len: number): v is number[] => {
  if (!Array.isArray(v) || v.length !== len || Object.keys(v).length !== len) return false;
  for (let i = 0; i < len; i++) if (!Object.prototype.hasOwnProperty.call(v, String(i)) || !isNonNegInt(v[i])) return false;
  return true;
};

const KEYS_ITEM = new Set(["pane", "at", "since", "recent", "hourly", "counts", "last"]);
const KEYS_COUNTS = new Set(["tools", "replies", "prompts", "msgIn", "msgOut"]);
const COUNT_KEYS = ["tools", "replies", "prompts", "msgIn", "msgOut"] as const;
const KEYS_LAST = new Set(["at", "summary", "newest"]);

/** Closed shape guard for an activity item: exact keys, bounded bucket arrays, finite counts; never throws. */
export function isActivityItem(v: unknown): v is ActivityItem {
  try {
    if (!isRec(v) || !onlyKeys(v, KEYS_ITEM)) return false;
    if (!own(v, "pane") || !isStr(v.pane)) return false;
    if (!own(v, "recent") || !isBucketArray(v.recent, ACTIVITY_RECENT_BUCKETS)) return false;
    if (!own(v, "hourly") || !isBucketArray(v.hourly, ACTIVITY_HOURLY_BUCKETS)) return false;
    if (!own(v, "counts") || !isRec(v.counts) || !onlyKeys(v.counts, KEYS_COUNTS)) return false;
    for (const k of COUNT_KEYS) if (!own(v.counts, k) || !isNonNegInt(v.counts[k])) return false;
    if (own(v, "at") && !isNum(v.at)) return false;
    if (own(v, "since") && !isNum(v.since)) return false;
    if (own(v, "last")) {
      const last = v.last;
      if (!isRec(last) || !onlyKeys(last, KEYS_LAST)) return false;
      if (!own(last, "at") || !own(last, "summary")) return false;
      if (!isNum(last.at) || !isStr(last.summary)) return false;
      if (own(last, "newest") && !isStr(last.newest)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type ActivityFrame =
  | { t: "team.activity"; session: string; items: ActivityItem[]; version: string }
  | { t: "team.activity"; session: string; same: true; version: string };

export function activityFrame(
  session: string,
  a: { items: ActivityItem[]; version: string } | { same: true; version: string },
): ActivityFrame {
  if ("same" in a) return { t: "team.activity", session, same: true, version: a.version };
  return { t: "team.activity", session, items: a.items, version: a.version };
}
