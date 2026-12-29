// [lc49 T6] Client side of the Diagnostics tab: the last snapshot, and the ask loop. One ask in flight; the loop asks at once, then every 15 s while the page is visible.
// The server answers `diag` or, when the ask is refused, an error with ref "diag" (limit, bad request): that only means "wait for the next tick". An OLD server (version skew)
// answers a bare bad_request with no ref: store.ts hands it here while an ask is in flight (never the banner, never an open dialog) and it ends as "noanswer" at once; a server that says nothing ends so after 5 s. The loop stops until the connection
// goes down and up again. `diag.get` is not replayable (ws.ts keeps it out of isReplayable): this loop restarts itself on a reconnect.
import type { Diag } from "../../src/shared/diag.ts";
import { nowMs } from "./clock.ts";
import { connection, diagHooks, send, signal, type Signal } from "./store.ts";

export const DIAG_POLL_MS = 15_000;
export const DIAG_ANSWER_MS = 5_000;

export const diagSnapshot: Signal<{ diag: Diag; at: number } | undefined> = signal<{ diag: Diag; at: number } | undefined>(undefined);
export const diagState: Signal<"idle" | "waiting" | "noanswer"> = signal<"idle" | "waiting" | "noanswer">("idle");

/** The page's visibility; a seam so tests need no document (badge.ts does the same). */
export const diagEnv = {
  visible: (): boolean => typeof document === "undefined" || document.visibilityState === "visible",
  onChange(fn: () => void): () => void {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  },
};

let active = false; // startDiag was called and not disposed
let stopped = false; // no answer arrived: no more asks until the connection comes back
let inFlight = false;
let answerTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setTimeout> | undefined;
let offs: (() => void)[] = [];

const unref = (t: ReturnType<typeof setTimeout>): void => { (t as { unref?(): void }).unref?.(); };
const clearTimers = (): void => { clearTimeout(answerTimer); clearTimeout(tickTimer); answerTimer = tickTimer = undefined; };
const settle = (): void => { inFlight = false; clearTimeout(answerTimer); answerTimer = undefined; if (diagState.get() === "waiting") diagState.set("idle"); };

/** The server does not speak diag (no answer in 5 s, or an old one refused it with a bare bad_request): stop asking until the connection comes back or the user presses Refresh. */
function giveUp(): void {
  clearTimeout(answerTimer);
  answerTimer = undefined;
  inFlight = false;
  stopped = true;
  clearTimeout(tickTimer);
  tickTimer = undefined;
  diagState.set("noanswer");
}

function ask(): boolean {
  if (inFlight || stopped || connection.get() !== "up" || !send({ t: "diag.get" })) return false;
  inFlight = true;
  diagState.set("waiting");
  clearTimeout(answerTimer);
  answerTimer = setTimeout(giveUp, DIAG_ANSWER_MS);
  unref(answerTimer);
  return true;
}

/** (Re)arms the next tick; only while active, visible and not stopped. */
function schedule(): void {
  clearTimeout(tickTimer);
  tickTimer = undefined;
  if (!active || stopped || !diagEnv.visible()) return;
  tickTimer = setTimeout(() => { tickTimer = undefined; ask(); schedule(); }, DIAG_POLL_MS);
  unref(tickTimer);
}

/** The Refresh button: false while an ask is in flight (or nothing was sent). After "No answer" a click asks once more (the server may have been restarted) and resumes the loop. */
export function refreshDiag(): boolean {
  if (stopped) { stopped = false; if (diagState.get() === "noanswer") diagState.set("idle"); schedule(); }
  return ask();
}

/** "just now" under 5 s, whole seconds below 90 s, then minutes, then hours: the snapshot age on the tab (formatAsOf would print "0m" for 45 to 59 s). */
export function ageText(nowMs: number, thenMs: number): string {
  const s = Math.floor((nowMs - thenMs) / 1000);
  if (!(s >= 5)) return "just now"; // also a snapshot a few ms "in the future" (clock offset)
  if (s < 90) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return s < 172_800 ? "1 day ago" : `${Math.floor(s / 86_400)} days ago`;
}

/** Starts the loop (asks at once) for the first user; later users only count [lc130]: Home and the Diagnostics tab may both need it. The disposer is idempotent; the last one stops the loop. */
let users = 0;
let generation = 0; // the logout reset invalidates the disposers of the old users
export function startDiag(): () => void {
  users++;
  const gen = generation;
  let released = false;
  const release = (): (() => void) => () => { if (released || gen !== generation) return; released = true; if (--users === 0) stopDiag(); };
  if (active) return release();
  active = true;
  const begin = (): void => { if (diagEnv.visible()) ask(); schedule(); };
  offs = [
    diagEnv.onChange(() => { if (diagEnv.visible()) begin(); else { clearTimeout(tickTimer); tickTimer = undefined; } }), // hidden: pause; visible again: ask at once
    connection.subscribe(() => {
      if (connection.get() === "down") { clearTimers(); inFlight = false; stopped = false; diagState.set("idle"); } // the ask on the dead socket cannot be answered
      else begin(); // reconnected: a stopped loop starts over
    }),
  ];
  stopped = false;
  begin();
  return release();
}

function stopDiag(): void {
  for (const off of offs) off();
  offs = [];
  active = false;
  clearTimers();
  inFlight = false;
  if (diagState.get() === "waiting") diagState.set("idle");
}

diagHooks.snapshot = (diag) => {
  diagSnapshot.set({ diag, at: nowMs() });
  settle();
  if (stopped) { stopped = false; diagState.set("idle"); schedule(); } // a late answer proves the server speaks diag: carry on
};
diagHooks.error = (_code, bare) => { if (bare) giveUp(); else settle(); }; // a refusal with ref diag (limit / bad request): keep the last snapshot, the next tick asks again; a BARE bad_request is an old server: "No answer"
diagHooks.inFlight = () => inFlight;
diagHooks.reset = () => { users = 0; generation++; stopDiag(); stopped = false; diagSnapshot.set(undefined); diagState.set("idle"); };
