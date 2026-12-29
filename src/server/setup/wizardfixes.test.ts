// [w99197bf0-b3b] wizard-fix: fixed installables (exact version, public registry, scripts
// off), herdr's pi integration, S8 permissions by index (stale/unsafe refused) and
// restore-config; versions in package.json; team release without .git; no free text.
import { tmpDir } from "../testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETUP_INSTALLABLES, parseSetupJob, parseSetupRequest, type SetupRequest } from "../../shared/setup.ts";
import { realFs, type Ctx, type RunOpts, type RunResult } from "./types.ts";
import { findTool, packageInstalled, runWizardFix } from "./wizardfixes.ts";
import { runWizardCheck } from "./wizard.ts";
import { main } from "./cli.ts";

const UID = process.getuid?.() ?? 1000;
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const writeExec = (path: string, body: string): void => { writeFileSync(path, body, { mode: 0o755 }); chmodSync(path, 0o755); };
const writeFile = (path: string, content: string, mode = 0o600): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
};

interface Fx {
  root: string; home: string; configDir: string; dataDir: string; setupDir: string; repo: string;
  tools: string; herdr: string; pi: string; out: string[]; err: string[]; runs: RunOpts[];
  ctx: Ctx; setRunner(fn: (o: RunOpts) => Partial<RunResult>): void;
}

function mkFx(): Fx {
  const root = tmpDir("hw-fix-");
  dirs.push(root);
  chmodSync(root, 0o700);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o755 }); chmodSync(home, 0o755);
  const configDir = join(home, ".config", "herdr-webui");
  const dataDir = join(home, ".local", "share", "herdr-webui");
  const setupDir = join(dataDir, "setup");
  mkdirSync(configDir, { recursive: true, mode: 0o700 }); chmodSync(configDir, 0o700);
  mkdirSync(setupDir, { recursive: true, mode: 0o700 }); chmodSync(join(home, ".local", "share"), 0o700); chmodSync(dataDir, 0o700); chmodSync(setupDir, 0o700);
  const repo = join(root, "repo");
  mkdirSync(join(repo, "dist", "web"), { recursive: true }); chmodSync(repo, 0o755); chmodSync(join(repo, "dist"), 0o755); chmodSync(join(repo, "dist", "web"), 0o755);
  mkdirSync(join(repo, "dist", "web", "assets"), { recursive: true }); chmodSync(join(repo, "dist", "web", "assets"), 0o755);
  writeFileSync(join(repo, "dist", "web", "index.html"), "<!doctype html><html><body><script src=\"/assets/app.js\"></script></body></html>\n", { mode: 0o644 });
  writeFileSync(join(repo, "dist", "web", "assets", "app.js"), "console.log(1);\n", { mode: 0o644 });
  const tools = join(home, "tools");
  mkdirSync(tools, { mode: 0o755 }); chmodSync(tools, 0o755);
  const herdr = join(tools, "herdr");
  const pi = join(tools, "pi");
  writeExec(herdr, "#!/bin/sh\necho 'herdr 0.9.5'\n");
  writeExec(pi, "#!/bin/sh\nexit 0\n");
  writeExec(join(tools, "npm"), "#!/bin/sh\necho '10.0.0'\n");
  const runs: RunOpts[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let custom: ((o: RunOpts) => Partial<RunResult>) | undefined;
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: UID,
    env: { HOME: home, PATH: `${tools}:/usr/bin:/bin`, XDG_RUNTIME_DIR: `/run/user/${UID}` },
    fs: realFs(),
    runner: {
      probe: async (o) => { runs.push(o); const v = custom?.(o) ?? {}; return { code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {}, ...v }; },
      apply: async (o) => { runs.push(o); const v = custom?.(o) ?? {}; return { code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {}, ...v }; },
    },
    prompt: { interactive: false, ask: async () => undefined } as never,
    bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/usr/bin/bash", systemctl: "/usr/bin/systemctl", git: "/usr/bin/git" },
    now: () => 1_700_000_000_000,
    fetch: (async (u: string | URL | Request) => {
      const url = String(u);
      return new Response(url.endsWith(".js") ? "console.log(1);\n" : "<!doctype html><html><body><script src=\"/assets/app.js\"></script></body></html>\n", { status: 200 });
    }) as unknown as typeof fetch,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), isTty: false },
    flags: { command: "wizard-fix", yes: false, features: undefined, noFeatures: false, acceptRisk: [], dryRun: false, noStart: false, noRestart: false, pull: "ask", force: false, pulled: false, help: false, request: join(setupDir, "request.json") },
    answers: {}, consent: new Set(), state: { euid: UID, refuse: [], verifyPollMs: 0 }, lockHeld: true, dryRun: false,
  };
  return { root, home, configDir, dataDir, setupDir, repo, tools, herdr, pi, out, err: err as unknown as string[], runs, ctx, setRunner: (fn) => { custom = fn; } };
}

const fixReq = (o: Record<string, unknown>): Extract<SetupRequest, { op: "fix" }> => {
  const req = parseSetupRequest(JSON.stringify({ v: 1, op: "fix", confirm: true, ...o }));
  assert.ok(req !== undefined && req.op === "fix", `valid fix request (${JSON.stringify(o)})`);
  return req as Extract<SetupRequest, { op: "fix" }>;
};

