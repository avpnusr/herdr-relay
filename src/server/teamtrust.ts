// The team-script trust check (start team spec): the FIRST failing reason why the owner's
// chosen script dir, its templates and the persona files cannot be run. A hostile or
// half-replaced checkout must be refused BEFORE anything is executed with these files.
// The sticky-bit exception exists ONLY for ANCESTORS of the script dir owned by root
// (like /tmp): a pathDirs entry may never be group/world-writable, sticky or not.
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readTeam, type Team } from "./queuefile.ts";
import { createMemberStore } from "./memberstore.ts";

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

/** [lc94-p4b] The ONE gate before any team script verb the server runs and before seeding/adopting a record:
 *  host sessions only, the script/lib/templates trust chain, persona files (catalogue roles from state + record),
 *  the realpath passed as dir (the caller must use `real` for readTeam/install dirs), the runtime overlap predicate
 *  on that realpath, state only through readTeam, and owner+mode of the record's prompt files and prompts/ dir. */
export type GateFail = TrustFail | "host" | "overlap" | "state" | "record" | "prompts";

export interface GateTeamOpts {
  host: boolean;
  /** the trusted script/lib/templates dir (teamSetupDir); defaults to projectDir when omitted */
  dir: string;
  /** the project dir readTeam/state.json and the record belong to (defaults to dir) */
  projectDir?: string;
  pathDirs: readonly string[];
  uid: number;
  home?: string;
  personaFiles?: readonly string[];
  session?: string;
  teamsDir?: string;
  /** catalogue roles: state role keys (through state.rename) pick their persona file to trust */
  catalog?: readonly { key: string; persona: string }[];
  /** true = state.json must be valid; false = a MISSING state is allowed (team start), an INVALID one still refused */
  requireState?: boolean;
  fs?: TrustFs;
  overlaps?: (real: string) => boolean;
}

const PERSONA_NAME_RE = /^[a-z][a-z0-9-]{0,40}$/;

export async function gateTeam(o: GateTeamOpts): Promise<{ ok: true; real: string; state?: Team } | { ok: false; reason: GateFail }> {
  if (o.host !== true) return { ok: false, reason: "host" };
  const f: TrustFs = o.fs ?? { lstat: async (p) => lstat(p), realpath: async (p) => realpath(p) };
  let trustReal: string;
  try {
    trustReal = await f.realpath(o.dir);
  } catch {
    return { ok: false, reason: "dir" };
  }
  if (typeof trustReal !== "string" || trustReal.length === 0 || trustReal[0] !== "/") return { ok: false, reason: "dir" };
  let real: string;
  if (o.projectDir !== undefined) {
    try {
      real = await f.realpath(o.projectDir);
    } catch {
      return { ok: false, reason: "dir" };
    }
    if (typeof real !== "string" || real.length === 0 || real[0] !== "/") return { ok: false, reason: "dir" };
  } else {
    real = trustReal;
  }
  if (o.overlaps !== undefined && o.overlaps(real)) return { ok: false, reason: "overlap" };

  const basePersonas = [...(o.personaFiles ?? [])];
  const base = await checkTeamTrust({
    dir: o.dir, pathDirs: o.pathDirs, uid: o.uid, // configured path: checkTeamTrust refuses a symlinked teamSetupDir
    ...(basePersonas.length > 0 ? { home: o.home, personaFiles: basePersonas } : {}),
    fs: o.fs,
  });
  if (!base.ok) return { ok: false, reason: base.reason };

  let state: Team | undefined;
  if (o.session !== undefined) {
    const st = readTeam(real, o.session, { uid: o.uid });
    if (st.ok) state = st;
    else {
      let exists = true;
      try {
        await f.lstat(`${real}/.herdr-team/state.json`);
      } catch (e) {
        exists = !(isErr(e, "ENOENT"));
      }
      if (exists || o.requireState !== false) return { ok: false, reason: "state" };
    }
  }

  const extraPersonas = new Set<string>();
  let personaBad = false;
  const addPersona = (persona: unknown): void => {
    if (typeof persona !== "string" || !PERSONA_NAME_RE.test(persona) || o.home === undefined) { personaBad = true; return; }
    extraPersonas.add(`${o.home}/.pi/agent/agents/${persona}.md`);
  };
  if (state !== undefined) {
    const inverse = new Map<string, string>();
    for (const [orig, next] of Object.entries(state.rename ?? {})) inverse.set(next, orig);
    for (const key of Object.keys(state.roles)) {
      const orig = inverse.get(key) ?? key;
      const c = o.catalog?.find((r) => r.key === orig);
      if (c !== undefined) addPersona(c.persona);
    }
  }
  if (personaBad) return { ok: false, reason: "persona" };

  if (state !== undefined && o.session !== undefined && o.teamsDir !== undefined) {
    const store = createMemberStore({ dir: o.teamsDir, uid: o.uid });
    const rr = store.read(o.session, real);
    if (rr.ok) {
      const rec = rr.record;
      const own = rec.members.filter((m) => m.foreign !== true && m.prompt.from === "own");
      for (const m of rec.members) {
        if (m.foreign !== true && m.prompt.from === "persona") addPersona(m.prompt.persona);
      }
      if (personaBad) return { ok: false, reason: "persona" };
      const promptsDir = `${o.teamsDir}/${o.session}/prompts`;
      let dirExists = false;
      try {
        const pst = await f.lstat(promptsDir);
        dirExists = true;
        if (!pst.isDirectory() || pst.isSymbolicLink() || pst.uid !== o.uid || (pst.mode & WRITE_BITS) !== 0) return { ok: false, reason: "prompts" };
        if ((await f.realpath(promptsDir)) !== promptsDir) return { ok: false, reason: "prompts" };
      } catch (e) {
        if (!isErr(e, "ENOENT")) return { ok: false, reason: "prompts" };
      }
      if (own.length > 0 && !dirExists) return { ok: false, reason: "prompts" };
      for (const m of own) {
        const file = `${promptsDir}/${m.key}.md`;
        const r = await statOf(f, file);
        if (!r.ok || !r.st.isFile() || r.st.isSymbolicLink() || r.st.uid !== o.uid || (r.st.mode & WRITE_BITS) !== 0) {
          return { ok: false, reason: "prompts" };
        }
        try {
          if ((await f.realpath(file)) !== file) return { ok: false, reason: "prompts" };
        } catch {
          return { ok: false, reason: "prompts" };
        }
      }
    } else if (rr.code === "corrupt" || rr.code === "other_project") {
      return { ok: false, reason: "record" };
    }
  }

  const baseSet = new Set(basePersonas);
  for (const file of extraPersonas) {
    if (baseSet.has(file)) continue;
    if (o.home === undefined || !(await personaOk(f, o.home, file, o.uid))) return { ok: false, reason: "persona" };
  }
  return { ok: true, real, ...(state !== undefined ? { state } : {}) };
}
