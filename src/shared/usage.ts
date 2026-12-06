// Usage meters (SPIKE, throwaway): the shared types of the Ollama and Claude usage readings
// and their strict parsers. Everything that comes from the network or a file is parsed here,
// strictly, before it reaches a client.
//
// UNITS (pinned, agreed with the frontend):
// - Claude `updatedAt` and `resetsAt` are epoch SECONDS (the extension writes Date.now()/1000).
// - Ollama `checkedAt` is epoch MILLISECONDS (Date.now()).
// - Ollama `from`/`until` and the legacy `resetsAt` are ISO 8601 strings (as the API returns them).
// - `utilization` is a FRACTION 0..1 (verified 2026-12-05 against the real cache file: a fraction 0..1).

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

export interface Usage {
  ollama: OllamaUsage;
  claude: ClaudeUsage;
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
