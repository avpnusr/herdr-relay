// Usage meters (SPIKE, throwaway): the shared types of the Ollama and Claude usage readings
// and their strict parsers. Everything that comes from the network or a file is parsed here,
// strictly, before it reaches a client.
//
// UNITS (pinned, agreed with the frontend):
// - Claude `updatedAt` and `resetsAt` are epoch SECONDS (the extension writes Date.now()/1000).
// - Ollama `checkedAt` is epoch MILLISECONDS (Date.now()).
// - Ollama `from`/`until` and the legacy `resetsAt` are ISO 8601 strings (as the API returns them).
// - `utilization` is a FRACTION 0..1 (verified 2026-12-05 against the real cache file: a fraction 0..1).

import { CAP_MS, WINDOW_MS } from "./quotaguard.ts";

export type OllamaUsage =
  | { state: "unconfigured" | "unauthorized" | "rate_limited" | "unavailable"; checkedAt?: number }
  | { state: "ok"; plan: "credits"; checkedAt: number; balanceUsd: number; allowanceUsd: number; purchasedUsd: number; from: string; until: string }
  | { state: "ok"; plan: "legacy"; checkedAt: number; purchasedUsd: number; session: { remainingPercent: number; resetsAt: string }; weekly: { remainingPercent: number; resetsAt: string } };

export interface ClaudeWindow {
  utilization: number; // 0..1
  resetsAt?: number; // epoch seconds
  readAt?: number; // epoch seconds: when this window's reading was taken (merge freshness, T3/T1b)
}

/** The shape of `claude-usage.json` (the guard's and the exporter's file format). */
export interface ClaudeFile {
  updatedAt: number; // epoch seconds
  status?: string;
  overageStatus?: string;
  statusResetsAt?: number; // epoch seconds
  windows: { "5h"?: ClaudeWindow; "7d"?: ClaudeWindow };
}

export type ClaudeUsage =
  | { state: "unconfigured" }
  | { state: "ok" | "stale" } & ClaudeFile;

/** The non-secret state of the server's Claude usage poller (why the numbers may be old). */
export type ClaudePollState = "ok" | "no_credentials" | "token_expired" | "unauthorized" | "rate_limited" | "unavailable";

/** The shape of a Radius reading as the usage payload carries it (no tierModels: the payload is for display, the guard reads the file). */
export type RadiusUsage = { state: "unconfigured" } | { state: "ok" | "stale"; checkedAt: number; periodEnd: number; allowance: number; used: number; overflow: boolean; available: number };

/** [lc68] one subscription window; seconds = its length (identifies it, never the slot), epoch MILLISECONDS for resetsAt */
export type OpenAiWindow = { seconds: number; usedPercent: number /* 0..100, clamped */; resetsAt: number /* epoch ms */ };
/** [lc68] the reading as the usage payload carries it; `limitReached` only when the API said limit_reached or allowed:false */
export type OpenAiUsage =
  | { state: "unconfigured" }
  | { state: "ok" | "stale"; checkedAt: number /* epoch ms */; windows: readonly OpenAiWindow[]; limitReached?: true; plan?: string };
/** [lc68] the non-secret state of the OpenAI poller (the ClaudePollState words) */
export type OpenAiPollState = "ok" | "no_credentials" | "token_expired" | "unauthorized" | "rate_limited" | "unavailable";
/** [lc68] a reading is "stale" when older than this; ONE named constant for server and client */
export const OPENAI_STALE_MS = 15 * 60_000; // three poll periods

export interface Usage {
  ollama: OllamaUsage;
  claude: ClaudeUsage;
  /** [lc42] the Radius plan-credit reading. NOT absent when no `radiusKeyFile` is configured:
   *  main.ts always wires the usage file, and the service sends `{ state: "unconfigured" }` until a
   *  reading exists; `radiusPoll === undefined` is what tells the web the poll is off. The optional
   *  key only keeps an older client compiling. */
  radius?: RadiusUsage;
  /** present when the Claude poll is on; `checkedAt` is epoch MILLISECONDS, like the Ollama one */
  claudePoll?: { state: ClaudePollState; checkedAt: number };
  /** [lc42] present when the Radius poll is on; `checkedAt` is epoch MILLISECONDS */
  radiusPoll?: { state: RadiusPollState; checkedAt: number };
  /** [lc68] ABSENT while openaiAuthFile is unset; { state:"unconfigured" } until the first reading */
  openai?: OpenAiUsage;
  /** [lc68] like radiusPoll: present once the poller reported; `checkedAt` is epoch MILLISECONDS */
  openaiPoll?: { state: OpenAiPollState; checkedAt: number };
}

