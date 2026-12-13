// [lc41] T7: the update command, steps 4-11 of the spec (the door did 1-3: lock, pull,
// exec). In the NEW process: npm ci --ignore-scripts; clear dist/web.next + the build
// with --emptyOutDir; validate the CURRENT config with the NEW build's code BEFORE any
// install step (a rejected key names the key, dist/web and the service untouched);
// per selected feature diffFingerprint -> ONLY changed pieces re-run with the printed
// reason; the copied-extension diff list printed before re-copying; bash
// deploy/install.sh; swapDist (keepPrev: dist/web.prev kept) right before the restart
// and NOT with --no-restart (status then says staged); the restart question default
// yes AFTER printing which processes in the app's own cgroup are host team starts;
// verifyService + the installed features' own verify hooks; writeState LAST. On a
// failure: the rollback commands - a core failure DURING the apply exits 1, a failed
// verification or a non-core failure exits 3.
import { join } from "node:path";
import { readState, writeState, type InstallState } from "./state.ts";
import { FEATURES, orderFor } from "./features.ts";
import { diffFingerprint } from "./fingerprint.ts";
import { applyConfig } from "./configmerge.ts";
import { runPreflight } from "./preflight.ts";
import { swapDist, clearStaging } from "./orchestrator.ts";
import { verifyService, assetRefsOf } from "./verify.ts";
import { exitFor } from "./report.ts";
import type { Ctx, FeatureId, Step } from "./types.ts";
import type { Report } from "./report.ts";
import { emptyReport } from "./orchestrator.ts";
import { TIMEOUTS } from "./runner.ts";

const GIT_ARGS = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** The processes in the app's own cgroup that are HOST TEAM STARTS (bounded;
 *  unreadable = the generic warning). */
