// Quota guard (T1b): the shared decision logic. This module is bundled for the browser too:
// it brings in ONLY types from ./usage.ts (whole-line `import type`), reads nothing, writes
// nothing, and uses no clock, environment or locale machinery (formatUntil uses fixed
// English tables on the local zone). Everything hostile is handled by the parsers in
// ./usage.ts; decideWait only ever sees validated shapes and never throws.
import type { ClaudeFile, OllamaFile } from "./usage.ts";

export const QG_PERCENTS = [90, 95, 97, 99] as const;

export interface QuotaGuard { readonly on: boolean; readonly percent: number }

export const DEFAULT_QUOTA_GUARD: QuotaGuard = Object.freeze({ on: true, percent: 97 });

export function validQuotaGuard(v: unknown): QuotaGuard | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  if (Object.getPrototypeOf(v) !== Object.prototype) return undefined; // a literal __proto__ sets a prototype without an own key
  const r = v as Record<string, unknown>;
  const ks = Object.keys(r);
  if (ks.length !== 2 || !ks.includes("on") || !ks.includes("percent")) return undefined; // exactly the two keys
  if (typeof r.on !== "boolean") return undefined;
  if (typeof r.percent !== "number" || !(QG_PERCENTS as readonly number[]).includes(r.percent)) return undefined;
  return Object.freeze({ on: r.on, percent: r.percent });
}

/** The guard's own strict read of settings.json: only the quotaGuard key, anything odd is the default. */
export function parseGuardSettings(text: string): QuotaGuard {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_QUOTA_GUARD;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return DEFAULT_QUOTA_GUARD;
  return validQuotaGuard((raw as Record<string, unknown>)["quotaGuard"]) ?? DEFAULT_QUOTA_GUARD;
}

/** The fixed provider map: look up with Object.hasOwn only (a "__proto__" key never hits). */
export const PROVIDERS: Readonly<Record<string, "Claude" | "Ollama">> = Object.freeze({ "claude-bridge": "Claude", "ollama-cloud": "Ollama" });

// The pinned numbers (spec rev 2). CAP_MS bounds how far ahead an end may lie: it binds for
// statusResetsAt, the Ollama session/week windows, the credits label end and the exporter's
// window merge. For the Claude 5h/7d windows it never binds in decideWait (the
// belongs-to-window check below is always tighter for a genuine reading); the entries stay so
// every consumer derives its caps from this one source.
export const CAP_MS = { "5h": 6 * 3_600_000, "7d": 8 * 86_400_000, status: 8 * 86_400_000, session: 6 * 3_600_000, week: 8 * 86_400_000, credits: 32 * 86_400_000 };
// WINDOW_MS: the belongs-to-window check (how long a Claude window is).
export const WINDOW_MS = { "5h": 5 * 3_600_000, "7d": 7 * 86_400_000 };
const FUTURE_MS = 5 * 60_000; // updatedAt/checkedAt/readAt more than 5 min ahead are refused
const OLLAMA_STALE_MS = 15 * 60_000; // an Ollama file older than 15 min is unknown: no wait (fail open)
const CREDITS_FLOOR_USD = 0.05;

export interface WaitInput {
  provider: string;
  nowMs: number;
  claude?: ClaudeFile;
  ollama?: OllamaFile;
  config: QuotaGuard;
}

export interface WaitDecision { untilMs: number; label: string }

const clamp01 = (u: number): number => Math.min(1, Math.max(0, u));

/**
 * The pure wait decision for the provider of the model pi is about to call. `undefined` =
 * run at once (fail open). A wait ends at the LATEST valid end among the over windows of
 * that provider; every end must lie in `(now, now + cap]`; a reading more than 5 min in
 * the future is refused. Never throws.
 */
