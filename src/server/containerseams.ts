// [lc35] T17-fix M4: the REAL seams containersFor threads into the runtime. These are
// production code: the fs seams wrap node:fs, the runners spawn the ABSOLUTE-path
// binaries with the childEnv allowlist and a 10 s bound (code -1 on timeout), and
// unitActive reads `systemctl --user show -p ActiveState --value` through
// activeStateIsLive (an exec error counts as LIVE: never scan early on a hiccup).
import { openSync, closeSync, readSync, fstatSync, constants as fsConst } from "node:fs";
import * as fsPromises from "node:fs/promises"; // [review 3 nit] static: no per-call dynamic imports
import { readPrivateFile } from "./privatefile.ts";
import { spawn } from "node:child_process";
import type { FsSeam } from "./containerpaths.ts";
import type { FsAssets } from "./containerassets.ts";
import type { ProcFs } from "./containerproc.ts";
import { realFsAssets } from "./containerassets.ts";
import { childEnv } from "./herdr/env.ts";
import { activeStateIsLive } from "./containerunits.ts";

export const realFsSeam = (): FsSeam => ({
  realpath: async (p) => fsPromises.realpath(p),
  lstat: async (p) => (await fsPromises.lstat(p)) as never,
  mkdir: async (p, o) => { await fsPromises.mkdir(p, o as never); },
  readdir: async (p) => (await fsPromises.readdir(p)) as unknown as string[],
  opendir: async (p) => {
    const d = await fsPromises.opendir(p);
    return { read: async () => { const e = await d.read(); return e === null ? null : e.name; }, close: () => d.close() };
  },
  // [T17-fix2 N1] the fd pattern on EVERY read of a container-writable path: O_NOFOLLOW (a
  // symlink refuses), O_NONBLOCK (a planted FIFO returns at once, never wedges a libuv
  // thread), fstat must be a regular file, a 1 MiB cap - the readPrivateFile pattern
  // [T17-fix2 fix3 m1] a refusal THROWS, never '' (gitConfigSha hashes whatever it
  // gets: an empty read could MATCH a recorded empty-string baseline - the tamper
  // would be invisible). The ONE caller turns a thrown read of an EXISTING config into
  // 'tamper' (containerpaths.ts gitConfigSha).
  readFile: async (p) => { const r = readPrivateFile(p, 1024 * 1024); if (!r.ok) throw new Error(r.reason); return r.text; },
});

const PROC_CAP = 1024 * 1024;
/** [T17-fix2 BUG #1] procfs/cgroupfs/sysfs files report st_size 0: a BOUNDED LOOP UNTIL
 *  EOF (cap 1 MiB, O_RDONLY|O_NOFOLLOW|O_NONBLOCK kept, NO regular-file fstat gate -
 *  the entries are regular files with size 0); a refusal THROWS, never '' (the callers
 *  fail closed on a thrown read; an empty string would silently mismatch). */
const readProcFile = (p: string): Promise<string> =>
  new Promise((resolve, reject) => {
    let fd: number;
    try {
      fd = openSync(p, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    } catch (e) {
      reject(e);
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const buf = Buffer.alloc(64 * 1024);
        const n = readSync(fd, buf, 0, buf.length, total);
        if (n <= 0) break; // EOF
        total += n;
        if (total > PROC_CAP) { closeSync(fd); reject(new Error("too large")); return; }
        chunks.push(buf.subarray(0, n));
      }
      closeSync(fd);
      resolve(Buffer.concat(chunks).toString("utf8"));
    } catch (e) {
      try { closeSync(fd); } catch { /* never fatal */ }
      reject(e);
    }
  });

export const realProcFs = (): ProcFs => ({
  // [T17-fix2 BUG #1] the st_size read path is for the CONTAINER-WRITABLE reads (the
  // FsSeam); the PROC reads go through the bounded EOF loop above - st_size is 0 there
  readFile: readProcFile,
  readdir: async (p) => (await fsPromises.readdir(p)) as unknown as string[],
  readlink: async (p) => fsPromises.readlink(p),
  stat: async (p) => { const s = await fsPromises.stat(p); return { dev: s.dev, ino: s.ino, rdev: Number(s.rdev) }; },
  lstat: async (p) => { const s = await fsPromises.lstat(p); return { dev: s.dev, ino: s.ino, isSymbolicLink: () => s.isSymbolicLink() }; },
});

