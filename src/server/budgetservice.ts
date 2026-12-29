// [lc55 T3] the budget service: one evaluation at a time joins the monthly scanner (T1),
// the pure evaluator (T2) and the settings, writes the state file the pi extension obeys,
// delivers the pushes under quiet/cap/budget gates and answers get() for the Quota tab.
import { join } from "node:path";
import {
  monthKey, STATE_MAX_BYTES, parseBudgetStateFile, serializeBudgetStateFile, WARN_FRACTION,
  FLOOR_MAX_BYTES, FLOOR_NAMES_MAX, SPENT_MAX, isSessionName, parseSpendFloor, serializeSpendFloor,
  type Budgets, type BudgetAnswer, type BudgetRow, type BudgetRowState, type Notified,
} from "../shared/budgets.ts";
import type { MonthResult } from "./usagemonth.ts";
import { decide, type BudgetEvent, type Decision } from "./budgets.ts";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";
import { createBudget } from "./notify.ts";

export const WARM_IDLE_MS = 60_000;
export const WARM_READING_MS = 5_100;
export const WRITE_EVERY_MS = 30_000; // `at` is the heartbeat; far below the extension's 600 s staleness
export const BUDGET_CAP_PER_HOUR = 6;
export const RETRY_MS = 15 * 60_000; // a failed delivery waits this long: a dead device must not drain the shared push budget
export { SPENT_MAX }; // the answer parser refuses more, so a hostile total cannot blank the tab
export const STATE_FILE = "budget-state.json";
export const FLOOR_FILE = "spend-floor.json";

export interface BudgetServiceDeps {
  scanner: { scan(): Promise<MonthResult> };
  settings: { get(): { budgets: Budgets }; onChange(fn: () => void): () => void };
  stateDir: string;
  sessions: () => { name: string; container: boolean }[];
  quietReason: () => unknown | undefined;
  pushAvailable: () => boolean;
  budget: { take(): boolean };
  deliver: (e: BudgetEvent) => Promise<boolean> | boolean;
  audit: (event: string, fields: Record<string, string | number>) => void;
  now?: () => number;
}

