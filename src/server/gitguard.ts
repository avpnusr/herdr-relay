// The .git/config hash guard ([lc35], T4-fix m3): the START/STOP pair around the
// ro-mounted main config. At START: a stored `gitSha` is compared FIRST - a mismatch
// refuses with why "git" and the fixed text (the owner reviews the project); only a
// session WITHOUT a stored hash records a baseline (a crash between a start and a stop
// must never re-baseline a tampered config). At STOP: the hash is compared again; any
// byte difference is a tamper (the `mv .git .git.old; mkdir .git` bypass shows up as a
// different config too). The integrity SCAN itself lives in containerpaths.ts and runs
// at both points before the hash compare (T7/T9 wire this module).
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { gitConfigSha, gitIntegrity, projectTreeIntegrity, type FsSeam } from "./containerpaths.ts";
import type { ModeEntry } from "./sessionmodes.ts";

/** The fixed refusal texts (why "git"): the owner reviews the project, then recreates the session. */
export const GIT_TAMPER_TEXT = "the project's .git folder changed or redirects git; check .git/config and .git/commondir as files, without running git in that folder, then remove and recreate the container session";
export const GIT_SUBMODULE_TEXT = "submodules are not supported in container sessions in v1";
/** [af2-nested-r P2-2] a project-tree finding (nested repo, bare layout, limits) is not a `.git` tamper. */
export const GIT_TREE_TEXT = "the project tree cannot be verified: it holds a nested repository or a bare repository layout, or it exceeds the limits of 1,000,000 entries or 20 seconds; remove the nested or bare repository, then start the session again";

export interface GuardOpts {
  dataDir?: string;
}

export type GuardStop =
  | { ok: true }
  | { ok: false; why: "git"; text: string; tree?: true };

export type GuardStart =
  | { ok: true; entry: ModeEntry } // the entry to store (carries gitSha when a baseline was recorded)
  | { ok: false; why: "git"; text: string; tree?: true };

/** The .git dir identity: dev:ino (the `mv .git .git.old; git init` bypass changes it). */
/** The .git identity: its realpath plus inode (btrfs/NFS renumber dev). Format: <realpath>|<ino>. */
export function gitInoOf(dir: string): string | undefined {
  try {
    const st = lstatSync(join(dir, ".git"));
    if (!st.isDirectory()) return undefined;
    const real = realpathSync(join(dir, ".git"));
    return `${real}|${st.ino}`;
  } catch {
    return undefined;
  }
}

/** A `.git/modules` dir present = a submodule repo = refused in v1 (the strict allowlist stays). */
async function hasModules(dir: string, fs: FsSeam): Promise<boolean> {
  try {
    return (await fs.lstat(join(dir, ".git", "modules"))).isDirectory();
  } catch {
    return false;
  }
}

/** The project-tree walk (nested repos, bare layouts, limits): map its verdict to the fixed guard text. */
async function treeVerdict(dir: string, fs: FsSeam, opts?: GuardOpts): Promise<{ ok: true } | { ok: false; why: "git"; text: string; tree: true }> {
  const r = await projectTreeIntegrity(dir, fs, opts);
  if (r.ok) return { ok: true };
  return { ok: false, why: "git", text: r.submodule ? GIT_SUBMODULE_TEXT : GIT_TREE_TEXT, tree: true };
}

/** At START: scan first (submodules refused), then compare the stored baselines, then record. */
export async function guardStart(dir: string, stored: ModeEntry | undefined, fs: FsSeam, opts?: GuardOpts): Promise<GuardStart> {
  if (await hasModules(dir, fs)) return { ok: false, why: "git", text: GIT_SUBMODULE_TEXT, tree: true };
  if (stored?.hadGit === false) {
    // [A3-fix2 M1] a session whose START saw no .git: a container-authored .git may exist
    // now (a run that ended without a STOP: crash/reboot/kill). It is scanned with the
    // WRITABLE allowlist (as STOP does) and the entry is NEVER re-baselined - the owner
    // must review it before any new baseline may be recorded.
    const rescan = await gitIntegrity(dir, fs, { mainAsWritable: true });
    if (!rescan.ok) return rescan.layout === true ? { ok: false, why: "git", text: GIT_TREE_TEXT, tree: true } : { ok: false, why: "git", text: GIT_TAMPER_TEXT };
    const treeRescan = await treeVerdict(dir, fs, opts);
    if (!treeRescan.ok) return treeRescan;
    return { ok: true, entry: { ...stored } };
  }
  const scan = await gitIntegrity(dir, fs);
  if (!scan.ok) return scan.layout === true ? { ok: false, why: "git", text: GIT_TREE_TEXT, tree: true } : { ok: false, why: "git", text: GIT_TAMPER_TEXT };
  const tree = await treeVerdict(dir, fs, opts);
  if (!tree.ok) return tree;
  const sha = await gitConfigSha(dir, fs);
  const ino = gitInoOf(dir);
  const hadGit = ino !== undefined;
  if (stored?.gitSha !== undefined || stored?.gitIno !== undefined) {
    if (stored.gitSha !== undefined && sha !== stored.gitSha) return { ok: false, why: "git", text: GIT_TAMPER_TEXT }; // compare FIRST: never re-baseline over a tamper
    if (stored.gitIno !== undefined && ino !== stored.gitIno) return { ok: false, why: "git", text: GIT_TAMPER_TEXT }; // the .git dir itself was replaced
    return { ok: true, entry: { ...stored } }; // unchanged: keep the stored baselines
  }
  // no baseline yet (a fresh session, or a session started before the guard existed): record one
  return { ok: true, entry: { backend: "podman", dir, ...(sha !== undefined ? { gitSha: sha } : {}), ...(ino !== undefined ? { gitIno: ino } : {}), hadGit } };
}

/** At STOP: the scan, the config hash, the .git dir identity and the hadGit rule. A .git CREATED during the run is container-authored: its config goes through the WRITABLE allowlist (gitIntegrity treats a main config as writable when hadGit was false - see containerpaths). */
export async function guardStop(dir: string, stored: ModeEntry | undefined, fs: FsSeam, opts?: GuardOpts): Promise<GuardStop> {
  if (await hasModules(dir, fs)) return { ok: false, why: "git", text: GIT_SUBMODULE_TEXT, tree: true }; // created during the run counts too
  const scan = await gitIntegrity(dir, fs, stored?.hadGit === false ? { mainAsWritable: true } : undefined);
  if (!scan.ok) return scan.layout === true ? { ok: false, why: "git", text: GIT_TREE_TEXT, tree: true } : { ok: false, why: "git", text: GIT_TAMPER_TEXT };
  const tree = await treeVerdict(dir, fs, opts);
  if (!tree.ok) return tree;
  const sha = await gitConfigSha(dir, fs);
  const ino = gitInoOf(dir);
  if (stored?.gitSha !== undefined && sha !== stored.gitSha) return { ok: false, why: "git", text: GIT_TAMPER_TEXT };
  if (stored?.gitIno !== undefined && ino !== stored.gitIno) return { ok: false, why: "git", text: GIT_TAMPER_TEXT }; // the mv .git .git.old; git init bypass
  // [stored.hadGit === false] a .git that did not exist at START and has a config at STOP is
  // 100% container-authored: the scan above already ran it through the WRITABLE allowlist
  // (anything outside it refused), so nothing more to compare.
  return { ok: true };
}
