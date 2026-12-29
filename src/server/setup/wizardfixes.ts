// [w99197bf0-b3b] The engine's fix op: fixed installables (exact versions, public registry
// forced, scripts off), herdr's pi integration, S8 permissions by index and restore-config.
// No free text from the request ever reaches a command line: ids pick constants and the
// folder list comes from the engine's own check / fresh computation.
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import {
  SETUP_ENGINE_FIX_IDS, SETUP_INSTALLABLES, SETUP_PATH_RE, SETUP_PATHS_MAX, parseSetupDraft,
  type SetupEngineFixId, type SetupInstallableId, type SetupJob, type SetupJobStep, type SetupJobStepState,
  type SetupReport, type SetupRequest,
} from "../../shared/setup.ts";
import { validateConfig } from "../config.ts";
import { effectiveSessionPath, refusedDirs } from "./checks.ts";
import { dirTrusted } from "./resolve.ts";
import { parseState } from "./state.ts";
import { verifyService } from "./verify.ts";
import { TIMEOUTS } from "./runner.ts";
import { EXIT } from "./exit.ts";
import { exitFor, type Report } from "./report.ts";
import type { Answers, Ctx, RunResult } from "./types.ts";

const clip = (s: string, max: number): string => {
  const clean = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, " ").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "?");
  return clean.length <= max ? clean : `${clean.slice(0, max - 3)}...`;
};
const inside = (p: string, base: string): boolean => p === base || p.startsWith(`${base}/`);
const dedupe = (xs: readonly string[]): string[] => [...new Set(xs)];
const stateOf = (ctx: Ctx): Record<string, unknown> => ctx.state as Record<string, unknown>;

const refuseOf = async (ctx: Ctx): Promise<readonly string[]> => {
  const st = stateOf(ctx);
  if (Array.isArray(st.refuse)) return st.refuse as readonly string[];
  const out = await refusedDirs({ env: ctx.env, fs: ctx.fs, home: ctx.home, repo: ctx.repo, configDir: ctx.configDir, uid: ctx.uid, dataDir: ctx.dataDir });
  st.refuse = [...out];
  return out;
};

export const chosenDirsOf = (a: Answers): string[] | undefined =>
  Array.isArray(a["core.sessionPath"]) ? (a["core.sessionPath"] as unknown[]).filter((x): x is string => typeof x === "string") : undefined;

export const dirsOfConfig = async (ctx: Ctx): Promise<string[]> =>
  (await effectiveSessionPath(ctx)).split(":").filter((d) => d !== "");

export const candidateDirs = async (ctx: Ctx): Promise<string[]> => dedupe([...(await dirsOfConfig(ctx)), join(ctx.home, ".local", "bin")]);

export const dirTrustedCached = async (ctx: Ctx, refuse: readonly string[], cache: Map<string, boolean>, dir: string): Promise<boolean> => {
  const hit = cache.get(dir);
  if (hit !== undefined) return hit;
  const ok = await dirTrusted(dir, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse });
  cache.set(dir, ok);
  return ok;
};

export const findTool = async (ctx: Ctx, name: string, dirs: readonly string[], refuse: readonly string[], cache: Map<string, boolean>): Promise<string | undefined> => {
  const { trustedExecutable } = await import("./resolve.ts");
  for (const dir of dirs) {
    if (!dir.startsWith("/")) continue;
    const p = join(dir, name);
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st === undefined) continue;
    // [w99197bf0-sec-r P1-3] a trusted symlink (npm's ~/.local/bin/pi) follows resolveBinary's rule
    if (!(await trustedExecutable(p, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse }))) continue;
    cache.set(dir, true);
    return p;
  }
  return undefined;
};

export const probeDirsOf = async (ctx: Ctx, answers: Answers = ctx.answers): Promise<string[]> => {
  const chosen = chosenDirsOf(answers) ?? [];
  return dedupe([...chosen, ...(await candidateDirs(ctx))]);
};

/** The folder list the check offers: the current sessionPath entries (or the draft's
 *  chosen list) plus the folders where pi/jq/claude were actually found, in the
 *  deterministic order both check and fix compute. */
export async function computeFolders(ctx: Ctx, answers: Answers, refuse: readonly string[], cache: Map<string, boolean>): Promise<string[]> {
  const dirs = await probeDirsOf(ctx, answers);
  const foundDirs: string[] = [];
  for (const tool of ["pi", "jq", "claude"]) {
    const p = await findTool(ctx, tool, dirs, refuse, cache);
    if (p !== undefined) foundDirs.push(dirname(p));
  }
  const chosen = chosenDirsOf(answers);
  const base = chosen ?? await dirsOfConfig(ctx);
  return dedupe([...base, ...foundDirs].filter((d) => SETUP_PATH_RE.test(d))).slice(0, SETUP_PATHS_MAX);
}