export function decideWait(i: WaitInput): WaitDecision | undefined {
  if (!i.config.on) return undefined;
  if (typeof i.provider !== "string" || !Object.hasOwn(PROVIDERS, i.provider)) return undefined;
  const name = PROVIDERS[i.provider];
  const now = i.nowMs;
  let end: number | undefined;

  if (name === "Claude" && i.claude !== undefined) {
    const c = i.claude;
    const updatedAtMs = c.updatedAt * 1000;
    const ends: number[] = [];
    if (c.status === "rejected" && (c.overageStatus === undefined || !c.overageStatus.startsWith("allowed")) && typeof c.statusResetsAt === "number") {
      // overage allowed or allowed_warning = served (and billed) from Extra Usage: no wait;
      // undefined, rejected or any other token waits: fail closed on the exhaustion signal
      const e = c.statusResetsAt * 1000;
      if (now < e && e <= now + CAP_MS.status && updatedAtMs <= now + FUTURE_MS) ends.push(e);
    }
    for (const k of ["5h", "7d"] as const) {
      const w = c.windows[k];
      if (w === undefined) continue;
      const thr = k === "7d" ? Math.max(i.config.percent, 99) : i.config.percent;
      if (clamp01(w.utilization) * 100 < thr) continue; // under the threshold
      if (w.resetsAt === undefined) continue;
      const e = w.resetsAt * 1000;
      if (!(now < e && e <= now + CAP_MS[k])) continue; // past, missing beyond the cap, or NaN
      const readMs = (w.readAt ?? c.updatedAt) * 1000; // a merged window is judged by when ITS reading was taken
      if (readMs > now + FUTURE_MS) continue; // a planted future timestamp
      if (readMs < e - WINDOW_MS[k]) continue; // the reading does not belong to the current window
      ends.push(e);
    }
    if (ends.length > 0) end = Math.max(...ends);
  }

  if (name === "Ollama" && i.ollama !== undefined) {
    const o = i.ollama;
    if (o.checkedAt > now - OLLAMA_STALE_MS && o.checkedAt <= now + FUTURE_MS) { // fresh only
      const ends: number[] = [];
      if (o.plan === "credits") {
        const remaining = o.credits.balanceUsd + o.credits.purchasedUsd;
        const margin = Math.max(CREDITS_FLOOR_USD, o.credits.allowanceUsd * (100 - i.config.percent) / 100);
        if (remaining <= margin) {
          const e = Date.parse(o.credits.until); // the label end; a top-up releases long before it
          if (now < e && e <= now + CAP_MS.credits) ends.push(e);
        }
      } else {
        for (const w of [o.legacy.session, o.legacy.weekly] as const) {
          if (100 - w.remainingPercent < i.config.percent) continue; // under the threshold
          const e = Date.parse(w.resetsAt);
          const cap = w === o.legacy.session ? CAP_MS.session : CAP_MS.week;
          if (now < e && e <= now + cap) ends.push(e); // NaN never passes the interval check
        }
      }
      if (ends.length > 0) end = Math.max(...ends);
    }
  }

  if (end === undefined) return undefined;
  return { untilMs: end, label: `Waiting for ${name} quota until ${formatUntil(end)} (guard ${i.config.percent} %)` };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Local time as "Sun 06 Dec 14:02" - fixed English tables, no locale machinery. */
export function formatUntil(ms: number): string {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Whether an Ollama reading is within 10 points of the threshold (credits: within
 * max(0.5 USD, allowance * (100 - percent + 10) / 100)): T4's poll cadence switches to 60 s.
 */
export function ollamaNear(o: OllamaFile, percent: number): boolean {
  if (o.plan === "credits") {
    const remaining = o.credits.balanceUsd + o.credits.purchasedUsd;
    return remaining <= Math.max(0.5, o.credits.allowanceUsd * (100 - percent + 10) / 100);
  }
  for (const w of [o.legacy.session, o.legacy.weekly] as const) {
    if (100 - w.remainingPercent >= percent - 10) return true;
  }
  return false;
}

/** The one-line web summary, per source: a key exists only for a given source. */
export function pauseSummary(i: { claude?: ClaudeFile; ollama?: OllamaFile; config: QuotaGuard; nowMs: number }): { claude?: string; ollama?: string } {
  const out: { claude?: string; ollama?: string } = {};
  const tail = (provider: string, claude?: ClaudeFile, ollama?: OllamaFile): string => {
    const d = decideWait({ provider, nowMs: i.nowMs, claude, ollama, config: i.config });
    return d === undefined ? "Nothing paused." : `Now: paused until ${formatUntil(d.untilMs)}.`;
  };
  if (i.config.on === false) {
    if (i.claude !== undefined) out.claude = "Pausing is off.";
    if (i.ollama !== undefined) out.ollama = "Pausing is off.";
    return out;
  }
  if (i.claude !== undefined) {
    out.claude = `Claude agents pause at ${i.config.percent} % (7 day: ${Math.max(i.config.percent, 99)} %). ${tail("claude-bridge", i.claude)}`;
  }
  if (i.ollama !== undefined) {
    out.ollama = `Ollama agents pause at ${i.config.percent} %. ${tail("ollama-cloud", undefined, i.ollama)}`;
  }
  return out;
}
