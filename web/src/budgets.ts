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

type Shown = { a: BudgetAnswer; at: number; askedAt?: number /* when the ask that got it was sent [lc115] */ } | undefined;
export const budgetAnswer: Signal<Shown> = signal<Shown>(undefined);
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
    case "continued": return { spent, limit, text: "limit off until the 1st of next month", tone: "continued" };
    default: return { spent, limit, text: "ok", tone: "ok" };
  }
}

export const BAD_LIMIT = "Enter an amount from 0.01 to 100000 with at most 2 decimals, or leave it empty for no limit.";

function parseAmount(value: string): number | undefined {
  const t = value.trim();
  const s = /^\d+,\d{1,2}$/.test(t) ? t.replace(",", ".") : t; // a decimal comma keyboard; "1,000" stays refused
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const n = Number(s);
  return n >= LIMIT_MIN && n <= LIMIT_MAX ? n : undefined;
}

const entryOf = (current: Budgets, session: string) => (Object.hasOwn(current.sessions, session) ? current.sessions[session] : undefined);

/** The owner typed `value` for `session`: the new setting, or undefined = nothing is saved (not a number with at most 2 decimals in LIMIT_MIN..LIMIT_MAX, a bad name, or the 201st session). "" clears the entry. */
export function putLimit(current: Budgets, session: string, value: string): Budgets | undefined {
  if (!isSessionName(session)) return undefined;
  const old = entryOf(current, session);
  const { [session]: _, ...rest } = current.sessions;
  if (value.trim() === "") return old === undefined ? current : { sessions: rest };
  const limit = parseAmount(value);
  if (limit === undefined) return undefined;
  if (old === undefined && Object.keys(current.sessions).length >= SESSIONS_MAX) return undefined;
  return { sessions: { ...rest, [session]: old?.until === undefined ? { limit } : { limit, until: old.until } } };
}

/** [lc115] "Re-enable limit": the amount without `until`. Only for a session that has a limit. */
export function enableLimit(current: Budgets, session: string, value: string): Budgets | undefined {
  const limit = parseAmount(value);
  if (limit === undefined || entryOf(current, session) === undefined) return undefined;
  return { sessions: { ...current.sessions, [session]: { limit } } };
}

/** [lc115] "Raise limit and resume": like enableLimit, but the amount must be above both the spend and the current limit (the service lifts a partly read pause only on a higher limit). */
export function raiseLimit(current: Budgets, session: string, value: string, spent: number): Budgets | undefined {
  const old = entryOf(current, session);
  const limit = parseAmount(value);
  if (old === undefined || limit === undefined || !(limit > spent && limit > old.limit)) return undefined;
  return enableLimit(current, session, value);
}

export type FormMode = "raise" | "enable";
export interface FormView { note: string; warn?: string; button: string; off: boolean }

/** [lc115] What the form under a row says and whether its button works. An unknown total never counts as room: a raise waits for it. */
export function formView(row: BudgetRow | undefined, answer: BudgetAnswer | undefined, state: "idle" | "waiting" | "noanswer", mode: FormMode, value: string): FormView {
  const button = mode === "raise" ? "Raise limit and resume" : "Re-enable limit";
  if (state === "noanswer" || answer === undefined || row === undefined) return { note: "No current total from the server. Try again in a moment.", button, off: true };
  if (mode === "raise" && answer.reading) return { note: "Still reading the session files. You can raise the limit when the total is known.", button, off: true };
  const warn = answer.partial ? { warn: "Some spend could not be read, so the real total may be higher. The session pauses again if it reaches the limit." } : {};
  const amount = parseAmount(value);
  if (amount === undefined) return { note: BAD_LIMIT, ...warn, button, off: true };
  const spent = row.spent === 0 && (answer.unpricedReplies ?? 0) > 0 ? "no cost recorded" : `$${usd2(row.spent)}`; // [lc130-u3c]
  if (mode === "raise") {
    const limit = row.limit ?? 0;
    const floor = Math.max(row.spent, limit);
    return { note: `Spent this month: ${spent}. Enter more than ${row.spent > limit ? spent : `$${limit}`}.`, ...warn, button, off: !(amount > floor) };
  }
  if (row.spent >= amount) return { note: `Already spent: ${spent} of $${amount}. The session pauses at each agent's next turn. Enter more than ${spent} to keep it running.`, ...warn, button: "Re-enable and pause", off: false };
  return { note: `Spent this month: ${spent} of $${amount}. The session keeps running until it reaches the limit.`, ...warn, button, off: false };
}

