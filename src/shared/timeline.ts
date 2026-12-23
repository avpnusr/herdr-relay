// [lc54] The work timeline wire model (work-timeline spec). Pure types and constants shared
// by the server scanner and the client; browser-bundle safe (no imports). Nothing in an
// answer is free text from a file: lane names are validated by TIMELINE_NAME_RE, everything
// else is a number or a closed enum.

export const TIMELINE_RANGES = ["today", "7d", "30d"] as const;
export type TimelineRange = (typeof TIMELINE_RANGES)[number];
export const TIMELINE_MAX_DAYS = 31; // the widest window the server ever scans or answers

/** A lane name from a session_info entry: same-uid label, never an identity. */
export const TIMELINE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
/** An intercom message id: validated before it is used as a map key. */
export const TIMELINE_MSG_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

// work period rule (spec: a two-state machine)
export const BUSY_GAP_MS = 30 * 60_000; // busy after user / toolResult / intercom_message / assistant toolUse
export const IDLE_GAP_MS = 3 * 60_000; // idle after an assistant stop / aborted / error
export const MIN_BAR_MS = 2_000; // a shorter period is drawn at a minimum width, never dropped

// output caps (spec): a cut sets `partial`
export const TIMELINE_MAX_LANES = 60;
export const TIMELINE_MAX_BARS = 40_000; // in total; the oldest bars are dropped first
export const TIMELINE_MAX_LINKS = 800;
export const TIMELINE_SPLIT_MAX = 16; // per bar: provider/model pairs kept in first-seen order
export const TIMELINE_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/; // same shape as the thread provider
export const TIMELINE_MODEL_MAX = 100; // same bound as the fold's raw model field
export const TIMELINE_ANSWER_MAX = 1024 * 1024; // ~10k bars: a 30-day team answer mostly fits; a cut says "incomplete"

/** [lc89-s1] the recorded provider/model split of one bar: only replies carrying both names count. */
export interface TimelineSplit {
  provider: string;
  model: string;
  /** pi's cost estimate for this pair, USD (4 decimals like bar.usd) */
  usd: number;
}

export interface TimelineBar {
  /** start and end, epoch ms; e >= s */
  s: number;
  e: number;
  /** assistant replies in the period */
  n: number;
  /** pi's own cost estimate, USD, summed over the period */
  usd: number;
  /** the LAST model of the period, only when TEAM_MODEL_RE accepts it */
  model?: string;
  /** [lc89-s1] optional provider/model cost split; absent when no reply named both; sum <= usd */
  split?: TimelineSplit[];
  /** the period began with a received intercom message */
  delegated?: true;
  /** the last assistant entry ended aborted or error */
  cancelled?: true;
}

export interface TimelineMark { ts: number; kind: "blocked" | "finished" }

export interface TimelineLane {
  /** the team prefix: the name up to the LAST dot (or the cwd's last path part for a plain lane) */
  group: string;
  /** the part after the last dot; "pi" for a plain (unnamed) pi session */
  role: string;
  /** an unnamed pi session: group = its cwd's last path part, never merged into a team group */
  plain?: true;
  bars: TimelineBar[];
  marks: TimelineMark[];
}

/** A handoff: lane a at time as sent, lane b at time bs received (lane indexes into `lanes`). */
export interface TimelineLink { a: number; as: number; b: number; bs: number }

export interface TimelineAnswer {
  /** the window, epoch ms (to - from <= 31 days) */
  from: number;
  to: number;
  /** a cap, the byte budget or an unreadable input cut the answer */
  partial: boolean;
  /** the first scan has not finished reading the 31 days yet */
  reading: boolean;
  /** lines skipped as too long (a counter, never a reason for `partial`) */
  skipped: number;
  lanes: TimelineLane[];
  links: TimelineLink[];
}

export type TimelineClientMsg = { t: "timeline.get"; range: TimelineRange };
export type TimelineServerMsg = { t: "timeline" } & TimelineAnswer;

