// Quota guard (T1b): the shared decision logic. This module is bundled for the browser too:
// it brings in ONLY types from ./usage.ts (whole-line `import type`), reads nothing, writes
// nothing, and uses no clock, environment or locale machinery (formatUntil uses fixed
// English tables on the local zone). Everything hostile is handled by the parsers in
// ./usage.ts; decideWait only ever sees validated shapes and never throws.
import type { ClaudeFile, OllamaFile, RadiusFile } from "./usage.ts";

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
export const PROVIDERS: Readonly<Record<string, "Claude" | "Ollama" | "Radius">> = Object.freeze({ "claude-bridge": "Claude", "ollama-cloud": "Ollama", radius: "Radius" });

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
export function pauseSummary(i: { claude?: ClaudeFile; ollama?: OllamaFile; radius?: RadiusFile; config: QuotaGuard; failover?: Failover; nowMs: number }): { claude?: string; ollama?: string; radius?: string } {
  const out: { claude?: string; ollama?: string; radius?: string } = {};
  if (i.radius !== undefined) {
    out.radius = `Radius: ${i.radius.used} of ${i.radius.allowance} USD, resets ${formatUntil(i.radius.periodEnd)}. Failover: ${i.failover ?? "return"}.`;
  }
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

// --- radius failover (lc42 T1): the route decision ----------------------------------------------
// The pure decision the guard extension (T4) and the web summary share. Browser-safe: no clock,
// no env, no fs; everything hostile arrived through the parsers in ./usage.ts or is refused here.

/** The `quotaFailover` setting: no switching / switch back when home has room / stay until radius is over. */
export type Failover = "off" | "return" | "stay";
/** the three modes, in settings-panel order */
export const FAILOVERS: readonly Failover[] = Object.freeze(["off", "return", "stay"] as const);
/** The primary providers in their fixed order; `radius` is the overflow provider, never a primary. */
export const PRIMARIES: readonly ["claude-bridge", "ollama-cloud"] = Object.freeze(["claude-bridge", "ollama-cloud"] as const);

/**
 * The guard's strict read of the `quotaFailover` setting in settings.json text: only one of
 * `FAILOVERS` counts, anything odd (or a missing key) is the default "return".
 */
export function parseFailoverSetting(text: string): Failover {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return "return";
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "return";
  const v = (raw as Record<string, unknown>)["quotaFailover"];
  return (FAILOVERS as readonly unknown[]).includes(v) ? (v as Failover) : "return";
}

/** A radius reading is known only while fresh: <= 15 min old (the Ollama rule), not > 5 min ahead.
 *  [lc42 branch fix] exported (browser-safe): the server's usage poller and the web share the one bound. */
export const RADIUS_STALE_MS = OLLAMA_STALE_MS;
/** [lc42 branch fix] the future half of the freshness bound, exported the same way. */
export const RADIUS_FUTURE_MS = FUTURE_MS;
/** T2: the over margin is the same guard percent plus a 5 USD floor. */
const RADIUS_FLOOR_USD = 5;

/**
 * Whether the Radius plan credit is used up for `modelId`. undefined = unknown (no reading, stale,
 * or a hostile model id): never counts as room. Over (T2): `allowance - used <= max(5, allowance *
 * (100 - percent) / 100)` AND no pay-as-you-go escape (`overflow` off or `available` <= 0.05);
 * also over when the model is not covered by the seat's tier and there is no escape. The end is
 * the period end. Pure, never throws.
 */
export function radiusOver(r: RadiusFile | undefined, modelId: string, percent: number, nowMs: number): { over: boolean; endMs: number } | undefined {
  if (r === undefined || typeof modelId !== "string") return undefined;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return undefined; // a NaN/Infinity percent is unknown, never a verdict
  if (!(r.checkedAt > nowMs - RADIUS_STALE_MS && r.checkedAt <= nowMs + FUTURE_MS)) return undefined;
  if (!(r.periodEnd > nowMs)) return undefined; // the period already ended: the reading frees nothing (spec: periodEnd in (now, now + 32 d])
  const noEscape = !r.overflow || r.available <= CREDITS_FLOOR_USD; // no pay-as-you-go money either way
  const over = noEscape && (
    r.allowance - r.used <= Math.max(RADIUS_FLOOR_USD, r.allowance * (100 - percent) / 100) ||
    !r.tierModels.includes(modelId)
  );
  return { over, endMs: r.periodEnd };
}

/** Within 10 points / 10 USD of over (the poll's 60 s cadence), mirroring ollamaNear. */
export function radiusNear(r: RadiusFile, percent: number): boolean {
  return r.allowance - r.used <= Math.max(10, r.allowance * (100 - percent + 10) / 100);
}

/** What the guard does with the turn: run, switch provider (once), or wait until an advisory end. */
export type Route = { kind: "run" } | { kind: "switch"; to: string; label: string } | { kind: "wait"; untilMs: number; label: string };

export interface RouteInput {
  provider: string; // the provider of the model pi is about to call
  modelId: string; // the exact model id (twins are matched by it, never cross-model)
  turnIndex: number; // 0 = the first turn of a prompt: only there a switch home happens
  nowMs: number;
  config: QuotaGuard;
  failover: Failover;
  claude?: ClaudeFile;
  ollama?: OllamaFile;
  radius?: RadiusFile;
  home?: string; // the primary the guard moved the session away from (its marker), if any
  primaryTwins: readonly string[]; // the primaries that carry the model id, in PRIMARIES order
  radiusTwin: boolean; // whether the registry has the model id on radius (the caller's check)
}

/**
 * The pure failover decision (spec rules 1-8). A primary over its limit switches to the radius
 * twin when radius has room (rule 1, any turn); otherwise everything waits as today (rule 2).
 * On radius: `return` goes home when home has room (hysteresis: percent - 2) at turn 0 (rule 3);
 * `stay` runs until radius itself is over (rule 4); no `home` (hand-picked) only escapes an
 * exhausted radius, to the first primary twin with room at turn 0 (rule 5). Unknown readings
 * never count as room: no switch TO radius, none HOME (T1); a session already on radius with an
 * unreadable reading keeps running. `off` (rule 8) and a guard off are exactly today, and a
 * radius session is not guarded. Never throws (rule 7's stance: a failure stays put).
 */
export function decideRoute(i: RouteInput): Route {
  try {
    if (!i.config.on) return { kind: "run" }; // the guard off: nothing, exactly today
    const provider = typeof i.provider === "string" ? i.provider : "";
    const percent = i.config.percent;
    const wait = (p: string, at: number): WaitDecision | undefined =>
      decideWait({ provider: p, nowMs: i.nowMs, claude: i.claude, ollama: i.ollama, config: { on: i.config.on, percent: at } });
    const over = wait(provider, percent);
    if (i.failover === "off") {
      // rule 8: today's wait for the primaries; decideWait has no Radius branch, so radius is unguarded
      return over === undefined ? { kind: "run" } : { kind: "wait", untilMs: over.untilMs, label: over.label };
    }
    const radiusO = radiusOver(i.radius, i.modelId, percent, i.nowMs);
    const radiusRoom = radiusO !== undefined && !radiusO.over;
    const known = (p: string): boolean => {
      if (p === "claude-bridge") return i.claude !== undefined;
      if (p === "ollama-cloud") return i.ollama !== undefined && i.ollama.checkedAt > i.nowMs - OLLAMA_STALE_MS && i.ollama.checkedAt <= i.nowMs + FUTURE_MS;
      return false;
    };
    if ((PRIMARIES as readonly string[]).includes(provider)) {
      if (over === undefined) return { kind: "run" };
      if (i.radiusTwin && radiusRoom) {
        // rule 1: the safe direction, at any turnIndex; `return` names the home end, `stay` promises nothing
        return {
          kind: "switch", to: "radius",
          label: i.failover === "stay"
            ? `Switched to Radius (guard ${percent} %)`
            : `Switched to Radius until ${formatUntil(over.untilMs)} (guard ${percent} %)`,
        };
      }
      return { kind: "wait", untilMs: over.untilMs, label: over.label }; // rule 2: today
    }
    if (provider !== "radius") return { kind: "run" }; // an unknown provider: fail open
    const home = typeof i.home === "string" && (PRIMARIES as readonly string[]).includes(i.home) ? i.home : undefined;
    if (home === undefined) {
      // rule 5: a hand-picked session only escapes an EXHAUSTED radius, never returns while radius has room
      if (radiusRoom || radiusO === undefined) return { kind: "run" };
      for (const p of PRIMARIES) { // the fixed PRIMARIES order, whatever order the caller passed
        if (!i.primaryTwins.includes(p) || !known(p)) continue; // unknown never counts as room
        if (wait(p, percent) !== undefined) continue; // over
        if (i.turnIndex !== 0) return { kind: "run" }; // the next prompt's turn 0 switches
        return { kind: "switch", to: p, label: `Back on ${PROVIDERS[p]}` };
      }
      return { kind: "wait", untilMs: radiusO.endMs, label: `Waiting for Radius quota until ${formatUntil(radiusO.endMs)} (guard ${percent} %)` };
    }
    const homeRoom = known(home) && wait(home, radiusO !== undefined && radiusO.over ? percent : percent - 2) === undefined;
    // spec amendment: with radius OVER, home counts as room at the plain percent (a switch back to
    // radius is then impossible, so no flip-flop); while radius has room, the one-way hysteresis percent - 2 binds
    if (i.failover === "return") {
      // rule 3
      if (homeRoom) return i.turnIndex === 0 ? { kind: "switch", to: home, label: `Back on ${PROVIDERS[home]}` } : { kind: "run" };
      if (!known(home)) return { kind: "run" }; // an unknown home: stay on radius
      if (radiusRoom || radiusO === undefined) return { kind: "run" }; // radius has room or is unreadable: keep running
      const homeOver = wait(home, percent);
      const end = homeOver !== undefined ? Math.min(homeOver.untilMs, radiusO.endMs) : radiusO.endMs; // the earlier end; home in the hysteresis gap waits out radius
      return { kind: "wait", untilMs: end, label: `Waiting for ${PROVIDERS[home]} and Radius quota until ${formatUntil(end)} (guard ${percent} %)` };
    }
    // rule 4 (stay)
    if (radiusRoom || radiusO === undefined) return { kind: "run" };
    if (homeRoom) return i.turnIndex === 0 ? { kind: "switch", to: home, label: `Back on ${PROVIDERS[home]}` } : { kind: "run" };
    const homeOver = wait(home, percent);
    const end = homeOver !== undefined ? Math.min(homeOver.untilMs, radiusO.endMs) : radiusO.endMs; // an unknown end counts as never
    return { kind: "wait", untilMs: end, label: `Waiting for ${PROVIDERS[home]} and Radius quota until ${formatUntil(end)} (guard ${percent} %)` };
  } catch {
    return { kind: "run" }; // never throws: a failure stays put and runs
  }
}
