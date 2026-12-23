// lc65 A3a1: pure fold of one pane's ticks -> ActivityItem (buckets, counts, summary words).
// Only ticks in [now - 24 h, now] count; summary words never touch paths or text.
import type { Tick } from "./activityparse.ts";
import {
  ACTIVITY_HOURLY_BUCKETS, ACTIVITY_HOURLY_MS, ACTIVITY_RECENT_BUCKETS, ACTIVITY_RECENT_BUCKET_MS,
  ACTIVITY_SUMMARY_WINDOW_MS, ACTIVITY_WINDOW_MS, ACTIVITY_MAX_TICKS, type ActivityCounts, type ActivityItem,
} from "../shared/teamactivity.ts";

const NAME_MAX = 40;
type Verb = { key: string; make: (n: number) => string };

const verbOf = (raw: string): Verb => {
  const name = raw.slice(0, NAME_MAX);
  switch (name.toLowerCase()) {
    case "read":
      return { key: "read", make: (n) => (n === 1 ? "Read once" : `Read ${n} times`) };
    case "edit":
    case "write":
      return { key: "edited", make: (n) => (n === 1 ? "Edited once" : `Edited ${n} times`) };
    case "bash":
      return { key: "ran", make: (n) => `Ran ${n} ${n === 1 ? "command" : "commands"}` };
    case "grep":
    case "find":
    case "ls":
      return { key: "searched", make: (n) => (n === 1 ? "Searched" : `Searched ${n} times`) };
    default:
      return { key: `used:${name.toLowerCase()}`, make: (n) => (n === 1 ? `Used ${name}` : `Used ${name} ${n} times`) };
  }
};

const bucketOf = (at: number, now: number, n: number, ms: number): number => {
  if (at === now) return n - 1; // a tick exactly at now goes into the last bucket
  for (let i = 0; i < n; i++) {
    const lo = now - (n - i) * ms;
    const hi = now - (n - 1 - i) * ms;
    if (at >= lo && at < hi) return i; // [lo, hi)
  }
  return -1;
};

export function foldTicks(pane: string, ticks: readonly Tick[], now: number): ActivityItem {
  const winStart = now - ACTIVITY_WINDOW_MS;
  const counted = ticks.filter((t) => t.at >= winStart && t.at <= now);
  const counts: ActivityCounts = { tools: 0, replies: 0, prompts: 0, msgIn: 0, msgOut: 0 };
  const recent: number[] = Array(ACTIVITY_RECENT_BUCKETS).fill(0);
  const hourly: number[] = Array(ACTIVITY_HOURLY_BUCKETS).fill(0);
  let newestAt: number | undefined;
  let oldestAt: number | undefined;
  let newestTool: Tick | undefined;
  for (const t of counted) {
    if (newestAt === undefined || t.at > newestAt) newestAt = t.at;
    if (oldestAt === undefined || t.at < oldestAt) oldestAt = t.at;
    if (t.kind === "tool") { counts.tools++; if (newestTool === undefined || t.at > newestTool.at) newestTool = t; }
    else if (t.kind === "reply") counts.replies++;
    else if (t.kind === "prompt") counts.prompts++;
    else if (t.kind === "msg-in") counts.msgIn++;
    else if (t.kind === "msg-out") counts.msgOut++;
    if (t.kind === "tool" || t.kind === "reply") {
      const ri = bucketOf(t.at, now, ACTIVITY_RECENT_BUCKETS, ACTIVITY_RECENT_BUCKET_MS);
      if (ri >= 0) recent[ri] = (recent[ri] ?? 0) + 1;
      const hi = bucketOf(t.at, now, ACTIVITY_HOURLY_BUCKETS, ACTIVITY_HOURLY_MS);
      if (hi >= 0) hourly[hi] = (hourly[hi] ?? 0) + 1;
    }
  }
  const item: ActivityItem = { pane, recent, hourly, counts };
  if (newestAt !== undefined) item.at = newestAt;
  // the 4000 cap can hide the quiet hours before its oldest kept tick: say from when the numbers count
  if (ticks.length >= ACTIVITY_MAX_TICKS && oldestAt !== undefined && oldestAt > now - (ACTIVITY_WINDOW_MS - ACTIVITY_HOURLY_MS)) {
    item.since = oldestAt;
  }
  if (newestTool !== undefined) {
    const newestName = typeof newestTool.name === "string" ? newestTool.name : "";
    const newestVerb = verbOf(newestName);
    const newestKey = newestVerb.key;
    const summarySince = newestTool.at - ACTIVITY_SUMMARY_WINDOW_MS;
    const byVerb = new Map<string, { count: number; lastAt: number; make: (n: number) => string }>();
    for (const t of counted) {
      if (t.kind !== "tool" || t.at < summarySince) continue;
      const v = verbOf(typeof t.name === "string" ? t.name : "");
      const cur = byVerb.get(v.key);
      if (cur === undefined) byVerb.set(v.key, { count: 1, lastAt: t.at, make: v.make });
      else {
        cur.count++;
        if (t.at >= cur.lastAt) { cur.lastAt = t.at; cur.make = v.make; }
      }
    }
    let best: { key: string; count: number; lastAt: number; make: (n: number) => string } | undefined;
    for (const [key, s] of byVerb) {
      if (best === undefined || s.count > best.count
        || (s.count === best.count && (s.lastAt > best.lastAt || (s.lastAt === best.lastAt && key === newestKey)))) {
        best = { key, ...s };
      }
    }
    if (best !== undefined) {
      const summary = best.make(best.count);
      // [lc85-b7] newest = the NEWEST call's action, only when its verb differs from the most frequent summary's
      item.last = { at: newestTool.at, summary, ...(best.key !== newestKey ? { newest: newestVerb.make(1) } : {}) };
    }
  }
  return item;
}
