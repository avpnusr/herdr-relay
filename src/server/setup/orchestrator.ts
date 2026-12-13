// [lc41] T4: the orchestrator. buildPlan: checks -> questions (ASKED, the answers land
// in ctx.answers) -> per-feature plans -> the phase-sorted step list (dirs -> build ->
// token -> features -> config -> unit -> start). applyPlan: the failure model of
// decision 2 - a failing CORE step aborts (exit 1 via the report); a failing
// non-optional step of a non-core feature drops that feature's config patches and the
// rest continues (exit 3); an optional step failure is a warning; ALL config patches
// land in ONE applyConfig call; the dry run injects the throwing dryRunner (DryRunWrite
// = "would write", never an error) and writes nothing. The token phase runs tokenStep.
// The swapDist helper is shared with T7. SIGINT: the live report is exposed on
// ctx.state so the CLI can print it on the way out (exit 130 - the T2 race).
import { dirname, join } from "node:path";
import { applyConfig } from "./configmerge.ts";
import { FEATURES, orderFor } from "./features.ts";
import { dryRunner, DryRunWrite } from "./runner.ts";
import { ConsentRefused } from "./prompt.ts";
import { keyFileRefusedDirs } from "./checks.ts";
import { initToken } from "../auth.ts";
import type { Check, ConfigPatch, Ctx, FeatureId, Question, SetupFs, Step } from "./types.ts";
import type { Report } from "./report.ts";

const PHASES: ReadonlyArray<Step["phase"]> = ["dirs", "build", "token", "features", "config", "unit", "start"];

export interface Plan {
  features: FeatureId[];
  steps: Step[];
  checks: Check[];
  resolved: Record<string, string>;
  questions: Question[];
  /** [wizard bug 2] the SELECTED features a blocking check dropped, with the check
   *  text: the caller reports them (report.failed) and never records them. */
  dropped: Array<{ feature: FeatureId; why: string; refused?: boolean }>;
}

export type SwapResult = { ok: true; keptPrev?: string } | { ok: false; why: string };

/** [secrev N3] The staged-build swap. The staging dir must be a REAL directory of ours
 *  (lstat: not a symlink, our uid - a planted link never swaps). `live` moves aside
 *  (dist/web.old-<ts>, or dist/web.prev when `keepPrev` - T7's update semantics), the
 *  staging dir renames into place, the aside is removed after; when the SECOND rename
 *  fails the aside is renamed BACK (the live tree is never lost). */
export async function swapDist(fs: SetupFs, repo: string, o: { keepPrev?: boolean; now?: () => number } = {}): Promise<SwapResult> {
  const next = join(repo, "dist", "web.next");
  const live = join(repo, "dist", "web");
  const st = await fs.lstat(next).catch(() => undefined);
  if (st === undefined) return { ok: false, why: "dist/web.next is missing: the build step did not run" };
  if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== (process.getuid?.() ?? -1)) {
    return { ok: false, why: "dist/web.next is not a real directory owned by this user" };
  }
  const ts = (o.now ?? Date.now)().toString(36);
  const asideName = o.keepPrev === true ? "web.prev" : `web.old-${ts}`;
  const aside = join(repo, "dist", asideName);
  const hadLive = await fs.lstat(live).then(() => true, () => false);
  try {
    if (hadLive) {
      // [N3a] recursive (an existing dist/web.prev DIR never blocks) and INSIDE the try
      // (a failure of the FIRST rename throws the rollback path too)
      await fs.rm(aside, { recursive: true, force: true }).catch(() => {});
      await fs.rename(live, aside);
    }
    await fs.rename(next, live);
  } catch (err) {
    if (hadLive) await fs.rename(aside, live).catch(() => {}); // rollback: never lose the live tree
    void err;
    return { ok: false, why: "the staged build could not be swapped into place" };
  }
  // the aside goes after a successful swap - EXCEPT in keepPrev mode (T7's update keeps
  // dist/web.prev for the documented rollback)
  if (hadLive && o.keepPrev !== true) await fs.rm(aside, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  return { ok: true, ...(o.keepPrev === true && hadLive ? { keptPrev: aside } : {}) };
}