/** The installed pi package version from its package.json (not only file existence). */
export async function packageInstalled(ctx: Ctx, pkg: string): Promise<boolean> {
  const inst = (SETUP_INSTALLABLES as Record<string, { version: string } | undefined>)[pkg];
  if (inst === undefined) return false;
  const p = join(ctx.home, ".pi", "agent", "npm", "node_modules", pkg, "package.json");
  const rd = await ctx.fs.fdRead(p, { uid: ctx.uid, max: 64 * 1024 }).catch(() => undefined);
  if (rd === undefined || !rd.ok) return false;
  try {
    const parsed = JSON.parse(rd.text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    return (parsed as { version?: unknown }).version === inst.version;
  } catch {
    return false;
  }
}

export interface PermissionFolderState {
  trusted: boolean;
  fixable: boolean;
  read: boolean;
  badNames: string[];
}

/** [S8] Trust + fixability of one tool folder: the folder itself is inside HOME, ours
 *  and group/world-writable; every entry (bounded 256) is a real entry (no symlink),
 *  root's or ours and not group/world-writable. Only the folder is chmodded later. */
export async function permissionFolderState(ctx: Ctx, folder: string, refuse: readonly string[], cache: Map<string, boolean>): Promise<PermissionFolderState> {
  if (await dirTrustedCached(ctx, refuse, cache, folder)) return { trusted: true, fixable: false, read: true, badNames: [] };
  const st = await ctx.fs.lstat(folder).catch(() => undefined);
  const real = await ctx.fs.realpath(folder).catch(() => undefined);
  const homeReal = await ctx.fs.realpath(ctx.home).catch(() => ctx.home);
  const insideHome = real !== undefined && real !== homeReal && real.startsWith(`${homeReal}/`);
  if (!(folder.startsWith(`${ctx.home}/`) && insideHome && st !== undefined && st.isDirectory() && !st.isSymbolicLink() && st.uid === ctx.uid && (st.mode & 0o022) !== 0)) {
    return { trusted: false, fixable: false, read: true, badNames: [] };
  }
  const names = await ctx.fs.readdir(real).catch(() => undefined);
  if (names === undefined) return { trusted: false, fixable: false, read: false, badNames: [] };
  const badNames: string[] = [];
  let entriesSafe = names.length <= 256;
  if (names.length > 256) return { trusted: false, fixable: false, read: false, badNames: [] };
  for (const n of names.slice(0, 256)) {
    const e = await ctx.fs.lstat(join(real, n)).catch(() => undefined);
    const safe = e !== undefined && !e.isSymbolicLink() && (e.uid === 0 || e.uid === ctx.uid) && (e.mode & 0o022) === 0;
    if (!safe) { entriesSafe = false; badNames.push(n); }
  }
  return { trusted: false, fixable: entriesSafe, read: true, badNames };
}

export const LAST_CHECK_FILE = "last-check.json";
// same-process fallback when the setup dir does not exist (a direct engine call)
const lastFoldersByDataDir = new Map<string, string[]>();

interface LastCheck { v: 1; folders: string[] }

const parseLastCheck = (text: string): string[] | undefined => {
  try {
    const raw = JSON.parse(text) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).join(",") !== "v,folders" || r.v !== 1 || !Array.isArray(r.folders)) return undefined;
    if (!r.folders.every((x) => typeof x === "string" && SETUP_PATH_RE.test(x))) return undefined;
    return r.folders as string[];
  } catch {
    return undefined;
  }
};

/** Remember the folder list of the last check when it offered a permissions fix (in
 *  memory and, when the setup dir exists, in setup/last-check.json) so a stale index from
 *  an older check is refused. Checks without a permissions button write nothing. */
export const saveLastCheck = async (ctx: Ctx, folders: readonly string[]): Promise<void> => {
  stateOf(ctx).lastFolders = [...folders];
  lastFoldersByDataDir.set(ctx.dataDir, [...folders]);
  const dir = join(ctx.dataDir, "setup");
  const st = await ctx.fs.lstat(dir).catch(() => undefined);
  if (st === undefined || !st.isDirectory() || st.isSymbolicLink()) return;
  const temp = join(dir, `.last-check.json.new-${randomBytes(4).toString("hex")}`);
  const body: LastCheck = { v: 1, folders: [...folders] };
  try {
    await ctx.fs.writeNew(temp, JSON.stringify(body), 0o600);
    await ctx.fs.fsyncPath(temp);
    await ctx.fs.rename(temp, join(dir, LAST_CHECK_FILE));
  } catch {
    await ctx.fs.unlink(temp).catch(() => {});
  }
};

