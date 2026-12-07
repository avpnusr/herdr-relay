// The usage alert detector (usage alert spec): one push when a usage window passes 90 % used. A pure reading step (`readingsOf`) plus a small stateful
// detector. Everything that can go wrong (a garbage reading, a throwing listener) stays inside: the usage service and the hub are never affected.
// Memory is in-process: a restart can repeat at most one alert per window still above 90 % (documented).
import type { UsageWindow } from "../shared/push.ts";
import { quietOutcome, type ActivityDraft } from "../shared/activity.ts";
import type { QuietReason } from "../shared/quiet.ts";
import type { Settings } from "../shared/settings.ts";
import type { Usage } from "../shared/usage.ts";
import { createBudget, type Budget } from "./notify.ts";

export const USAGE_ALERT_PCT = 90;
// a reading whose reset is implausibly far ahead of now (hostile cache write) is skipped: it
// would pin the handled map forever and silence the window (security review m2, then review
// item 1: ONE 8-day cap wrongly silenced Ollama credits until the last 8 days of the month)
const D = 24 * 3600_000;
export const RESET_AHEAD_MS: Record<UsageWindow, number> = {
  claude5h: 6 * 3600_000, // the 5-hour window plus margin
  claude7d: 8 * D,
  ollamaSession: 6 * 3600_000, // the legacy session is hours-scale
  ollamaWeek: 8 * D,
  ollamaCredits: 32 * D, // the credits period is monthly
};
export const USAGE_STALE_MS = 6 * 3600_000;
export const USAGE_REARM_MS = 10 * 60_000;
export const USAGE_CAP_PER_HOUR = 3;
const LINE_SPACING_MS = 60_000; // an audit line of one kind at most once a minute

export interface Reading { window: UsageWindow; pct: number; resetsAtMs: number }


const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const pctOf = (x: number): number => Math.round(Math.min(100, Math.max(0, x)));

/** The readings of one Usage value that may alert: fresh, ok, with a window end in the future, an integer percent 0..100. Pure. Skips only what is broken. */
export function readingsOf(u: Usage, nowMs: number): Reading[] {
  const out: Reading[] = [];
  const c = u.claude;
  if (c.state === "ok" && isNum(c.updatedAt) && nowMs - c.updatedAt * 1000 <= USAGE_STALE_MS) {
    for (const [key, window] of [["5h", "claude5h"], ["7d", "claude7d"]] as const) {
      const w = c.windows[key];
      if (!w || !isNum(w.utilization) || !isNum(w.resetsAt)) continue; // no resetsAt: no alert
      const resetsAtMs = w.resetsAt * 1000;
      if (resetsAtMs <= nowMs) continue; // already reset
      if (resetsAtMs > nowMs + RESET_AHEAD_MS[window]) continue; // implausibly far ahead (m2, per-window caps)
      out.push({ window, pct: pctOf(w.utilization * 100), resetsAtMs });
    }
  }
  const o = u.ollama;
  if (o.state === "ok" && isNum(o.checkedAt) && nowMs - o.checkedAt <= USAGE_STALE_MS) {
    const push = (window: UsageWindow, used: number, iso: unknown): void => {
      const resetsAtMs = typeof iso === "string" ? Date.parse(iso) : NaN;
      if (!isNum(used) || !isNum(resetsAtMs) || resetsAtMs <= nowMs) return;
      if (resetsAtMs > nowMs + RESET_AHEAD_MS[window]) return; // implausibly far ahead (m2, per-window caps)
      out.push({ window, pct: pctOf(used), resetsAtMs });
    };
    if (o.plan === "credits") {
      if (isNum(o.allowanceUsd) && o.allowanceUsd > 0 && isNum(o.balanceUsd)) push("ollamaCredits", 100 * (1 - o.balanceUsd / o.allowanceUsd), o.until);
    } else {
      push("ollamaSession", 100 - o.session.remainingPercent, o.session.resetsAt);
      push("ollamaWeek", 100 - o.weekly.remainingPercent, o.weekly.resetsAt);
    }
  }
  return out;
}

export interface UsageAlertsDeps {
  usage: { get(): Usage; onChange(cb: (u: Usage) => void): () => void };
  settings: { get(): Settings; onChange(cb: (s: Settings) => void): () => void };
  deliver(window: UsageWindow, pct: number, seq?: number): void; // called with EXACTLY two args when seq is undefined
  quietReason(): QuietReason | undefined;
  budget: Budget; // the shared global alert budget
  now(): number;
  audit(event: string, fields: Record<string, string | number>): void;
  /** The activity recorder (activity feed spec). OPTIONAL: absent = today's behaviour byte for byte. */
  record?: (d: ActivityDraft) => number | undefined;
}

export function createUsageAlerts(d: UsageAlertsDeps): { close(): void } {
  const handled = new Map<UsageWindow, number>(); // window -> the resetsAt (ms) of the period already handled; at most 5 entries by construction
  const cap = createBudget({ now: d.now, max: USAGE_CAP_PER_HOUR, windowMs: 3600_000 });
  const lastLine = new Map<string, number>();
  const line = (key: string, event: string, fields: Record<string, string | number>): void => {
    const t = d.now();
    if (t - (lastLine.get(key) ?? -Infinity) < LINE_SPACING_MS) return;
    lastLine.set(key, t);
    d.audit(event, fields);
  };
  const dropped = (why: string): void => line(`dropped:${why}`, "push_dropped", { why });
  const failed = (): void => { try { line("failed", "usage_alert_failed", {}); } catch { /* the audit itself must never throw out of a timer */ } };
  // the record dep never breaks an alert: a throwing record is swallowed, a missing one a no-op
  const rec = (x: ActivityDraft): number | undefined => {
    try { return d.record?.(x); } catch { return undefined; }
  };

  const check = (): void => {
    try {
      if (!d.settings.get().usageAlert.on) return; // off: nothing is marked, turning it on runs a check again
      const now = d.now();
      const crossings = readingsOf(d.usage.get(), now).filter((r) => {
        if (r.pct < USAGE_ALERT_PCT) return false;
        const prev = handled.get(r.window);
        return prev === undefined || r.resetsAtMs >= prev + USAGE_REARM_MS; // raw compare: jitter below 10 minutes never re-arms
      });
      for (const r of crossings) handled.set(r.window, r.resetsAtMs); // marked BEFORE any filter: a dropped crossing is not retried
      for (const r of crossings) {
        try {
          const why = d.quietReason();
          if (why !== undefined) {
            rec({ kind: "usage", window: r.window, pct: r.pct, outcome: quietOutcome(why) }); // held back: its own brakes live in the recorder
            dropped(why);
            continue;
          }
          if (!cap.take()) { dropped("usage_cap"); continue; }
          if (!d.budget.take()) { dropped("budget"); continue; }
          const seq = rec({ kind: "usage", window: r.window, pct: r.pct, outcome: "pushed" });
          d.deliver(r.window, r.pct, ...(seq !== undefined ? [seq] : [])); // EXACTLY two args without a seq
        } catch { failed(); }
      }
    } catch { failed(); }
  };

  const offUsage = d.usage.onChange(check);
  const offSettings = d.settings.onChange(check);
  check();
  return { close(): void { offUsage(); offSettings(); } };
}
