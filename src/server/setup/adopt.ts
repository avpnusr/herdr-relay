// [lc41] T7: adopt a hand-made install. Detection is lstat-marker based (the unit's
// generated header, the .herdr-webui-installed marker files, the ideas wrapper's marker
// line, container-assets/bridge/node_modules, and config keys); the RISKY features
// (claude, containers, ollama) are inferred ONLY from config keys, never from
// artifacts alone, and are asked per feature with the risk text (--yes needs the
// token). Fingerprints are stored as null (= reinstall once on the next update).
// A corrupt install.json refuses unless --force (a backup COPY first, 0600); an
// unowned dir with no marker is reported, never adopted; --dry-run prints what would
// be written. The state is NEVER consent: the update re-checks everything anyway.
import { join } from "node:path";
import { readState, writeState, type InstallState } from "./state.ts";
import { clearRollback } from "./wizard.ts";
import { FEATURES } from "./features.ts";
import { CLAUDE_RISK } from "./features/claude.ts";
import { CONTAINERS_RISK } from "./features/containers.ts";
import { OLLAMA_RISK } from "./features/ollama.ts";
import type { Ctx, FeatureId, Fingerprint } from "./types.ts";
import type { Report } from "./report.ts";
import { emptyReport } from "./orchestrator.ts";
import { readReleaseInfo } from "./release.ts";
import { installedUnitRepo } from "./unitpath.ts";

const RISKS: Partial<Record<FeatureId, string>> = { claude: CLAUDE_RISK, containers: CONTAINERS_RISK, ollama: OLLAMA_RISK };