export async function hostTeamStarts(ctx: Ctx): Promise<string[] | undefined> {
  const systemctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  try {
    const show = await ctx.runner.probe({ argv: [systemctl, "--user", "show", "-p", "ControlGroup", "herdr-webui"], timeoutMs: 10_000 });
    const cg = /^ControlGroup=(.*)$/m.exec(show.stdout)?.[1]?.trim();
    if (cg === undefined || cg === "") return undefined;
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


/** [secrev r5] The URL for a REPORT line: control characters stripped and the userinfo
 *  dropped up to the LAST @ of the authority (the door's redaction) - a URL with
 *  credentials is never printed. */
export function redactUrl(u: string): string {
  const clean = u.replace(/[\x00-\x1f\x7f]/g, "");
  const m = /^([a-z][a-z0-9+.-]*:\/\/)?([^/?]*)([\s\S]*)$/i.exec(clean);
  const auth = m?.[2] ?? "";
  const at = auth.lastIndexOf("@");
  if (at < 0) return clean;
  return `${m?.[1] ?? ""}***@${auth.slice(at + 1)}${m?.[3] ?? ""}`;
}

/** [secrev P1/p3] The CURRENT sha256 of remote.origin.url, read the way the DOOR reads
 *  it: the hardened git flags, GIT_CONFIG_GLOBAL/SYSTEM pointed at /dev/null, and the
 *  value stripped of TRAILING NEWLINES only (the door's $(...) semantics - stdout.trim()
 *  would also strip edge spaces and hash different bytes than the door).
 *  [secrev r4] the probe env carries ONLY the two git-config pins: the runner merges it
 *  OVER the trusted buildEnv - spreading ctx.env here would re-import the user's PATH. */
export async function remoteUrlSha256Now(ctx: Ctx, gitBin: string): Promise<{ sha: string; raw: string } | undefined> {
  try {
    const url = await ctx.runner.probe({ argv: [gitBin, ...GIT_ARGS, "-C", ctx.repo, "config", "--get", "remote.origin.url"], timeoutMs: 10_000, env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    if (url.code !== 0) return undefined;
    const raw = url.stdout.replace(/\n+$/, "");
    if (raw === "") return undefined;
    const { createHash } = await import("node:crypto");
    return { sha: createHash("sha256").update(raw).digest("hex"), raw };
  } catch {
    return undefined;
  }
}

/** [secrev P1/r2/r3] The pin rule, shared by install and update: the pin is written ONLY
 *  when none exists yet (a LEGACY raw remoteUrl counts as a pin - hashed with the same
 *  bytes rule), or right after a door-verified pull (--pulled: the door compared the URL
 *  to the pin), or with the explicit --repin-remote. A CHANGED url never silently
 *  re-pins: the old pin is kept and a loud line tells the user to check and re-pin.
 *  When the probe yields NO url at all the PREVIOUS pin is kept (r3: removing and
 *  re-adding the URL must not turn the next run into a 'first pin'). */
export async function applyRemotePin(
  ctx: Ctx,
  gitBin: string | undefined,
  o: { stored: string | null | undefined; legacyRawUrl?: string | null; repin: boolean; doorVerified: boolean },
): Promise<{ pin: string | undefined; lines: string[] }> {
  if (gitBin === undefined) return { pin: undefined, lines: [] };
  const { createHash } = await import("node:crypto");
  const legacy = typeof o.legacyRawUrl === "string" && o.legacyRawUrl !== "" ? createHash("sha256").update(o.legacyRawUrl).digest("hex") : null;
  const stored = o.stored ?? legacy; // [r2] the legacy raw pin counts
  const now = await remoteUrlSha256Now(ctx, gitBin);
  if (now === undefined) return { pin: stored ?? undefined, lines: [] }; // [r3] no url now: KEEP the pin
  if (stored === null || stored === undefined) return { pin: now.sha, lines: [] }; // (a) no pin yet
  if (o.repin) return { pin: now.sha, lines: [`the remote pin was RE-PINNED to the current remote.origin.url (${redactUrl(now.raw)}) (--repin-remote)`] }; // [r5] the REDACTED url is shown
  if (o.doorVerified) return { pin: now.sha, lines: [] }; // (b) the door verified url == pin before the pull
  if (stored !== now.sha) return { pin: stored, lines: ["remote.origin.url changed since it was pinned: NOT re-pinned (check the URL, then re-pin with: setup.sh update --no-pull --repin-remote)"] };
  return { pin: stored, lines: [] };
}

/** [live check run 2] The rollback commands printed on any failure - only the steps
 *  that ACTUALLY happened: before the swap nothing was swapped or restarted (the
 *  staged dist/web.next is simply removed); after the swap the swap-back + restart. */
const rollbackText = (prev: string | undefined, repo: string, swapped: boolean): string[] => {
  const back = prev !== undefined && prev !== "none" ? [`git -C ${repo} checkout ${prev}`] : [];
  return [
    ...back,
    `cd ${repo} && npm ci --ignore-scripts && npm run build -- --outDir ../dist/web --emptyOutDir`,
    ...(swapped
      ? ["swap dist/web.prev back into dist/web (`mv dist/web dist/web.bad && mv dist/web.prev dist/web`)", "systemctl --user restart herdr-webui"]
      : ["remove the staged dist/web.next (nothing was swapped - the live dist/web is untouched)"]),
  ];
};

export async function runUpdate(ctx: Ctx): Promise<Report> {
  const report = emptyReport();
  // the preflight blocks (an update runs as the door's child on a real host)
  const checks = await runPreflight(ctx, { platform: process.platform, euid: process.geteuid?.() ?? ctx.uid });
  const blocking = checks.filter((c) => !c.ok && c.level === "block");
  if (blocking.length > 0) {
    for (const c of blocking) ctx.io.err(`refused: ${c.text}`);
    report.failed.push({ feature: "core", why: "the pre-flight refused" });
    return report;
  }
  // the state: corrupt refuses with the adopt --force hint; missing = nothing to update
  const statePath = join(ctx.configDir, "install.json");
  const stateR = await readState(ctx.fs, statePath);
  if (!stateR.ok) {
    report.warnings.push(`install.json is corrupt (${stateR.reason}) - fix or remove it, or run \`adopt --force\``);
    report.failed.push({ feature: "core", why: "the install state is corrupt" });
    return report;
  }
  const state = stateR.state;
  if (state === undefined) {
    report.warnings.push("no install.json: nothing to update - run `install` first (or `adopt` for a hand-made install)");
    report.failed.push({ feature: "core", why: "not installed" });
    return report;
  }
  const prev = ctx.flags.prevCommit ?? state.repoCommit ?? "none";
  // [live check run 2] the rollback reflects what ACTUALLY happened so far
  let swapped = false;
  const rollback = (): string[] => rollbackText(prev !== "none" ? prev : undefined, ctx.repo, swapped);
  const fail = (why: string): Report => {
    report.failed.push({ feature: "core", why });
    report.manual.push(...rollback().map((r) => `rollback: ${r}`));
    return report;
  };

  // 5) [m6] the CURRENT config against the NEW build's validator FIRST - before npm ci,
  // the build, anything (config.ts needs no node_modules). An unreadable config is a
  // FAILURE, never validated as {}.
  {
    const { validateConfig, configWarnings } = await import("../config.ts");
    const rd = await ctx.fs.fdRead(join(ctx.configDir, "config.json"), { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
    // [m6] UNREADABLE (present but refused: symlink, foreign, FIFO, too large) is a
    // FAILURE - never silently validated as {}. A MISSING config validates as {}.
    if (rd === undefined || (!rd.ok && rd.why !== "missing")) return fail("the current config.json is unreadable - nothing was changed");
    const cfgText = rd !== undefined && rd.ok ? rd.text : "{}";
    try {
      const raw = JSON.parse(cfgText) as Record<string, unknown>;
      const cfg = validateConfig(raw, ctx.home);
      for (const w of configWarnings(cfg)) report.warnings.push(w);
    } catch (err) {
      return fail(`the new build rejects the current config: ${(err as Error).message} - nothing was changed`);
    }
    report.done.push("the current config passes the new build's validator");
  }

  // 4) npm ci + the staged build ([N3b] clearStaging first: vite's emptyOutDir follows
  // a planted dist/web.next SYMLINK and empties its target - clearStaging removes the
  // link itself, never following)
  if (!ctx.dryRun) {
    await clearStaging(ctx.fs, ctx.repo);
    const ci = await ctx.runner.apply({ argv: [ctx.bins.npm ?? "npm", "ci", "--ignore-scripts"], timeoutMs: TIMEOUTS.npm, network: true, cwd: ctx.repo });
    if (ci.code !== 0) return fail(`npm ci failed (exit ${ci.code})`);
    const build = await ctx.runner.apply({ argv: [ctx.bins.npm ?? "npm", "run", "build", "--", "--outDir", "../dist/web.next", "--emptyOutDir"], timeoutMs: TIMEOUTS.build, network: false, cwd: ctx.repo });
    if (build.code !== 0) return fail(`the build failed (exit ${build.code}) - the live dist/web is untouched`);
    // [live check, bug 8] the sanity check of the FRESH build runs right after the build,
    // BEFORE the swap and the restart: a build with no asset references never reaches
    // the live dir
    {
      const idx = await ctx.fs.readFile(join(ctx.repo, "dist", "web.next", "index.html")).catch(() => undefined);
      if (idx === undefined || assetRefsOf(idx).length === 0) return fail("the fresh build has no assets/ reference in dist/web.next/index.html - the build looks broken, the live dist/web is untouched");
    }
    report.done.push("dependencies installed, the web client built into dist/web.next");
  }

  // 6) per feature: ONLY the changed pieces re-run (the state is NEVER consent: a
  // feature in install.json without its config key or artifact is reported, not applied)
  const inState = Object.keys(state.features) as FeatureId[];
  const toRun: FeatureId[] = [];
  for (const id of inState) {
    const f = FEATURES[id];
    if (f === undefined) {
      report.warnings.push(`install.json lists "${id}" which this build does not know - reported, not applied`);
      continue;
    }
    const detected = await f.detect(ctx);
    if (!detected.present) {
      // [M1a] a MISSING artifact is reported with the manual step and NEVER run: the
      // state is never consent (a hand-edited install.json must not install anything)
      report.manual.push(`${f.title}: the artifact/marker is missing - run \`install --features ${id}\` by hand to reinstall it`);
      continue;
    }
    const current = await f.fingerprint(ctx);
    const diff = diffFingerprint(state.features[id]!.fingerprint, current);
    if (diff.length === 0) {
      report.done.push(`${f.title}: unchanged, nothing re-run`);
      continue;
    }
    for (const d of diff) {
      const reason = d.why === "null-stored" ? "no fingerprint recorded (adopted): reinstalling once" : `${d.piece} changed: re-running its installer`;
      report.done.push(`${f.title}: ${reason}`);
    }
    toRun.push(id);
  }
  // the copied-extension diff list is printed before re-copying (the installers print it)

  // 7) deploy/install.sh (unit regeneration is idempotent) + the changed features' steps
  if (!ctx.dryRun) {
    if (toRun.length > 0 || state.features.core !== undefined) {
      const install = await ctx.runner.apply({ argv: [ctx.bins.bash ?? "/bin/bash", join(ctx.repo, "deploy", "install.sh")], timeoutMs: TIMEOUTS.installer, network: false, cwd: ctx.repo });
      if (install.code !== 0) return fail(`deploy/install.sh failed (exit ${install.code})`);
      report.done.push("the unit regenerated");
    }
    for (const id of toRun) {
      const f = FEATURES[id]!;
      // [M1b] reapply: only the ARTIFACT steps of an already-installed and still-
      // configured feature, no answers needed; an error is REPORTED, never swallowed
      const reapplied = await (f as { reapply?: (c: Ctx) => Promise<Array<{ label: string; argv: readonly string[]; timeoutMs: number; network: boolean; facts?: import("./types.ts").FactSpec[] }> | { error: string } | { manual: string }> }).reapply?.(ctx).catch((err: Error) => ({ error: err.message }));
      if (reapplied === undefined) continue; // nothing to re-run (claude/ollama)
      if ("error" in reapplied && reapplied.error !== undefined) {
        report.failed.push({ feature: id, why: reapplied.error });
        continue;
      }
      if ("manual" in reapplied && reapplied.manual !== undefined) {
        // [secrev o3] run NOTHING: the manual step is the user's call, never the update's
        report.manual.push(`${f.title}: ${reapplied.manual}`);
        continue;
      }
      for (const step of reapplied as Array<{ label: string; argv: readonly string[]; timeoutMs: number; network: boolean; facts?: import("./types.ts").FactSpec[] }>) {
        const r = await ctx.runner.apply({ argv: step.argv, timeoutMs: step.timeoutMs, network: step.network, cwd: ctx.repo, ...(step.facts !== undefined ? { facts: step.facts } : {}) }).catch((err: Error) => ({ code: -1 as number, stdout: "", stderr: err.message, timedOut: false, truncated: false, facts: {} as Record<string, string> }));
        if (r.code !== 0) {
          report.failed.push({ feature: id, why: `${step.label} failed (exit ${r.code})` });
          break;
        }
        report.done.push(`${f.title}: ${step.label}`);
      }
    }
  }

  // 9) [m8] the restart question FIRST - then the swap + the restart together (a
  // declined restart leaves the new build STAGED, the old server keeps running old code)
  let restart = false;
  if (!ctx.flags.noRestart && !ctx.dryRun) {
    const starts = await hostTeamStarts(ctx);
    if (starts !== undefined && starts.length > 0) {
      ctx.io.err(`WARNING: ${starts.length} host team start(s) run in the app's own cgroup and will be cut off by the restart:\n  ${starts.join("\n  ")}`);
    } else if (starts === undefined) {
      ctx.io.err("the running processes could not be read - the restart may cut off a running host team start");
    }
    const go = await ctx.prompt.ask({ id: "update.restart", text: "restart the herdr-webui service now?", kind: "confirm", default: true, validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n") });
    restart = go === true;
    if (!restart) report.warnings.push("the restart was declined: the new build stays staged in dist/web.next and the service still runs the old code (status reports 'staged')");
  }
  // 8) the swap right before the restart - NOT with --no-restart (status then says staged)
  if (restart && !ctx.dryRun) {
    const sw = await swapDist(ctx.fs, ctx.repo, { keepPrev: true, now: ctx.now });
    if (!sw.ok) return fail(sw.why);
    swapped = true; // [live check run 2] from here on the rollback includes the swap-back
    report.done.push(sw.keptPrev !== undefined ? "dist/web swapped into place (the previous build kept in dist/web.prev)" : "dist/web swapped into place");
    const r = await ctx.runner.apply({ argv: [ctx.bins.systemctl ?? "systemctl", "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
    if (r.code !== 0) return fail(`the restart failed (exit ${r.code}) - the rollback swaps dist/web back`);
    report.done.push("the service restarted");
  } else if (!ctx.flags.noRestart && ctx.dryRun) {
    report.warnings.push("dry run: the swap and the restart were not applied");
  } else {
    report.warnings.push("the restart was skipped: the staged build in dist/web.next goes live at the next restart (status reports 'staged')");
  }

  // 10) the verification
  // [secrev o4] --accept-token-change is the ONLY escape for the token check: a rotated
  // token stays a LOUD block (with the hint) unless the user accepted it; with the flag
  // the update proceeds and records the NEW tokenFp
  let tokenAccepted = false;
  if (!ctx.dryRun) {
    const v = await verifyService(ctx);
    // [secrev o4] an ACCEPTED token change is not a failure: everything else still blocks
    const acceptTok = ctx.flags.acceptTokenChange === true;
    const bad = v.filter((c) => !c.ok && c.level === "block" && !(c.id === "verify.token" && acceptTok));
    for (const c of v) {
      if (c.ok) report.done.push(c.text);
      else if (c.level === "block" && c.id === "verify.token" && acceptTok) {
        tokenAccepted = true;
        report.done.push("the login token change was ACCEPTED (--accept-token-change): the new token fingerprint is recorded");
      } else if (c.level === "block") report.failed.push({ feature: "core", why: c.text, verify: true }); // [live check] a verify failure after the apply exits 3
      else report.warnings.push(c.text);
    }
    if (bad.length > 0) {
      report.manual.push(...rollback().map((r) => `rollback: ${r}`));
      return report;
    }
    // [reviewer M2] the INSTALLED features' own verify hooks (spec 7.10: the app's
    // preflight() when containers is on) - blocking results are verify failures (exit 3)
    for (const id of Object.keys(state.features) as import("./types.ts").FeatureId[]) {
      const f = FEATURES[id];
      if (f === undefined || f.verify === undefined) continue;
      try {
        for (const c of await f.verify(ctx)) {
          if (c.ok) report.done.push(`${f.title}: ${c.text}`);
          else if (c.level === "block") report.failed.push({ feature: id, why: c.text, verify: true });
          else report.warnings.push(`${f.title}: ${c.text}`);
        }
      } catch (err) {
        report.failed.push({ feature: id, why: `the verify hook failed to run: ${(err as Error).message}`, verify: true });
      }
    }
    if (report.failed.some((x) => x.verify === true)) {
      report.manual.push(...rollback().map((r) => `rollback: ${r}`));
      return report;
    }
  }

  // 11) install.json LAST
  if (!ctx.dryRun) {
    const now = new Date(ctx.now()).toISOString();
    const next: InstallState = {
      ...state,
      v: 1,
      updatedAt: now,
      // [bug 9] the strict schema allows a 40-hex sha or NULL only - the "none"
      // sentinel is for the ROLLBACK TEXT, never for the file. With no commit known
      // at all the OLD stored value is kept (the B10 rule: never lose what we had)
      prevCommit: prev === "none" ? (state.prevCommit ?? null) : prev,
      features: { ...state.features },
    };
    // [secrev o4] the accepted token change: core's stored fingerprint is refreshed with
    // the CURRENT one (the new tokenFp) so the next update sees it unchanged
    if (tokenAccepted) {
      const cur = await FEATURES.core!.fingerprint(ctx).catch(() => undefined);
      if (cur !== undefined) next.features.core = { installedAt: now, fingerprint: { ...(next.features.core?.fingerprint ?? {}), ...cur } };
    }
    // [m7] the CURRENT fingerprint of each feature that re-ran successfully - so the
    // next update sees it unchanged (never the stale stored one)
    for (const id of toRun) {
      if (report.failed.some((f) => f.feature === id)) continue;
      const f = FEATURES[id];
      if (f === undefined) continue;
      const cur = await f.fingerprint(ctx).catch(() => undefined);
      if (cur !== undefined) next.features[id] = { installedAt: now, fingerprint: cur };
    }
    // [M2b] record the commit + the remote PIN after a pull (and at install): the
    // resolved git with the hardened flags; the URL is stored as sha256 (m13: userinfo
    // could carry credentials) in remoteUrlSha256, the raw remoteUrl kept for compat
    const gitBin = ctx.bins.git;
    if (gitBin !== undefined) {
      try {
        const sha = await ctx.runner.probe({ argv: [gitBin, ...GIT_ARGS, "-C", ctx.repo, "rev-parse", "HEAD"], timeoutMs: 10_000 });
        if (sha.code === 0 && /^[0-9a-f]{40}$/.test(sha.stdout.trim())) next.repoCommit = sha.stdout.trim();
      } catch { /* a tarball install: repoCommit stays null */ }
      // [secrev P1] the pin is NEVER silently re-written: only a first pin, a
      // door-verified pull (--pulled) or an explicit --repin-remote writes it
      const pin = await applyRemotePin(ctx, gitBin, { stored: state.remoteUrlSha256 ?? null, legacyRawUrl: state.remoteUrl, repin: ctx.flags.repinRemote === true, doorVerified: ctx.flags.pulled === true });
      next.remoteUrl = null;
      if (pin.pin !== undefined) (next as InstallState & { remoteUrlSha256?: string }).remoteUrlSha256 = pin.pin;
      for (const l of pin.lines) report.warnings.push(l);
    }
    // [review 5] the B10 rule runs AFTER the commit probe: `prev` is compared with the
    // FRESH HEAD - a no-op update (or --prev-commit naming the CURRENT commit) keeps the
    // OLD prevCommit; the second pulled update records the real predecessor
    {
      const finalCommit = next.repoCommit ?? state.repoCommit ?? null;
      if (prev !== "none" && finalCommit !== null && prev === finalCommit) next.prevCommit = state.prevCommit ?? null; // [debugger corner] a no-op update never INVENTS a predecessor
    }
    await writeState(ctx.fs, statePath, next);
    report.done.push("install.json written");
  } else {
    report.done.push("dry run: nothing was applied");
  }
  return report;
}
void exitFor;
