// [lc41] T2: the wizard entry. cli.ts runs on a FRESH CLONE (no node_modules): it
// imports only builtins, the allowlist and the setup modules (imports.test.ts pins the
// graph). The frozen contract: flags (args.ts), exit codes (exit.ts), the lock rule
// (lock.ts - the bash door holds flock on fd 9, the wizard verifies it, unit tests
// inject ctx.lockHeld), --help answered here, and the command dispatch: every command
// (install/update/adopt/status) runs its real handler, registered by its own task.
// --prev-commit/--pulled are DOOR-INTERNAL update flags (the door execs the wizard with
// them after its pull phase; a user never types them - hence not in the USAGE text, but
// the parser accepts them). SIGINT maps to 130 (the kernel releases the door's lock
// when this process dies).
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { parseArgs, readAnswersFile } from "./args.ts";
import { lockHeld } from "./lock.ts";
import { createPrompt, scriptedPrompt, ConsentRefused, NeedAnswer } from "./prompt.ts";
import { runPreflight } from "./preflight.ts";
import { renderReport } from "./report.ts";
import { createRunner } from "./runner.ts";
import { inCriticalSection } from "./release.ts";
import { resolveBinary } from "./resolve.ts";
import { probeHerdr, refusedDirs, configDirOf } from "./checks.ts";
import { trustedPath } from "./resolve.ts";
import { realFs } from "./types.ts";
import type { Answers, ConsentToken, Ctx, Out, Prompt, Runner, SetupFs } from "./types.ts";
import { EXIT } from "./exit.ts";
import type { Flags } from "./args.ts";
import { readState, writeState, type InstallState } from "./state.ts";
import { buildPlan, applyPlan, renderPlan, selectFeatures, emptyReport } from "./orchestrator.ts";
import { runUpdate } from "./update.ts";
import { runStatus } from "./status.ts";
import { runAdopt } from "./adopt.ts";
import { runWeb } from "./web.ts";
import { clearRollback, runWizard } from "./wizard.ts";
import { FEATURES } from "./features.ts";
import { exitFor } from "./report.ts";
import type { FeatureId } from "./types.ts";

export type Command = Flags["command"];

/** One command handler (registered by each command's task). */
export type Handler = (ctx: Ctx) => Promise<number>;

export interface Deps {
  /** pre-seeded answers (the tests' seam; production reads --answers FILE) */
  answers?: Answers;
  env: NodeJS.ProcessEnv;
  io: Out;
  input: NodeJS.ReadableStream;
  fs: SetupFs;
  runner: Runner;
  now(): number;
  fetch: typeof fetch;
  uid: number;
  euid: number;
  platform: string;
  home?: string;
  repo?: string;
  /** injected in unit tests (decision 5); the default reads the inherited fd */
  lockHeld?: boolean;
  /** injected in unit tests: default reads release.ts's critical-section getter */
  inCritical?: () => boolean;
  /** injected handlers for tests; the built-ins live here until T4 registers the real ones */
  handlers?: Partial<Record<Command, Handler>>;
}

const USAGE = [
  "herdr-webui setup wizard",
  "",
  "usage: setup.sh [install|update|status|adopt|web] [options]",
  "       setup.sh wizard-check|wizard-plan|wizard-apply|wizard-fix --request FILE   (service engine)",
  "       setup.sh web [--local | --origin URL]   first start: URL + one-time setup code",
  "",
  "  install (default)  install the web UI and the chosen features",
  "  update            bring an existing install to the checkout's version",
  "  status            read-only report of what is installed",
  "  adopt             bring a hand-made install under management",
  "  web               first start: install what is missing, print the URL and a one-time",
  "                    setup code after the service is proven up (needs a terminal)",
  "",
  "options:",
  "  --yes                    no questions; needs --features <ids> or --no-features",
  "  --features a,b,c         the features to install (core, origin, quota, ideas,",
  "                           ollama, claude, team, containers)",
  "  --no-features            only core",
  "  --accept-risk LIST       the risky consents this run may take, repeatable:",
  "                           containers, claude, signing-key, linger, lan-bind,",
  "                           ollama-create",
  "  --accept-token-change    update only: accept a rotated login token",
  "  --repin-remote           update only: re-pin the remote to the current",
  "                           remote.origin.url (a changed URL alone never re-pins)",
  "  --answers FILE           strict JSON answers (the same validators)",
  "  --dry-run                plan and print, apply nothing",
  "  --no-start               install but do not enable/start the service",
  "  --no-restart             install/update: apply but do not restart the service",
  "  --pull | --no-pull       update only: always/never pull (default: ask)",
  "  --force                  update only: update on a dirty tree",
  "  --local                  web only: serve on 127.0.0.1 only (no https origin needed)",
  "  --origin URL             web only: the https:// origin the app is served at",
  "  --token-file PATH        with --yes: write the login token to this 0600 file in a",
  "                           0700 dir (never printed); a fresh core needs it",
  "  --help                   this text",
].join("\n");

