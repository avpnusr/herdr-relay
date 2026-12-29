// [w99197bf0-b3a] The engine the service starts: wizard-check, wizard-plan, wizard-apply.
// Runs as a child process through deploy/setup.sh with a private 0600 request file in
// ~/.local/share/herdr-webui/setup/. Check and plan write NOTHING (read-only probes);
// apply plans again, refuses another hash or a missing consent before touching anything,
// runs plan -> config (one write) -> install.json -> restart (only if config changed) ->
// verify, writes progress to setup/job.json and rolls config.json + install.json back
// when the restarted service is not healthy. No raw command output reaches the job.
import { createHash, randomBytes } from "node:crypto";
import { statfsSync } from "node:fs";
import * as os from "node:os";
import { dirname, join } from "node:path";
import {
  SETUP_CHECK_IDS, SETUP_CHECK_STEPS, SETUP_FEATURES, SETUP_INSTALLABLES, SETUP_PATH_RE, SETUP_PATHS_MAX, SETUP_REQUEST_MAX_BYTES,
  parseSetupJob, parseSetupRequest, type SetupCheckAnswer, type SetupCheckFix, type SetupCheckItem, type SetupCheckState,
  type SetupConsent, type SetupErrorCode, type SetupFeatureId, type SetupJob, type SetupJobStep, type SetupJobStepState,
  type SetupPlan, type SetupPlanConfigChange, type SetupPlanConsent, type SetupPlanDropped, type SetupPlanScope, type SetupPlanStep,
  type SetupReport, type SetupRequest, type SetupStep,
} from "../../shared/setup.ts";
import { validateConfig } from "../config.ts";
import { backupConfig, changedManaged, mergeConfig } from "./configmerge.ts";
import { diffFingerprint } from "./fingerprint.ts";
import { ConsentRefused, NeedAnswer, riskyAnswer, scriptedPrompt } from "./prompt.ts";
import { runPreflight } from "./preflight.ts";
import { effectiveSessionPath, probeNode, refusedDirs } from "./checks.ts";
import { dirTrusted } from "./resolve.ts";
import { FEATURES, orderFor } from "./features.ts";
import { applyPlan, buildPlan, type Plan } from "./orchestrator.ts";
import { parseState, readState, writeState, type InstallState } from "./state.ts";
import { currentReleaseRepo, hostTeamStarts } from "./release.ts";
import { verifyService } from "./verify.ts";
import {
  candidateDirs, chosenDirsOf, computeFolders, dirTrustedCached, findTool, packageInstalled, permissionFolderState,
  probeDirsOf, runWizardFix, saveLastCheck,
} from "./wizardfixes.ts";
import { exitFor, type Report } from "./report.ts";
import { EXIT } from "./exit.ts";
import { TIMEOUTS } from "./runner.ts";
import type { Answers, Check, ConfigPatch, Ctx, Feature, Prompt, Question, SetupFs, Step } from "./types.ts";

const HERDR_VERSION = "0.9.5";
const HERDR_INTEGRATION_FILE = ["extensions", "herdr-agent-state.ts"] as const;
const PI_MODULES = ["npm", "node_modules"] as const;

const clip = (s: string, max: number): string => {
  const clean = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, " ").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "?");
  return clean.length <= max ? clean : `${clean.slice(0, max - 3)}...`;
};
const safeId = (id: string): string => (/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) ? id : `check.${createHash("sha256").update(id).digest("hex").slice(0, 12)}`);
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
const euidOf = (ctx: Ctx): number => {
  const st = stateOf(ctx);
  return typeof st.euid === "number" ? st.euid : (process.geteuid?.() ?? ctx.uid);
};

/** [w99197bf0-b3a] Read and strictly validate the private request file (0600, in dataDir/setup). */
export async function readWizardRequest(ctx: Ctx, path: string): Promise<{ ok: true; req: SetupRequest } | { ok: false; why: string }> {
  const dir = join(ctx.dataDir, "setup");
  if (!path.startsWith("/") || join(path) !== path || dirname(path) !== dir) return { ok: false, why: "request file: must be a normalized path inside the setup directory" };
  const realDir = await ctx.fs.realpath(dir).catch(() => undefined);
  if (realDir !== dir) return { ok: false, why: "request file: the setup directory is not a real directory" };
  const rd = await ctx.fs.fdRead(path, { uid: ctx.uid, max: SETUP_REQUEST_MAX_BYTES, requireMode: 0o600 }).catch(() => undefined);
  if (rd === undefined) return { ok: false, why: "request file: unreadable" };
  if (!rd.ok) {
    const why = rd.why === "missing" ? "not found" : rd.why === "symlink" ? "must not be a symlink" : rd.why === "foreign" ? "is not owned by this user" : rd.why === "mode" ? "must have mode 0600" : rd.why === "large" ? "is too large" : "is not a regular file";
    return { ok: false, why: `request file: ${why}` };
  }
  const req = parseSetupRequest(rd.text);
  if (req === undefined) return { ok: false, why: "request file: not a valid strict v:1 setup request" };
  return { ok: true, req };
}

const readConfig = async (ctx: Ctx): Promise<{ ok: true; existed: boolean; text: string; obj: Record<string, unknown> } | { ok: false; why: string }> => {
  const path = join(ctx.configDir, "config.json");
  const rd = await ctx.fs.fdRead(path, { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
  if (rd === undefined) return { ok: false, why: "config.json is unreadable" };
  if (!rd.ok) {
    if (rd.why === "missing") return { ok: true, existed: false, text: "", obj: {} };
    return { ok: false, why: rd.why === "symlink" ? "config.json is a symlink - refusing to replace it" : `config.json cannot be read safely (${rd.why})` };
  }
  try {
    const parsed = JSON.parse(rd.text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "config.json is not a JSON object" };
    return { ok: true, existed: true, text: rd.text, obj: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, why: "config.json is not valid JSON" };
  }
};

const readInstallText = async (ctx: Ctx): Promise<{ ok: true; existed: boolean; text: string } | { ok: false; why: string }> => {
  const path = join(ctx.configDir, "install.json");
  const rd = await ctx.fs.fdRead(path, { uid: ctx.uid, max: 64 * 1024 }).catch(() => undefined);
  if (rd === undefined) return { ok: false, why: "install.json is unreadable" };
  if (!rd.ok) {
    if (rd.why === "missing") return { ok: true, existed: false, text: "" };
    return { ok: false, why: `install.json cannot be read safely (${rd.why})` };
  }
  return { ok: true, existed: true, text: rd.text };
};

const dirsOfConfig = async (ctx: Ctx): Promise<string[]> =>
  (await effectiveSessionPath(ctx)).split(":").filter((d) => d !== "");

// [b3a-r P1-3] the pre-run snapshot of config.json and install.json, saved before any
// write so a killed run retried later still rolls back to the pre-run state.
type FileSnap = { existed: boolean; text: string };
type RollbackSnap = { v: 1; config: FileSnap; install: FileSnap };
const ROLLBACK_FILE = "rollback.json";
export const readRollbackSnap = async (ctx: Ctx): Promise<{ ok: true; snap?: RollbackSnap } | { ok: false; why: string }> => {
  const path = join(ctx.dataDir, "setup", ROLLBACK_FILE);
  const rd = await ctx.fs.fdRead(path, { uid: ctx.uid, max: 4 * 1024 * 1024 }).catch(() => undefined);
  if (rd === undefined) return { ok: false, why: "the rollback record is unreadable" };
  if (!rd.ok) {
    if (rd.why === "missing") return { ok: true };
    return { ok: false, why: "the rollback record is unreadable - fix or remove it" };
  }
  let raw: unknown;
  try { raw = JSON.parse(rd.text) as unknown; } catch { return { ok: false, why: "the rollback record is not valid JSON" }; }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, why: "the rollback record is not an object" };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).sort().join(",") !== "config,install,v" || r.v !== 1) return { ok: false, why: "the rollback record has an invalid shape" };
  const snapOf = (v: unknown, max: number): FileSnap | undefined => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
    const o = v as Record<string, unknown>;
    if (Object.keys(o).sort().join(",") !== "existed,text" || typeof o.existed !== "boolean" || typeof o.text !== "string" || o.text.length > max) return undefined;
    return { existed: o.existed, text: o.text };
  };
  const config = snapOf(r.config, 2 * 1024 * 1024);
  const install = snapOf(r.install, 64 * 1024);
  if (config === undefined || install === undefined) return { ok: false, why: "the rollback record has an invalid shape" };
  return { ok: true, snap: { v: 1, config, install } };
};
const writeRollbackSnap = async (ctx: Ctx, snap: RollbackSnap): Promise<void> => {
  const dir = await ensureSetupDir(ctx);
  const path = join(dir, ROLLBACK_FILE);
  const temp = join(dir, `.rollback.json.new-${randomBytes(4).toString("hex")}`);
  try {
    await ctx.fs.writeNew(temp, JSON.stringify(snap), 0o600);
    await ctx.fs.fsyncPath(temp);
    await ctx.fs.rename(temp, path);
  } catch (err) {
    await ctx.fs.unlink(temp).catch(() => {});
    throw err;
  }
};
export const clearRollback = async (ctx: Ctx, report?: Report): Promise<void> => {
  try { await ctx.fs.unlink(join(ctx.dataDir, "setup", ROLLBACK_FILE)); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") report?.warnings.push(`the rollback record could not be removed: ${(err as Error).message}`);
  }
};
const prevJobRunning = async (ctx: Ctx): Promise<boolean> => {
  try {
    const jr = await ctx.fs.fdRead(join(ctx.dataDir, "setup", "job.json"), { uid: ctx.uid, max: 64 * 1024 });
    if (!jr.ok) return false;
    const old = parseSetupJob(jr.text);
    return old !== undefined && old.state === "running";
  } catch { return false; }
};
/** [r2 rev1-2 P1 1] is systemd linger already enabled for this user? */
const lingerIsOn = async (ctx: Ctx): Promise<boolean> => {
  const bin = ctx.bins.loginctl;
  if (bin === undefined) return false;
  const r = await ctx.runner.probe({ argv: [bin, "show-user", ctx.env.USER ?? "", "-p", "Linger"], timeoutMs: 10_000 }).catch(() => undefined);
  return r !== undefined && r.code === 0 && /^Linger=yes\s*$/m.test(r.stdout);
};


const checkHerdr = async (ctx: Ctx, refuse: readonly string[], cache: Map<string, boolean>): Promise<{ path?: string; version?: string; text: string; ok: boolean; accepted?: boolean }> => {
  const answers = ctx.answers;
  const configured = typeof answers.herdrBin === "string" && answers.herdrBin !== "" ? answers.herdrBin : undefined;
  const probeDirs = await probeDirsOf(ctx);
  const path = configured ?? await findTool(ctx, "herdr", probeDirs, refuse, cache);
  if (path === undefined || path === "") {
    return { ok: false, text: "herdr was not found on the session path: install herdr 0.9.5 first (https://herdr.dev/), then check again" };
  }
  const { trustedExecutable } = await import("./resolve.ts");
  if (!(await trustedExecutable(path, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse }))) {
    return { path, ok: false, text: `the herdr binary ${path} is not a trusted executable (a regular file in a trusted directory)` };
  }
  cache.set(dirname(path), true);
  const r = await ctx.runner.probe({ argv: [path, "--version"], timeoutMs: 10_000 }).catch(() => undefined);
  const m = r !== undefined && r.code === 0 ? /^herdr (\S+)/.exec(r.stdout.trim()) : null;
  const version = m?.[1];
  if (version === undefined) {
    return { path, ok: false, text: `herdr --version did not answer \`herdr <version>\` (this build is made for ${HERDR_VERSION})` };
  }
  if (version !== HERDR_VERSION) {
    const accepted = answers["core.herdrVersionOk"] === true;
    return { path, version, ok: accepted, accepted, text: accepted ? `herdr ${version} (accepted)` : `herdr ${version} is installed, but this build is pinned to ${HERDR_VERSION}; continue only if you know they match` };
  }
  return { path, version, ok: true, text: `herdr ${HERDR_VERSION} at ${path}` };
};

