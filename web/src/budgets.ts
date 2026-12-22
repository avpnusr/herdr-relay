// [lc55 F1] Client side of the monthly spend limits (Quota tab): the last answer, the ask loop (a copy of usagetoday.ts, see there for the why), the saved setting and the pure helpers.
// Asks at once, then every 30 s while the page is visible. A refusal with ref "budget.get" only means "wait for the next tick"; no answer in 5 s, or a bare bad_request from an OLD server
// while an ask is in flight, ends as "noanswer" and the loop stops until the connection comes back. `budget.get` is not replayable (ws.ts).
import { DEFAULT_BUDGETS, LIMIT_MAX, LIMIT_MIN, SESSIONS_MAX, WARN_FRACTION, isSessionName, type BudgetAnswer, type BudgetRow, type Budgets } from "../../src/shared/budgets.ts";
import { PUT_TABLE } from "../../src/shared/settings.ts";
import { nowMs } from "./clock.ts";
import { diagEnv } from "./diag.ts";
import { createPending, type PendingStatus } from "./pendingsetting.ts";
import { budgetHooks, connection, send, signal, type Signal } from "./store.ts";
import { usd2 } from "./usageformat.ts";

export const BUDGET_POLL_MS = 30_000;
export const BUDGET_ANSWER_MS = 5_000;

export const budgetAnswer: Signal<{ a: BudgetAnswer; at: number } | undefined> = signal<{ a: BudgetAnswer; at: number } | undefined>(undefined);
export const budgetState: Signal<"idle" | "waiting" | "noanswer"> = signal<"idle" | "waiting" | "noanswer">("idle");

// The whole value is ONE setting (settings.put replaces it): the same send / confirm / revert dance as the quota guard, its own status line.
export const budgetPending = createPending<Budgets>({
  key: "budgets", noun: "the monthly limits", initial: DEFAULT_BUDGETS,
  encode: (v) => ({ t: "settings.put", key: "budgets", value: v }),
  equal: PUT_TABLE.budgets.equal,
});
export const budgetsValue: Signal<Budgets> = budgetPending.value;
export const budgetsStatus: Signal<PendingStatus> = budgetPending.status;

export type Tone = "ok" | "warn" | "paused" | "continued" | "none";

/** What one row shows. `_month` is part of the call shape (the answer's month); the sentences do not name it. */
export function rowView(row: BudgetRow, _month: string): { spent: string; limit: string; text: string; tone: Tone } {
  const spent = usd2(row.spent);
  if (row.container === true) return { spent, limit: "", text: "not supported for container sessions", tone: "none" };
  if (row.limit === undefined) return { spent, limit: "", text: "no limit", tone: "none" };
  const limit = String(row.limit);
  switch (row.state) {
    case "warn": return { spent, limit, text: `${Math.round(WARN_FRACTION * 100)} % used`, tone: "warn" };
    case "paused": return { spent, limit, text: "PAUSED", tone: "paused" };
    case "continued": return { spent, limit, text: "continued until the 1st of next month", tone: "continued" };
    default: return { spent, limit, text: "ok", tone: "ok" };
  }
}

/** The owner typed `value` for `session`: the new setting, or undefined = nothing is saved (not a number with at most 2 decimals in LIMIT_MIN..LIMIT_MAX, a bad name, or the 201st session). "" clears the entry. */
export function putLimit(current: Budgets, session: string, value: string): Budgets | undefined {
  if (!isSessionName(session)) return undefined;
  const t = value.trim();
  const { [session]: old, ...rest } = current.sessions;
  if (t === "") return old === undefined ? current : { sessions: rest };
  const s = /^\d+,\d{1,2}$/.test(t) ? t.replace(",", ".") : t; // a decimal comma keyboard; "1,000" stays refused
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const limit = Number(s);
  if (!(limit >= LIMIT_MIN && limit <= LIMIT_MAX)) return undefined;
  if (old === undefined && Object.keys(current.sessions).length >= SESSIONS_MAX) return undefined;
  return { sessions: { ...rest, [session]: old?.until === undefined ? { limit } : { limit, until: old.until } } };
}

