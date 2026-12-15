// SPIKE (throwaway until the user decides): pure formatting of the usage meters (status-bar chips and the Settings "Usage" section).
// Units: Claude `updatedAt`/`resetsAt` are epoch SECONDS, Ollama `checkedAt` is epoch MILLISECONDS, Ollama dates are ISO strings, utilization is a 0..1 fraction.
import { RADIUS_FUTURE_MS, RADIUS_STALE_MS } from "../../src/shared/quotaguard.ts"; // the guard's own bound: one source
import type { ClaudeUsage, ClaudeWindow, OllamaUsage, RadiusPollState, RadiusUsage } from "../../src/shared/usage.ts";

export type Level = "ok" | "warn" | "crit";
export const WARN_USED = 80;
export const CRIT_USED = 95;
/** The palette token each level is drawn with (the CSS classes use the same tokens). */
export const LEVEL_TOKEN: Record<Level, string> = { ok: "--muted", warn: "--st-wait", crit: "--danger" };

/** The level of a share (0..100) that is USED. */
export const levelOf = (usedPercent: number): Level => (usedPercent >= CRIT_USED ? "crit" : usedPercent >= WARN_USED ? "warn" : "ok");

const clampPct = (n: number): number => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);

export const usd = (n: number): string => (!Number.isFinite(n) ? "$?" : n >= 10 ? `$${Math.round(n)}` : `$${Math.max(0, n).toFixed(2)}`);

/** A status-bar pill: `percent` (0..100 used) draws the bar, without it the pill is just the short text in `label`; `aria` is the full sentence. */
export interface Chip { label: string; value: string; percent?: number; tick?: number; level: Level; dim: boolean; aria: string }

const textChip = (text: string, level: Level, dim: boolean): Chip => ({ label: text, value: "", level, dim, aria: text });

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
const WINDOW_SEC = { "5h": 18_000, "7d": 604_800 } as const;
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

/** The elapsed share of the window for the bar's tick, as `{ tick }`; empty while there is no pace verdict. */
export function paceTick(w: ClaudeWindow | undefined, k: typeof WINDOWS[number], nowMs: number): { tick?: number } {
  const x = windowAt(w, nowMs);
  const p = x && !x.reset && pace(x.utilization, x.resetsAt, WINDOW_SEC[k], nowMs / 1000);
  return p ? { tick: p.elapsed } : {}; // a reset window has no pace
}

/** The plain sentence about the pace of one Claude window (panel and aria); undefined without a reset time or reading. */
export function paceSentence(w: ClaudeWindow | undefined, k: typeof WINDOWS[number], nowMs: number): string | undefined {
  const x = windowAt(w, nowMs);
  if (!x || x.resetsAt === undefined) return undefined;
  if (x.reset) return RESET_NOTE;
  if (x.utilization >= 1) return `Limit reached, resets ${formatResetIn(nowMs, x.resetsAt * 1000)}.`;
  const p = pace(x.utilization, x.resetsAt, WINDOW_SEC[k], nowMs / 1000);
  if (!p) return "Too early to judge the pace.";
  const used = Math.round(p.used * 100);
  const gone = Math.round(p.elapsed * 100);
  if (p.fast) return `Ahead of pace: ${used}% used after ${gone}% of the window; at this rate the limit is reached in ${formatSpan(p.toLimitSec ?? 0)}, ${formatSpan(p.beforeResetSec ?? 0)} before the reset.`;
  return `${used}% used, ${gone}% of the window gone, projected ${Math.round(p.projected * 100)}% at the reset: on pace.`;
}
const WINDOW_LABEL = { "5h": "5-hour window", "7d": "7-day window" } as const;
/** The percent (0..100, unrounded) a window has used NOW: a window past its reset counts as 0 (not as missing); a NaN reading counts as no reading. */
const usedOf = (w: ClaudeWindow | undefined, nowMs: number): number | undefined => { const x = windowAt(w, nowMs); return x ? clampPct(x.utilization * 100) : undefined; };

