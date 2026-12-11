// teamPreflight (start team spec, B5a): everything foreseeable about the project BEFORE the
// session exists, so a refusal leaves no unit, no session and no budget spent. Its output
// is a FIXED TOKEN only: git's stderr is matched, never kept, never shown.
// Git runs with LC_ALL=C so the "not a git repository" match cannot depend on the locale.
import { lstat, readdir } from "node:fs/promises";
import { statSync } from "node:fs";
import { spawn } from "node:child_process";
import { TEAM_PATH_RE, TEAM_NAME_MAX } from "../shared/team.ts";
import type { TrustStat } from "./teamtrust.ts";
import { childEnv } from "./herdr/env.ts";

export type PreflightWhy = "name" | "path" | "coord" | "state_exists" | "tracked" | "foreign" | "git_error";

export interface PreflightFs {
  lstat(p: string): Promise<TrustStat>;
  readdir(p: string): Promise<string[]>;
}

export interface GitResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean }

export const GIT_DEADLINE_MS = 5000; // the pre-flight git call must never stall a session start
const STDERR_CAP = 64 * 1024; // stderr is MATCHED against "not a git repository", never kept

/** The REAL git call the pre-flight makes when no seam is injected: the hardened argv, LC_ALL=C
 *  (LANGUAGE unset) so the English match cannot depend on the locale, stdin closed, a hard
 *  deadline that kills the process, stderr capped, and `missing` ONLY for a git absent from PATH. */
const runGit = (args: string[], env: NodeJS.ProcessEnv, deadlineMs: number): Promise<GitResult> =>
  new Promise<GitResult>((resolve) => {
    // resolve git from PATH: an exec-style lookup, never an exec of anything found elsewhere
    let exe: string | undefined;
    for (const dirEntry of (env.PATH ?? "").split(":")) {
      if (dirEntry === "") continue;
      const candidate = `${dirEntry.replace(/\/+$/, "")}/git`;
      try {
        // like execvp: the candidate must be a regular file WITH an execute bit
        const st = statSync(candidate);
        if (st.isFile() && (st.mode & 0o111) !== 0) { exe = candidate; break; }
      } catch { /* not there */ }
    }
    if (exe === undefined) { resolve({ code: null, stdout: "", stderr: "", timedOut: false, missing: true }); return; }
    const clean = childEnv(env); // the allowlist: no HERDR_*, no secrets
    clean.PATH = env.PATH ?? "";
    clean.LC_ALL = "C"; // "not a git repository" must stay English whatever the locale
    delete clean.LANGUAGE;
    let stderr = "";
    let stdout = ""; // a capped sample: tracked = exit 0 with output (ls-files prints only when tracked)
    let settled = false;
    let child: ReturnType<typeof spawn> | undefined;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { if (child?.pid !== undefined) process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
      resolve({ code: null, stdout, stderr, timedOut: true, missing: false });
    }, deadlineMs);
    const finish = (r: GitResult): void => { if (settled) return; settled = true; clearTimeout(timer); resolve(r); };
    void stdout;
    try {
      child = spawn(exe, args, { env: clean, stdio: ["ignore", "pipe", "pipe"], cwd: "/", detached: true });
    } catch (e) {
      // fail-closed: only a real ENOENT is "missing" (git vanished between the stat and the
      // spawn); any other failure is a git error, never a silent skip of the check
      const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
      finish({ code: null, stdout: "", stderr: "", timedOut: false, missing });
      return;
    }
    child.on("error", (e: NodeJS.ErrnoException | undefined) => {
      const missing = e?.code === "ENOENT"; // only ENOENT skips the check; EACCES/EPERM are git errors
      finish({ code: null, stdout, stderr, timedOut: false, missing });
    });
    child.stderr?.on("data", (d: Buffer) => { if (stderr.length < STDERR_CAP) stderr += d.toString("utf8").slice(0, STDERR_CAP - stderr.length); });
    child.stdout?.on("data", (d: Buffer) => { if (stdout.length < STDERR_CAP) stdout += d.toString("utf8").slice(0, STDERR_CAP - stdout.length); });
    child.on("close", (code) => finish({ code, stdout, stderr, timedOut: false, missing: false }));
  });

