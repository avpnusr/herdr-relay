// The team-script trust check (start team spec): the FIRST failing reason why the owner's
// chosen script dir, its templates and the persona files cannot be run. A hostile or
// half-replaced checkout must be refused BEFORE anything is executed with these files.
// The sticky-bit exception exists ONLY for ANCESTORS of the script dir owned by root
// (like /tmp): a pathDirs entry may never be group/world-writable, sticky or not.
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export type TrustFail = "dir" | "script" | "lib" | "templates" | "persona" | "path";

export interface TrustStat {
  uid: number;
  mode: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
export interface TrustFs {
  lstat(p: string): Promise<TrustStat>;
  realpath(p: string): Promise<string>;
  /** the templates walk needs a listing; the default fs wraps node:fs/promises */
  readdir?(p: string): Promise<string[]>;
}

export const TEAM_SCRIPT = "herdr-team-full.sh";
export const TEAM_LIB = "lib/herdr-team-lib.sh";
export const TEAM_TEMPLATES = "templates";

const WRITE_BITS = 0o022; // group or world write
const STICKY = 0o1000;

interface StatOk { ok: true; st: TrustStat }
type StatResult = StatOk | { ok: false; missing: boolean };

const isErr = (e: unknown, code: string): boolean => typeof e === "object" && e !== null && (e as NodeJS.ErrnoException).code === code;

async function statOf(fs: TrustFs, p: string): Promise<StatResult> {
  try {
    return { ok: true, st: await fs.lstat(p) };
  } catch (e) {
    return { ok: false, missing: isErr(e, "ENOENT") };
  }
}

/** A single entry: root or our uid, and (unless stickyRoot) no group/world write. */
const entryOk = (st: TrustStat, uid: number, stickyRoot: boolean): boolean => {
  if (st.uid !== 0 && st.uid !== uid) return false;
  if ((st.mode & WRITE_BITS) !== 0) {
    if (stickyRoot && st.uid === 0 && (st.mode & STICKY) !== 0) return true; // a /tmp-like ROOT-owned sticky ancestor
    return false;
  }
  return true;
};

/** Every component from / down to dir. dir itself never gets the sticky exception. */
async function chainOk(fs: TrustFs, dir: string, uid: number): Promise<boolean> {
  const parts = dir.split("/").filter((x) => x !== "");
  let cur = "";
  for (let i = 0; i < parts.length; i++) {
    cur = `${cur}/${parts[i]}`;
    const r = await statOf(fs, cur);
    if (!r.ok || !r.st.isDirectory()) return false;
    const isDirItself = i === parts.length - 1;
    if (!entryOk(r.st, uid, !isDirItself)) return false;
  }
  return true;
}

/** templates/ walked recursively: every file and dir root-or-uid, no write bits, no symlinks. */
async function templatesOk(fs: TrustFs, root: string, uid: number): Promise<boolean> {
  const r = await statOf(fs, root);
  if (!r.ok || !r.st.isDirectory() || r.st.isSymbolicLink()) return false;
  if (!entryOk(r.st, uid, false)) return false;
  // walk with lstat only (never follow a symlink); breadth-first, no cycles because symlinks fail
  const queue: string[] = [root];
  let guard = 0;
  while (queue.length > 0) {
    const dir = queue.shift()!;
    let names: string[];
    try {
      names = await readdirNames(fs, dir);
    } catch {
      return false;
    }
    for (const name of names) {
      if ((guard += 1) > 4096) return false; // bounded: a hostile deep tree cannot hang the check
      const p = join(dir, name);
      const e = await statOf(fs, p);
      if (!e.ok) return false;
      const st = e.st;
      if (st.isSymbolicLink()) return false; // no symlinks anywhere under templates
      if (!entryOk(st, uid, false)) return false;
      if (st.isDirectory()) queue.push(p);
      else if (!st.isFile()) return false;
    }
  }
  return true;
}

const readdirNames = async (fs: TrustFs, p: string): Promise<string[]> => {
  if (fs.readdir !== undefined) return fs.readdir(p);
  return (await import("node:fs/promises")).readdir(p);
};

/** A persona chain: home down to the file, owned by uid ONLY, never group/world-writable. */
async function personaOk(fs: TrustFs, home: string, file: string, uid: number): Promise<boolean> {
  const rel = file.startsWith(`${home}/`) ? file.slice(home.length + 1) : "";
  if (rel === "" || rel.split("/").some((x) => x === "" || x === "..")) return false; // not under home
  const homeStat = await statOf(fs, home);
  if (!homeStat.ok || !homeStat.st.isDirectory()) return false;
  if (homeStat.st.uid !== uid || (homeStat.st.mode & WRITE_BITS) !== 0) return false; // home itself: uid only
  const parts = rel.split("/");
  let cur = home;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = `${cur}/${parts[i]}`;
    const r = await statOf(fs, cur);
    if (!r.ok || !r.st.isDirectory()) return false;
    if (r.st.uid !== uid || (r.st.mode & WRITE_BITS) !== 0) return false; // uid ONLY, not root
  }
  const f = await statOf(fs, file);
  if (!f.ok) return false;
  if (!f.st.isFile() || f.st.isSymbolicLink()) return false;
  if (f.st.uid !== uid || (f.st.mode & WRITE_BITS) !== 0) return false;
  return true;
}

