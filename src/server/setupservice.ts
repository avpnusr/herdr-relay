// [w99197bf0-b4] The setup wizard's service (design B3): it keeps the draft, starts the engine, reads the job file,
// asks the providers and creates the wizard's own sessions. It holds no setup logic. The engine is always the door
// next to the running code, in a transient unit that inherits nothing from this process (P5); a run that changes
// something survives the service restart. No command output reaches the wire or the journal: only the engine's own
// refusal line, bounded.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, chmodSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { childEnv } from "./herdr/env.ts";
import { wizardValues } from "./setup/wizardvalues.ts";
import {
  SETUP_CHECK_MAX_BYTES, SETUP_CHECK_SESSION_RE, SETUP_DRAFT_MAX_BYTES, SETUP_ERROR_WHY_MAX,
  SETUP_FEATURES, SETUP_JOB_MAX_BYTES, SETUP_PATH_RE, SETUP_PERSONA_RE, SETUP_PLAN_MAX_BYTES, SETUP_SIGNIN_SESSION_RE,
  parseSetupCheckAnswer, parseSetupDraft, parseSetupJob, parseSetupPlanAnswer, parseSetupRequest, parseSetupStateAnswer, validSetupAnswers,
  type SetupAnswers, type SetupClientMsg, type SetupDraft, type SetupErrorCode, type SetupFeatureId, type SetupJob, type SetupPlan,
  type SetupRequest, type SetupServerMsg, type SetupSessions, type SetupStateAnswer, type SetupStep, type SetupTeamCatalog,
} from "../shared/setup.ts";
import type { Audit } from "./audit.ts";
import type { Config } from "./config.ts";
import type { Hub } from "./hub.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { ModelProbeReply } from "./modelprobe.ts";
import type { ProviderCheck } from "./providercheck.ts";
import { providerFacts } from "../shared/providers.ts";
import type { ModelDefault } from "../shared/launchmodels.ts";
import type { CatalogRole } from "./team.ts";

const DROP_MARKER = "drop-logins";
// [w99197bf0-sec-r P1-1] restore-config reads only an unfinished apply's setup/rollback.json
const READ_DEADLINE_MS = 60_000;
const READS_QUEUED_MAX = 4;
const PI_WAIT_MS = 30_000;
const PI_POLL_MS = 200;
const CATALOGUE_WAIT_MS = 5_000;
const PLANS_KEPT = 4;

/** Before the logins are loaded: a "Finish securing" that was applied ends every login made over the old cookie. */
export function dropLoginsIfMarked(dataDir: string, authDir: string, cookieSecure: boolean): void {
  const marker = join(dataDir, "setup", DROP_MARKER);
  if (!existsSync(marker)) return;
  // not secure = the apply was rolled back or never wrote: nothing changed, the logins stay
  if (cookieSecure) rmSync(join(authDir, "sessions.json"), { force: true });
  rmSync(marker, { force: true });
}

export interface SetupServiceDeps {
  cfg: Pick<Config, "systemdRunBin" | "systemctlBin" | "sessionPath"> & { teamSetupDir?: string };
  /** The folder of the running code: its own deploy/setup.sh is the engine. */
  root: string;
  home: string;
  configDir: string;
  configPath: string;
  dataDir: string;
  hub: Pick<Hub, "sessions" | "tree" | "onTree" | "promptGate" | "prompt">;
  lifecycle: Pick<Lifecycle, "newSession" | "stopSession" | "deleteSession">;
  models: { get(refresh?: boolean): Promise<ModelProbeReply> };
  providers: ProviderCheck;
  /** [lc130-s1b] The Relay default model, for preferring its ref and pi's default in setup.auth. */
  modelDefault?: () => ModelDefault;
  /** The release's own team catalogue (teamSetupDir is not set before the first apply). */
  catalogue: { catalog(): Promise<CatalogRole[] | null>; leadModel(): Promise<string | undefined> };
  audit: Audit;
  spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  nodeExec?: string;
}