/** [secrev N3] Clears the staging dir before the build: vite does not empty an outDir
 *  outside its root without --emptyOutDir, so a stale dist/web.next from a failed run
 *  would be reused. The removal never follows a symlink (the link itself goes). */
export async function clearStaging(fs: SetupFs, repo: string): Promise<void> {
  const next = join(repo, "dist", "web.next");
  const st = await fs.lstat(next).catch(() => undefined);
  if (st === undefined) return;
  await fs.rm(next, { recursive: true, force: true, maxRetries: 5 });
}

/** The effective binary table rendered in the plan. */
export function resolvedOf(ctx: Ctx): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.bins)) out[k] = v;
  return out;
}

/** The feature selection: the flags decide, else the defaults are asked in catalogue order. */
export async function selectFeatures(ctx: Ctx): Promise<FeatureId[]> {
  if (ctx.flags.noFeatures) return ["core"];
  if (ctx.flags.features !== undefined) return ["core", ...ctx.flags.features.filter((f) => f !== "core")];
  const out: FeatureId[] = ["core"];
  for (const id of Object.keys(FEATURES) as FeatureId[]) {
    const f = FEATURES[id];
    if (f === undefined || id === "core") continue; // unregistered features are not offered
    const want = await ctx.prompt.ask({ id: `select.${id}`, text: `install ${f.title}?`, kind: "confirm", default: await f.defaultOn(ctx), validate: (v) => (typeof v === "boolean" ? undefined : "answer y or n") });
    if (want === true) out.push(id);
  }
  return out;
}

/** The plan build: checks -> questions -> plans. Blocking checks drop a non-core feature
 *  (the check is recorded; the handler reports it); core's blocking checks refuse the
 *  run (the handler maps to exit 1). The questions are ASKED here (interactively or
 *  from --answers/defaults); the answers land in ctx.answers. */
export async function buildPlan(ctx: Ctx, selected: readonly FeatureId[]): Promise<Plan> {
  const order = orderFor(selected);
  (ctx.state as Record<string, unknown>).selected = order;
  const checks: Check[] = [];
  const questions: Question[] = [];
  const steps: Step[] = [];
  const dropped: FeatureId[] = [];
  const droppedWhy: Array<{ feature: FeatureId; why: string }> = [];
  for (const id of order) {
    const f = FEATURES[id]!;
    const cs = await f.check(ctx);
    checks.push(...cs);
    const blocking = cs.find((c) => !c.ok && c.level === "block");
    if (blocking !== undefined) {
      if (id === "core") continue; // the handler refuses the whole run on a core block
      dropped.push(id);
      droppedWhy.push({ feature: id, why: blocking.text });
      continue;
    }
  }
  // ask everything the plan needs (the risk text prints before the read - prompt.ts).
  // ROUNDS: a feature may emit follow-up questions once earlier answers land (origin's
  // host + its lan-bind consent exist only for other-machine) - re-call questions() until
  // it emits nothing new, bounded so a broken feature cannot loop for ever.
  for (const id of order) {
    if (dropped.includes(id)) continue;
    const f = FEATURES[id]!;
    try {
    for (let round = 0; round < 4; round++) {
      // a consent-bearing question is ALWAYS routed through the prompt even when its
      // answer is already known: the scripted prompt's token gate must fire on a risky
      // --answers value (linger: true without --accept-risk linger refuses)
      const qs = f.questions(ctx).filter((q) => ctx.answers[q.id] === undefined || q.consent !== undefined);
      if (qs.length === 0) break;
      for (const q of qs) {
        const a = await ctx.prompt.ask(q);
        ctx.answers[q.id] = a;
      }
    }
    } catch (err) {
      // [secrev M3] a NON-CORE feature's refusal (a declined consent) or plan error
      // drops THAT FEATURE only - never the whole install; core still refuses the run
      if (id === "core") throw err;
      dropped.push(id);
      droppedWhy.push({ feature: id, why: err instanceof Error ? err.message : String(err), ...(err instanceof ConsentRefused ? { refused: true } : {}) });
      continue;
    }
  }
  for (const id of order) {
    if (dropped.includes(id)) continue;
    const f = FEATURES[id]!;
    let plan: Step[];
    try {
      plan = await f.plan(ctx.answers, ctx);
    } catch (err) {
      // [secrev M3] same rule for a plan that throws (a shim claude, a declined
      // signing key): the feature is dropped and reported, exit 3
      if (id === "core") throw err;
      dropped.push(id);
      droppedWhy.push({ feature: id, why: err instanceof Error ? err.message : String(err) });
      continue;
    }
    steps.push(...plan);
  }
  const phaseRank = (p: Step["phase"]): number => PHASES.indexOf(p);
  steps.sort((a, b) => phaseRank(a.phase) - phaseRank(b.phase));
  return { features: order.filter((id) => !dropped.includes(id)), steps, checks, resolved: resolvedOf(ctx), questions, dropped: droppedWhy };
}

