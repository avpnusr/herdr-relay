// The reach primitives ([lc35] T6, per A2): the PIN and the reach root. `pinSocket`
// opens the socket path with O_PATH|O_NOFOLLOW and fstats THE FD: on a symlink the open
// SUCCEEDS (no ELOOP with O_PATH) and the fstat yields S_IFLNK - THAT branch is the
// refusal, race-free (the kernel cannot swap the inode under an open fd). `connect()`
// goes through `/proc/self/fd/<n>` - the absolute-symlink escape (measured 147/1000 in
// the spike) is closed. `createReachRoot` builds the per-session synthetic root and
// hard-links the pinned sockets into it with a child `ln -L /proc/self/fd/3 <dst>`:
// /proc/self/fd/3 is a magic link to the OPEN file, linkat(AT_SYMLINK_FOLLOW) links THAT
// inode, and a path swap afterwards cannot redirect it - the temp+lstat(ino) check is
// belt-and-braces, not the primary defence. Stale links answer ECONNREFUSED: safe.
import { spawn } from "node:child_process";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, unlinkSync, constants as fsConst } from "node:fs";
import { join } from "node:path";
import { isSessionName } from "./ids.ts";
import { trustedReachDataDir } from "./herdr/cli.ts";

// O_PATH is NOT in node's fs.constants on this build: hard-coded with the Linux value.
// A row fails if the flag is silently dropped: without it no socket can be opened at all
// (the real-socket row fails with ENXIO), so the flag cannot vanish quietly.
const O_PATH = 0o10000000;
const S_IFMT = 0o170000;
const S_IFSOCK = 0o140000;
const S_IFLNK = 0o120000;

export interface PinDeps {
  open(path: string, flags: number): number;
  fstat(fd: number): { mode: number; uid: number; ino?: number };
  close(fd: number): void;
}

const realDeps = (): PinDeps => ({
  open: (p, flags) => openSync(p, flags),
  fstat: (fd) => fstatSync(fd),
  close: (fd) => closeSync(fd),
});

export interface PinnedSocket {
  /** The connect path: /proc/self/fd/<n> (the fd IS the socket inode). */
  path: string;
  /** The fstat ino of the pinned socket (the hub's instance check). */
  ino: number;
  release(): void;
}

/**
 * Pin one unix socket: O_PATH|O_NOFOLLOW (a symlink refuses race-free), fstat must be a
 * SOCKET owned by us. `connect()` through /proc/self/fd/<n> reaches the ORIGINAL inode
 * even if the path is swapped afterwards. undefined = refused; release() closes once.
 */
export function pinSocket(hostPath: string, deps: PinDeps = realDeps()): PinnedSocket | undefined {
  let fd: number;
  try {
    fd = deps.open(hostPath, O_PATH | fsConst.O_NOFOLLOW);
  } catch {
    return undefined; // missing
  }
  let st: { mode: number; uid: number; ino?: number } | undefined;
  try {
    st = deps.fstat(fd);
  } catch {
    deps.close(fd);
    return undefined;
  }
  if ((st.mode & S_IFMT) === S_IFLNK) {
    deps.close(fd);
    return undefined; // THE symlink refusal: O_PATH opens the link itself, the fstat names it
  }
  if ((st.mode & S_IFMT) !== S_IFSOCK || st.uid !== (process.getuid?.() ?? -1)) {
    deps.close(fd);
    return undefined; // a regular file, a directory, a FIFO, a foreign socket
  }
  let released = false;
  return {
    path: `/proc/self/fd/${fd}`,
    ino: st.ino ?? 0,
    release() {
      if (released) return;
      released = true;
      try {
        deps.close(fd);
      } catch {
        /* already closed */
      }
    },
  };
}

/** The reach dir of one session: <dataDir>/r/<8 hex>. [BUG #6] the one-letter dir keeps
 * the reach SOCKET path under sun_path (107) for every legal name. */
export const reachDir = (dataDir: string, hex: string): string => join(dataDir, "r", hex);

/**
 * Create the per-session synthetic root and hard-link the pinned sockets into it:
 * `<reach>/herdr/sessions/<name>/herdr.sock` (+ herdr-client.sock). The link is made from
 * the PINNED FD by a child `ln -L /proc/self/fd/<n> <dst>` (the fd inherited as fd 3+,
 * argv array, no shell); node has no linkat-by-fd. Dirs 0700. Resolves false on any
 * failure (begin then answers failed).
 */
