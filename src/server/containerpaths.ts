// The container paths ([lc35] T3): the forbidden-directory table (BOTH directions, on
// path boundaries - never a string startsWith), the root containment, the .git rules
// (lstat every piece; a missing hooks dir is CREATED empty on the host so the agent
// cannot plant one; hooks and config are mounted read-only over the rw project) and
// the exact mount table (A2: the session dir lives under
// <dataDir>/container-sessions/<name>/cfg/herdr/sessions/<name>, outside the real herdr
// config root; A1: the .hw-container marker is mounted read-only). gitIntegrity (A1) is
// the pure scan run at every START and every STOP before the dir is handed back: hooks
// hold only *.sample, no module hooks, none of the dangerous config keys. Everything is
// an injected fs seam: no real disk in a test.
import { join } from "node:path";
import { isSessionName } from "./ids.ts";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { MOUNT_PATH_RE } from "./sessionmodes.ts";

export interface FsSeam {
  realpath(p: string): Promise<string>;
  lstat(p: string): Promise<{ isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>;
  mkdir(p: string, o: { mode: number }): Promise<void>;
  readdir(p: string): Promise<string[]>;
  readFile(p: string): Promise<string>;
}

export interface DirCtx {
  home: string;
  roots: readonly string[];
  /** the herdr config root, the app data dir, the service cwd, teamSetupDir, each sessionPath dir, the credentials source dirs. */
  forbidden: readonly string[];
  otherContainerDirs: readonly string[];
}

export type DirVerdict = { ok: true; dir: string } | { ok: false; why: "root" };

/** Path-boundary containment: `dir` is `base` or lies under it (never a string prefix). */
const inside = (dir: string, base: string): boolean => dir === base || dir.startsWith(`${base}/`);
/** Both directions: equal, contains, or lies inside. [lc40] T5] exported: the runtime's
 *  overlapsDir and TeamService's containerDirs defence use the same path-boundary rule. */
export const pathsOverlap = (a: string, b: string): boolean => inside(a, b) || inside(b, a);

/**
 * The project directory rules (the host-escape defence): after realpath the dir must lie
 * inside one of `roots` and must not equal, contain or lie inside any forbidden entry,
 * the home-derived set ($HOME, ~/.config, ~/.ssh, ~/.gnupg, ~/.local, ~/.pi, ~/.claude)
 * or another container session's project dir (either direction).
 */
/**
 * The project directory rules (the host-escape defence): after realpath the dir must be a
 * real DIRECTORY lying inside one of `roots`, and it must not equal, contain or lie inside
 * any forbidden entry, the home-derived set ($HOME, ~/.config, ~/.ssh, ~/.gnupg, ~/.local,
 * ~/.pi, ~/.claude - plus ANY dot-directory directly under $HOME), or another container
 * session's project dir (either direction). [T3-fix M2] every forbidden/home-derived/other
 * entry is REALPATH'd at use (a symlinked home or teamSetupDir is compared by its target;
 * a missing entry keeps its raw path). [T3-fix] on START the caller must EXCLUDE the
 * session's own mode entry from otherContainerDirs.
 */
export async function checkProjectDir(dir: string, ctx: DirCtx, fs: FsSeam): Promise<DirVerdict> {
  let real: string;
  try {
    real = await fs.realpath(dir);
  } catch {
    return { ok: false, why: "root" }; // missing, unreadable, or a symlink loop
  }
  if (!MOUNT_PATH_RE.test(real)) return { ok: false, why: "root" };
  try {
    if (!(await fs.lstat(real)).isDirectory()) return { ok: false, why: "root" }; // a FILE is not a project
  } catch {
    return { ok: false, why: "root" };
  }
  const realOf = async (p: string): Promise<string> => {
    try {
      return await fs.realpath(p);
    } catch {
      return p; // a missing entry keeps its raw path
    }
  };
  const homeReal = await realOf(ctx.home);
  // $HOME itself: equal or CONTAINS only (a project INSIDE home is legitimate - that is
  // where projects live; the sensitive parts are covered below)
  if (real === homeReal || homeReal.startsWith(`${real}/`)) return { ok: false, why: "root" };
  // the home-derived sensitive set, realpath'd at use, both directions
  const homeDerived = await Promise.all([`${homeReal}/.config`, `${homeReal}/.ssh`, `${homeReal}/.gnupg`, `${homeReal}/.local`, `${homeReal}/.pi`, `${homeReal}/.claude`].map(realOf));
  // any dot-directory directly under $HOME (covers ~/.cache, the host quota guard's data)
  if (real.startsWith(`${homeReal}/.`)) return { ok: false, why: "root" };
  for (const f of [...ctx.forbidden, ...homeDerived, ...ctx.otherContainerDirs]) {
    const fr = await realOf(f);
    if (pathsOverlap(real, fr)) return { ok: false, why: "root" };
  }
  for (const root of ctx.roots) {
    let r: string;
    try {
      r = await fs.realpath(root); // realpath'd at use (the spec)
    } catch {
      continue; // an unusable root matches nothing
    }
    if (inside(real, r)) return { ok: true, dir: real };
  }
  return { ok: false, why: "root" };
}

export interface Mount {
  src: string;
  dst: string;
  ro: boolean;
}

/**
 * The mount table, in this exact order: (1) rw session dir (A2 path) -> /cfg/herdr/sessions/<name>;
 * (2) ro .hw-container marker (A1 m3) at its IN-CONTAINER path inside the rw session mount
 * (an rm inside the container hits the mountpoint, and the host path never leaks); (3) rw
 * project dir; (3b) ro .git/hooks and .git/config over it (only when .git is a real
 * directory; hooks is created empty 0755 when absent - the mkdir is NON-recursive, a
 * planted symlink makes it EEXIST and refuses; a missing config refuses; a .git file or
 * symlink refuses - worktree/submodule in v1); (4) rw agentHome -> /home/agent; (5-8) ro
 * herdrBin, piInstallDir, nodeDir, claudeCli; (8b) ro bridgeDir; (9) ro usageCacheDir; (10) ro
 * signingAgentDir -> /run/hw/agent; (11) ro proxyDir -> /run/hw/net. Every src and dst
 * passes MOUNT_PATH_RE. The RO code/config sources are overlap-checked (m5): none may be
 * or contain the home, a credential tree or the app data dir (a misconfigured
 * piInstallDir would mount auth.json into every container).
 */
export interface MountInput {
  name: string;
  dir: string;
  /** [A2] the app data dir: the rw session dir lives under <dataDir>/container-sessions/<name>, OUTSIDE the real herdr config root. */
  dataDir: string;
  agentHome: string;
  herdrBin: string;
  piInstallDir: string;
  nodeDir: string;
  claudeCli?: string; // [A3] the single-ELF claude CLI file
  bridgeDir: string; // [A3] the bridge package tree (bridge.sh populates <bridgeDir>/node_modules)
  usageCacheDir: string;
  signingAgentDir: string;
  proxyDir: string;
  /** [T3-fix m5] the overlap-check inputs from the config: home, the key dir, the token file, the pi agent tree. */
  home: string;
  keyDir: string;
  claudeTokenFile: string;
  /** [lc38] the Claude OAuth credentials file the usage poller reads; its DIRECTORY is a protected tree too (a non-default path must never be mounted) */
  claudeCredentialsFile?: string;
  /** [lc42] the Radius API key file the usage poller reads; same rule: its DIRECTORY is a protected tree, never exempt */
  radiusKeyFile?: string;
  /** [lc68] the OpenAI auth file (pi's auth.json): the FILE itself is protected (BE or CONTAIN), its DIRECTORY is NOT (~/.pi/agent/install is a legitimate read-only source) */
  openaiAuthFile?: string;
  piAgentFrom: string;
  /** [lc40] T4] the configured teamSetupDir (team entries only): mounts row 13 ro at /opt/hw/team, realpath'd, LAST. */
  teamDir?: string;
}

export async function containerMounts(i: MountInput, fs: FsSeam): Promise<{ ok: true; mounts: Mount[] } | { ok: false; why: "root" }> {
  const refuse = { ok: false as const, why: "root" as const };
  if (!isSessionName(i.name)) return refuse;
  // m5: the RO sources must not be or contain a home/credential/data tree
  // a protected tree the source must not BE, be INSIDE, nor CONTAIN. Home and piAgentFrom
  // only forbid BE/CONTAINS resp. BE/INSIDE: the DEFAULT piInstallDir/nodeDir live inside
  // $HOME (the config allows roots there), and piAgentFrom's install child is the one
  // legitimate mount.
  // [T4-fix m7] every source and tree is REALPATH'd before comparing: a symlinked
  // piInstallDir into ~/.ssh must not pass a raw-path compare
  const realOf = async (p: string): Promise<string> => {
    try {
      return await fs.realpath(p);
    } catch {
      return p; // missing: keep the raw path (the pre-flight reports it)
    }
  };
  const homeReal = await realOf(i.home);
  const piReal = await realOf(i.piAgentFrom);
  const dataReal = await realOf(i.dataDir);
  // [A3-fix2 F1] the bridge default <dataDir>/container-assets/bridge is the one legitimate
  // tree inside the data dir (like piAgentFrom's install child); the exact realpath is exempt
  // [T17-fix2 fix3 BUG #4] EVERY product-derived ro source under <dataDir>/container-assets/
  // is listed here (the bridge node_modules tree, the usage-cache dir): each is exempt
  // as an EXACT realpath of the SOURCE, never a parent/child match - a source one level
  // deeper than the exempt (or the exempt's parent) is still refused.
  const assetExempt = await Promise.all([
    realOf(join(i.dataDir, "container-assets", "bridge", "node_modules")),
    realOf(join(i.dataDir, "container-assets", "usage-cache")),
  ]);
  const isExempt = (src: string): boolean => assetExempt.includes(src);
  // [A3-fix2 m1] the EXACT mount sources, realpath'd: runc resolves symlinks at mount time,
  // so the overlap check and the mount must use the same resolved path
  const bridgeSrc = join(i.bridgeDir, "node_modules");
  // [lc40] T4] teamDir joins the RO-source overlap loop with the same rules as every
  // other source (never $HOME, the home-derived trees, the credential/data trees), and
  // it must be a REAL directory (its realpath is the mount source)
  const teamReal = i.teamDir !== undefined ? await realOf(i.teamDir) : undefined;
  const roSources = await Promise.all(
    [i.piInstallDir, i.nodeDir, ...(i.claudeCli !== undefined ? [i.claudeCli] : []), bridgeSrc, i.usageCacheDir, ...(teamReal !== undefined ? [teamReal] : [])].map(async (raw) => ({ raw, real: await realOf(raw) })),
  );
  for (const { real: src } of roSources) {
    if (src === homeReal || homeReal.startsWith(`${src}/`)) return refuse;
    if (src === piReal || (src.startsWith(`${piReal}/`) && src !== join(piReal, "install"))) return refuse; // piAgentFrom itself, never its whole tree: the install child is the one legitimate mount
    const protectedTrees: Array<[string, boolean]> = [`${homeReal}/.ssh`, `${homeReal}/.claude`, `${homeReal}/.config`, i.keyDir, join(i.claudeTokenFile, ".."), dataReal].map((t) => [t, true]);
    // [lc38] the credentials DIRECTORY never benefits from the product-source exemption: a file configured inside an own source would be mounted into every container
    if (i.claudeCredentialsFile !== undefined) protectedTrees.push([join(i.claudeCredentialsFile, ".."), false]);
    // [lc42] the Radius key file's directory: never exempt either (a key file configured inside an own source would be mounted into every container)
    if (i.radiusKeyFile !== undefined) protectedTrees.push([join(i.radiusKeyFile, ".."), false]);
    // [lc68] the OpenAI auth FILE itself only, never its directory: ~/.pi/agent/install lives inside it
    if (i.openaiAuthFile !== undefined) protectedTrees.push([i.openaiAuthFile, false]);
    for (const [t, mayExempt] of protectedTrees) {
      const tReal = await realOf(t);
      const exempt = mayExempt && isExempt(src); // the product's own container-assets sources (the exact realpaths above)
      if (src === tReal || (src.startsWith(`${tReal}/`) && !exempt) || (tReal.startsWith(`${src}/`) && !exempt)) return refuse;
    }
  }
  const sessionDir = join(i.dataDir, "container-sessions", i.name, "cfg", "herdr", "sessions", i.name);
  const mounts: Mount[] = [
    { src: sessionDir, dst: `/cfg/herdr/sessions/${i.name}`, ro: false },
    { src: join(sessionDir, ".hw-container"), dst: `/cfg/herdr/sessions/${i.name}/.hw-container`, ro: true },
    { src: i.dir, dst: i.dir, ro: false },
  ];
  // the .git rules (A1): lstat every piece, nothing is followed
  const git = join(i.dir, ".git");
  let gst;
  try { gst = await fs.lstat(git); } catch { gst = undefined; }
  if (gst !== undefined) {
    if (!gst.isDirectory()) return refuse; // a .git FILE (worktree/submodule) or a symlink: v1 refuses
    const hooks = join(git, "hooks");
    let hst;
    try { hst = await fs.lstat(hooks); } catch { hst = undefined; }
    if (hst === undefined) {
      try {
        await fs.mkdir(hooks, { mode: 0o755 }); // created EMPTY on the host, NON-recursive: a planted symlink EEXISTs
      } catch {
        return refuse; // the race: something appeared at the path between the lstat and the mkdir
      }
    } else if (!hst.isDirectory()) return refuse; // a hooks symlink or file
    const cfg = join(git, "config");
    let cst;
    try { cst = await fs.lstat(cfg); } catch { return refuse; } // a missing config refuses
    if (!cst.isFile()) return refuse; // a config dir or symlink
    mounts.push({ src: hooks, dst: hooks, ro: true }, { src: cfg, dst: cfg, ro: true });
  }
  const piInstallReal = await realOf(i.piInstallDir);
  // [T8-compat] the node mount source is the REALPATH OF <nodeDir>/current: the default
  // nodeDir's `current` is an ABSOLUTE HOST symlink - mounting nodeDir itself would put a
  // dangling host symlink into the container. The exact source, realpath'd (secrev m1).
  const nodeReal = await realOf(join(i.nodeDir, "current"));
  const claudeReal = i.claudeCli !== undefined ? await realOf(i.claudeCli) : undefined;
  const bridgeReal = await realOf(bridgeSrc);
  const usageReal = await realOf(i.usageCacheDir);
  // [A3-fix2 m2] claudeCli must be a REGULAR executable FILE after realpath, and its name
  // must not look like a credential file; the bridge/pi/node sources must be real dirs
  if (claudeReal !== undefined) {
    const base = claudeReal.split("/").at(-1) ?? "";
    if (/(cred|auth|token|secret|key|netrc|\.env)/i.test(base)) return refuse; // [batch-3 m5] the BASENAME only (a tempdir suffix like mkdtemp's 'hw-...' must not flake it)
    let cst;
    try { cst = await fs.lstat(claudeReal); } catch { return refuse; } // the ELF must exist
    if (!cst.isFile()) return refuse; // a directory or a symlink to one: refused
  }
  for (const dsrc of [piInstallReal, nodeReal, bridgeReal]) {
    let dst;
    try { dst = await fs.lstat(dsrc); } catch { continue; } // missing: the pre-flight reports it
    if (!dst.isDirectory()) return refuse; // an existing source must be a real dir
  }
  mounts.push(
    { src: i.agentHome, dst: "/home/agent", ro: false },
    { src: i.herdrBin, dst: "/usr/local/bin/herdr", ro: true },
    { src: piInstallReal, dst: "/opt/hw/pi-install", ro: true }, // [A3 + A3-fix2 m1] the REALPATH of the exact source (runc resolves symlinks)
    { src: nodeReal, dst: "/opt/hw/pi-node", ro: true }, // [T8-compat] the realpath of <nodeDir>/current
  );
  if (claudeReal !== undefined) mounts.push({ src: claudeReal, dst: "/opt/hw/claude/claude", ro: true }); // [A3] the single ELF file
  mounts.push({ src: bridgeReal, dst: "/opt/hw/bridge/node_modules", ro: true }); // [A3] the bridge package tree
  mounts.push(
    { src: usageReal, dst: "/opt/hw/usage-cache", ro: true }, // read-only: the container pi can read the quota data, its own writes fail
    { src: i.signingAgentDir, dst: "/run/hw/agent", ro: true },
    { src: i.proxyDir, dst: "/run/hw/net", ro: true },
  );
  // [lc40] T4] row 13, LAST, team entries only: the realpath'd team setup dir, read-only
  // (T5's execTeam dev:ino-compares /opt/hw/team against the recorded source)
  if (teamReal !== undefined) {
    let tst;
    try { tst = await fs.lstat(teamReal); } catch { return refuse; } // a team session NEEDS the mount: a missing source refuses
    if (tst.isSymbolicLink() || !tst.isDirectory()) return refuse; // a file (or a symlink left after the realpath) is not a mount source
    mounts.push({ src: teamReal, dst: "/opt/hw/team", ro: true });
  }
  for (const m of mounts) {
    if (!MOUNT_PATH_RE.test(m.src) || !MOUNT_PATH_RE.test(m.dst)) return refuse;
  }
  // [A3.3] the nested-mountpoint trap: a bind dst inside another rw host-backed mount makes
  // runc create the mountpoint dir in the HOST dir behind it owned by a SUBUID (rm then
  // needs podman unshare). Only HOST-PRE-CREATED mountpoints are allowed inside rw mounts:
  // the .hw-container marker (created by begin before the spawn). Every other ro dst must
  // live outside every rw dst.
  const rwDsts = mounts.filter((m) => !m.ro).map((m) => m.dst);
  // host-pre-created mountpoints inside rw mounts: the marker (begin creates it), and the
  // .git hooks/config files (containerMounts creates hooks 0755 and refuses a missing config)
  const preCreated = new Set([join(sessionDir, ".hw-container"), join(i.dir, ".git", "hooks"), join(i.dir, ".git", "config")]);
  for (const m of mounts) {
    if (m.ro) continue;
    for (const other of rwDsts) {
      if (m.dst === other) continue; // the mount itself
      if (m.dst.startsWith(`${other}/`)) return refuse; // [A3-fix2 m3] a rw dst strictly inside another rw dst: the nested-mountpoint trap (runc creates the parent in the HOST dir owned by a subuid)
    }
  }
  for (const m of mounts) {
    if (!m.ro) continue;
    for (const rw of rwDsts) {
      if (m.dst !== rw && m.dst.startsWith(`${rw}/`) && !preCreated.has(m.src)) return refuse; // an ro mount inside a rw mount: only the pre-created mountpoints
    }
  }
  return { ok: true, mounts };
}

// --- gitIntegrity (A1 + the secrev M1 rework): the tamper scan run at every START and STOP --
// It runs at START BEFORE containerMounts (the mounts are built only for a project that
// passed) and at STOP before the dir is handed back (T7/T9 wire both points). The .git
// config scan is done by GIT itself ([T3-fix M1]: the hand parser was bypassable by
// same-line keys, line continuations and unknown syntax): `git config --file <f>
// --no-includes --null --list` with a clean env; a parse error IS a tamper. `.git/config`
// is ro-mounted, so the agent cannot legitimately change it: at START the caller records
// sha256(.git/config) in the mode entry (gitConfigSha) and at STOP ANY byte difference is a
// tamper - the `mv .git .git.old; mkdir .git` bypass shows up as a different config/hooks
// content. The legitimately writable configs (every module config, config.worktree,
// the linked worktree configs) and the START-time .git/config go through the git parse with
// the widened denylist below (subsection-insensitive, case-insensitive).

import { tmpdir } from "node:os";

/** [T4-fix m5 + lc37] the ABSOLUTE git binary, no PATH lookup (a hostile project
 *  cannot shadow git). [lc37] the former env knob is GONE: an undocumented env var on
 *  a security check; the tests inject through the runGitConfig seam. */
const GIT_BIN = "/usr/bin/git";

/** Runs `git config --file <f> --no-includes --null --list`; resolves the raw output, rejects on any error. */
export type GitConfigRunner = (file: string) => Promise<string>;

/** The REAL runner: git parses the file, a clean env (no system/global config, a temp HOME), argv array, 5 s, 256 KiB cap. */
export const defaultGitConfigRunner: GitConfigRunner = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(GIT_BIN, ["config", "--file", file, "--no-includes", "--null", "--list"], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", HOME: tmpdir() },
      cwd: tmpdir(), // never the project dir: no config of the scanned repo leaks into the parse
      stdio: ["ignore", "pipe", "pipe"],
      detached: true, // [T17-fix2 fix3 m3] a GROUP, so the kill reaches git's own children too
    });
    let out = "";
    let err = "";
    let done = false;
    const killGroup = (): void => { try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* already gone */ } } };
    const timer = setTimeout(() => {
      if (!done) { done = true; killGroup(); reject(new Error("timeout")); }
    }, 5000);
    child.stdout.on("data", (d: Buffer) => { if (out.length < 256 * 1024) out += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { if (err.length < 4096) err += d.toString("utf8"); });
    child.on("error", () => { if (!done) { done = true; clearTimeout(timer); reject(new Error("failed")); } });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code !== 0 || out.length >= 256 * 1024) reject(new Error("parse")); // a git parse error IS a tamper
      else resolve(out);
    });

  });