test("fix requests: unknown id, missing confirm or free text are refused before anything runs", async () => {
  const fx = mkFx();
  assert.equal(parseSetupRequest(JSON.stringify({ v: 1, op: "fix", id: "install-evil", confirm: true })), undefined);
  assert.equal(parseSetupRequest(JSON.stringify({ v: 1, op: "fix", id: "install-pi" })), undefined);
  assert.equal(parseSetupRequest(JSON.stringify({ v: 1, op: "fix", id: "permissions", index: 0, confirm: true, path: "/tmp/x" })), undefined);
  const unknown = await runWizardFix(fx.ctx, { v: 1, op: "fix", id: "install-evil", confirm: true } as never);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.exit, 1);
  const noConfirm = await runWizardFix(fx.ctx, { v: 1, op: "fix", id: "install-pi" } as never);
  assert.equal(noConfirm.ok, false);
  assert.equal(fx.runs.length, 0, "no command ran");
  assert.equal(existsSync(join(fx.setupDir, "job.json")), false, "no job written");
});

test("install-pi: npm into ~/.local, exact version, public registry, scripts off, progress job", async () => {
  const fx = mkFx();
  const r = await runWizardFix(fx.ctx, fixReq({ id: "install-pi" }));
  assert.equal(r.exit, 0, r.why);
  assert.ok(r.job !== undefined);
  assert.equal(r.job.op, "fix");
  assert.equal(r.job.fix, "install-pi", "job.json names the fix");
  assert.equal(r.job.state, "done");
  assert.ok(r.job.report.done.some((s) => s === "pi 1.12.0 installed"));
  assert.equal(fx.runs.length, 1);
  const run = fx.runs[0]!;
  const inst = SETUP_INSTALLABLES.pi;
  assert.ok(run.argv.includes("install") && run.argv.includes("-g"));
  const prefix = run.argv.indexOf("--prefix");
  assert.ok(prefix > 0 && run.argv[prefix + 1] === join(fx.home, ".local"));
  assert.ok(run.argv.includes("--ignore-scripts"));
  assert.ok(run.argv.includes(`--registry=${inst.registry}`));
  assert.ok(run.argv.includes(`${inst.packageName}@${inst.version}`));
  assert.equal(run.network, true);
  assert.equal(run.cwd, fx.home);
  const jobRaw = readFileSync(join(fx.setupDir, "job.json"), "utf8");
  assert.ok(parseSetupJob(jobRaw) !== undefined, "job.json satisfies the shared strict parser");
  const leftovers = readdirSync(fx.setupDir).filter((n) => n.startsWith(".fix-npm-"));
  assert.deepEqual(leftovers, [], "private npmrc dir cleaned up");
});

test("install-pi-*: pi install npm:<pkg>@<version>, scripts off and public registry in env, version mismatch in check", async () => {
  for (const id of ["install-pi-intercom", "install-pi-claude-bridge", "install-pi-ollama-cloud"] as const) {
    const fx = mkFx();
    const r = await runWizardFix(fx.ctx, fixReq({ id }));
    assert.equal(r.exit, 0, r.why);
    assert.equal(fx.runs.length, 1);
    const run = fx.runs[0]!;
    const pkgId = id === "install-pi-intercom" ? "pi-intercom" : id === "install-pi-claude-bridge" ? "pi-claude-bridge" : "pi-ollama-cloud";
    const inst = SETUP_INSTALLABLES[pkgId];
    assert.deepEqual(run.argv, [fx.pi, "install", `npm:${inst.packageName}@${inst.version}`]);
    assert.equal(run.env?.npm_config_ignore_scripts, "true");
    assert.equal(run.env?.NPM_CONFIG_IGNORE_SCRIPTS, "true");
    assert.equal(run.env?.npm_config_registry, inst.registry);
    assert.equal(run.env?.NPM_CONFIG_REGISTRY, inst.registry);
    assert.ok(typeof run.env?.npm_config_userconfig === "string" && run.env.npm_config_userconfig.startsWith(fx.setupDir), "owner npmrc bypassed");
    assert.equal(run.cwd, fx.home);
    assert.equal(run.network, true);
    assert.ok(r.job?.report.done.some((s) => s === `${inst.name} ${inst.version} installed`));
  }
  // [F2 review] the installed package's version is read from package.json, not only its existence
  const fx = mkFx();
  const pj = join(fx.home, ".pi", "agent", "npm", "node_modules", "pi-intercom", "package.json");
  writeFile(pj, JSON.stringify({ name: "pi-intercom", version: "0.18.0" }));
  assert.equal(await packageInstalled(fx.ctx, "pi-intercom"), false, "wrong version is not installed");
  writeFile(pj, JSON.stringify({ name: "pi-intercom", version: SETUP_INSTALLABLES["pi-intercom"].version }));
  assert.equal(await packageInstalled(fx.ctx, "pi-intercom"), true);
  writeFile(pj, "not json");
  assert.equal(await packageInstalled(fx.ctx, "pi-intercom"), false);
});

