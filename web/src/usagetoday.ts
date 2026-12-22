// [lc50 T5] Client side of "Today by session" (Quota tab): the last snapshot, the ask loop (a copy of diag.ts, see there for the why) and the pure `shares`.
// Asks at once, then every 30 s while the page is visible. A refusal with ref "usage.today" only means "wait for the next tick"; no answer in 5 s, or a bare bad_request
// from an OLD server while an ask is in flight, ends as "noanswer" and the loop stops until the connection comes back. `usage.today` is not replayable (ws.ts).
import type { DayUsage } from "../../src/shared/usageday.ts";
import { nowMs } from "./clock.ts";
import { diagEnv } from "./diag.ts";
import { connection, dayHooks, send, signal, type Signal } from "./store.ts";

export const DAY_POLL_MS = 30_000;
export const DAY_ANSWER_MS = 5_000;

export const daySnapshot: Signal<{ day: DayUsage; at: number } | undefined> = signal<{ day: DayUsage; at: number } | undefined>(undefined);
export const dayState: Signal<"idle" | "waiting" | "noanswer"> = signal<"idle" | "waiting" | "noanswer">("idle");

export interface ShareRow { label: string; percent: number; other?: true }

/** Sorted by spend (desc), "Other" last, whole percent by the largest-remainder method so the rows add to exactly 100; [] when nothing was spent. */
export function shares(day: DayUsage): ShareRow[] {
  const parts: { label: string; usd: number; other?: true }[] = day.rows.map((r) => ({ label: r.names.join(", "), usd: r.usd })).sort((a, b) => b.usd - a.usd);
  if (day.otherUsd > 0) parts.push({ label: "Other", usd: day.otherUsd, other: true });
  const total = parts.reduce((a, p) => a + p.usd, 0);
  if (!(day.totalUsd > 0) || !(total > 0)) return [];
  const exact = parts.map((p) => (p.usd / total) * 100);
  const floors = exact.map((x) => Math.floor(x)); // a float 74.99999999999999 floors to 74 and gets its point back as the largest remainder
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => i).sort((i, j) => (exact[j]! - floors[j]!) - (exact[i]! - floors[i]!) || i - j);
  for (const i of order) { if (left <= 0) break; floors[i]!++; left--; }
  return parts.map((p, i) => (p.other ? { label: p.label, percent: floors[i]!, other: true as const } : { label: p.label, percent: floors[i]! }));
}

let active = false;
let stopped = false; // no answer arrived: no more asks until the connection comes back
let inFlight = false;
let answerTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setTimeout> | undefined;
let offs: (() => void)[] = [];

const unref = (t: ReturnType<typeof setTimeout>): void => { (t as { unref?(): void }).unref?.(); };
const clearTimers = (): void => { clearTimeout(answerTimer); clearTimeout(tickTimer); answerTimer = tickTimer = undefined; };
const settle = (): void => { inFlight = false; clearTimeout(answerTimer); answerTimer = undefined; if (dayState.get() === "waiting") dayState.set("idle"); };

function giveUp(): void {
  clearTimers();
  inFlight = false;
  stopped = true;
  dayState.set("noanswer");
}

function ask(): boolean {
  if (inFlight || stopped || connection.get() !== "up" || !send({ t: "usage.today" })) return false;
  inFlight = true;
  dayState.set("waiting");
  clearTimeout(answerTimer);
  answerTimer = setTimeout(giveUp, DAY_ANSWER_MS);
  unref(answerTimer);
  return true;
}

function schedule(): void {
  clearTimeout(tickTimer);
  tickTimer = undefined;
  if (!active || stopped || !diagEnv.visible()) return;
  tickTimer = setTimeout(() => { tickTimer = undefined; ask(); schedule(); }, DAY_POLL_MS);
  unref(tickTimer);
}

/** Starts the loop (asks at once) for the first user; later users only count [x2fix]: the room and the Settings panel may both need it. The disposer is idempotent; the last one stops the loop. */
let users = 0;
let generation = 0; // the logout reset invalidates the disposers of the old users
export function startDay(): () => void {
  users++;
  const gen = generation;
  let released = false;
  const release = (): (() => void) => () => { if (released || gen !== generation) return; released = true; if (--users === 0) stopDay(); };
  if (active) return release();
  active = true;
  const begin = (): void => { if (diagEnv.visible()) ask(); schedule(); };
  offs = [
    diagEnv.onChange(() => { if (diagEnv.visible()) begin(); else { clearTimeout(tickTimer); tickTimer = undefined; } }), // hidden: pause; visible again: ask at once
    connection.subscribe(() => {
      if (connection.get() === "down") { clearTimers(); inFlight = false; stopped = false; dayState.set("idle"); } // the ask on the dead socket cannot be answered
      else begin();
    }),
  ];
  stopped = false;
  begin();
  return release();
}

function stopDay(): void {
  for (const off of offs) off();
  offs = [];
  active = false;
  clearTimers();
  inFlight = false;
  if (dayState.get() === "waiting") dayState.set("idle");
}

dayHooks.snapshot = (day) => {
  daySnapshot.set({ day, at: nowMs() });
  settle();
  if (stopped) { stopped = false; dayState.set("idle"); schedule(); } // a late answer proves the server speaks usage.today: carry on
};
dayHooks.error = (_code, bare) => { if (bare) giveUp(); else settle(); }; // a refusal with the ref: keep the last snapshot, the next tick asks again; a BARE bad_request is an old server
dayHooks.inFlight = () => inFlight;
dayHooks.reset = () => { users = 0; generation++; stopDay(); stopped = false; daySnapshot.set(undefined); dayState.set("idle"); };
