// [lc40] T5: the exec runner. A server-built `podman exec` client for the team start:
// detached (its own process group), stdio IGNORED (no output is used), resolving on
// 'exit' and NEVER on 'close' (conmon or an in-container grandchild can hold stdio open
// forever - the T0 spike measured 'exit' 30-80 ms after the in-container main ends).
// The run itself is bounded INSIDE the container by team-run.sh's `timeout` (124 =
// timedOut); the host-side hard bound (deadline + kill delay + 3 s) only sweeps the
// client. Abort kills the client's group: per the spike that does NOT stop the
// in-container run (conmon is not in that group) - Stop removes the container instead,
// and for logout-all the inner timeout is the bound (spec 4.1, no abort exec).
// RunResult mapping: 0 = started; 124 = timedOut; everything else (1, 125-127, 137,
// 255, code null after a signal or a spawn error) = script_failed (the lifecycle's
// tally); 137 is script_failed, NOT timedOut.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { Run, RunResult } from "./teamrun.ts";

export interface ExecOpts {
  bin: string;
  env: NodeJS.ProcessEnv;
  argv: readonly string[];
  /** The FULL client bound: deadlineMs + killDelayMs + 3000 (the plan's hard bound). */
  deadlineMs: number;
  killDelayMs?: number; // 2000
  spawn?: typeof nodeSpawn;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/** Run one `podman exec` client. NEVER throws: a spawn error resolves code null. */
export function runExec(o: ExecOpts): Run {
  const killDelayMs = o.killDelayMs ?? 2000;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h: unknown) => clearTimeout(h as NodeJS.Timeout));
  const spawn = o.spawn ?? nodeSpawn;

  let closed = false; // after close: every kill path is a no-op (no stray SIGKILL)
  let child: ChildProcess | undefined;
  let settled: ((r: RunResult) => void) | undefined;
  const result = new Promise<RunResult>((resolve) => { settled = resolve; });
  let boundTimer: unknown;
  let killTimer: unknown;
  let timedOut = false;
  let aborted = false;
  const finish = (code: number | null, signal: string | null): void => {
    if (closed) return;
    closed = true;
    if (boundTimer !== undefined) clearTimer(boundTimer);
    if (killTimer !== undefined) clearTimer(killTimer);
    settled!({ code, signal, timedOut: timedOut || code === 124, aborted, stdout: "", truncated: false });
  };

  const killGroup = (sig: "SIGTERM" | "SIGKILL"): void => {
    if (child === undefined || child.pid === undefined || closed) return;
    try { process.kill(-child.pid, sig); } catch { /* already gone: init reaps asynchronously */ }
  };

  try {
    child = spawn(o.bin, [...o.argv], { detached: true, stdio: "ignore", env: o.env });
  } catch {
    finish(null, null); // a spawn error is an exec failure, never a throw
    return { result, abort: async () => {} };
  }
  const proc = child;

  // resolves on 'exit', never 'close': an fd-holding grandchild cannot hang the run
  proc.on("exit", (code, signal) => {
    if (closed) return;
    killGroup("SIGKILL"); // one best-effort sweep for strays of OUR OWN group before we let go
    finish(code, signal);
  });
  proc.on("error", () => finish(null, null)); // e.g. the bin is missing: code null, never a throw

  // the hard bound: the client NEVER outlives deadline + kill delay + 3 s
  boundTimer = setTimer(() => {
    if (closed) return;
    timedOut = true;
    killGroup("SIGKILL");
    finish(null, "SIGKILL");
  }, o.deadlineMs + killDelayMs + 3000);

  const sleepBound = (ms: number): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

  return {
    result,
    async abort(): Promise<void> {
      if (closed) return; // a no-op after close
      if (aborted) return; // idempotent
      aborted = true;
      killGroup("SIGTERM"); // the client dies in a few ms (the spike); the in-container run is bounded by its own timeout
      // [secrev m1] the hard bound STAYS ARMED: a client that ignores TERM and KILL (and
      // never emits 'exit') still settles run.result at the bound - abort never orphans it
      killTimer = setTimer(() => killGroup("SIGKILL"), killDelayMs);
      // resolves once the CLIENT is gone, bounded by the kill delay either way
      await Promise.race([result, sleepBound(killDelayMs + 1000)]);
    },
  };
}