test("install failure: job failed, no raw command output in job or error", async () => {
  const fx = mkFx();
  fx.setRunner((o) => o.argv.includes("install") ? { code: 1, stderr: "SECRET_STDERR_OUTPUT\n" } : {});
  const r = await runWizardFix(fx.ctx, fixReq({ id: "install-pi-intercom" }));
  assert.notEqual(r.exit, 0);
  assert.equal(r.job?.state, "failed");
  assert.ok(r.job !== undefined);
  const dump = JSON.stringify(r.job);
  assert.ok(!dump.includes("SECRET_STDERR_OUTPUT"), "raw stderr never reaches the job");
  assert.ok(!(r.why ?? "").includes("SECRET_STDERR_OUTPUT"));
  assert.ok(parseSetupJob(readFileSync(join(fx.setupDir, "job.json"), "utf8")) !== undefined);
});

test("herdr-integration-pi: trusted herdr runs herdr integration install pi", async () => {
  const fx = mkFx();
  const r = await runWizardFix(fx.ctx, fixReq({ id: "herdr-integration-pi" }));
  assert.equal(r.exit, 0, r.why);
  assert.equal(fx.runs.length, 1);
  assert.deepEqual(fx.runs[0]!.argv, [fx.herdr, "integration", "install", "pi"]);
  assert.equal(fx.runs[0]!.network, false);
  assert.ok(r.job?.report.done.some((s) => /integration/.test(s)));
  // untrusted configured path is refused, no command
  const fx2 = mkFx();
  writeFile(join(fx2.configDir, "config.json"), JSON.stringify({ herdrBin: join(fx2.root, "bad", "herdr") }));
  const r2 = await runWizardFix(fx2.ctx, fixReq({ id: "herdr-integration-pi" }));
  assert.equal(r2.ok, false);
  assert.equal(fx2.runs.length, 0);
  assert.equal(r2.job?.state, "failed", "[b4-r 10] refused fix writes a failed job");
  assert.match(r2.job?.report.failed[0]?.why ?? "", /not a trusted executable/);
});

const checkReq = (answers: Record<string, unknown>): Extract<SetupRequest, { op: "check" }> => {
  const req = parseSetupRequest(JSON.stringify({ v: 1, op: "check", features: ["core"], answers }));
  assert.ok(req !== undefined && req.op === "check");
  return req as Extract<SetupRequest, { op: "check" }>;
};

test("[lc130-b1] missing Claude Bridge and Ollama Cloud read optional, unless a chosen model or preset needs them", { timeout: 60_000 }, async () => {
  const items = async (fx: Fx, answers: Record<string, unknown> = {}): Promise<Map<string, { state?: string; text?: string }>> => {
    const chk = await runWizardCheck(fx.ctx, checkReq(answers));
    assert.ok(chk.ok, chk.ok ? "" : chk.why);
    if (!chk.ok) return new Map();
    return new Map(chk.answer.items.map((i) => [i.id, { state: i.state, text: i.text }]));
  };
  const settingsOf = (fx: Fx, s: unknown): void => writeFile(join(fx.configDir, "settings.json"), JSON.stringify(s));
  // nothing chosen: both optional, pi-intercom still a need
  {
    const fx = mkFx();
    const by = await items(fx);
    assert.equal(by.get("pi-claude-bridge")?.state, "optional");
    assert.equal(by.get("pi-claude-bridge")?.text, "pi-claude-bridge is not installed (optional)");
    assert.equal(by.get("pi-ollama-cloud")?.state, "optional");
    assert.equal(by.get("pi-ollama-cloud")?.text, "pi-ollama-cloud is not installed (optional)");
    assert.equal(by.get("pi-intercom")?.state, "attention");
    assert.match(by.get("pi-intercom")?.text ?? "", /teams need it/);
  }
  // a chosen default model needs its package only
  {
    const fx = mkFx();
    const by = await items(fx, { defaultModel: "claude-bridge/claude-sonnet-5-6" });
    assert.equal(by.get("pi-claude-bridge")?.state, "attention");
    assert.equal(by.get("pi-claude-bridge")?.text, "pi-claude-bridge is not installed");
    assert.equal(by.get("pi-ollama-cloud")?.state, "optional");
  }
  // a saved Relay default model needs its package
  {
    const fx = mkFx();
    settingsOf(fx, { modelDefault: { mode: "model", ref: "ollama-cloud/glm-5.3-flash" } });
    const by = await items(fx);
    assert.equal(by.get("pi-ollama-cloud")?.state, "attention");
    assert.equal(by.get("pi-claude-bridge")?.state, "optional");
  }
  // a saved preset whose roles all carry explicit models needs only those packages
  {
    const fx = mkFx();
    settingsOf(fx, { teamPresets: [{ name: "Claude pair", roles: ["backend"], models: { lead: "claude-bridge/claude-opus-5-6", backend: "claude-bridge/claude-sonnet-5-6" } }] });
    const by = await items(fx);
    assert.equal(by.get("pi-claude-bridge")?.state, "attention");
    assert.equal(by.get("pi-ollama-cloud")?.state, "optional");
  }
  // a saved preset with role defaults needs both packages
  {
    const fx = mkFx();
    settingsOf(fx, { teamPresets: [{ name: "Team", roles: ["backend"] }] });
    const by = await items(fx);
    assert.equal(by.get("pi-claude-bridge")?.state, "attention");
    assert.equal(by.get("pi-ollama-cloud")?.state, "attention");
  }
  // a chosen wizard team preset needs both packages; a chosen team model needs its own
  {
    const fx = mkFx();
    const by = await items(fx, { "team.preset": "full" });
    assert.equal(by.get("pi-claude-bridge")?.state, "attention");
    assert.equal(by.get("pi-ollama-cloud")?.state, "attention");
  }
  {
    const fx = mkFx();
    const by = await items(fx, { "team.models": { backend: "ollama-cloud/deepseek-v4.1-flash:1214" } });
    assert.equal(by.get("pi-ollama-cloud")?.state, "attention");
    assert.equal(by.get("pi-claude-bridge")?.state, "optional");
  }
  // [lc130-b2] a saved default that is pi or a model means role defaults never use the built-in mix
  {
    const fx = mkFx();
    settingsOf(fx, { modelDefault: { mode: "pi" } });
    const by = await items(fx, { "team.preset": "pair" });
    assert.equal(by.get("pi-claude-bridge")?.state, "optional");
    assert.equal(by.get("pi-ollama-cloud")?.state, "optional");
  }
  // an installed team with nothing saved runs the built-in mix and needs both packages
  {
    const fx = mkFx();
    writeFile(join(fx.configDir, "install.json"), JSON.stringify({
      v: 1, installedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", repoCommit: null, prevCommit: null, remoteUrl: null,
      features: { core: { installedAt: "2026-01-01T00:00:00.000Z", fingerprint: {} }, team: { installedAt: "2026-01-01T00:00:00.000Z", fingerprint: {} } },
    }), 0o600);
    const by = await items(fx);
    assert.equal(by.get("pi-claude-bridge")?.state, "attention");
    assert.equal(by.get("pi-ollama-cloud")?.state, "attention");
  }
});

