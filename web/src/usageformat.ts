// SPIKE (throwaway until the user decides): pure formatting of the usage meters (status-bar chips and the Settings "Usage" section).
// Units: Claude `updatedAt`/`resetsAt` are epoch SECONDS, Ollama `checkedAt` is epoch MILLISECONDS, Ollama dates are ISO strings, utilization is a 0..1 fraction.
import { RADIUS_FUTURE_MS, RADIUS_STALE_MS, type Failover } from "../../src/shared/quotaguard.ts"; // the guard's own bound: one source
import { OPENAI_STALE_MS, type ClaudeUsage, type ClaudeWindow, type OllamaUsage, type OpenAiPollState, type OpenAiUsage, type RadiusPollState, type RadiusUsage } from "../../src/shared/usage.ts";

export type Level = "ok" | "warn" | "crit";
export const WARN_USED = 80;
export const CRIT_USED = 95;
/** The palette token each level is drawn with (the CSS classes use the same tokens). */
export const LEVEL_TOKEN: Record<Level, string> = { ok: "--muted", warn: "--st-wait", crit: "--danger" };

/** The level of a share (0..100) that is USED. */
export const levelOf = (usedPercent: number): Level => (usedPercent >= CRIT_USED ? "crit" : usedPercent >= WARN_USED ? "warn" : "ok");

export const clampPct = (n: number): number => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);

export const usd = (n: number): string => (!Number.isFinite(n) ? "$?" : n >= 10 ? `$${Math.round(n)}` : `$${Math.max(0, n).toFixed(2)}`);

/** [lc130-u3c] Replies whose price is not known are in no total, and are never $0.00. */
export const unpricedText = (n: number | undefined): string | undefined => (n === undefined || n === 0 ? undefined : `${n} ${n === 1 ? "reply" : "replies"}: price unknown`);

/** A status-bar pill: `percent` (0..100 used) draws the bar, without it the pill is just the short text in `label`; `aria` is the full sentence. */
export interface Chip { label: string; value: string; percent?: number; tick?: number; level: Level; dim: boolean; aria: string }