const lastCheckFolders = async (ctx: Ctx): Promise<{ state: "none" } | { state: "bad" } | { state: "ok"; folders: string[] }> => {
  const mem = stateOf(ctx).lastFolders;
  if (Array.isArray(mem) && mem.every((x) => typeof x === "string")) return { state: "ok", folders: mem as string[] };
  const sameProc = lastFoldersByDataDir.get(ctx.dataDir);
  if (sameProc !== undefined) return { state: "ok", folders: sameProc };
  const p = join(ctx.dataDir, "setup", LAST_CHECK_FILE);
  const rd = await ctx.fs.fdRead(p, { uid: ctx.uid, max: 64 * 1024 }).catch(() => undefined);
  if (rd === undefined || (!rd.ok && rd.why === "missing")) return { state: "none" };
  if (!rd.ok) return { state: "bad" };
  const folders = parseLastCheck(rd.text);
  return folders === undefined ? { state: "bad" } : { state: "ok", folders };
};

const readDraftAnswers = async (ctx: Ctx): Promise<Answers | undefined> => {
  const p = join(ctx.dataDir, "setup", "draft.json");
  const rd = await ctx.fs.fdRead(p, { uid: ctx.uid, max: 64 * 1024 }).catch(() => undefined);
  if (rd === undefined || !rd.ok) return undefined;
  const draft = parseSetupDraft(rd.text);
  return draft?.answers;
};