/** The 5-hour window as a bar (the 7-day one only when there is no 5h reading); the 7-day figure stays in the panel. */
export function claudeChip(c: ClaudeUsage, nowMs: number): Chip | undefined {
  if (c.state === "unconfigured") return undefined;
  const k = WINDOWS.find((w) => usedOf(c.windows[w], nowMs) !== undefined); // a window that has reset counts (as 0): the 5h chip stays the 5h chip
  if (!k) return undefined;
  const win = windowAt(c.windows[k], nowMs) as WindowNow;
  const p = clampPct(win.utilization * 100);
  const pct = Math.round(p);
  const stale = c.state === "stale";
  const kLabel = k === "5h" ? "5-hour" : "7-day";
  if (win.reset) { // known to have reset: no stale percent, no pace, no arrow; stale still dims
    return { label: `claude ${k}`, value: "0% · reset", percent: 0, level: "ok", dim: stale, aria: `Claude ${kLabel} limit reset at ${localTime((win.resetsAt as number) * 1000)}, new reading with the next request` };
  }
  const asOf = formatAsOf(nowMs, c.updatedAt * 1000);
  const resetsAt = win.resetsAt;
  const reset = resetsAt !== undefined ? `, resets ${formatResetIn(nowMs, resetsAt * 1000)}` : "";
  const pc = stale ? undefined : pace(win.utilization, resetsAt, WINDOW_SEC[k], nowMs / 1000); // a stale reading says nothing about the pace now
  const sentence = stale ? undefined : paceSentence(c.windows[k], k, nowMs);
  return {
    label: `claude ${k}`, value: stale ? `${pct}% · ${asOf}` : `${pct}%${pc?.fast ? " ▲" : ""}`, percent: p, ...(pc ? { tick: pc.elapsed } : {}), level: levelOf(p), dim: stale,
    aria: `Claude ${kLabel} limit ${pct} % used${reset}${stale ? `, as of ${asOf}` : sentence ? `. ${sentence}` : ""}`,
  };
}

/** Used percent of a credits plan: nothing to divide by without an allowance, and a top-up above it is not negative usage. */
export const creditsUsed = (o: { balanceUsd: number; allowanceUsd: number }): number => (o.allowanceUsd > 0 ? clampPct(((o.allowanceUsd - o.balanceUsd) * 100) / o.allowanceUsd) : 0);

export function ollamaChip(o: OllamaUsage, nowMs: number): Chip | undefined {
  switch (o.state) {
    case "unconfigured": return undefined;
    case "unauthorized": return textChip("ollama key rejected", "crit", false);
    case "rate_limited": return textChip("ollama busy", "warn", true);
    case "unavailable": return textChip("ollama unavailable", "warn", true);
    case "ok": {
      if (o.plan === "credits") {
        const p = creditsUsed(o);
        return { label: "ollama", value: usd(o.balanceUsd), percent: p, level: levelOf(p), dim: false, aria: `Ollama credits ${usd(o.balanceUsd)} of ${usd(o.allowanceUsd)} left` };
      }
      const p = 100 - clampPct(o.session.remainingPercent);
      const t = Date.parse(o.session.resetsAt);
      return {
        label: "ollama", value: `${Math.round(p)}%`, percent: p, level: levelOf(p), dim: false,
        aria: `Ollama session limit ${Math.round(p)} % used${Number.isFinite(t) ? `, resets ${formatResetIn(nowMs, t)}` : ""}`,
      };
    }
  }
}

export interface Row { label: string; percent: number; level: Level; text: string; reset?: string; resetAtMs?: number; raw?: string; pace?: string; tick?: number }

const resetFrom = (nowMs: number, ms: number): { reset: string; resetAtMs: number } | undefined => (Number.isFinite(ms) ? { reset: `resets ${formatResetIn(nowMs, ms)}`, resetAtMs: ms } : undefined);

