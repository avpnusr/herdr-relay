// [lc109 B2] the fixed-copy release core. ONE implementation for deploy/back/prune:
// releases live in ~/.local/share/herdr-webui/app/releases/<12 hex>/ with release.json,
// the two relative links current/previous, and the service unit runs app/current.
// Uses the wizard's runner (argv arrays only), lock (fd 9 verified by the door) and
// verifyService (against the release's own dist/web).
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDirOf, refusedDirs } from "./checks.ts";
import { EXIT } from "./exit.ts";
import { lockHeld } from "./lock.ts";
import { createRunner, TIMEOUTS, killLiveGroups, setSignalKillIgnored } from "./runner.ts";
import { resolveBinary, trustedPath } from "./resolve.ts";
import { realFs } from "./types.ts";
import { verifyService } from "./verify.ts";
import type { Check, Ctx, Out, Runner, SetupFs, SetupStat } from "./types.ts";

/** The processes in the app's own cgroup that are HOST TEAM STARTS (bounded;
 *  unreadable = undefined). Shared by the wizard (update.ts re-exports it) and
 *  the release deploy/back restart check. */
export async function hostTeamStarts(ctx: Ctx): Promise<string[] | undefined> {
  const systemctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  try {
    const show = await ctx.runner.probe({ argv: [systemctl, "--user", "show", "-p", "ControlGroup", "herdr-webui"], timeoutMs: 10_000 });
    if (show.code !== 0) return undefined;
    const m = /^ControlGroup=(.*)$/m.exec(show.stdout);
    if (m === null) return undefined;
    const cg = m[1]!.trim();
    if (cg === "") return []; // [lc109-last 2 P0] stopped/crashed service: no cgroup, no host team start
    const procs = await ctx.fs.readFile(`/sys/fs/cgroup${cg}/cgroup.procs`).catch(() => undefined);
    if (procs === undefined) return undefined;
    const out: string[] = [];
    for (const pid of procs.split(/\s+/).filter((p) => /^\d+$/.test(p)).slice(0, 256)) {
      const cmd = await ctx.fs.readFile(`/proc/${pid}/cmdline`).catch(() => undefined);
      if (cmd !== undefined && cmd.includes("herdr-team-full.sh")) out.push(`pid ${pid}`);
    }
    return out;
  } catch {
    return undefined;
  }
}

const releaseStartCheck = (starts: string[] | undefined): string | undefined => {
  if (starts === undefined) return "refused: the running processes could not be read, so a host team start cannot be ruled out; nothing was changed";
  if (starts.length > 0) return `refused: ${starts.length} host team start(s) are running in the app's own cgroup and the restart would cut them off (${starts.join(", ")}); wait for them to finish and re-run; nothing was changed`;
  return undefined;
};

export const RELEASE_KEEP = 3;
export const RELEASE_COMMIT_ENV = "HERDR_BUILD_COMMIT";
const RELEASE_ID_RE = /^(?:[0-9a-f]{12}|t[0-9]{8}T?[0-9]{6}Z?)$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const GIT_ARGS = ["--no-replace-objects", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.attributesFile=/dev/null"];
const GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const CHECK_TIMEOUT_MS = 60_000;
const RESTART_TIMEOUT_MS = 60_000;
const RESET_TIMEOUT_MS = 30_000;
const MAX_READ = 16 * 1024 * 1024;
const UNIT_CAP = 1024 * 1024;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// [lc109 r2 #6] From the link switch until the result the three termination signals are
// ignored; before it a signal runs the pre-switch cleanup and exits 130.
let criticalDepth = 0;
let signalHandlerRefs = 0;
let aborting = false;
let preSwitchCleanup: (() => Promise<void>) | undefined;
const noopSignal = (): void => {};
const onAbortSignal = (): void => {
  if (criticalDepth > 0 || aborting) return;
  aborting = true;
  // [af2-host-r] the running step group gets SIGTERM (not SIGKILL) so its trap can
  // clean up; the CLI also maps the signal to exit 130.
  killLiveGroups();
  const cleanup = preSwitchCleanup;
  preSwitchCleanup = undefined;
  const done = (): void => { process.exit(EXIT.interrupted); };
  if (cleanup === undefined) { done(); return; }
  void Promise.resolve(cleanup()).catch(() => {}).then(done);
};
function installSignalHandlers(): void {
  if (signalHandlerRefs++ > 0) return;
  for (const s of SIGNALS) process.on(s, onAbortSignal);
}
function removeSignalHandlers(): void {
  if (signalHandlerRefs === 0) return;
  signalHandlerRefs -= 1;
  if (signalHandlerRefs > 0) return;
  for (const s of SIGNALS) process.removeListener(s, onAbortSignal);
}
/** [af2-host A3-5] true from the release link switch until the result: signals are ignored. */
export function inCriticalSection(): boolean { return criticalDepth > 0; }
function enterCritical(): () => void {
  criticalDepth += 1;
  if (criticalDepth === 1) {
    for (const s of SIGNALS) process.on(s, noopSignal);
    setSignalKillIgnored(true); // a live step is left alone too, never killed under the switch
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    criticalDepth = Math.max(0, criticalDepth - 1);
    if (criticalDepth === 0) {
      for (const s of SIGNALS) process.removeListener(s, noopSignal);
      setSignalKillIgnored(false);
    }
  };
}

export interface ReleaseLayout {
  home: string;
  dataDir: string;
  appDir: string;
  releasesDir: string;
  currentLink: string;
  previousLink: string;
  unitPath: string;
  prevUnitPath: string;
}

export async function currentReleaseRepo(ctx: Pick<Ctx, "fs" | "home" | "dataDir" | "repo">): Promise<string> {
  const layout = releaseLayout(ctx);
  const real = await ctx.fs.realpath(layout.currentLink).catch(() => undefined);
  return real !== undefined && real !== layout.currentLink ? real : ctx.repo;
}

export function releaseLayout(ctx: Pick<Ctx, "home" | "dataDir">): ReleaseLayout {
  const dataDir = ctx.dataDir !== "" ? ctx.dataDir : join(ctx.home, ".local", "share", "herdr-webui");
  const appDir = join(dataDir, "app");
  return {
    home: ctx.home,
    dataDir,
    appDir,
    releasesDir: join(appDir, "releases"),
    currentLink: join(appDir, "current"),
    previousLink: join(appDir, "previous"),
    unitPath: join(ctx.home, ".config", "systemd", "user", "herdr-webui.service"),
    prevUnitPath: join(ctx.home, ".config", "systemd", "user", "herdr-webui.service.prev"),
  };
}

export interface ReleaseInfo {
  v: 1;
  /** null for a tarball checkout (no .git): Diagnostics reports it as unreadable. */
  commit: string | null;
  source: string;
  builtAt: string;
}

export const parseReleaseJson = (text: string): { ok: true; info: ReleaseInfo } | { ok: false; reason: string } => {
  const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason: `release.json: ${reason}` });
  if (text.length > 64 * 1024) return bad("over 64 KiB");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("not an object");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!["v", "commit", "source", "builtAt"].includes(k)) return bad(`unknown field "${k}"`);
  if (r.v !== 1) return bad("v must be 1");
  if (r.commit !== null && (typeof r.commit !== "string" || !COMMIT_RE.test(r.commit))) return bad("commit must be a 40-hex sha or null");
  if (typeof r.source !== "string" || !r.source.startsWith("/") || r.source.length > 1024 || /[\u0000-\u001f\u007f]/.test(r.source) || resolve(r.source) !== r.source) return bad("source must be an absolute normalised path");
  if (typeof r.builtAt !== "string" || !ISO_RE.test(r.builtAt) || Number.isNaN(Date.parse(r.builtAt))) return bad("builtAt must be an ISO-8601 UTC timestamp");
  return { ok: true, info: { v: 1, commit: r.commit, source: r.source, builtAt: r.builtAt } };
};