const readConfigObj = async (ctx: Ctx): Promise<{ ok: true; obj: Record<string, unknown> } | { ok: false; why: string }> => {
  const p = join(ctx.configDir, "config.json");
  const rd = await ctx.fs.fdRead(p, { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
  if (rd === undefined) return { ok: false, why: "config.json is unreadable" };
  if (!rd.ok) {
    if (rd.why === "missing") return { ok: true, obj: {} };
    return { ok: false, why: rd.why === "symlink" ? "config.json is a symlink - refusing to replace it" : `config.json cannot be read safely (${rd.why})` };
  }
  try {
    const parsed = JSON.parse(rd.text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "config.json is not a JSON object" };
    return { ok: true, obj: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, why: "config.json is not valid JSON" };
  }
};

const sanitizeText = (s: string, max: number): string => clip(s, max);
const sanitizeReport = (r: Report): SetupReport => ({
  done: r.done.slice(0, 100).map((s) => sanitizeText(s, 2000)),
  warnings: r.warnings.slice(0, 100).map((s) => sanitizeText(s, 2000)),
  failed: r.failed.slice(0, 50).map((f) => ({ feature: f.feature, why: sanitizeText(f.why, 2000), ...(f.verify === true ? { verify: true as const } : {}) })),
  manual: r.manual.slice(0, 100).map((s) => sanitizeText(s, 2000)),
  secretsShown: r.secretsShown === 1 ? 1 : 0,
});

const sanitizeJob = (j: SetupJob): SetupJob => ({
  v: 1, id: j.id, op: j.op, ...(j.fix !== undefined ? { fix: j.fix } : {}), state: j.state,
  steps: j.steps.slice(0, 200).map((s) => {
    const out: SetupJobStep = { label: sanitizeText(s.label, 200), state: s.state };
    if (s.why !== undefined) out.why = sanitizeText(s.why, 2000);
    return out;
  }),
  startedAt: j.startedAt,
  ...(j.endedAt !== undefined ? { endedAt: j.endedAt } : {}),
  report: sanitizeReport(j.report),
});

const ensureSetupDir = async (ctx: Ctx): Promise<string> => {
  const dir = join(ctx.dataDir, "setup");
  const st = await ctx.fs.lstat(dir).catch(() => undefined);
  if (st === undefined) await ctx.fs.mkdir(dir, 0o700);
  else if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("the setup directory is not a real directory");
  await ctx.fs.chmod(dir, 0o700).catch(() => {});
  return dir;
};

const writeJobFile = async (ctx: Ctx, job: SetupJob): Promise<void> => {
  const dir = await ensureSetupDir(ctx);
  const path = join(dir, "job.json");
  const temp = join(dir, `.job.json.new-${randomBytes(4).toString("hex")}`);
  try {
    await ctx.fs.writeNew(temp, JSON.stringify(sanitizeJob(job)), 0o600);
    await ctx.fs.fsyncPath(temp);
    await ctx.fs.rename(temp, path);
  } catch (err) {
    await ctx.fs.unlink(temp).catch(() => {});
    throw err;
  }
};

const setJobStep = (job: SetupJob, label: string, state: SetupJobStepState, why?: string): void => {
  const lbl = sanitizeText(label, 200);
  const target = job.steps.find((s) => s.label === lbl && (s.state === "pending" || s.state === "running")) ?? job.steps.find((s) => s.label === lbl);
  if (target === undefined) {
    if (job.steps.length < 200) job.steps.push({ label: lbl, state, ...(why !== undefined ? { why: sanitizeText(why, 2000) } : {}) });
    return;
  }
  target.state = state;
  if (why !== undefined) target.why = sanitizeText(why, 2000);
  else delete target.why;
};

const makeJob = (ctx: Ctx, labels: readonly string[], fix: NonNullable<SetupJob["fix"]>): SetupJob => ({
  v: 1, id: randomBytes(8).toString("hex"), op: "fix", fix, state: "running",
  steps: labels.slice(0, 200).map((l) => ({ label: sanitizeText(l, 200), state: "pending" as const })),
  startedAt: ctx.now(),
  report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 },
});

const finishJob = async (ctx: Ctx, job: SetupJob, report: Report, ok: boolean, why?: string): Promise<FixResult> => {
  const exit = ok ? EXIT.ok : exitFor(report, EXIT.partial);
  job.state = ok ? "done" : "failed";
  job.endedAt = Math.max(ctx.now(), job.startedAt);
  job.report = sanitizeReport(report);
  await writeJobFile(ctx, job).catch(() => {});
  return { ok, exit, ...(why !== undefined ? { why } : {}), job };
};

export interface FixResult { ok: boolean; exit: number; why?: string; job?: SetupJob }

const sanitizeEnvBase = async (ctx: Ctx): Promise<{ dir: string; user: string; global: string; cleanup(): Promise<void> } | undefined> => {
  try {
    const setupDir = await ensureSetupDir(ctx);
    const dir = join(setupDir, `.fix-npm-${randomBytes(6).toString("hex")}`);
    await ctx.fs.mkdir(dir, 0o700);
    await ctx.fs.chmod(dir, 0o700);
    const user = join(dir, "user.npmrc");
    const global = join(dir, "global.npmrc");
    await ctx.fs.writeNew(user, "", 0o600);
    await ctx.fs.writeNew(global, "", 0o600);
    return { dir, user, global, cleanup: async () => { await ctx.fs.rm(dir, { recursive: true, force: true }).catch(() => {}); } };
  } catch {
    return undefined;
  }
};

const npmSafeEnv = (inst: { registry: string }, rc: { user: string; global: string }): Record<string, string> => ({
  npm_config_userconfig: rc.user,
  npm_config_globalconfig: rc.global,
  npm_config_registry: inst.registry,
  npm_config_ignore_scripts: "true",
  NPM_CONFIG_USERCONFIG: rc.user,
  NPM_CONFIG_GLOBALCONFIG: rc.global,
  NPM_CONFIG_REGISTRY: inst.registry,
  NPM_CONFIG_IGNORE_SCRIPTS: "true",
});

const resolveNpm = async (ctx: Ctx, refuse: readonly string[], cache: Map<string, boolean>): Promise<string | undefined> =>
  ctx.bins.npm ?? await findTool(ctx, "npm", await probeDirsOf(ctx), refuse, cache);

const resolvePi = async (ctx: Ctx, refuse: readonly string[], cache: Map<string, boolean>): Promise<string | undefined> =>
  await findTool(ctx, "pi", await probeDirsOf(ctx), refuse, cache);

const resolveHerdr = async (ctx: Ctx, refuse: readonly string[], cache: Map<string, boolean>): Promise<{ ok: true; path: string } | { ok: false; why: string }> => {
  const cfg = await readConfigObj(ctx);
  if (!cfg.ok) return { ok: false, why: cfg.why };
  const configured = typeof cfg.obj.herdrBin === "string" && cfg.obj.herdrBin !== "" ? cfg.obj.herdrBin : undefined;
  const checkPath = async (p: string): Promise<boolean> => {
    if (!SETUP_PATH_RE.test(p)) return false;
    const { trustedExecutable } = await import("./resolve.ts");
    const ok = await trustedExecutable(p, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse });
    if (ok) cache.set(dirname(p), true);
    return ok;
  };
  if (configured !== undefined) {
    if (await checkPath(configured)) return { ok: true, path: configured };
    return { ok: false, why: `the herdr binary ${configured} is not a trusted executable (a regular file in a trusted directory)` };
  }
  if (typeof ctx.bins.herdr === "string" && ctx.bins.herdr !== "" && (await checkPath(ctx.bins.herdr))) return { ok: true, path: ctx.bins.herdr };
  const found = await findTool(ctx, "herdr", await probeDirsOf(ctx), refuse, cache);
  if (found === undefined) return { ok: false, why: "herdr was not found on the session path: install herdr 0.9.5 first (https://herdr.dev/), then check again" };
  return { ok: true, path: found };
};