/** The panel's Claude bars: percent used per window, its reset countdown and the RAW utilization (to verify the 0..1 assumption). */
export function claudeRows(c: ClaudeUsage, nowMs: number): Row[] {
  if (c.state === "unconfigured") return [];
  const rows: Row[] = [];
  for (const k of WINDOWS) {
    const w = c.windows[k];
    const x = windowAt(w, nowMs);
    if (!w || !x) continue;
    const p = clampPct(x.utilization * 100);
    if (x.reset) { // known to have reset: no stale bar, no raw value of the old window, the note says what happens next (shown also for a stale reading: it is true either way)
      rows.push({ label: WINDOW_LABEL[k], percent: 0, level: "ok", text: "Reset", pace: RESET_NOTE, reset: "reset", resetAtMs: (x.resetsAt as number) * 1000 });
      continue;
    }
    const reset = x.resetsAt === undefined ? undefined : resetFrom(nowMs, x.resetsAt * 1000);
    rows.push({ label: WINDOW_LABEL[k], percent: Math.round(p), level: levelOf(p), text: `${Math.round(p)}% used`, raw: String(w.utilization), ...(c.state === "ok" ? { pace: paceSentence(w, k, nowMs), ...paceTick(w, k, nowMs) } : {}), ...reset });
  }
  return rows;
}

/** The panel's Ollama bars (used percent): one for credits, session and week for a legacy plan. */
export function ollamaRows(o: OllamaUsage, nowMs: number): Row[] {
  if (o.state !== "ok") return [];
  if (o.plan === "credits") {
    const p = creditsUsed(o);
    const reset = resetFrom(nowMs, Date.parse(o.until));
    return [{ label: "Included credits", percent: Math.round(p), level: levelOf(p), text: `${usd(o.balanceUsd)} of ${usd(o.allowanceUsd)} left`, ...reset }];
  }
  return ([["Session", o.session], ["Week", o.weekly]] as const).map(([label, w]) => {
    const left = clampPct(w.remainingPercent);
    const reset = resetFrom(nowMs, Date.parse(w.resetsAt));
    return { label, percent: Math.round(100 - left), level: levelOf(100 - left), text: `${Math.round(left)}% left`, ...reset };
  });
}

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

/** The panel's Radius bar: `used / allowance USD`, the reset on the billing date, "(stale)" for an old reading. */
export function radiusRows(r: RadiusUsage | undefined, nowMs: number): Row[] {
  if (r === undefined || r.state === "unconfigured") return [];
  const p = r.allowance > 0 ? clampPct((r.used * 100) / r.allowance) : 0;
  const stale = radiusIsStale(r, nowMs);
  return [{ label: "Plan credit", percent: Math.round(p), level: levelOf(p), text: `${usd2(r.used)} / ${usd2(r.allowance)} USD${stale ? " (stale)" : ""}`, ...resetFrom(nowMs, r.periodEnd) }];
}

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

/** The status-bar pill of the Radius plan credit: the used share of the allowance; hidden while there is no key or no reading, a text chip for a poll problem. */
export function radiusChip(r: RadiusUsage | undefined, poll: { state: RadiusPollState } | undefined, nowMs: number): Chip | undefined {
  switch (poll?.state) {
    case "no_key": return undefined;
    case "unauthorized": return textChip("radius key rejected", "crit", false);
    case "rate_limited": return textChip("radius busy", "warn", true);
    case "unavailable": return textChip("radius unavailable", "warn", true);
  }
  if (r === undefined || r.state === "unconfigured") return undefined;
  const p = r.allowance > 0 ? clampPct((r.used * 100) / r.allowance) : 0;
  const stale = radiusIsStale(r, nowMs);
  return {
    label: "radius", value: `${Math.round(p)}%`, percent: p, level: levelOf(p), dim: stale,
    aria: `Radius plan credit ${usd(r.used)} of ${usd(r.allowance)} used, resets ${formatResetIn(nowMs, r.periodEnd)}${stale ? ", reading is old" : ""}`,
  };
}