/** "Continue this month": until = the answer's month, the limit stays. A session without a limit is returned as it is (never creates an entry). */
export function continueThisMonth(current: Budgets, session: string, month: string): Budgets {
  const old = Object.hasOwn(current.sessions, session) ? current.sessions[session] : undefined;
  return old === undefined ? current : { sessions: { ...current.sessions, [session]: { limit: old.limit, until: month } } };
}

let active = false;
let stopped = false; // no answer arrived: no more asks until the connection comes back
let inFlight = false;
let answerTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setTimeout> | undefined;
let offs: (() => void)[] = [];

const unref = (t: ReturnType<typeof setTimeout>): void => { (t as { unref?(): void }).unref?.(); };
const clearTimers = (): void => { clearTimeout(answerTimer); clearTimeout(tickTimer); answerTimer = tickTimer = undefined; };
const settle = (): void => { inFlight = false; clearTimeout(answerTimer); answerTimer = undefined; if (budgetState.get() === "waiting") budgetState.set("idle"); };

function giveUp(): void {
  clearTimers();
  inFlight = false;
  stopped = true;
  budgetState.set("noanswer");
}

function ask(): boolean {
  if (inFlight || stopped || connection.get() !== "up" || !send({ t: "budget.get" })) return false;
  inFlight = true;
  budgetState.set("waiting");
  clearTimeout(answerTimer);
  answerTimer = setTimeout(giveUp, BUDGET_ANSWER_MS);
  unref(answerTimer);
  return true;
}

function schedule(): void {
  clearTimeout(tickTimer);
  tickTimer = undefined;
  if (!active || stopped || !diagEnv.visible()) return;
  tickTimer = setTimeout(() => { tickTimer = undefined; ask(); schedule(); }, BUDGET_POLL_MS);
  unref(tickTimer);
}

/** Starts the loop (asks at once) for the first user; later users only count [x2fix]: the room and the Settings panel may both need it. The disposer is idempotent; the last one stops the loop. */
let users = 0;
let generation = 0; // the logout reset invalidates the disposers of the old users
export function startBudgets(): () => void {
  users++;
  const gen = generation;
  let released = false;
  const release = (): (() => void) => () => { if (released || gen !== generation) return; released = true; if (--users === 0) stopBudgets(); };
  if (active) return release();
  active = true;
  const begin = (): void => { if (diagEnv.visible()) ask(); schedule(); };
  offs = [
    diagEnv.onChange(() => { if (diagEnv.visible()) begin(); else { clearTimeout(tickTimer); tickTimer = undefined; } }), // hidden: pause; visible again: ask at once
    connection.subscribe(() => {
      if (connection.get() === "down") { clearTimers(); inFlight = false; stopped = false; budgetState.set("idle"); } // the ask on the dead socket cannot be answered
      else begin();
    }),
  ];
  stopped = false;
  begin();
  return release();
}

function stopBudgets(): void {
  for (const off of offs) off();
  offs = [];
  active = false;
  clearTimers();
  inFlight = false;
  if (budgetState.get() === "waiting") budgetState.set("idle");
}

budgetHooks.snapshot = (a) => {
  budgetAnswer.set({ a, at: nowMs() });
  settle();
  if (stopped) { stopped = false; budgetState.set("idle"); schedule(); } // a late answer proves the server speaks budget.get: carry on
};
budgetHooks.error = (_code, bare) => { if (bare) giveUp(); else settle(); }; // a refusal with the ref: keep the last answer, the next tick asks again; a BARE bad_request is an old server
budgetHooks.inFlight = () => inFlight;
budgetHooks.reset = () => { users = 0; generation++; stopBudgets(); stopped = false; budgetAnswer.set(undefined); budgetState.set("idle"); };