/** The handlers table; every command registers its real handler (T2-T7). */
const handlers: Partial<Record<Command, Handler>> = {};

export function registerHandler(command: Command, fn: Handler): void {
  handlers[command] = fn;
}

/** The checkout root: the nearest ancestor of this file holding package.json. */
const repoOf = (): string => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
};


export async function main(argv: readonly string[], deps?: Partial<Deps>): Promise<number> {
  const env = deps?.env ?? process.env;
  const io: Out = deps?.io ?? {
    out: (s: string): void => { process.stdout.write(`${s}\n`); },
    err: (s: string): void => { process.stderr.write(`${s}\n`); },
    isTty: process.stdout.isTTY === true,
  };
  const uid = deps?.uid ?? (process.getuid?.() ?? 0);
  const home = deps?.home ?? env.HOME ?? "";
  const repo = deps?.repo ?? repoOf();
  // [secrev m3] the config dir has ONE source: HERDR_WEBUI_CONFIG's dirname (absolute
  // REQUIRED), else ~/.config/herdr-webui; a relative HERDR_WEBUI_CONFIG refuses
  const configDir = configDirOf(env, home);
  if (configDir === undefined) {
    io.err("refused: HERDR_WEBUI_CONFIG must be an absolute path (the config dir is its directory)");
    return EXIT.usage;
  }
  const dataDir = join(home, ".local", "share", "herdr-webui");
  // [review 13] install/update/adopt WRITE where the service never reads when
  // HERDR_WEBUI_CONFIG points elsewhere: the unit pins %h/.config/herdr-webui/config.json
  // and install.sh checks $HOME/.config/herdr-webui/token.hash. Refuse (status and a
  // dry run stay read-only and allowed).
  {
    const want = await realFs().realpath(join(home, ".config", "herdr-webui")).catch(() => join(home, ".config", "herdr-webui"));
    const got = await realFs().realpath(configDir).catch(() => configDir);
    const cmd0 = argv.find((a) => a === "install" || a === "update" || a === "adopt" || a === "status" || a === "web" || a === "wizard-check" || a === "wizard-plan" || a === "wizard-apply" || a === "wizard-fix") ?? "install";
    if (got !== want && cmd0 !== "status" && !argv.includes("--dry-run")) {
      io.err(`refused: HERDR_WEBUI_CONFIG points at ${configDir} but the service only ever reads ${want} (the unit pins %h/.config/herdr-webui/config.json and install.sh checks $HOME/.config/herdr-webui/token.hash) - unset it or point it there`);
      return EXIT.usage;
    }
  }

  // SIGINT/SIGTERM/SIGHUP: the race - a handler is interruptible, the door's lock is
  // released by the kernel when this process dies; 130 per the exit table. [af2-host
  // A3-5 + af2-host-r] ignored while the release link switch / step 6 is critical.
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  let interrupted: (() => void) | undefined;
  const critical = deps?.inCritical ?? inCriticalSection;
  const onSignal = (): void => { if (critical()) return; interrupted?.(); };
  for (const sig of SIGNALS) process.on(sig, onSignal);
  const interruptPromise = new Promise<number>((res) => { interrupted = () => res(EXIT.interrupted); });
  const finallyAll = (): void => { for (const sig of SIGNALS) process.removeListener(sig, onSignal); };

  try {
    const parsed = parseArgs(argv);
    if (!parsed.ok) {
      io.err(`${parsed.usage}\n${USAGE}`);
      return EXIT.usage;
    }
    const flags = parsed.flags;
    if (flags.help) {
      io.out(USAGE);
      return EXIT.ok;
    }

    const configPath = env.HERDR_WEBUI_CONFIG !== undefined ? env.HERDR_WEBUI_CONFIG : join(configDir, "config.json");
    // [secrev N2] the refused list is computed FIRST (it needs only the config dir +
    // data dir): both the probe runner's trusted PATH and every resolution use it
    const realFsHere0 = deps?.fs ?? realFs();
    const refuse0 = await refusedDirs({ env, fs: realFsHere0, home, repo, configDir, uid, dataDir });
    const probePath = await trustedPath({ env, uid, fs: realFsHere0, refuse: refuse0 });
    const probeRunner = deps?.runner ?? createRunner({ env, configPath, trustedPath: probePath });
    const answers: Answers = { ...(deps?.answers ?? {}) };
    if (flags.answersFile !== undefined) {
      const r = await readAnswersFile(deps?.fs ?? realFs(), flags.answersFile, uid);
      if (!r.ok) {
        io.err(r.why);
        return EXIT.usage;
      }
      Object.assign(answers, r.answers);
    }
    const consent: ReadonlySet<ConsentToken> = new Set(flags.acceptRisk);
    // [secrev M3 / wizard bug 3] under --yes SELECTION + TOKEN = CONSENT: a SELECTED
    // risky feature (claude, containers + its signing key) resolves its confirm to
    // TRUE when its token is held; without the token the feature alone is refused
    // (exit 2 when it was the only reason, else exit 3 for the drop)
    if ((flags.yes || !io.isTty) && flags.features !== undefined) {
      // [review 7] the confirm is seeded TRUE for a SELECTED risky feature and the
      // scripted prompt's TOKEN GATE decides: held token = consent; a missing token =
      // ConsentRefused (the feature alone; exit 2 when nothing else was new)
      if (flags.features.includes("claude") && answers["claude.enable"] === undefined) answers["claude.enable"] = true;
      if (flags.features.includes("containers") && answers["containers.enable"] === undefined) answers["containers.enable"] = true;
      if (flags.features.includes("containers") && answers["containers.signing"] === undefined) answers["containers.signing"] = true;
    }
    const prompt: Prompt = flags.yes || !io.isTty
      ? scriptedPrompt(answers, consent, io)
      : createPrompt({ io, input: deps?.input ?? process.stdin });

    // the mutating commands need the lock the door holds (decision 5) - EXCEPT a dry
    // run, status and the read-only engine commands wizard-check/wizard-plan
    // [w99197bf0-b3a] the engine runs non-interactively from the service (no TTY, no --yes)
    const engineRead = flags.command === "wizard-check" || flags.command === "wizard-plan";
    const engineAny = engineRead || flags.command === "wizard-apply" || flags.command === "wizard-fix";
    let held = false;
    if (flags.command !== "status" && !flags.dryRun && !engineRead) {
      if (!io.isTty && !flags.yes && !engineAny) {
        io.err(`refused: no terminal and no --yes\n${USAGE}`);
        return EXIT.usage;
      }
      held = deps?.lockHeld ?? await lockHeld(deps?.fs ?? realFs(), env, configDir);
      if (!held) {
        io.err("refused: the setup lock is not held - run this through deploy/setup.sh (it takes the lock)");
        return EXIT.refused;
      }
    }

    // the ctx: every seam later tasks need
    const bins: Record<string, string> = {};
    const realFsHere = deps?.fs ?? realFs();
    // [secrev M4] ONE refused-dirs builder feeds EVERY resolveBinary call (computed above)
    const refuse = refuse0;
    const sys = await resolveBinary("systemctl", { env, uid, fs: realFsHere, refuse }).catch(() => undefined);
    // [secrev M5] the child PATH, computed ONCE: the trusted entries + the real node's dir
    const nodeReal = bins.node !== undefined ? bins.node : process.execPath;
    const childPath = await trustedPath({ env, uid, fs: realFsHere, refuse, nodeReal });
    const runner = deps?.runner ?? createRunner({ env, configPath, trustedPath: childPath });
    if (sys !== undefined && sys.ok) bins.systemctl = sys.path;
    for (const b of ["npm", "bash", "loginctl", "git", "podman", "claude"]) {
      const r = await resolveBinary(b, { env, uid, fs: realFsHere, refuse }).catch(() => undefined);
      if (r !== undefined && r.ok) bins[b] = r.path;
    }
    // [secrev N2] herdr: the CONFIGURED path (answers.herdrBin else the trusted find)
    // is checked and probed - never the raw PATH
    const herdr = await probeHerdr({ env, fs: realFsHere, home, repo, runner: probeRunner, bins, configDir, uid, answers } as never, refuse);
    if (herdr.check.ok) bins.herdr = herdr.path;
    const ctx: Ctx = {
      home, repo, configDir, dataDir, uid, env,
      fs: deps?.fs ?? realFs(),
      runner,
      prompt,
      bins,
      now: deps?.now ?? Date.now,
      fetch: deps?.fetch ?? fetch,
      io,
      flags,
      answers,
      consent,
      state: { euid: deps?.euid ?? (process.geteuid?.() ?? uid), refuse },
      lockHeld: held, // [secrev m2] the REAL verdict, never a constant false
      dryRun: flags.dryRun,
    };

    const table = { ...handlers, ...(deps?.handlers ?? {}) };
    const handler = table[flags.command];
    if (handler !== undefined) {
      return await Promise.race([handler(ctx), interruptPromise]);
    }
    // [review nit] the built-in T2 status path is dead (the real handler is registered
    // below); a missing handler is an internal error, never a silent one
    io.err(`internal: no handler for ${flags.command}`);
    return EXIT.usage;
  } catch (err) {
    if (err instanceof ConsentRefused) {
      io.err(`refused: ${err.message}`);
      return EXIT.usage;
    }
    if (err instanceof NeedAnswer) {
      io.err(`refused: no answer (${err.message})`);
      return EXIT.usage;
    }
    throw err;
  } finally {
    finallyAll();
  }
}