const distroInstallCommand = async (ctx: Ctx, pkg: string): Promise<string> => {
  let osr = "";
  try { osr = await ctx.fs.readFile("/etc/os-release"); } catch { /* unknown */ }
  const id = /^ID=(.*)$/m.exec(osr)?.[1]?.replace(/^"|"$/g, "") ?? "";
  const like = /^ID_LIKE=(.*)$/m.exec(osr)?.[1]?.replace(/^"|"$/g, "") ?? "";
  const all = `${id} ${like}`;
  if (/debian|ubuntu/.test(all)) return `sudo apt-get update && sudo apt-get install -y ${pkg}`;
  if (/fedora|rhel|centos|rocky|alma/.test(all)) return `sudo dnf install -y ${pkg}`;
  if (/arch/.test(all)) return `sudo pacman -S --needed ${pkg}`;
  if (/suse|sles/.test(all)) return `sudo zypper install -y ${pkg}`;
  if (/alpine/.test(all)) return `sudo apk add ${pkg}`;
  if (/^ID=amzn$/m.test(osr)) return `sudo dnf install -y ${pkg}`;
  return `sudo apt-get install -y ${pkg}`;
};

export const workingDirOf = (a: Answers, home: string): { path: string; why?: string } => {
  const raw = typeof a.workingDir === "string" && a.workingDir !== "" ? a.workingDir : join(home, "projects");
  if (!raw.startsWith("/") || join(raw) !== raw || raw === home || !raw.startsWith(`${home}/`)) {
    return { path: raw, why: "the working folder must be a normalized path inside HOME" };
  }
  const rel = raw.slice(home.length + 1);
  if (rel.split("/").some((seg) => seg.startsWith("."))) return { path: raw, why: "the working folder must not be inside a dot folder" };
  const st = home;
  void st;
  return { path: raw };
};

export const overlapWhy = async (merged: Record<string, unknown>, ctx: Ctx, workingDir: string): Promise<string | undefined> => {
  const c = merged.containers as { roots?: unknown } | undefined;
  const roots = c !== undefined && Array.isArray(c.roots) ? c.roots.filter((r): r is string => typeof r === "string") : [];
  if (roots.length === 0) return undefined;
  const targets: Array<{ label: string; path: string }> = [];
  const sp = typeof merged.sessionPath === "string" ? merged.sessionPath : "";
  for (const d of sp.split(":").filter((x) => x !== "")) targets.push({ label: "sessionPath entry", path: d });
  const herdrBin = typeof merged.herdrBin === "string" && merged.herdrBin !== "" ? merged.herdrBin : join(ctx.home, ".local", "bin", "herdr");
  targets.push({ label: "the herdr binary folder", path: dirname(herdrBin) });
  targets.push({ label: "the working folder", path: workingDir });
  // [b3a-r P2-5] resolve symlinks on both sides before the overlap test
  const forms = async (path: string): Promise<string[]> => {
    const real = await ctx.fs.realpath(path).catch(() => "");
    return real !== "" && real !== path ? [path, real] : [path];
  };
  for (const r of roots) {
    const rForms = await forms(r);
    for (const t of targets) {
      const tForms = await forms(t.path);
      if (rForms.some((rf) => tForms.some((tf) => inside(tf, rf) || inside(rf, tf)))) {
        return `the containers root ${r} overlaps ${t.label} ${t.path}: container sessions must not reach files the host runs or the wizard configures`;
      }
    }
  }
  return undefined;
};

const sessionPathTrustWhy = async (ctx: Ctx, merged: Record<string, unknown>, refuse: readonly string[], cache: Map<string, boolean>): Promise<string | undefined> => {
  const sp = typeof merged.sessionPath === "string" ? merged.sessionPath : "";
  for (const dir of sp.split(":").filter((x) => x !== "")) {
    if (!SETUP_PATH_RE.test(dir)) return `the tool folder ${dir} contains characters the wizard does not accept`;
    if (!(await dirTrustedCached(ctx, refuse, cache, dir))) return `the tool folder ${dir} is not a trusted directory (owned by you, not group/world-writable)`;
  }
  return undefined;
};

const previewPrompt = (answers: Answers): Prompt => ({
  interactive: false,
  ask: async (q: Question): Promise<unknown> => {
    const value = answers[q.id] !== undefined ? answers[q.id] : q.default;
    const bad = q.validate(value);
    if (bad !== undefined) throw new NeedAnswer(q.id, `${q.id}: ${bad}`);
    return value;
  },
});

const riskyConsentsOf = (ctx: Ctx, planFeatures: readonly SetupFeatureId[], questions: readonly Question[]): SetupPlanConsent[] => {
  const out: SetupPlanConsent[] = [];
  const seen = new Set<SetupConsent>();
  for (const q of questions) {
    if (q.consent === undefined) continue;
    const prefix = q.id.includes(".") ? q.id.slice(0, q.id.indexOf(".")) as SetupFeatureId : "core";
    if (!planFeatures.includes(prefix)) continue;
    if (!riskyAnswer(q, ctx.answers[q.id])) continue;
    if (seen.has(q.consent)) continue;
    seen.add(q.consent);
    out.push({ token: q.consent, risk: clip(q.risk ?? q.text, 2000) });
    if (out.length >= 6) break;
  }
  return out;
};

const display = (v: unknown): string => {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v) ?? ""; } catch { return String(v); }
};
const getAt = (o: Record<string, unknown>, key: string): unknown => {
  let cur: unknown = o;
  for (const seg of key.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
};

const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

interface BuiltPlan {
  ok: true;
  plan: SetupPlan;
  engine: Plan;
  configText: string;
  configExisted: boolean;
  workingDir: string;
  /** [b3c] desired selected features (requested, kept, minus dropped) for install.json */
  stateUpdate: SetupFeatureId[];
  /** [b3c] installed features the rerun turned off (removed from install.json) */
  turnedOff: SetupFeatureId[];
  /** [b3c] the phone address removed by turning off origin (warned about in apply) */
  originRemoved?: string;
}
type PlanFail = { ok: false; why: string; exit: number };
type PlanResult = BuiltPlan | PlanFail;

const mapStep = (s: Step, used: Set<string>, i: number): SetupPlanStep => {
  let id = safeId(s.id || `step.${i}`);
  if (used.has(id)) id = `${id.slice(0, 60)}-${i}`;
  used.add(id);
  const out: SetupPlanStep = { id, label: clip(s.label, 200) };
  if (s.kind === "run") out.command = clip(s.argv.join(" "), 2000);
  else if (s.kind === "dir" || s.kind === "file") out.command = clip(s.path, 2000);
  if (s.optional === true) out.optional = true;
  out.feature = s.feature;
  return out;
};

const finishPlan = async (o: {
  ctx: Ctx;
  features: SetupFeatureId[];
  steps: Step[];
  questions: Question[];
  dropped: Array<{ feature: SetupFeatureId; why: string; refused?: boolean }>;
  current: { existed: boolean; obj: Record<string, unknown>; text: string };
  workingDir: string;
  scope?: SetupPlanScope;
  restartOwed?: boolean;
}): Promise<PlanResult> => {
  // normalize config patches (S5 two-stage origin) on cloned steps; the secure scope
  // deliberately plans cookieSecure:true alone (no two-stage stripping)
  // [b3a-r P2-5] origin.proxy is the real two-stage selector; access.mode can be spoofed
  const proxyMode = o.ctx.answers["origin.proxy"] === "other-machine" ? "other-machine" : o.ctx.answers["origin.proxy"] === "same-host" ? "same-host" : undefined;
  const mode = proxyMode ?? (typeof o.ctx.answers["access.mode"] === "string" ? String(o.ctx.answers["access.mode"]) : undefined);
  const twoStage = o.scope !== "secure" && (mode === "same-host" || mode === "tailscale");
  const steps: Step[] = o.steps.map((s) => {
    if (s.kind !== "config") return s;
    return { ...s, patch: {
      ...(s.patch.set !== undefined ? { set: { ...s.patch.set } } : {}),
      ...(s.patch.append !== undefined ? { append: { ...s.patch.append } } : {}),
      ...(s.patch.unset !== undefined ? { unset: [...s.patch.unset] } : {}),
    } };
  });
  if (twoStage) {
    for (const s of steps) {
      // [b3c] turning origin off has its own cookieSecure rule (S7): keep its set
      if (s.kind === "config" && s.id !== "wizard.turnoff.origin" && s.patch.set !== undefined) delete s.patch.set.cookieSecure;
    }
  }
  if (o.scope !== "secure" && o.features.includes("origin") && !twoStage && mode === "other-machine") {
    const originCfg = steps.find((s) => s.kind === "config" && s.feature === "origin" && !s.id.startsWith("wizard.turnoff.")) ?? steps.find((s) => s.kind === "config" && !s.id.startsWith("wizard.turnoff."));
    if (originCfg !== undefined && originCfg.kind === "config") originCfg.patch.set = { ...(originCfg.patch.set ?? {}), cookieSecure: true };
  }

  const patches = steps.filter((s): s is Extract<Step, { kind: "config" }> => s.kind === "config").map((s) => s.patch);
  let merged: Record<string, unknown>;
  try {
    merged = mergeConfig(o.current.obj, patches);
    validateConfig(merged, o.ctx.home);
  } catch (err) {
    return { ok: false, why: (err as Error).message, exit: EXIT.refused };
  }
  const ov = await overlapWhy(merged, o.ctx, o.workingDir);
  if (ov !== undefined) return { ok: false, why: ov, exit: EXIT.refused };
  const changed = changedManaged(o.current.obj, merged);
  const config: SetupPlanConfigChange[] = changed.map((key) => {
    const oldV = getAt(o.current.obj, key);
    const newV = getAt(merged, key);
    return { key, old: oldV === undefined ? null : clip(display(oldV), 2000), new: newV === undefined ? "removed" : clip(display(newV), 2000) };
  });
  const consents = o.scope === "herdr" ? [] : riskyConsentsOf(o.ctx, o.features, o.questions);
  const dropped: SetupPlanDropped[] = [];
  const droppedSeen = new Set<SetupFeatureId>();
  for (const d of o.dropped) {
    if (droppedSeen.has(d.feature)) continue;
    droppedSeen.add(d.feature);
    dropped.push({ feature: d.feature, reason: clip(d.why, 2000) });
    if (dropped.length >= 8) break;
  }
  const used = new Set<string>();
  const planSteps = steps.slice(0, 200).map((s, i) => mapStep(s, used, i));
  const displaySteps: SetupPlanStep[] = [...planSteps];
  if (o.restartOwed === true && displaySteps.length < 200) {
    displaySteps.push({ id: "wizard.restart-owed", label: "restart the service", feature: "core" });
  }
  const restart = changed.length > 0 || o.restartOwed === true;
  // The hash covers the DESIRED plan (features, scope, normalized patches/steps, consents,
  // dropped features) - not the pre-apply old values or the restart flag - so a retry after
  // an interrupted apply (config already written) hashes the same and can finish its restart.
  const desiredPatches = steps
    .filter((s): s is Extract<Step, { kind: "config" }> => s.kind === "config")
    .map((s) => ({ id: s.id, feature: s.feature, set: s.patch.set ?? {}, append: s.patch.append ?? {}, unset: s.patch.unset ?? [] }));
  // [b3a-r P2-1] values of the managed keys the patches touch (old values never; changedManaged is not the hash key)
  const touchedKeys = [...new Set(steps
    .filter((s): s is Extract<Step, { kind: "config" }> => s.kind === "config")
    .flatMap((s) => [...Object.keys(s.patch.set ?? {}), ...Object.keys(s.patch.append ?? {}), ...(s.patch.unset ?? [])]))].sort();
  const values: Record<string, unknown> = {};
  for (const k of touchedKeys) {
    const v = getAt(merged, k);
    values[k] = v === undefined ? null : v;
  }
  const base: Record<string, unknown> = {
    features: o.features.filter((f) => !droppedSeen.has(f)),
    ...(o.scope !== undefined ? { scope: o.scope } : {}),
    patches: desiredPatches,
    values,
    steps: planSteps,
    consents,
    dropped,
  };
  const hash = createHash("sha256").update(stableStringify(base)).digest("hex");
  const plan: SetupPlan = {
    hash, restart, steps: displaySteps, config, consents, dropped,
  };
  const engine: Plan = {
    features: o.features,
    steps,
    checks: [],
    resolved: {},
    questions: o.questions,
    dropped: o.dropped,
  };
  return { ok: true, plan, engine: { ...engine, coreChecks: [] }, configText: o.current.text, configExisted: o.current.existed, workingDir: o.workingDir, stateUpdate: o.features, turnedOff: [] };
};

const buildHerdrScope = async (ctx: Ctx, current: { existed: boolean; obj: Record<string, unknown>; text: string }, refuse: readonly string[], cache: Map<string, boolean>, restartOwed: boolean): Promise<PlanResult> => {
  const chosen = chosenDirsOf(ctx.answers);
  const wd = workingDirOf(ctx.answers, ctx.home);
  if (wd.why !== undefined) return { ok: false, why: wd.why, exit: EXIT.refused };
  const configuredHerdr = typeof ctx.answers.herdrBin === "string" && ctx.answers.herdrBin !== "" ? ctx.answers.herdrBin : undefined;
  // S9 precedes the trust probe: an overlap must say overlap even though the container
  // root is also in the refused list (a root contains the tool folder)
  {
    const earlySet: Record<string, unknown> = {};
    if (configuredHerdr !== undefined) earlySet.herdrBin = configuredHerdr;
    if (chosen !== undefined && chosen.length > 0) earlySet.sessionPath = chosen.join(":");
    if (Object.keys(earlySet).length > 0) {
      let merged: Record<string, unknown>;
      try { merged = mergeConfig(current.obj, [{ set: earlySet }]); } catch { merged = current.obj; }
      const ov = await overlapWhy(merged, ctx, wd.path);
      if (ov !== undefined) return { ok: false, why: ov, exit: EXIT.refused };
    }
  }
  const herdr = await checkHerdr(ctx, refuse, cache);
  if (!herdr.ok || herdr.path === undefined) return { ok: false, why: herdr.text, exit: EXIT.refused };
  const set: Record<string, unknown> = { herdrBin: herdr.path };
  if (chosen !== undefined) {
    for (const dir of chosen) {
      if (!SETUP_PATH_RE.test(dir)) return { ok: false, why: `the tool folder ${dir} is not a valid path`, exit: EXIT.refused };
      if (!(await dirTrustedCached(ctx, refuse, cache, dir))) return { ok: false, why: `the tool folder ${dir} is not a trusted directory (owned by you, not group/world-writable)`, exit: EXIT.refused };
    }
    if (chosen.length > 0) set.sessionPath = chosen.join(":");
  } else if (ctx.answers["core.writeSessionPath"] === true) {
    const existing = await dirsOfConfig(ctx);
    const found: string[] = [];
    for (const tool of ["pi", "jq", "claude"]) {
      const p = await findTool(ctx, tool, await candidateDirs(ctx), refuse, cache);
      if (p !== undefined) found.push(dirname(p));
    }
    const mergedDirs = dedupe([...existing, ...found]);
    if (mergedDirs.length > 0) set.sessionPath = mergedDirs.join(":");
  }
  const step: Step = { id: "wizard.herdr", feature: "core", phase: "config", kind: "config", label: "write the herdr and tool folder config", patch: { set } };
  return await finishPlan({ ctx, features: ["core"], steps: [step], questions: [], dropped: [], current, workingDir: wd.path, scope: "herdr", restartOwed });
};

const buildSecureScope = async (ctx: Ctx, current: { existed: boolean; obj: Record<string, unknown>; text: string }, refuse: readonly string[], cache: Map<string, boolean>, restartOwed: boolean): Promise<PlanResult> => {
  const wd = workingDirOf(ctx.answers, ctx.home);
  if (wd.why !== undefined) return { ok: false, why: wd.why, exit: EXIT.refused };
  const step: Step = { id: "wizard.secure", feature: "core", phase: "config", kind: "config", label: "limit the login cookie to https", patch: { set: { cookieSecure: true } } };
  const out = await finishPlan({ ctx, features: ["core"], steps: [step], questions: [], dropped: [], current, workingDir: wd.path, scope: "secure", restartOwed });
  if (!out.ok) return out;
  // S9 overlap on the merged config (a rerun with containers configured too)
  const mergedNow = mergeConfig(current.obj, [step.patch]);
  const ov = await await overlapWhy(mergedNow, ctx, wd.path);
  if (ov !== undefined) return { ok: false, why: ov, exit: EXIT.refused };
  const spWhy = await sessionPathTrustWhy(ctx, mergedNow, refuse, cache);
  if (spWhy !== undefined) return { ok: false, why: spWhy, exit: EXIT.refused };
  return out;
};

const isLoopbackHost = (h: string): boolean => h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);