/** The widened denylist (lowercase; git lowercases section and key, not subsections). */
const DENY_EXACT = new Set([
  "core.hookspath", "core.fsmonitor", "core.sshcommand", "core.askpass", "core.editor", "core.pager",
  "core.gitproxy", "core.worktree", "core.alternaterefscommand", "credential.helper",
  "gpg.program", "diff.external", "sequence.editor", "interactive.difffilter",
]);
/** `<section>.*.<key>`: one subsection level between them (subsection-insensitive). */
const DENY_MIDDLE: ReadonlyArray<readonly [string, string]> = [
  ["diff", "textconv"], ["merge", "driver"], ["gpg", "program"], ["protocol", "allow"],
  ["url", "insteadof"], ["url", "pushinsteadof"], ["remote", "uploadpack"], ["remote", "receivepack"], ["submodule", "update"],
];
/** Whole sections: every key under them is denied. */
const DENY_SECTIONS = new Set(["filter", "pager", "include", "includeif"]);

/**
 * [T4-fix M1] The ALLOWLIST for WRITABLE configs (every module config, config.worktree,
 * the linked worktree configs): a denylist keeps lagging git, so anything outside this
 * list is a tamper (a documented over-refusal - a legitimate exotic key makes the
 * project refused in v1). core.worktree is accepted only with a RELATIVE value with
 * with at most ONE `..` segment (the module depth; more would escape the module dir).
 */