export interface Outcome { text: string; kind: "saved" | "error" }

/** [lc115] What may be said after a raise or a re-enable was confirmed at `since`. undefined = nothing yet: the answer was asked for earlier, or does not show the saved limit at work. */
export function saveOutcome(mode: FormMode, session: string, snap: { a: BudgetAnswer; askedAt?: number } | undefined, since: number): Outcome | undefined {
  if (snap?.askedAt === undefined || snap.askedAt < since) return undefined;
  const row = snap.a.rows.find((r) => r.session === session);
  if (row?.limit === undefined) return undefined;
  if (row.state === "paused") {
    return mode === "raise"
      ? { text: `Saved, but still paused: $${usd2(row.spent)} is spent and the limit is $${row.limit}.`, kind: "error" }
      : { text: "Limit is on again. The session is paused.", kind: "saved" };
  }
  if (mode === "enable" && row.state === "continued") return undefined;
  return { text: mode === "raise" ? "Resumed. Waiting turns go on within 30 seconds." : "Limit is on again.", kind: "saved" };
}

/** The raise or re-enable that was sent: `since` = when the server confirmed it, `done` = what a later answer showed. */
export interface Follow { session: string; mode: FormMode; since?: number; late?: boolean; done?: Outcome }

/** [lc115] `f` after a new answer: the same object when nothing changes, `done` from the first answer that shows the outcome, and nothing at all once a later answer no longer says it (the status line must not contradict the row). */
export function trackOutcome(f: Follow, snap: { a: BudgetAnswer; askedAt?: number } | undefined): Follow | undefined {
  if (f.since === undefined) return f;
  const now = saveOutcome(f.mode, f.session, snap, f.since);
  if (f.done !== undefined) return now?.text === f.done.text ? f : undefined;
  return now === undefined ? f : { ...f, done: now };
}

/** "Continue this month": until = the answer's month, the limit stays. A session without a limit is returned as it is (never creates an entry). */
export function continueThisMonth(current: Budgets, session: string, month: string): Budgets {
  const old = Object.hasOwn(current.sessions, session) ? current.sessions[session] : undefined;
  return old === undefined ? current : { sessions: { ...current.sessions, [session]: { limit: old.limit, until: month } } };
}

let active = false;
let stopped = false; // no answer arrived: no more asks until the connection comes back
let inFlight = false;
let askedAt = 0;
let again = false; // poked while an ask was on the way: one more follows its answer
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
  again = false;
  askedAt = nowMs();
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

/** Asks now instead of at the next tick [lc115]: a saved limit changes the rows. */
export function pokeBudgets(): void {
  if (!active) return;
  if (inFlight) again = true;
  else ask();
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
  budgetAnswer.set({ a, at: nowMs(), askedAt });
  settle();
  if (again) ask();
  if (stopped) { stopped = false; budgetState.set("idle"); schedule(); } // a late answer proves the server speaks budget.get: carry on
};
budgetHooks.error = (_code, bare) => { if (bare) giveUp(); else settle(); }; // a refusal with the ref: keep the last answer, the next tick asks again; a BARE bad_request is an old server
budgetHooks.inFlight = () => inFlight;
budgetHooks.reset = () => { users = 0; generation++; stopBudgets(); stopped = false; budgetAnswer.set(undefined); budgetState.set("idle"); };