// --- strict parsing helpers ---------------------------------------------------------------------

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ISO_RE = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/; // strict: a bare date or a space separator is not an Ollama date
const isIso = (v: unknown): v is string => isStr(v) && v.length >= 10 && v.length <= 64 && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));

/**
 * The strict parse of GET /api/balance's body (both plan shapes). Returns undefined on
 * anything unexpected: wrong types, non-finite numbers, garbage dates, extra nesting.
 * The body is untrusted network input; nothing is thrown.
 */
export function parseOllamaBalance(raw: unknown): { plan: "credits"; balanceUsd: number; allowanceUsd: number; purchasedUsd: number; from: string; until: string }
  | { plan: "legacy"; purchasedUsd: number; session: { remainingPercent: number; resetsAt: string }; weekly: { remainingPercent: number; resetsAt: string } }
  | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const purchasedUsd = (() => {
    const p = r.purchased;
    if (p === undefined) return 0; // no purchased block is fine
    if (typeof p !== "object" || p === null) return undefined;
    const b = (p as Record<string, unknown>).balance_usd;
    return isNum(b) ? b : undefined;
  })();
  if (purchasedUsd === undefined) return undefined;

  const inc = r.included;
  if (typeof inc !== "object" || inc === null) return undefined;
  const i = inc as Record<string, unknown>;

  if (isNum(i.balance_usd) && isNum(i.allowance_usd) && isIso(i.from) && isIso(i.until)) {
    return { plan: "credits", balanceUsd: i.balance_usd, allowanceUsd: i.allowance_usd, purchasedUsd, from: i.from, until: i.until };
  }
  const pct = (v: unknown): number | undefined => (isNum(v) && v >= 0 && v <= 100 ? v : undefined);
  const win = (v: unknown): { remainingPercent: number; resetsAt: string } | undefined => {
    if (typeof v !== "object" || v === null) return undefined;
    const w = v as Record<string, unknown>;
    const remaining = pct(w.remaining_percent);
    if (remaining === undefined || !isIso(w.resets_at)) return undefined;
    return { remainingPercent: remaining, resetsAt: w.resets_at };
  };
  const session = win(i.session);
  const weekly = win(i.weekly);
  if (session === undefined || weekly === undefined) return undefined;
  return { plan: "legacy", purchasedUsd, session, weekly };
}

/**
 * The strict parse of the OAuth usage endpoint's answer. Both windows absent (or a wrong raw
 * shape) = undefined, a failed poll; nothing is thrown, hostile input included. Per window:
 * `utilization_precise` (finite) wins over `utilization` (finite), a percent -> a fraction
 * clamped to 0..1, else the window is absent. A null or absent `resets_at` keeps the window
 * without `resetsAt`; a PRESENT `resets_at` is kept only as a strict ISO string that lies in
 * (now, now + cap of that window] -- a stale pre-reset answer never looks fresh. The windows
 * carry no `readAt`; the writer adds it.
 */
export function parseClaudeOauthUsage(raw: unknown, nowMs: number): { windows: ClaudeWindows } | undefined {
  try {
    if (typeof raw !== "object" || raw === null) return undefined;
    const r = raw as Record<string, unknown>;
    const win = (src: unknown, capMs: number): ClaudeWindow | undefined => {
      if (typeof src !== "object" || src === null) return undefined;
      const w = src as Record<string, unknown>;
      const percent = isNum(w.utilization_precise) ? w.utilization_precise : isNum(w.utilization) ? w.utilization : undefined;
      if (percent === undefined) return undefined;
      const utilization = Math.min(1, Math.max(0, percent / 100));
      if (w.resets_at === undefined || w.resets_at === null) return { utilization };
      if (!isIso(w.resets_at)) return undefined;
      const ms = Date.parse(w.resets_at);
      if (!(ms > nowMs && ms <= nowMs + capMs)) return undefined;
      return { utilization, resetsAt: Math.floor(ms / 1000) };
    };
    const five = win(r.five_hour, CAP_MS["5h"]);
    const seven = win(r.seven_day, CAP_MS["7d"]);
    if (five === undefined && seven === undefined) return undefined;
    return { windows: { ...(five !== undefined ? { "5h": five } : {}), ...(seven !== undefined ? { "7d": seven } : {}) } };
  } catch {
    return undefined; // hostile input (e.g. a throwing getter): a failed poll, never a throw
  }
}