const WRITABLE_ALLOW = new Set([
  "core.repositoryformatversion", "core.filemode", "core.bare", "core.logallrefupdates",
  "core.ignorecase", "core.precomposeunicode", "core.symlinks",
  // the pattern rows (remote.fetch, branch.remote/merge, submodule.url/active) are handled by the checks below;
  // the set holds the exact-key rows
  "extensions.worktreeconfig",
]);
function writableKeyOk(key: string, value: string): boolean {
  const k = key.toLowerCase();
  const parts = k.split(".");
  if (parts[0] === "remote" && parts[parts.length - 1] === "fetch" && parts.length >= 2) return true;
  if (parts[0] === "remote" && parts[parts.length - 1] === "url" && parts.length >= 2) {
    // [A3-fix2 m4] a fresh clone needs a url, but only a remote one: https://, ssh:// or
    // scp-style user@host:path. No ext::, file:, local absolute paths, no whitespace.
    const u = value.trim().replace(/^"(.*)"$/, "$1");
    return /^(https:\/\/|ssh:\/\/)[^\s]*$/.test(u) && !u.startsWith("ssh://-") || /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:[^\s]*$/.test(u); // ssh://- (the no-port form) is a gitcli invocation, not a remote
  }
  if (parts[0] === "branch" && (parts[parts.length - 1] === "remote" || parts[parts.length - 1] === "merge") && parts.length >= 2) return true;
  if (parts[0] === "submodule" && (parts[parts.length - 1] === "url" || parts[parts.length - 1] === "active") && parts.length >= 2) return true;
  if (k === "core.worktree") {
    const v = value.trim().replace(/^"(.*)"$/, "$1");
    // relative, and at most ONE ".." segment (the module depth): the v1 rule, documented over-refusal
    const ups = v.split("/").filter((x) => x === "..").length;
    return !v.startsWith("/") && ups <= 1;
  }
  return WRITABLE_ALLOW.has(k);
}