/** S6: how many container sessions session-backends.json lists; unreadable/corrupt refuses. */
export const containerSessionsState = async (ctx: Ctx): Promise<{ ok: true; count: number } | { ok: false; why: string }> => {
  const rd = await ctx.fs.fdRead(join(ctx.dataDir, "session-backends.json"), { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
  if (rd === undefined) return { ok: false, why: "the list of container sessions is unreadable" };
  if (!rd.ok) {
    if (rd.why === "missing") return { ok: true, count: 0 };
    return { ok: false, why: "the list of container sessions is unreadable" };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(rd.text); } catch { return { ok: false, why: "the list of container sessions is unreadable" }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "the list of container sessions is unreadable" };
  const sessions = (parsed as { sessions?: unknown }).sessions;
  if (typeof sessions !== "object" || sessions === null || Array.isArray(sessions)) return { ok: false, why: "the list of container sessions is unreadable" };
  return { ok: true, count: Object.keys(sessions).length };
};

/** [b3c] Would this feature's plan change config.json with the current answers? */
const featureConfigChanged = async (f: Feature, ctx: Ctx, current: Record<string, unknown>): Promise<boolean> => {
  // config patches whose values can be compared without probing the environment/artifacts
  if (f.id === "team") return current.teamSetupDir !== join(ctx.home, ".local", "share", "herdr-team-setup");
  if (f.id === "claude") {
    const want = typeof ctx.answers["claude.path"] === "string" && ctx.answers["claude.path"] !== "" ? String(ctx.answers["claude.path"]) : join(ctx.home, ".claude", ".credentials.json");
    return current.claudeCredentialsFile !== want;
  }
  let steps: Step[];
  // quiet probe: only its merged config diff matters here, no duplicate guidance output
  const quiet: Ctx = { ...ctx, io: { ...ctx.io, err: () => {} } };
  try { steps = await f.plan(ctx.answers, quiet); } catch { return true; }
  let patches = steps.filter((s): s is Extract<Step, { kind: "config" }> => s.kind === "config").map((s) => s.patch);
  if (patches.length === 0) return false;
  // S5 two-stage origin: same-host/tailscale does not write cookieSecure yet
  // [b3a-r P2-5] proxy is the real selector; access.mode can be spoofed
  const proxyMode = ctx.answers["origin.proxy"] === "other-machine" ? "other-machine" : ctx.answers["origin.proxy"] === "same-host" ? "same-host" : undefined;
  const mode = proxyMode ?? (typeof ctx.answers["access.mode"] === "string" ? ctx.answers["access.mode"] : undefined);
  if (f.id === "origin" && (mode === "same-host" || mode === "tailscale")) {
    patches = patches.map((p) => {
      if (p.set === undefined) return p;
      const set = { ...p.set };
      delete set.cookieSecure;
      return { ...p, set };
    });
  }
  try {
    const merged = mergeConfig(current, patches);
    return changedManaged(current, merged).length > 0;
  } catch { return true; }
};

/** [b3c] S7: turn origin off - remove the chosen address; restore loopback if the wizard
 *  had opened host/allowExternalBind; cookieSecure false only when no https origin is left
 *  and the host is loopback. Hand-written keys are never touched. */
const turnOffOrigin = (cfgObj: Record<string, unknown>, ctx: Ctx): { patch: ConfigPatch; removed?: string } => {
  const originsRaw = Array.isArray(cfgObj.allowedOrigins) ? cfgObj.allowedOrigins.filter((x): x is string => typeof x === "string") : [];
  const currentUrl = [...originsRaw].reverse().find((o) => o.startsWith("https://"));
  const ans = typeof ctx.answers["origin.url"] === "string" && ctx.answers["origin.url"].startsWith("https://") ? ctx.answers["origin.url"] : undefined;
  const chosen = ans !== undefined && originsRaw.includes(ans) ? ans : (currentUrl ?? ans);
  const remaining = chosen !== undefined ? originsRaw.filter((o) => o !== chosen) : originsRaw.filter((o) => !o.startsWith("https://"));
  const removed = chosen !== undefined && originsRaw.includes(chosen) ? chosen : undefined;
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  if (removed !== undefined) {
    if (remaining.length === 0) unset.push("allowedOrigins");
    else set.allowedOrigins = remaining;
  }
  const host = cfgObj.host;
  const aeb = cfgObj.allowExternalBind;
  if ((typeof host === "string" && !isLoopbackHost(host)) || aeb === true) {
    set.host = "127.0.0.1";
    set.allowExternalBind = false;
  }
  const finalHost = typeof set.host === "string" ? set.host : (typeof host === "string" ? host : "127.0.0.1");
  if (!remaining.some((o) => o.startsWith("https://")) && isLoopbackHost(finalHost)) set.cookieSecure = false;
  const patch: ConfigPatch = {};
  if (Object.keys(set).length > 0) patch.set = set;
  if (unset.length > 0) patch.unset = unset;
  return { patch, ...(removed !== undefined ? { removed } : {}) };
};

/** [r3] A feature whose config keys on disk differ from the rollback record and are set. */
const configFeatureOnDisk = (id: SetupFeatureId, disk: Record<string, unknown>, record: Record<string, unknown>): boolean => {
  const differs = (key: string): boolean => JSON.stringify(getAt(disk, key)) !== JSON.stringify(getAt(record, key));
  if (id === "origin") {
    const origins = Array.isArray(disk.allowedOrigins) ? disk.allowedOrigins.filter((x): x is string => typeof x === "string") : [];
    const https = origins.some((o) => o.startsWith("https://"));
    const nonLoop = typeof disk.host === "string" && !isLoopbackHost(disk.host);
    const aeb = disk.allowExternalBind === true;
    return (https || nonLoop || aeb) && (differs("allowedOrigins") || differs("host") || differs("allowExternalBind"));
  }
  if (id === "containers") {
    const c = disk.containers;
    return typeof c === "object" && c !== null && !Array.isArray(c) && (c as { enabled?: unknown }).enabled === true && differs("containers.enabled");
  }
  if (id === "team" || id === "claude" || id === "ollama") {
    const key = id === "team" ? "teamSetupDir" : id === "claude" ? "claudeCredentialsFile" : "ollamaKeyFile";
    const v = getAt(disk, key);
    return typeof v === "string" && v !== "" && differs(key);
  }
  return false;
};

const buildPlanForRequest = async (ctx: Ctx, req: Extract<SetupRequest, { op: "plan" | "apply" }>): Promise<PlanResult> => {
  const refuse = await refuseOf(ctx);
  const cache = new Map<string, boolean>();
  ctx.answers = { ...req.answers };
  // [r2 design] a pending rollback record never rewrites what the user sees: plan against
  // config.json/install.json on disk; the record only marks a restart owed and is the
  // target of an automatic or explicit rollback.
  const rb = await readRollbackSnap(ctx);
  if (!rb.ok) return { ok: false, why: rb.why, exit: EXIT.refused };
  if (rb.snap !== undefined) {
    if (rb.snap.config.existed) {
      let parsed: unknown;
      try { parsed = JSON.parse(rb.snap.config.text) as unknown; } catch { parsed = undefined; }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "the rollback record: config.json is not a JSON object", exit: EXIT.refused };
    }
    if (rb.snap.install.existed) {
      const ps = parseState(rb.snap.install.text);
      if (!ps.ok) return { ok: false, why: `the rollback record: ${ps.reason}`, exit: EXIT.refused };
    }
  }
  const rollbackPending = rb.snap !== undefined;
  const restartOwed = rollbackPending || await prevJobRunning(ctx);
  const cfg = await readConfig(ctx);
  if (!cfg.ok) return { ok: false, why: cfg.why, exit: EXIT.refused };
  const stRaw = await readState(ctx.fs, join(ctx.configDir, "install.json"));
  if (!stRaw.ok) return { ok: false, why: `${stRaw.reason} - fix or remove it, or run \`adopt --force\``, exit: EXIT.refused };
  const prev = stRaw.state;
  const isApply = req.op === "apply";
  // the found herdr path defaults the answer when the draft does not name one
  if (typeof ctx.answers.herdrBin !== "string" || ctx.answers.herdrBin === "") {
    const found = await findTool(ctx, "herdr", await probeDirsOf(ctx), refuse, cache);
    if (found !== undefined) ctx.answers.herdrBin = found;
  }
  ctx.prompt = isApply ? scriptedPrompt(ctx.answers, new Set(req.consent), ctx.io) : previewPrompt(ctx.answers);
  ctx.consent = isApply ? new Set(req.consent) : new Set();
  // [b3a-r P1-2] preflight blocks refuse every scope before anything is written
  const pre = await runPreflight(ctx, { platform: process.platform, euid: euidOf(ctx) });
  const preBlock = pre.find((c) => !c.ok && c.level === "block");
  if (preBlock !== undefined) return { ok: false, why: preBlock.text, exit: EXIT.refused };
  // [b3c] a corrupt config is refused before any change detection or write
  try { validateConfig(cfg.obj, ctx.home); } catch (err) { return { ok: false, why: (err as Error).message, exit: EXIT.refused }; }
  // [b4-r 8] a hand-made install (no install.json) must be adopted first, for every scope too
  if (prev === undefined) {
    const unitSt = await ctx.fs.lstat(join(ctx.home, ".config", "systemd", "user", "herdr-webui.service")).catch(() => undefined);
    if (cfg.existed || unitSt !== undefined) {
      return { ok: false, why: "this install was made by hand (no install.json): run `deploy/setup.sh adopt` first, or remove the hand-made install", exit: EXIT.refused };
    }
  }
  (ctx.state as Record<string, unknown>).currentConfig = cfg.obj;
  if (req.scope === "herdr") {
    const out = await buildHerdrScope(ctx, cfg, refuse, cache, restartOwed);
    if (!out.ok) return out;
    return out;
  }
  if (req.scope === "secure") {
    const out = await buildSecureScope(ctx, cfg, refuse, cache, restartOwed);
    if (!out.ok) return out;
    return out;
  }
  const working = workingDirOf(ctx.answers, ctx.home);
  if (working.why !== undefined) return { ok: false, why: working.why, exit: EXIT.refused };
  // the configured/answered herdr binary (trusted executable) when the PATH probe missed it
  if (ctx.bins.herdr === undefined) {
    const cand = typeof ctx.answers.herdrBin === "string" && ctx.answers.herdrBin !== "" ? ctx.answers.herdrBin : typeof cfg.obj.herdrBin === "string" ? cfg.obj.herdrBin : undefined;
    if (cand !== undefined && cand.startsWith("/")) {
      const { trustedExecutable } = await import("./resolve.ts");
      if (await trustedExecutable(cand, { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse })) ctx.bins.herdr = cand;
    }
  }
  const prevFeatures = prev?.features ?? {};
  const alreadyLingering = ctx.answers["core.linger"] === true ? await lingerIsOn(ctx) : false;
  (ctx.state as Record<string, unknown>).lingerAlreadyOn = alreadyLingering;
  const lingerWanted = ctx.answers["core.linger"] === true && !ctx.flags.noStart && !alreadyLingering;
  // [r3] install.json is written after config.json: an interrupted first run leaves config keys set
  // while install.json does not name the feature yet; count it as installed for turnedOff
  let recordCfg: Record<string, unknown> = {};
  if (rollbackPending && rb.snap!.config.existed) {
    try {
      const parsed = JSON.parse(rb.snap!.config.text) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) recordCfg = parsed as Record<string, unknown>;
    } catch { recordCfg = {}; }
  }
  const installedIds = SETUP_FEATURES.filter((id) => prevFeatures[id] !== undefined || (rollbackPending && configFeatureOnDisk(id, cfg.obj, recordCfg)));
  const requestedSet = new Set(req.features);
  // [b3c] B7/S6/S7: core never turned off; quota/ideas cannot be removed; others can
  const turnedOff = SETUP_FEATURES.filter((id) => installedIds.includes(id) && !requestedSet.has(id) && id !== "core" && id !== "quota" && id !== "ideas");
  const retained = installedIds.filter((id) => !requestedSet.has(id) && (id === "core" || id === "quota" || id === "ideas"));
  const desiredSet = new Set<SetupFeatureId>([...req.features, ...retained]);
  const desired = SETUP_FEATURES.filter((id) => desiredSet.has(id));
  // draft selection (unchanged installed features included; turned off excluded)
  const draftSelected = SETUP_FEATURES.filter((id) => requestedSet.has(id) || retained.includes(id));
  stateOf(ctx).selected = draftSelected;
  if (turnedOff.includes("containers")) {
    const cs = await containerSessionsState(ctx);
    if (!cs.ok) return { ok: false, why: `cannot turn off container sessions: ${cs.why} - delete these container sessions first`, exit: EXIT.refused };
    if (cs.count > 0) return { ok: false, why: `cannot turn off container sessions: ${cs.count} container session(s) are still listed - delete these container sessions first`, exit: EXIT.refused };
  }
  // installed + unchanged = no step; installed + changed = config steps (plus installer only when stale/missing); new = full plan
  const toPlan: SetupFeatureId[] = [];
  const changedInstalled: SetupFeatureId[] = [];
  for (const id of SETUP_FEATURES.filter((x) => requestedSet.has(x))) {
    const f = FEATURES[id];
    if (prevFeatures[id] === undefined || f === undefined) { toPlan.push(id); continue; }
    if (id === "quota" || id === "ideas") continue; // installed helper features: nothing to plan unless their own sources changed? no installer; skip
    if (await featureConfigChanged(f, ctx, cfg.obj)) { changedInstalled.push(id); toPlan.push(id); }
    else if (id === "core" && lingerWanted) toPlan.push(id);
  }
  let enginePlan: Plan;
  try {
    enginePlan = await buildPlan(ctx, toPlan, { selectedState: draftSelected });
  } catch (err) {
    if (err instanceof ConsentRefused) return { ok: false, why: err.message, exit: EXIT.usage };
    if (err instanceof NeedAnswer) return { ok: false, why: `refused: no answer (${err.message})`, exit: EXIT.usage };
    return { ok: false, why: (err as Error).message, exit: EXIT.refused };
  }
  // [b3a-r P1-2] a blocking core check refuses the whole run (install does the same)
  const coreBlock = (enginePlan.coreChecks ?? []).find((c) => !c.ok && c.level === "block");
  if (coreBlock !== undefined) return { ok: false, why: coreBlock.text, exit: EXIT.refused };
  if (isApply) {
    const refused = enginePlan.dropped.find((d) => d.refused === true);
    if (refused !== undefined) return { ok: false, why: refused.why, exit: EXIT.usage };
  }
  // working folder must not be a container root / overlap (checked on merged config too)
  const rootsNow = (() => { const c = cfg.obj.containers as { roots?: unknown } | undefined; return c !== undefined && Array.isArray(c.roots) ? c.roots.filter((r): r is string => typeof r === "string") : []; })();
  for (const r of rootsNow) {
    if (inside(working.path, r) || inside(r, working.path)) return { ok: false, why: `the working folder ${working.path} overlaps the containers root ${r}`, exit: EXIT.refused };
  }
  // [b3c] installed + changed: its config steps always; its installer only when stale or missing; core never rebuilds
  const staleChanged = new Map<SetupFeatureId, boolean>();
  for (const id of changedInstalled) {
    if (id === "core") continue;
    const f = FEATURES[id]!;
    const det = await f.detect(ctx).catch(() => ({ present: false, markerOk: false }));
    if (!det.present) { staleChanged.set(id, true); continue; }
    const cur = await f.fingerprint(ctx).catch(() => undefined);
    staleChanged.set(id, cur === undefined || diffFingerprint(prevFeatures[id]!.fingerprint, cur).length > 0);
  }
  let steps: Step[] = enginePlan.steps.filter((s) => {
    if (s.feature === "core" && prevFeatures.core !== undefined) {
      const isLinger = s.kind === "run" && s.argv.includes("enable-linger");
      return changedInstalled.includes("core") ? s.kind === "config" || isLinger : isLinger;
    }
    if (!changedInstalled.includes(s.feature)) return true;
    if (s.kind === "config") return true;
    if (s.feature === "core") return false;
    return staleChanged.get(s.feature) === true;
  });
  // [b3c] turn-off steps: config only; files, keys, images and sessions stay
  let originRemoved: string | undefined;
  for (const id of turnedOff) {
    let patch: ConfigPatch;
    let label: string;
    if (id === "origin") {
      const off = turnOffOrigin(cfg.obj, ctx);
      patch = off.patch;
      originRemoved = off.removed;
      label = "turn off the phone access address (nothing is deleted; files and sessions stay)";
      if (off.removed !== undefined && typeof ctx.io?.err === "function") {
        ctx.io.err(`warning: the phone access address ${off.removed} stops answering after this restart; open the app at 127.0.0.1 or the ssh tunnel`);
      }
    } else if (id === "ollama") {
      patch = { unset: ["ollamaKeyFile"] };
      label = "turn off the Ollama usage meter (the key file stays on disk)";
    } else if (id === "claude") {
      patch = { unset: ["claudeCredentialsFile"] };
      label = "turn off the Claude usage meter (the credentials file stays on disk)";
    } else if (id === "team") {
      patch = { unset: ["teamSetupDir"] };
      label = "turn off the team feature (team files and personas stay)";
    } else { // containers
      patch = { set: { "containers.enabled": false } };
      label = "turn off container sessions (files, images and sessions stay)";
    }
    steps.push({ id: `wizard.turnoff.${id}`, feature: id, phase: "config", kind: "config", label, patch });
  }
  // working folder step: fresh install or a newly selected feature; an unchanged rerun has no step
  const anyNewFeature = req.features.some((id) => prevFeatures[id] === undefined);
  // [b4-r 7 / r2 12] a planned folder step needs the path to be a real directory; an
  // unchanged rerun never touches an existing folder, but a missing one is created
  const wdStat = await ctx.fs.lstat(working.path).catch(() => undefined);
  if (prev === undefined || anyNewFeature || wdStat === undefined) {
    if (wdStat !== undefined && (!wdStat.isDirectory() || wdStat.isSymbolicLink())) {
      return { ok: false, why: `the working folder ${working.path} is not a real directory`, exit: EXIT.refused };
    }
    steps.push({ id: "wizard.working-dir", feature: "core", phase: "dirs", kind: "dir", label: "ensure the working folder", path: working.path, mode: 0o700, allowExistingMode: true });
  }
  const keepOrder = (ids: readonly SetupFeatureId[]): SetupFeatureId[] => SETUP_FEATURES.filter((id) => ids.includes(id));
  let out = await finishPlan({
    ctx, features: desired, steps, questions: enginePlan.questions, dropped: enginePlan.dropped,
    current: cfg, workingDir: working.path, restartOwed,
  });
  if (!out.ok) return out;
  // validate the trust of the merged sessionPath too
  const mergedNow = mergeConfig(cfg.obj, out.engine.steps.filter((s): s is Extract<Step, { kind: "config" }> => s.kind === "config").map((s) => s.patch));
  const spWhy = await sessionPathTrustWhy(ctx, mergedNow, refuse, cache);
  if (spWhy !== undefined) return { ok: false, why: spWhy, exit: EXIT.refused };
  const droppedIds = new Set(enginePlan.dropped.map((d) => d.feature));
  // install.json: planned features (new or changed) + core when selected (tokenFp/unit);
  // unchanged selected features and un-removable helpers keep their recorded fingerprint
  const stateIds = [...enginePlan.features, ...(prevFeatures.core !== undefined && requestedSet.has("core") ? ["core" as const] : [])];
  const stateUpdate = keepOrder(stateIds.filter((id) => !droppedIds.has(id) && !turnedOff.includes(id)));
  out = { ...out, stateUpdate, turnedOff, ...(originRemoved !== undefined ? { originRemoved } : {}) };

  return out;
};

