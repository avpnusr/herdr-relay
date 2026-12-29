// [lc55] The monthly spend limits: the setting validator, the month arithmetic, the answer the Quota tab
// reads and the small state file the pi extension obeys. Shared by the server, the client and the extension
// (the installer copies THIS file), so it imports nothing from src/server. Nothing here trusts its input:
// every validator returns undefined for anything it does not fully recognise and never throws.
// Mirrors UNPRICED_REPLIES_MAX in shared/usageday.ts (this file is copied alone by the quota-guard installer).
export const UNPRICED_REPLIES_MAX = 1_000_000;

/** The same rule as src/server/ids.ts (a test compares the source text). */
export const SESSION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const isSessionName = (s: unknown): s is string => typeof s === "string" && SESSION_NAME_RE.test(s) && !s.includes("..");

export const LIMIT_MIN = 0.01;
export const LIMIT_MAX = 100_000;
export const SESSIONS_MAX = 200;
export const WARN_FRACTION = 0.8;
export const STATE_STALE_MS = 600_000;
export const STATE_MAX_BYTES = 65_536;
export const MARKER_TYPE = "herdr-session";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (r: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(r).every((k) => keys.includes(k));
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// ---- months (the server's local time zone) ----
const pad = (n: number): string => String(n).padStart(2, "0");
export const monthKey = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
export const monthStart = (t: number): number => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };

// ---- the setting ----
export type Budgets = { readonly sessions: { readonly [name: string]: { readonly limit: number; readonly until?: string } } };
export const DEFAULT_BUDGETS: Budgets = Object.freeze({ sessions: Object.freeze({}) });

/** A future `until` is refused on the wire, but only dropped (the limit stays) when it comes from the file. */
export function validBudgets(v: unknown, nowMs: number, fromFile = false): Budgets | undefined {
  try {
    if (!isRec(v) || !onlyKeys(v, ["sessions"]) || !isRec(v.sessions)) return undefined;
    const names = Object.keys(v.sessions);
    if (names.length > SESSIONS_MAX) return undefined;
    const now = monthKey(nowMs);
    const out: Record<string, { limit: number; until?: string }> = {};
    for (const name of names) {
      const e = v.sessions[name];
      if (!isSessionName(name) || !isRec(e) || !onlyKeys(e, ["limit", "until"])) return undefined;
      const { limit, until } = e;
      if (!fin(limit) || limit < LIMIT_MIN || limit > LIMIT_MAX || Number(limit.toFixed(2)) !== limit) return undefined;
      if (until === undefined) { out[name] = Object.freeze({ limit }); continue; }
      if (typeof until !== "string" || !MONTH_RE.test(until)) return undefined;
      if (until > now) { if (!fromFile) return undefined; out[name] = Object.freeze({ limit }); continue; }
      out[name] = Object.freeze({ limit, until });
    }
    return Object.freeze({ sessions: Object.freeze(out) });
  } catch { return undefined; }
}

// ---- the answer to budget.get ----
export type BudgetRowState = "ok" | "warn" | "paused" | "continued";
const STATES: readonly unknown[] = ["ok", "warn", "paused", "continued"];
export interface BudgetRow { session: string; spent: number; limit?: number; state: BudgetRowState; container?: true }
export interface BudgetAnswer {
  month: string; reading: boolean; partial: boolean; rows: BudgetRow[];
  /** [lc130-b1] Replies this month without a usable price: a limit cannot see them. Optional for old cached answers. */
  unpricedReplies?: number;
}