export interface SetupConn {
  /** The login's 8 hex, for the audit. */
  fp: string;
  /** The Origin of this socket's upgrade request (already checked against the allowed list). */
  origin: string;
  send(m: SetupServerMsg): void;
}

export interface SetupService {
  handle(m: SetupClientMsg, conn: SetupConn): Promise<void>;
  /** Resolves when no run that was started here is still going on (tests). */
  idle(): Promise<void>;
}

interface Planned { features: SetupFeatureId[]; answers: SetupAnswers; scope?: "herdr" | "secure" }
interface Unit { code: number | null; out: string; err: string }

const hex = (bytes: number): string => randomBytes(bytes).toString("hex");
const clip = (s: string): string => s.replace(/[^\x20-\x7e]+/g, " ").trim().slice(0, SETUP_ERROR_WHY_MAX);
/** The engine's and the door's own refusal line; anything else they printed is dropped. */
const refusal = (err: string): string | undefined => {
  const line = err.split("\n").filter((l) => /^(refused|setup): /.test(l)).at(-1);
  return line === undefined ? undefined : clip(line.replace(/^(refused|setup): /, "")) || undefined;
};

// The service manager expands `$VAR` in a unit's command; `$$` is a literal `$` on every systemd
// version (`--expand-environment=no` needs 254: not on Debian 12 or Ubuntu 22.04).
export const unitArg = (a: string): string => a.replaceAll("$", "$$$$");

