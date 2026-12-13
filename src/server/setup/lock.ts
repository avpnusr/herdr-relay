// [lc41] T2 + secrev m2: the lock (decision 5). The BASH door takes `flock -n 9` on
// <cfgdir>/.setup.lock and exports HERDR_SETUP_LOCK_FD=9; the fd is inherited by the
// exec'd wizard and the kernel releases it on death (no stale-lock logic). The mutating
// commands verify the fd still names THE lock: realpath(/proc/self/fd/9) equals
// realpath(configDir)/.setup.lock EXACTLY and the fd's INODE equals the lock file's
// (fstat vs lstat) - a forged HERDR_SETUP_LOCK_FD with another file at fd 9 fails, and
// a deleted lock fails (the readlink target dangles, "(deleted)" never matches).
import type { SetupFs } from "./types.ts";

export async function lockHeld(fs: SetupFs, env: NodeJS.ProcessEnv, configDir: string): Promise<boolean> {
  if (env.HERDR_SETUP_LOCK_FD !== "9") return false; // the door pins fd 9
  let target: string;
  try {
    target = await fs.realpath("/proc/self/fd/9");
  } catch {
    return false; // no fd, or the lock file was deleted: the readlink dangles
  }
  const dir = await fs.realpath(configDir).catch(() => undefined);
  if (dir === undefined) return false;
  if (target !== `${dir}/.setup.lock`) return false; // EXACTLY the lock path (not a suffix)
  if (fs.fstatFd === undefined) return true; // a seam without fd stats: the path compare stands
  const fdSt = await fs.fstatFd(9).catch(() => undefined);
  const fileSt = await fs.lstat(`${dir}/.setup.lock`).catch(() => undefined);
  if (fdSt === undefined || fileSt === undefined) return false;
  return fdSt.ino === fileSt.ino; // the fd IS the file at that path (not a replaced lock)
}