/** Run the check op: every check item uses the fixed ids/steps; found tool folders are included. */
export async function runWizardCheck(ctx: Ctx, req: Extract<SetupRequest, { op: "check" }>): Promise<{ ok: true; answer: SetupCheckAnswer } | PlanFail> {
  ctx.answers = { ...req.answers };
  const refuse = await refuseOf(ctx);
  const cache = new Map<string, boolean>();
  const selected = orderFor(req.features);
  stateOf(ctx).selected = selected;
  const items: SetupCheckItem[] = [];
  const add = (id: string, state: SetupCheckState, text: string, step?: SetupStep, fix?: SetupCheckFix): void => {
    if (items.length >= 200) return;
    const it: SetupCheckItem = { id: safeId(id), state, text: clip(text, 2000) };
    if (step !== undefined) it.step = step;
    if (fix !== undefined) it.fix = fix;
    items.push(it);
  };
  // 1. preflight blocks and system checks
  const pre = await runPreflight(ctx, { platform: process.platform, euid: euidOf(ctx) });
  for (const c of pre) {
    add(c.id, c.ok ? "ok" : "attention", c.text, SETUP_CHECK_STEPS.system);
    if (!c.ok && c.id === "systemd") {
      // the text already carries the exact commands
    }
  }
  // OS fact (from /etc/os-release; no invented minimum)
  try {
    const osr = await ctx.fs.readFile("/etc/os-release");
    const pretty = /^PRETTY_NAME=(.*)$/m.exec(osr)?.[1]?.replace(/^"|"$/g, "");
    add("os", "ok", pretty !== undefined && pretty !== "" ? pretty : `${os.type()} ${os.release()}`, SETUP_CHECK_STEPS.system);
  } catch {
    add("os", "unknown", "the operating system could not be read", SETUP_CHECK_STEPS.system);
  }
  const nodeCheck = await probeNode(ctx);
  add("node", nodeCheck.ok ? "ok" : "attention", nodeCheck.text, SETUP_CHECK_STEPS.system, nodeCheck.ok ? undefined : { kind: "command", text: clip(await distroInstallCommand(ctx, "nodejs"), 2000) });
  // npm
  if (ctx.bins.npm === undefined) {
    add("npm", "attention", "npm was not found in a trusted directory on the PATH", SETUP_CHECK_STEPS.system, { kind: "command", text: clip(await distroInstallCommand(ctx, "npm"), 2000) });
  } else {
    const r = await ctx.runner.probe({ argv: [ctx.bins.npm, "--version"], timeoutMs: 10_000 }).catch(() => undefined);
    const ver = r !== undefined && r.code === 0 ? /^(\S+)/.exec(r.stdout.trim())?.[1] : undefined;
    if (ver !== undefined) add("npm", "ok", `npm ${ver}`, SETUP_CHECK_STEPS.system);
    else add("npm", "unknown", "npm --version did not answer", SETUP_CHECK_STEPS.system, { kind: "command", text: clip(await distroInstallCommand(ctx, "npm"), 2000) });
  }
  for (const b of ["bash", "systemctl", "loginctl"] as const) {
    if (ctx.bins[b] === undefined) add(`bin-${b}`, "attention", `the ${b} binary was not found in a trusted directory on the PATH`, SETUP_CHECK_STEPS.system, { kind: "command", text: clip(await distroInstallCommand(ctx, b === "systemctl" ? "systemd" : b === "loginctl" ? "systemd" : "bash"), 2000) });
  }
  // disk and memory facts (no invented minimum)
  try {
    const s = statfsSync(ctx.home);
    const freeGiB = (s.bavail * s.bsize) / (1024 ** 3);
    if (Number.isFinite(freeGiB)) add("disk", "ok", `${freeGiB.toFixed(1)} GiB free on the HOME disk`, SETUP_CHECK_STEPS.system);
    else add("disk", "unknown", "the free disk space could not be measured", SETUP_CHECK_STEPS.system);
  } catch {
    add("disk", "unknown", "the free disk space could not be measured", SETUP_CHECK_STEPS.system);
  }
  try {
    const freeGiB = os.freemem() / (1024 ** 3);
    const totalGiB = os.totalmem() / (1024 ** 3);
    if (Number.isFinite(freeGiB) && Number.isFinite(totalGiB) && totalGiB > 0) add("memory", "ok", `${freeGiB.toFixed(1)} of ${totalGiB.toFixed(1)} GiB memory free`, SETUP_CHECK_STEPS.system);
    else add("memory", "unknown", "the free memory could not be measured", SETUP_CHECK_STEPS.system);
  } catch {
    add("memory", "unknown", "the free memory could not be measured", SETUP_CHECK_STEPS.system);
  }
  // optional tools shown on step 1 (command when missing; they never block Next)
  for (const tool of ["jq", "git", "podman"] as const) {
    const found = ctx.bins[tool] ?? await findTool(ctx, tool, await probeDirsOf(ctx), refuse, cache);
    if (found !== undefined) add(tool, "ok", `${tool} found at ${found}`, SETUP_CHECK_STEPS.system);
    else add(tool, "attention", `${tool} was not found${tool === "podman" ? " (optional: containers need it)" : ""}`, SETUP_CHECK_STEPS.system, { kind: "command", text: clip(await distroInstallCommand(ctx, tool), 2000) });
  }
  // config and installed features
  const cfg = await readConfig(ctx);
  if (!cfg.ok) add("config", "attention", cfg.why, SETUP_CHECK_STEPS.system);
  else add("config", "ok", cfg.existed ? "config.json exists and is valid JSON" : "no config.json yet (a fresh install)", SETUP_CHECK_STEPS.system);
  const stR = await readState(ctx.fs, join(ctx.configDir, "install.json"));
  if (!stR.ok) add("installed", "attention", stR.reason, SETUP_CHECK_STEPS.system);
  else if (stR.state === undefined) add("installed", "ok", "no recorded install yet", SETUP_CHECK_STEPS.system);
  else {
    const ids = Object.keys(stR.state.features);
    add("installed", "ok", ids.length > 0 ? `installed features: ${ids.join(", ")}` : "installed features: none", SETUP_CHECK_STEPS.system);
  }
  // 2. herdr, pi, integration, folders, port, working folder
  const herdr = await checkHerdr(ctx, refuse, cache);
  if (herdr.path === undefined) {
    add(SETUP_CHECK_IDS.herdrVersion, "attention", herdr.text, SETUP_CHECK_STEPS.herdr, { kind: "link", href: "https://herdr.dev/", label: "Get herdr" });
  } else if (herdr.version === undefined && !herdr.ok) {
    add(SETUP_CHECK_IDS.herdrVersion, "attention", herdr.text, SETUP_CHECK_STEPS.herdr, { kind: "link", href: "https://herdr.dev/", label: "Get herdr" });
  } else if (herdr.version !== undefined && (!herdr.ok && herdr.accepted !== true)) {
    add(SETUP_CHECK_IDS.herdrVersion, "attention", herdr.text, SETUP_CHECK_STEPS.herdr);
  } else if (herdr.ok && herdr.version === undefined) {
    add(SETUP_CHECK_IDS.herdrVersion, "attention", herdr.text, SETUP_CHECK_STEPS.herdr);
  } else {
    add(SETUP_CHECK_IDS.herdrVersion, herdr.ok ? "ok" : "attention", herdr.text, SETUP_CHECK_STEPS.herdr);
  }
  const probeDirs = await probeDirsOf(ctx);
  const piPath = await findTool(ctx, "pi", probeDirs, refuse, cache);
  if (piPath !== undefined) add(SETUP_CHECK_IDS.pi, "ok", `pi found at ${piPath}`, SETUP_CHECK_STEPS.herdr);
  else add(SETUP_CHECK_IDS.pi, "attention", "pi is not installed: pi is the agent needed to fully work with Herdr Relay (teams, assignments, model choice and reporting, usage and quota guards); terminals, replies to other agents and alerts still work", SETUP_CHECK_STEPS.herdr, { kind: "fix", id: "install-pi" });
  const integ = await ctx.fs.lstat(join(ctx.home, ".pi", "agent", ...HERDR_INTEGRATION_FILE)).catch(() => undefined);
  if (integ !== undefined && integ.isFile()) add(SETUP_CHECK_IDS.herdrIntegrationPi, "ok", "herdr's pi integration is installed", SETUP_CHECK_STEPS.herdr);
  else add(SETUP_CHECK_IDS.herdrIntegrationPi, "attention", "herdr's pi integration is missing: without it herdr reports no pi session, so conversations, activity and team feeds stay empty", SETUP_CHECK_STEPS.herdr, { kind: "fix", id: "herdr-integration-pi" });
  // found/chosen tool folders
  const folders = await computeFolders(ctx, ctx.answers, refuse, cache);
  let foldersBad = false;
  let permFixOffered = false;
  for (let i = 0; i < folders.length; i++) {
    const folder = folders[i]!;
    const ps = await permissionFolderState(ctx, folder, refuse, cache);
    if (ps.trusted) continue;
    foldersBad = true;
    if (ps.fixable) {
      permFixOffered = true;
      add(`folders.${i}`, "attention", `the folder ${folder} is group/world-writable: "Fix permissions" removes write permission for group and others from this folder only`, SETUP_CHECK_STEPS.herdr, { kind: "permissions", index: i });
    } else {
      const list = ps.badNames.slice(0, 8).map((n) => clip(n, 80)).join(", ");
      const owned = await ctx.fs.lstat(folder).then((x) => x.isDirectory() && !x.isSymbolicLink() && x.uid === ctx.uid && folder.startsWith(`${ctx.home}/`), () => false);
      const msg = owned
        ? `the folder ${folder} is not a trusted directory${list !== "" ? `; entries to fix yourself: ${list}` : " (its entries could not be read)"}`
        : `the folder ${folder} is not a trusted directory (owned by you, not group/world-writable)`;
      add(`folders.${i}`, "attention", msg, SETUP_CHECK_STEPS.herdr);
    }
  }
  if (permFixOffered) await saveLastCheck(ctx, folders);
  add("folders", foldersBad ? "attention" : "ok", folders.length === 0 ? "no tool folders found or chosen yet" : `${folders.length} tool folder(s)`, SETUP_CHECK_STEPS.herdr);
  // port
  let port = 8787;
  if (cfg.ok) {
    const cp = (cfg.obj as { port?: unknown }).port;
    if (typeof cp === "number" && Number.isInteger(cp) && cp >= 1 && cp <= 65535) port = cp;
  }
  if (typeof ctx.answers.port === "number") port = ctx.answers.port;
  const busy = await new Promise<boolean>((res) => {
    import("node:net").then(({ connect }) => {
      const s = connect({ port, host: "127.0.0.1" });
      s.once("connect", () => { s.destroy(); res(true); });
      s.once("error", () => { s.destroy(); res(false); });
    }).catch(() => res(false));
  });
  if (!busy) add("port", "ok", `port ${port} is free`, SETUP_CHECK_STEPS.herdr);
  else {
    const sys = ctx.bins.systemctl ?? "/usr/bin/systemctl";
    const act = await ctx.runner.probe({ argv: [sys, "--user", "is-active", "herdr-webui"], timeoutMs: 10_000 }).catch(() => undefined);
    const active = act !== undefined && act.code === 0 && /^active/.test(act.stdout.trim());
    if (active && (typeof ctx.answers.port !== "number" || ctx.answers.port === port)) add("port", "ok", `port ${port} is in use by the running herdr-webui`, SETUP_CHECK_STEPS.herdr);
    else add("port", "attention", `port ${port} is in use by another process`, SETUP_CHECK_STEPS.herdr);
  }
  // working folder
  const wd = workingDirOf(ctx.answers, ctx.home);
  if (wd.why !== undefined) add("working-dir", "attention", wd.why, SETUP_CHECK_STEPS.herdr);
  else {
    const wst = await ctx.fs.lstat(wd.path).catch(() => undefined);
    if (wst === undefined) add("working-dir", "ok", `the working folder ${wd.path} will be created on Apply`, SETUP_CHECK_STEPS.herdr);
    else if (wst.isDirectory() && !wst.isSymbolicLink()) add("working-dir", "ok", `the working folder ${wd.path} exists`, SETUP_CHECK_STEPS.herdr);
    else add("working-dir", "attention", `the working folder ${wd.path} is not a real directory`, SETUP_CHECK_STEPS.herdr);
  }
  // 3. network / access
  const mode = typeof ctx.answers["access.mode"] === "string" ? ctx.answers["access.mode"] : "local";
  const url = typeof ctx.answers["origin.url"] === "string" ? ctx.answers["origin.url"] : undefined;
  if (mode === "local") add("access", "ok", "This computer or through an SSH tunnel (127.0.0.1)", SETUP_CHECK_STEPS.network);
  else if (url === undefined) add("access", "attention", "an https address is needed for phone or proxy access", SETUP_CHECK_STEPS.network);
  else {
    let urlOk = false;
    try { validateConfig({ allowedOrigins: [url] }); urlOk = true; } catch { /* invalid */ }
    if (!urlOk) add("access", "attention", `the address ${clip(url, 120)} is not a valid https origin`, SETUP_CHECK_STEPS.network);
    else if (cfg.ok) {
      const origins = Array.isArray(cfg.obj.allowedOrigins) ? cfg.obj.allowedOrigins : [];
      const cookieSecure = cfg.obj.cookieSecure === true;
      const applied = origins.includes(url);
      const host = cfg.obj.host;
      const external = cfg.obj.allowExternalBind === true && (host === "0.0.0.0" || host === "::" || (typeof host === "string" && host !== "127.0.0.1" && host !== "localhost" && host !== "::1"));
      if (!applied) add("access", "attention", `the address ${url} is not applied yet`, SETUP_CHECK_STEPS.network);
      else if (mode === "other-machine") {
        if (!external) add("access", "attention", `the address ${url} is applied, but the app still listens on loopback: 127.0.0.1 stops answering once it listens on the other-machine address`, SETUP_CHECK_STEPS.network);
        else add("access", "ok", `the address ${url} is applied and the login cookie is limited to https`, SETUP_CHECK_STEPS.network);
      } else if (!cookieSecure) add("access", "attention", "Not finished: the login cookie is not yet limited to https", SETUP_CHECK_STEPS.network);
      else add("access", "ok", `the address ${url} is applied and the login cookie is limited to https`, SETUP_CHECK_STEPS.network);
    }
  }
  if (selected.includes("origin") || url !== undefined) {
    const proxy = ctx.answers["origin.proxy"] === "other-machine" ? "other-machine" : "same-host";
    const hostAns = ctx.answers["origin.host"];
    if (url === undefined) add("origin", "attention", "the public https origin is missing", SETUP_CHECK_STEPS.network);
    else if (proxy === "other-machine" && (typeof hostAns !== "string" || hostAns === "")) add("origin", "attention", "the address the proxy machine reaches the app on is missing", SETUP_CHECK_STEPS.network);
    else add("origin", "ok", `origin ${url} (${proxy})`, SETUP_CHECK_STEPS.network);
  }
  // 4. packages: Claude Bridge and Ollama Cloud are optional unless a chosen model or preset needs them
  const neededPackage: Record<string, boolean> = { "pi-claude-bridge": false, "pi-ollama-cloud": false };
  let mixNeeded = false; // a role without a model falls back to the built-in mix only when no saved default covers it
  let defaultCoversMix = false;
  const needRef = (ref: unknown): void => {
    if (typeof ref !== "string") return;
    const p = ref.split("/")[0];
    if (p === "claude-bridge") neededPackage["pi-claude-bridge"] = true;
    else if (p === "ollama-cloud") neededPackage["pi-ollama-cloud"] = true;
  };
  const needModels = (v: unknown): boolean => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
    const xs = Object.values(v as Record<string, unknown>);
    for (const x of xs) needRef(x);
    return xs.length > 0;
  };
  needRef(ctx.answers.defaultModel);
  needModels(ctx.answers["team.models"]);
  const ansRoles = Array.isArray(ctx.answers["team.roles"]) ? ctx.answers["team.roles"].filter((x): x is string => typeof x === "string") : [];
  const ansModels = ctx.answers["team.models"];
  const covered = (roles: readonly string[], models: unknown): boolean => {
    if (typeof models !== "object" || models === null || Array.isArray(models)) return false;
    const m = models as Record<string, unknown>;
    return Object.hasOwn(m, "lead") && roles.every((r) => Object.hasOwn(m, r));
  };
  if ((ctx.answers["team.preset"] !== undefined || ansRoles.length > 0) && !covered(ansRoles, ansModels)) mixNeeded = true;
  // settings.json is read through the bounded private fd read; only the two chosen-model keys are looked at.
  try {
    const r = await ctx.fs.fdRead(join(ctx.configDir, "settings.json"), { uid: ctx.uid, max: 64 * 1024 });
    if (r.ok) {
      let j: unknown;
      try { j = JSON.parse(r.text); } catch { j = undefined; }
      if (j !== null && typeof j === "object" && !Array.isArray(j)) {
        const rec = j as Record<string, unknown>;
        const md = rec.modelDefault;
        if (md !== null && typeof md === "object" && !Array.isArray(md)) {
          const mode = (md as Record<string, unknown>).mode;
          if (mode === "model") needRef((md as Record<string, unknown>).ref);
          if (mode === "pi" || mode === "model") defaultCoversMix = true;
        }
        const tp = rec.teamPresets;
        if (Array.isArray(tp)) {
          for (const p of tp.slice(0, 12)) {
            if (p === null || typeof p !== "object" || Array.isArray(p)) continue;
            const pr = p as Record<string, unknown>;
            const roles = Array.isArray(pr.roles) ? pr.roles.filter((x): x is string => typeof x === "string") : [];
            const models = pr.models !== null && typeof pr.models === "object" && !Array.isArray(pr.models) ? pr.models as Record<string, unknown> : undefined;
            if (models !== undefined) needModels(models);
            if (!covered(roles, models)) mixNeeded = true;
          }
        }
      }
    }
  } catch { /* no settings file or unreadable: the chosen answers above still count */ }
  const teamInstalled = stR.ok && stR.state?.features.team !== undefined;
  const defaultsNeed = !defaultCoversMix && (mixNeeded || teamInstalled || selected.includes("team"));
  if (defaultsNeed) { neededPackage["pi-claude-bridge"] = true; neededPackage["pi-ollama-cloud"] = true; }
  for (const id of ["pi-intercom", "pi-claude-bridge", "pi-ollama-cloud"] as const) {
    const inst = SETUP_INSTALLABLES[id];
    const checkId = id === "pi-intercom" ? SETUP_CHECK_IDS.piIntercom : id === "pi-claude-bridge" ? SETUP_CHECK_IDS.piClaudeBridge : SETUP_CHECK_IDS.piOllamaCloud;
    if (await packageInstalled(ctx, id)) add(checkId, "ok", `${inst.name} ${inst.version} is installed`, SETUP_CHECK_STEPS.packages);
    else if (id !== "pi-intercom" && neededPackage[id] !== true) add(checkId, "optional", `${inst.name} is not installed (optional)`, SETUP_CHECK_STEPS.packages, { kind: "fix", id: `install-${id}` as "install-pi-claude-bridge" | "install-pi-ollama-cloud" });
    else add(checkId, "attention", `${inst.name} is not installed${id === "pi-intercom" ? " (teams need it)" : ""}`, SETUP_CHECK_STEPS.packages, { kind: "fix", id: `install-${id}` as "install-pi-intercom" | "install-pi-claude-bridge" | "install-pi-ollama-cloud" });
  }
  // selected features' own checks (origin handled above; core handled above)
  for (const id of selected) {
    if (id === "core" || id === "origin") continue;
    const f = FEATURES[id];
    if (f === undefined) continue;
    const cs: Check[] = await f.check(ctx).catch(() => []);
    const step: SetupStep = id === "containers" || id === "ollama" || id === "claude" ? 6 : 5;
    for (const c of cs) {
      add(c.id, c.ok ? "ok" : "attention", c.text, step, c.id === "team.pi" && !c.ok ? { kind: "fix", id: "install-pi" } : undefined);
    }
  }
  // 5. service version (B5 step 8): verifyService's check, without a restart
  try {
    const repo = await currentReleaseRepo(ctx).catch(() => ctx.repo);
    const vcs = await verifyService({ ...ctx, repo }, { minPollMs: 0 });
    const bad = vcs.filter((c) => !c.ok && c.level === "block" && c.id !== "verify.token");
    if (bad.length === 0) add("service-version", "ok", "the service runs this version", 8);
    else add("service-version", "attention", `the service runs this version: no - ${bad.map((c) => c.text).join("; ")}`, 8);
  } catch (err) {
    add("service-version", "unknown", `the service runs this version: ${(err as Error).message}`, 8);
  }
  return { ok: true, answer: { t: "setup.check", items, folders } };
}