test("S8 permissions: fix only the engine-picked folder, go-w only, non-recursive; unsafe entries and stale index refused", { timeout: 60_000 }, async () => {
  const fx = mkFx();
  const safe = join(fx.home, "safe");
  const unsafe = join(fx.home, "unsafe");
  const child = join(safe, "pi");
  const badChild = join(unsafe, "other");
  mkdirSync(safe, { mode: 0o775 }); chmodSync(safe, 0o775);
  mkdirSync(unsafe, { mode: 0o777 }); chmodSync(unsafe, 0o777);
  writeFile(child, "#!/bin/sh\nexit 0\n", 0o644);
  writeFile(badChild, "x\n", 0o664);
  writeFile(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: fx.herdr, port: 8787 }));
  const chk = await runWizardCheck(fx.ctx, checkReq({ herdrBin: fx.herdr, "core.sessionPath": [safe, unsafe], workingDir: join(fx.home, "projects"), port: 8787, "core.enable": false }));
  assert.ok(chk.ok, chk.ok ? "" : chk.why);
  if (!chk.ok) return;
  const byId = new Map(chk.answer.items.map((i) => [i.id, i]));
  assert.equal((byId.get("folders.0")?.fix as { kind?: string } | undefined)?.kind, "permissions", "safe folder gets the fix button");
  assert.equal(byId.get("folders.1")?.fix, undefined, "unsafe folder lists offenders, no button");
  // old folder list recorded in setup/last-check.json (setup dir existed)
  assert.ok(existsSync(join(fx.setupDir, "last-check.json")));
  const r = await runWizardFix(fx.ctx, fixReq({ id: "permissions", index: 0 }));
  assert.equal(r.exit, 0, r.why);
  assert.equal(statSync(safe).mode & 0o022, 0, "group/other write removed from folder");
  assert.equal(statSync(safe).mode & 0o700, 0o700, "owner permissions kept");
  assert.equal(statSync(child).mode & 0o022, 0, "child untouched (not recursive)");
  assert.equal(statSync(unsafe).mode & 0o022, 0o022, "unsafe folder untouched");
  const rBad = await runWizardFix(fx.ctx, fixReq({ id: "permissions", index: 1 }));
  assert.equal(rBad.ok, false);
  assert.match(rBad.why ?? "", /entries to fix yourself|other/);
  assert.equal(statSync(unsafe).mode & 0o022, 0o022, "unsafe folder still untouched");
  // stale index: the folder list of the last check changed before the fix
  const fx2 = mkFx();
  const a = join(fx2.home, "a"); const b = join(fx2.home, "b"); const c = join(fx2.home, "c");
  for (const d of [a, b, c]) { mkdirSync(d, { mode: 0o777 }); chmodSync(d, 0o777); }
  writeFile(join(fx2.configDir, "config.json"), JSON.stringify({ herdrBin: fx2.herdr, port: 8787 }));
  writeFile(join(fx2.setupDir, "draft.json"), JSON.stringify({ v: 1, rev: 1, step: 2, features: ["core"], answers: { "core.sessionPath": [a, b] } }));
  const chk2 = await runWizardCheck(fx2.ctx, checkReq({ herdrBin: fx2.herdr, "core.sessionPath": [a, b], workingDir: join(fx2.home, "projects"), port: 8787, "core.enable": false }));
  assert.ok(chk2.ok);
  writeFile(join(fx2.setupDir, "draft.json"), JSON.stringify({ v: 1, rev: 2, step: 2, features: ["core"], answers: { "core.sessionPath": [c, a, b] } }));
  const stale = await runWizardFix(fx2.ctx, fixReq({ id: "permissions", index: 0 }));
  assert.equal(stale.ok, false);
  assert.match(stale.why ?? "", /changed since the last check/);
  assert.equal(statSync(c).mode & 0o022, 0o022, "the new folder at the old index is not touched");
  assert.equal(statSync(a).mode & 0o022, 0o022);
  // [b4-r 10] a refused fix writes a failed job with the reason (the service has no --pipe)
  assert.equal(stale.job?.state, "failed");
  assert.equal(stale.job?.fix, "permissions");
  const staleJob = parseSetupJob(readFileSync(join(fx2.setupDir, "job.json"), "utf8"));
  assert.equal(staleJob?.state, "failed");
  assert.match(staleJob?.report.failed[0]?.why ?? "", /changed since the last check/);
});