const installableFix = async (ctx: Ctx, id: SetupInstallableId, fixId: SetupEngineFixId): Promise<FixResult> => {
  const inst = SETUP_INSTALLABLES[id];
  const refuse = await refuseOf(ctx);
  const cache = new Map<string, boolean>();
  let argv: string[];
  let cwd: string | undefined;
  if (inst.install === "npm") {
    const npm = await resolveNpm(ctx, refuse, cache);
    if (npm === undefined) return { ok: false, exit: EXIT.refused, why: "npm was not found in a trusted directory on the session path" };
    argv = [npm, "install", "-g", "--prefix", join(ctx.home, ".local")];
    cwd = ctx.home;
  } else {
    const pi = await resolvePi(ctx, refuse, cache);
    if (pi === undefined) return { ok: false, exit: EXIT.refused, why: "pi was not found on the session path: install pi first" };
    argv = [pi, "install", inst.source];
    cwd = ctx.home;
  }
  const rc = await sanitizeEnvBase(ctx);
  if (rc === undefined) return { ok: false, exit: EXIT.refused, why: "the fix's private npm configuration could not be created" };
  const label = `install ${inst.name} ${inst.version}`;
  const job = makeJob(ctx, [label], fixId);
  const report: Report = { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 };
  try {
    await writeJobFile(ctx, job);
  } catch (err) {
    await rc.cleanup();
    return { ok: false, exit: EXIT.refused, why: `cannot write setup/job.json (${(err as Error).message})` };
  }
  setJobStep(job, label, "running");
  await writeJobFile(ctx, job).catch(() => {});
  const env = npmSafeEnv(inst, rc);
  let args: string[];
  if (inst.install === "npm") {
    args = [...argv, `--registry=${inst.registry}`, `--userconfig=${rc.user}`, `--globalconfig=${rc.global}`, "--omit=dev", "--legacy-peer-deps", "--ignore-scripts", "--no-audit", "--no-fund", `${inst.packageName}@${inst.version}`];
  } else {
    args = argv;
  }
  let r: RunResult;
  try {
    r = await ctx.runner.apply({ argv: args, timeoutMs: TIMEOUTS.npm, ...(cwd !== undefined ? { cwd } : {}), env, network: true });
  } catch (err) {
    r = { code: null, timedOut: false, stdout: "", stderr: (err as Error).message, truncated: false, facts: {} };
  } finally {
    await rc.cleanup();
  }
  const failedWhy = r.timedOut ? `${inst.name} ${inst.version} install timed out` : r.code !== 0 ? `${inst.name} ${inst.version} install failed (exit ${r.code ?? "unknown"})` : undefined;
  if (failedWhy !== undefined) {
    setJobStep(job, label, "failed", failedWhy);
    report.failed.push({ feature: "core", why: failedWhy });
    return await finishJob(ctx, job, report, false, failedWhy);
  }
  setJobStep(job, label, "done");
  report.done.push(`${inst.name} ${inst.version} installed`);
  return await finishJob(ctx, job, report, true);
};