/** Plan op: read-only preview; consents are collected with their risk texts. */
export async function runWizardPlan(ctx: Ctx, req: Extract<SetupRequest, { op: "plan" }>): Promise<{ ok: true; plan: SetupPlan } | PlanFail> {
  const out = await buildPlanForRequest(ctx, req);
  return out.ok ? { ok: true, plan: out.plan } : out;
}

const sanitizeText = (s: string, max: number): string => clip(s, max);
const sanitizeReport = (r: Report): SetupReport => ({
  done: r.done.slice(0, 100).map((s) => sanitizeText(s, 2000)),
  warnings: r.warnings.slice(0, 100).map((s) => sanitizeText(s, 2000)),
  failed: r.failed.slice(0, 50).map((f) => ({ feature: f.feature, why: sanitizeText(f.why, 2000), ...(f.verify === true ? { verify: true as const } : {}) })),
  manual: r.manual.slice(0, 100).map((s) => sanitizeText(s, 2000)),
  secretsShown: r.secretsShown === 1 ? 1 : 0,
});

const sanitizeJob = (j: SetupJob): SetupJob => ({
  v: 1,
  id: j.id,
  op: j.op,
  ...(j.fix !== undefined ? { fix: j.fix } : {}),
  ...(j.restorable === true ? { restorable: true as const } : {}),
  state: j.state,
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
  const text = JSON.stringify(sanitizeJob(job));
  try {
    await ctx.fs.writeNew(temp, text, 0o600);
    await ctx.fs.fsyncPath(temp);
    await ctx.fs.rename(temp, path);
  } catch (err) {
    await ctx.fs.unlink(temp).catch(() => {});
    throw err;
  }
};

export const restoreFile = async (ctx: Ctx, path: string, snap: { existed: boolean; text: string }, notes?: string[]): Promise<void> => {
  // [lc125] a config.json edited by hand since the snapshot must not be lost: copy it first
  if (path === join(ctx.configDir, "config.json")) {
    const live = await ctx.fs.fdRead(path, { uid: ctx.uid, max: 1024 * 1024 });
    if (!live.ok && live.why !== "missing") throw new Error(`config.json cannot be read, so no copy of it could be made: move it out of ${ctx.configDir}, then restore again`);
    if (live.ok && !(snap.existed && live.text === snap.text)) {
      const kept = await backupConfig(ctx, live.text);
      if (kept === undefined) throw new Error("the copy of config.json could not be written");
      notes?.push(`the config.json from before this restore is kept as ${kept}`); // warnings: the page shows those
    }
  }
  if (!snap.existed) {
    await ctx.fs.unlink(path).catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    });
    return;
  }
  const temp = `${path}.restore-${randomBytes(4).toString("hex")}`;
  try {
    await ctx.fs.writeNew(temp, snap.text, 0o600);
    await ctx.fs.fsyncPath(temp);
    await ctx.fs.rename(temp, path);
  } catch (err) {
    await ctx.fs.unlink(temp).catch(() => {});
    throw err;
  }
};