const valueSummary = (v: unknown): string => {
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.length} entries]`;
  if (typeof v === "object" && v !== null) return `{${Object.keys(v as Record<string, unknown>).join(", ")}}`;
  return String(v);
};

/** The rendered plan: every resolved binary (absolute), every argv, every config key
 *  with a value SUMMARY (secret FILE paths show as paths, contents never), in phase
 *  order. The confirmation prints this; a dry run prints it as the whole answer. */
export function renderPlan(plan: Plan): string {
  const out: string[] = [];
  out.push("Resolved binaries:");
  for (const [k, v] of Object.entries(plan.resolved)) out.push(`  ${k}: ${v}`);
  out.push("Plan:");
  for (const s of plan.steps) {
    if (s.kind === "run") out.push(`  [${s.phase}] ${s.label}: ${s.argv.join(" ")}`);
    else if (s.kind === "config") {
      const keys = [...Object.keys(s.patch.set ?? {}), ...Object.keys(s.patch.append ?? {}).map((k) => `${k} (append)`)];
      out.push(`  [${s.phase}] ${s.label}: ${keys.join(", ")}`);
    } else out.push(`  [${s.phase}] ${s.label}${s.path.startsWith("/") ? `: ${s.path}` : ""}`); // [live check] no raw sentinel ids (core.clear-staging)
  }
  out.push("Config changes:");
  for (const s of plan.steps) {
    if (s.kind !== "config") continue;
    for (const [k, v] of Object.entries(s.patch.set ?? {})) out.push(`  ${k} = ${valueSummary(v)}`);
    for (const [k, v] of Object.entries(s.patch.append ?? {})) out.push(`  ${k} += ${v.map(valueSummary).join(", ")}`);
  }
  return out.join("\n");
}

export const emptyReport = (): Report => ({ done: [], warnings: [], failed: [], manual: [], secretsShown: 0 });

/** The token (spec section 8): an existing token.hash is NEVER rotated (a message);
 *  a TTY interactive run creates it in-process (initToken) and prints the plaintext to
 *  STDOUT ALONE (everything else goes to stderr); --yes/non-TTY creates nothing and
 *  lists the manual step, or writes the plaintext to --token-file (O_EXCL 0600 in a
 *  uid-owned 0700 dir, the path printed only). */
export async function tokenStep(ctx: Ctx, report: Report): Promise<void> {
  const hashPath = join(ctx.configDir, "token.hash");
  const existing = await ctx.fs.lstat(hashPath).catch(() => undefined);
  if (existing !== undefined) {
    report.done.push("a login token already exists - it is never rotated by install");
    return;
  }
  if (ctx.dryRun) return; // nothing is created in a dry run
  if (ctx.flags.yes || !ctx.io.isTty) {
    if (ctx.flags.tokenFile !== undefined) {
      // [secrev n1] initToken FIRST (it creates token.hash), THEN the file write with
      // O_EXCL (an existing file refuses); a write failure unlinks the JUST-created
      // token.hash - the plaintext is never lost with the hash left behind
      const dir = dirname(ctx.flags.tokenFile);
      const dst = await ctx.fs.lstat(dir).catch(() => undefined);
      if (dst === undefined || !dst.isDirectory() || dst.uid !== ctx.uid || (dst.mode & 0o777) !== 0o700) {
        report.warnings.push("the --token-file directory must exist and be a 0700 directory owned by this user - no token was created");
        return;
      }
      const r = initToken(ctx.configDir);
      if (!r.created) {
        report.done.push("a login token already exists - it is never rotated by install");
        return;
      }
      try {
        await ctx.fs.writeNew(ctx.flags.tokenFile, `${r.plaintext}\n`, 0o600);
      } catch {
        await ctx.fs.unlink(join(ctx.configDir, "token.hash")).catch(() => {}); // roll back the JUST-created hash
        report.warnings.push(`the token could not be written to ${ctx.flags.tokenFile} (it exists already?); it was NOT created - clear the path and re-run`);
        return;
      }
      report.secretsShown = 1;
      ctx.io.err(`the login token was written to ${ctx.flags.tokenFile} (0600) - move it somewhere safe, it is shown nowhere else`);
      report.done.push(`login token written to ${ctx.flags.tokenFile}`);
      return;
    }
    report.manual.push("run `node src/server/main.ts init` in a terminal to create a login token (it is shown once, on a TTY only)");
    return;
  }
  const r = initToken(ctx.configDir);
  if (!r.created) {
    report.done.push("a login token already exists - it is never rotated by install");
    return;
  }
  report.secretsShown = 1;
  ctx.io.err("a login token was created; it is shown ONCE below (stdout only) - store it now");
  ctx.io.out(r.plaintext!); // stdout ALONE, the explanation rides stderr
  report.done.push("a login token was created and shown on stdout");
}

/** The dirs phase: the ensureIdeasDir rules (0700, ours, no symlink in the chain) -
 *  checked after the mkdir, a violation throws (the step fails). */
async function ensureDir(fs: SetupFs, path: string, uid: number, mode: number): Promise<void> {
  await fs.mkdir(path, mode);
  const st = await fs.lstat(path).catch(() => undefined);
  const real = await fs.realpath(path).catch(() => "");
  if (st === undefined || !st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o077) !== 0 || real !== path) {
    throw new Error(`the directory ${join(path, "..")} could not be created with the right mode/owner`);
  }
}

const stepLabel = (s: Step): string => (s.kind === "run" ? `${s.label} (${s.argv.join(" ")})` : s.label);

/** Apply the plan. The failure model: optional -> warning; non-optional non-core ->
 *  the feature fails (its config patches are dropped) and the rest continues; core ->
 *  abort. DryRunWrite = the step would write: recorded as done, never an error. The
 *  live report is mirrored onto ctx.state.report so an interrupt can print it. */
export async function applyPlan(ctx: Ctx, plan: Plan): Promise<Report> {
  const report = emptyReport();
  (ctx.state as Record<string, unknown>).report = report;
  const runner = ctx.dryRun ? dryRunner(ctx.runner) : ctx.runner;
  const failedFeatures = new Set<FeatureId>();
  let aborted = false;
  const runStep = async (s: Step): Promise<void> => {
    if (s.kind === "run") {
      const r = await runner[s.feature === "core" ? "apply" : "apply"]({ argv: s.argv, timeoutMs: s.timeoutMs, cwd: ctx.repo, network: s.network, ...(s.env !== undefined ? { env: s.env } : {}), ...(s.facts !== undefined ? { facts: s.facts } : {}) });
      if (r.timedOut || (r.code !== 0 && r.code !== null)) {
        throw Object.assign(new Error(`exit ${r.code ?? "killed"}: ${stepLabel(s)}`), { step: s });
      }
      // [wizard bug 7] the signing PUBLIC key is printed (it is not secret) with the
      // register hint; the private key path/content never appears.
      // [review nit] every captured fact is PRINTED in the installed lines (spec 8) -
      // a capture nothing reads is dead weight
      const facts = (r.facts as Record<string, string> | undefined) ?? {};
      const pub = facts.publicKey;
      if (s.feature === "containers" && pub !== undefined) {
        report.done.push(`the containers signing public key: ${pub}`);
        report.manual.push(`register the signing public key at your Git host (a signing key, and a deploy key read-only where no push is needed): ${pub}`);
      }
      const spoken = Object.entries(facts).filter(([k]) => k !== "publicKey");
      if (spoken.length > 0) report.done.push(`${s.label}: ${spoken.map(([k, v]) => `${k} ${v}`).join(", ")}`);
      return;
    }
    if (s.kind === "dir") {
      if (s.path === "core.swap-dist") {
        if (ctx.dryRun) return;
        const r = await swapDist(ctx.fs, ctx.repo);
        if (!r.ok) throw new Error(r.why);
        return;
      }
      if (s.path === "core.clear-staging") {
        if (ctx.dryRun) return;
        await clearStaging(ctx.fs, ctx.repo);
        return;
      }
      if (ctx.dryRun) return; // a dry run writes NOTHING, not even directories
      await ensureDir(ctx.fs, s.path, ctx.uid, s.mode);
      return;
    }
    if (s.kind === "file") {
      if (ctx.dryRun) return;
      if (s.source === "pi-auth-ollama") {
        // [lc41] T5: the ollama create-from-pi step (the consent already gated the plan)
        const { createOllamaKeyFile } = await import("./features/ollama.ts");
        // [secrev m1 / wizard bug 6] the KEY-FILE refused list (container-writable trees
        // ONLY: the config dir is the documented default target)
        const refuse = await keyFileRefusedDirs({ env: ctx.env, fs: ctx.fs, home: ctx.home, repo: ctx.repo, configDir: ctx.configDir, uid: ctx.uid, dataDir: ctx.dataDir });
        const r = await createOllamaKeyFile(ctx.fs, { piAgentDir: join(ctx.home, ".pi", "agent"), target: s.path, uid: ctx.uid, refuse });
        if (!r.ok) throw Object.assign(new Error(r.why ?? "the key file could not be created"), { step: s });
        return;
      }
      throw Object.assign(new Error(`the file step ${s.id} has an unknown source`), { step: s });
    }
  };
  const failStep = (err: Error & { step?: Step }, s: Step): void => {
    const why = err instanceof DryRunWrite ? "would write" : err.message;
    if (err instanceof DryRunWrite) {
      report.done.push(`${s.label} (dry run: would run)`);
      return;
    }
    if (s.optional === true) {
      report.warnings.push(`${s.label} failed: ${why}`);
      return;
    }
    if (s.feature === "core") {
      failedFeatures.add("core");
      report.failed.push({ feature: "core", why: `${s.label}: ${why}` });
      aborted = true;
      return;
    }
    failedFeatures.add(s.feature);
    report.failed.push({ feature: s.feature, why: `${s.label}: ${why}` });
  };
  for (const phase of PHASES) {
    if (aborted) break;
    if (phase === "token") {
      if (plan.features.includes("core")) {
        try {
          if (ctx.dryRun) {
            report.done.push("login token (dry run: nothing created)");
          } else {
            await tokenStep(ctx, report);
          }
        } catch (err) {
          report.failed.push({ feature: "core", why: `the token step: ${(err as Error).message}` });
          aborted = true;
        }
      }
      continue;
    }
    if (phase === "config") {
      const patches: ConfigPatch[] = [];
      for (const s of plan.steps) {
        if (s.kind === "config" && !failedFeatures.has(s.feature)) patches.push(s.patch);
      }
      if (patches.length > 0) {
        const r = await applyConfig({ fs: ctx.fs, now: ctx.now, configDir: ctx.configDir, home: ctx.home, runner: ctx.runner }, patches, { dryRun: ctx.dryRun });
        if (!r.ok) {
          report.failed.push({ feature: "core", why: `config.json: ${r.message}` });
          aborted = true; // an invalid config aborts: the app must never get a config it refuses
        } else {
          if (r.written) report.done.push(`config.json written${r.backup !== undefined ? ` (backup ${r.backup})` : ""}`);
          for (const w of r.warnings) report.warnings.push(w);
          for (const k of r.changed) report.done.push(`config key ${k} changed`);
        }
      }
      continue;
    }
    for (const s of plan.steps) {
      if (aborted) break;
      if (s.phase !== phase || s.kind === "config") continue;
      // [review 1] a FAILED non-core feature runs NOTHING later: no label probe after a
      // failed build, no install-keys for a feature that is then neither configured nor
      // recorded
      if (s.feature !== "core" && failedFeatures.has(s.feature)) {
        report.warnings.push(`${s.label}: skipped (${s.feature} failed)`);
        continue;
      }
      try {
        await runStep(s);
        report.done.push(s.label);
      } catch (err) {
        failStep(err as Error & { step?: Step }, s);
      }
    }
  }
  return report;
}
