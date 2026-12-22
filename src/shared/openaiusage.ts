// lc68-T1: the strict parser of the OpenAI (ChatGPT login) usage body and its wire mapper.
// The body is untrusted network input: nothing is thrown, unknown keys are ignored, and a
// window is identified by its length (never by its slot).
import { isPlainObj, OPENAI_STALE_MS, type OpenAiUsage, type OpenAiWindow } from "./usage.ts";

/** the in-memory reading, NEVER a file */
export type OpenAiReading = { checkedAt: number; windows: readonly OpenAiWindow[]; limitReached?: true; plan?: string };

const SECONDS_MIN = 60;
const SECONDS_MAX = 2_678_400;
const FUTURE_SLACK_MS = 3_600_000;
const PLAN_RE = /^[A-Za-z0-9_ -]{1,32}$/;

const numIn = (v: unknown, min: number, strict: boolean): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && (strict ? v > min : v >= min) ? v : undefined;

const resetsAtOf = (w: Record<string, unknown>, nowMs: number, seconds: number): number | undefined => {
  let resetsAt: number | undefined;
  const at = numIn(w.reset_at, 0, true);
  if (at !== undefined) resetsAt = at * 1000;
  else {
    const after = numIn(w.reset_after_seconds, 0, false);
    if (after !== undefined) resetsAt = nowMs + after * 1000;
  }
  if (resetsAt === undefined || !Number.isFinite(resetsAt)) return undefined;
  if (resetsAt > nowMs + seconds * 1000 + FUTURE_SLACK_MS) return undefined; // hostile: a reset past any real window
  return resetsAt; // a past reset is kept: the adapter shows a reset
};

/** strict, never throws, unknown keys ignored */
export function parseOpenAiUsage(raw: unknown, nowMs: number): OpenAiReading | undefined {
  try {
    if (!isPlainObj(raw)) return undefined;
    const rl = raw.rate_limit;
    if (!isPlainObj(rl)) return undefined;
    const seen = new Set<number>();
    const windows: OpenAiWindow[] = [];
    for (const c of [rl.primary_window, rl.secondary_window]) {
      if (!isPlainObj(c)) continue; // null or non-object candidate is skipped
      const seconds = c.limit_window_seconds;
      if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < SECONDS_MIN || seconds > SECONDS_MAX) continue;
      const used = c.used_percent;
      if (typeof used !== "number" || !Number.isFinite(used) || used < 0) continue;
      const resetsAt = resetsAtOf(c, nowMs, seconds);
      if (resetsAt === undefined) continue;
      if (seen.has(seconds)) continue; // duplicate length: keep the first candidate
      seen.add(seconds);
      windows.push({ seconds, usedPercent: Math.min(100, used), resetsAt });
    }
    windows.sort((a, b) => a.seconds - b.seconds);
    const limitReached = rl.limit_reached === true || rl.allowed === false;
    const plan = typeof raw.plan_type === "string" && PLAN_RE.test(raw.plan_type) ? raw.plan_type : undefined;
    return {
      checkedAt: nowMs,
      windows,
      ...(limitReached ? { limitReached: true as const } : {}),
      ...(plan !== undefined ? { plan } : {}),
    };
  } catch {
    return undefined; // hostile input (e.g. a throwing getter): a failed poll, never a throw
  }
}

/** undefined -> unconfigured; nowMs - checkedAt > OPENAI_STALE_MS -> "stale", else "ok" */
export function openaiUsageOf(r: OpenAiReading | undefined, nowMs: number): OpenAiUsage {
  if (r === undefined) return { state: "unconfigured" };
  const state = nowMs - r.checkedAt > OPENAI_STALE_MS ? "stale" : "ok";
  return {
    state,
    checkedAt: r.checkedAt,
    windows: r.windows,
    ...(r.limitReached === true ? { limitReached: true as const } : {}),
    ...(r.plan !== undefined ? { plan: r.plan } : {}),
  };
}