/** The install command (spec section 3 + decision 13): preflight, the installed-state
 *  check (an installed feature is "already installed" and untouched; missing features
 *  are added), the questions, ONE plan, the confirmation (interactive), apply, and
 *  install.json written LAST. A dry run prints the plan and exits 0 even when a
 *  prerequisite would fail (the plan says so). */
const installHandler: Handler = async (ctx: Ctx): Promise<number> => {
  const report = emptyReport();
  (ctx.state as Record<string, unknown>).report = report;
  // the preflight blocks (euid 0, sudo, HOME rules): refuse BEFORE any write
  const checks = await runPreflight(ctx, { platform: process.platform, euid: (ctx.state as { euid?: number }).euid ?? process.geteuid?.() ?? ctx.uid });
  const blocking = checks.filter((c) => !c.ok && c.level === "block");
  if (blocking.length > 0) {
    // a dry run REPORTS the blocks and still prints the plan (the plan says so - spec 9);
    // a real run refuses before any write
    for (const c of blocking) ctx.io.err(ctx.dryRun ? `would refuse: ${c.text}` : `refused: ${c.text}`);
    if (!ctx.dryRun) return EXIT.refused;
    for (const c of blocking) report.warnings.push(`prerequisite: ${c.text}`);
  }
  // the installed state: corrupt refuses; installed features are skipped (decision 13)
  const statePath = join(ctx.configDir, "install.json");
  const st = await readState(ctx.fs, statePath);
  if (!st.ok) {
    ctx.io.err(`refused: install.json is corrupt (${st.reason}) - fix or remove it, or run \`adopt --force\``);
    return EXIT.refused;
  }
  const installed = st.state;
  const selected = await selectFeatures(ctx);
  const fresh = installed === undefined ? selected : selected.filter((id) => installed.features[id] === undefined);
  for (const id of selected) {
    if (!fresh.includes(id)) report.done.push(`${FEATURES[id]?.title ?? id}: already installed - nothing re-applied`);
  }
  // decision 13: an installed feature is untouched; when NOTHING is missing there is
  // nothing to plan or apply - the report says so and the run ends ok
  if (fresh.length === 0) {
    report.done.push("nothing to do: every selected feature is already installed");
    ctx.io.out(renderReport(report));
    return exitFor(report, EXIT.ok);
  }
  // [wizard bug 1] a non-interactive run with a FRESH core needs a token: install.sh
  // dies without token.hash and the --yes flow deliberately creates none, so a first
  // --yes install would fail at the unit step (exit 1, no install.json). Refuse EARLY
  // - nothing written - unless a token exists or --token-file was given (the token
  // step then creates it from the file flow before the unit step, and install.sh passes).
  if ((ctx.flags.yes || !ctx.io.isTty) && fresh.includes("core")) {
    const hasToken = await ctx.fs.lstat(join(ctx.configDir, "token.hash")).then(() => true, () => false);
    // [review 14] the --token-file DIRECTORY is validated HERE (before anything runs):
    // absolute, an existing 0700 dir of ours, the file itself absent
    if (ctx.flags.tokenFile !== undefined) {
      const dir = dirname(ctx.flags.tokenFile);
      const st = await ctx.fs.lstat(dir).catch(() => undefined);
      const bad = st === undefined || !st.isDirectory() || st.isSymbolicLink() || st.uid !== ctx.uid || (st.mode & 0o777) !== 0o700
        ? `--token-file's directory ${dir} must be an existing 0700 directory owned by this user`
        : await ctx.fs.lstat(ctx.flags.tokenFile).then(() => "--token-file exists already (it is never overwritten)", () => undefined);
      if (bad !== undefined) {
        ctx.io.err(ctx.dryRun ? `would refuse: ${bad}` : `refused: ${bad}`);
        if (!ctx.dryRun) return EXIT.usage;
        report.warnings.push(`prerequisite: ${bad}`);
      }
    }
    if (!hasToken && ctx.flags.tokenFile === undefined) {
      const text = "--yes (or a non-TTY run) needs an existing login token or --token-file PATH: run `node src/server/main.ts init` once in a terminal, or pass --token-file PATH (created 0600, never printed)";
      ctx.io.err(ctx.dryRun ? `would refuse: ${text}` : `refused: ${text}`);
      if (!ctx.dryRun) return EXIT.usage;
      report.warnings.push(`prerequisite: ${text}`);
    }
  }
  let plan;
  try {
    plan = await buildPlan(ctx, fresh);
  } catch (err) {
    // ConsentRefused/NeedAnswer map to exit 2 (main's catch); only a plan failure is a 1
    if (err instanceof ConsentRefused || err instanceof NeedAnswer) throw err;
    ctx.io.err(`refused: ${(err as Error).message}`);
    return EXIT.refused;
  }
  // [wizard bug 2] every SELECTED feature a blocking check dropped is REPORTED (the
  // final report lists it), never recorded in install.json, and the run ends 3 (also
  // with --yes); a dry run prints 'would skip' and still exits 0
  for (const d of plan.dropped) {
    if (ctx.dryRun) {
      ctx.io.err(`would skip: ${FEATURES[d.feature]?.title ?? d.feature}: ${d.why}`);
      report.warnings.push(`prerequisite: ${FEATURES[d.feature]?.title ?? d.feature}: ${d.why}`);
    } else {
      report.failed.push({ feature: d.feature, why: d.why });
    }
  }
  // [review 7] a dropped CONSENT refusal as the ONLY reason is exit 2 (spec 3: the
  // consent rule): nothing NEW would be applied (no features, or only already-installed
  // ones); with genuinely new features applied it is the bug-2 drop path (exit 3)
  const onlyRefusal = plan.dropped.filter((d) => d.refused === true);
  const nothingNew = plan.features.every((id) => installed?.features[id] !== undefined);
  if (!ctx.dryRun && onlyRefusal.length > 0 && nothingNew && report.failed.length === onlyRefusal.length) {
    ctx.io.err(`refused: ${onlyRefusal[0]!.why}`);
    return EXIT.usage;
  }
  // a core block (e.g. the herdr version question answered no under --yes) refuses
  const coreBlock = plan.checks.find((c) => c.id.startsWith("herdr") && !c.ok && c.level === "block");
  if (coreBlock !== undefined && fresh.includes("core")) {
    ctx.io.err(`refused: ${coreBlock.text}`);
    return EXIT.refused;
  }
  ctx.io.out(renderPlan(plan));
  if (ctx.dryRun) {
    ctx.io.out(renderReport(report));
    return EXIT.ok; // a dry run exits 0 even when a prerequisite would fail - the plan said so
  }
  // the confirmation: interactive runs need a y on the whole plan (the managed key
  // changes are visible in it); --yes already answered
  if (!ctx.flags.yes) {
    const go = await ctx.prompt.ask({ id: "confirm.apply", text: "apply this plan?", kind: "confirm", default: false, validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n") });
    if (go !== true) {
      ctx.io.err("refused: nothing was applied");
      return EXIT.refused;
    }
  }
  // [lc109 wire r2 #5] an install over an already ACTIVE service without install.json:
  // enable --now does not restart an active unit, so the old process keeps serving the
  // old code and verify fails. Remember it here and restart after the host-team warning.
  let activeCoreBefore = false;
  if (installed === undefined && fresh.includes("core") && !ctx.flags.noStart && !ctx.dryRun) {
    const sys = ctx.bins.systemctl ?? "systemctl";
    const act = await ctx.runner.probe({ argv: [sys, "--user", "is-active", "herdr-webui"], timeoutMs: 10_000 }).catch(() => undefined);
    activeCoreBefore = act !== undefined && act.code === 0 && /^active/.test(act.stdout.trim());
  }
  const applied = await applyPlan(ctx, plan);
  report.done.push(...applied.done);
  report.warnings.push(...applied.warnings);
  report.failed.push(...applied.failed);
  report.manual.push(...applied.manual);
  report.secretsShown = applied.secretsShown === 1 || report.secretsShown === 1 ? 1 : 0;
  // [review 2 + 6] after the apply: the verification (spec 3/5.6/7.10) and, when the
  // config changed on a RUNNING install, the restart that activates it
  const coreStarted = fresh.includes("core") && !ctx.flags.noStart && ctx.answers["core.enable"] !== false;
  const appliedIds = fresh.filter((id) => !report.failed.some((f) => f.feature === id));
  const configChanged = report.done.some((d) => d.startsWith("config key ") || d === "config.json written");
  const verifyReport = (cs: Array<{ id: string; ok: boolean; level: string; text: string }>, feature: FeatureId | "core"): void => {
    for (const c of cs) {
      if (c.ok) report.done.push(`${feature === "core" ? "" : `${FEATURES[feature]?.title ?? feature}: `}${c.text}`);
      else if (c.level === "block") report.failed.push({ feature: feature === "core" ? "core" : feature, why: c.text, verify: true });
      else report.warnings.push(`${FEATURES[feature]?.title ?? feature}: ${c.text}`);
    }
  };
  // [lc109 wire r2 #5 + r3 B] restart an active service that enable --now left running
  // the old code; with --no-restart or core.enable=false we do not restart, skip the
  // core verify (it would check the old process) and print the manual line.
  let activeServiceRestarted = false;
  const enableAllowed = ctx.answers["core.enable"] !== false;
  if (fresh.includes("core") && !ctx.flags.noStart && activeCoreBefore && !ctx.dryRun && !report.failed.some((f) => f.feature === "core")) {
    if (enableAllowed && ctx.flags.noRestart !== true) {
      const { hostTeamStarts } = await import("./update.ts");
      const starts = await hostTeamStarts(ctx);
      let skipForStarts = false;
      if (starts !== undefined && starts.length > 0) {
        ctx.io.err(`WARNING: ${starts.length} host team start(s) run in the app's own cgroup and will be cut off by the restart:\n  ${starts.join("\n  ")}`);
        if (ctx.flags.yes === true) {
          skipForStarts = true;
          report.warnings.push("the restart was skipped: host team starts are running in the app's own cgroup");
        }
      } else if (starts === undefined) {
        ctx.io.err("the running processes could not be read - the restart may cut off a running host team start");
      }
      let doRestart = !skipForStarts;
      if (starts !== undefined && starts.length > 0 && !skipForStarts && !ctx.flags.yes) {
        const go = await ctx.prompt.ask({ id: "install.active-restart", text: "the service is active: restart it now to run the new release?", kind: "confirm", default: true, validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n") });
        doRestart = go === true;
      }
      if (doRestart) {
        const r = await ctx.runner.apply({ argv: [ctx.bins.systemctl ?? "systemctl", "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
        if (r.code !== 0) report.failed.push({ feature: "core", why: `the restart failed (exit ${r.code}) - the service may be down or still run the old release`, verify: true });
        else {
          activeServiceRestarted = true;
          report.done.push("the active service restarted (the new release is active)");
        }
      }
    }
    if (!activeServiceRestarted) {
      report.manual.push("restart the active service to run the new release: systemctl --user restart herdr-webui");
    }
  }
  if (coreStarted || appliedIds.length > 0) {
    try {
      if (coreStarted && !(activeCoreBefore && !activeServiceRestarted)) {
        const { verifyService } = await import("./verify.ts");
        const { currentReleaseRepo } = await import("./release.ts");
        // [lc109 wire] verify the release the current link points at (its own dist/web)
        verifyReport(await verifyService({ ...ctx, repo: await currentReleaseRepo(ctx) }, { started: true }), "core"); // [debugger wording] an install STARTS
      }
      for (const id of appliedIds) {
        const f = FEATURES[id];
        if (f?.verify === undefined) continue;
        verifyReport(await f.verify(ctx), id);
      }
    } catch (err) {
      report.failed.push({ feature: "core", why: `the verification failed to run: ${(err as Error).message}`, verify: true });
    }
  }
  // [review 6] the config change on a RUNNING install (core not fresh) needs a restart to
  // take effect - ask (default yes; --yes restarts unless --no-restart)
  if (!ctx.flags.noStart && configChanged && !fresh.includes("core") && !ctx.dryRun) {
    // [secrev p2] the SAME host-team warning as update: the starts run in the app's own
    // cgroup and a restart cuts them off
    const { hostTeamStarts } = await import("./update.ts");
    const starts = await hostTeamStarts(ctx);
    let skipForStarts = false;
    if (starts !== undefined && starts.length > 0) {
      ctx.io.err(`WARNING: ${starts.length} host team start(s) run in the app's own cgroup and will be cut off by the restart:\n  ${starts.join("\n  ")}`);
      if (ctx.flags.yes === true) {
        // [secrev r1] NO early return: the applied features are still recorded in
        // install.json below - only the restart is skipped
        skipForStarts = true;
        report.manual.push(`restart the service to activate the config change - NOT done: ${starts.length} host team start(s) would be cut off (systemctl --user restart herdr-webui when they are done)`);
        report.warnings.push("the restart was skipped: host team starts are running in the app's own cgroup");
      }
    } else if (starts === undefined) {
      ctx.io.err("the running processes could not be read - the restart may cut off a running host team start");
    }
    let restart = !skipForStarts && ctx.flags.yes === true && ctx.flags.noRestart !== true; // [review 6] --no-restart beats --yes
    if (!ctx.flags.yes && !skipForStarts && !ctx.flags.noRestart) { // [M1] --no-restart: no question at all
      const go = await ctx.prompt.ask({ id: "install.restart", text: "config.json changed: restart the herdr-webui service now to activate it?", kind: "confirm", default: true, validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n") });
      restart = go === true;
    }
    if (restart) {
      const r = await ctx.runner.apply({ argv: [ctx.bins.systemctl ?? "systemctl", "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
      if (r.code !== 0) report.warnings.push(`the restart failed (exit ${r.code}) - the config is on disk but the service still runs the old one`);
      else report.done.push("the service restarted (the config change is active)");
    } else if (!skipForStarts) {
      report.manual.push("restart the service to activate the config change: systemctl --user restart herdr-webui");
    }
  }
  // install.json LAST: only what actually succeeded ([review 2] a failed VERIFICATION
  // does not undo the apply: verify-flagged core failures do not block the write)
  if (report.failed.every((f) => f.feature !== "core" || f.verify === true) && !ctx.dryRun) {
    const prev: InstallState | undefined = installed;
    const features: InstallState["features"] = {};
    for (const id of fresh) {
      // [wizard bug 2] a dropped or failed feature is never recorded; [bug 10] a
      // verify-flagged failure does NOT un-record an APPLIED feature (the apply worked)
      if (report.failed.some((f) => f.feature === id && f.verify !== true)) continue;
      const f = FEATURES[id as FeatureId];
      const fp = f !== undefined ? await f.fingerprint(ctx).catch(() => ({})) : {};
      features[id as FeatureId] = { installedAt: new Date(ctx.now()).toISOString(), fingerprint: fp };
    }
    for (const [id, v] of Object.entries(prev?.features ?? {})) features[id as FeatureId] = v as NonNullable<InstallState["features"][FeatureId]>;
    // [M2b] the install records the commit + the remote pin (the sha256: m13) with the
    // RESOLVED git and the hardened flags - a tarball checkout keeps null.
    // [secrev P1] over an install.json that ALREADY has a pin the pin is KEPT: a changed
    // url never silently re-pins (the loud line tells the user to check and --repin-remote)
    let repoCommit: string | null = prev?.repoCommit ?? null;
    let remoteUrl: string | null = null; // [secrev o1] the RAW url is never written again
    let remoteUrlSha256: string | undefined;
    if (ctx.bins.git !== undefined) {
      const sha = await ctx.runner.probe({ argv: [ctx.bins.git, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", ctx.repo, "rev-parse", "HEAD"], timeoutMs: 10_000 }).catch(() => undefined);
      if (sha !== undefined && sha.code === 0 && /^[0-9a-f]{40}$/.test(sha.stdout.trim())) repoCommit = sha.stdout.trim();
      const { applyRemotePin } = await import("./update.ts");
      const pin = await applyRemotePin(ctx, ctx.bins.git, { stored: prev?.remoteUrlSha256 ?? null, legacyRawUrl: prev?.remoteUrl ?? null, repin: false, doorVerified: false });
      remoteUrlSha256 = pin.pin ?? prev?.remoteUrlSha256; // [r3] no url now: the PREVIOUS pin is kept
      for (const l of pin.lines) report.warnings.push(l);
    }
    const now = new Date(ctx.now()).toISOString();
    await writeState(ctx.fs, statePath, {
      v: 1,
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      repoCommit,
      prevCommit: prev?.prevCommit ?? null,
      remoteUrl,
      ...(remoteUrlSha256 !== undefined ? { remoteUrlSha256 } : {}),
      features,
    }).then(() => clearRollback(ctx, report)).catch(() => {
      report.warnings.push("install.json could not be written - the next run will not know what was installed");
    });
    report.done.push("install.json written");
  }
  ctx.io.out(renderReport(report));
  return exitFor(report, EXIT.ok);
};
registerHandler("install", installHandler);
registerHandler("update", async (ctx) => {
  const report = await runUpdate(ctx);
  ctx.io.out(renderReport(report));
  return exitFor(report, EXIT.ok);
});
registerHandler("status", async (ctx) => {
  const report = await runStatus(ctx);
  ctx.io.out(renderReport(report));
  return EXIT.ok; // read-only: the report IS the answer
});
registerHandler("adopt", async (ctx) => {
  const report = await runAdopt(ctx);
  ctx.io.out(renderReport(report));
  return exitFor(report, EXIT.ok);
});
registerHandler("web", async (ctx) => runWeb(ctx));
registerHandler("wizard-check", runWizard);
registerHandler("wizard-plan", runWizard);
registerHandler("wizard-apply", runWizard);
registerHandler("wizard-fix", runWizard);

// the bootstrap: only when run as the script itself (the door execs this file)
const self = () => { try { return resolve(fileURLToPath(import.meta.url)); } catch { return undefined; } };
const invoked = () => { try { return resolve(process.argv[1]!); } catch { return undefined; } };
if (self() !== undefined && invoked() !== undefined && self() === invoked()) {
  process.exit(await main(process.argv.slice(2)));
}