export async function createReachRoot(o: {
  dataDir: string; // [r2] ignored when the TRUSTED data dir is set (always, in production): the reach dir derives from the trusted one
  hex: string; // 8 hex of sha256(instance+name)
  name: string;
  sessionDir: string; // the container session's REAL dir (the socket's home)
  sockets: readonly string[]; // the socket FILE NAMES inside sessionDir (herdr.sock, herdr-client.sock)
}): Promise<{ ok: true; root: string } | { ok: false }> {
  const dataDir = trustedReachDataDir() ?? o.dataDir;
  if (!/^[0-9a-f]{8}$/.test(o.hex)) return { ok: false };
  if (!isSessionName(o.name)) return { ok: false };
  if (!o.sockets.every((x) => x === "herdr.sock" || x === "herdr-client.sock") || o.sockets.length === 0) return { ok: false };
  const root = reachDir(dataDir, o.hex);
  const target = join(root, "herdr", "sessions", o.name);
  let levelsOk = false; // set once every level passed the lstat checks: only then may a
  // failure remove the root (a symlinked level means `<root>` may live at the symlink's
  // target, and rmSync would recurse into a dir we do not own). The removal uses the SAME
  // trusted dataDir the root derives from [batch-3 M3] - a caller-chosen o.dataDir must
  // never point a recursive rmSync.
  const fail = (): { ok: false } => {
    if (levelsOk) removeReachRoot(dataDir, o.hex);
    return { ok: false };
  };
  try {
    // [T6-fix2 O6] every EXISTING level is lstat-checked top-down BEFORE anything is
    // created (dir, our uid, 0700, realpath === itself: a planted symlink at any level is
    // refused and NOTHING is created at its target); only then is each MISSING level made
    // NON-recursively with mode 0700
    const levels = [join(dataDir, "r"), root, join(root, "herdr"), join(root, "herdr", "sessions"), target];
    for (const d of levels) {
      let st;
      try { st = lstatSync(d); } catch { st = undefined; }
      if (st !== undefined) {
        if (!st.isDirectory() || st.uid !== (process.getuid?.() ?? -1) || (st.mode & 0o777) !== 0o700 || realpathSync(d) !== d) return fail();
      } else {
        try { mkdirSync(d, { mode: 0o700 }); } catch { return fail(); } // non-recursive: the parent must exist
      }
    }
    levelsOk = true;
  } catch {
    return fail();
  }
  try {
    for (const sock of o.sockets) {
      const pinned = pinSocket(join(o.sessionDir, sock));
      if (pinned === undefined) return fail(); // a planted symlink or a missing socket: never linked
      const dst = join(target, sock); // a stale link from an earlier start is REPLACED by the atomic rename below (re-link after every start and on a reconnect failure, T9b); it holds the OLD inode and answers ECONNREFUSED - never hostile
      // The ln child follows the fd's MAGIC LINK, which names the pinned inode: a path
      // swap cannot redirect it. The temp + lstat(ino) check below is the belt: the link
      // goes to a TEMP name first, is verified (a real socket, our uid, the SAME ino as
      // the pinned fd), and only then renamed into place.
      const fdNum = Number(pinned.path.split("/").at(-1));
      const temp = `${dst}.new-${fdNum}`;
      let linked = false;
      try { // [T6-fix m1] the pinned fd is released on EVERY path (refusals too: no EMFILE pile-up)
        try { unlinkSync(temp); } catch { /* not there */ }
        await new Promise<void>((resolve, reject) => {
          const child = spawn("/bin/ln", ["-L", "/proc/self/fd/3", temp], {
            stdio: ["ignore", "ignore", "ignore", fdNum], // the pinned socket as the child's fd 3
            env: { PATH: "/usr/bin:/bin" },
          });
          child.on("error", reject);
          child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("link"))));
        });
        linked = true;
        const st = lstatSync(temp);
        if (!st.isSocket() || st.uid !== (process.getuid?.() ?? -1) || st.ino !== pinned.ino) {
          unlinkSync(temp);
          return fail(); // the belt-and-braces check: the link does not name the pinned inode
        }
        renameSync(temp, dst); // atomically into place (a stale link is replaced)
      } catch {
        if (linked) { try { unlinkSync(temp); } catch { /* already gone */ } }
        return fail();
      } finally {
        pinned.release();
      }
    }
    return { ok: true, root };
  } catch {
    return fail();
  }
}

/** Remove the reach root of one session (a no-follow walk: the container never writes there, but never follow anyway). */
export function removeReachRoot(dataDir: string, hex: string): void {
  const root = reachDir(dataDir, hex);
  try {
    const st = lstatSync(root);
    if (st.isDirectory()) rmSync(root, { recursive: true, force: true }); // the reach dir is host-owned, 0700, no container control
  } catch {
    /* already gone */
  }
}
