// [lc35] T9a: the pure container parsers - resolveInit + containerOwns. Every fs access
// goes through the ProcFs seam (tests build temp /proc trees). NEVER a /proc/<pid>/root
// path anywhere (A2: it is an escape hatch); the in-container facts are read through the
// init's OWN /proc entries (<pid>/net/unix, <pid>/cgroup) and the host's cgroupfs.
// NOTE (A3 item 5): the socket inode seen in the container's /proc/<pid>/net/unix is the
// CONTAINER's namespace inode - it deliberately differs from the fstat ino of the host's
// pinned file and the two are NEVER compared.
import { unixInodesFor } from "./lifecycle.ts";

export interface ProcFs {
  readFile(p: string): Promise<string>;
  readdir(p: string): Promise<string[]>;
  readlink(p: string): Promise<string>;
  /** [T10] the pane-size pty check: a FOLLOWING stat - /proc/<pid>/fd/0 resolves to the
   *  target device, `rdev` = its device number (0 for regular files/dirs; the real impl
   *  passes st_rdev). This is a stat only (no read/write/connect through it). */
  stat(p: string): Promise<{ dev: number; ino: number; rdev: number }>;
  /** [T10-fix nit] the TOCTOU leaf compare: an LSTAT - never follows the leaf symlink, so
   *  a symlinked mount point reads as a symlink (the mismatch fires), never as the host
   *  file's dev:ino. The two seams are SEPARATE on purpose: T17 cannot satisfy one by
   *  breaking the other. */
  lstat(p: string): Promise<{ dev: number; ino: number; isSymbolicLink(): boolean }>;
}

/** The resolved container init: its pid and its libpod scope cgroup path (the 0:: value). */
export interface InitInfo {
  pid: number;
  /** the `0::` cgroup path of the container, ending in libpod-<id>.scope. */
  scope: string;
}

/** The narrow `podman inspect --format` output: only these fields ever leave podman. */
export interface InspectInfo {
  id: string;
  pid: number;
  labels: Record<string, string>;
  mounts: { source: string; destination: string }[];
}

/**
 * Resolve the container init ONLY when every identity fact matches: the session label,
 * the instance label (the live service's container differs), a mount with the EXACT
 * session-dir source at the in-container destination, and a `0::` cgroup line ending in
 * `libpod-<id>.scope` for the INSPECTED id - a reused pid shows another container's
 * scope and fails. Any missing field or read error -> undefined (fail closed).
 */
export async function resolveInit(
  inspect: InspectInfo,
  expect: { name: string; instance: string; sessionDirSource: string },
  fs: ProcFs,
): Promise<InitInfo | undefined> {
  if (inspect.labels["herdr-webui.session"] !== expect.name) return undefined;
  if (inspect.labels["herdr-webui.instance"] !== expect.instance) return undefined;
  const dst = `/cfg/herdr/sessions/${expect.name}`;
  if (!inspect.mounts.some((m) => m.destination === dst && m.source === expect.sessionDirSource)) return undefined;
  const cg = await fs.readFile(`/proc/${inspect.pid}/cgroup`).catch(() => undefined);
  if (cg === undefined) return undefined;
  const line = cg.split("\n").find((l) => l.startsWith("0::"));
  if (line === undefined) return undefined;
  const scope = line.slice(3);
  // [T9-fix nit] the debugger's REAL shape: 0::/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-<64hex>.scope
  // - it ENDS in /libpod-<id>.scope, NO /container suffix; the strict endsWith stays
  if (!scope.endsWith(`/libpod-${inspect.id}.scope`)) return undefined; // a reused pid: another container's scope
  return { pid: inspect.pid, scope };
}

/**
 * The container ownership proof: the IN-CONTAINER socket path (never a host path) must
 * have EXACTLY ONE listening row (flags 00010000, state 01) in the container's own unix
 * table (/proc/<init>/net/unix), and that inode must be held by a pid of the container's
 * scope (cgroup.procs) through an open fd. Zero rows, two rows, a holder outside the
 * scope, a connected-only row, or any read error -> false.
 */
export async function containerOwns(socket: string, init: InitInfo, fs: ProcFs): Promise<boolean> {
  const unix = await fs.readFile(`/proc/${init.pid}/net/unix`).catch(() => undefined);
  if (unix === undefined) return false;
  const inodes = unixInodesFor(unix, socket); // listening rows for the EXACT path (spaces in a decoy path never match)
  if (inodes.length !== 1) return false; // zero or two: ambiguity is a refusal
  const ino = inodes[0];
  const procs = await fs.readFile(`/sys/fs/cgroup${init.scope}/cgroup.procs`).catch(() => undefined);
  if (procs === undefined) return false;
  const pids = procs.split(/\s+/).filter((p) => /^\d+$/.test(p));
  // [T9-fix m3] the fd walk is BOUNDED: 4096 fds per pid (the argv pins --ulimit
  // nofile=4096:4096), 16k links in total - a hostile fd table cannot wedge the proof
  let total = 0;
  for (const pid of pids) {
    const fds = await fs.readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
    if (fds.length > 4096) return false; // over the ulimit: something is wrong, refuse
    for (const fd of fds) {
      if (++total > 16_384) return false;
      const link = await fs.readlink(`/proc/${pid}/fd/${fd}`).catch(() => undefined);
      if (link === `socket:[${ino}]`) return true; // held by a scope pid
    }
  }
  return false;
}

