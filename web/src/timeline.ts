// [lc54] Client side of the Work timeline page: the last answer, the ask loop (a copy of usagetoday.ts, see there for the why) and the range.
// Asks at once, then every 30 s while the page is visible. A refusal with ref "timeline.get" only means "wait for the next tick"; no answer in 5 s, or a bare bad_request from an OLD
// server while an ask is in flight, ends as "noanswer" and the loop stops until the connection comes back (or the range changes). `timeline.get` is not replayable (ws.ts).
// The answer does not say which range it is for, and the server answers in order on one socket: `pending` holds the ranges asked and not yet answered, so a late reply
// of a range the owner has left is dropped instead of being drawn under the new chip.
import type { TimelineAnswer, TimelineRange } from "../../src/shared/timeline.ts";
import { nowMs } from "./clock.ts";
import { diagEnv } from "./diag.ts";
import { connection, send, signal, timelineHooks, type Signal } from "./store.ts";

export const TIMELINE_POLL_MS = 30_000;
export const TIMELINE_ANSWER_MS = 5_000;

export interface TimelineSnap { answer: TimelineAnswer; at: number; range: TimelineRange }
export const timelineSnapshot: Signal<TimelineSnap | undefined> = signal<TimelineSnap | undefined>(undefined);
export const timelineState: Signal<"idle" | "waiting" | "noanswer"> = signal<"idle" | "waiting" | "noanswer">("idle");
export const timelineRange: Signal<TimelineRange> = signal<TimelineRange>("today");

let active = false;
let stopped = false; // no answer arrived: no more asks until the connection comes back or the range changes
let pending: TimelineRange[] = []; // asked, not answered yet (oldest first)
let answerTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setTimeout> | undefined;
let offs: (() => void)[] = [];

const unref = (t: ReturnType<typeof setTimeout>): void => { (t as { unref?(): void }).unref?.(); };
const clearTimers = (): void => { clearTimeout(answerTimer); clearTimeout(tickTimer); answerTimer = tickTimer = undefined; };

function armAnswerTimer(): void {
  clearTimeout(answerTimer);
  answerTimer = setTimeout(giveUp, TIMELINE_ANSWER_MS);
  unref(answerTimer);
}
/** An answer or a refusal came in: the oldest ask is over. */
function settle(): void {
  pending.shift();
  if (pending.length > 0) { armAnswerTimer(); return; }
  clearTimeout(answerTimer);
  answerTimer = undefined;
  if (timelineState.get() === "waiting") timelineState.set("idle");
}

function giveUp(): void {
  clearTimers();
  pending = [];
  stopped = true;
  timelineState.set("noanswer");
}

/** `force` = a range change: the new ask goes out even while the old one is open (its late answer is dropped by range). */
function ask(force = false): boolean {
  if ((pending.length > 0 && !force) || stopped || connection.get() !== "up" || !send({ t: "timeline.get", range: timelineRange.get() })) return false;
  pending.push(timelineRange.get());
  timelineState.set("waiting");
  armAnswerTimer();
  return true;
}

function schedule(): void {
  clearTimeout(tickTimer);
  tickTimer = undefined;
  if (!active || stopped || !diagEnv.visible()) return;
  tickTimer = setTimeout(() => { tickTimer = undefined; ask(); schedule(); }, TIMELINE_POLL_MS);
  unref(tickTimer);
}

/** The owner picked a range: it is kept for the next start; with the loop running it asks at once. The old range's picture goes (it must not sit under the new chip). */
export function setTimelineRange(r: TimelineRange): void {
  if (timelineRange.get() === r) return;
  timelineRange.set(r);
  if (timelineSnapshot.get()?.range !== r) timelineSnapshot.set(undefined);
  if (!active) return;
  stopped = false;
  if (diagEnv.visible()) ask(true);
  schedule();
}

/** Starts the loop (asks at once) for the first user; later users only count [x2fix]: the room and the Settings panel may both need it. The disposer is idempotent; the last one stops the loop. */
let users = 0;
let generation = 0; // the logout reset invalidates the disposers of the old users
export function startTimeline(): () => void {
  users++;
  const gen = generation;
  let released = false;
  const release = (): (() => void) => () => { if (released || gen !== generation) return; released = true; if (--users === 0) stopTimeline(); };
  if (active) return release();
  active = true;
  const begin = (): void => { if (diagEnv.visible()) ask(); schedule(); };
  offs = [
    diagEnv.onChange(() => { if (diagEnv.visible()) begin(); else { clearTimeout(tickTimer); tickTimer = undefined; } }), // hidden: pause; visible again: ask at once
    connection.subscribe(() => {
      if (connection.get() === "down") { clearTimers(); pending = []; stopped = false; timelineState.set("idle"); } // the ask on the dead socket cannot be answered
      else begin();
    }),
  ];
  stopped = false;
  begin();
  return release();
}

function stopTimeline(): void {
  for (const off of offs) off();
  offs = [];
  active = false;
  clearTimers();
  pending = [];
  if (timelineState.get() === "waiting") timelineState.set("idle");
}

timelineHooks.snapshot = (answer) => {
  const range = pending[0] ?? timelineRange.get(); // an answer nobody asked for (a late one after noanswer) counts for the current range
  settle();
  if (range !== timelineRange.get()) return; // a late reply of a range the owner left
  timelineSnapshot.set({ answer, at: nowMs(), range });
  if (stopped) { stopped = false; timelineState.set("idle"); schedule(); } // a late answer proves the server speaks timeline.get: carry on
};
timelineHooks.error = (_code, bare) => { if (bare) giveUp(); else settle(); }; // a refusal with the ref: keep the last snapshot, the next tick asks again; a BARE bad_request is an old server
timelineHooks.inFlight = () => pending.length > 0;
timelineHooks.reset = () => { users = 0; generation++; stopTimeline(); stopped = false; timelineSnapshot.set(undefined); timelineState.set("idle"); timelineRange.set("today"); };