export async function readReleaseInfo(fs: Pick<SetupFs, "readFile">, dir: string): Promise<ReleaseInfo | undefined> {
  try {
    const parsed = parseReleaseJson(await fs.readFile(join(dir, "release.json")));
    return parsed.ok ? parsed.info : undefined;
  } catch {
    return undefined;
  }
}

export interface ReleaseOutcome {
  code: number;
  done: string[];
  warnings: string[];
  failed: string[];
  manual: string[];
  releaseId?: string;
  removed?: string[];
}

const outcome = (): ReleaseOutcome => ({ code: 0, done: [], warnings: [], failed: [], manual: [] });

export function renderReleaseOutcome(o: ReleaseOutcome): string {
  const parts: string[] = [];
  if (o.done.length > 0) parts.push(`Done:\n${o.done.map((d) => `  - ${d}`).join("\n")}`);
  if (o.warnings.length > 0) parts.push(`Warnings:\n${o.warnings.map((w) => `  - ${w}`).join("\n")}`);
  if (o.failed.length > 0) parts.push(`Failed:\n${o.failed.map((f) => `  - ${f}`).join("\n")}`);
  if (o.manual.length > 0) parts.push(`Manual steps:\n${o.manual.map((m) => `  - ${m}`).join("\n")}`);
  return parts.join("\n\n");
}

const fail = (o: ReleaseOutcome, reason: string, code = 1): ReleaseOutcome => {
  o.code = code;
  o.failed.push(reason);
  return o;
};

const msgOf = (err: unknown): string => {
  const s = err instanceof Error ? err.message : String(err);
  return s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 400);
};
const tail = (r: { stdout: string; stderr: string; code: number | null; timedOut: boolean }): string => {
  const s = (r.stderr.trim() || r.stdout.trim() || (r.timedOut ? "timed out" : `exit ${r.code ?? "signal"}`)).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 300);
  return s;
};

const isReleaseId = (id: string): boolean => RELEASE_ID_RE.test(id);

const parseLinkTarget = (target: string, releasesDir: string): string => {
  let rest: string;
  if (target.startsWith("releases/")) rest = target.slice("releases/".length);
  else if (target.startsWith(`${releasesDir}/`)) rest = target.slice(releasesDir.length + 1);
  else throw new Error(`the link target ${target} points outside the releases directory`);
  if (!isReleaseId(rest)) throw new Error(`the link target ${target} is not a release id`);
  return rest;
};

async function linkId(ctx: Pick<Ctx, "fs" | "uid">, linkPath: string, layout: ReleaseLayout): Promise<string | undefined> {
  const st = await ctx.fs.lstat(linkPath).catch(() => undefined);
  if (st === undefined) return undefined;
  if (!st.isSymbolicLink()) throw new Error(`${linkPath} is not a symlink`);
  if (st.uid !== ctx.uid) throw new Error(`${linkPath} is not owned by this user`);
  if (ctx.fs.readlink === undefined) throw new Error("this filesystem seam cannot read symlinks");
  return parseLinkTarget(await ctx.fs.readlink(linkPath), layout.releasesDir);
}

/** The path/permission rules: app folders 0700 and ours, parents not group/world
 *  writable, no symlink except current and previous, releases are real own dirs. */