export function createSetupService(d: SetupServiceDeps): SetupService {
  const spawn = d.spawn ?? nodeSpawn;
  const env = d.env ?? process.env;
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
  const dir = join(d.dataDir, "setup");
  const planned = new Map<string, Planned>();
  let writing: Promise<void> | undefined; // the one run that changes something
  let jobBefore: string | undefined; // the job file's id when that run took the slot
  let reads: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let signing = false;
  // a restart during apply kills the waiting systemd-run before it can remove its request (the engine has read it by then)
  try { for (const f of readdirSync(dir)) if (/^request-[0-9a-f]{16}\.json$/.test(f)) rmSync(join(dir, f), { force: true }); } catch { /* no setup folder yet */ }

  // --- files ------------------------------------------------------------------------------
  const read = (path: string, max: number): string | undefined => {
    try {
      const st = lstatSync(path);
      return st.isFile() && st.size <= max ? readFileSync(path, "utf8") : undefined;
    } catch { return undefined; }
  };
  const write = (name: string, text: string): string => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const path = join(dir, name);
    const temp = `${path}.${hex(4)}.tmp`;
    writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
    return path;
  };

  const readDraft = (): SetupDraft | null => parseSetupDraft(read(join(dir, "draft.json"), SETUP_DRAFT_MAX_BYTES) ?? "") ?? null;
  const writeDraft = (draft: SetupDraft): SetupDraft => {
    const text = JSON.stringify(draft);
    if (parseSetupDraft(text) === undefined) throw new Error("draft");
    write("draft.json", text);
    return draft;
  };
  const readJob = (): SetupJob | null => parseSetupJob(read(join(dir, "job.json"), SETUP_JOB_MAX_BYTES) ?? "") ?? null;

  const json = (path: string, max: number): unknown => {
    try { return JSON.parse(read(path, max) ?? ""); } catch { return undefined; }
  };
  const installed = (): SetupFeatureId[] => {
    const f = (json(join(d.configDir, "install.json"), 64 * 1024) as { features?: unknown } | undefined)?.features;
    return typeof f === "object" && f !== null ? SETUP_FEATURES.filter((id) => Object.hasOwn(f, id)) : [];
  };
  const hasInstall = (): boolean => {
    try { const st = lstatSync(join(d.configDir, "install.json")); return st.isFile() && !st.isSymbolicLink(); } catch { return false; }
  };
  /** The values of config.json the draft can hold; one the strict rules refuse is left out, not guessed. */
  const current = (): SetupAnswers => {
    const values = wizardValues(json(d.configPath, 1024 * 1024)) ?? {};
    return Object.fromEntries(Object.entries(values).filter(([k, v]) => validSetupAnswers({ [k]: v }) !== undefined)) as SetupAnswers;
  };
  /** [r2 sec2/rev4] only answers config.json cannot hold survive a rerun; config-removed values do not come back. */
  const carryOf = (a: SetupAnswers): SetupAnswers => {
    const out: SetupAnswers = {};
    for (const [k, v] of Object.entries(a)) {
      if (k === "workingDir" || k === "defaultModel" || k === "core.herdrVersionOk" || k === "core.linger" || k.startsWith("team.")) (out as Record<string, unknown>)[k] = v;
    }
    return out;
  };
  /** What check, plan and the sessions work on: the draft, else what is installed (not stored). */
  const basis = (): { features: SetupFeatureId[]; answers: SetupAnswers } => {
    const draft = readDraft();
    return draft === null ? { features: installed(), answers: current() } : { features: draft.features, answers: draft.answers };
  };
  const workingDir = (answers: SetupAnswers): string => answers.workingDir ?? join(d.home, "projects"); // the engine's default

  const wizardSessions = (): SetupSessions => {
    const s = json(join(dir, "sessions.json"), 4096) as SetupSessions | undefined;
    return {
      ...(typeof s?.signIn === "string" && SETUP_SIGNIN_SESSION_RE.test(s.signIn) ? { signIn: s.signIn } : {}),
      ...(typeof s?.check === "string" && SETUP_CHECK_SESSION_RE.test(s.check) ? { check: s.check } : {}),
    };
  };
  const keepSessions = (s: SetupSessions): void => { write("sessions.json", JSON.stringify(s)); };

  // --- answers ----------------------------------------------------------------------------
  const catalogue = async (): Promise<SetupTeamCatalog | undefined> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), CATALOGUE_WAIT_MS).unref(); });
    const ask = async (): Promise<SetupTeamCatalog | undefined> => {
      const [roles, leadModel] = await Promise.all([d.catalogue.catalog(), d.catalogue.leadModel()]);
      if (roles === null || leadModel === undefined) return undefined;
      // [b4-r e2e fault 4] before the team apply the personas are not installed yet, so the
      // script reports every role unavailable; the wizard reads them from the release itself
      const releasePersonas = d.cfg.teamSetupDir === undefined ? join(d.root, "team-setup", "personas") : undefined;
      const availableInRelease = (persona: string): boolean => {
        if (!SETUP_PERSONA_RE.test(persona)) return false;
        try { const st = lstatSync(join(releasePersonas!, `${persona}.md`)); return st.isFile() && !st.isSymbolicLink(); } catch { return false; }
      };
      return {
        leadModel,
        roles: roles.map((r) => ({
          key: r.key, persona: r.persona, model: r.model, thinking: r.thinking as SetupTeamCatalog["roles"][number]["thinking"],
          tab: r.tab, lane: r.lane,
          available: releasePersonas === undefined ? r.available : availableInRelease(r.persona),
          access: r.access ?? "write",
        })),
      };
    };
    try { return await Promise.race([ask(), late]); } catch { return undefined; } finally { clearTimeout(timer); }
  };

  const state = async (): Promise<SetupStateAnswer> => {
    const teamCatalog = await catalogue();
    const draft = readDraft();
    const sessions = wizardSessions();
    const wd = workingDir(draft?.answers ?? {});
    const cfgPort = (json(d.configPath, 1024 * 1024) as { port?: unknown } | undefined)?.port;
    const port = typeof cfgPort === "number" && Number.isInteger(cfgPort) && cfgPort >= 1 && cfgPort <= 65535 ? cfgPort : 8787;
    const out: SetupStateAnswer = {
      t: "setup.state", draft, installed: installed(), port,
      ...(Object.keys(sessions).length > 0 ? { sessions } : {}),
      ...(SETUP_PATH_RE.test(wd) ? { workingDir: wd } : {}),
    };
    // a catalogue the page would refuse must not cost the whole state
    const full = teamCatalog === undefined ? out : { ...out, teamCatalog };
    return parseSetupStateAnswer(JSON.stringify(full)) === undefined ? out : full;
  };

  // --- the engine -------------------------------------------------------------------------
  const command = (bin: string, args: string[], deadlineMs: number | undefined, max: number): Promise<Unit> =>
    new Promise((resolve) => {
      let child: ChildProcess;
      let out = "";
      let err = "";
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (code: number | null): void => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve({ code, out, err });
      };
      try {
        child = spawn(bin, args, { env: childEnv(env), stdio: ["ignore", "pipe", "pipe"] });
      } catch {
        return finish(null);
      }
      child.on("error", () => finish(null));
      child.on("close", (code) => finish(code));
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (s: string) => { if (out.length <= max) out += s; });
      child.stderr?.on("data", (s: string) => { err = (err + s).slice(-8192); });
      if (deadlineMs !== undefined) {
        timer = setTimeout(() => { finish(null); child.kill("SIGKILL"); }, deadlineMs);
        timer.unref();
      }
    });

  /** `read`: check and plan, one JSON line back. `run`: apply and fix, which may restart this service. */
  const unit = async (kind: "read" | "run", request: SetupRequest, max: number): Promise<Unit> => {
    const text = JSON.stringify(request);
    if (parseSetupRequest(text) === undefined) return { code: null, out: "", err: "" };
    const file = write(`request-${hex(8)}.json`, text);
    const node = dirname(d.nodeExec ?? process.execPath);
    const path = d.cfg.sessionPath.split(":").includes(node) ? d.cfg.sessionPath : `${node}:${d.cfg.sessionPath}`;
    const setenv = [`PATH=${path}`, `HOME=${d.home}`, `HERDR_WEBUI_CONFIG=${d.configPath}`, ...["XDG_CONFIG_HOME", "XDG_RUNTIME_DIR"].flatMap((k) => (env[k] !== undefined ? [`${k}=${env[k]}`] : []))];
    const args = [
      "--user", "--collect", "--quiet", `--unit=herdr-webui-setup-${kind}-${hex(4)}`,
      ...(kind === "read" ? ["--pipe", "-p", `RuntimeMaxSec=${READ_DEADLINE_MS / 1000 + 10}`] : []), "--wait",
      ...setenv.map((v) => `--setenv=${v}`),
      ...["/bin/bash", join(d.root, "deploy", "setup.sh"), `wizard-${request.op}`, "--request", file].map(unitArg),
    ];
    try {
      return await command(d.cfg.systemdRunBin, args, kind === "read" ? READ_DEADLINE_MS + 5_000 : undefined, max);
    } finally {
      rmSync(file, { force: true });
    }
  };

  /** A run unit that is still active (also one from before a restart); undefined = could not tell. */
  const runUnitActive = async (): Promise<boolean | undefined> => {
    const r = await command(d.cfg.systemctlBin, ["--user", "list-units", "--type=service", "--state=activating,active,deactivating,reloading", "--no-legend", "--plain", "herdr-webui-setup-run-*"], 10_000, 4096);
    return r.code === 0 ? r.out.trim() !== "" : undefined;
  };

  /** check and plan go one after the other; while a run changes things they are refused. */
  const reading = async <T>(fn: () => Promise<T>): Promise<T | "busy"> => {
    if (writing !== undefined) {
      // only this run's own job, already ended, is worth waiting for: the unit is just leaving
      const job = readJob();
      if (job === null || job.id === jobBefore || job.state === "running") return "busy";
      await writing;
    }
    if (queued >= READS_QUEUED_MAX) return "busy";
    queued++;
    const run = reads.then(fn);
    reads = run.catch(() => {});
    try { return await run; } finally { queued--; }
  };

  /** Takes the one write slot. `prepare` may refuse; else it returns the work that goes on in the background. */
  const writingRun = async (prepare: () => Promise<(() => Promise<void>) | undefined>): Promise<"busy" | undefined> => {
    if (writing !== undefined) return "busy";
    let release!: () => void;
    writing = new Promise<void>((r) => { release = () => { writing = undefined; r(); }; });
    jobBefore = readJob()?.id;
    let work: (() => Promise<void>) | undefined;
    try {
      if (await runUnitActive() === true) return "busy";
      await reads;
      work = await prepare();
    } finally {
      if (work === undefined) release();
    }
    if (work !== undefined) void work().catch(() => d.audit.log("setup_error", { where: "run" })).finally(release);
    return undefined;
  };

  const plan = async (p: Planned): Promise<{ plan: SetupPlan } | { why?: string | undefined }> => {
    const r = await unit("read", { v: 1, op: "plan", features: p.features, answers: p.answers, ...(p.scope !== undefined ? { scope: p.scope } : {}) }, SETUP_PLAN_MAX_BYTES);
    const answer = r.code === 0 ? parseSetupPlanAnswer(r.out.trim()) : undefined;
    return answer === undefined ? { why: refusal(r.err) } : { plan: answer.plan };
  };

  /** "Finish securing" only for someone who is on the new https address right now: it is proven to work. */
  const atNewAddress = (answers: SetupAnswers, origin: string): boolean => {
    const url = answers["origin.url"];
    if (url === undefined || !url.startsWith("https://")) return false;
    try { return new URL(url).origin === origin; } catch { return false; }
  };
  const NOT_THERE = "open setup at the new https address and sign in there first";

  // --- the wizard's sessions --------------------------------------------------------------
  // the lifecycle takes a real path only (no symlink on the way)
  const cwd = (): string => {
    for (const dir of [workingDir(basis().answers), d.home]) {
      try { if (statSync(dir).isDirectory()) return realpathSync(dir); } catch { /* not there yet */ }
    }
    return d.home;
  };

  /** The session's pi pane, waiting for it to be idle; one that stays busy (a dialog) is returned as such. */
  const waitForPi = async (name: string): Promise<{ pane: string; instance: string; gen: string; idle: boolean } | undefined> => {
    const off = d.hub.onTree(name, () => {}); // keeps the session watched
    try {
      let seen: { pane: string; instance: string; gen: string; idle: boolean } | undefined;
      for (let i = 0; i < PI_WAIT_MS / PI_POLL_MS; i++) {
        const tree = d.hub.tree(name);
        const p = tree === undefined ? undefined : Object.values(tree.panes).find((x) => x.agent === "pi" && x.gen !== undefined);
        seen = p === undefined ? undefined : { pane: p.paneId, instance: tree!.instance, gen: p.gen!, idle: p.status === "idle" };
        if (seen?.idle === true) return seen;
        await sleep(PI_POLL_MS);
      }
      return seen;
    } finally {
      off();
    }
  };

  /** The lifecycle has a cooldown between operations; wait for it, never skip it. */
  const patiently = async (op: () => Promise<void>): Promise<string | undefined> => {
    for (let i = 0; ; i++) {
      try { await op(); return undefined; } catch (err) {
        const code = (err as Error).message;
        if ((code !== "limit" && code !== "busy") || i >= 20) return code;
        await sleep(500);
      }
    }
  };
  /** Only a name this wizard made (the callers read it from its own file). True when it is gone. */
  const remove = async (name: string, fp: string): Promise<boolean> => {
    await patiently(() => d.lifecycle.stopSession(name, name, fp)); // a stopped one refuses: delete says what is true
    const code = await patiently(() => d.lifecycle.deleteSession(name, name, fp));
    return code === undefined || code === "not_found";
  };

  const testSession = async (fp: string): Promise<void> => {
    const job: SetupJob = {
      v: 1, id: hex(8), op: "fix", fix: "test-session", state: "running",
      steps: [{ label: "Start the test session", state: "running" }, { label: "Wait for pi", state: "pending" }, { label: "Stop and delete it", state: "pending" }],
      startedAt: now(), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 },
    };
    const save = (): void => { write("job.json", JSON.stringify(job)); };
    const step = (i: number, s: "running" | "done" | "failed" | "skipped"): void => { job.steps[i]!.state = s; save(); };
    save();
    const name = `setup-check-${hex(4)}`;
    keepSessions({ ...wizardSessions(), check: name });
    let why: string | undefined;
    try {
      const req = { name, cwd: cwd() };
      const code = await patiently(() => d.lifecycle.newSession(req, () => {}, fp));
      if (code !== undefined) throw new Error(code);
      step(0, "done");
      step(1, "running");
      if ((await waitForPi(name))?.idle !== true) { why = "pi did not become ready"; step(1, "failed"); }
      else step(1, "done");
    } catch (err) {
      why = `the session could not be started (${clip((err as Error).message)})`;
      step(0, "failed");
      step(1, "skipped");
    }
    step(2, "running");
    const gone = await remove(name, fp);
    step(2, gone ? "done" : "failed");
    if (gone) { const { check: _gone, ...rest } = wizardSessions(); keepSessions(rest); }
    else why ??= `the session ${name} could not be removed`;
    job.state = why === undefined ? "done" : "failed";
    job.endedAt = now();
    if (why === undefined) job.report.done.push("The test session started pi and was removed again.");
    else job.report.failed.push({ feature: "core", why });
    save();
  };

  // --- the messages -----------------------------------------------------------------------
  const handlers = async (m: SetupClientMsg, conn: SetupConn, error: (code: SetupErrorCode, why?: string) => void): Promise<void> => {
    switch (m.t) {
      case "setup.get": {
        const draft = readDraft();
        // only the "Run setup again" link makes a draft; one that is still open is resumed,
        // unless config.json or install.json changed after it ([r2 rev7])
        if (m.rerun === true) {
          let resume = false;
          if (draft !== null && draft.finished !== true) {
            resume = true;
            try {
              const dm = statSync(join(dir, "draft.json")).mtimeMs;
              for (const path of [d.configPath, join(d.configDir, "install.json")]) {
                try { if (statSync(path).mtimeMs > dm) resume = false; } catch { /* missing */ }
              }
            } catch { resume = false; }
          }
          if (!resume) {
            // [b4-r 6 / r2 sec2] keep only what config.json cannot hold; config values win
            const prev = carryOf(draft?.answers ?? {});
            writeDraft({ v: 1, rev: (draft?.rev ?? 0) + 1, step: 1, rerun: true, features: installed(), answers: { ...prev, ...current() } });
          }
        }
        return conn.send(await state());
      }
      case "setup.save": {
        const draft = readDraft();
        // [b4-r 1] a machine with an install.json never starts a draft by a plain save;
        // only setup.get {rerun:true} (or setup.sh web) may create one there
        if ((draft === null || draft.finished === true) && hasInstall()) return error("bad_request", "no draft is open: use Run setup again to start one");
        if (m.rev !== (draft?.rev ?? 0)) return error("rev");
        writeDraft({ v: 1, rev: m.rev + 1, step: m.step, features: m.features, answers: m.answers, ...(draft?.rerun === true ? { rerun: true as const } : {}) });
        return conn.send(await state());
      }
      case "setup.check": {
        const r = await reading(() => unit("read", { v: 1, op: "check", ...basis() }, SETUP_CHECK_MAX_BYTES));
        if (r === "busy") return error("busy");
        const answer = r.code === 0 ? parseSetupCheckAnswer(r.out.trim()) : undefined;
        return answer === undefined ? error("failed", refusal(r.err)) : conn.send(answer);
      }
      case "setup.plan": {
        const p: Planned = { ...basis(), ...(m.scope !== undefined ? { scope: m.scope } : {}) };
        if (p.scope === "secure" && !atNewAddress(p.answers, conn.origin)) return error("confirm", NOT_THERE);
        const r = await reading(() => plan(p));
        if (r === "busy") return error("busy");
        if (!("plan" in r)) return error("failed", r.why);
        planned.delete(r.plan.hash);
        planned.set(r.plan.hash, p);
        if (planned.size > PLANS_KEPT) planned.delete(planned.keys().next().value!);
        return conn.send({ t: "setup.plan", plan: r.plan });
      }
      case "setup.apply": {
        const p = planned.get(m.plan); // what was reviewed, from memory: the draft may have moved on
        if (p === undefined) return error("changed");
        if (p.scope === "secure" && !atNewAddress(p.answers, conn.origin)) return error("confirm", NOT_THERE);
        const busy = await writingRun(async () => {
          // planned once more, so a change or a missing consent is named (the run itself only has an exit code)
          const again = await plan(p);
          if (!("plan" in again)) { error("failed", again.why); return undefined; }
          if (again.plan.hash !== m.plan) { error("changed"); return undefined; }
          if (!again.plan.consents.every((c) => m.consent.includes(c.token))) { error("consent"); return undefined; }
          d.audit.log("setup_apply", { consent: m.consent.join(","), scope: p.scope ?? "all" }, conn.fp);
          if (p.scope === "secure") write(DROP_MARKER, "");
          return () => engineRun({ v: 1, op: "apply", features: p.features, answers: p.answers, hash: m.plan, consent: m.consent, ...(p.scope !== undefined ? { scope: p.scope } : {}) }, error);
        });
        return busy === undefined ? undefined : error("busy");
      }
      case "setup.fix": {
        const busy = await writingRun(async () => {
          d.audit.log("setup_fix", { fix: m.id }, conn.fp);
          if (m.id === "test-session") return () => testSession(conn.fp);
          const request: SetupRequest = m.id === "permissions"
            ? { v: 1, op: "fix", id: "permissions", index: (m as { index: number }).index, confirm: true }
            : { v: 1, op: "fix", id: m.id, confirm: true };
          return () => engineRun(request, error);
        });
        return busy === undefined ? undefined : error("busy");
      }
      case "setup.job": {
        const job = readJob();
        const interrupted = job?.state === "running" && writing === undefined && await runUnitActive() === false;
        // [r2 rev5] offer restore whenever rollback.json exists and no run is active;
        // a refused apply or a fix replacing job.json cannot hide it
        let rollbackFile = false;
        try { const st = lstatSync(join(dir, "rollback.json")); rollbackFile = st.isFile() && !st.isSymbolicLink(); } catch { /* none */ }
        const restorable = rollbackFile && writing === undefined && await runUnitActive() === false;
        const baseJob: SetupJob | null = job === null ? null : (() => {
          const { restorable: _stale, ...rest } = job;
          return rest;
        })();
        const outJob = baseJob !== null && restorable ? { ...baseJob, restorable: true as const } : baseJob;
        return conn.send({ t: "setup.job", job: outJob, ...(interrupted ? { interrupted: true as const } : {}), ...(restorable ? { restore: true as const } : {}) });
      }
      case "setup.auth": {
        const reply = await d.models.get();
        const a = basis().answers;
        const md = d.modelDefault?.();
        const chosen = md?.mode === "model" ? md.ref : undefined;
        const def = reply.state === "ok" ? reply.list.default : undefined;
        const piDefault = def !== undefined && def.p !== "unknown" && def.id !== "unknown" ? `${def.p}/${def.id}` : undefined;
        // [lc130-s1b] chosen Relay default and pi's listed default first, then the old answer and team models
        const prefer = [...new Set([chosen, piDefault, a.defaultModel, ...Object.values(a["team.models"] ?? {})].filter((x): x is string => x !== undefined))];
        const modelsProblem = reply.state === "ok" && reply.problem === "models_json";
        const providers = await d.providers.rows(m.providers, reply.state === "ok" ? reply.list : undefined, prefer, {
          ...(reply.state === "ok" && reply.extensions !== undefined ? { extensions: reply.extensions } : {}),
          ...(modelsProblem ? { modelsProblem: true as const } : {}),
        });
        return conn.send({ t: "setup.auth", providers, ...(modelsProblem ? { problem: "models_json" as const } : {}) });
      }
      case "setup.test": {
        const reply = await d.models.get();
        const kind = m.kind ?? "reply";
        const r = await d.providers.test(m.model, reply.state === "ok" ? reply.list : undefined, kind);
        if (!r.ok) return error(r.code, r.why);
        d.audit.log("setup_test", { model: m.model, kind, result: r.word }, conn.fp);
        return conn.send({ t: "setup.test", model: m.model, kind, result: r.result, word: r.word, ...(r.ms !== undefined ? { ms: r.ms } : {}) });
      }
      case "setup.signin": {
        if (signing) return error("busy");
        signing = true;
        try {
          const id = m.provider;
          // `/login <unknown>` opens a list of OTHER providers (P3); claude-bridge uses its own program's login
          const reply = await d.models.get();
          const facts = providerFacts(id);
          let known = id !== "claude-bridge" && (facts?.signIn === "pi"
            || (reply.state === "ok" && reply.list.providers.some((p) => p.p === id)) || d.providers.extensionDir(id) !== undefined || (reply.state === "ok" && reply.extensions?.includes(id) === true));
          if (!known && id !== "claude-bridge") known = ["signed_in", "not_signed_in"].includes(await d.providers.authStatus(id));
          if (!known) return error("not_found", id === "claude-bridge" ? "sign in with the claude program itself" : "pi does not know this provider");
          let name = wizardSessions().signIn;
          if (name === undefined || !d.hub.sessions().some((s) => s.name === name && s.state === "running")) {
            if (name !== undefined) await remove(name, conn.fp);
            name = `setup-${hex(4)}`;
            keepSessions({ ...wizardSessions(), signIn: name });
            const req = { name, cwd: cwd() };
            const code = await patiently(() => d.lifecycle.newSession(req, () => {}, conn.fp));
            if (code !== undefined) return error("failed", `the sign-in session could not be started (${clip(code)})`);
          }
          const pi = await waitForPi(name);
          if (pi === undefined) {
            // without pi it is of no use: the next try makes a fresh one
            if (await remove(name, conn.fp)) { const { signIn: _gone, ...rest } = wizardSessions(); keepSessions(rest); }
            return error("failed", "pi did not start in the sign-in session");
          }
          // refused while pi shows a dialog or holds a draft: the page then goes to the terminal, where it can be finished
          if (pi.idle && d.hub.promptGate(name, pi.pane, pi.instance, pi.gen).ok) {
            d.audit.log("setup_signin", { provider: id }, conn.fp);
            try { await d.hub.prompt(name, pi.pane, pi.instance, pi.gen, `/login ${id}`); }
            catch (err) { if ((err as Error).message !== "draft") return error("failed", "pi did not take the sign-in command"); }
          }
          return conn.send(await state());
        } finally {
          signing = false;
        }
      }
      case "setup.finish": {
        const draft = readDraft();
        const answers = { ...(draft?.answers ?? current()) };
        delete answers["setup.intent"];
        writeDraft({ v: 1, rev: (draft?.rev ?? 0) + 1, step: 8 as SetupStep, finished: true, ...(draft?.rerun === true ? { rerun: true as const } : {}), features: draft?.features ?? installed(), answers });
        let deleted = 0;
        if (m.deleteSessions === true) {
          const left: SetupSessions = {};
          for (const [key, name] of Object.entries(wizardSessions()) as [keyof SetupSessions, string][]) {
            if (await remove(name, conn.fp)) deleted++;
            else left[key] = name;
          }
          keepSessions(left);
        }
        d.audit.log("setup_finish", { deleted }, conn.fp);
        return conn.send(await state());
      }
    }
  };

  /** apply and fix: the page follows job.json; only a run that left no job of its own is reported here. */
  const engineRun = async (request: SetupRequest, error: (code: SetupErrorCode, why?: string) => void): Promise<void> => {
    const before = readJob()?.id;
    const r = await unit("run", request, 4096);
    if (r.code !== 0 && readJob()?.id === before) error("failed", refusal(r.err) ?? "the setup run failed");
  };

  return {
    async handle(m, conn) {
      const error = (code: SetupErrorCode, why?: string): void => conn.send({ t: "setup.error", code, ref: m.t, ...(why !== undefined ? { why: clip(why) } : {}) });
      try {
        await handlers(m, conn, error);
      } catch {
        d.audit.log("setup_error", { where: m.t }); // never the exception's text: it can carry a path or a value
        error("failed");
      }
    },
    async idle() {
      while (writing !== undefined) await writing;
    },
  };
}