/**
 * The strict parse of the Claude usage cache file the pi extension writes. Returns undefined
 * on wrong shapes; `windows` entries with a non-finite utilization are dropped, not fatal.
 * `updatedAt` is epoch seconds. `overageStatus` (a `[a-z_]{1,32}` token) and `statusResetsAt`
 * (finite > 0, epoch s) are kept only when valid; a bad one is dropped, not fatal.
 */
export function parseClaudeUsage(raw: unknown): ClaudeFile | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (!isNum(r.updatedAt) || r.updatedAt <= 0) return undefined;
  if (r.status !== undefined && !isStr(r.status)) return undefined;
  const statusOk = isStr(r.status) && /^[a-z_]{1,32}$/.test(r.status); // anything else is dropped, not fatal
  const overageOk = isStr(r.overageStatus) && /^[a-z_]{1,32}$/.test(r.overageStatus); // same rule as status
  const resetsAtOk = isNum(r.statusResetsAt) && r.statusResetsAt > 0;
  if (typeof r.windows !== "object" || r.windows === null) return undefined;
  const out: { "5h"?: ClaudeWindow; "7d"?: ClaudeWindow } = {};
  const ws = r.windows as Record<string, unknown>;
  for (const k of ["5h", "7d"] as const) {
    const w = ws[k];
    if (w === undefined) continue;
    if (typeof w !== "object" || w === null) return undefined;
    const win = w as Record<string, unknown>;
    if (!isNum(win.utilization) || win.utilization < 0) return undefined;
    if (win.resetsAt !== undefined && (!isNum(win.resetsAt) || win.resetsAt <= 0)) return undefined;
    const readAtOk = win.readAt === undefined || (isNum(win.readAt) && win.readAt > 0); // a bad readAt is dropped, not the window
    out[k] = { utilization: win.utilization, ...(win.resetsAt !== undefined ? { resetsAt: win.resetsAt } : {}), ...(readAtOk && win.readAt !== undefined ? { readAt: win.readAt as number } : {}) };
  }
  return {
    updatedAt: r.updatedAt,
    ...(statusOk ? { status: r.status as string } : {}),
    ...(overageOk ? { overageStatus: r.overageStatus as string } : {}),
    ...(resetsAtOk ? { statusResetsAt: r.statusResetsAt as number } : {}),
    windows: out,
  };
}

/** The windows block of a `ClaudeFile` (both windows are optional). */
export type ClaudeWindows = ClaudeFile["windows"];

/** per window: how far ahead a reset may plausibly be and the window's length, seconds: the guard's own numbers (one source) */
const CAP_S = { "5h": CAP_MS["5h"] / 1000, "7d": CAP_MS["7d"] / 1000 } as const;
const LENGTH_S = { "5h": WINDOW_MS["5h"] / 1000, "7d": WINDOW_MS["7d"] / 1000 } as const;
/** a reading dated further ahead than this is planted or from a broken clock (the guard rejects it the same way) */
const FUTURE_S = 300;

/**
 * The windows to write: the fresh reading's windows (readAt = now), plus every window the reading lacks
 * from the current file, kept only while its reset is in (now, now + cap] and its reading belongs to that
 * window (resetsAt - windowLength <= readAt <= now + 5 min). A kept window keeps its own readAt (the
 * file's updatedAt when it had none). Shared by the pi extension and the server's Claude usage poller.
 */
