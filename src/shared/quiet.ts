// Snooze and quiet hours (snooze spec), browser-safe (no node: imports): the validators, the
// zone-aware quiet check and its formatter cache. quietReason FAILS OPEN: a throwing check
// never silences an alert (isQuiet in a timer must never kill the process), and a standing
// snooze is decided before the zone is ever touched.
export interface Snooze { readonly until: number }
export interface QuietHours { readonly on: boolean; readonly from: number; readonly to: number; readonly tz: string }

export const SNOOZE_MAX_MS = 7 * 24 * 3600_000;
export const QUIET_MAX_MIN = 960; // the quiet window is at most 16 h
export const DEFAULT_SNOOZE: Snooze = Object.freeze({ until: 0 });
export const DEFAULT_QUIET: QuietHours = Object.freeze({ on: false, from: 1320, to: 420, tz: "UTC" }); // 22:00-07:00, off

/**
 * A snooze: an object with exactly the key `until` of type number. The past, `now` and more
 * than 7 days ahead NORMALISE to `{ until: 0 }` (never a refusal): a stale or far-future
 * value must not silence or crash anything.
 */
export function validSnooze(v: unknown, nowMs: number): Snooze | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (Object.keys(r).length !== 1 || typeof r.until !== "number") return undefined; // exactly the key `until`
  if (!Number.isSafeInteger(r.until) || r.until <= nowMs || r.until > nowMs + SNOOZE_MAX_MS) return Object.freeze({ until: 0 });
  return Object.freeze({ until: r.until });
}

/** Resolve a zone name to its canonical IANA form; anything unknown, over-long or throwing falls back to UTC. */
export function canonicalTz(tz: unknown): string {
  if (typeof tz !== "string" || tz.length > 64) return "UTC";
  try {
    const resolved = new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
    return typeof resolved === "string" && resolved.length > 0 && resolved.length <= 64 ? resolved : "UTC";
  } catch {
    return "UTC";
  }
}

/** Quiet hours: exactly the keys `on` (boolean), `from`/`to` (integers 0..1439, minutes of day) and `tz` (canonicalised). `from === to` is valid (no window); a window over 16 h is refused. */
export function validQuietHours(v: unknown): QuietHours | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (Object.keys(r).length !== 4) return undefined;
  if (typeof r.on !== "boolean" || typeof r.tz !== "string") return undefined;
  const from = r.from;
  const to = r.to;
  if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0 || from > 1439) return undefined;
  if (typeof to !== "number" || !Number.isSafeInteger(to) || to < 0 || to > 1439) return undefined;
  if ((to - from + 1440) % 1440 > QUIET_MAX_MIN) return undefined; // 0 when from === to
  return Object.freeze({ on: r.on, from, to, tz: canonicalTz(r.tz) });
}

export type QuietReason = "snoozed" | "quiet";

// ONE cached formatter per tz, at most 2 entries, the oldest evicted (bounded memory)
const formatters = new Map<string, Intl.DateTimeFormat>();
export function quietCacheSize(): number {
  return formatters.size;
}

const minuteOfDay = (tz: string, nowMs: number): number => {
  let fmt = formatters.get(tz);
  if (fmt === undefined) {
    if (formatters.size >= 2) formatters.delete(formatters.keys().next().value!); // oldest evicted
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric" });
    formatters.set(tz, fmt);
  }
  let hour = 0;
  let minute = 0;
  for (const p of fmt.formatToParts(new Date(nowMs))) {
    if (p.type === "hour") hour = Number(p.value);
    if (p.type === "minute") minute = Number(p.value);
  }
  return hour * 60 + minute;
};

/** Why alerts are quiet right now: a standing snooze first, then the quiet window in its own zone. Returns undefined when alerts may fire; NEVER throws (fails OPEN via onError). */
export function quietReason(s: { snooze: Snooze; quietHours: QuietHours }, nowMs: number, onError?: () => void): QuietReason | undefined {
  if (s.snooze.until > nowMs) return "snoozed"; // decided before the zone: never lost to a tz error
  const q = s.quietHours;
  if (!q.on || q.from === q.to) return undefined;
  try {
    const m = minuteOfDay(q.tz, nowMs); // h23: midnight is hour 0; DST-correct by construction
    const inside = q.from <= q.to ? m >= q.from && m < q.to : m >= q.from || m < q.to; // to exclusive
    return inside ? "quiet" : undefined;
  } catch {
    onError?.(); // fail OPEN: a broken check must not silence alerts
    return undefined;
  }
}

export function isQuiet(s: { snooze: Snooze; quietHours: QuietHours }, nowMs: number, onError?: () => void): boolean {
  return quietReason(s, nowMs, onError) !== undefined;
}
