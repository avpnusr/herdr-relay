// [lc54 B4] The PURE fold of the work timeline (work-timeline spec): pi session lines are
// classified into points and folded into work periods by a two-state machine (busy/idle gap
// rules, constants in shared/timeline.ts). No fs, no clock, no I/O: strings and numbers in,
// plain data out. Hostile input is refused, never thrown; no free text leaves except
// TIMELINE_NAME_RE-validated names and raw model strings the SCANNER validates later.
import { BUSY_GAP_MS, IDLE_GAP_MS, TIMELINE_NAME_RE, TIMELINE_MSG_ID_RE, TIMELINE_SPLIT_MAX, type TimelineSplit } from "../shared/timeline.ts";

const LINE_MAX = 1024 * 1024; // a line over 1 MiB is hostile: refused before JSON.parse
const FOLD_HARD = 10_000; // a hostile file must not grow the fold unbounded (B7.6)
const MONEY_MAX = 1000; // a reply cost is a finite number 0..1000 (the usagetoday rule)
const MODEL_MAX = 100; // the scanner validates against TEAM_MODEL_RE; here only the shape

export type Point =
  | { kind: "name"; name: string } // a session_info with a valid name, else no point
  | { kind: "user" | "tool"; ts: number }
  | { kind: "assistant"; ts: number; stop: "toolUse" | "stop" | "aborted" | "error" | "other"; usd: number; model?: string; provider?: string }
  | { kind: "sent" | "recv"; ts: number; id: string };

const parseTs = (v: unknown): number | undefined => {
  if (typeof v !== "string" || v.length > 40) return undefined;
  const p = Date.parse(v);
  if (Number.isFinite(p)) return p;
  return /^\d{1,15}$/.test(v) ? Number(v) : undefined; // epoch ms as the fallback shape
};

// cheap prefilter BEFORE JSON.parse: pi writes compact JSON, so a line without one of these
// substrings can never classify (a substring inside a string VALUE still passes, but the
// parsed type decides below — the prefilter is only a fast rejection)
const MESSAGE = '"type":"message"';
const PREFILTER = [MESSAGE, '"intercom_sent"', '"intercom_message"', '"type":"session_info"'];

export function classifyLine(line: string): Point | undefined {
  if (line.length > LINE_MAX) return undefined;
  if (!PREFILTER.some((t) => line.includes(t))) return undefined;
  let r: unknown;
  try {
    r = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof r !== "object" || r === null || Array.isArray(r)) return undefined;
  const m = r as Record<string, unknown>;
  const ts = parseTs(m.timestamp); // the OUTER timestamp decides, never an inner one
  if (ts === undefined) return undefined;
  if (m.type === "session_info") {
    const name = m.name;
    return typeof name === "string" && TIMELINE_NAME_RE.test(name) ? { kind: "name", name } : undefined;
  }
  if (m.type === "custom" && m.customType === "intercom_sent") {
    const id = (m.data as Record<string, unknown> | undefined)?.messageId;
    return typeof id === "string" && TIMELINE_MSG_ID_RE.test(id) ? { kind: "sent", ts, id } : undefined;
  }
  if (m.type === "custom_message" && m.customType === "intercom_message") {
    const msg = (m.details as Record<string, unknown> | undefined)?.message as Record<string, unknown> | undefined;
    const id = msg?.id;
    return typeof id === "string" && TIMELINE_MSG_ID_RE.test(id) ? { kind: "recv", ts, id } : undefined;
  }
  if (m.type === "message") {
    const msg = m.message;
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return undefined;
    const mm = msg as Record<string, unknown>;
    if (mm.role === "user") return { kind: "user", ts };
    if (mm.role === "toolResult") return { kind: "tool", ts };
    if (mm.role === "assistant") {
      const stopRaw = mm.stopReason;
      const stop = stopRaw === "toolUse" || stopRaw === "stop" || stopRaw === "aborted" || stopRaw === "error" ? stopRaw : "other";
      const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
      const usage = isObj(mm.usage) ? mm.usage : undefined; // "usage":null or a string must not crash below
      const cost = usage !== undefined && isObj(usage.cost) ? usage.cost : undefined; // "cost":null likewise
      const usdRaw = cost === undefined ? undefined : cost.total;
      const usd = typeof usdRaw === "number" && Number.isFinite(usdRaw) && usdRaw >= 0 && usdRaw <= MONEY_MAX ? usdRaw : 0;
      const model = typeof mm.model === "string" && mm.model.length >= 1 && mm.model.length <= MODEL_MAX ? mm.model : undefined;
      const provider = typeof mm.provider === "string" && mm.provider.length >= 1 && mm.provider.length <= MODEL_MAX ? mm.provider : undefined;
      const point: Extract<Point, { kind: "assistant" }> = { kind: "assistant", ts, stop, usd };
      if (model !== undefined) point.model = model;
      if (provider !== undefined) point.provider = provider;
      return point;
    }
    return undefined; // an unknown role is no point
  }
  return undefined;
}

// ---- the two-state machine ---------------------------------------------------------------------------

export interface Period { s: number; e: number; n: number; usd: number; model?: string; split?: TimelineSplit[]; delegated: boolean; cancelled: boolean }
export interface Fold { periods: Period[]; open: Period | undefined; busy: boolean; lastTs: number; dropped: number }

export const newFold = (): Fold => ({ periods: [], open: undefined, busy: false, lastTs: 0, dropped: 0 });