/** "5 min ago" in the short form of the chip: just now, 12m, 3h, 2d. */
export function formatAsOf(nowMs: number, thenMs: number): string {
  const s = (nowMs - thenMs) / 1000;
  if (!(s >= 45)) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** A countdown in its two biggest units: in 12m, in 3h 20m, in 2d 4h. */
export function formatResetIn(nowMs: number, resetMs: number): string {
  const ms = resetMs - nowMs;
  if (!(ms > 0)) return "now";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "in under a minute";
  if (m < 60) return `in ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `in ${h}h ${m % 60}m`;
  return `in ${Math.floor(h / 24)}d ${h % 24}h`;
}

const WINDOWS = ["5h", "7d"] as const;
const MIN_ELAPSED = 0.05;

/**
 * A Claude window as it is NOW. The numbers come from response headers, so no new request means no new reading: after `resetsAt` has passed the file still holds the old
 * utilization, but the window is KNOWN to have reset (a new one starts empty; the server treats a past resetsAt the same way). Such a window counts as 0 used and is flagged `reset`.
 * undefined = no usable reading (a missing or NaN utilization), as before. A window without a reset time is unchanged. Every consumer goes through this one function.
 */
export interface WindowNow { utilization: number; resetsAt?: number; reset: boolean }
export function windowAt(w: ClaudeWindow | undefined, nowMs: number): WindowNow | undefined {
  if (!w || !Number.isFinite(w.utilization)) return undefined;
  const hasReset = w.resetsAt !== undefined && Number.isFinite(w.resetsAt);
  if (hasReset && (w.resetsAt as number) * 1000 <= nowMs) return { utilization: 0, resetsAt: w.resetsAt as number, reset: true };
  return { utilization: w.utilization, ...(hasReset ? { resetsAt: w.resetsAt as number } : {}), reset: false };
}

/** Ms until the earliest FUTURE reset of the 5h/7d windows (+250 ms so the clock is past it), for a one-shot refresh; undefined = nothing to wait for. */
export function msUntilNextReset(c: ClaudeUsage, nowMs: number): number | undefined {
  if (c.state === "unconfigured") return undefined;
  let next: number | undefined;
  for (const k of WINDOWS) {
    const r = c.windows[k]?.resetsAt;
    if (r === undefined || !Number.isFinite(r) || r * 1000 <= nowMs) continue;
    if (next === undefined || r < next) next = r;
  }
  return next === undefined ? undefined : Math.min(Math.max(0, next * 1000 - nowMs) + 250, 2_147_000_000); // a timer over 2^31 ms would fire at once; the 30 s tick covers a reset that far away
}

/** Arms ONE `setTimeout(refresh)` at the next reset; returns its cleanup (undefined when there is nothing to wait for). */
export function refreshAtNextReset(c: ClaudeUsage, nowMs: number, refresh: () => void): (() => void) | undefined {
  const ms = msUntilNextReset(c, nowMs);
  if (ms === undefined) return undefined;
  const t = setTimeout(refresh, ms);
  return () => clearTimeout(t);
}

export const RESET_NOTE = "Reset; the next reading arrives with the next Claude request.";
export const OPENAI_RESET_NOTE = "Reset; the next reading arrives with the next poll.";
/** A reset time as the device shows times (weekday, its 12/24 h): the chip's aria and the panel rows use this one format. */
export const localTime = (ms: number): string => new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export interface Pace { used: number; elapsed: number; projected: number; fast: boolean; reached: boolean; toLimitSec?: number; beforeResetSec?: number }

/**
 * Is the usage ahead of the time? `utilization` 0..1 (a raw value above 1 counts as 1), `resetsAtSec`/`nowSec` epoch seconds, `windowSec` the window length.
 * `projected` = the usage at the reset if the rate continues; `fast` = the limit is reached before the reset. No verdict (undefined) without a reset or in the first 5 % of the window.
 */
export function pace(utilization: number, resetsAtSec: number | undefined, windowSec: number, nowSec: number): Pace | undefined {
  if (resetsAtSec === undefined || ![utilization, resetsAtSec, windowSec, nowSec].every(Number.isFinite) || windowSec <= 0) return undefined;
  const elapsed = Math.min(1, Math.max(0, 1 - (resetsAtSec - nowSec) / windowSec));
  if (elapsed < MIN_ELAPSED) return undefined;
  const used = Math.min(1, Math.max(0, utilization));
  const projected = used / elapsed;
  const reached = used >= 1;
  const fast = projected >= 1;
  if (!fast || reached) return { used, elapsed, projected, fast, reached };
  const toLimitSec = ((1 - used) * elapsed * windowSec) / used;
  return { used, elapsed, projected, fast, reached, toLimitSec, beforeResetSec: Math.max(0, resetsAtSec - nowSec - toLimitSec) };
}

/** A span of seconds in minutes, hours or days: 40 min, 1 h 20 min, 2 d 4 h. */
function formatSpan(sec: number): string {
  const m = Math.max(0, Math.round(sec / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}

/**
 * The pace sentence for any window: `utilization` 0..1, `resetsAtSec` epoch seconds, `windowSec` its length. undefined without a reset time; the callers decide when a window HAS a length
 * (a window without one must not reach this: it would read "Too early" or "Limit reached" for a length the app never knew).
 */
export function paceSentenceOf(utilization: number, resetsAtSec: number | undefined, windowSec: number, nowMs: number): string | undefined {
  if (resetsAtSec === undefined) return undefined;
  if (utilization >= 1) return `Limit reached, resets ${formatResetIn(nowMs, resetsAtSec * 1000)}.`;
  const p = pace(utilization, resetsAtSec, windowSec, nowMs / 1000);
  if (!p) return "Too early to judge the pace.";
  const used = Math.round(p.used * 100);
  const gone = Math.round(p.elapsed * 100);
  if (p.fast) return `Ahead of pace: ${used}% used after ${gone}% of the window; at this rate the limit is reached in ${formatSpan(p.toLimitSec ?? 0)}, ${formatSpan(p.beforeResetSec ?? 0)} before the reset.`;
  return `${used}% used, ${gone}% of the window gone, projected ${Math.round(p.projected * 100)}% at the reset: on pace.`;
}

/** Used percent of a credits plan: nothing to divide by without an allowance, and a top-up above it is not negative usage. */
export const creditsUsed = (o: { balanceUsd: number; allowanceUsd: number }): number => (o.allowanceUsd > 0 ? clampPct(((o.allowanceUsd - o.balanceUsd) * 100) / o.allowanceUsd) : 0);

export interface Row { label: string; percent: number; level: Level; text: string; reset?: string; resetAtMs?: number; raw?: string; pace?: string; tick?: number }

export const resetFrom = (nowMs: number, ms: number): { reset: string; resetAtMs: number } | undefined => (Number.isFinite(ms) ? { reset: `resets ${formatResetIn(nowMs, ms)}`, resetAtMs: ms } : undefined);

/** What is wrong with the Ollama meter and what to do; undefined while it works. */
export function ollamaStatusText(o: OllamaUsage): string | undefined {
  switch (o.state) {
    case "unconfigured": return "Not configured: set ollamaKeyFile in config.json";
    case "unauthorized": return "Ollama key rejected (401)";
    case "rate_limited": return "Ollama rate limit reached; trying again later";
    case "unavailable": return "Ollama usage is unavailable right now";
    case "ok": return undefined;
  }
}

export function claudeStatusText(c: ClaudeUsage, nowMs = Date.now()): string | undefined {
  if (c.state === "unconfigured") return "No reading yet: install the usage-export pi extension, a reading arrives with the next Claude reply";
  if (c.state === "stale") return `Last reading as of ${formatAsOf(nowMs, c.updatedAt * 1000)}; it updates with the next Claude reply`;
  return undefined;
}

// --- Radius (lc42): the plan credit meter. `checkedAt`/`periodEnd` are epoch MILLISECONDS, the amounts USD. ---

/** Whether a Radius reading is too old to count: the server's own `stale` or the page's age check (the server's `ok` is not re-pushed while the file is unchanged). */
export const radiusIsStale = (r: Extract<RadiusUsage, { checkedAt: number }>, nowMs: number): boolean =>
  r.state === "stale" || !(r.checkedAt > nowMs - RADIUS_STALE_MS && r.checkedAt <= nowMs + RADIUS_FUTURE_MS);

/** Two decimals, never a raw float: 12.5 -> "12.50"; garbage -> "?". */
export const usd2 = (n: number): string => (Number.isFinite(n) ? n.toFixed(2) : "?");

/** What is wrong with the Radius meter and what to do; undefined while it works. */
export function radiusStatusText(r: RadiusUsage | undefined, poll: { state: RadiusPollState } | undefined, nowMs: number): string | undefined {
  switch (poll?.state) {
    case "no_key": return "Radius key file not found or not readable: check radiusKeyFile in config.json";
    case "unauthorized": return "Radius key rejected (401)";
    case "rate_limited": return "Radius rate limit reached; trying again later";
    case "unavailable": return "Radius usage is unavailable right now";
  }
  if (r === undefined || r.state === "unconfigured") return poll === undefined ? "Radius not configured: set radiusKeyFile in config.json" : "No Radius reading yet";
  return radiusIsStale(r, nowMs) ? `Last reading as of ${formatAsOf(nowMs, r.checkedAt)} ago; agents do not switch to Radius until a fresh one arrives` : undefined;
}

// --- OpenAI (lc68): the subscription meter. `checkedAt` and the windows' `resetsAt` are epoch MILLISECONDS. ---

/** Whether an OpenAI reading is too old to count: the server's own `stale` or the page's age check (the server's `ok` is not re-pushed while nothing changes). */
export const openAiIsStale = (o: Extract<OpenAiUsage, { checkedAt: number }>, nowMs: number): boolean => o.state === "stale" || nowMs - o.checkedAt > OPENAI_STALE_MS;

/** What is wrong with the OpenAI meter and what to do; undefined while it works. */
export function openAiStatusText(o: OpenAiUsage | undefined, poll: { state: OpenAiPollState } | undefined, nowMs: number): string | undefined {
  switch (poll?.state) {
    case "no_credentials": return "OpenAI login not found: sign in with pi (openai-codex) and check openaiAuthFile in config.json";
    case "token_expired": return "OpenAI login expired: use pi with openai-codex to renew";
    case "unauthorized": return "OpenAI login rejected (401): sign in again with pi (openai-codex)";
    case "rate_limited": return "OpenAI rate limit reached; trying again later";
    case "unavailable": return "OpenAI usage is unavailable right now";
  }
  if (o === undefined || o.state === "unconfigured") return "No OpenAI reading yet";
  const old = openAiIsStale(o, nowMs) ? `Last reading as of ${formatAsOf(nowMs, o.checkedAt)} ago` : undefined;
  return o.limitReached === true ? `OpenAI limit reached${old !== undefined ? `. ${old}` : ""}` : old;
}

/** The three failover modes in plain words: the settings chips and the usage popover. */
export const FAILOVER_LABEL: Readonly<Record<Failover, string>> = { off: "Do not switch", return: "Switch back when the quota resets", stay: "Stay on the other provider" };

/** The guard's limit in the usage popover: the usage page's words (pauseSummary), then its radio group's label and chip [lc85]. */
export const guardText = (percent: number, mode: unknown): string =>
  `Claude agents pause at ${percent} % (7 day: ${Math.max(percent, 99)} %). When a quota is used up: ${FAILOVER_LABEL[typeof mode === "string" && Object.hasOwn(FAILOVER_LABEL, mode) ? mode as Failover : "return"]}`;