export function mergeWindows(prev: ClaudeFile | undefined, next: { windows: ClaudeWindows } | undefined, nowS: number): ClaudeWindows {
  const out: ClaudeWindows = {};
  for (const k of ["5h", "7d"] as const) {
    const fresh = next?.windows[k];
    if (fresh !== undefined) {
      out[k] = { ...fresh, readAt: nowS };
      continue;
    }
    const old = prev?.windows[k];
    if (old === undefined || old.resetsAt === undefined) continue;
    if (!(old.resetsAt > nowS && old.resetsAt <= nowS + CAP_S[k])) continue;
    const readAt = old.readAt ?? prev!.updatedAt;
    if (!(readAt >= old.resetsAt - LENGTH_S[k] && readAt <= nowS + FUTURE_S)) continue; // belongs to the window, and is not from the future
    out[k] = { utilization: old.utilization, resetsAt: old.resetsAt, readAt };
  }
  return out;
}

/** The shape of `ollama-usage.json`, the file the web server writes for the guard. */
export type OllamaFile =
  | { v: 1; checkedAt: number; plan: "credits"; credits: { balanceUsd: number; allowanceUsd: number; purchasedUsd: number; until: string } }
  | { v: 1; checkedAt: number; plan: "legacy"; legacy: { purchasedUsd: number; session: { remainingPercent: number; resetsAt: string }; weekly: { remainingPercent: number; resetsAt: string } } };

/**
 * The strict parse of `ollama-usage.json`. `v` must be 1, `checkedAt` (epoch ms) finite > 0,
 * the plan must match its block, numbers finite, `remainingPercent` 0..100, dates strict ISO.
 * Extra keys are ignored (the writer may add fields later). Nothing is thrown.
 */
export function parseOllamaUsageFile(raw: unknown): OllamaFile | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return undefined;
  if (!isNum(r.checkedAt) || r.checkedAt <= 0) return undefined;
  if (r.plan === "credits") {
    if (typeof r.credits !== "object" || r.credits === null) return undefined;
    const c = r.credits as Record<string, unknown>;
    if (!isNum(c.balanceUsd) || !isNum(c.allowanceUsd) || !isNum(c.purchasedUsd) || !isIso(c.until)) return undefined;
    return { v: 1, checkedAt: r.checkedAt, plan: "credits", credits: { balanceUsd: c.balanceUsd, allowanceUsd: c.allowanceUsd, purchasedUsd: c.purchasedUsd, until: c.until } };
  }
  if (r.plan === "legacy") {
    if (typeof r.legacy !== "object" || r.legacy === null) return undefined;
    const l = r.legacy as Record<string, unknown>;
    if (!isNum(l.purchasedUsd)) return undefined;
    const win = (v: unknown): { remainingPercent: number; resetsAt: string } | undefined => {
      if (typeof v !== "object" || v === null) return undefined;
      const w = v as Record<string, unknown>;
      if (!isNum(w.remainingPercent) || w.remainingPercent < 0 || w.remainingPercent > 100) return undefined;
      if (!isIso(w.resetsAt)) return undefined;
      return { remainingPercent: w.remainingPercent, resetsAt: w.resetsAt };
    };
    const session = win(l.session);
    const weekly = win(l.weekly);
    if (session === undefined || weekly === undefined) return undefined;
    return { v: 1, checkedAt: r.checkedAt, plan: "legacy", legacy: { purchasedUsd: l.purchasedUsd, session, weekly } };
  }
  return undefined;
}

/** The file form of an `ok` reading: only the documented fields, no `from`, no key, no headers. */
export function toOllamaFile(u: OllamaUsage): OllamaFile | undefined {
  if (u.state !== "ok") return undefined;
  if (u.plan === "credits") {
    return { v: 1, checkedAt: u.checkedAt, plan: "credits", credits: { balanceUsd: u.balanceUsd, allowanceUsd: u.allowanceUsd, purchasedUsd: u.purchasedUsd, until: u.until } };
  }
  return {
    v: 1, checkedAt: u.checkedAt, plan: "legacy",
    legacy: {
      purchasedUsd: u.purchasedUsd,
      session: { remainingPercent: u.session.remainingPercent, resetsAt: u.session.resetsAt },
      weekly: { remainingPercent: u.weekly.remainingPercent, resetsAt: u.weekly.resetsAt },
    },
  };
}