export function createBudgetService(d: BudgetServiceDeps): { get(): Promise<BudgetAnswer>; warm(idleMs?: number, readingMs?: number): () => void; close(): void; pausedSessions(): Set<string> | undefined } {
  const now = d.now ?? Date.now;
  const hourlyCap = createBudget({ now, max: BUDGET_CAP_PER_HOUR, windowMs: 3_600_000 });

  let chain: Promise<unknown> = Promise.resolve(); // ONE evaluation at a time
  let lastSnap: MonthResult | undefined;
  let lastBudgets: Budgets = { sessions: {} };
  let lastDecision: Decision = { paused: [], states: new Map(), events: [] };
  let lastMonth: string | undefined;
  let prevPaused = new Set<string>();
  let limits = new Map<string, number>(); // the previous limits, for the loosening
  let notified: Notified = {};
  const lastTry = new Map<string, number>(); // `${kind}:${session}` -> when a delivery last failed
  let queued: Promise<boolean> | undefined; // the one evaluation waiting behind the running one: asks join it
  let started = false; // the state file is read once, at the first evaluation
  let lastWrite: { sig: string; at: number } | undefined;
  let writeFailed = false;
  // [lc105] this month's highest spend per session: a restart or a deleted session file never lowers it
  let floor = new Map<string, number>();
  let floorMonth: string | undefined;
  let floorDirty = false;
  let floorFailed = false;
  let lastSpend: ReadonlyMap<string, number> = new Map(); // scan and floor, the higher of both
  const stops = new Set<() => void>();

  const readOwn = (name: string, max: number) => readPrivateFile(join(d.stateDir, name), max, { requireUid: process.getuid?.(), requireMode: 0o600 });

  const raiseFloor = (snap: MonthResult): Map<string, number> => {
    if (floorMonth !== snap.month) {
      floor = new Map();
      floorMonth = snap.month;
      floorDirty = true;
    }
    const spend = new Map(snap.spend);
    for (const [name, v] of spend) {
      const usd = Math.min(v, SPENT_MAX);
      if (isSessionName(name) && Number.isFinite(v) && usd > (floor.get(name) ?? 0)) { floor.set(name, usd); floorDirty = true; }
    }
    for (const [name, usd] of floor) if (!((spend.get(name) ?? 0) >= usd)) spend.set(name, usd); // a NaN scan never wins
    return spend;
  };

  const writeFloor = (limited: Budgets["sessions"]): void => {
    if (!floorDirty || floorMonth === undefined) return;
    try {
      let kept = floor;
      if (kept.size > FLOOR_NAMES_MAX) { // over the parser's cap: limited sessions first, then the largest
        const rank = ([n]: [string, number]): number => (Object.hasOwn(limited, n) ? 0 : 1);
        kept = new Map([...floor].sort((a, b) => rank(a) - rank(b) || b[1] - a[1]).slice(0, FLOOR_NAMES_MAX));
        floor = kept; // the memory is bounded like the file
      }
      writePrivateFile(d.stateDir, FLOOR_FILE, serializeSpendFloor({ month: floorMonth, spend: kept }));
      floorDirty = false;
      floorFailed = false;
    } catch {
      if (!floorFailed) {
        floorFailed = true;
        try { d.audit("budget_floor_failed", {}); } catch { /* an audit must not break the service */ }
      }
    }
  };

  const canon = (n: Notified): string =>
    Object.keys(n).sort().map((k) => `${k}:${n[k].month}:${n[k].warn ? 1 : 0}:${n[k].reached ? 1 : 0}`).join("|");

  const writeState = (month: string, forced: boolean): void => {
    const paused = [...prevPaused].sort();
    const pruned: Notified = {}; // only the current month is persisted
    for (const [k, e] of Object.entries(notified)) if (e.month === month && Object.hasOwn(lastBudgets.sessions, k)) pruned[k] = e; // a name without a limit is not persisted (the file stays under its 200-name cap)
    const sig = `${month}|${paused.join(",")}|${canon(pruned)}`;
    const due = lastWrite === undefined || forced || sig !== lastWrite.sig || now() - lastWrite.at >= WRITE_EVERY_MS;
    if (!due) return;
    try {
      writePrivateFile(d.stateDir, STATE_FILE, serializeBudgetStateFile({ v: 1, at: now(), month, paused, notified: pruned }));
      lastWrite = { sig, at: now() };
      writeFailed = false;
    } catch {
      if (!writeFailed) {
        writeFailed = true;
        try { d.audit("budget_state_failed", {}); } catch { /* an audit must not break the service */ }
      }
    }
  };

  const runEvaluation = async (snap: MonthResult): Promise<boolean> => {
    try {
      const month = snap.month;
      const complete = !snap.partial && !snap.reading;
      if (!started) {
        started = true;
        // seed the carried state from the file, but only for the CURRENT month (a restart
        // during a cold read keeps the old pause; last month's notifications are gone)
        const r = readOwn(STATE_FILE, STATE_MAX_BYTES);
        const s = r.ok ? parseBudgetStateFile(r.text) : undefined;
        if (s !== undefined && s.month === month) {
          prevPaused = new Set(s.paused);
          notified = { ...s.notified };
        }
        const f = readOwn(FLOOR_FILE, FLOOR_MAX_BYTES);
        const floored = f.ok ? parseSpendFloor(f.text) : undefined;
        if (floored !== undefined && floored.month === month) { floor = floored.spend; floorMonth = month; }
        // [lc105] it is replaced by the next write: the owner must be able to see that totals may have dropped
        if (floored === undefined && (f.ok || f.reason !== "missing")) { try { d.audit("budget_floor_ignored", {}); } catch { /* an audit must not break the service */ } }
      }
      lastSpend = raiseFloor(snap); // before the settings: a failing get() must not lose a reading
      const budgets = d.settings.get().budgets;
      writeFloor(budgets.sessions); // before the deliveries: a crash there keeps the floor
      if (lastMonth !== undefined && month !== lastMonth) {
        prevPaused = new Set();
        notified = {};
        lastTry.clear();
      }
      lastMonth = month;
      // [lc115] F1: a raised limit resets its alert marks from the known spend, so the owner
      // alerts again at the new limit; a cleared limit drops the entry and that session's
      // failed-send backoff. Only a raise against the limit known before counts, so a restart
      // with a cold or partial read never resets the persisted marks. A raise is also seen when
      // no mark exists yet (a failed or held alert at the old limit)
      const touched = new Set([
        ...Object.keys(notified),
        ...[...lastTry.keys()].map((k) => k.slice(k.indexOf(":") + 1)),
        ...Object.keys(budgets.sessions),
      ]);
      for (const name of touched) {
        const L = budgets.sessions[name]?.limit;
        if (typeof L !== "number" || !Number.isFinite(L)) {
          delete notified[name];
          lastTry.delete(`warn:${name}`);
          lastTry.delete(`reached:${name}`);
          continue;
        }
        const oldL = limits.get(name);
        if (oldL === undefined || !(L > oldL)) continue;
        const S = lastSpend.get(name) ?? 0;
        if (S >= L) continue; // at or over the limit: marks stay
        lastTry.delete(`warn:${name}`); // the new limit's alerts are not held back by the old limit's failures
        lastTry.delete(`reached:${name}`);
        const entry = notified[name];
        if (S < WARN_FRACTION * L) delete notified[name]; // below 80%: a future warn and reached alert again
        else if (entry === undefined || !entry.warn || entry.reached) notified[name] = { month: entry?.month ?? month, warn: true, reached: false }; // 80% already passed: no immediate warn, reached alerts again
      }
      // LOOSENING, before decide: a raised/cleared/continued limit must lift a pause even
      // when the snapshot is permanently partial (S >= newL below still pauses again)
      for (const name of [...prevPaused]) {
        const row = budgets.sessions[name];
        const oldL = limits.get(name);
        if (row === undefined || row.until === month || (oldL !== undefined && row.limit > oldL)) prevPaused.delete(name);
      }
      const decision = decide({ spend: lastSpend, budgets, month, prevPaused, complete, notified });
      prevPaused = new Set(decision.paused);
      limits = new Map(Object.entries(budgets.sessions).filter(([, r]) => typeof r?.limit === "number" && Number.isFinite(r.limit)).map(([n, r]) => [n, r.limit]));
      lastBudgets = budgets;
      lastDecision = decision;
      let forced = false;
      for (const e of decision.events) {
        const key = `${e.kind}:${e.session}`;
        if (now() - (lastTry.get(key) ?? -Infinity) < RETRY_MS) continue; // backing off after a failed delivery
        if (d.quietReason() !== undefined) continue; // held: nothing marked, no cap consumed
        if (!d.pushAvailable()) continue;
        if (!hourlyCap.take()) continue;
        if (!d.budget.take()) continue;
        let ok = false;
        try { ok = await d.deliver(e); } catch { ok = false; }
        if (ok !== true) lastTry.set(key, now());
        if (ok === true) {
          lastTry.delete(key);
          notified[e.session] = { month, warn: true, reached: e.kind === "reached" || notified[e.session]?.reached === true }; // a reached also sets warn
          forced = true; // the extension must learn about the new notification at once
          try { d.audit("budget_alert", { kind: e.kind, session: e.session }); } catch { /* defence in depth */ }
        }
      }
      writeState(month, forced);
      return true;
    } catch {
      return false; // a hostile budgets value or a failing settings get: skip the evaluation, never throw out
    }
  };

  const enqueue = (job: () => Promise<boolean>): Promise<boolean> => {
    const p = chain.then(job, job); // run regardless of how the previous evaluation ended
    chain = p.then(() => undefined, () => undefined);
    return p;
  };

  const evaluateFresh = (): Promise<boolean> => {
    if (queued !== undefined) return queued; // a waiting evaluation will scan fresh anyway: join it
    const p: Promise<boolean> = enqueue(async () => {
      queued = undefined; // from now on a new ask queues the NEXT evaluation
      let snap: MonthResult;
      try { snap = await d.scanner.scan(); } catch { return false; } // the scanner never throws by contract; defence in depth
      lastSnap = snap;
      return runEvaluation(snap);
    });
    queued = p;
    return p;
  };

  const fallback = (): BudgetAnswer => ({ month: monthKey(now()), reading: false, partial: true, rows: [] });

  const buildAnswer = (): BudgetAnswer => {
    const snap = lastSnap;
    if (snap === undefined) return fallback();
    const names = new Set<string>();
    for (const [n, v] of lastSpend) if (v > 0) names.add(n);
    for (const n of Object.keys(lastBudgets.sessions)) names.add(n);
    let running: { name: string; container: boolean }[] = [];
    try { running = d.sessions() ?? []; } catch { /* a failing hub yields no rows */ }
    for (const s of running) names.add(s.name);
    const containers = new Set(running.filter((s) => s.container).map((s) => s.name));
    const limited: BudgetRow[] = [];
    const unlimited: BudgetRow[] = [];
    for (const name of names) {
      const entry = lastBudgets.sessions[name];
      const hasLimit = entry !== undefined && typeof entry.limit === "number" && Number.isFinite(entry.limit);
      const spentV = lastSpend.get(name) ?? 0;
      const state: BudgetRowState = hasLimit ? lastDecision.states.get(name) ?? "ok" : "ok";
      const row: BudgetRow = { session: name, spent: Math.min(Math.round(spentV * 100) / 100, SPENT_MAX), state };
      if (hasLimit) row.limit = entry.limit;
      if (containers.has(name)) row.container = true;
      (hasLimit ? limited : unlimited).push(row);
    }
    // limited first: paused, then the rest; each group by name; the 200 cap can only cut unlimited rows
    limited.sort((a, b) => (a.state === "paused" ? -1 : 1) - (b.state === "paused" ? -1 : 1) || (a.session < b.session ? -1 : 1));
    unlimited.sort((a, b) => (a.session < b.session ? -1 : 1));
    return { month: snap.month, reading: snap.reading, partial: snap.partial, rows: [...limited, ...unlimited].slice(0, 200), unpricedReplies: snap.unpricedReplies };
  };

  return {
    // undefined until the first evaluation has seeded `prevPaused`: the worker queue treats undefined as PAUSED
    // (a restart must never deliver into a paused session before the pause is known); afterwards a COPY, and the
    // pause lags the scanner by up to 60 s, accepted.
    pausedSessions(): Set<string> | undefined {
      if (!started) return undefined;
      return new Set(prevPaused);
    },
    async get(): Promise<BudgetAnswer> {
      try {
        const ok = await evaluateFresh(); // evaluates (and may write), never forces a write by itself
        return ok ? buildAnswer() : fallback();
      } catch {
        return fallback(); // never throws
      }
    },
    warm(idleMs = WARM_IDLE_MS, readingMs = WARM_READING_MS): () => void {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // a settings change re-evaluates at once with the LAST snapshot (no rescan)
      const unsub = d.settings.onChange(() => {
        if (lastSnap === undefined) return;
        void enqueue(() => runEvaluation(lastSnap as MonthResult));
      });
      const tick = async (): Promise<void> => {
        await evaluateFresh();
        if (stopped) return;
        timer = setTimeout(() => { void tick(); }, lastSnap?.reading === true ? readingMs : idleMs);
        timer.unref(); // never holds the process open
      };
      const stop = (): void => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        unsub();
        stops.delete(stop);
      };
      stops.add(stop);
      void tick();
      return stop;
    },
    close(): void {
      for (const stop of [...stops]) stop();
      stops.clear();
    },
  };
}