test("[b4-r 10] a refused fix before the job (npm missing) still writes a failed job with the reason", async () => {
  const fx = mkFx();
  rmSync(join(fx.tools, "npm"), { force: true });
  fx.ctx.bins = { ...fx.ctx.bins, npm: undefined } as unknown as typeof fx.ctx.bins;
  const r = await runWizardFix(fx.ctx, fixReq({ id: "install-pi" }));
  assert.equal(r.ok, false);
  assert.match(r.why ?? "", /npm was not found/i);
  assert.equal(r.job?.state, "failed");
  assert.equal(r.job?.fix, "install-pi");
  const job = parseSetupJob(readFileSync(join(fx.setupDir, "job.json"), "utf8"));
  assert.equal(job?.state, "failed");
  assert.match(job?.report.failed[0]?.why ?? "", /npm was not found/i);
});

const healthyFixRunner = (fx: Fx): void => {
  fx.setRunner((o) => {
    const a = o.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    if (a.includes("herdr") || a.some((x) => x.endsWith("/herdr"))) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
};
const snapOf = (existed: boolean, text: string) => ({ existed, text });

test("[w99197bf0-sec-r P1-1] restore-config restores both snapshot files only from setup/rollback.json, verifies, deletes it; .bak alone refused", async () => {
  const fx = mkFx();
  healthyFixRunner(fx);
  const prevCfg = JSON.stringify({ herdrBin: fx.herdr, port: 8788, host: "127.0.0.1", cookieSecure: true }, null, 2) + "\n";
  const prevInst = JSON.stringify({ v: 1, installedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } } }, null, 2) + "\n";
  writeFile(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: fx.herdr, port: 9001, host: "127.0.0.1" }), 0o600);
  writeFile(join(fx.configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: {} }), 0o600);
  writeFile(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, prevCfg), install: snapOf(true, prevInst) }), 0o600);
  const r = await runWizardFix(fx.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r.exit, 0, `${r.why ?? ""}; ${fx.err.join(" | ")}`);
  assert.equal(readFileSync(join(fx.configDir, "config.json"), "utf8"), prevCfg);
  assert.equal(readFileSync(join(fx.configDir, "install.json"), "utf8"), prevInst, "install.json restored too");
  assert.ok(fx.runs.some((o) => o.argv.includes("restart") && o.argv.includes("herdr-webui")));
  assert.ok(fx.runs.some((o) => o.argv.includes("is-active")), "the restored config was verified");
  assert.equal(r.job?.state, "done");
  assert.ok(!existsSync(join(fx.setupDir, "rollback.json")), "deleted after a good verify");
  // a .bak alone never restores, no command, rollback missing refused
  const fx2 = mkFx();
  writeFile(join(fx2.configDir, "config.json.bak-20260101T000000Z"), prevCfg);
  writeFile(join(fx2.configDir, "config.json"), JSON.stringify({ herdrBin: fx2.herdr, port: 9002, host: "127.0.0.1" }), 0o600);
  const r2 = await runWizardFix(fx2.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r2.ok, false);
  assert.match(r2.why ?? "", /rollback\.json|unfinished apply/);
  assert.equal(fx2.runs.length, 0);
  assert.equal(JSON.parse(readFileSync(join(fx2.configDir, "config.json"), "utf8")).port, 9002);
});