export async function checkTeamTrust(o: {
  dir: string;
  pathDirs: readonly string[];
  home?: string;
  personaFiles?: readonly string[];
  uid: number;
  fs?: TrustFs;
}): Promise<{ ok: true } | { ok: false; reason: TrustFail }> {
  const fs = o.fs ?? { lstat, realpath: (p: string) => realpath(p) };
  const uid = o.uid;

  // dir: realpath identity and a clean ancestor chain (sticky only for root-owned ancestors)
  let real: string;
  try {
    real = await fs.realpath(o.dir);
  } catch {
    return { ok: false, reason: "dir" };
  }
  if (real !== o.dir) return { ok: false, reason: "dir" };
  if (!(await chainOk(fs, o.dir, uid))) return { ok: false, reason: "dir" };

  // the script: a regular file, not a symlink, clean owner and mode
  const scriptPath = join(o.dir, basename(TEAM_SCRIPT));
  {
    const r = await statOf(fs, scriptPath);
    if (!r.ok || !r.st.isFile() || r.st.isSymbolicLink()) return { ok: false, reason: "script" };
    if (!entryOk(r.st, uid, false)) return { ok: false, reason: "script" };
  }

  // the lib: a clean DIRECTORY first (M2), then the regular file inside it (never a symlink)
  const libPath = join(o.dir, TEAM_LIB);
  {
    const rd = await statOf(fs, dirname(libPath));
    if (!rd.ok || !rd.st.isDirectory() || rd.st.isSymbolicLink()) return { ok: false, reason: "lib" };
    if (!entryOk(rd.st, uid, false)) return { ok: false, reason: "lib" };
  }
  {
    const r = await statOf(fs, libPath);
    if (!r.ok || !r.st.isFile() || r.st.isSymbolicLink()) return { ok: false, reason: "lib" };
    if (!entryOk(r.st, uid, false)) return { ok: false, reason: "lib" };
  }

  // templates/: a directory, walked recursively, no symlinks
  if (!(await templatesOk(fs, join(o.dir, TEAM_TEMPLATES), uid))) return { ok: false, reason: "templates" };

  // personas: the chain from home down is uid-only and never group/world-writable
  if (o.personaFiles !== undefined) {
    if (o.home === undefined) return { ok: false, reason: "persona" }; // (m2) no home: nothing is trusted
    for (const f of o.personaFiles) {
      if (!(await personaOk(fs, o.home, f, uid))) return { ok: false, reason: "persona" };
    }
  }

  // pathDirs: after realpath, root-or-uid and NO write bit, sticky or not; ENOENT skipped
  for (const entry of o.pathDirs) {
    let realEntry: string;
    try {
      realEntry = await fs.realpath(entry);
    } catch (e) {
      if (isErr(e, "ENOENT")) continue; // a missing dir on PATH is fine
      return { ok: false, reason: "path" };
    }
    const r = await statOf(fs, realEntry);
    if (!r.ok) {
      if (r.missing) continue; // a PATH entry that does not exist: fine (the shell would skip it too)
      return { ok: false, reason: "path" };
    }
    if (!r.st.isDirectory()) return { ok: false, reason: "path" };
    if (!entryOk(r.st, uid, false)) return { ok: false, reason: "path" }; // no sticky exception here
    // the entry's ANCESTORS too (m1): the same chain rule, sticky only for root-owned ancestors
    if (!(await chainOk(fs, realEntry, uid))) return { ok: false, reason: "path" };
  }

  return { ok: true };
}
