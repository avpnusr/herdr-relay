// Prompt budgets (reply box spec): per login-session (keyed by the browser fingerprint,
// so several connections of one login share it and a reconnect does not reset it) and
// one global window. The per-login check is spacing FIRST: a refused spacing call
// consumes nothing from the minute budget; a refused minute call burns only a gap slot
// that would have blocked the next 1.5 s anyway.
import { createBudget, type Budget } from "./notify.ts";

export interface PromptLimiter {
  takeLogin(fp: string): boolean;
  takeGlobal(): boolean;
}

const IDLE_MS = 120_000; // a fingerprint idle for 2 minutes leaves the map (bounded)

export function createPromptLimiter(o: { now(): number; perMin: number; gapMs: number; globalPerMin: number }): PromptLimiter {
  const global = createBudget({ now: o.now, max: o.globalPerMin, windowMs: 60_000 });
  interface Login { perMin: Budget; gap: Budget; last: number }
  const logins = new Map<string, Login>();
  const loginOf = (fp: string): Login => {
    const t = o.now();
    for (const [k, v] of logins) if (t - v.last > IDLE_MS) logins.delete(k); // prune on access: never unbounded
    let e = logins.get(fp);
    if (e === undefined) {
      e = { perMin: createBudget({ now: o.now, max: o.perMin, windowMs: 60_000 }), gap: createBudget({ now: o.now, max: 1, windowMs: o.gapMs }), last: t };
      logins.set(fp, e);
    }
    e.last = t;
    return e;
  };
  return {
    takeLogin(fp: string): boolean {
      const e = loginOf(fp);
      if (!e.gap.take()) return false; // spacing refusal: the minute budget is not consumed
      return e.perMin.take();
    },
    takeGlobal: () => global.take(),
  };
}
