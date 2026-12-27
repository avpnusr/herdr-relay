// [lc41] T7: the read-only status report. Version, per feature installed|stale|missing
// artifact|not installed|staged, the unit's node path, the extensions' node, the claude
// risk line, and the manual items split into detectable (checked) and always-printed.
import { join, resolve } from "node:path";
import { FEATURES } from "./features.ts";
import { readState } from "./state.ts";
import { CLAUDE_RISK } from "./features/claude.ts";
import { hashFiles, diffFingerprint } from "./fingerprint.ts";
import type { Check, Ctx } from "./types.ts";
import type { Report } from "./report.ts";
import { emptyReport } from "./orchestrator.ts";
import { readReleaseInfo, releaseLayout } from "./release.ts";
import { installedUnitRepo, unitPathsOf } from "./unitpath.ts";

export async function runStatus(ctx: Ctx): Promise<Report> {
  const report = emptyReport();
  const stateR = await readState(ctx.fs, join(ctx.configDir, "install.json"));
  if (!stateR.ok) {
    report.warnings.push(`install.json is corrupt (${stateR.reason}) - fix or remove it, or run \`adopt --force\``);
    return report;
  }
  const state = stateR.state;
  // the version: [lc109 wire] the unit's real path wins (a deployed release's
  // release.json commit; a tarball release has no commit); else the checkout record/git.
  const unitRepo = await installedUnitRepo(ctx);
  const unitInfo = unitRepo !== undefined ? await readReleaseInfo(ctx.fs, unitRepo) : undefined;
  let version: string | null = state?.repoCommit ?? null;
  if (unitInfo !== undefined) {
    version = unitInfo.commit;
  } else if (version === null && ctx.bins.git !== undefined) {
    const sha = await ctx.runner.probe({ argv: [ctx.bins.git, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", unitRepo ?? ctx.repo, "rev-parse", "--short", "HEAD"], timeoutMs: 10_000 }).catch(() => undefined);
    if (sha !== undefined && sha.code === 0 && /^[0-9a-f]{7,40}$/.test(sha.stdout.trim())) version = sha.stdout.trim();
  }
  report.done.push(`version: ${version ?? "unknown (not a git checkout)"}${state?.updatedAt ? ` (updated ${state.updatedAt})` : ""}${version !== null && state?.repoCommit == null ? " (a git checkout, no install record)" : ""}`);
  // a STAGED build: dist/web.next exists (a legacy --no-restart update left it)
  const staged = await ctx.fs.lstat(join(ctx.repo, "dist", "web.next")).then(() => true, () => false);
  if (staged) report.warnings.push("a staged build is waiting in dist/web.next - it goes live at the next restart (or re-run the update)");
  // [lc109 wire] a release is deployed (app/current) but the unit still points elsewhere:
  // the old server keeps running, the next restart takes the checked release.
  const layout = releaseLayout(ctx);
  const currentInfo = await readReleaseInfo(ctx.fs, layout.currentLink);
  if (currentInfo !== undefined && unitRepo !== undefined && resolve(unitRepo) !== resolve(layout.currentLink)) {
    report.warnings.push("a release is deployed and waiting: restart pending - the unit still points at the old path (run deploy/install.sh or the update, then restart)");
  } else if (currentInfo !== undefined && unitRepo !== undefined) {
    // [lc109 wire r2 #3] the unit already points at app/current, but the running process
    // (MainPID /proc/<pid>/cwd) may still be in another release (a restart is pending)
    const sys = ctx.bins.systemctl ?? "systemctl";
    const show = await ctx.runner.probe({ argv: [sys, "--user", "show", "-p", "MainPID", "herdr-webui"], timeoutMs: 10_000 }).catch(() => undefined);
    if (show !== undefined && show.code === 0) {
      const m = /^MainPID=(\d+)/m.exec(show.stdout) ?? /^(\d+)\s*$/m.exec(show.stdout.trim());
      const pid = m?.[1];
      if (pid !== undefined && pid !== "0") {
        let cwdRaw = await ctx.fs.readlink?.(`/proc/${pid}/cwd`).catch(() => undefined);
        if (cwdRaw === undefined) cwdRaw = await ctx.fs.realpath(`/proc/${pid}/cwd`).catch(() => undefined);
        if (cwdRaw !== undefined) {
          const clean = cwdRaw.replace(/ \(deleted\)$/, "");
          const cwdRes = await ctx.fs.realpath(clean).catch(() => clean);
          const curRes = await ctx.fs.realpath(layout.currentLink).catch(() => resolve(layout.currentLink));
          // [lc109 wire r3 A] any other folder (another release or the checkout) means
          // the process has not been restarted onto the current release; print the folder.
          if (cwdRes !== curRes) {
            report.warnings.push(`a release is deployed and waiting: restart pending - the running process (pid ${pid}) is in ${cwdRes} (not the current release ${curRes}; restart the service)`);
          }
        }
      }
    }
  }
  // [live check B1 + run 2 B11] a HAND-MADE install (no install.json): the unit file +
  // its activity are the truth (the same detection as adopt) and WIN over the feature
  // loop's "not installed" lines - the detection runs first and reconciles the loop
  let handMade = false;
  if (state === undefined) {
    const unit = await ctx.fs.readFile(join(ctx.home, ".config", "systemd", "user", "herdr-webui.service")).catch(() => undefined);
    if (unit !== undefined && unit.includes("herdr-webui") && unit.includes("%h/.config/herdr-webui/config.json")) {
      handMade = true;
      const act = await ctx.runner.probe({ argv: [ctx.bins.systemctl ?? "systemctl", "--user", "is-active", "herdr-webui"], timeoutMs: 10_000 }).catch(() => undefined);
      const active = act !== undefined && act.code === 0 && /^active/.test(act.stdout.trim());
      report.done.push(`the web UI as a user service: installed${active ? " and active" : ""} (hand-made, no install record)`);
      report.manual.push("adopt this install: setup.sh adopt (records the installed features so update/status track them)");
    }
  }
  // per feature
  for (const id of Object.keys(FEATURES) as Array<keyof typeof FEATURES>) {
    const f = FEATURES[id];
    if (f === undefined) continue;
    const rec = state?.features[id];
    if (rec === undefined) {
      // [live check run 2 B11] the hand-made detection WINS: no contradictory line
      if (handMade && id === "core") continue;
      report.done.push(`${f.title}: not installed`);
      continue;
    }
    const detected = await f.detect(ctx);
    if (!detected.present) {
      report.warnings.push(`${f.title}: missing artifact (the install says it is there, the marker is not) - re-run the installer (the update will)`);
      continue;
    }
    // stale: the fingerprint differs, or a stored piece is null (adopted)
    const current = await f.fingerprint(ctx).catch(() => undefined);
    if (current === undefined) {
      report.warnings.push(`${f.title}: the fingerprint could not be computed (a source is missing) - run the update to reinstall it`);
      continue;
    }
    let diff = diffFingerprint(rec.fingerprint, current);
    // [lc109 wire r2 #4] when the unit runs a valid release, the release build already
    // determines the unit/lockfile pieces: ignore them for core (no false stale)
    if (id === "core" && unitInfo !== undefined) diff = diff.filter((d) => d.piece !== "unit" && d.piece !== "lockfile");
    if (diff.some((d) => d.why === "null-stored")) {
      report.warnings.push(`${f.title}: adopted (no fingerprint recorded) - the next update reinstalls it once`);
    } else if (diff.length > 0) {
      report.warnings.push(`${f.title}: stale (${diff.map((d) => `${d.piece} ${d.why}`).join(", ")}) - run the update`);
    } else {
      report.done.push(`${f.title}: installed and up to date`);
    }
    // [wizard bug 7] the signing public key is printed while containers is installed
    // (the wizard cannot know whether it is registered yet); the private key never is
    if (id === "containers") {
      const pub = await ctx.fs.readFile(join(ctx.configDir, "container-keys", "container-signing.pub")).catch(() => undefined);
      if (pub !== undefined) {
        const line = pub.split("\n").map((l) => l.trim()).find((l) => l.startsWith("ssh-")) ?? "";
        if (line !== "") report.manual.push(`register the signing public key at your Git host (a signing key, and a deploy key read-only where no push is needed): ${line.split(" ").slice(0, 2).join(" ")}`);
      }
    }
  }
  // the unit's node path ([live check B2a] ExecStart is QUOTED: strip the quote)
  try {
    const unit = await ctx.fs.readFile(join(ctx.home, ".config", "systemd", "user", "herdr-webui.service"));
    const nodePath = unitPathsOf(unit, ctx.home).node;
    if (nodePath !== undefined) {
      const nodeOk = await ctx.fs.lstat(nodePath).then(() => true, () => false);
      if (!nodeOk) report.warnings.push(`the node path baked into the unit (${nodePath}) no longer exists - re-run deploy/install.sh (the update does)`);
    }
  } catch { /* no unit yet */ }
  // the extensions were installed with a different node (the wrapper bakes the path)
  try {
    const wrapper = await ctx.fs.readFile(join(ctx.home, ".local", "bin", "herdr-ideas"));
    const m1 = /exec '([^']+)'/.exec(wrapper);
    // [live check B2b] compare REALPATHS: a symlinked node dir (version managers) is
    // the SAME node - only a really different binary warns
    if (m1 !== null) {
      const bakedReal = await ctx.fs.realpath(m1[1]!).catch(() => m1[1]!);
      const runningReal = await ctx.fs.realpath(process.execPath).catch(() => process.execPath);
      if (bakedReal !== runningReal) {
        report.warnings.push(`the installed commands use a different node (${m1[1]}) than the running one (${process.execPath}) - an update reinstalls them`);
      }
    }
  } catch { /* not installed */ }
  // the claude risk line when enabled
  try {
    const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
    const cfg = JSON.parse(raw) as { claudeCredentialsFile?: unknown };
    if (typeof cfg.claudeCredentialsFile === "string") report.warnings.push(`claude usage meter enabled: ${CLAUDE_RISK}`);
  } catch { /* no config */ }
  // manual items - detectable
  const tokSt = await ctx.fs.lstat(join(ctx.configDir, "container-claude-token")).catch(() => undefined);
  report.done.push(tokSt !== undefined ? `Claude token for containers: present (mode ${(tokSt.mode & 0o777).toString(8)})` : "Claude token for containers: NOT set (claude setup-token into ~/.config/herdr-webui/container-claude-token, mode 0600)");
  const linger = await ctx.runner.probe({ argv: [ctx.bins.loginctl ?? "loginctl", "show-user", ctx.env.USER ?? "", "-p", "Linger"], timeoutMs: 10_000 }).catch(() => undefined);
  const lingerOn = linger !== undefined && /Linger=yes/i.test(linger.stdout);
  report.done.push(lingerOn ? "linger: enabled" : "linger: not enabled (the service stops at logout)");
  const signing = await ctx.fs.lstat(join(ctx.home, ".local", "share", "herdr-webui", "signing-agent")).then(() => true, () => false);
  report.done.push(signing ? "the signing key and agent unit: present" : "the signing key and agent unit: NOT set up");
  try {
    const raw = await ctx.fs.readFile(join(ctx.configDir, "config.json"));
    const cfg = JSON.parse(raw) as { containers?: { roots?: unknown } };
    const roots = Array.isArray(cfg.containers?.roots) ? (cfg.containers!.roots as string[]) : [];
    for (const r of roots) {
      const ok = await ctx.fs.lstat(r).then(() => true, () => false);
      report.done.push(ok ? `project root ${r}: exists` : `project root ${r}: does not exist yet (create it or remove it from the config)`);
    }
  } catch { /* no config */ }
  // manual items - always printed
  if (!report.manual.some((m) => m.startsWith("register the signing public key"))) report.manual.push("register the signing public key at your Git host (read-only deploy keys only)"); // [live check run 2 B11] once
  report.manual.push("for phone access: put a TLS reverse proxy in front of the app (same host) with a certificate for your origin");
  report.manual.push("after a quota/ideas update: restart the running pi sessions so they load the new code");
  report.manual.push("update: deploy/setup.sh update - it pulls, rebuilds and reinstalls what changed; rollback: deploy/setup.sh back");
  return report;
}
void (0 as unknown as Check);
void (0 as unknown as typeof hashFiles);