const setJobStep = (job: SetupJob, label: string, state: SetupJobStepState, why?: string): void => {
  const lbl = sanitizeText(label, 200);
  let target: SetupJobStep | undefined;
  if (state === "running") target = job.steps.find((s) => s.label === lbl && s.state === "pending");
  else target = job.steps.find((s) => s.label === lbl && (s.state === "running" || s.state === "pending"));
  if (target === undefined) {
    target = { label: lbl, state };
    if (job.steps.length < 200) job.steps.push(target);
  } else {
    target.state = state;
    if (why !== undefined) target.why = sanitizeText(why, 2000);
    else delete target.why;
  }
};

const verifyPollOf = (ctx: Ctx): number | undefined => {
  const v = stateOf(ctx).verifyPollMs;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
};

/** Apply op: plans again, refuses another hash / missing consent with nothing written, then runs the plan. */
const failedApplyJob = async (ctx: Ctx, why: string, exit: number): Promise<{ ok: false; exit: number; why: string; job: SetupJob }> => {
  const job: SetupJob = {
    v: 1, id: randomBytes(8).toString("hex"), op: "apply", state: "failed",
    steps: [{ label: "plan the setup", state: "failed", why: sanitizeText(why, 2000) }],
    startedAt: ctx.now(), endedAt: ctx.now(),
    report: { done: [], warnings: [], failed: [{ feature: "core", why: sanitizeText(why, 2000) }], manual: [], secretsShown: 0 },
  };
  await writeJobFile(ctx, job).catch(() => {});
  return { ok: false, exit, why, job };
};