const herdrIntegrationFix = async (ctx: Ctx): Promise<FixResult> => {
  const refuse = await refuseOf(ctx);
  const cache = new Map<string, boolean>();
  const herdr = await resolveHerdr(ctx, refuse, cache);
  if (!herdr.ok) return { ok: false, exit: EXIT.refused, why: herdr.why };
  const label = "install herdr's pi integration";
  const job = makeJob(ctx, [label], "herdr-integration-pi");
  const report: Report = { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 };
  try { await writeJobFile(ctx, job); } catch (err) { return { ok: false, exit: EXIT.refused, why: `cannot write setup/job.json (${(err as Error).message})` }; }
  setJobStep(job, label, "running");
  await writeJobFile(ctx, job).catch(() => {});
  // [w99197bf0-sec-r e2e] herdr refuses without ~/.pi/agent/extensions; pi 1.12 does not create it
  try {
    const ext = join(ctx.home, ".pi", "agent", "extensions");
    await ctx.fs.mkdir(ext, 0o700);
    const extSt = await ctx.fs.lstat(ext).catch(() => undefined);
    if (extSt === undefined || !extSt.isDirectory() || extSt.isSymbolicLink() || extSt.uid !== ctx.uid) throw new Error("not a real directory of yours");
    await ctx.fs.chmod(ext, 0o700);
  } catch (err) {
    const why = `the pi extensions folder could not be created: ${(err as Error).message}`;
    setJobStep(job, label, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  let r: RunResult;
  try {
    r = await ctx.runner.apply({ argv: [herdr.path, "integration", "install", "pi"], timeoutMs: TIMEOUTS.installer, network: false });
  } catch (err) {
    r = { code: null, timedOut: false, stdout: "", stderr: (err as Error).message, truncated: false, facts: {} };
  }
  const why = r.timedOut ? "herdr integration install pi timed out" : r.code !== 0 ? `herdr integration install pi failed (exit ${r.code ?? "unknown"})` : undefined;
  if (why !== undefined) {
    setJobStep(job, label, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  setJobStep(job, label, "done");
  report.done.push("herdr's pi integration installed");
  return await finishJob(ctx, job, report, true);
};

/** [w99197bf0-sec-r P2-1] The S8 entry rule, checked even after the folder became trusted. */
const folderEntriesBad = async (ctx: Ctx, folder: string): Promise<{ read: boolean; badNames: string[] }> => {
  const names = await ctx.fs.readdir(folder).catch(() => undefined);
  if (names === undefined || names.length > 256) return { read: false, badNames: [] };
  const badNames: string[] = [];
  for (const n of names) {
    const e = await ctx.fs.lstat(join(folder, n)).catch(() => undefined);
    const safe = e !== undefined && !e.isSymbolicLink() && (e.uid === 0 || e.uid === ctx.uid) && (e.mode & 0o022) === 0;
    if (!safe) badNames.push(n);
  }
  return { read: true, badNames };
};

const permissionsFix = async (ctx: Ctx, index: number): Promise<FixResult> => {
  const refuse = await refuseOf(ctx);
  const cache = new Map<string, boolean>();
  const answers = (await readDraftAnswers(ctx)) ?? ctx.answers;
  const fresh = await computeFolders(ctx, answers, refuse, cache);
  const last = await lastCheckFolders(ctx);
  if (last.state === "bad") return { ok: false, exit: EXIT.refused, why: "the record of the last check could not be read; run Check again" };
  if (last.state === "ok" && (last.folders.length !== fresh.length || last.folders.some((f, i) => f !== fresh[i]))) {
    return { ok: false, exit: EXIT.refused, why: "the tool folders changed since the last check; run Check again" };
  }
  const list = last.state === "ok" ? last.folders : fresh;
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return { ok: false, exit: EXIT.refused, why: "there is no tool folder at that index; run Check again" };
  const folder = list[index]!;
  if (!SETUP_PATH_RE.test(folder) || !inside(folder, ctx.home) || folder === ctx.home) return { ok: false, exit: EXIT.refused, why: "the tool folder is not inside HOME" };
  const st = await ctx.fs.lstat(folder).catch(() => undefined);
  if (st === undefined || !st.isDirectory() || st.isSymbolicLink() || st.uid !== ctx.uid) return { ok: false, exit: EXIT.refused, why: `the folder ${folder} is not a directory of yours` };
  const ps = await permissionFolderState(ctx, folder, refuse, cache);
  if (ps.trusted) return { ok: false, exit: EXIT.refused, why: `the folder ${folder} is already trusted` };
  if (!ps.fixable) {
    const listBad = ps.badNames.slice(0, 8).map((n) => clip(n, 80)).join(", ");
    return { ok: false, exit: EXIT.refused, why: `the folder ${folder} cannot be fixed automatically${listBad !== "" ? `; entries to fix yourself: ${listBad}` : " (its entries could not be read)"}` };
  }
  const label = `fix permissions of ${folder}`;
  const job = makeJob(ctx, [label], "permissions");
  const report: Report = { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 };
  try { await writeJobFile(ctx, job); } catch (err) { return { ok: false, exit: EXIT.refused, why: `cannot write setup/job.json (${(err as Error).message})` }; }
  setJobStep(job, label, "running");
  await writeJobFile(ctx, job).catch(() => {});
  const oldMode = st.mode & 0o777;
  const nextMode = oldMode & ~0o022;
  try {
    await ctx.fs.chmod(folder, nextMode);
    const after = await ctx.fs.lstat(folder).catch(() => undefined);
    if (after === undefined || (after.mode & 0o022) !== 0) throw new Error("the mode did not change");
  } catch (err) {
    const why = `the permissions of ${folder} could not be changed: ${(err as Error).message}`;
    setJobStep(job, label, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  // [w99197bf0-sec-r P2-1] entries can change between the check and the chmod: check
  // again; a new bad entry puts the old mode back and is listed
  const recheck = await folderEntriesBad(ctx, folder);
  if (!recheck.read || recheck.badNames.length > 0) {
    await ctx.fs.chmod(folder, oldMode).catch(() => {});
    const listed = recheck.badNames.slice(0, 8).map((n) => clip(n, 80)).join(", ");
    const why = `the folder ${folder} changed while fixing its permissions${listed !== "" ? `; entries to fix yourself: ${listed}` : " (its entries could not be read)"}`;
    setJobStep(job, label, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  setJobStep(job, label, "done");
  report.done.push(`removed group/other write permission from ${folder}`);
  return await finishJob(ctx, job, report, true);
};

// [w99197bf0-sec-r P1-1] Restore only the unfinished apply's snapshot (both files);
// refuse without setup/rollback.json, run S6/S9 on the snapshot, verify, then delete it.
const restoreConfigFix = async (ctx: Ctx): Promise<FixResult> => {
  const { overlapWhy, containerSessionsState, readRollbackSnap, restoreFile, workingDirOf } = await import("./wizard.ts");
  const rb = await readRollbackSnap(ctx);
  if (!rb.ok) return { ok: false, exit: EXIT.refused, why: rb.why };
  if (rb.snap === undefined) return { ok: false, exit: EXIT.refused, why: "no unfinished apply to restore (setup/rollback.json does not exist)" };
  const cfgSnap = rb.snap.config;
  const instSnap = rb.snap.install;
  let cfgObj: Record<string, unknown> | undefined;
  if (cfgSnap.existed) {
    let parsed: unknown;
    try { parsed = JSON.parse(cfgSnap.text) as unknown; } catch { return { ok: false, exit: EXIT.refused, why: "the rollback configuration is not valid JSON" }; }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, exit: EXIT.refused, why: "the rollback configuration is not a JSON object" };
    try { validateConfig(parsed, ctx.home); } catch (err) { return { ok: false, exit: EXIT.refused, why: `the rollback configuration is not valid: ${(err as Error).message}` }; }
    cfgObj = parsed as Record<string, unknown>;
  }
  if (instSnap.existed) {
    const ps = parseState(instSnap.text);
    if (!ps.ok) return { ok: false, exit: EXIT.refused, why: `the rollback install record is not valid: ${ps.reason}` };
  }
  // S6: restoring a config without containers is refused while container sessions exist
  const targetContainers = cfgObj?.containers as { enabled?: unknown } | undefined;
  if (targetContainers?.enabled !== true) {
    const cs = await containerSessionsState(ctx);
    if (!cs.ok) return { ok: false, exit: EXIT.refused, why: `cannot restore container sessions off: ${cs.why} - delete these container sessions first` };
    if (cs.count > 0) return { ok: false, exit: EXIT.refused, why: `cannot restore container sessions off: ${cs.count} container session(s) are still listed - delete these container sessions first` };
  }
  // S9: the restored config must not overlap a tool folder, herdr folder or the draft's working folder
  let draftAnswers: Answers = {};
  try {
    const dr = await ctx.fs.fdRead(join(ctx.dataDir, "setup", "draft.json"), { uid: ctx.uid, max: 64 * 1024 });
    if (dr.ok) { const d = parseSetupDraft(dr.text); if (d !== undefined) draftAnswers = d.answers; }
  } catch { /* no draft: the default working folder */ }
  const wd = workingDirOf(draftAnswers, ctx.home);
  if (wd.why !== undefined) return { ok: false, exit: EXIT.refused, why: wd.why };
  if (cfgObj !== undefined) {
    const ov = await overlapWhy(cfgObj, ctx, wd.path);
    if (ov !== undefined) return { ok: false, exit: EXIT.refused, why: ov };
  }
  const configPath = join(ctx.configDir, "config.json");
  const installPath = join(ctx.configDir, "install.json");
  for (const [p, name] of [[configPath, "config.json"], [installPath, "install.json"]] as const) {
    const st = await ctx.fs.lstat(p).catch(() => undefined);
    if (st !== undefined && st.isSymbolicLink()) return { ok: false, exit: EXIT.refused, why: `${name} is a symlink - refusing to replace it` };
    if (st !== undefined && !st.isFile()) return { ok: false, exit: EXIT.refused, why: `${name} is not a regular file` };
  }
  const label = "restore the previous configuration";
  const restartLabel = "restart the service";
  const verifyLabel = "verify the service";
  const job = makeJob(ctx, [label, restartLabel, verifyLabel], "restore-config");
  const report: Report = { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 };
  try { await writeJobFile(ctx, job); } catch (err) { return { ok: false, exit: EXIT.refused, why: `cannot write setup/job.json (${(err as Error).message})` }; }
  setJobStep(job, label, "running");
  await writeJobFile(ctx, job).catch(() => {});
  try {
    try { await ctx.fs.mkdir(ctx.configDir, 0o700); } catch { /* exists */ }
    await restoreFile(ctx, configPath, cfgSnap, report.warnings);
    await restoreFile(ctx, installPath, instSnap);
  } catch (err) {
    const why = `the previous configuration could not be restored: ${(err as Error).message}`;
    setJobStep(job, label, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  setJobStep(job, label, "done");
  report.done.push("the previous config.json and install.json were restored");
  const sysctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  {
    const { hostTeamStarts } = await import("./release.ts");
    const starts = await hostTeamStarts(ctx);
    if (starts === undefined || starts.length > 0) {
      const why = starts === undefined
        ? "restart refused: the running processes could not be read, so a host team start cannot be ruled out"
        : `restart refused: ${starts.length} host team start(s) are running in the app's own cgroup and the restart would cut them off (${starts.join(", ")})`;
      setJobStep(job, restartLabel, "failed", why);
      report.failed.push({ feature: "core", why });
      return await finishJob(ctx, job, report, false, why);
    }
  }
  setJobStep(job, restartLabel, "running");
  await writeJobFile(ctx, job).catch(() => {});
  let r: { code: number | null; timedOut: boolean };
  try {
    await ctx.runner.apply({ argv: [sysctl, "--user", "reset-failed", "herdr-webui"], timeoutMs: 30_000, network: false }).catch(() => undefined);
    r = await ctx.runner.apply({ argv: [sysctl, "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
  } catch {
    r = { code: null, timedOut: false };
  }
  if (r.timedOut || r.code !== 0) {
    const why = `the restart failed (${r.timedOut ? "timed out" : `exit ${r.code ?? "unknown"}`})`;
    setJobStep(job, restartLabel, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  setJobStep(job, restartLabel, "done");
  report.done.push("the service restarted");
  setJobStep(job, verifyLabel, "running");
  await writeJobFile(ctx, job).catch(() => {});
  const v = stateOf(ctx).verifyPollMs;
  const minPollMs = typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
  const checks = await verifyService(ctx, { ...(minPollMs !== undefined ? { minPollMs } : {}) }).catch((err: Error) => [{ id: "verify.error", ok: false, level: "block" as const, text: `the verification failed to run: ${err.message}` }]);
  const bad = checks.filter((c) => !c.ok && c.level === "block" && c.id !== "verify.token");
  if (bad.length > 0) {
    const why = `the restored configuration did not verify: ${bad.map((c) => c.text).join("; ")}`;
    setJobStep(job, verifyLabel, "failed", why);
    report.failed.push({ feature: "core", why });
    return await finishJob(ctx, job, report, false, why);
  }
  setJobStep(job, verifyLabel, "done");
  report.done.push("the service verified the restored configuration");
  try {
    await ctx.fs.unlink(join(ctx.dataDir, "setup", "rollback.json"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      const why = `the rollback record could not be removed: ${(err as Error).message}`;
      setJobStep(job, verifyLabel, "failed", why);
      report.failed.push({ feature: "core", why });
      return await finishJob(ctx, job, report, false, why);
    }
  }
  return await finishJob(ctx, job, report, true);
};

/** [b4-r 10] A refused fix writes a failed job with the reason: the service's run unit
 *  has no --pipe, so the engine's stderr line would never reach the page. */
const failedFixJob = async (ctx: Ctx, fix: NonNullable<SetupJob["fix"]>, why: string, exit: number): Promise<FixResult> => {
  const label = "run the fix";
  const job = makeJob(ctx, [label], fix);
  setJobStep(job, label, "failed", why);
  job.state = "failed";
  job.endedAt = Math.max(ctx.now(), job.startedAt);
  job.report = sanitizeReport({ done: [], warnings: [], failed: [{ feature: "core", why }], manual: [], secretsShown: 0 });
  await writeJobFile(ctx, job).catch(() => {});
  return { ok: false, exit, why, job };
};

const withFailedJob = async (ctx: Ctx, fix: NonNullable<SetupJob["fix"]>, r: FixResult): Promise<FixResult> =>
  r.ok || r.job !== undefined ? r : await failedFixJob(ctx, fix, r.why ?? "the fix failed", r.exit);

/** Run one fix request (wizard-fix). Unknown ids / missing confirm are refused before
 *  anything runs; no free text of the request reaches argv or env. */
export async function runWizardFix(ctx: Ctx, req: Extract<SetupRequest, { op: "fix" }>): Promise<FixResult> {
  if (req.op !== "fix" || req.confirm !== true) return { ok: false, exit: EXIT.refused, why: "a fix needs confirm: true" };
  if (req.id === "permissions") {
    if (!Number.isInteger(req.index)) return { ok: false, exit: EXIT.refused, why: "a permissions fix needs an index" };
    return await withFailedJob(ctx, "permissions", await permissionsFix(ctx, req.index));
  }
  if (!(SETUP_ENGINE_FIX_IDS as readonly string[]).includes(req.id)) return { ok: false, exit: EXIT.refused, why: "unknown fix id" };
  const id = req.id as SetupEngineFixId;
  let r: FixResult;
  if (id === "install-pi" || id === "install-pi-intercom" || id === "install-pi-claude-bridge" || id === "install-pi-ollama-cloud") {
    const installId = id === "install-pi" ? "pi" : id === "install-pi-intercom" ? "pi-intercom" : id === "install-pi-claude-bridge" ? "pi-claude-bridge" : "pi-ollama-cloud";
    r = await installableFix(ctx, installId, id);
  } else if (id === "herdr-integration-pi") r = await herdrIntegrationFix(ctx);
  else if (id === "restore-config") r = await restoreConfigFix(ctx);
  else return { ok: false, exit: EXIT.refused, why: "unknown fix id" };
  return await withFailedJob(ctx, id, r);
}

