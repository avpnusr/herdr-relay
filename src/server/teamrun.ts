// The team script runner (start team spec, B4): /usr/bin/bash with an ARGUMENT ARRAY (never
// a shell), detached so the WHOLE process group can be killed, flood-safe streams (both
// consumed, stdout capped, stderr always drained and discarded), a deadline and an abort
// that both resolve only after the child is gone. Script output never reaches a log.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

export const TEAM_BASH = "/usr/bin/bash";

export interface RunOpts {
  bash?: string; // default /usr/bin/bash, named explicitly
  script: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  deadlineMs: number;
  killDelayMs?: number; // 2000
  keepStdout?: number; // bytes; default 0 = discard
  keepStderr?: number; // bytes; default 0 = discard
  spawn?: typeof nodeSpawn;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

export interface RunResult {
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr?: string; // [lc94-p20] only kept when keepStderr is set
  truncated: boolean;
}

export interface Run {
  result: Promise<RunResult>;
  abort(): Promise<void>;
}

/** Run one script as a detached process group. NEVER throws: a spawn error resolves code null. */
export function runScript(o: RunOpts): Run {
  const bash = o.bash ?? TEAM_BASH;
  const killDelayMs = o.killDelayMs ?? 2000;
  const keep = o.keepStdout ?? 0;
  const keepErr = o.keepStderr ?? 0;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h: unknown) => clearTimeout(h as NodeJS.Timeout));
  const spawn = o.spawn ?? nodeSpawn;

  let closed = false; // after close: every kill path is a no-op (no stray SIGKILL)
  let child: ChildProcess | undefined;
  let chunks: Buffer[] = []; // stdout, capped by `keep`
  let kept = 0;
  let errChunks: Buffer[] = []; // stderr, capped by `keepErr`
  let errKept = 0;
  let truncated = false;
  let settled: ((r: RunResult) => void) | undefined;
  const result = new Promise<RunResult>((resolve) => { settled = resolve; });
  let deadlineTimer: unknown;
  let killTimer: unknown;
  let timedOut = false;
  let aborted = false;
  const finish = (code: number | null, signal: string | null): void => {
    if (closed) return;
    closed = true;
    if (deadlineTimer !== undefined) clearTimer(deadlineTimer);
    if (killTimer !== undefined) clearTimer(killTimer);
    settled!({ code, signal, timedOut, aborted, stdout: Buffer.concat(chunks).toString("utf8"), stderr: Buffer.concat(errChunks).toString("utf8"), truncated });
    chunks = [];
    errChunks = [];
  };

  const killGroup = (sig: "SIGTERM" | "SIGKILL"): void => {
    if (child === undefined || child.pid === undefined || closed) return;
    try { process.kill(-child.pid, sig); } catch { /* already gone: init reaps asynchronously */ }
  };

  try {
    child = spawn(bash, [o.script, ...o.args], { detached: true, stdio: ["ignore", "pipe", "pipe"], env: o.env, cwd: "/" });
  } catch {
    finish(null, null); // a spawn error is an exec failure, never a throw
    return { result, abort: async () => {} };
  }
  const proc = child;

  // both streams are always consumed: a flood can neither block nor kill the child
  if (proc.stdout !== null && proc.stdout !== undefined) {
    proc.stdout.on("data", (d: Buffer) => {
      if (kept < keep) {
        const room = keep - kept;
        chunks.push(d.subarray(0, room));
        if (d.length > room) truncated = true;
        kept += Math.min(d.length, room);
      } else if (d.length > 0) truncated = true;
    });
  }
  if (proc.stderr !== null && proc.stderr !== undefined) {
    if (keepErr === 0) proc.stderr.resume(); // drained and discarded
    else proc.stderr.on("data", (d: Buffer) => {
      const room = keepErr - errKept;
      if (d.length > room) truncated = true;
      if (room <= 0) return;
      errChunks.push(d.subarray(0, room));
      errKept += Math.min(d.length, room);
    });
  }

  deadlineTimer = setTimer(() => {
    if (closed) return;
    timedOut = true;
    killGroup("SIGTERM");
    killTimer = setTimer(() => { killGroup("SIGKILL"); }, killDelayMs);
  }, o.deadlineMs);

  const sleepBound = (ms: number): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  const gone = (): Promise<void> =>
    new Promise<void>((resolve) => {
      const end = Date.now() + 1000; // init reaps asynchronously: poll up to 1 s
      const check = (): void => {
        if (proc.pid === undefined || closed) return resolve();
        try { process.kill(-proc.pid, 0); } catch { return resolve(); } // the group is gone
        if (Date.now() > end) return resolve(); // bounded either way
        setTimeout(check, 50);
      };
      check();
    });

  proc.on("error", () => finish(null, null));
  proc.on("close", (code, signal) => {
    if (closed) return;
    killGroup("SIGKILL"); // one best-effort sweep for strays of OUR OWN group before we let go
    finish(code, signal);
  });

  return {
    result,
    async abort(): Promise<void> {
      if (closed) return; // a no-op after close
      if (aborted) return; // idempotent
      aborted = true;
      killGroup("SIGTERM");
      if (deadlineTimer !== undefined) clearTimer(deadlineTimer);
      killTimer = setTimer(() => { killGroup("SIGKILL"); }, killDelayMs);
      // the group-gone check must not give up before the SIGKILL has had its chance (m4):
      // bound the poll by the kill delay + the 1 s gone() window
      await Promise.race([result, sleepBound(killDelayMs + 1000)]);
    },
  };
}
