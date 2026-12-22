// [lc59 F1] Client side of the queue page: the last answer and the ask loop (a copy of budgets.ts, see there for the why), keyed by session.
// Asks at once, then every 5 s while the page is visible. A refusal with ref "queue.get" only means "wait for the next tick"; no answer in 5 s, or a bare bad_request from an OLD server
// while an ask is in flight, ends as "noanswer" and the loop stops until the connection comes back. `queue.get` is not replayable (ws.ts).
import type { QueueAnswer } from "../../src/shared/queueview.ts";
import { nowMs } from "./clock.ts";
import { diagEnv } from "./diag.ts";
import { queueHooks, connection, send, signal, type Signal } from "./store.ts";

export const QUEUE_POLL_MS = 5_000;
export const QUEUE_ANSWER_MS = 5_000;

type Shown = { a: QueueAnswer; session: string; at: number; askedAt?: number /* when the ask that got it was sent [lc76] */ } | undefined;
export const queueAnswer: Signal<Shown> = signal<Shown>(undefined);
export const queueState: Signal<"idle" | "waiting" | "noanswer"> = signal<"idle" | "waiting" | "noanswer">("idle");

let current: string | undefined;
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
const settle = (): void => { inFlight = false; clearTimeout(answerTimer); answerTimer = undefined; if (queueState.get() === "waiting") queueState.set("idle"); };

function giveUp(): void {
  clearTimers();
  inFlight = false;
  stopped = true;
  queueState.set("noanswer");
}

function ask(): boolean {
  if (current === undefined || inFlight || stopped || connection.get() !== "up" || !send({ t: "queue.get", session: current })) return false;
  inFlight = true;
  again = false;
  askedAt = nowMs();
  queueState.set("waiting");
  clearTimeout(answerTimer);
  answerTimer = setTimeout(giveUp, QUEUE_ANSWER_MS);
  unref(answerTimer);
  return true;
}

function schedule(): void {
  clearTimeout(tickTimer);
  tickTimer = undefined;
  if (!active || stopped || !diagEnv.visible()) return;
  tickTimer = setTimeout(() => { tickTimer = undefined; ask(); schedule(); }, QUEUE_POLL_MS);
  unref(tickTimer);
}

/** Asks now instead of at the next tick [lc76]: something just happened that the queue may explain (the lead finished, so it may have asked the owner). */
export function pokeQueue(): void {
  if (inFlight) again = true;
  else ask();
}

/** Starts the loop for `session` (clears the shown answer, asks at once); returns the disposer. A second call replaces the first. */
export function startQueue(session: string): () => void {
  stopQueue();
  queueAnswer.set(undefined);
  current = session;
  active = true;
  const begin = (): void => { if (diagEnv.visible()) ask(); schedule(); };
  offs = [
    diagEnv.onChange(() => { if (diagEnv.visible()) begin(); else { clearTimeout(tickTimer); tickTimer = undefined; } }), // hidden: pause; visible again: ask at once
    connection.subscribe(() => {
      if (connection.get() === "down") { clearTimers(); inFlight = false; stopped = false; queueState.set("idle"); } // the ask on the dead socket cannot be answered
      else begin();
    }),
  ];
  stopped = false;
  begin();
  const mine = offs;
  return () => { if (offs === mine) stopQueue(); };
}

function stopQueue(): void {
  for (const off of offs) off();
  offs = [];
  active = false;
  current = undefined;
  clearTimers();
  inFlight = false;
  if (queueState.get() === "waiting") queueState.set("idle");
}

queueHooks.snapshot = (a, session) => {
  if (session !== current) return; // a late answer of another session: dropped, it does not settle the ask
  queueAnswer.set({ a, session, at: nowMs(), askedAt });
  settle();
  if (again) ask();
  if (stopped) { stopped = false; queueState.set("idle"); schedule(); } // a late answer proves the server speaks queue.get: carry on
};
queueHooks.error = (_code, bare) => { if (bare) giveUp(); else settle(); }; // a refusal with the ref: keep the last answer, the next tick asks again; a BARE bad_request is an old server
queueHooks.inFlight = () => inFlight;
queueHooks.reset = () => { stopQueue(); stopped = false; queueAnswer.set(undefined); queueState.set("idle"); };