// ---- the validator: what the CLIENT accepts from the wire (hostile or skewed input never throws) ----
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e15;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An answer from the server, or undefined when ANY part is off (a kept last answer beats a half-trusted one). Whitelists every key. */
export function parseTimelineAnswer(raw: unknown, modelOk: (m: string) => boolean = () => true): TimelineAnswer | undefined {
  if (!isObj(raw) || !fin(raw.from) || !fin(raw.to) || raw.to < raw.from || raw.to - raw.from > (TIMELINE_MAX_DAYS + 1) * 86_400_000) return undefined;
  if (typeof raw.partial !== "boolean" || typeof raw.reading !== "boolean" || !fin(raw.skipped) || raw.skipped < 0) return undefined;
  if (!Array.isArray(raw.lanes) || raw.lanes.length > TIMELINE_MAX_LANES || !Array.isArray(raw.links) || raw.links.length > TIMELINE_MAX_LINKS) return undefined;
  let bars = 0;
  const lanes: TimelineLane[] = [];
  for (const l of raw.lanes as unknown[]) {
    if (!isObj(l) || typeof l.group !== "string" || typeof l.role !== "string" || !TIMELINE_NAME_RE.test(l.group) || !TIMELINE_NAME_RE.test(l.role)) return undefined;
    if (!Array.isArray(l.bars) || !Array.isArray(l.marks) || (bars += l.bars.length) > TIMELINE_MAX_BARS || l.marks.length > 1000) return undefined;
    const bs: TimelineBar[] = [];
    for (const b of l.bars as unknown[]) {
      if (!isObj(b) || !fin(b.s) || !fin(b.e) || b.e < b.s || !fin(b.n) || b.n < 0 || !fin(b.usd) || b.usd < 0) return undefined;
      const bar: TimelineBar = { s: b.s, e: b.e, n: b.n, usd: b.usd };
      if (b.model !== undefined) { if (typeof b.model !== "string" || b.model.length > TIMELINE_MODEL_MAX || !modelOk(b.model)) return undefined; bar.model = b.model; }
      if (b.split !== undefined) {
        if (!Array.isArray(b.split) || b.split.length === 0 || b.split.length > TIMELINE_SPLIT_MAX) return undefined;
        const split: TimelineSplit[] = [];
        for (const it of b.split as unknown[]) {
          if (!isObj(it) || typeof it.provider !== "string" || !TIMELINE_PROVIDER_RE.test(it.provider)) return undefined;
          if (typeof it.model !== "string" || it.model.length > TIMELINE_MODEL_MAX || !modelOk(it.model)) return undefined;
          if (!fin(it.usd) || it.usd < 0) return undefined;
          split.push({ provider: it.provider, model: it.model, usd: it.usd });
        }
        bar.split = split;
      }
      if (b.delegated !== undefined) { if (b.delegated !== true) return undefined; bar.delegated = true; }
      if (b.cancelled !== undefined) { if (b.cancelled !== true) return undefined; bar.cancelled = true; }
      bs.push(bar);
    }
    const ms: TimelineMark[] = [];
    for (const m of l.marks as unknown[]) {
      if (!isObj(m) || !fin(m.ts) || (m.kind !== "blocked" && m.kind !== "finished")) return undefined;
      ms.push({ ts: m.ts, kind: m.kind });
    }
    if (l.plain !== undefined && l.plain !== true) return undefined;
    lanes.push({ group: l.group, role: l.role, ...(l.plain === true ? { plain: true as const } : {}), bars: bs, marks: ms });
  }
  const links: TimelineLink[] = [];
  for (const k of raw.links as unknown[]) {
    if (!isObj(k) || !Number.isInteger(k.a) || !Number.isInteger(k.b) || !fin(k.as) || !fin(k.bs)) return undefined;
    if ((k.a as number) < 0 || (k.a as number) >= lanes.length || (k.b as number) < 0 || (k.b as number) >= lanes.length) return undefined;
    links.push({ a: k.a as number, as: k.as, b: k.b as number, bs: k.bs });
  }
  return { from: raw.from, to: raw.to, partial: raw.partial, reading: raw.reading, skipped: raw.skipped, lanes, links };
}