test("[w99197bf0-sec-r P1-1] restore-config refuses the snapshot when container sessions exist (S6) or S9 overlaps", async () => {
  const fx = mkFx();
  healthyFixRunner(fx);
  const prevCfg = JSON.stringify({ herdrBin: fx.herdr, port: 8788, host: "127.0.0.1", cookieSecure: true }, null, 2) + "\n";
  const prevInst = JSON.stringify({ v: 1, installedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: {} }, null, 2) + "\n";
  writeFile(join(fx.configDir, "config.json"), prevCfg, 0o600);
  writeFile(join(fx.configDir, "install.json"), prevInst, 0o600);
  writeFile(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, prevCfg), install: snapOf(true, prevInst) }), 0o600);
  writeFile(join(fx.dataDir, "session-backends.json"), JSON.stringify({ v: 1, sessions: { s1: {} } }), 0o600);
  const r = await runWizardFix(fx.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r.ok, false);
  assert.match(r.why ?? "", /container session/i);
  assert.equal(fx.runs.length, 0, "no restore command ran");
  assert.ok(existsSync(join(fx.setupDir, "rollback.json")), "rollback record stays");
  // S9 overlap in the snapshot config
  const fx2 = mkFx();
  healthyFixRunner(fx2);
  const overlapCfg = JSON.stringify({ herdrBin: fx2.herdr, port: 8788, host: "127.0.0.1", cookieSecure: true, sessionPath: fx2.tools, containers: { enabled: true, roots: [fx2.tools] } }, null, 2) + "\n";
  writeFile(join(fx2.configDir, "config.json"), JSON.stringify({ herdrBin: fx2.herdr, port: 9001, host: "127.0.0.1" }), 0o600);
  writeFile(join(fx2.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, overlapCfg), install: snapOf(true, prevInst) }), 0o600);
  const r2 = await runWizardFix(fx2.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r2.ok, false);
  assert.match(r2.why ?? "", /overlap/i);
  assert.equal(fx2.runs.length, 0);
});


test("[r2 11] restore-config checks S9 against the draft's working folder and refuses when the running processes are unknown", async () => {
  const fx = mkFx();
  healthyFixRunner(fx);
  const prevInst = JSON.stringify({ v: 1, installedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: {} }, null, 2) + "\n";
  const chosen = join(fx.home, "work");
  const cfgProjects = JSON.stringify({ herdrBin: fx.herdr, port: 8788, host: "127.0.0.1", cookieSecure: true, containers: { enabled: true, roots: [join(fx.home, "projects")] } }, null, 2) + "\n";
  writeFile(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: fx.herdr, port: 9001, host: "127.0.0.1" }), 0o600);
  writeFile(join(fx.configDir, "install.json"), prevInst);
  writeFile(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, cfgProjects), install: snapOf(true, prevInst) }), 0o600);
  writeFile(join(fx.setupDir, "draft.json"), JSON.stringify({ v: 1, rev: 1, step: 6, features: ["core"], answers: { workingDir: chosen } }));
  const r = await runWizardFix(fx.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r.exit, 0, `a root under ~/projects does not overlap the chosen folder (${r.why ?? ""}; ${fx.err.join(" | ")})`);
  // the chosen folder itself inside the snapshot roots: overlap refused
  const fx2 = mkFx();
  healthyFixRunner(fx2);
  const cfgChosen = JSON.stringify({ herdrBin: fx2.herdr, port: 8788, host: "127.0.0.1", cookieSecure: true, containers: { enabled: true, roots: [join(fx2.home, "work")] } }, null, 2) + "\n";
  writeFile(join(fx2.configDir, "config.json"), JSON.stringify({ herdrBin: fx2.herdr, port: 9001, host: "127.0.0.1" }), 0o600);
  writeFile(join(fx2.configDir, "install.json"), prevInst);
  writeFile(join(fx2.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, cfgChosen), install: snapOf(true, prevInst) }), 0o600);
  writeFile(join(fx2.setupDir, "draft.json"), JSON.stringify({ v: 1, rev: 1, step: 6, features: ["core"], answers: { workingDir: join(fx2.home, "work") } }));
  const r2 = await runWizardFix(fx2.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r2.ok, false);
  assert.match(r2.why ?? "", /overlap/i);
  // unknown running processes refuse before the restart
  const fx3 = mkFx();
  const prevCfg = JSON.stringify({ herdrBin: fx3.herdr, port: 8788, host: "127.0.0.1", cookieSecure: true }, null, 2) + "\n";
  writeFile(join(fx3.configDir, "config.json"), JSON.stringify({ herdrBin: fx3.herdr, port: 9001, host: "127.0.0.1" }), 0o600);
  writeFile(join(fx3.configDir, "install.json"), prevInst);
  writeFile(join(fx3.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, prevCfg), install: snapOf(true, prevInst) }), 0o600);
  fx3.setRunner((o) => {
    const a = o.argv;
    if (a.includes("show") && a.includes("ControlGroup")) return { code: 1, stdout: "", stderr: "cannot show" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    return { code: 0, stdout: "" };
  });
  const r3 = await runWizardFix(fx3.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r3.ok, false);
  assert.match(r3.why ?? "", /running processes could not be read/i);
  assert.ok(!fx3.runs.some((o) => o.argv.includes("restart")), "no restart when the check is unknown");
  assert.ok(existsSync(join(fx3.setupDir, "rollback.json")), "record kept");
});

