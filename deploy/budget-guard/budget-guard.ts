// Budget guard: a pi extension that waits at the start of a turn while herdr-webui has this session's
// monthly spend limit PAUSED, and lets the turn run when the owner lifts the pause (Continue this month
// on the Usage & budget page) or the month rolls over. It appends the herdr-session marker on every session_start
// (that marker is how the server attributes the spend), reads ONE fixed file (baked at install time: never
// HOME, XDG_*, PI_* or the cwd), sleeps in slices, sets a status line and notifies at most once per 10
// minutes. The state file must be EXACTLY owner-only (mask 0o077): anything else fails open. No network,
// no command, no write except the marker entry. Never throws into pi.
// See docs/superpowers/specs/2026-12-16-spend-limits-design.md.
import { setTimeout as delay } from "node:timers/promises";
import { readBounded } from "../lib/readbounded.ts";
import { MARKER_TYPE, STATE_MAX_BYTES, STATE_STALE_MS, isSessionName, monthKey, parseBudgetStateFile } from "../../src/shared/budgets.ts";
import { PATHS } from "./paths.ts";

export interface BudgetCtx {
  signal?: AbortSignal;
  hasUI?: boolean;
  ui?: { setStatus(key: string, text: string | undefined): void; notify(msg: string, level?: string): void };
}
export interface BudgetPiLike {
  on(event: string, fn: (e: unknown, ctx: BudgetCtx) => Promise<void> | void): void;
  appendEntry?(type: string, data: unknown): void;
}
export interface BudgetRegisterOpts {
  paths: { readonly state: string } | undefined;
  env?: { HERDR_SESSION?: string };
  now?: () => number;
  sleep?: (ms: number, wake: AbortSignal) => Promise<void>;
  uid?: number;
  read?: typeof readBounded;
}

const SLICE_MIN_MS = 1000;
const SLICE_MAX_MS = 30_000;
const NOTIFY_SPACING_MS = 10 * 60_000;
const STATUS_KEY = "budget-guard";
const FUTURE_SLACK_MS = 60_000; // a state file from up to a minute into the future is still trusted
const MODE_MASK = 0o077; // the state file must be exactly owner-only: group/world ANY bit fails the read
const TEXT = "budget: paused (herdr-webui) - open Usage & budget to continue";

/** setTimeout that an abort of `wake` ends at once (the listener is removed by node on both paths). */
export async function defaultSleep(ms: number, wake: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal: wake });
  } catch {
    /* AbortError: woken early */
  }
}

export function register(pi: BudgetPiLike, o: BudgetRegisterOpts): void {
  const paths = o.paths;
  if (paths === undefined) return;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? defaultSleep;
  const read = o.read ?? readBounded;
  const uid = o.uid ?? process.getuid?.();
  const waits = new Set<AbortController>();
  let lastNotifyAt: number | undefined; // the notify limiter lives in this closure: no module state

  // a PROVIDED env object is the only name source (deterministic, no host leakage);
  // without one the real process env is read (the installed extension's case)
  const myName = (): string | undefined => (o.env === undefined ? process.env.HERDR_SESSION : o.env.HERDR_SESSION);

  pi.on("session_start", () => {
    const name = myName();
    if (!isSessionName(name)) return;
    try { pi.appendEntry?.(MARKER_TYPE, { name }); } catch { /* the marker never blocks a session */ }
    // EVERY session_start appends again (no dedupe): the marker is how the server attributes spend
  });

  pi.on("turn_start", async (_e, ctx) => {
    let shown = false;
    const clear = (): void => {
      if (!shown) return;
      shown = false;
      try { ctx.ui?.setStatus(STATUS_KEY, undefined); } catch { /* a stale ctx */ }
    };
    try {
      const signal = ctx.signal;
      if (signal === undefined || signal.aborted) return;
      const wake = new AbortController();
      const onAbort = (): void => wake.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      waits.add(wake);
      try {
        for (;;) {
          if (wake.signal.aborted) return;
          const me = myName();
          if (!isSessionName(me)) return; // an invalid own name runs, never waits
          const s = parseBudgetStateFile(read(paths.state, STATE_MAX_BYTES, uid, MODE_MASK) ?? "");
          if (s === undefined || s.month !== monthKey(now())) return; // no/invalid/old file: the turn runs
          if (!s.paused.includes(me)) return; // the pause was lifted (or never touched us): the turn runs
          // the POSITIVE freshness form: a future, missing or NaN `at` fails open
          if (!(s.at <= now() + FUTURE_SLACK_MS && now() - s.at <= STATE_STALE_MS)) return; // a stale file (the server died) never holds a turn
          if (!shown) {
            shown = true;
            ctx.ui?.setStatus(STATUS_KEY, TEXT);
            if (ctx.hasUI === true) {
              const t = now();
              if (lastNotifyAt === undefined || t - lastNotifyAt >= NOTIFY_SPACING_MS) {
                lastNotifyAt = t;
                ctx.ui?.notify(TEXT, "warning");
              }
            }
          }
          // the slice ends when the file GOES STALE (a lift must be noticed fast) or at the
          // 30 s cap; 1 s minimum so a just-about-stale file still sleeps a real slice
          const ms = Math.min(SLICE_MAX_MS, Math.max(SLICE_MIN_MS, s.at + STATE_STALE_MS - now()));
          await sleep(Number.isFinite(ms) ? ms : SLICE_MAX_MS, wake.signal);
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        waits.delete(wake);
        clear();
      }
    } catch {
      clear();
    }
  });

  // quitting or replacing the session must not leave a sleeping handler behind
  pi.on("session_shutdown", () => {
    for (const w of waits) w.abort();
  });
}

export default function (pi: BudgetPiLike): void {
  register(pi, { paths: PATHS });
}