/** One `key\nvalue` pair of git's --null --list output against the denylist. */
function keyTampered(key: string, value: string): boolean {
  const k = key.toLowerCase();
  if (DENY_EXACT.has(k)) return true;
  const parts = k.split(".");
  if (parts.length >= 2 && DENY_SECTIONS.has(parts[0]!)) return true;
  if (parts.length >= 3 && DENY_MIDDLE.some(([sec, last]) => parts[0] === sec && parts[parts.length - 1] === last)) return true;
  if (parts.length === 2 && DENY_MIDDLE.some(([sec, last]) => parts[0] === sec && parts[1] === last)) return true; // diff.textconv without a subsection
  if (parts[parts.length - 1] === "sshcommand") return true; // *.sshCommand in any section/subsection
  if (parts[0] === "alias" && value.trim().replace(/^"(.*)"$/, "$1").startsWith("!")) return true; // a shell alias
  return false;
}

/** hooks holds only *.sample regular files, nothing else, and is a REAL dir (lstat, never readdir-followed). A MISSING hooks dir is fine. */
async function hooksClean(hooks: string, fs: FsSeam): Promise<boolean> {
  let st;
  try { st = await fs.lstat(hooks); } catch { return true; } // absent: fine (containerMounts creates it empty)
  if (!st.isDirectory()) return false; // a symlink or a file at the dir path ([T3-fix M1 d])
  let names: string[];
  try {
    names = await fs.readdir(hooks);
  } catch {
    return false;
  }
  for (const n of names) {
    if (!n.endsWith(".sample")) return false;
    try {
      if (!(await fs.lstat(join(hooks, n))).isFile()) return false;
    } catch {
      return false; // raced away mid-scan: refuse this round
    }
  }
  return true;
}

