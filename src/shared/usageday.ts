// [lc50 T1] the "Today by session" snapshot: strict parse like diag.ts. Unknown keys are
// NEVER copied (only session names and dollar amounts may leave the server); a bad shape
// refuses the whole object. The server-internal DirSpend lives here so T2 and T3 can
// share one file boundary without a server-module import.
export interface DayRow { names: string[]; usd: number } // names: 1..8 session names, sorted
export interface DayUsage {
  totalUsd: number; rows: DayRow[]; otherUsd: number; partial: boolean;
  /** [lc130-b1] Replies today without a usable price (missing or 0): counted, never $0 spend. Optional for old cached answers. */
  unpricedReplies?: number;
}

export interface DirSpend { cwd: string; usd: number } // server-internal, sent nowhere raw

// [lc50 T4c] the shared limits: the validator and the mapper MUST agree on them
export const DAY_MONEY_MAX = 1_000_000;
export const DAY_NAMES_MAX = 8;
export const DAY_NAME_MAX = 128;
export const DAY_ROWS_MAX = 64;
export const UNPRICED_REPLIES_MAX = 1_000_000; // replies without a usable price, bounded like the other caps

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= DAY_MONEY_MAX;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sorted = (names: string[]): boolean => {
  for (let i = 1; i < names.length; i++) {
    if (names[i - 1]! > names[i]!) return false;
  }
  return true;
};

export function parseDayUsage(raw: unknown): DayUsage | undefined {
  if (!obj(raw)) return undefined;
  const m = raw;
  if (!num(m.totalUsd) || !num(m.otherUsd)) return undefined;
  if (typeof m.partial !== "boolean") return undefined;
  const hasUnpriced = Object.hasOwn(m, "unpricedReplies");
  if (hasUnpriced && (typeof m.unpricedReplies !== "number" || !Number.isSafeInteger(m.unpricedReplies) || m.unpricedReplies < 0 || m.unpricedReplies > UNPRICED_REPLIES_MAX)) return undefined;
  if (!Array.isArray(m.rows) || m.rows.length > DAY_ROWS_MAX) return undefined;
  const rows: DayRow[] = [];
  for (const r of m.rows) {
    if (!obj(r)) return undefined;
    if (!num(r.usd) || !Array.isArray(r.names) || r.names.length === 0 || r.names.length > DAY_NAMES_MAX) return undefined;
    const names: string[] = [];
    for (const n of r.names) {
      if (typeof n !== "string" || n.length === 0 || n.length > DAY_NAME_MAX) return undefined;
      names.push(n);
    }
    if (!sorted(names)) return undefined; // the shape promises sorted names: keep it strict
    rows.push({ names, usd: r.usd });
  }
  return { totalUsd: m.totalUsd, rows, otherUsd: m.otherUsd, partial: m.partial, ...(hasUnpriced ? { unpricedReplies: m.unpricedReplies as number } : {}) };
}