export async function runAdopt(ctx: Ctx): Promise<Report> {
  const report = emptyReport();
  const statePath = join(ctx.configDir, "install.json");
  const existing = await readState(ctx.fs, statePath);
  if (!existing.ok) {
    if (!ctx.flags.force) {
      report.warnings.push(`install.json is corrupt (${existing.reason}) - run with --force to replace it after a backup`);
      return report;
    }
    // --force: a backup COPY first (0600), then replace
    try {
      const raw = await ctx.fs.fdRead(statePath, { uid: ctx.uid, max: 1024 * 1024 });
      if (raw.ok) await ctx.fs.writeNew(`${statePath}.adopt-backup-${Date.now().toString(36)}`, raw.text, 0o600);
      report.warnings.push("the corrupt install.json was backed up and will be replaced");
    } catch {
      report.warnings.push("the corrupt install.json could not be backed up (unreadable) - it will be replaced");
    }
  } else if (existing.state !== undefined) {
    report.warnings.push("an install.json already exists - adopt only fills the MISSING features (remove it first if you want a clean slate)");
  }

  // the markers
  const markers = {
    unit: false,
    quota: false,
    ideas: false,
    bridge: false,
  };
  // the unit's generated header
  try {
    const unit = await ctx.fs.readFile(join(ctx.home, ".config", "systemd", "user", "herdr-webui.service"));
    markers.unit = unit.includes("herdr-webui") && unit.includes("%h/.config/herdr-webui/config.json");
  } catch { /* no unit */ }
  const markerFile = async (p: string): Promise<boolean> => ctx.fs.lstat(p).then((st) => st.isFile(), () => false);
  markers.quota = await markerFile(join(ctx.home, ".pi", "agent", "extensions", "quota-guard", ".herdr-webui-installed"));
  try {
    const wrapper = await ctx.fs.readFile(join(ctx.home, ".local", "bin", "herdr-ideas"));
    markers.ideas = wrapper.includes("# herdr-webui ideas wrapper");
  } catch { /* not installed */ }
  markers.bridge = await ctx.fs.lstat(join(ctx.home, ".local", "share", "herdr-webui", "container-assets", "bridge", "node_modules")).then((st) => st.isDirectory(), () => false);

  // the config keys
  let cfg: Record<string, unknown> = {};
  try {
    cfg = JSON.parse(await ctx.fs.readFile(join(ctx.configDir, "config.json"))) as Record<string, unknown>;
  } catch { /* no config */ }

  const found: FeatureId[] = [];
  if (markers.unit) found.push("core"); else report.warnings.push("the systemd unit has no generated header: core is NOT adopted (run deploy/install.sh first)");
  if (Array.isArray(cfg.allowedOrigins) && (cfg.allowedOrigins as unknown[]).length > 0) found.push("origin");
  if (markers.quota) found.push("quota");
  if (markers.ideas) found.push("ideas");
  // [review 9] team: the config key + the DEPLOYED_FROM artifact (the deploy dir must
  // really exist, never the config key alone)
  if (typeof cfg.teamSetupDir === "string") {
    const dep = await ctx.fs.lstat(join(cfg.teamSetupDir, "DEPLOYED_FROM")).then((st) => st.isFile(), () => false);
    if (dep) found.push("team");
    else report.warnings.push("team: teamSetupDir is set but DEPLOYED_FROM is missing - run scripts/deploy-team-setup.sh (the update will)");
  }
  // the risky ones: config keys ONLY
  const risky: Array<[FeatureId, unknown]> = [
    ["claude", cfg.claudeCredentialsFile],
    ["ollama", cfg.ollamaKeyFile],
    ["containers", (cfg.containers as Record<string, unknown> | undefined)?.enabled],
  ];
  const detected: FeatureId[] = [];
  // [review 9] under --yes a held token IS the adoption consent (the same mapping the
  // install uses); ollama's EXISTING key file needs NO token - a plain adopt when the
  // file passes the checks (regular, ours, 0600)
  const yes = ctx.flags.yes === true;
  if (yes) {
    if (ctx.consent.has("claude")) ctx.answers["adopt.claude"] = true;
    if (ctx.consent.has("containers")) ctx.answers["adopt.containers"] = true;
    if (typeof cfg.ollamaKeyFile === "string") {
      const st = await ctx.fs.lstat(cfg.ollamaKeyFile).catch(() => undefined);
      if (st !== undefined && st.isFile() && !st.isSymbolicLink() && st.uid === ctx.uid && (st.mode & 0o777) === 0o600) ctx.answers["adopt.ollama"] = true;
    }
  }
  for (const [id, key] of risky) {
    if (key === undefined || key === false) continue;
    // ask per feature with the risk text (--yes needs the token; the risky answer)
    const want = await ctx.prompt.ask({ id: `adopt.${id}`, text: `adopt the ${id} feature (it is enabled in the config)?`, risk: RISKS[id], kind: "confirm", default: false, // [secrev m10] ollama from config keys copies NOTHING: a PLAIN confirm, never the
    // ollama-create token (that token is only for create-from-pi)
    ...(id === "claude" ? { consent: "claude" } : id === "containers" ? { consent: "containers" } : {}), validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n") });
    if (want === true) {
      detected.push(id);
      // [reviewer M5] the bridge warning only for an ADOPTED containers feature, with
      // the TRUE remedy (reapply runs build.sh + the label probe only - never bridge.sh)
      if (id === "containers" && !markers.bridge) report.warnings.push("containers: adopted from the config but the bridge package tree is missing - run deploy/containers/bridge.sh (or install --features containers) to build it");
    } else {
      report.warnings.push(`${id}: detected in the config but NOT adopted (answer y to adopt it)`);
    }
  }
  found.push(...detected);

  // a marker-less tree is never adopted
  if (found.length === 0) {
    report.warnings.push("nothing to adopt: no marker, no config key (an install that is not ours is never adopted)");
    return report;
  }

  // the state: each fingerprint piece null = reinstall once on the next update
  const now = new Date(ctx.now()).toISOString();
  const features: InstallState["features"] = {};
  for (const id of found) {
    const f = FEATURES[id as FeatureId];
    const current = f !== undefined ? await f.fingerprint(ctx).catch(() => ({})) : {};
    const fingerprint: Fingerprint = {};
    for (const piece of Object.keys(current)) fingerprint[piece] = null;
    features[id] = { installedAt: now, fingerprint }; // every piece null-stored: diffFingerprint reports null-stored -> re-run once
  }
  const prev = existing.ok ? existing.state : undefined;
  // [lc109 wire] follow the unit's real path: a release install records the commit of
  // the release the unit runs (null for a tarball release).
  const unitRepo = await installedUnitRepo(ctx);
  const unitRelease = unitRepo !== undefined ? await readReleaseInfo(ctx.fs, unitRepo) : undefined;
  const state: InstallState = {
    v: 1,
    installedAt: prev?.installedAt ?? now,
    updatedAt: now,
    repoCommit: prev?.repoCommit !== undefined && prev?.repoCommit !== null ? prev.repoCommit : (unitRelease?.commit ?? null),
    prevCommit: prev?.prevCommit ?? null,
    remoteUrl: prev?.remoteUrl ?? null,
    features: { ...(prev?.features ?? {}), ...features },
  };
  if (ctx.dryRun) {
    report.done.push(`dry run: install.json would be written with ${found.join(", ")}`);
    return report;
  }
  await writeState(ctx.fs, statePath, state);
  await clearRollback(ctx, report);
  report.done.push(`install.json written: ${found.join(", ")} (fingerprints null - the next update reinstalls each piece once)`);
  return report;
}
void (0 as unknown as typeof FEATURES);
