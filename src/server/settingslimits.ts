// Settings budgets (settings put groundwork): ONE limiter shared by settings.order and settings.put.
// Per LOGIN (keyed by the browser fingerprint,
// shared by its connections, not reset by a reconnect) 2 per second and 30 per minute.
// No global budget: one owner, and logins are capped by sessionMax (50), so the worst case
// is bounded. The per-second window is checked FIRST so a refused call consumes nothing
// from the minute budget (the only all-or-nothing possible with take-only budgets).
import { createBudget, type Budget } from "./notify.ts";

export interface SettingsLimiter {
  take(fp: string): boolean;
}

const IDLE_MS = 120_000; // a fingerprint idle for 2 minutes leaves the map (bounded)

export function createSettingsLimiter(o: { now(): number; perSec: number; perMin: number }): SettingsLimiter {
  interface Login { perSec: Budget; perMin: Budget; last: number }
  const logins = new Map<string, Login>();
  return {
    take(fp: string): boolean {
      const t = o.now();
      for (const [k, v] of logins) if (t - v.last > IDLE_MS) logins.delete(k); // prune on access: never unbounded
      let e = logins.get(fp);
      if (e === undefined) {
        e = { perSec: createBudget({ now: o.now, max: o.perSec, windowMs: 1000 }), perMin: createBudget({ now: o.now, max: o.perMin, windowMs: 60_000 }), last: t };
        logins.set(fp, e);
      }
      e.last = t;
      if (!e.perSec.take()) return false; // second refusal: the minute budget is not consumed
      return e.perMin.take();
    },
  };
}