test("CLI wizard-fix needs the lock, 0600 request file, op fix and prints one job JSON line", async () => {
  const fx = mkFx();
  const reqPath = join(fx.setupDir, "request.json");
  writeFile(reqPath, JSON.stringify({ v: 1, op: "fix", id: "install-pi", confirm: true }));
  const out: string[] = []; const err: string[] = [];
  const code = await main(["wizard-fix", "--request", reqPath], {
    env: fx.ctx.env, home: fx.home, repo: fx.repo, uid: UID, euid: UID,
    fs: realFs(), runner: fx.ctx.runner, now: () => 1_700_000_000_000, fetch: fx.ctx.fetch,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), isTty: false },
    lockHeld: false,
  });
  assert.notEqual(code, 0, "wizard-fix without the door lock is refused");
  assert.equal(fx.runs.length, 0);
  const code2 = await main(["wizard-fix", "--request", reqPath], {
    env: fx.ctx.env, home: fx.home, repo: fx.repo, uid: UID, euid: UID,
    fs: realFs(), runner: fx.ctx.runner, now: () => 1_700_000_000_000, fetch: fx.ctx.fetch,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), isTty: false },
    lockHeld: true,
  });
  assert.equal(code2, 0, err.join(" | "));
  assert.equal(out.length, 1, "one JSON line");
  assert.equal((JSON.parse(out[0]!) as { t: string }).t, "setup.job");
  assert.equal(fx.runs.filter((r) => r.argv.includes("install")).length, 1, "the install step ran");
  chmodSync(reqPath, 0o644);
  const err2: string[] = [];
  const code3 = await main(["wizard-fix", "--request", reqPath], {
    env: fx.ctx.env, home: fx.home, repo: fx.repo, uid: UID, euid: UID,
    fs: realFs(), runner: fx.ctx.runner, now: () => 1_700_000_000_000, fetch: fx.ctx.fetch,
    io: { out: () => {}, err: (s) => err2.push(s), isTty: false },
    lockHeld: true,
  });
  assert.notEqual(code3, 0);
  assert.match(err2.join("\n"), /0600/);
});


test("[w99197bf0-sec-r P1-3] npm's trusted symlink pi is found and checked; a symlink into a writable folder is refused", async () => {
  const fx = mkFx();
  const localBin = join(fx.home, ".local", "bin");
  mkdirSync(localBin, { recursive: true, mode: 0o755 }); chmodSync(localBin, 0o755);
  symlinkSync(fx.pi, join(localBin, "pi"));
  assert.equal(await findTool(fx.ctx, "pi", [localBin], [], new Map()), join(localBin, "pi"), "trusted symlink accepted");
  const writable = join(fx.home, "writable");
  mkdirSync(writable, { mode: 0o777 }); chmodSync(writable, 0o777);
  const realPi = join(writable, "real-pi");
  writeExec(realPi, "#!/bin/sh\nexit 0\n");
  const badBin = join(fx.home, "bad-bin");
  mkdirSync(badBin, { mode: 0o755 }); chmodSync(badBin, 0o755);
  symlinkSync(realPi, join(badBin, "pi"));
  assert.equal(await findTool(fx.ctx, "pi", [badBin], [], new Map()), undefined, "link into a writable folder refused");
  // the install-pi-intercom fix uses the symlinked pi
  writeFile(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: fx.herdr, port: 8787, sessionPath: localBin }));
  const r = await runWizardFix(fx.ctx, fixReq({ id: "install-pi-intercom" }));
  assert.equal(r.exit, 0, r.why);
  assert.equal(fx.runs.at(-1)!.argv[0], join(localBin, "pi"), "resolved through the trusted symlink");
  // the check accepts the symlink too
  const chk = await runWizardCheck(fx.ctx, checkReq({ herdrBin: fx.herdr, "core.sessionPath": [localBin], port: 8787 }));
  assert.ok(chk.ok, chk.ok ? "" : chk.why);
  if (chk.ok) assert.equal(chk.answer.items.find((i) => i.id === "pi")?.state, "ok", "pi check sees the symlink");
});

test("[w99197bf0-sec-r e2e] herdr-integration-pi follows a trusted herdr symlink and creates ~/.pi/agent/extensions 0700 on an empty HOME", async () => {
  const fx = mkFx();
  const localBin = join(fx.home, ".local", "bin");
  mkdirSync(localBin, { recursive: true, mode: 0o755 }); chmodSync(localBin, 0o755);
  const link = join(localBin, "herdr");
  symlinkSync(fx.herdr, link);
  writeFile(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: link, port: 8787 }));
  const ext = join(fx.home, ".pi", "agent", "extensions");
  assert.ok(!existsSync(ext), "empty HOME starts without the extensions folder");
  let existedAtCall = false;
  let modeAtCall = 0;
  fx.setRunner((o) => {
    if (o.argv.includes("integration")) {
      existedAtCall = existsSync(ext);
      modeAtCall = existedAtCall ? statSync(ext).mode & 0o777 : 0;
    }
    return { code: 0, stdout: "" };
  });
  const r = await runWizardFix(fx.ctx, fixReq({ id: "herdr-integration-pi" }));
  assert.equal(r.exit, 0, r.why);
  assert.equal(fx.runs[0]!.argv[0], link, "the trusted herdr symlink is followed");
  assert.equal(existedAtCall, true, "extensions folder exists before the call");
  assert.equal(modeAtCall, 0o700);
});