async function ensureLayout(ctx: Pick<Ctx, "fs" | "uid" | "home" | "dataDir">, layout: ReleaseLayout, create: boolean): Promise<void> {
  const homeSt = await ctx.fs.lstat(layout.home).catch(() => undefined);
  if (homeSt === undefined || !homeSt.isDirectory() || homeSt.isSymbolicLink()) throw new Error(`${layout.home} is not a real directory`);
  if (homeSt.uid !== ctx.uid) throw new Error(`${layout.home} is not owned by this user`);
  if ((homeSt.mode & 0o022) !== 0) throw new Error(`${layout.home} is writable by others (group or world)`);
  const rel = relative(layout.home, layout.dataDir).split("/").filter((x) => x !== "" && x !== ".");
  if (rel.length === 0 || rel.some((x) => x === "..")) throw new Error("the data directory is outside HOME");
  let cur = layout.home;
  const tail = [...rel, "app", "releases"];
  for (const seg of tail) {
    cur = join(cur, seg);
    const isAppDir = cur === layout.dataDir || cur === layout.appDir || cur === layout.releasesDir;
    const st = await ctx.fs.lstat(cur).catch(() => undefined);
    if (st === undefined) {
      if (!create) throw new Error(`${cur} does not exist`);
      const mode = isAppDir ? 0o700 : 0o755;
      await ctx.fs.mkdir(cur, mode);
      await ctx.fs.chmod(cur, mode).catch(() => {});
      const now = await ctx.fs.lstat(cur).catch(() => undefined);
      if (now === undefined || !now.isDirectory() || now.isSymbolicLink() || now.uid !== ctx.uid) throw new Error(`${cur} could not be created as an owned directory`);
      if (isAppDir && (now.mode & 0o777) !== 0o700) throw new Error(`${cur} must be mode 0700`);
      if (!isAppDir && (now.mode & 0o022) !== 0) throw new Error(`${cur} is writable by others (group or world)`);
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${cur} is not a real directory (no symlink allowed)`);
    if (st.uid !== ctx.uid) throw new Error(`${cur} is not owned by this user`);
    if (isAppDir) {
      if ((st.mode & 0o777) !== 0o700) throw new Error(`${cur} must be mode 0700 (app folders are private)`);
    } else if ((st.mode & 0o022) !== 0) {
      throw new Error(`${cur} is writable by others (group or world)`);
    }
  }
  // app entries: only releases/current/previous; any other symlink is refused
  for (const e of await ctx.fs.readdir(layout.appDir)) {
    if (e === "releases") continue;
    const p = join(layout.appDir, e);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined) continue;
    if (e === "current" || e === "previous") {
      if (!st.isSymbolicLink()) throw new Error(`${p} must be a symlink (no symlink except the two links)`);
      if (st.uid !== ctx.uid) throw new Error(`${p} is not owned by this user`);
      if (ctx.fs.readlink === undefined) throw new Error("this filesystem seam cannot read symlinks");
      const target = parseLinkTarget(await ctx.fs.readlink(p), layout.releasesDir);
      const tdir = join(layout.releasesDir, target);
      const tst = await ctx.fs.lstat(tdir).catch(() => undefined);
      if (tst === undefined || !tst.isDirectory() || tst.isSymbolicLink()) throw new Error(`${p} points to a missing release (${target})`);
      if (tst.uid !== ctx.uid || (tst.mode & 0o077) !== 0) throw new Error(`${p} points to a release that is not an owned private directory`);
      if ((await readReleaseInfo(ctx.fs, tdir)) === undefined) throw new Error(`${p} points to release ${target} with no valid release.json`);
    } else if (st.isSymbolicLink()) {
      throw new Error(`unexpected symlink ${p}: only current and previous may be links`);
    }
  }
  // releases entries: no symlinks; valid release ids are owned private directories
  for (const e of await ctx.fs.readdir(layout.releasesDir)) {
    const p = join(layout.releasesDir, e);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined) continue;
    if (st.isSymbolicLink()) throw new Error(`symlink in releases refused: ${p}`);
    if (e.startsWith(".tmp-")) {
      if (!st.isDirectory()) throw new Error(`${p} is not a directory`);
      continue;
    }
    if (!isReleaseId(e)) continue;
    if (!st.isDirectory()) throw new Error(`${p} is not a directory`);
    if (st.uid !== ctx.uid) throw new Error(`${p} is not owned by this user`);
    if ((st.mode & 0o077) !== 0) throw new Error(`${p} must be private (no group or other permissions)`);
  }
}

let linkSeq = 0;
async function setLink(ctx: Pick<Ctx, "fs" | "uid">, linkPath: string, layout: ReleaseLayout, id: string): Promise<void> {
  if (!isReleaseId(id)) throw new Error(`invalid release id ${id}`);
  const st = await ctx.fs.lstat(linkPath).catch(() => undefined);
  if (st !== undefined && !st.isSymbolicLink()) throw new Error(`${linkPath} is not a symlink; refusing to replace it`);
  const tmp = join(layout.appDir, `.link-${process.pid}-${++linkSeq}-${randomBytes(3).toString("hex")}`);
  if (ctx.fs.symlink === undefined) throw new Error("this filesystem seam cannot create symlinks");
  await ctx.fs.symlink(`releases/${id}`, tmp);
  try {
    await ctx.fs.rename(tmp, linkPath);
  } catch (err) {
    await ctx.fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

async function removeLink(ctx: Pick<Ctx, "fs">, linkPath: string): Promise<void> {
  const st = await ctx.fs.lstat(linkPath).catch(() => undefined);
  if (st === undefined) return;
  if (!st.isSymbolicLink()) throw new Error(`${linkPath} is not a symlink; refusing to remove it`);
  await ctx.fs.unlink(linkPath);
}

async function makeTempDir(ctx: Pick<Ctx, "fs" | "now">, layout: ReleaseLayout): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const p = join(layout.releasesDir, `.tmp-${ctx.now().toString(36)}-${randomBytes(4).toString("hex")}`);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st !== undefined) continue;
    await ctx.fs.mkdir(p, 0o700);
    await ctx.fs.chmod(p, 0o700).catch(() => {});
    return p;
  }
  throw new Error("could not create a temporary release folder");
}

async function removeTemp(ctx: Pick<Ctx, "fs">, tempDir: string | undefined, archivePath: string | undefined): Promise<void> {
  if (archivePath !== undefined) await ctx.fs.unlink(archivePath).catch(() => {});
  if (tempDir !== undefined) await ctx.fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
}

/** [lc109 r2 #1] Remove this user's own leftover temp dirs/.tar files and link temps
 *  before the layout checks (without following links). */
async function cleanupStale(ctx: Pick<Ctx, "fs" | "uid">, layout: ReleaseLayout): Promise<void> {
  // [r4 B1] lstat the three containers first: if one exists and is not a real own
  // directory (e.g. a symlink), skip cleanup instead of deleting in its target.
  for (const p of [layout.dataDir, layout.appDir, layout.releasesDir]) {
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st !== undefined && (!st.isDirectory() || st.isSymbolicLink() || st.uid !== ctx.uid)) return;
  }
  const appEntries = await ctx.fs.readdir(layout.appDir).catch(() => [] as string[]);
  for (const e of appEntries) {
    if (!e.startsWith(".link-")) continue;
    const p = join(layout.appDir, e);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined || st.uid !== ctx.uid) continue;
    if (st.isSymbolicLink() || st.isFile()) await ctx.fs.unlink(p).catch(() => {});
  }
  const relEntries = await ctx.fs.readdir(layout.releasesDir).catch(() => [] as string[]);
  for (const e of relEntries) {
    if (!e.startsWith(".tmp-")) continue;
    const p = join(layout.releasesDir, e);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined || st.uid !== ctx.uid) continue;
    if (st.isSymbolicLink() || st.isFile()) await ctx.fs.unlink(p).catch(() => {});
    else if (st.isDirectory()) await ctx.fs.rm(p, { recursive: true, force: true }).catch(() => {});
  }
}

/** [lc109 r2 #3] The unit as it was BEFORE install.sh: restored byte-for-byte on rollback. */
interface UnitSnapshot { existed: boolean; text?: string; mode?: number; error?: string; }
async function snapshotUnit(ctx: Pick<Ctx, "fs">, layout: ReleaseLayout): Promise<UnitSnapshot> {
  const st = await ctx.fs.lstat(layout.unitPath).catch(() => undefined);
  if (st === undefined) return { existed: false };
  // [r3 C] anything that exists but is not a regular file (symlink, dir, ...) refuses
  // before step 1 instead of being treated as "no unit yet".
  if (!st.isFile() || st.isSymbolicLink()) {
    return { existed: false, error: `the service unit ${layout.unitPath} exists but is not a regular file: refusing to touch it` };
  }
  const buf = await ctx.fs.readBytes(layout.unitPath, UNIT_CAP);
  return { existed: true, text: buf.toString("utf8"), mode: st.mode & 0o777 };
}
async function restoreUnitSnapshot(ctx: Pick<Ctx, "fs">, layout: ReleaseLayout, snap: UnitSnapshot): Promise<string | undefined> {
  try {
    if (!snap.existed || snap.text === undefined) {
      const st = await ctx.fs.lstat(layout.unitPath).catch(() => undefined);
      if (st !== undefined && !st.isSymbolicLink() && st.isFile()) await ctx.fs.unlink(layout.unitPath).catch(() => {});
      return undefined;
    }
    const tmp = join(dirname(layout.unitPath), `.unit-rollback-${process.pid}-${randomBytes(3).toString("hex")}`);
    await ctx.fs.writeNew(tmp, snap.text, snap.mode ?? 0o644);
    try {
      await ctx.fs.rename(tmp, layout.unitPath);
    } catch (err) {
      await ctx.fs.unlink(tmp).catch(() => {});
      throw err;
    }
    return undefined;
  } catch (err) {
    return `could not restore the previous unit: ${msgOf(err)}`;
  }
}
function unitPointsAtCurrent(snap: UnitSnapshot | undefined, layout: ReleaseLayout): boolean | undefined {
  if (snap === undefined || !snap.existed || snap.text === undefined) return undefined;
  const m = /^ExecStart=(.*)$/m.exec(snap.text);
  if (m === null) return false;
  return m[1]!.replaceAll("%h", layout.home).includes(`${layout.currentLink}/src/server/main.ts`);
}

/** [lc109 r2 #10] Compare the installed tree's hidden lock versions with package-lock.json;
 *  optional packages absent from node_modules are accepted. */
function checkHiddenLock(lockText: string, hiddenText: string): string | undefined {
  const parse = (t: string): Record<string, unknown> | undefined => {
    try {
      const j: unknown = JSON.parse(t);
      if (typeof j !== "object" || j === null || Array.isArray(j)) return undefined;
      const pkgs = (j as Record<string, unknown>).packages;
      if (typeof pkgs !== "object" || pkgs === null || Array.isArray(pkgs)) return undefined;
      return pkgs as Record<string, unknown>;
    } catch {
      return undefined;
    }
  };
  const lp = parse(lockText);
  if (lp === undefined) return "package-lock.json is not valid JSON or has no packages table: run npm ci first";
  const hp = parse(hiddenText);
  if (hp === undefined) return "node_modules/.package-lock.json is not valid JSON or has no packages table: run npm ci first";
  const entry = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
  for (const [key, lv] of Object.entries(lp)) {
    if (key === "") continue;
    const l = entry(lv);
    if (l === undefined || typeof l.version !== "string") continue;
    const h = entry(hp[key]);
    if (h === undefined) {
      if (l.optional === true || l.devOptional === true) continue;
      return `node_modules/.package-lock.json is missing ${key}: run npm ci first`;
    }
    if (typeof h.version !== "string" || h.version !== l.version) {
      return `node_modules/.package-lock.json version for ${key} does not match package-lock.json: run npm ci first`;
    }
  }
  for (const [key, hv] of Object.entries(hp)) {
    if (key === "") continue;
    const h = entry(hv);
    if (h === undefined || typeof h.version !== "string") continue;
    const l = entry(lp[key]);
    if (l === undefined || typeof l.version !== "string") return `node_modules/.package-lock.json lists ${key} not in package-lock.json: run npm ci first`;
    if (l.version !== h.version) return `node_modules/.package-lock.json version for ${key} does not match package-lock.json: run npm ci first`;
  }
  return undefined;
}

/** [lc109 r2 #8] main.ts check from a release folder (fresh or reused). */
async function checkReleaseFolder(ctx: Pick<Ctx, "runner" | "bins" | "env" | "configDir">, dir: string): Promise<string | undefined> {
  const node = ctx.bins.node ?? process.execPath;
  if (!node.startsWith("/")) return "the node binary is not an absolute path";
  const configPath = ctx.env.HERDR_WEBUI_CONFIG ?? join(ctx.configDir, "config.json");
  const check = await ctx.runner.apply({
    argv: [node, join(dir, "src", "server", "main.ts"), "check"],
    timeoutMs: CHECK_TIMEOUT_MS,
    network: false,
    cwd: dir,
    env: { HERDR_WEBUI_CONFIG: configPath },
  });
  if (check.code !== 0 || check.timedOut) return `main.ts check failed: ${firstLine(check)}`;
  return undefined;
}

const failedRun = (err: unknown): { code: number | null; timedOut: boolean; stdout: string; stderr: string; truncated: boolean; facts: Record<string, unknown> } => ({
  code: null, timedOut: false, stdout: "", stderr: msgOf(err), truncated: false, facts: {},
});
const applySafe = async (ctx: Pick<Ctx, "runner">, argv: string[], timeoutMs: number) => {
  try {
    return await ctx.runner.apply({ argv, timeoutMs, network: false });
  } catch (err) {
    return failedRun(err);
  }
};
async function resetFailed(ctx: Pick<Ctx, "runner" | "bins">): Promise<void> {
  const sys = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  await applySafe(ctx, [sys, "--user", "reset-failed", "herdr-webui"], RESET_TIMEOUT_MS);
}

async function copyTree(ctx: Pick<Ctx, "fs">, src: string, dst: string, skip: readonly string[]): Promise<void> {
  if (ctx.fs.copyTree === undefined) throw new Error("this filesystem seam cannot copy directories");
  await ctx.fs.copyTree(src, dst, { skip });
}

/** [b4-r e2e fault 3] copyTree/tar/npm keep the checkout's or umask's group-write bits; teamtrust refuses
 *  a release folder or persona dir that is group/world-writable, so clear them over the whole release. */
async function chmodGoW(ctx: Pick<Ctx, "fs">, root: string): Promise<void> {
  const walk = async (p: string, st: SetupStat): Promise<void> => {
    if (st.isSymbolicLink()) return;
    const mode = st.mode & 0o777;
    const next = mode & ~0o022;
    if (next !== mode) await ctx.fs.chmod(p, next);
    if (!st.isDirectory()) return;
    for (const name of await ctx.fs.readdir(p)) await walk(join(p, name), await ctx.fs.lstat(join(p, name)));
  };
  await walk(root, await ctx.fs.lstat(root));
}

async function resolveCommit(ctx: Pick<Ctx, "runner" | "repo">, git: string, input: string | undefined): Promise<string> {
  const ref = input ?? "HEAD";
  if (ref === "" || ref.length > 256 || /[\u0000-\u0020\u007f]/.test(ref) || ref.startsWith("-") || /[{}]/.test(ref)) throw new Error("the commit reference is not a plain git ref or sha");
  const r = await ctx.runner.probe({
    argv: [git, ...GIT_ARGS, "-C", ctx.repo, "rev-parse", "--verify", `${ref}^{commit}`],
    timeoutMs: TIMEOUTS.git,
    env: GIT_ENV,
  });
  const sha = r.stdout.trim();
  if (r.code !== 0 || r.timedOut || !COMMIT_RE.test(sha)) throw new Error(`cannot resolve ${ref} to a 40-hex commit: ${tail(r)}`);
  return sha;
}

const firstLine = (r: { stdout: string; stderr: string; code: number | null; timedOut: boolean }): string => tail(r);

export interface ReleaseOpts {
  commit?: string;
  noRestart?: boolean;
  verifyMinPollMs?: number;
  verifyService?: (ctx: Ctx, o?: { minPollMs?: number }) => Promise<Check[]>;
  inUse?: (dir: string) => Promise<boolean>;
  keep?: number;
}

const okChecks = (checks: readonly Check[]): string | undefined => {
  // [r2 #4] after rotate, verify.token is a warning in this check, not a failure
  const bad = checks.filter((c) => !c.ok && c.level === "block" && c.id !== "verify.token");
  return bad.length === 0 ? undefined : bad.map((c) => c.text).join("; ");
};

const verifyAgainst = async (
  ctx: Ctx,
  fn: (ctx: Ctx, o?: { minPollMs?: number }) => Promise<Check[]>,
  repoDir: string,
  opts: ReleaseOpts,
): Promise<{ why?: string; warnings: string[] }> => {
  const checks = await fn({ ...ctx, repo: repoDir }, opts.verifyMinPollMs !== undefined ? { minPollMs: opts.verifyMinPollMs } : undefined);
  // [r2 #4] a verify.token block with ok:false stays a warning (both warn and block levels)
  const warnings = checks.filter((c) => !c.ok && (c.level !== "block" || c.id === "verify.token")).map((c) => c.text);
  const why = okChecks(checks);
  return why === undefined ? { warnings } : { why, warnings };
};

const MANUAL_COMMANDS = ["systemctl --user reset-failed herdr-webui", "systemctl --user restart herdr-webui"];

export async function releaseDeploy(ctx: Ctx, opts: ReleaseOpts = {}): Promise<ReleaseOutcome> {
  const out = outcome();
  const layout = releaseLayout(ctx);
  const verify = opts.verifyService ?? verifyService;
  const noRestart = opts.noRestart === true;
  let tempDir: string | undefined;
  let archivePath: string | undefined;
  let createdFinal: string | undefined;
  let oldCurrent: string | undefined;
  let oldPrevious: string | undefined;
  let leaveCritical: (() => void) | undefined;
  const cleanupBeforeSwitch = async (): Promise<void> => {
    await removeTemp(ctx, tempDir, archivePath);
    if (createdFinal !== undefined) await ctx.fs.rm(createdFinal, { recursive: true, force: true }).catch(() => {});
  };
  preSwitchCleanup = cleanupBeforeSwitch;
  installSignalHandlers();

  try {
    // [lc109-last 1] a restart must not cut off a host team start; refuse before anything changes
    if (!noRestart) {
      const blocked = releaseStartCheck(await hostTeamStarts(ctx));
      if (blocked !== undefined) return fail(out, blocked);
    }
    await cleanupStale(ctx, layout); // [r2 #1] before the layout checks
    await ensureLayout(ctx, layout, true);
    const unitSnap = await snapshotUnit(ctx, layout); // [r2 #3] before install.sh can overwrite it
    if (unitSnap.error !== undefined) return fail(out, unitSnap.error); // [r3 C] symlink/non-regular unit
    const hasGit = await ctx.fs.lstat(join(ctx.repo, ".git")).then(() => true, () => false);
    let commit: string | null;
    let id: string;
    let builtAt: string;
    if (hasGit) {
      // [r4 B2] repository-local attributes can run commands during git archive
      const attrs = join(ctx.repo, ".git", "info", "attributes");
      if ((await ctx.fs.lstat(attrs).catch(() => undefined)) !== undefined) {
        return fail(out, `refused: ${attrs} exists: repository attributes can run commands during git archive; remove it and re-run`);
      }
      const git = ctx.bins.git;
      if (git === undefined || !git.startsWith("/")) return fail(out, "git was not found in a trusted directory: install git, then re-run");
      commit = await resolveCommit(ctx, git, opts.commit);
      id = commit.slice(0, 12);
    } else {
      // [r4 B4] a commit cannot be chosen without git history
      if (opts.commit !== undefined) return fail(out, "this checkout has no .git: a commit cannot be chosen");
      commit = null;
      builtAt = new Date(ctx.now()).toISOString();
      id = `t${builtAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}`;
    }
    out.releaseId = id;
    const finalDir = join(layout.releasesDir, id);

    // an existing release with the same commit is reused (a retry after a failed switch);
    // an id used by another commit refuses.
    let reuse = false;
    const existing = await ctx.fs.lstat(finalDir).catch(() => undefined);
    if (existing !== undefined) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) return fail(out, `the release path ${finalDir} is not a real directory`);
      const info = await readReleaseInfo(ctx.fs, finalDir);
      if (info === undefined) return fail(out, `the existing release ${id} has no valid release.json`);
      if (info.commit !== commit) return fail(out, `the release id ${id} is already used by commit ${info.commit ?? "a tarball"}`);
      if (!(await ctx.fs.lstat(join(finalDir, "dist", "web", "index.html")).then((s) => s.isFile(), () => false))) return fail(out, `the existing release ${id} has no dist/web/index.html`);
      // [r2 #8] a reused release repeats step 4's check too
      const reusedCheck = await checkReleaseFolder(ctx, finalDir);
      if (reusedCheck !== undefined) return fail(out, reusedCheck);
      reuse = true;
    } else {
      tempDir = await makeTempDir(ctx, layout);
      archivePath = `${tempDir}.tar`;
      if (hasGit) {
        // 1) git archive of the commit (hardened git flags; uncommitted files never get in)
        const git = ctx.bins.git!;
        const ar = await ctx.runner.apply({
          argv: [git, ...GIT_ARGS, "-C", ctx.repo, "archive", "--format=tar", `--output=${archivePath}`, commit!],
          timeoutMs: TIMEOUTS.git,
          network: false,
          env: GIT_ENV,
        });
        if (ar.code !== 0 || ar.timedOut) {
          await removeTemp(ctx, tempDir, archivePath);
          tempDir = undefined;
          return fail(out, `git archive of ${commit!.slice(0, 7)} failed: ${firstLine(ar)}`);
        }
        const tarBin = ctx.bins.tar ?? "/usr/bin/tar";
        const ex = await ctx.runner.apply({
          argv: [tarBin, "--no-same-owner", "--no-same-permissions", "-xf", archivePath, "-C", tempDir],
          timeoutMs: TIMEOUTS.git,
          network: false,
        });
        await ctx.fs.unlink(archivePath).catch(() => {});
        archivePath = undefined;
        if (ex.code !== 0 || ex.timedOut) {
          await removeTemp(ctx, tempDir, archivePath);
          tempDir = undefined;
          return fail(out, `extracting the release archive failed: ${firstLine(ex)}`);
        }
      } else {
        // no .git (tarball): copy the checkout tree without node_modules/dist/.git
        archivePath = undefined;
        try {
          await copyTree(ctx, ctx.repo, tempDir, [".git", "node_modules", "dist"]);
          await ctx.fs.chmod(tempDir, 0o700); // cp may copy the checkout root's mode onto the temp dir
        } catch (err) {
          await removeTemp(ctx, tempDir, archivePath);
          tempDir = undefined;
          return fail(out, `copying the checkout tree failed: ${msgOf(err)}`);
        }
      }
      // 2) dependencies: the lock file must equal the checkout's, then copy node_modules
      const lockCopy = await ctx.fs.readBytes(join(tempDir, "package-lock.json"), MAX_READ).catch(() => undefined);
      const lockRepo = await ctx.fs.readBytes(join(ctx.repo, "package-lock.json"), MAX_READ).catch(() => undefined);
      if (lockCopy === undefined || lockRepo === undefined || !lockCopy.equals(lockRepo)) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, "package-lock.json differs from the checkout: run npm ci first");
      }
      const nmSt = await ctx.fs.lstat(join(ctx.repo, "node_modules")).catch(() => undefined);
      if (nmSt === undefined || !nmSt.isDirectory() || nmSt.isSymbolicLink()) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, "the checkout has no node_modules directory: run npm ci first");
      }
      // [r2 #10 + r4 B3] node_modules/.package-lock.json must exist and agree with the lock file
      const hiddenLockBuf = await ctx.fs.readBytes(join(ctx.repo, "node_modules", ".package-lock.json"), MAX_READ).catch(() => undefined);
      if (hiddenLockBuf === undefined) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, "the checkout has no node_modules/.package-lock.json: run npm ci first");
      }
      {
        const lockWhy = checkHiddenLock(lockRepo.toString("utf8"), hiddenLockBuf.toString("utf8"));
        if (lockWhy !== undefined) {
          await removeTemp(ctx, tempDir, archivePath);
          tempDir = undefined;
          return fail(out, lockWhy);
        }
      }
      try {
        await ctx.fs.rm(join(tempDir, "node_modules"), { recursive: true, force: true }).catch(() => {});
        await copyTree(ctx, join(ctx.repo, "node_modules"), join(tempDir, "node_modules"), []);
      } catch (err) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, `copying node_modules offline failed: ${msgOf(err)}`);
      }
      // 3) build inside the copy with the commit from the env (git checkouts only), then prune dev packages offline
      const npm = ctx.bins.npm;
      if (npm === undefined || !npm.startsWith("/")) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, "npm was not found in a trusted directory: install Node.js/npm, then re-run");
      }
      const build = await ctx.runner.apply({
        argv: [npm, "run", "build"],
        timeoutMs: TIMEOUTS.build,
        network: false,
        cwd: tempDir,
        ...(commit !== null ? { env: { [RELEASE_COMMIT_ENV]: commit } } : {}),
      });
      if (build.code !== 0 || build.timedOut) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, `the build failed: ${firstLine(build)}`);
      }
      const prune = await ctx.runner.apply({
        argv: [npm, "prune", "--omit=dev", "--ignore-scripts", "--offline", "--no-audit", "--no-fund"],
        timeoutMs: TIMEOUTS.npm,
        network: false,
        cwd: tempDir,
      });
      if (prune.code !== 0 || prune.timedOut) out.warnings.push(`pruning dev packages failed (${firstLine(prune)}); they are kept in the release`);
      // 4) main.ts check from the release copy
      const checkWhy = await checkReleaseFolder(ctx, tempDir);
      if (checkWhy !== undefined) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, checkWhy);
      }
      // [lc109-last 2 P2] repeat the restart safety check after the build/check, before release.json
      if (!noRestart) {
        const blocked = releaseStartCheck(await hostTeamStarts(ctx));
        if (blocked !== undefined) {
          await removeTemp(ctx, tempDir, archivePath);
          tempDir = undefined;
          return fail(out, blocked);
        }
      }
      // [b4-r e2e fault 3] before the rename, make every file and folder of the release not group/world-writable
      try { await chmodGoW(ctx, tempDir); } catch (err) {
        await removeTemp(ctx, tempDir, archivePath);
        tempDir = undefined;
        return fail(out, `could not make the release files private: ${msgOf(err)}`);
      }
      // release.json is written before the atomic rename into the final folder
      builtAt = new Date(ctx.now()).toISOString();
      const info: ReleaseInfo = { v: 1, commit, source: resolve(ctx.repo), builtAt };
      await ctx.fs.writeNew(join(tempDir, "release.json"), JSON.stringify(info) + "\n", 0o600);
      await ctx.fs.fsyncPath(join(tempDir, "release.json")).catch(() => {});
      // 5) rename to the final folder, then previous, then current (atomic renames).
      // [r3 B] an abort before the switch must stop the deploy here; enter the critical
      // section synchronously after the check (no await between) so no signal slips in.
      if (aborting) await new Promise(() => {});
      leaveCritical = enterCritical();
      await ctx.fs.rename(tempDir, finalDir);
      createdFinal = finalDir;
      tempDir = undefined;
    }

    oldCurrent = await linkId(ctx, layout.currentLink, layout);
    oldPrevious = await linkId(ctx, layout.previousLink, layout);
    if (leaveCritical === undefined) {
      // [r3 B] reuse path: abort before the switch, then enter critical synchronously
      if (aborting) await new Promise(() => {});
      leaveCritical = enterCritical();
    }
    try {
      if (oldCurrent !== undefined && oldCurrent !== id) await setLink(ctx, layout.previousLink, layout, oldCurrent);
      if (oldCurrent !== id) await setLink(ctx, layout.currentLink, layout, id);
    } catch (err) {
      // restore the links: current first, then previous (each atomic)
      if (oldCurrent !== undefined) await setLink(ctx, layout.currentLink, layout, oldCurrent).catch(() => {});
      else await removeLink(ctx, layout.currentLink).catch(() => {});
      if (oldCurrent !== undefined && oldCurrent !== id) {
        if (oldPrevious !== undefined) await setLink(ctx, layout.previousLink, layout, oldPrevious).catch(() => {});
        else await removeLink(ctx, layout.previousLink).catch(() => {});
      }
      if (createdFinal !== undefined && oldCurrent !== id) await ctx.fs.rm(createdFinal, { recursive: true, force: true }).catch(() => {});
      return fail(out, `switching the release links failed: ${msgOf(err)}`);
    }
    if (createdFinal !== undefined) createdFinal = undefined; // it is now the release directory

    if (noRestart) {
      // [r2 #12] on a first deploy the unit may still point at the checkout; a restart
      // alone would keep running the checkout, so do not claim a restart switches.
      const pointsAtCurrent = unitPointsAtCurrent(unitSnap, layout);
      if (pointsAtCurrent === false) {
        out.done.push(`release ${id} built${reuse ? " (reused)" : ""} and switched current; the unit still points at the checkout - run deploy/install.sh before the next restart (a restart alone will not switch)`);
      } else {
        out.done.push(`release ${id} built${reuse ? " (reused)" : ""} and switched current; restart pending`);
      }
      await pruneAfter(ctx, opts, out);
      return out;
    }

    // 6) install the unit from the NEW release folder (never uncommitted checkout files),
    // reset-failed before the first restart, restart, verify the release's own dist/web.
    const rollbackTarget = oldCurrent !== id ? oldCurrent : oldPrevious;
    const reusedRollback = oldCurrent === id;
    // [r3 A] reused current with no oldPrevious while the unit already points at
    // app/current: deleting current would leave the service down and back refused.
    // Keep current (and verify finalDir) instead.
    const keepReusedCurrent = reusedRollback && oldPrevious === undefined && unitPointsAtCurrent(unitSnap, layout) === true;
    const step6Fail = async (reason: string): Promise<ReleaseOutcome> => {
      out.failed.push(reason);
      out.code = EXIT.partial;
      // point current back (to oldCurrent, or oldPrevious when current already was the new
      // release; no previous -> first-deploy behaviour), restore previous, restore the exact unit.
      try {
        if (keepReusedCurrent) {
          // current stays on the reused release; nothing to relink
        } else if (reusedRollback) {
          if (oldPrevious !== undefined) {
            await setLink(ctx, layout.currentLink, layout, oldPrevious);
            await removeLink(ctx, layout.previousLink).catch(() => {});
          } else {
            await removeLink(ctx, layout.currentLink);
            await removeLink(ctx, layout.previousLink).catch(() => {});
          }
        } else {
          if (oldCurrent !== undefined) await setLink(ctx, layout.currentLink, layout, oldCurrent);
          else await removeLink(ctx, layout.currentLink);
          if (oldPrevious !== undefined) await setLink(ctx, layout.previousLink, layout, oldPrevious);
          else await removeLink(ctx, layout.previousLink);
        }
      } catch (err) {
        out.warnings.push(`restoring the release links failed: ${msgOf(err)}`);
      }
      const unitErr = await restoreUnitSnapshot(ctx, layout, unitSnap);
      if (unitErr !== undefined) out.warnings.push(unitErr);
      const sys = ctx.bins.systemctl ?? "/usr/bin/systemctl";
      await applySafe(ctx, [sys, "--user", "daemon-reload"], RESET_TIMEOUT_MS);
      // reset-failed then restart the old release (or the checkout on a first deploy)
      await resetFailed(ctx);
      const rst = await applySafe(ctx, [sys, "--user", "restart", "herdr-webui"], RESTART_TIMEOUT_MS);
      if (rst.code !== 0 || rst.timedOut) {
        out.failed.push(`the rollback restart failed: ${firstLine(rst)}`);
        out.manual.push(...MANUAL_COMMANDS);
        return out;
      }
      const rollbackRepo = keepReusedCurrent ? finalDir : rollbackTarget !== undefined ? join(layout.releasesDir, rollbackTarget) : ctx.repo;
      let vwhy: string | undefined;
      try {
        const v = await verifyAgainst(ctx, verify, rollbackRepo, opts);
        out.warnings.push(...v.warnings);
        vwhy = v.why;
      } catch (err) { vwhy = msgOf(err); }
      if (vwhy !== undefined) {
        out.failed.push(`the rollback verification failed: ${vwhy}`);
        out.manual.push(...MANUAL_COMMANDS);
        return out;
      }
      out.done.push(keepReusedCurrent ? `release ${id} was already current and stays current` : rollbackTarget !== undefined ? `switched back to release ${rollbackTarget}` : "switched back to the checkout");
      return out;
    };

    const bash = ctx.bins.bash ?? "/bin/bash";
    const sys = ctx.bins.systemctl ?? "/usr/bin/systemctl";
    let inst: Awaited<ReturnType<typeof applySafe>>;
    try {
      inst = await ctx.runner.apply({
        argv: [bash, join(finalDir, "deploy", "install.sh")], // [r2 #11] run install.sh from the new release
        timeoutMs: TIMEOUTS.installer,
        network: false,
        cwd: finalDir,
      });
    } catch (err) {
      inst = failedRun(err);
    }
    if (inst.code !== 0 || inst.timedOut) return await step6Fail(`deploy/install.sh failed: ${firstLine(inst)}`);
    await resetFailed(ctx);
    const restart = await applySafe(ctx, [sys, "--user", "restart", "herdr-webui"], RESTART_TIMEOUT_MS);
    if (restart.code !== 0 || restart.timedOut) return await step6Fail(`restarting the service failed: ${firstLine(restart)}`);
    let vwhy: string | undefined;
    try {
      const v = await verifyAgainst(ctx, verify, finalDir, opts);
      out.warnings.push(...v.warnings);
      vwhy = v.why;
    } catch (err) { vwhy = msgOf(err); }
    if (vwhy !== undefined) return await step6Fail(`the new release did not verify: ${vwhy}`);
    out.done.push(`release ${id} deployed (${commit !== null ? commit.slice(0, 7) : "tarball"})${reuse ? " (existing release reused)" : ""}`);
    await pruneAfter(ctx, opts, out);
    return out;
  } catch (err) {
    if (tempDir !== undefined || archivePath !== undefined) await removeTemp(ctx, tempDir, archivePath);
    if (createdFinal !== undefined) await ctx.fs.rm(createdFinal, { recursive: true, force: true }).catch(() => {});
    return fail(out, msgOf(err));
  } finally {
    if (leaveCritical !== undefined) leaveCritical();
    if (preSwitchCleanup === cleanupBeforeSwitch) preSwitchCleanup = undefined;
    removeSignalHandlers();
  }
}

async function pruneAfter(ctx: Ctx, opts: ReleaseOpts, out: ReleaseOutcome): Promise<void> {
  try {
    const r = await pruneReleases(ctx, { keep: opts.keep ?? RELEASE_KEEP, ...(opts.inUse !== undefined ? { inUse: opts.inUse } : {}) });
    out.removed = r.removed;
    out.warnings.push(...r.warnings);
  } catch (err) {
    out.warnings.push(`pruning old releases failed: ${msgOf(err)}`);
  }
}

export async function releaseBack(ctx: Ctx, opts: ReleaseOpts = {}): Promise<ReleaseOutcome> {
  const out = outcome();
  const layout = releaseLayout(ctx);
  const verify = opts.verifyService ?? verifyService;
  let leaveCritical: (() => void) | undefined;
  installSignalHandlers();
  try {
    // [lc109-last 1] back restarts too: refuse before anything changes when a start runs
    const blocked = releaseStartCheck(await hostTeamStarts(ctx));
    if (blocked !== undefined) return fail(out, blocked);
    await cleanupStale(ctx, layout); // [r2 #1] before the layout checks
    await ensureLayout(ctx, layout, false);
    const oldCurrent = await linkId(ctx, layout.currentLink, layout);
    const oldPrevious = await linkId(ctx, layout.previousLink, layout);
    if (oldCurrent === undefined) return fail(out, "refused: there is no current release");
    if (oldPrevious === undefined) return fail(out, "refused: there is no previous release to go back to");
    if (oldCurrent === oldPrevious) return fail(out, `refused: current and previous are the same release (${oldCurrent})`);
    const curInfo = await readReleaseInfo(ctx.fs, join(layout.releasesDir, oldCurrent));
    const prevInfo = await readReleaseInfo(ctx.fs, join(layout.releasesDir, oldPrevious));
    if (curInfo === undefined) return fail(out, `refused: the current release ${oldCurrent} has no valid release.json`);
    if (prevInfo === undefined) return fail(out, `refused: the previous release ${oldPrevious} has no valid release.json`);
    leaveCritical = enterCritical(); // [r2 #6] from the switch until the result
    // [r2 #9] swap: current <- oldPrevious first, then previous <- oldCurrent (each atomic)
    try {
      await setLink(ctx, layout.currentLink, layout, oldPrevious);
      await setLink(ctx, layout.previousLink, layout, oldCurrent);
    } catch (err) {
      await setLink(ctx, layout.currentLink, layout, oldCurrent).catch(() => {});
      await setLink(ctx, layout.previousLink, layout, oldPrevious).catch(() => {});
      return fail(out, `swapping the release links failed: ${msgOf(err)}`);
    }
    const sys = ctx.bins.systemctl ?? "/usr/bin/systemctl";
    await resetFailed(ctx); // [r2 #5] before the first restart
    const restart = await applySafe(ctx, [sys, "--user", "restart", "herdr-webui"], RESTART_TIMEOUT_MS);
    let why: string | undefined = (restart.code !== 0 || restart.timedOut) ? `restarting the service failed: ${firstLine(restart)}` : undefined;
    if (why === undefined) {
      try {
        const v = await verifyAgainst(ctx, verify, join(layout.releasesDir, oldPrevious), opts);
        out.warnings.push(...v.warnings);
        why = v.why;
      } catch (err) { why = msgOf(err); }
    }
    if (why === undefined) {
      out.done.push(`back to release ${oldPrevious} (previous is now ${oldCurrent})`);
      out.releaseId = oldPrevious;
      await pruneAfter(ctx, opts, out);
      return out;
    }
    // back failed: swap links back (current first), reset-failed, restart and verify the release that was current
    out.failed.push(why);
    out.code = EXIT.partial;
    try {
      await setLink(ctx, layout.currentLink, layout, oldCurrent);
      await setLink(ctx, layout.previousLink, layout, oldPrevious);
    } catch (err) {
      out.warnings.push(`restoring the links failed: ${msgOf(err)}`);
    }
    await resetFailed(ctx);
    const rst = await applySafe(ctx, [sys, "--user", "restart", "herdr-webui"], RESTART_TIMEOUT_MS);
    if (rst.code !== 0 || rst.timedOut) {
      out.failed.push(`the rollback restart failed: ${firstLine(rst)}`);
      out.manual.push(...MANUAL_COMMANDS);
      return out;
    }
    let vwhy: string | undefined;
    try {
      const v = await verifyAgainst(ctx, verify, join(layout.releasesDir, oldCurrent), opts);
      out.warnings.push(...v.warnings);
      vwhy = v.why;
    } catch (err) { vwhy = msgOf(err); }
    if (vwhy !== undefined) {
      out.failed.push(`the rollback verification failed: ${vwhy}`);
      out.manual.push(...MANUAL_COMMANDS);
      return out;
    }
    out.done.push(`switched back to release ${oldCurrent}`);
    return out;
  } catch (err) {
    return fail(out, msgOf(err));
  } finally {
    if (leaveCritical !== undefined) leaveCritical();
    removeSignalHandlers();
  }
}

export interface PruneResult { removed: string[]; kept: string[]; warnings: string[] }

async function runningReleaseIds(ctx: Pick<Ctx, "fs">, layout: ReleaseLayout, ids: readonly string[]): Promise<Set<string> | undefined> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  let procs: string[];
  // [r2 #7] if /proc cannot be listed delete nothing (fail closed)
  try { procs = await ctx.fs.readdir("/proc"); } catch { return undefined; }
  const needles = ids.map((id) => ({ id, dir: join(layout.releasesDir, id) }));
  const inRelease = (target: string, dir: string): boolean => {
    const clean = target.replace(/ \(deleted\)$/, "");
    return clean === dir || clean.startsWith(`${dir}/`);
  };
  for (const pid of procs.filter((p) => /^\d+$/.test(p)).slice(0, 8192)) {
    let raw: string;
    try { raw = (await ctx.fs.readBytes(`/proc/${pid}/cmdline`, 128 * 1024)).toString("utf8"); } catch { raw = ""; }
    if (raw !== "") {
      for (const n of needles) {
        if (out.has(n.id)) continue;
        let at = 0;
        while ((at = raw.indexOf(n.dir, at)) >= 0) {
          const before = at === 0 ? "\0" : raw[at - 1]!;
          const after = raw[at + n.dir.length] ?? "";
          if ((before === "\0" || before === "") && (after === "/" || after === "\0" || after === "")) { out.add(n.id); break; }
          at += n.dir.length;
        }
      }
    }
    // [r2 #7] also compare /proc/<pid>/cwd
    let cwd: string | undefined;
    try { cwd = await ctx.fs.readlink?.(`/proc/${pid}/cwd`); } catch { cwd = undefined; }
    if (cwd === undefined) continue;
    for (const n of needles) {
      if (!out.has(n.id) && inRelease(cwd, n.dir)) out.add(n.id);
    }
  }
  return out;
}

export async function pruneReleases(ctx: Ctx, o: { keep?: number; inUse?: (dir: string) => Promise<boolean> } = {}): Promise<PruneResult> {
  const layout = releaseLayout(ctx);
  const keep = o.keep ?? RELEASE_KEEP;
  await ensureLayout(ctx, layout, false);
  const currentId = await linkId(ctx, layout.currentLink, layout);
  const previousId = await linkId(ctx, layout.previousLink, layout);
  const protectedIds = new Set<string>();
  if (currentId !== undefined) protectedIds.add(currentId);
  if (previousId !== undefined) protectedIds.add(previousId);
  const candidates: Array<{ id: string; dir: string; time: number }> = [];
  const warnings: string[] = [];
  const invalid = new Set<string>();
  for (const e of await ctx.fs.readdir(layout.releasesDir)) {
    if (!isReleaseId(e)) continue;
    const dir = join(layout.releasesDir, e);
    const st = await ctx.fs.lstat(dir).catch(() => undefined);
    if (st === undefined || !st.isDirectory() || st.isSymbolicLink()) continue;
    const info = await readReleaseInfo(ctx.fs, dir);
    if (info === undefined) { invalid.add(e); warnings.push(`release ${e} has no valid release.json; kept it`); continue; }
    const mtime = (st as unknown as { mtimeMs?: number }).mtimeMs ?? 0;
    const time = Number.isNaN(Date.parse(info.builtAt)) ? mtime : Date.parse(info.builtAt);
    candidates.push({ id: e, dir, time });
  }
  candidates.sort((a, b) => b.time - a.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keepIds = new Set(candidates.slice(0, keep).map((c) => c.id));
  const running = o.inUse === undefined ? await runningReleaseIds(ctx, layout, candidates.map((c) => c.id)) : new Set<string>();
  if (o.inUse === undefined && running === undefined) {
    // [r2 #7] /proc could not be listed: protect every candidate and delete nothing
    for (const c of candidates) protectedIds.add(c.id);
    warnings.push("could not list /proc; deleted no releases");
  } else if (o.inUse !== undefined) {
    for (const c of candidates) {
      try {
        if (await o.inUse(c.dir)) protectedIds.add(c.id);
      } catch (err) {
        protectedIds.add(c.id);
        warnings.push(`could not check whether release ${c.id} is in use; kept it (${msgOf(err)})`);
      }
    }
  } else if (running !== undefined) {
    for (const id of running) protectedIds.add(id);
  }
  const removed: string[] = [];
  const kept: string[] = [];
  for (const id of [...invalid].sort()) kept.push(id);
  for (const c of candidates) {
    if (keepIds.has(c.id) || protectedIds.has(c.id)) { kept.push(c.id); continue; }
    const st = await ctx.fs.lstat(c.dir).catch(() => undefined);
    if (st === undefined) continue;
    if (!st.isDirectory() || st.isSymbolicLink()) {
      warnings.push(`release ${c.id} changed to a symlink or file before pruning; kept it`);
      kept.push(c.id);
      continue;
    }
    // [r2 #7] rename to .tmp-* first, then delete, so a half-deleted release is never a valid id
    const trash = join(layout.releasesDir, `.tmp-prune-${c.id}-${process.pid}-${randomBytes(3).toString("hex")}`);
    let renamed = false;
    try {
      await ctx.fs.rename(c.dir, trash);
      renamed = true;
      await ctx.fs.rm(trash, { recursive: true, force: true });
      removed.push(c.id);
    } catch (err) {
      warnings.push(`could not remove release ${c.id}: ${msgOf(err)}`);
      if (!renamed) kept.push(c.id);
      else removed.push(c.id);
    }
  }
  return { removed, kept, warnings };
}

// --- CLI door ---------------------------------------------------------------------------------------

export interface ReleaseDeps {
  env?: NodeJS.ProcessEnv;
  io?: Out;
  fs?: SetupFs;
  runner?: Runner;
  now?(): number;
  fetch?: typeof fetch;
  uid?: number;
  home?: string;
  repo?: string;
  lockHeld?: boolean;
  bins?: Record<string, string>;
  verifyService?: (ctx: Ctx, o?: { minPollMs?: number }) => Promise<Check[]>;
}

const USAGE = [
  "herdr-webui release",
  "",
  "usage: release.ts deploy [<commit>] [--no-restart]",
  "       release.ts back",
  "",
  "  deploy    build a commit into its own release folder and switch current to it",
  "            (exit 0 ok; 1 refused or failed before the switch; 3 switched but",
  "            verification failed and was switched back, or the rollback failed)",
  "  back      swap current and previous, restart and verify (exit 1 refused; 3 failed)",
  "",
  "  --no-restart  build and switch current only; the service keeps running the old",
  "                release until the next restart",
  "  --help        this text",
  "",
  "Deploy runs through deploy/setup.sh (it holds the setup lock on fd 9).",
].join("\n");

const repoOf = (): string => {
  const here = dirname(fileURLToPath(import.meta.url));
  let dir = here;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return resolve(here, "..", "..", "..");
};

export async function releaseMain(argv: readonly string[], deps: ReleaseDeps = {}): Promise<number> {
  installSignalHandlers();
  try {
    return await runReleaseMain(argv, deps);
  } finally {
    removeSignalHandlers();
  }
}

async function runReleaseMain(argv: readonly string[], deps: ReleaseDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const io: Out = deps.io ?? {
    out: (s) => { process.stdout.write(`${s}\n`); },
    err: (s) => { process.stderr.write(`${s}\n`); },
    isTty: process.stdout.isTTY === true,
  };
  const uid = deps.uid ?? (process.getuid?.() ?? 0);
  const home = deps.home ?? env.HOME ?? "";
  const repo = deps.repo ?? repoOf();
  if (home === "" || !home.startsWith("/")) {
    io.err("refused: HOME must be an absolute path");
    return EXIT.usage;
  }
  const configDir = configDirOf(env, home);
  if (configDir === undefined) {
    io.err("refused: HERDR_WEBUI_CONFIG must be an absolute path");
    return EXIT.usage;
  }
  let cmd: "deploy" | "back" | undefined;
  let commit: string | undefined;
  let noRestart = false;
  let help = false;
  for (const a of argv) {
    if (a === "--help" || a === "-h") { help = true; continue; }
    if (a === "--no-restart") {
      if (noRestart) { io.err(`usage error: repeated --no-restart\n${USAGE}`); return EXIT.usage; }
      noRestart = true;
      continue;
    }
    if (a.startsWith("-")) { io.err(`usage error: unknown option ${a}\n${USAGE}`); return EXIT.usage; }
    if (cmd === undefined) {
      if (a === "deploy" || a === "back") { cmd = a; continue; }
      io.err(`usage error: unknown command "${a}"\n${USAGE}`);
      return EXIT.usage;
    }
    if (cmd === "deploy" && commit === undefined) { commit = a; continue; }
    io.err(`usage error: unexpected argument "${a}"\n${USAGE}`);
    return EXIT.usage;
  }
  if (help) { io.out(USAGE); return EXIT.ok; }
  if (cmd === undefined) { io.err(USAGE); return EXIT.usage; }
  if (cmd === "back") {
    if (commit !== undefined || noRestart) { io.err(`usage error: back takes no arguments or flags\n${USAGE}`); return EXIT.usage; }
  }
  const fs = deps.fs ?? realFs();
  const held = deps.lockHeld ?? await lockHeld(fs, env, configDir);
  if (!held) {
    io.err("refused: the setup lock is not held - run this through deploy/setup.sh (it takes the lock)");
    return EXIT.refused;
  }
  const dataDir = join(home, ".local", "share", "herdr-webui");
  const configPath = env.HERDR_WEBUI_CONFIG !== undefined ? env.HERDR_WEBUI_CONFIG : join(configDir, "config.json");
  const refuse = await refusedDirs({ env, fs, home, repo, configDir, uid, dataDir });
  const bins: Record<string, string> = { ...(deps.bins ?? {}) };
  if (bins.node === undefined) bins.node = process.execPath;
  const trusted = await trustedPath({ env, uid, fs, refuse, nodeReal: bins.node });
  const runner = deps.runner ?? createRunner({ env, configPath, trustedPath: trusted });
  if (deps.runner === undefined) {
    for (const b of ["git", "npm", "bash", "systemctl", "loginctl", "tar"]) {
      if (bins[b] !== undefined) continue;
      const r = await resolveBinary(b, { env, uid, fs, refuse }).catch(() => undefined);
      if (r !== undefined && r.ok) bins[b] = r.path;
    }
  }
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid, env, fs, runner,
    prompt: { interactive: false, ask: async () => undefined },
    bins,
    now: deps.now ?? Date.now,
    fetch: deps.fetch ?? fetch,
    io,
    flags: { command: "install", yes: true, features: undefined, noFeatures: false, acceptRisk: [], dryRun: false, noStart: false, noRestart, pull: "ask", force: false, pulled: false, help: false },
    answers: {},
    consent: new Set(),
    state: {},
    lockHeld: true,
    dryRun: false,
  };
  const opts: ReleaseOpts = {
    ...(commit !== undefined ? { commit } : {}),
    noRestart,
    ...(deps.verifyService !== undefined ? { verifyService: deps.verifyService } : {}),
  };
  const out = cmd === "deploy" ? await releaseDeploy(ctx, opts) : await releaseBack(ctx, opts);
  io.out(renderReleaseOutcome(out));
  return out.code;
}

// run as the CLI (deploy/setup.sh execs node src/server/setup/release.ts ...)
const selfPath = () => { try { return resolve(fileURLToPath(import.meta.url)); } catch { return undefined; } };
const invokedPath = () => { try { return resolve(process.argv[1]!); } catch { return undefined; } };
if (selfPath() !== undefined && invokedPath() !== undefined && selfPath() === invokedPath()) {
  try {
    process.exitCode = await releaseMain(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${msgOf(err)}\n`);
    process.exitCode = EXIT.refused;
  }
}