/** sha256 of .git/config (the START record / the STOP compare); undefined when there is none. */
export async function gitConfigSha(dir: string, fs: FsSeam): Promise<string | undefined> {
  try {
    // [T17-fix2 N1] a planted FIFO/symlink at .git/config must NEVER wedge the reader:
    // the real fs seam's readFile is fd-based (O_NOFOLLOW|O_NONBLOCK, a regular-file
    // fstat, a cap), and this lstat is the belt - a .git that is not a REAL DIR, or a
    // CONFIG that exists but is not a regular file, reads as a tamper (a mismatch),
    // never an open
    const gst = await fs.lstat(join(dir, ".git"));
    if (!gst.isDirectory()) return "tamper";
    const cst = await fs.lstat(join(dir, ".git", "config"));
    if (cst === undefined) return undefined; // no config at all: not our business
    if (!cst.isFile()) return "tamper";
    // [T17-fix2 fix3 m1] the config EXISTS but the read refused (a cap, a race, a
    // permission): 'tamper', never the hash of an empty read (a refused read on the
    // FIRST start would otherwise record sha('') and every later refusal would MATCH)
    let text: string;
    try { text = await fs.readFile(join(dir, ".git", "config")); } catch { return "tamper"; }
    return createHash("sha256").update(text).digest("hex");
  } catch {
    return undefined;
  }
}