test("[w99197bf0-sec-r P2-1] fix permissions checks entries again after chmod and puts the old mode back on a new bad entry", async () => {
  const fx = mkFx();
  const safe = join(fx.home, "safe");
  mkdirSync(safe, { mode: 0o775 }); chmodSync(safe, 0o775);
  writeFile(join(safe, "pi"), "#!/bin/sh\nexit 0\n", 0o755);
  writeFile(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: fx.herdr, port: 8787 }));
  const chk = await runWizardCheck(fx.ctx, checkReq({ herdrBin: fx.herdr, "core.sessionPath": [safe], workingDir: join(fx.home, "projects"), port: 8787, "core.enable": false }));
  assert.ok(chk.ok, chk.ok ? "" : chk.why);
  const base = fx.ctx.fs;
  let planted = false;
  fx.ctx.fs = {
    ...base,
    chmod: async (p: string, mode: number) => {
      await base.chmod(p, mode);
      if (!planted && p === safe && (mode & 0o022) === 0) {
        planted = true;
        writeFileSync(join(safe, "planted"), "x\n", { mode: 0o666 });
        chmodSync(join(safe, "planted"), 0o666);
      }
    },
  };
  const r = await runWizardFix(fx.ctx, fixReq({ id: "permissions", index: 0 }));
  assert.equal(r.ok, false);
  assert.match(r.why ?? "", /planted/);
  assert.equal(statSync(safe).mode & 0o777, 0o775, "old mode put back");
  assert.equal(r.job?.state, "failed");
});

test("[lc125] restore-config keeps a copy of the config.json it overwrites, hand edits included", async () => {
  const fx = mkFx();
  healthyFixRunner(fx);
  const prevCfg = JSON.stringify({ herdrBin: fx.herdr, port: 8788, host: "127.0.0.1" }, null, 2) + "\n";
  const edited = JSON.stringify({ herdrBin: fx.herdr, port: 9001, host: "127.0.0.1", handWritten: true });
  writeFile(join(fx.configDir, "config.json"), edited, 0o600);
  writeFile(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, prevCfg), install: snapOf(false, "") }), 0o600);
  const r = await runWizardFix(fx.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r.exit, 0, r.why ?? "");
  const baks = readdirSync(fx.configDir).filter((n) => /^config\.json\.bak-\d{8}T\d{6}Z$/.test(n));
  assert.equal(baks.length, 1);
  assert.equal(readFileSync(join(fx.configDir, baks[0]!), "utf8"), edited, "the bytes as they were");
  assert.equal(statSync(join(fx.configDir, baks[0]!)).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(fx.configDir, "config.json"), "utf8"), prevCfg);
  assert.ok(r.job?.report?.warnings.some((l) => l.includes(baks[0]!)), "the page names the copy");
});

test("[lc125] restore-config: no copy, no overwrite - a failing copy leaves config.json, the record and no partial file", async () => {
  const fx = mkFx();
  healthyFixRunner(fx);
  const live = JSON.stringify({ herdrBin: fx.herdr, port: 9001, host: "127.0.0.1" });
  writeFile(join(fx.configDir, "config.json"), live, 0o600);
  writeFile(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, JSON.stringify({ herdrBin: fx.herdr, port: 8788, host: "127.0.0.1" })), install: snapOf(false, "") }), 0o600);
  const real = fx.ctx.fs;
  fx.ctx.fs = { ...real, writeNew: async (p, data, mode) => {
    if (!p.includes("config.json.bak-")) return real.writeNew(p, data, mode);
    await real.writeNew(p, "half", mode);
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  } };
  const r = await runWizardFix(fx.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r.ok, false);
  assert.match(r.why ?? "", /copy of config\.json could not be written/);
  assert.equal(readFileSync(join(fx.configDir, "config.json"), "utf8"), live);
  assert.ok(existsSync(join(fx.setupDir, "rollback.json")), "the record stays for the next try");
  assert.deepEqual(readdirSync(fx.configDir).filter((n) => n.includes(".bak-")), []);
});

test("[lc125] restore-config says how to go on when config.json cannot be read", { skip: process.getuid?.() === 0 }, async () => {
  const fx = mkFx();
  healthyFixRunner(fx);
  writeFile(join(fx.configDir, "config.json"), "{}", 0o600);
  chmodSync(join(fx.configDir, "config.json"), 0o000);
  writeFile(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: snapOf(true, JSON.stringify({ herdrBin: fx.herdr, port: 8788 })), install: snapOf(false, "") }), 0o600);
  const r = await runWizardFix(fx.ctx, fixReq({ id: "restore-config" }));
  assert.equal(r.ok, false);
  assert.match(r.why ?? "", /move it out of .* then restore again/);
  assert.doesNotMatch(r.why ?? "", /symlink/);
});