export function foldPoint(f: Fold, p: Point, forkTs?: number): void {
  if (p.kind === "name") return; // the scanner keeps the name, the fold ignores it
  if (forkTs !== undefined && p.ts < forkTs) return; // a fork's copied history is not this session's work
  const ts = p.ts < f.lastTs ? f.lastTs : p.ts; // clock skew: clamp, never a negative bar
  const gap = ts - f.lastTs;
  const allowed = f.busy ? BUSY_GAP_MS : IDLE_GAP_MS;
  if (f.open !== undefined && gap <= allowed) {
    f.open.e = ts; // the period continues
  } else {
    if (f.open !== undefined) f.periods.push(f.open);
    f.open = { s: ts, e: ts, n: 0, usd: 0, delegated: p.kind === "recv", cancelled: false };
    if (f.periods.length > FOLD_HARD) {
      f.periods.splice(0, 5000); // the oldest half goes (ascending by s), counted
      f.dropped += 5000;
    }
  }
  if (p.kind === "user" || p.kind === "tool" || p.kind === "recv") {
    f.busy = true;
  } else if (p.kind === "assistant") {
    const open = f.open!; // the point above always left an open period
    open.n++; // ALL assistant entries count, toolUse ones too
    open.usd += p.usd;
    if (p.model !== undefined) open.model = p.model;
    if (p.provider !== undefined && p.model !== undefined) open.split = addSplit(open.split, p.provider, p.model, p.usd);
    if (p.stop === "toolUse") {
      f.busy = true; // the model is working: the reply's own time is the gap after this point
    } else {
      f.busy = false; // stop/aborted/error/other are idle states
      open.cancelled = p.stop === "aborted" || p.stop === "error"; // the LAST assistant entry decides
    }
  }
  // sent: neutral — it extends the period and changes nothing else
  f.lastTs = ts;
}

/** [lc89-s1] accumulate one recorded provider/model pair in first-seen order, bounded per bar. */
function addSplit(list: TimelineSplit[] | undefined, provider: string, model: string, usd: number): TimelineSplit[] {
  if (list === undefined) return [{ provider, model, usd }];
  const hit = list.find((e) => e.provider === provider && e.model === model);
  if (hit !== undefined) { hit.usd += usd; return list; }
  if (list.length < TIMELINE_SPLIT_MAX) list.push({ provider, model, usd });
  return list;
}

const cloneSplit = (s: TimelineSplit[] | undefined): TimelineSplit[] | undefined =>
  s === undefined ? undefined : s.slice(0, TIMELINE_SPLIT_MAX).map((e) => ({ provider: e.provider, model: e.model, usd: e.usd }));

export function allPeriods(f: Fold): Period[] {
  return f.open === undefined ? [...f.periods] : [...f.periods, f.open]; // periods are pushed in ascending order
}

export function pruneFold(f: Fold, beforeTs: number, maxPeriods: number): void {
  f.periods = f.periods.filter((p) => p.e >= beforeTs); // drop closed periods that ended before the cutoff
  if (f.periods.length > maxPeriods) {
    f.dropped += f.periods.length - maxPeriods; // the oldest go first (ascending by s)
    f.periods = f.periods.slice(f.periods.length - maxPeriods);
  }
}

// ---- lanes --------------------------------------------------------------------------------------------

export interface LaneId { group: string; role: string; plain?: true }

export function laneOf(name: string | undefined, cwd: string | undefined): LaneId {
  const groupFromCwd = (): string => {
    if (typeof cwd !== "string" || cwd.length === 0 || cwd === "/") return "pi";
    const last = cwd.split("/").filter(Boolean).pop() ?? "";
    return TIMELINE_NAME_RE.test(last) ? last : "pi";
  };
  if (typeof name === "string" && TIMELINE_NAME_RE.test(name)) {
    const i = name.lastIndexOf("."); // split at the LAST dot
    if (i > 0 && i < name.length - 1) return { group: name.slice(0, i), role: name.slice(i + 1) };
    if (!name.includes(".")) return { group: groupFromCwd(), role: name, plain: true }; // older dotless names
    // ".x" / "x.": a leading or trailing dot is not a valid group/role split -> unnamed pi
  }
  return { group: groupFromCwd(), role: "pi", plain: true };
}

// ---- merging -------------------------------------------------------------------------------------------

export function mergePeriods(ps: Period[]): Period[] {
  const sorted = [...ps].sort((a, b) => a.s - b.s); // never mutate the input
  const out: Period[] = [];
  for (const p of sorted) {
    const cur = out[out.length - 1];
    if (cur !== undefined && p.s <= cur.e) { // overlap or touch
      const endsLater = p.e >= cur.e;
      cur.e = Math.max(cur.e, p.e);
      cur.n += p.n;
      cur.usd += p.usd;
      if (p.split !== undefined) {
        if (cur.split === undefined) cur.split = cloneSplit(p.split);
        else for (const e of p.split) cur.split = addSplit(cur.split, e.provider, e.model, e.usd);
      }
      if (endsLater) { // the later-ending one decides cancelled; the model only when it HAS one (B7.8)
        cur.cancelled = p.cancelled;
        if (p.model !== undefined) cur.model = p.model;
      }
      // delegated stays: cur started earlier
    } else {
      const copy: Period = { ...p };
      const split = cloneSplit(p.split);
      if (split !== undefined) copy.split = split;
      out.push(copy);
    }
  }
  return out;
}
