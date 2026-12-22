// lc67 e2: timeline links aggregated into Handoff message rows (state machine row 10; pure).
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { compareHandoffs, type Handoff } from "./handoffmodel.ts";
import { WAIT_FUTURE_SLACK_MS } from "./waitlive.ts";
import { isNum, isStr, list, rec } from "./loose.ts";

export const HANDOFF_LINKS_MAX = 40;
export const MESSAGE_GAP_MS = 10 * 60_000;
const MAX_AT = 8_640_000_000_000_000;
const isAt = (v: unknown): v is number => isNum(v) && v >= 0 && v <= MAX_AT;

export interface MessageHandoffsArgs { session: string; now: number; links?: TimelineAnswer }

/** One row per directed pair run of links chained with gaps <= 10 min; at = newest bs, id uses firstBs. */
export function messageHandoffs(a: MessageHandoffsArgs): Handoff[] {
  try {
    if (a === null || a === undefined || typeof a !== "object") return [];
    const now = isNum(a.now) ? a.now : 0;
    const session = isStr(a.session) ? a.session : "";
    const t = rec(a.links);
    if (t === undefined) return [];
    const lanes = list(t.lanes);
    const roleOf = (idx: unknown): string | undefined => {
      if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= lanes.length) return undefined;
      const l = rec(lanes[idx]);
      return l !== undefined && l.group === session && l.plain !== true && isStr(l.role) ? l.role : undefined;
    };
    const valid: Array<{ from: string; to: string; bs: number }> = [];
    for (const raw of list(t.links)) {
      const l = rec(raw);
      if (l === undefined || !isAt(l.bs)) continue;
      if (l.bs > now + WAIT_FUTURE_SLACK_MS) continue;
      const from = roleOf(l.a);
      const to = roleOf(l.b);
      if (from === undefined || to === undefined) continue;
      valid.push({ from, to, bs: l.bs });
    }
    if (valid.length === 0) return [];
    // at most the newest 40 links before merging (stable on equal bs)
    valid.sort((x, y) => y.bs - x.bs);
    const selected = valid.slice(0, HANDOFF_LINKS_MAX);
    const pairs = new Map<string, { from: string; to: string; times: number[] }>();
    for (const l of selected) {
      const key = `${l.from}\u0000${l.to}`;
      let p = pairs.get(key);
      if (p === undefined) pairs.set(key, p = { from: l.from, to: l.to, times: [] });
      p.times.push(l.bs);
    }
    const rows: Handoff[] = [];
    for (const p of pairs.values()) {
      const times = p.times.slice().sort((x, y) => x - y);
      let start = 0;
      for (let i = 1; i <= times.length; i++) {
        if (i === times.length || times[i]! - times[i - 1]! > MESSAGE_GAP_MS) {
          rows.push({
            id: `m|${p.from}|${p.to}|${times[start]!}`, from: p.from, to: p.to, state: "message",
            at: times[i - 1]!, ref: { t: "messages", n: i - start },
          });
          start = i;
        }
      }
    }
    rows.sort(compareHandoffs);
    return rows;
  } catch {
    return [];
  }
}