export function parseBudgetAnswer(raw: unknown): BudgetAnswer | undefined {
  try {
    if (!isRec(raw) || typeof raw.month !== "string" || !MONTH_RE.test(raw.month)) return undefined;
    if (typeof raw.reading !== "boolean" || typeof raw.partial !== "boolean" || !Array.isArray(raw.rows) || raw.rows.length > SESSIONS_MAX) return undefined;
    const hasUnpriced = Object.hasOwn(raw, "unpricedReplies");
    if (hasUnpriced && (typeof raw.unpricedReplies !== "number" || !Number.isSafeInteger(raw.unpricedReplies) || raw.unpricedReplies < 0 || raw.unpricedReplies > UNPRICED_REPLIES_MAX)) return undefined;
    const rows: BudgetRow[] = [];
    for (const r of raw.rows) {
      if (!isRec(r) || !onlyKeys(r, ["session", "spent", "limit", "state", "container"])) return undefined;
      if (!isSessionName(r.session) || !fin(r.spent) || r.spent < 0 || r.spent > 1e9 || !STATES.includes(r.state)) return undefined;
      if (r.limit !== undefined && (!fin(r.limit) || r.limit < LIMIT_MIN || r.limit > LIMIT_MAX)) return undefined;
      if (r.container !== undefined && r.container !== true) return undefined;
      const row: BudgetRow = { session: r.session, spent: r.spent, state: r.state as BudgetRowState };
      if (r.limit !== undefined) row.limit = r.limit;
      if (r.container === true) row.container = true;
      rows.push(row);
    }
    return { month: raw.month, reading: raw.reading, partial: raw.partial, rows, ...(hasUnpriced ? { unpricedReplies: raw.unpricedReplies as number } : {}) };
  } catch { return undefined; }
}

// ---- the state file the extension reads ----
export interface Notified { [name: string]: { month: string; warn: boolean; reached: boolean } }
export interface BudgetStateFile { v: 1; at: number; month: string; paused: string[]; notified: Notified }

export function parseBudgetStateFile(text: string): BudgetStateFile | undefined {
  try {
    if (typeof text !== "string" || new TextEncoder().encode(text).length > STATE_MAX_BYTES) return undefined;
    const j: unknown = JSON.parse(text);
    if (!isRec(j) || !onlyKeys(j, ["v", "at", "month", "paused", "notified"]) || j.v !== 1) return undefined;
    if (typeof j.at !== "number" || !Number.isSafeInteger(j.at) || j.at < 0) return undefined;
    if (typeof j.month !== "string" || !MONTH_RE.test(j.month)) return undefined;
    if (!Array.isArray(j.paused) || j.paused.length > SESSIONS_MAX || !j.paused.every(isSessionName)) return undefined;
    if (!isRec(j.notified)) return undefined;
    const names = Object.keys(j.notified);
    if (names.length > SESSIONS_MAX) return undefined;
    const notified: Notified = {};
    for (const n of names) {
      const e = j.notified[n];
      if (!isSessionName(n) || !isRec(e) || !onlyKeys(e, ["month", "warn", "reached"]) || typeof e.month !== "string" || !MONTH_RE.test(e.month) || typeof e.warn !== "boolean" || typeof e.reached !== "boolean") return undefined;
      notified[n] = { month: e.month, warn: e.warn, reached: e.reached };
    }
    return { v: 1, at: j.at, month: j.month, paused: [...(j.paused as string[])], notified };
  } catch { return undefined; }
}
export const serializeBudgetStateFile = (s: BudgetStateFile): string => JSON.stringify({ v: 1, at: s.at, month: s.month, paused: s.paused, notified: s.notified });

// ---- [lc105] this month's spend floor (server only: the extension never reads it) ----
export const SPENT_MAX = 1e9;
export const FLOOR_NAMES_MAX = 1000;
export const FLOOR_MAX_BYTES = 131_072; // 1000 names of 64 characters fit
export interface SpendFloor { month: string; spend: Map<string, number> }

export function parseSpendFloor(text: string): SpendFloor | undefined {
  try {
    if (typeof text !== "string" || new TextEncoder().encode(text).length > FLOOR_MAX_BYTES) return undefined;
    const j: unknown = JSON.parse(text);
    if (!isRec(j) || !onlyKeys(j, ["v", "month", "spend"]) || j.v !== 1) return undefined;
    if (typeof j.month !== "string" || !MONTH_RE.test(j.month) || !isRec(j.spend)) return undefined;
    const entries = Object.entries(j.spend);
    if (entries.length > FLOOR_NAMES_MAX) return undefined;
    const spend = new Map<string, number>();
    for (const [n, v] of entries) {
      if (!isSessionName(n) || !fin(v) || v < 0 || v > SPENT_MAX) return undefined;
      spend.set(n, v);
    }
    return { month: j.month, spend };
  } catch { return undefined; }
}
export const serializeSpendFloor = (f: SpendFloor): string => JSON.stringify({ v: 1, month: f.month, spend: Object.fromEntries(f.spend) });