// [lc35] T10: the pane size of a container session. The pane's pid is a CONTAINER-namespace
// pid; stty needs the HOST path of the pty, so the host pid is found through the NSpid
// chain of the SCOPE's pids ONLY - a host process that happens to carry the same numeric
// pid is never consulted (the mapping never walks /proc/<ctr-pid>). The container-level
// index comes from the INIT's own NSpid field count (a nested namespace maps at the
// container level, NOT the last field). Exactly ONE stty attempt per lookup, on
// /proc/<hostpid>/fd/0, and only after the fd is a character device in the pty major
// range. NEVER the host variant; any failure -> undefined (the caller's estimate).
import type { PtySize } from "./ptysize.ts";

/** The default pty check: the character device's major (the legacy low encoding covers
 *  136..143) must be a pts/ptmx range. Injected as o.isPtyMajor so the tests fake it. */
export const isPtyMajorDefault = (rdev: number): boolean => {
  const major = (rdev >> 8) & 0xfff;
  return major >= 136 && major <= 143;
};

export interface ContainerPaneDeps {
  init: InitInfo;
  fs: ProcFs;
  /** herdr's pane process-info THROUGH the reach: the CONTAINER-namespace pids. */
  processInfo(session: string, pane: string): Promise<number[]>;
  /** [T10-fix m1] CHECK-THEN-OPEN: open /proc/<hostpid>/fd/0 ONCE
   *  (O_RDONLY|O_NONBLOCK|O_NOCTTY) and fstat THAT fd - the rdev comes from the opened
   *  fd, not from a later re-resolution of the path (a reused pid cannot redirect it). */
  openPty(hostPid: number): Promise<{ fd: number; rdev: number } | undefined>;
  /** The one stty attempt: the OPENED fd rides the child's stdio ([fd, pipe, pipe]) -
   *  no -F path is re-resolved at exec time. */
  stty(fd: number): Promise<PtySize | undefined>;
  /** Closes the opened fd when the lookup is done (a throw never leaks it). */
  close(fd: number): void;
  isPtyMajor(rdev: number): boolean;
}

const nspidOf = (status: string): number[] | undefined => {
  const m = /^NSpid:\s*(.*)$/m.exec(status);
  if (m === null) return undefined;
  const fields = m[1]!.trim().split(/\s+/).map(Number);
  return fields.every((n) => Number.isSafeInteger(n) && n > 0) ? fields : undefined;
};

export async function containerPaneSize(session: string, pane: string, o: ContainerPaneDeps): Promise<PtySize | undefined> {
  try {
    // the init's own NSpid chain fixes the container-level index: field count - 1
    const initStatus = await o.fs.readFile(`/proc/${o.init.pid}/status`);
    const initNspid = nspidOf(initStatus);
    if (initNspid === undefined || initNspid.length < 2) return undefined; // no container level: not our shape
    const idx = initNspid.length - 1;
    // the container pids of the pane (herdr's list, capped at the first 4: one stty attempt total)
    const ctrPids = (await o.processInfo(session, pane)).slice(0, 4);
    if (ctrPids.length === 0) return undefined;
    // the HOST pids: the scope's cgroup.procs ONLY - never the container pid's own /proc entry.
    // [T10-fix m2] ONE pass builds the ctr->host map, capped at the first 1024 procs and
    // stopping as soon as every wanted container pid is found: never 4 x |procs| status reads
    const procs = await o.fs.readFile(`/sys/fs/cgroup${o.init.scope}/cgroup.procs`);
    const hostPids = procs.split(/\s+/).filter((p) => /^\d+$/.test(p)).slice(0, 1024);
    const wanted = new Set(ctrPids.filter((c) => Number.isSafeInteger(c) && c > 0));
    const hostOf = new Map<number, number>(); // ctr pid -> host pid
    for (const host of hostPids) {
      if (hostOf.size === wanted.size) break; // all found: stop reading
      const hp = Number(host);
      const st = await o.fs.readFile(`/proc/${hp}/status`).catch(() => undefined);
      if (st === undefined) continue;
      const fields = nspidOf(st);
      if (fields === undefined || fields.length <= idx) continue;
      const ctr = fields[idx]!;
      if (wanted.has(ctr) && !hostOf.has(ctr)) hostOf.set(ctr, hp); // the container-level match, not the last field
    }
    for (const ctr of ctrPids) {
      const hp = hostOf.get(ctr);
      if (hp === undefined) continue;
      // [T10-fix m1] CHECK-THEN-OPEN: the magic link is opened ONCE (O_RDONLY|O_NONBLOCK|
      // O_NOCTTY) and fstat'd on THAT fd; the major check runs on the opened fd's rdev
      const opened = await o.openPty(hp);
      if (opened === undefined) continue;
      try {
        if (!o.isPtyMajor(opened.rdev)) continue; // a pipe/file/real tty: not a pty
        // the re-check AFTER the open: hp must still be in the scope with the SAME NSpid
        // mapping - a pid reused or re-homed between the check and the open is caught
        // HERE, before any byte reaches the device. cgroup.procs is RE-READ here (the
        // map pass's list may be stale by now).
        const st2 = await o.fs.readFile(`/proc/${hp}/status`).catch(() => undefined);
        if (st2 === undefined) continue;
        const fields2 = nspidOf(st2);
        if (fields2 === undefined || fields2.length <= idx || fields2[idx] !== ctr) continue;
        const scopeProcs = await o.fs.readFile(`/sys/fs/cgroup${o.init.scope}/cgroup.procs`).catch(() => undefined);
        if (scopeProcs === undefined || !scopeProcs.split(/\s+/).includes(String(hp))) continue; // no longer a scope pid
        return await o.stty(opened.fd); // the ONE attempt: the fd rides stdio, no -F path
      } finally {
        o.close(opened.fd); // never leaked, also on a throw
      }
    }
  } catch {
    /* any failure: the caller falls back to its own estimate */
  }
  return undefined;
}