// --- radius (lc42 T1): the plan-credit reading and `radius-usage.json` ----------------------------
// Units: `checkedAt`/`periodEnd` are epoch MILLISECONDS; `allowance`/`used`/`available` are USD.
// The three API bodies and the file are untrusted input: anything unexpected is refused, nothing thrown.

/** The shape of a parsed Radius reading and of `radius-usage.json` (the writer writes exactly these fields). */
export interface RadiusFile {
  checkedAt: number; // epoch ms, when the reading was taken
  periodEnd: number; // epoch ms, the seat's membership.current_period_end
  allowance: number; // USD, the seat's monthly plan credit
  used: number; // USD
  overflow: boolean; // plan_overflow_enabled
  available: number; // USD, the pay-as-you-go balance
  tierModels: readonly string[]; // the model ids the seat's tier covers
}

/** The non-secret state of the server's Radius usage poller. */
export type RadiusPollState = "ok" | "no_key" | "unauthorized" | "rate_limited" | "unavailable";

/** how far ahead a period end may plausibly lie (the guard's credits cap: one source) */
const RADIUS_PERIOD_CAP_MS = CAP_MS.credits;
/** the seat tier's model list is capped (the file limit is 8 KiB) */
const RADIUS_TIER_MODELS_MAX = 64;
/** [lc42 fix] a tier model id is capped and must be printable ASCII without whitespace */
const RADIUS_TIER_MODEL_ID_MAX = 128;
const RADIUS_MODEL_ID_RE = /^[!-~]+$/;
/** the file is refused whole when its JSON is bigger than this */
const RADIUS_FILE_MAX_BYTES = 8 * 1024;

/** an object from JSON: never an array, never an own `__proto__` key (JSON.parse makes those own keys) */
export const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !Object.hasOwn(v, "__proto__");

/**
 * The strict parse of the three Radius billing bodies (`GET /v1/context`,
 * `.../billing/membership`, `.../billing/balance`). The seat is the one whose `principal_id`
 * equals the context `actor.principal_id` (exactly one, else unusable); its `tier` links into
 * `tiers[].id` for the covered model ids. `allowance` finite > 0, `used`/`available` finite
 * >= 0, `periodEnd` in `(now, now + 32 d]`, the tier model list <= 64 entries. Returns
 * undefined on anything unexpected; nothing is thrown, hostile input included.
 */