/** The git call the pre-flight makes: the hardened argv through the injected seam. */
export const PREFLIGHT_GIT_ARGS = (dir: string): string[] =>
  ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", dir, "ls-files", "--", ".herdr-team"];

/** [lc40] T5] The PURE team name/path rules, exported for the container-team path
 *  (the lifecycle calls them for a container session where the lstat/git half of the
 *  pre-flight must never touch the project). */
export function teamNamePathWhy(name: string, dir: string): "name" | "path" | undefined {
  if (name.length > TEAM_NAME_MAX) return "name";
  if (!TEAM_PATH_RE.test(dir)) return "path";
  return undefined;
}

export async function teamPreflight(o: {
  name: string;
  dir: string;
  uid: number;
  fs?: PreflightFs;
  git?: (args: string[]) => Promise<GitResult>; // injected ONLY in tests; production uses the REAL runner
  gitDeadlineMs?: number; // default GIT_DEADLINE_MS
  env: NodeJS.ProcessEnv;
}): Promise<PreflightWhy | undefined> {
  // 1. the team-only name cap and path rule (the PURE half, [lc40] T5] teamNamePathWhy)
  const pure = teamNamePathWhy(o.name, o.dir);
  if (pure !== undefined) return pure;
  const fs = o.fs ?? {
    lstat: async (p: string) => {
      const st = await lstat(p);
      return { uid: st.uid, mode: st.mode, isFile: () => st.isFile(), isDirectory: () => st.isDirectory(), isSymbolicLink: () => st.isSymbolicLink() };
    },
    readdir: async (p: string) => readdir(p),
  };
  const coord = `${o.dir}/.herdr-team`;

  // 2. the project dir itself: owned by uid, or by root without group/world write (Amendment)
  {
    let st: TrustStat | undefined;
    try {
      st = await fs.lstat(o.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return "coord"; // EACCES, ELOOP, EIO: unusable
    }
    if (st !== undefined) {
      const clean = st.uid === o.uid || (st.uid === 0 && (st.mode & 0o022) === 0);
      if (!clean) return "foreign"; // a 1777 dir of another uid: foreign, never ours to touch
    }
  }

  // 3. .herdr-team: absent skips the coordination block; present it must be a clean own dir
  try {
    const st = await fs.lstat(coord);
    if (!st.isDirectory() || st.isSymbolicLink()) return "coord";
    if (st.uid !== o.uid) return "foreign";
    // state.json present in ANY form is an existing team
    try {
      const state = await fs.lstat(`${coord}/state.json`);
      if (state.isFile() || state.isDirectory() || state.isSymbolicLink()) return "state_exists";
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return "coord"; // EACCES, ELOOP, EIO
    }
    // every entry owned by uid
    let names: string[];
    try {
      names = await fs.readdir(coord);
    } catch {
      return "coord"; // a readdir failure: unusable in a fixed way
    }
    for (const n of names) {
      let stEntry: TrustStat;
      try {
        stEntry = await fs.lstat(`${coord}/${n}`);
      } catch {
        return "coord"; // vanished between readdir and lstat: unusable
      }
      if (stEntry.uid !== o.uid) return "foreign";
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return "coord"; // EACCES, ELOOP, EIO on the folder itself
  }

  // 4. git: tracked .herdr-team refuses; anything but "not a repository" is a git error.
  // Production runs the REAL runner (a missing git on PATH is the ONLY skip, via `missing`);
  // the injected seam stays for the unit tests.
  const git = o.git ?? ((args: string[]): Promise<GitResult> => runGit(args, o.env, o.gitDeadlineMs ?? GIT_DEADLINE_MS));
  const r = await git(PREFLIGHT_GIT_ARGS(o.dir));
  if (r.missing) return undefined;
  if (r.timedOut) return "git_error";
  if (r.code === 0) return r.stdout.trim() === "" ? undefined : "tracked"; // tracked ONLY with output: an empty ls-files answer is a clean repo
  if (r.code !== null && r.stderr.includes("not a git repository")) return undefined; // no repository here: fine
  return "git_error"; // dubious ownership, permissions, anything else: a fixed refusal
}
