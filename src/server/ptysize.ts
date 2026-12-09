// Live pty size of a pane: herdr's control ALWAYS applies --cols/--rows to the pty,
// so a control start must use the pane's REAL current terminal size or every Take
// control would reset the size the pane already has. Linux only (the app already
// reads /proc for lifecycle ownership). Never throws, never logs: any failure is
// undefined and the caller falls back to its own estimate.
import { spawn } from "node:child_process";
import { existsSync, readlinkSync, statSync } from "node:fs";
import { MAX_PROCESS_PIDS, paneProcessInfo } from "./herdr/cli.ts";

const STTY_TIMEOUT_MS = 1_500; // one short-lived stty per control start
const PTS_PATH = /^\/dev\/pts\/\d+$/; // the ONLY accepted fd target: no traversal, no relative
const STTY_BIN = existsSync("/usr/bin/stty") ? "/usr/bin/stty" : "stty"; // no PATH lookup in the common case

export interface PtySize {
  cols: number;
  rows: number;
}

/** Guard for a /proc/<pid>/fd readlink target: ONLY /dev/pts/<n>. */
export function ptyPathOf(linkTarget: string): string | undefined {
  return PTS_PATH.test(linkTarget) ? linkTarget : undefined;
}

/** A pts target that is ALSO a live character device (stat injectable for tests). */
export function validPtyPath(
  linkTarget: string,
  stat: (p: string) => { isCharacterDevice(): boolean } = statSync,
): string | undefined {
  const path = ptyPathOf(linkTarget);
  if (path === undefined) return undefined;
  try {
    return stat(path).isCharacterDevice() ? path : undefined;
  } catch {
    return undefined; // the device vanished: same as no path
  }
}

/** `stty -F <pty> size` prints "rows cols": strictly two integers in 1..10000. */
export function parseSttySize(out: string): PtySize | undefined {
  const parts = out.trim().split(/\s+/);
  if (parts.length !== 2) return undefined;
  const ns = parts.map((p) => (/^\d{1,5}$/.test(p) ? Number(p) : NaN));
  if (ns.some((n) => !Number.isInteger(n) || n < 1 || n > 10_000)) return undefined;
  return { rows: ns[0]!, cols: ns[1]! };
}

/** [T10] the one stty attempt, exported for the container sizer: `stty -F <path> size`.
 *  The path is the CALLER's choice: the container sizer passes /proc/<hostpid>/fd/0, the
 *  host variant a /dev/pts/<n> - and the ptyPathOf guard is applied by the CALLERS. */
export function sttyOn(ptyPath: string): Promise<PtySize | undefined> {
  return sttySpawn(["-F", ptyPath, "size"], ["ignore", "pipe", "pipe"]);
}

/** [T10-fix m1] the container sizer's stty: the pty rides the CHILD'S STDIN as an
 *  already-opened fd - no path is re-resolved at exec time, so a pid reuse between the
 *  checks and the exec cannot redirect the device. The CALLER owns the fd and closes it. */
export function sttyOnFd(fd: number): Promise<PtySize | undefined> {
  return sttySpawn(["size"], [fd, "pipe", "pipe"]);
}

function sttySpawn(args: string[], stdio: ["ignore" | number, "pipe", "pipe"]): Promise<PtySize | undefined> {
  return new Promise((resolve) => {
    let child;
    try {
      // args array only, never a shell; minimal env; the caller guards the path/fd
      child = spawn(STTY_BIN, args, { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdio: stdio as ["ignore" | number, "pipe", "pipe"] });
    } catch {
      resolve(undefined);
      return;
    }
    let out = "";
    let done = false;
    const finish = (r: PtySize | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(undefined);
    }, STTY_TIMEOUT_MS);
    child.stdout?.on("data", (d: Buffer) => {
      out += d;
      if (out.length > 128) { // garbage stream: cut it short
        child.kill("SIGKILL");
        finish(undefined);
      }
    });
    child.on("error", () => finish(undefined));
    child.on("close", (code) => finish(code === 0 ? parseSttySize(out) : undefined));
  });
}

/**
 * The REAL current terminal size of the pane's foreground process (its controlling
 * pty via fd 0/1/2), or undefined. One process-info; at most the first 4 pids, each
 * fd tried once per distinct path, and EXACTLY ONE stty attempt per lookup - never
 * in a loop. Every failure is undefined, never a throw.
 */
export async function livePtySize(bin: string, session: string, pane: string): Promise<PtySize | undefined> {
  try {
    const pids = (await paneProcessInfo(bin, session, pane)).slice(0, MAX_PROCESS_PIDS); // the CLI already caps; a belt for the shell_pid append
    const tried = new Set<string>();
    for (const pid of pids) {
      for (const fd of ["0", "1", "2"] as const) {
        let path: string | undefined;
        try {
          path = validPtyPath(readlinkSync(`/proc/${pid}/fd/${fd}`)); // readlink throws on a closed fd
        } catch {
          continue;
        }
        if (!path || tried.has(path)) continue;
        tried.add(path);
        return await sttyOn(path); // the single stty attempt of this lookup
      }
    }
  } catch {
    /* any failure: the caller falls back to its own estimate */
  }
  return undefined;
}