export function parseRadiusReading(i: { context: unknown; membership: unknown; balance: unknown }, nowMs: number): RadiusFile | undefined {
  try {
    if (!isPlainObj(i?.context) || !isPlainObj((i.context as Record<string, unknown>).actor)) return undefined;
    const principal = ((i.context as Record<string, unknown>).actor as Record<string, unknown>).principal_id;
    if (!isStr(principal) || principal.length < 1 || principal.length > 256) return undefined;
    if (!isPlainObj(i.membership)) return undefined;
    const m = i.membership as Record<string, unknown>;
    if (typeof m.plan_overflow_enabled !== "boolean") return undefined;
    if (!isPlainObj(m.membership)) return undefined;
    const mm = m.membership as Record<string, unknown>;
    if (mm.status !== "active") return undefined; // only an active membership is billed
    if (m.currency !== "USD") return undefined; // the reading's money is dollars or nothing
    if (!isIso(mm.current_period_end)) return undefined;
    const periodEnd = Date.parse(mm.current_period_end as string);
    if (!(periodEnd > nowMs) || !(periodEnd <= nowMs + RADIUS_PERIOD_CAP_MS)) return undefined;
    if (!Array.isArray(m.tiers)) return undefined;
    const tiers = new Map<string, readonly string[]>();
    for (const t of m.tiers) {
      if (!isPlainObj(t) || !isStr(t.id) || !Array.isArray((t as Record<string, unknown>).model_ids)) return undefined;
      const models: string[] = [];
      for (const id of (t as Record<string, unknown>).model_ids as unknown[]) {
        // [lc42 fix] a hostile id is unusable, never a reading: 1..128 printable chars
        if (!isStr(id) || id.length < 1 || id.length > RADIUS_TIER_MODEL_ID_MAX || !RADIUS_MODEL_ID_RE.test(id)) return undefined;
        models.push(id);
      }
      if (models.length > RADIUS_TIER_MODELS_MAX) return undefined;
      if (tiers.has(t.id)) return undefined; // a duplicate tier id is not a shape we know
      tiers.set(t.id, Object.freeze(models));
    }
    if (!Array.isArray(m.seats)) return undefined;
    const seat = (m.seats as unknown[]).filter((x) => isPlainObj(x) && (x as Record<string, unknown>).principal_id === principal);
    if (seat.length !== 1 || !isPlainObj(seat[0])) return undefined; // no seat or two seats: unusable
    const st = seat[0] as Record<string, unknown>;
    if (!isStr(st.tier) || !tiers.has(st.tier)) return undefined; // the seat's tier must link into tiers
    if (!isNum(st.allowance) || !(st.allowance > 0)) return undefined;
    if (!isNum(st.used) || st.used < 0) return undefined;
    if (!isPlainObj(i.balance)) return undefined;
    const bal = i.balance as Record<string, unknown>;
    if (bal.currency !== "USD") return undefined;
    const b = bal.balance;
    if (!isPlainObj(b)) return undefined;
    const available = (b as Record<string, unknown>).available;
    if (!isNum(available) || available < 0) return undefined;
    const out: RadiusFile = {
      checkedAt: nowMs, periodEnd,
      allowance: st.allowance, used: st.used,
      overflow: m.plan_overflow_enabled as boolean,
      available,
      tierModels: tiers.get(st.tier as string)!,
    };
    // [lc42 fix] a reading whose file form would not fit the 8 KiB file cap is unusable: the
    // writer could never persist it (its own size pre-check would refuse the write forever).
    // [lc42 branch fix] the writer appends "\n": the file is length+1 bytes, and the readers
    // refuse > 8 KiB - so the bound is length+1, not length.
    if (JSON.stringify(out).length + 1 > RADIUS_FILE_MAX_BYTES) return undefined;
    return out;
  } catch {
    return undefined; // hostile input (a throwing getter): unusable, never a throw
  }
}

/**
 * The strict parse of `radius-usage.json`. Exactly the reading's own fields, validated:
 * `checkedAt` finite > 0, `periodEnd` in `(checkedAt, checkedAt + 32 d]` (a period cannot end
 * before its reading), `allowance` finite > 0, `used`/`available` finite >= 0, `overflow` a
 * boolean, `tierModels` <= 64 strings, the whole JSON <= 8 KiB. Extra keys are ignored (the
 * writer may add fields later); nothing is thrown.
 */
export function parseRadiusUsageFile(raw: unknown): RadiusFile | undefined {
  try {
    if (!isPlainObj(raw)) return undefined;
    const r = raw as Record<string, unknown>;
    if (!isNum(r.checkedAt) || !(r.checkedAt > 0)) return undefined;
    if (!isNum(r.periodEnd) || !(r.periodEnd > r.checkedAt) || !(r.periodEnd <= r.checkedAt + RADIUS_PERIOD_CAP_MS)) return undefined;
    if (!isNum(r.allowance) || !(r.allowance > 0)) return undefined;
    if (!isNum(r.used) || r.used < 0) return undefined;
    if (typeof r.overflow !== "boolean") return undefined;
    if (!isNum(r.available) || r.available < 0) return undefined;
    if (!Array.isArray(r.tierModels)) return undefined;
    const tierModels: string[] = [];
    for (const id of r.tierModels as unknown[]) {
      if (!isStr(id)) return undefined;
      tierModels.push(id);
    }
    if (tierModels.length > RADIUS_TIER_MODELS_MAX) return undefined;
    if (JSON.stringify(raw).length > RADIUS_FILE_MAX_BYTES) return undefined; // not our 8 KiB file
    return { checkedAt: r.checkedAt, periodEnd: r.periodEnd, allowance: r.allowance, used: r.used, overflow: r.overflow, available: r.available, tierModels: Object.freeze(tierModels) };
  } catch {
    return undefined; // hostile input (a throwing getter, a circular object): never a throw
  }
}