/** ONE bounded runner: the absolute binary, the argv array (never a shell), the childEnv
 *  allowlist, a 10 s bound (code -1), and an output cap. The env carries HOME=podmanHome
 *  when set (the config's rootless identity). */
export const mkRunner = (o: { bin: string; env: NodeJS.ProcessEnv; podmanHome?: string; timeoutMs?: number; maxOutput?: number }) => {
  const timeoutMs = o.timeoutMs ?? 10_000;
  const maxOutput = o.maxOutput ?? 1024 * 1024;
  const bin = o.bin;
  const env = { ...childEnv(o.env), ...(o.podmanHome !== undefined ? { HOME: o.podmanHome } : {}) };
  if (!bin.startsWith("/") || bin.includes("..")) return async () => ({ code: 1, stdout: "" }); // [T17-fix2 nit] the absolute-binary assertion is the runner's own
  return async (args: readonly string[]): Promise<{ code: number; stdout: string }> =>
    new Promise((resolve) => {
      let out = "";
      let done = false;
      let child;
      try {
        child = spawn(bin, args, { env, stdio: ["ignore", "pipe", "ignore"], detached: true }); // [nit] a group, so the kill reaches the children too
      } catch {
        resolve({ code: 1, stdout: "" });
        return;
      }
      const killGroup = (): void => { try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* already gone */ } } };
    const timer = setTimeout(() => { if (!done) { done = true; killGroup(); resolve({ code: -1, stdout: out }); } }, timeoutMs);
      child.stdout?.on("data", (d: Buffer) => {
        out += d;
        if (out.length > maxOutput && !done) { done = true; clearTimeout(timer); killGroup(); resolve({ code: -1, stdout: out }); }
      });
      child.on("error", () => { if (!done) { done = true; clearTimeout(timer); resolve({ code: 1, stdout: "" }); } });
      child.on("close", (code2) => { if (!done) { done = true; clearTimeout(timer); resolve({ code: code2 ?? 1, stdout: out }); } });
    });
};

/** openPty for the pane sizer: O_RDONLY|O_NONBLOCK|O_NOCTTY on the /proc fd link, the
 *  rdev from the FD's fstat, close in the caller's finally. */
/** [T17-fix2 fix3 P1] the REAL pre-flight `exists`: an X_OK access on an ABSOLUTE
 *  path - an executable file answers true, a non-executable or a missing one false
 *  (F_OK would pass a present-but-unrunnable helper). */
export const realExistsX = async (p: string): Promise<boolean> => {
  if (!p.startsWith("/")) return false; // a bare name is the pre-flight's PATH job, never a cwd guess
  try { await fsPromises.access(p, fsConst.X_OK); return true; } catch { return false; }
};

/** [T17-fix2 fix3] the proxy script is READ by node (`-- <nodeBin> <script> ...`), never
 *  executed: its pre-flight gate is READABILITY (R_OK), not X_OK. */
export const realReadable = async (p: string): Promise<boolean> => {
  if (!p.startsWith("/")) return false;
  try { await fsPromises.access(p, fsConst.R_OK); return true; } catch { return false; }
};

export const realOpenPty = async (hostPid: number): Promise<{ fd: number; rdev: number } | undefined> => {
  let fd: number;
  try {
    fd = openSync(`/proc/${hostPid}/fd/0`, fsConst.O_RDONLY | fsConst.O_NONBLOCK | fsConst.O_NOCTTY);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    return { fd, rdev: Number(st.rdev) };
  } catch {
    try { closeSync(fd); } catch { /* never fatal */ }
    return undefined;
  }
};

export const realClose = (fd: number): void => {
  try { closeSync(fd); } catch { /* never fatal */ }
};

/** unitActive: `systemctl --user show -p ActiveState --value -- <unit>` -> activeStateIsLive. */
export const mkUnitActive = (o: { systemctlBin: string; env: NodeJS.ProcessEnv }) => {
  const run = mkRunner({ bin: o.systemctlBin, env: o.env });
  return async (unit: string): Promise<boolean> => {
    const r = await run(["--user", "show", "-p", "ActiveState", "--value", "--", unit]);
    return activeStateIsLive(r.stdout.trim());
  };
};