export async function runWizardApply(ctx: Ctx, req: Extract<SetupRequest, { op: "apply" }>): Promise<{ ok: boolean; exit: number; why?: string; job?: SetupJob }> {
  // 1. plan again with the normal scriptedPrompt (every consent enforced)
  const built = await buildPlanForRequest(ctx, req);
  if (!built.ok) return await failedApplyJob(ctx, built.why, built.exit);
  if (built.plan.hash !== req.hash) return await failedApplyJob(ctx, "Something changed, review again", EXIT.refused);
  // snapshots BEFORE any write
  const configPath = join(ctx.configDir, "config.json");
  const installPath = join(ctx.configDir, "install.json");
  // [r2 design] an apply never restores anything before it plans or writes. An existing
  // rollback.json is kept as the rollback target for this run and marks a restart owed.
  const rbNow = await readRollbackSnap(ctx);
  if (!rbNow.ok) return await failedApplyJob(ctx, rbNow.why, EXIT.refused);
  const rollbackPending = rbNow.snap !== undefined;
  const diskInst = await readInstallText(ctx);
  if (!diskInst.ok) return await failedApplyJob(ctx, diskInst.why, EXIT.refused);
  const cfgSnap: FileSnap = rbNow.snap !== undefined ? rbNow.snap.config : { existed: built.configExisted, text: built.configText };
  const instSnap: FileSnap = rbNow.snap !== undefined ? rbNow.snap.install : { existed: diskInst.existed, text: diskInst.text };
  const prevState = await readState(ctx.fs, installPath);
  const prev: InstallState | undefined = prevState.ok ? prevState.state : undefined;
  // 2. early host-team-start refusal before touching config/install (B4 restart rule)
  if (built.plan.restart) {
    const starts = await hostTeamStarts(ctx);
    if (starts === undefined || starts.length > 0) {
      const why = starts === undefined
        ? "restart refused: the running processes could not be read, so a host team start cannot be ruled out"
        : `restart refused: ${starts.length} host team start(s) are running in the app's own cgroup and the restart would cut them off (${starts.join(", ")})`;
      const job: SetupJob = {
        v: 1, id: randomBytes(8).toString("hex"), op: "apply", state: "failed",
        steps: built.engine.steps.slice(0, 190).map((s) => ({ label: sanitizeText(s.label, 200), state: "pending" as const })),
        startedAt: ctx.now(), endedAt: ctx.now(),
        report: { done: [], warnings: [], failed: [{ feature: "core", why: sanitizeText(why, 2000) }], manual: [], secretsShown: 0 },
      };
      setJobStep(job, "restart the service", "failed", why);
      await writeJobFile(ctx, job).catch(() => {});
      return { ok: false, exit: EXIT.refused, why, job };
    }
  }
  // previous job left state "running": the last run was killed (an interrupted apply);
  // this retry must finish the planned restart even when config.json already has the values
  const prevRunning = await prevJobRunning(ctx);
  // [b3a-r P1-3] save the snapshot before touching config/install; a killed run keeps it.
  // [r2 design] an existing record is kept, never overwritten.
  if (!rollbackPending) {
    try {
      await writeRollbackSnap(ctx, { v: 1, config: cfgSnap, install: instSnap });
    } catch (err) {
      return await failedApplyJob(ctx, `cannot write setup/rollback.json (${(err as Error).message})`, EXIT.refused);
    }
  }
  // the config directory must exist before the one config write (a fresh clone may not
  // have ~/.config/herdr-webui yet; core's dir step normally makes it)
  try {
    await ctx.fs.mkdir(ctx.configDir, 0o700);
    await ctx.fs.chmod(ctx.configDir, 0o700);
  } catch (err) {
    return await failedApplyJob(ctx, `the config directory could not be created: ${(err as Error).message}`, EXIT.refused);
  }
  // 3. job file (running) + progress hook
  const job: SetupJob = {
    v: 1, id: randomBytes(8).toString("hex"), op: "apply", state: "running",
    steps: built.engine.steps.slice(0, 190).map((s) => ({ label: sanitizeText(s.label, 200), state: "pending" as const })),
    startedAt: ctx.now(), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 },
  };
  try { await writeJobFile(ctx, job); } catch (err) { return await failedApplyJob(ctx, `cannot write setup/job.json (${(err as Error).message})`, EXIT.refused); }
  ctx.onStep = async (e) => {
    setJobStep(job, e.label, e.state, e.why);
    await writeJobFile(ctx, job).catch(() => {});
  };
  let report: Report;
  try {
    report = await applyPlan(ctx, built.engine);
  } catch (err) {
    report = { done: [], warnings: [], failed: [{ feature: "core", why: sanitizeText((err as Error).message, 2000) }], manual: [], secretsShown: 0 };
  }
  ctx.onStep = undefined;
  if (built.originRemoved !== undefined) {
    report.warnings.push(`the phone access address ${built.originRemoved} was removed: if this page was opened at that address it stops answering after the restart - open the app at 127.0.0.1 or the ssh tunnel`);
  }
  const finish = async (state: SetupJob["state"], exit: number, why?: string): Promise<{ ok: boolean; exit: number; why?: string; job: SetupJob }> => {
    job.state = state;
    job.endedAt = Math.max(ctx.now(), job.startedAt);
    job.report = sanitizeReport(report);
    await writeJobFile(ctx, job).catch(() => {});
    return { ok: exit === 0, exit, ...(why !== undefined ? { why } : {}), job };
  };
  // core failure during apply: abort (install.json / restart not reached) and restore
  // [b3a-r P1-3c] the pre-run config/install files (a unit installer or enable can fail
  // after the config write); a failed restore keeps rollback.json for the next retry
  const coreFail = report.failed.find((f) => f.feature === "core" && f.verify !== true);
  if (coreFail !== undefined) {
    setJobStep(job, "restore the previous configuration", "running");
    try {
      await restoreFile(ctx, configPath, cfgSnap, report.warnings);
      await restoreFile(ctx, installPath, instSnap);
      report.done.push("the previous config.json and install.json were restored");
      if (!(rollbackPending || prevRunning)) await clearRollback(ctx, report);
      setJobStep(job, "restore the previous configuration", "done");
    } catch (err) {
      const why = `the configuration could not be restored: ${(err as Error).message}`;
      report.warnings.push(why);
      setJobStep(job, "restore the previous configuration", "failed", why);
    }
    return finish("failed", exitFor(report, EXIT.ok), coreFail.why);
  }
  // 4. install.json (record what succeeded + the current fingerprints, tokenFp included)
  if (!ctx.dryRun) {
    try {
      const nowIso = new Date(ctx.now()).toISOString();
      const features: InstallState["features"] = { ...(prev?.features ?? {}) };
      const scoped = req.scope !== undefined;
      for (const id of built.stateUpdate) {
        if (report.failed.some((f) => f.feature === id && f.verify !== true)) continue;
        const f = FEATURES[id];
        if (f === undefined) continue;
        let fp: Record<string, string | null> = (await f.fingerprint(ctx).catch(() => ({}))) as Record<string, string | null>;
        // [b3a-r P2-2] keep the recorded tokenFp when there is one (record the current
        // one only when the record has none); a scoped apply leaves the other core
        // fingerprints alone
        if (id === "core") {
          const stored = (prev?.features.core?.fingerprint ?? {}) as Record<string, string | null>;
          if (typeof stored.tokenFp === "string") fp = { ...fp, tokenFp: stored.tokenFp };
          if (scoped) {
            const next: Record<string, string | null> = { ...stored };
            if (typeof stored.tokenFp === "string") next.tokenFp = stored.tokenFp;
            else if (typeof fp.tokenFp === "string") next.tokenFp = fp.tokenFp;
            fp = next;
          }
        }
        features[id] = { installedAt: prev?.features[id]?.installedAt ?? nowIso, fingerprint: fp };
      }
      // [b3c] turned off features leave install.json; the files, keys, images and sessions stay
      for (const id of built.turnedOff) delete features[id];
      await writeState(ctx.fs, installPath, {
        v: 1,
        installedAt: prev?.installedAt ?? nowIso,
        updatedAt: nowIso,
        repoCommit: prev?.repoCommit ?? null,
        prevCommit: prev?.prevCommit ?? null,
        remoteUrl: prev?.remoteUrl ?? null,
        ...(prev?.remoteUrlSha256 !== undefined ? { remoteUrlSha256: prev.remoteUrlSha256 } : {}),
        features,
      });
      report.done.push("install.json written");
    } catch {
      report.warnings.push("install.json could not be written - the next run will not know what was installed");
    }
  }
  const configChanged = report.done.some((d) => d.startsWith("config.json written"));
  const sysctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  const runRestart = async (): Promise<{ code: number | null }> => {
    await ctx.runner.apply({ argv: [sysctl, "--user", "reset-failed", "herdr-webui"], timeoutMs: 30_000, network: false }).catch(() => undefined);
    return ctx.runner.apply({ argv: [sysctl, "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
  };
  const verifyNow = async (minPollOverride: number | undefined): Promise<Check[]> => {
    const repo = await currentReleaseRepo(ctx).catch(() => ctx.repo);
    const override = minPollOverride ?? verifyPollOf(ctx);
    return verifyService({ ...ctx, repo }, { ...(override !== undefined ? { minPollMs: override } : {}) }).catch((err: Error) => [{ id: "verify.error", ok: false, level: "block" as const, text: `the verification failed to run: ${err.message}` }]);
  };
  const rollbackCommandHint = "the service is still down: run `systemctl --user status herdr-webui` and `journalctl --user -u herdr-webui` to see why";
  const rollback = async (reason: string): Promise<{ ok: boolean; exit: number; why: string; job: SetupJob }> => {
    setJobStep(job, "restore the previous configuration", "running");
    let restoreWhy = "";
    let restoredOk = false;
    try {
      await restoreFile(ctx, configPath, cfgSnap, report.warnings);
      await restoreFile(ctx, installPath, instSnap);
      restoredOk = true;
      report.done.push("the previous config.json and install.json were restored");
      if (!cfgSnap.existed) report.done.push("config.json was removed (it did not exist before)");
      if (!instSnap.existed) report.done.push("install.json was removed (it did not exist before)");
      report.done.push("the installed extensions and images stay (not rolled back)");
    } catch (err) {
      restoreWhy = `the rollback files could not be restored: ${(err as Error).message}`;
      report.warnings.push(restoreWhy);
    }
    if (restoredOk) setJobStep(job, "restore the previous configuration", "done");
    else setJobStep(job, "restore the previous configuration", "failed", restoreWhy);
    // [b3a-r P1-4] use the normal poll and check the second restart's exit code;
    // rolled_back only when both files are back and the old config verifies
    const rr = await runRestart().catch(() => undefined);
    const restartFailed = rr === undefined || rr.code !== 0 ? `the rollback restart failed (exit ${rr?.code ?? "no answer"})` : undefined;
    const after = await verifyNow(undefined);
    const badAfter = after.filter((c) => !c.ok && c.level === "block" && c.id !== "verify.token");
    if (restoredOk && restartFailed === undefined && badAfter.length === 0) {
      const why = `the service did not come up after the restart: ${reason}; the previous config.json and install.json were restored`;
      report.failed.push({ feature: "core", why: sanitizeText(why, 2000), verify: true });
      report.done.push("the service is back on the previous configuration");
      await clearRollback(ctx, report);
      return finish("rolled_back", exitFor(report, EXIT.ok), why) as Promise<{ ok: boolean; exit: number; why: string; job: SetupJob }>;
    }
    const extra: string[] = [];
    if (restoreWhy !== "") extra.push(restoreWhy);
    if (restartFailed !== undefined) extra.push(restartFailed);
    if (badAfter.length > 0) extra.push(`the previous configuration did not verify: ${badAfter.map((c) => c.text).join("; ")}`);
    const why = `the service is still down after the rollback: ${reason}${extra.length > 0 ? `; ${extra.join("; ")}` : ""}; ${rollbackCommandHint}`;
    report.failed.push({ feature: "core", why: sanitizeText(why, 2000), verify: true });
    return finish("failed", exitFor(report, EXIT.ok), why) as Promise<{ ok: boolean; exit: number; why: string; job: SetupJob }>;
  };
  // 5. restart only if config.json changed (or a killed run's retry finishes the restart) + re-check host team starts
  if (configChanged || prevRunning || rollbackPending) {
    const starts = await hostTeamStarts(ctx);
    if (starts === undefined || starts.length > 0) {
      const why = starts === undefined
        ? "restart refused: the running processes could not be read, so a host team start cannot be ruled out; the previous configuration was restored"
        : `restart refused: ${starts.length} host team start(s) are running in the app's own cgroup and the restart would cut them off (${starts.join(", ")}); the previous configuration was restored`;
      if (configChanged) {
        try {
          await restoreFile(ctx, configPath, cfgSnap, report.warnings);
          await restoreFile(ctx, installPath, instSnap);
          report.done.push("the previous config.json and install.json were restored");
          if (!(rollbackPending || prevRunning)) await clearRollback(ctx, report);
        } catch (err) {
          report.warnings.push(`the configuration could not be restored: ${(err as Error).message}`);
        }
      }
      report.failed.push({ feature: "core", why: sanitizeText(why, 2000) });
      setJobStep(job, "restart the service", "failed", why);
      return finish("failed", EXIT.refused, why) as Promise<{ ok: boolean; exit: number; why: string; job: SetupJob }>;
    }
    setJobStep(job, "restart the service", "running");
    const r = await runRestart();
    if (r.code !== 0) {
      setJobStep(job, "restart the service", "failed", `the restart failed (exit ${r.code})`);
      return rollback(`the restart failed (exit ${r.code})`);
    }
    setJobStep(job, "restart the service", "done");
    report.done.push("the service restarted");
  }
  // 6. verify -> result (a failed block after a restart rolls config.json + install.json back)
  setJobStep(job, "verify the service", "running");
  const checks = await verifyNow(undefined);
  let verifyBad = false;
  for (const c of checks) {
    if (c.ok) report.done.push(c.text);
    else if (c.level === "block" && c.id !== "verify.token") {
      verifyBad = true;
      report.failed.push({ feature: "core", why: sanitizeText(c.text, 2000), verify: true });
    } else report.warnings.push(c.text);
  }
  const badText = checks.filter((c) => !c.ok && c.level === "block" && c.id !== "verify.token").map((c) => c.text).join("; ");
  if (verifyBad) {
    setJobStep(job, "verify the service", "failed", badText);
    if (configChanged || prevRunning || rollbackPending) return rollback(badText || "verification failed");
    await clearRollback(ctx, report);
    return finish("failed", exitFor(report, EXIT.ok), badText) as Promise<{ ok: boolean; exit: number; why: string; job: SetupJob }>;
  }
  setJobStep(job, "verify the service", "done");
  // [r2 design] a good verify removes the rollback record, also when an add-on later fails
  await clearRollback(ctx, report);
  // [b3a-r P2-6] surface every non-ok check of the applied features' own verify
  if (!ctx.dryRun) {
    for (const id of built.stateUpdate) {
      if (report.failed.some((f) => f.feature === id && f.verify !== true)) continue;
      const f = FEATURES[id];
      if (f === undefined || typeof f.verify !== "function") continue;
      try {
        for (const c of await f.verify(ctx)) if (!c.ok) report.warnings.push(sanitizeText(c.text, 2000));
      } catch (err) {
        report.warnings.push(sanitizeText(`the ${id} verification failed to run: ${(err as Error).message}`, 2000));
      }
    }
  }
  const exit = report.failed.length > 0 ? exitFor(report, EXIT.ok) : EXIT.ok;
  return finish(exit === 0 ? "done" : "failed", exit) as Promise<{ ok: boolean; exit: number; why?: string; job: SetupJob }>;
}

/** CLI entry for wizard-check / wizard-plan / wizard-apply (reads --request, prints one JSON line). */
export async function runWizard(ctx: Ctx): Promise<number> {
  const cmd = ctx.flags.command;
  if (cmd !== "wizard-check" && cmd !== "wizard-plan" && cmd !== "wizard-apply" && cmd !== "wizard-fix") { ctx.io.err(`internal: not a wizard command (${cmd})`); return EXIT.usage; }
  const path = ctx.flags.request;
  if (path === undefined) { ctx.io.err("refused: wizard command needs --request <file>"); return EXIT.usage; }
  const rr = await readWizardRequest(ctx, path);
  if (!rr.ok) { ctx.io.err(`refused: ${rr.why}`); return EXIT.refused; }
  const req = rr.req;
  if (cmd === "wizard-check") {
    if (req.op !== "check") { ctx.io.err(`refused: wizard-check needs op "check" (request has "${req.op}")`); return EXIT.usage; }
    const r = await runWizardCheck(ctx, req);
    if (!r.ok) { ctx.io.err(`refused: ${r.why}`); return r.exit; }
    ctx.io.out(JSON.stringify(r.answer));
    return EXIT.ok;
  }
  if (cmd === "wizard-plan") {
    if (req.op !== "plan") { ctx.io.err(`refused: wizard-plan needs op "plan" (request has "${req.op}")`); return EXIT.usage; }
    const r = await runWizardPlan(ctx, req);
    if (!r.ok) { ctx.io.err(`refused: ${r.why}`); return r.exit; }
    ctx.io.out(JSON.stringify({ t: "setup.plan", plan: r.plan }));
    return EXIT.ok;
  }
  if (cmd === "wizard-fix") {
    if (req.op !== "fix") { ctx.io.err(`refused: wizard-fix needs op "fix" (request has "${req.op}")`); return EXIT.usage; }
    const r = await runWizardFix(ctx, req);
    if (r.job !== undefined) ctx.io.out(JSON.stringify({ t: "setup.job", job: r.job }));
    if (!r.ok && r.why !== undefined) ctx.io.err(`refused: ${r.why}`);
    return r.exit;
  }
  if (cmd === "wizard-apply" && req.op !== "apply") { ctx.io.err(`refused: wizard-apply needs op "apply" (request has "${req.op}")`); return EXIT.usage; }
  const r = await runWizardApply(ctx, req as Extract<SetupRequest, { op: "apply" }>);
  if (r.job !== undefined) ctx.io.out(JSON.stringify({ t: "setup.job", job: r.job }));
  if (!r.ok && r.why !== undefined) ctx.io.err(`refused: ${r.why}`);
  return r.exit;
}


export { runWizardFix };