/**
 * The .git tamper scan. `.git` must be a real directory; `.git/hooks` and every
 * `.git/modules/<m>/hooks` must be real dirs holding only `*.sample`; the main, worktree,
 * module and linked-worktree config files are parsed BY GIT (an injected runner for the
 * unit rows; the real child by default) and every key checked against the denylist; any
 * include.* key and any parse error is a tamper. A mismatch refuses the next Start/Stop
 * with `why:"git"` (and audits container_git_tamper - the caller's job).
 */
export async function gitIntegrity(dir: string, fs: FsSeam, opts?: { runGitConfig?: GitConfigRunner; mainAsWritable?: boolean }): Promise<{ ok: true } | { ok: false }> {
  const runGit = opts?.runGitConfig ?? defaultGitConfigRunner;
  const git = join(dir, ".git");
  let gst;
  try { gst = await fs.lstat(git); } catch { return { ok: true }; } // not a git repo: fine
  if (!gst.isDirectory()) return { ok: false };
  if (!(await hooksClean(join(git, "hooks"), fs))) return { ok: false };
  // [T4-fix M1] the configs split by trust: the MAIN config carries the denylist scan
  // (the owner's original config at the first START; the hash rule covers later changes);
  // every WRITABLE config (the module configs, config.worktree, the worktree configs) goes
  // through the ALLOWLIST - anything outside it is a tamper
  const mainConfigs: string[] = [join(git, "config")];
  const writableConfigs: string[] = [join(git, "config.worktree")];
  // modules walked RECURSIVELY (depth <= 4, lstat each level, real dirs only).
  // [T17-fix2 fix3 m2] the TOP dir is lstat'd BEFORE the readdir (a SYMLINKED modules
  // dir would otherwise be FOLLOWED into a host tree), and the entries are CAPPED
  // (> 64 = a tamper): an unbounded dir would mean one git spawn per entry while the
  // per-name lock is held.
  const MODULE_CAP = 64;
  const walkModules = async (mdir: string, depth: number): Promise<boolean> => {
    if (depth > 4) return false; // absurd nesting is a tamper
    let mst: { isDirectory(): boolean };
    try { mst = await fs.lstat(mdir); } catch { return true; } // no modules dir: fine
    if (!mst.isDirectory()) return false; // a symlinked or odd modules dir is a tamper, never a followed readdir
    let names: string[];
    try { names = await fs.readdir(mdir); } catch { return true; } // no modules dir: fine
    if (names.length > MODULE_CAP) return false; // [m2] the entry cap
    for (const m of names) {
      const sub = join(mdir, m);
      try {
        if (!(await fs.lstat(sub)).isDirectory()) return false; // a symlinked or odd entry is a tamper
      } catch {
        return false;
      }
      if (!(await hooksClean(join(sub, "hooks"), fs))) return false;
      writableConfigs.push(join(sub, "config"));
      if (!(await walkModules(join(sub, "modules"), depth + 1))) return false; // nested submodules
    }
    return true;
  };
  if (!(await walkModules(join(git, "modules"), 1))) return { ok: false };
  // linked worktrees: .git/worktrees/<wt>/config.worktree. [T17-fix2 fix3 m2] the
  // same belt as modules: lstat FIRST (a symlinked worktrees dir is never followed by
  // the readdir) and the entries are CAPPED (> 64 = a tamper).
  const wts = join(git, "worktrees");
  let wtNames: string[] = [];
  try {
    if (!(await fs.lstat(wts)).isDirectory()) return { ok: false }; // a symlinked or odd worktrees dir is a tamper
    wtNames = await fs.readdir(wts);
    if (wtNames.length > MODULE_CAP) return { ok: false }; // [m2] the entry cap
  } catch { /* none */ }
  for (const wt of wtNames) writableConfigs.push(join(wts, wt, "config.worktree"));
  const scanConfigs = async (configs: string[], ok: (key: string, value: string) => boolean): Promise<boolean> => {
    for (const c of configs) {
      try {
        if (!(await fs.lstat(c)).isFile()) continue; // a missing or non-file config is not a tamper
      } catch {
        continue;
      }
      let out: string;
      try {
        out = await runGit(c); // git parses: same-line keys, continuations, every legal syntax
      } catch {
        return false; // a parse error IS a tamper
      }
      for (const pair of out.split("\0")) {
        if (pair === "") continue;
        const nl = pair.indexOf("\n");
        const key = nl === -1 ? pair : pair.slice(0, nl);
        const value = nl === -1 ? "" : pair.slice(nl + 1);
        if (key === "" || !ok(key, value)) return false;
      }
    }
    return true;
  };
  if (opts?.mainAsWritable === true) {
    // [secrev M1] a .git CREATED during the run is container-authored: its main config goes
    // through the WRITABLE allowlist (remote.<n>.url allowed - a fresh clone needs it)
    if (!(await scanConfigs([...mainConfigs, ...writableConfigs], writableKeyOk))) return { ok: false };
  } else {
    if (!(await scanConfigs(mainConfigs, (k, v) => !keyTampered(k, v)))) return { ok: false };
    if (!(await scanConfigs(writableConfigs, writableKeyOk))) return { ok: false };
  }
  return { ok: true };
}
