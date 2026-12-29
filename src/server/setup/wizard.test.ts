// [w99197bf0-b3a] The setup engine: check (read-only, fixed check ids/steps, found folders),
// plan (read-only, consents with risk texts, hash incl. dropped features, scopes herdr/secure),
// apply (re-plan + hash, consent gate, S5 proxy/machine first apply, S9 overlap, job.json
// progress, restart only on config change, rollback of config+install on unhealthy restart,
// killed-run retry, host-team-start refusal) and the CLI/door wiring.
import { tmpDir } from "../testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SETUP_BLOCKING_CHECK_IDS, SETUP_CHECK_IDS, SETUP_CHECK_STEPS, parseSetupJob, parseSetupRequest,
  type SetupRequest,
} from "../../shared/setup.ts";
import { realFs, type Ctx, type RunResult } from "./types.ts";
import { readState, writeState, type InstallState } from "./state.ts";
import { main } from "./cli.ts";
import { runWizardApply, runWizardCheck, runWizardPlan } from "./wizard.ts";
import { tokenFingerprintOf } from "./verify.ts";
import { FEATURES } from "./features.ts";
import { wizardValues } from "./wizardvalues.ts";
import { fakeRunner, type RecordedRun } from "./testkit.ts";

const UID = process.getuid?.() ?? 1000;
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

interface WFx {
  root: string; home: string; configDir: string; dataDir: string; repo: string;
  herdr: string; herdr2: string; tools: string; bin: string; setupDir: string;
  ctx: Ctx; clock: { t: number }; out: string[]; err: string[];
  setRunner(script: (r: RecordedRun) => Partial<RunResult>): void;
  runs(): Array<{ mode: string; argv: readonly string[] }>;
  writeConfig(obj: Record<string, unknown>): void;
  writeInstall(state: InstallState): Promise<void>;
}
const writeExec = (path: string, body: string): void => { writeFileSync(path, body); chmodSync(path, 0o755); };

function mkWFx(): WFx {
  const root = tmpDir("hw-wiz-");
  dirs.push(root);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o755 });
  chmodSync(home, 0o755);
  const configDir = join(home, ".config", "herdr-webui");
  const dataDir = join(home, ".local", "share", "herdr-webui");
  mkdirSync(join(home, "projects"), { mode: 0o755 });
  const setupDir = join(dataDir, "setup");
  const repo = join(root, "repo");
  mkdirSync(join(repo, "dist", "web", "assets"), { recursive: true });
  writeFileSync(join(repo, "dist", "web", "index.html"), "<!doctype html><html><body><script src=\"/assets/app.js\"></script></body></html>\n");
  writeFileSync(join(repo, "dist", "web", "assets", "app.js"), "console.log(1);\n");
  const bin = join(home, "bin");
  const tools = join(home, "tools");
  mkdirSync(bin, { mode: 0o755 }); chmodSync(bin, 0o755);
  mkdirSync(tools, { mode: 0o755 }); chmodSync(tools, 0o755);
  const herdr = join(bin, "herdr");
  const herdr2 = join(tools, "herdr2");
  writeExec(herdr, "#!/bin/sh\necho 'herdr 0.9.5'\n");
  writeExec(herdr2, "#!/bin/sh\necho 'herdr 0.9.5'\n");
  writeExec(join(tools, "pi"), "#!/bin/sh\nexit 0\n");
  writeExec(join(tools, "jq"), "#!/bin/sh\nexit 0\n");
  const out: string[] = [];
  const err: string[] = [];
  const clock = { t: 1_700_000_000_000 };
  type Script = (r: RecordedRun) => Partial<RunResult>;
  let script: Script | undefined;
  const answer = (r: { opts: { argv: readonly string[] } }) => {
    const a = r.opts.argv;
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2") || a[0]?.endsWith("/herdr-link")) return { stdout: "herdr 0.9.5\n" };
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("show") && a.includes("MainPID")) return { stdout: `MainPID=${process.pid}\n` };
    if (a.includes("--version") && a[0]?.endsWith("/npm")) return { stdout: "10.0.0\n" };
    if (a.includes("--version") && a[0] === process.execPath) return { stdout: `${process.version}\n` };
    return { code: 0, stdout: "" };
  };
  const fake = fakeRunner((r) => {
    const s = script?.(r);
    if (s !== undefined && !(s.code === 0 && s.stdout === "" && s.stderr === undefined && s.facts === undefined && s.timedOut === undefined)) return s;
    return answer(r);
  });
  const calls: Array<{ mode: string; argv: readonly string[] }> = [];
  const wrapped = {
    probe: (o: Parameters<typeof fake.runner.probe>[0]) => { calls.push({ mode: "probe", argv: o.argv }); return fake.runner.probe(o); },
    apply: (o: Parameters<typeof fake.runner.apply>[0]) => { calls.push({ mode: "apply", argv: o.argv }); return fake.runner.apply(o); },
  };
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: `${bin}:${tools}:/usr/bin:/bin`, XDG_RUNTIME_DIR: `/run/user/${UID}` };
  const fetchFake = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/assets/app.js")) return new Response("console.log(1);\n", { status: 200 });
    return new Response("<!doctype html><html><body><script src=\"/assets/app.js\"></script></body></html>\n", { status: 200 });
  }) as unknown as typeof fetch;
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: UID, env,
    fs: realFs(), runner: wrapped,
    prompt: { interactive: false, ask: async () => undefined } as never,
    bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/usr/bin/bash", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl", git: "/usr/bin/git" },
    now: () => clock.t, fetch: fetchFake,
    io: { out: (s) => { out.push(s); }, err: (s) => { err.push(s); }, isTty: false },
    flags: { command: "wizard-check", yes: false, features: undefined, noFeatures: false, acceptRisk: [], dryRun: false, noStart: false, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
    answers: {}, consent: new Set(), state: { euid: UID, verifyPollMs: 0 }, lockHeld: true, dryRun: false,
  };
  const fx: WFx = {
    root, home, configDir, dataDir, repo, herdr, herdr2, tools, bin, setupDir, ctx, clock, out, err,
    setRunner: (s) => { script = s; },
    runs: () => calls,
    writeConfig: (obj) => { mkdirSync(configDir, { recursive: true, mode: 0o700 }); chmodSync(configDir, 0o700); writeFileSync(join(configDir, "config.json"), JSON.stringify(obj, null, 2) + "\n", { mode: 0o600 }); },
    writeInstall: async (state) => { mkdirSync(configDir, { recursive: true, mode: 0o700 }); chmodSync(configDir, 0o700); await writeState(realFs(), join(configDir, "install.json"), state); },
  };
  return fx;
}

const planReq = (features: string[], answers: Record<string, unknown>, scope?: "herdr" | "secure"): Extract<SetupRequest, { op: "plan" }> => {
  const raw = { v: 1, op: "plan", features, answers, ...(scope !== undefined ? { scope } : {}) };
  const req = parseSetupRequest(JSON.stringify(raw));
  assert.ok(req !== undefined && req.op === "plan", `valid plan request (${JSON.stringify(raw)})`);
  return req as Extract<SetupRequest, { op: "plan" }>;
};
const applyReq = (o: { features: string[]; answers: Record<string, unknown>; hash: string; consent: string[]; scope?: "herdr" | "secure" }): Extract<SetupRequest, { op: "apply" }> => {
  const raw = { v: 1, op: "apply", ...o };
  const req = parseSetupRequest(JSON.stringify(raw));
  assert.ok(req !== undefined && req.op === "apply", `valid apply request (${JSON.stringify(raw)})`);
  return req as Extract<SetupRequest, { op: "apply" }>;
};
const checkReq = (features: string[], answers: Record<string, unknown>): Extract<SetupRequest, { op: "check" }> => {
  const req = parseSetupRequest(JSON.stringify({ v: 1, op: "check", features, answers }));
  assert.ok(req !== undefined && req.op === "check");
  return req as Extract<SetupRequest, { op: "check" }>;
};
const fileText = (p: string): string => readFileSync(p, "utf8");
/** [b4-r 8] scopes and reruns now require an install.json (a hand-made install must be adopted first). */
const seedInstall = async (fx: WFx, features: InstallState["features"] = { core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} } }): Promise<void> => {
  await fx.writeInstall({ v: 1, installedAt: "2026-12-28T00:00:00Z", updatedAt: "2026-12-28T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features });
};

test("check: emits the fixed ids and steps, found tool folders, and writes nothing", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const beforeRoot = existsSync(fx.configDir);
  const r = await runWizardCheck(fx.ctx, checkReq(["core"], {}));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.equal(r.answer.t, "setup.check");
  const byId = new Map(r.answer.items.map((i) => [i.id, i]));
  for (const id of SETUP_BLOCKING_CHECK_IDS) {
    const it = byId.get(id);
    assert.ok(it !== undefined, `blocking check ${id} is emitted`);
    if (it !== undefined) assert.equal(it.step, SETUP_CHECK_STEPS.system);
  }
  for (const id of [SETUP_CHECK_IDS.herdrVersion, SETUP_CHECK_IDS.pi, SETUP_CHECK_IDS.herdrIntegrationPi, SETUP_CHECK_IDS.piIntercom, SETUP_CHECK_IDS.piClaudeBridge, SETUP_CHECK_IDS.piOllamaCloud]) {
    const it = byId.get(id);
    assert.ok(it !== undefined, `check ${id} is emitted`);
    if (it !== undefined) assert.equal(it.step, id.startsWith("pi-") ? SETUP_CHECK_STEPS.packages : SETUP_CHECK_STEPS.herdr);
  }
  assert.equal(byId.get(SETUP_CHECK_IDS.herdrVersion)?.state, "ok");
  assert.equal(byId.get(SETUP_CHECK_IDS.pi)?.state, "ok");
  assert.equal(byId.get(SETUP_CHECK_IDS.herdrIntegrationPi)?.state, "attention");
  assert.equal(byId.get(SETUP_CHECK_IDS.herdrIntegrationPi)?.fix?.kind, "fix");
  assert.ok(r.answer.folders !== undefined && r.answer.folders.includes(fx.tools), `found folders listed (${JSON.stringify(r.answer.folders)})`);
  assert.equal(existsSync(fx.configDir), beforeRoot, "check creates no config dir/files");
  assert.equal(existsSync(fx.dataDir), false, "check creates no data dir/draft/job");
  assert.equal(existsSync(fx.setupDir), false);
});

test("plan: read-only; consents with risk texts; dropped features are part of the hash", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const answers = {
    herdrBin: fx.herdr, "core.sessionPath": [fx.tools], workingDir: join(fx.home, "projects"),
    "core.linger": true, "core.enable": true,
    "origin.url": "https://hw.example.org", "origin.proxy": "other-machine", "origin.host": "100.64.1.2",
  };
  const req = planReq(["core", "origin"], answers);
  const r = await runWizardPlan(fx.ctx, req);
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.match(r.plan.hash, /^[0-9a-f]{64}$/);
  assert.equal(r.plan.restart, true);
  assert.deepEqual(r.plan.consents.map((c) => c.token).sort(), ["lan-bind", "linger"], "consents collected");
  assert.ok(r.plan.consents.find((c) => c.token === "linger")!.risk.includes("linger"), "linger risk text");
  assert.ok(r.plan.consents.find((c) => c.token === "lan-bind")!.risk.includes("allowExternalBind"), "lan-bind risk text");
  assert.ok(r.plan.steps.some((s) => s.command?.includes("deploy/install.sh")), "steps in plain words with command details");
  assert.ok(r.plan.steps.some((s) => s.label === "ensure the working folder"));
  assert.equal(existsSync(fx.configDir), false, "plan writes nothing");
  assert.equal(existsSync(fx.dataDir), false, "plan creates no draft/job");
  // dropped feature (team without .git) changes the hash even when steps/config are the same
  const coreOnly = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  const withDropped = await runWizardPlan(fx.ctx, planReq(["core", "team"], { ...answers, "core.linger": false }));
  const coreOnlyNoLinger = await runWizardPlan(fx.ctx, planReq(["core"], { ...answers, "core.linger": false }));
  assert.ok(coreOnly.ok && withDropped.ok && coreOnlyNoLinger.ok);
  if (!coreOnly.ok || !withDropped.ok || !coreOnlyNoLinger.ok) return;
  assert.ok(withDropped.plan.dropped.some((d) => d.feature === "team"), `team dropped (${JSON.stringify(withDropped.plan.dropped)})`);
  assert.equal(withDropped.plan.steps.map((s) => s.label).join("|"), coreOnlyNoLinger.plan.steps.map((s) => s.label).join("|"), "same steps");
  assert.notEqual(withDropped.plan.hash, coreOnlyNoLinger.plan.hash, "a dropped feature is part of the plan hash");
  assert.notEqual(coreOnly.plan.hash, coreOnlyNoLinger.plan.hash, "another answer = another hash");
});

test("apply: wrong hash writes nothing; missing consent is refused with nothing written", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const answers = { "origin.url": "https://hw.example.org", "origin.proxy": "same-host" };
  const planned = await runWizardPlan(fx.ctx, planReq(["origin"], answers));
  assert.ok(planned.ok);
  if (!planned.ok) return;
  const wrong = await runWizardApply(fx.ctx, applyReq({ features: ["origin"], answers, hash: "0".repeat(64), consent: [] }));
  assert.equal(wrong.ok, false);
  assert.equal(wrong.exit, 1);
  assert.match(wrong.why ?? "", /Something changed, review again/);
  assert.equal(existsSync(fx.configDir), false, "wrong hash writes nothing");
  assert.equal(wrong.job?.state, "failed", "wrong hash writes a failed job with the reason");
  assert.equal(wrong.job?.op, "apply");
  assert.match(wrong.job?.report.failed[0]?.why ?? "", /Something changed, review again/);
  const wrongJobFile = parseSetupJob(fileText(join(fx.setupDir, "job.json")));
  assert.equal(wrongJobFile?.state, "failed", "the service can read the reason from job.json without --pipe");

  const coreAnswers = { herdrBin: fx.herdr, "core.linger": true, "core.enable": true };
  const corePlan = await runWizardPlan(fx.ctx, planReq(["core"], coreAnswers));
  assert.ok(corePlan.ok);
  if (!corePlan.ok) return;
  assert.ok(corePlan.plan.consents.some((c) => c.token === "linger"));
  const noConsent = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers: coreAnswers, hash: corePlan.plan.hash, consent: [] }));
  assert.equal(noConsent.ok, false);
  assert.equal(noConsent.exit, 2, "missing consent = exit 2");
  assert.match(noConsent.why ?? "", /linger|consent|risk/i);
  assert.equal(existsSync(fx.configDir), false, "missing consent writes nothing");
  assert.equal(noConsent.job?.state, "failed", "missing consent writes a failed job with the reason");
  assert.match(noConsent.job?.report.failed[0]?.why ?? "", /linger|consent|risk/i);
});

test("apply: a proxy on another machine sets cookieSecure:true in the first apply and writes progress to job.json", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const answers = { "origin.url": "https://hw.example.org", "origin.proxy": "other-machine", "origin.host": "10.1.2.3", port: 18787 };
  const planned = await runWizardPlan(fx.ctx, planReq(["origin"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["origin"], answers, hash: planned.plan.hash, consent: ["lan-bind"] }));
  assert.equal(r.exit, 0, `apply ok (${r.why ?? ""}; err ${fx.err.join(" | ")})`);
  assert.equal(r.job?.state, "done");
  const cfg = JSON.parse(fileText(join(fx.configDir, "config.json"))) as Record<string, unknown>;
  assert.equal(cfg.cookieSecure, true, "S5: proxy on another machine sets cookieSecure:true in the first apply");
  assert.equal(cfg.host, "10.1.2.3");
  assert.equal(cfg.allowExternalBind, true);
  assert.deepEqual(cfg.allowedOrigins, ["https://hw.example.org"]);
  const jobText = fileText(join(fx.setupDir, "job.json"));
  const job = parseSetupJob(jobText);
  assert.ok(job !== undefined, "job.json is a strict valid job");
  if (job !== undefined) {
    assert.equal(job.state, "done");
    assert.ok(job.steps.some((s) => s.label === "write the origin config" && s.state === "done"), "step progress recorded");
    assert.ok(job.steps.some((s) => s.label === "restart the service" && s.state === "done"));
    assert.ok(job.steps.some((s) => s.label === "verify the service" && s.state === "done"));
    assert.ok(job.report.done.some((d) => d.includes("config.json written")));
  }
  assert.ok(!jobText.includes("lan-bind"), "job.json never carries consent tokens or risk texts");
  assert.ok(fx.runs().some((x) => x.mode === "apply" && x.argv.includes("restart")), "restarted after config change");
});

test("apply: rollback stays down -> failed with terminal command, files restored", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const oldCfg = { herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(oldCfg);
  const oldState: InstallState = { v: 1, installedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } } };
  await fx.writeInstall(oldState);
  const cfgBytes = fileText(join(fx.configDir, "config.json"));
  const instBytes = fileText(join(fx.configDir, "install.json"));
  // the service stays inactive through the rollback -> verification fails
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("is-active")) return { stdout: "inactive\n", code: 3 };
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.exit, 3, `verification failure exit 3 (${r.why ?? ""})`);
  assert.equal(r.job?.state, "failed", "a rollback that does not verify is failed, not rolled_back");
  assert.match(r.why ?? "", /still down/i);
  assert.match(r.why ?? "", /systemctl --user status herdr-webui/);
  assert.equal(fileText(join(fx.configDir, "config.json")), cfgBytes, "config.json restored byte for byte");
  assert.equal(fileText(join(fx.configDir, "install.json")), instBytes, "install.json restored byte for byte");
  const job = parseSetupJob(fileText(join(fx.setupDir, "job.json")));
  assert.equal(job?.state, "failed");
  assert.ok(job?.report.done.some((d) => d.includes("restored")), "report names the restore");
  assert.ok(job?.report.failed.some((f) => /still down|verification|restart/i.test(f.why)), "reason recorded");
  assert.ok(existsSync(join(fx.setupDir, "rollback.json")), "[r2 design] a rollback that did not verify keeps the record for a retry");
});

test("apply: rollback verifies on the old config -> rolled_back (P1-4)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] });
  await fx.writeInstall({ v: 1, installedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } } });
  let activeCalls = 0;
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("is-active")) { activeCalls += 1; return activeCalls === 1 ? { stdout: "inactive\n", code: 3 } : { stdout: "active\n", code: 0 }; }
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.exit, 3, r.why ?? "");
  assert.equal(r.job?.state, "rolled_back", "service healthy after rollback -> rolled_back");
  assert.ok(activeCalls >= 2, "the rollback verification polled the service");
  assert.ok(r.job?.report?.warnings.some((l) => /is kept as config\.json\.bak-/.test(l)), "[lc125] the automatic rollback names its copy");
  assert.ok(!existsSync(join(fx.setupDir, "rollback.json")), "good rollback clears rollback.json");
});

test("apply: a killed run (config already written, job running) is retried with the same hash and finishes the restart", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] });
  await seedInstall(fx);
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  // simulate the kill right after config.json was written: config already has the new value,
  // job.json is still "running", no install update happened yet
  fx.writeConfig({ herdrBin: fx.herdr2, cookieSecure: false, allowedOrigins: [] });
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(fx.setupDir, "job.json"), JSON.stringify({
    v: 1, id: "0123456789abcdef", op: "apply", state: "running",
    steps: [{ label: "write the herdr and tool folder config", state: "done" }],
    startedAt: fx.clock.t,
    report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 },
  }) + "\n", { mode: 0o600 });
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.exit, 0, `retry succeeds (${r.why ?? ""}; err ${fx.err.join(" | ")})`);
  assert.equal(r.job?.state, "done");
  assert.ok(fx.runs().some((x) => x.mode === "apply" && x.argv.includes("restart")), "the retry finishes the restart");
  const cfg = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { herdrBin: string };
  assert.equal(cfg.herdrBin, fx.herdr2);
});

test("apply: a host team start refuses the restart before anything is written", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const oldCfg = { herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(oldCfg);
  await seedInstall(fx);
  const cfgBytes = fileText(join(fx.configDir, "config.json"));
  const base = realFs();
  fx.ctx.fs = {
    ...base,
    readFile: async (p: string): Promise<string> => {
      if (p.endsWith("/cgroup.procs")) return "123\n";
      if (p === "/proc/123/cmdline") return "bash\u0000herdr-team-full.sh\u0000";
      return base.readFile(p);
    },
  };
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=/user.slice/test.scope\n" };
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.ok, false);
  assert.equal(r.exit, 1);
  assert.match(r.why ?? "", /host team start/i);
  assert.equal(fileText(join(fx.configDir, "config.json")), cfgBytes, "config untouched");
  assert.ok(!fx.runs().some((x) => x.mode === "apply" && x.argv.includes("restart")), "no restart");
});

test("S9: an overlap between container roots and tool folders / herdr folder / working folder is refused on the merged config (also a rerun)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.tools, "sub"), { mode: 0o755 });
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [], containers: { roots: [fx.tools] } });
  await seedInstall(fx);
  // tool folder inside a container root
  const r1 = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr, "core.sessionPath": [join(fx.tools, "sub")] }, "herdr"));
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.match(r1.why, /overlap/i);
  // herdr binary folder == container root
  const r2 = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr2 }, "herdr"));
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.match(r2.why, /overlap/i);
  // working folder inside a container root, on a rerun of another feature
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [], containers: { roots: [join(fx.home, "projects")] } });
  const r3 = await runWizardPlan(fx.ctx, planReq(["origin"], { "origin.url": "https://hw.example.org", "origin.proxy": "same-host" }));
  assert.equal(r3.ok, false);
  if (!r3.ok) assert.match(r3.why, /overlap/i);
});

test("scope secure: plans only cookieSecure:true and applies it by hash", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: ["https://hw.example.org"] });
  await seedInstall(fx);
  const answers = { herdrBin: fx.herdr };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "secure"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.deepEqual(planned.plan.config.map((c) => c.key), ["cookieSecure"], "only cookieSecure in the secure plan");
  assert.equal(planned.plan.config[0]!.old, "false");
  assert.equal(planned.plan.config[0]!.new, "true");
  assert.equal(planned.plan.steps.length, 1);
  assert.equal(planned.plan.consents.length, 0);
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "secure" }));
  assert.equal(r.exit, 0, `secure apply ok (${r.why ?? ""}; err ${fx.err.join(" | ")})`);
  const cfg = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { cookieSecure: boolean; allowedOrigins: string[] };
  assert.equal(cfg.cookieSecure, true);
  assert.deepEqual(cfg.allowedOrigins, ["https://hw.example.org"], "no other key touched");
  assert.ok(fx.runs().some((x) => x.mode === "apply" && x.argv.includes("restart")));
});

test("scope herdr: plans and applies only herdrBin/tool folders; core reads the answer core.sessionPath", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [], port: 9123 });
  await seedInstall(fx);
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr2, "core.sessionPath": [fx.tools] }, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.deepEqual(planned.plan.config.map((c) => c.key).sort(), ["herdrBin", "sessionPath"], "only herdr path and tool folders");
  assert.ok(planned.plan.steps.length === 1, "one config step");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers: { herdrBin: fx.herdr2, "core.sessionPath": [fx.tools] }, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.exit, 0, r.why ?? fx.err.join(" | "));
  const cfg = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { herdrBin: string; sessionPath: string; port: number };
  assert.equal(cfg.herdrBin, fx.herdr2);
  assert.equal(cfg.sessionPath, fx.tools);
  assert.equal(cfg.port, 9123, "unrelated key untouched");
});

test("CLI: wizard-check runs without a lock/--yes and prints one strict JSON line", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 });
  chmodSync(fx.dataDir, 0o700); chmodSync(fx.setupDir, 0o700);
  const reqPath = join(fx.setupDir, "request.json");
  writeFileSync(reqPath, JSON.stringify({ v: 1, op: "check", features: ["core"], answers: {} }), { mode: 0o600 });
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["wizard-check", "--request", reqPath], {
    env: fx.ctx.env, home: fx.home, repo: fx.repo, uid: UID, euid: UID,
    fs: realFs(), runner: fx.ctx.runner, now: () => fx.clock.t, fetch: fx.ctx.fetch,
    io: { out: (s) => out.push(s), err: (s) => err.push(s), isTty: false },
    lockHeld: false,
  });
  assert.equal(code, 0, `exit 0 (err: ${err.join(" | ")})`);
  assert.equal(out.length, 1, "one line on stdout");
  const parsed = JSON.parse(out[0]!) as { t: string; items: unknown[]; folders?: string[] };
  assert.equal(parsed.t, "setup.check");
  assert.ok(Array.isArray(parsed.items) && parsed.items.length > 0);
  assert.ok(Array.isArray(parsed.folders));
  // wizard-check needs a request file; a 0644 request is refused (untrusted)
  chmodSync(reqPath, 0o644);
  const err2: string[] = [];
  const code2 = await main(["wizard-check", "--request", reqPath], {
    env: fx.ctx.env, home: fx.home, repo: fx.repo, uid: UID, euid: UID,
    fs: realFs(), runner: fx.ctx.runner, now: () => fx.clock.t, fetch: fx.ctx.fetch,
    io: { out: () => {}, err: (s) => err2.push(s), isTty: false },
    lockHeld: false,
  });
  assert.notEqual(code2, 0);
  assert.match(err2.join("\n"), /0600/);
});

// --- [w99197bf0-b3c] rerun: current values, changed features, turning off ------------

const installOf = (features: InstallState["features"]): InstallState => ({
  v: 1, installedAt: "2026-12-28T00:00:00Z", updatedAt: "2026-12-28T00:00:00Z",
  repoCommit: null, prevCommit: null, remoteUrl: null, features,
});

const coreFpOf = async (fx: WFx): Promise<Record<string, unknown>> => (await FEATURES.core!.fingerprint(fx.ctx).catch(() => ({}))) as Record<string, unknown>;

test("[b3c] rerun: installed and unchanged = no step (secured origin and two-stage same-host cookie)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = {
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`,
    allowedOrigins: ["https://hw.example.org"], host: "127.0.0.1", allowExternalBind: false, cookieSecure: true,
  };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: { tokenFp: "12345678" } },
    origin: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const answers = wizardValues(cfg)!;
  assert.equal(answers["access.mode"], "same-host");
  const r = await runWizardPlan(fx.ctx, planReq(["core", "origin"], answers));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.deepEqual(r.plan.steps, [], "unchanged installed features have no step");
  assert.deepEqual(r.plan.config, [], "no config change");
  assert.equal(r.plan.restart, false);
  assert.equal(fileText(join(fx.configDir, "config.json")), JSON.stringify(cfg, null, 2) + "\n", "plan wrote nothing");
  // stage 1 of same-host (cookieSecure still false): still unchanged, no step
  const staged = { ...cfg, cookieSecure: false };
  fx.writeConfig(staged);
  const r2 = await runWizardPlan(fx.ctx, planReq(["core", "origin"], wizardValues(staged)!));
  assert.ok(r2.ok, r2.ok ? "" : r2.why);
  if (!r2.ok) return;
  assert.deepEqual(r2.plan.steps, [], "two-stage same-host unchanged = no step");
});

test("[b3c] rerun: unchanged claude, team and containers have no step even when their files are absent and herdr is not on PATH", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const teamDir = join(fx.home, ".local", "share", "herdr-team-setup");
  const cfg = {
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`,
    host: "127.0.0.1", allowExternalBind: false, cookieSecure: false,
    claudeCredentialsFile: join(fx.home, ".claude", ".credentials.json"), teamSetupDir: teamDir,
    containers: { enabled: true, roots: [join(fx.home, "containers")], image: "localhost/herdr-webui-agent" },
  };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    claude: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    team: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    containers: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const r = await runWizardPlan(fx.ctx, planReq(["core", "claude", "team", "containers"], wizardValues(cfg)!));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.deepEqual(r.plan.steps, [], "unchanged features have no step");
  assert.deepEqual(r.plan.dropped, [], "nothing is dropped when nothing was changed");
});

test("[b3c] rerun: changed core writes only its config step, core never rebuilds", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = {
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`,
    allowedOrigins: ["https://hw.example.org"], host: "127.0.0.1", allowExternalBind: false, cookieSecure: true,
  };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    origin: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const answers = { ...wizardValues(cfg)!, port: 9000 };
  const r = await runWizardPlan(fx.ctx, planReq(["core", "origin"], answers));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.equal(r.plan.steps.length, 1, `only the config step (${JSON.stringify(r.plan.steps)})`);
  assert.equal(r.plan.steps[0]!.label, "write config.json");
  assert.equal(r.plan.steps[0]!.command, undefined, "no command runs");
  assert.ok(r.plan.config.some((c) => c.key === "port" && c.old === "8787" && c.new === "9000"));
  assert.equal(r.plan.restart, true);
  const ap = await runWizardApply(fx.ctx, applyReq({ features: ["core", "origin"], answers, hash: r.plan.hash, consent: [] }));
  assert.equal(ap.ok, true, ap.why);
  assert.equal(ap.job?.state, "done");
  const out = JSON.parse(fileText(join(fx.configDir, "config.json"))) as Record<string, unknown>;
  assert.equal(out.port, 9000);
  assert.deepEqual(out.allowedOrigins, ["https://hw.example.org"], "unchanged installed origin stays configured");
  const cmds = fx.runs().filter((x) => x.mode === "apply").map((x) => x.argv.join(" "));
  assert.ok(!cmds.some((c) => /npm|install\.sh|enable/.test(c)), `core never rebuilds/restarts enable (${cmds.join(" | ")})`);
});

test("[b3c] rerun: changed feature config only; its installer runs when missing/stale", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.repo, ".git"), { mode: 0o755 });
  const { SOURCES } = await import("./sources.ts");
  for (const rel of SOURCES.team) {
    const abs = join(fx.repo, "team-setup", rel);
    mkdirSync(join(abs, ".."), { recursive: true, mode: 0o755 });
    writeFileSync(abs, `${rel} fixture\n`);
  }
  const oldTeam = join(fx.home, "team-old");
  mkdirSync(oldTeam, { recursive: true, mode: 0o755 });
  writeFileSync(join(oldTeam, "DEPLOYED_FROM"), "from abcdefg\n");
  fx.ctx.bins.herdr = fx.herdr;
  const cfg = {
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin:/bin`,
    host: "127.0.0.1", allowExternalBind: false, cookieSecure: false, teamSetupDir: oldTeam,
  };
  fx.writeConfig(cfg);
  const fp = await FEATURES.team!.fingerprint(fx.ctx);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    team: { installedAt: "2026-12-28T00:00:00Z", fingerprint: fp },
  }));
  const answers = wizardValues(cfg)!;
  const fresh = await runWizardPlan(fx.ctx, planReq(["core", "team"], answers));
  assert.ok(fresh.ok, fresh.ok ? "" : fresh.why);
  if (!fresh.ok) return;
  assert.deepEqual(fresh.plan.steps.map((s) => s.label), ["point the config at the team setup dir"], "config change with a current artifact = config only");
  // missing artifact (DEPLOYED_FROM gone) -> the installer steps come back
  rmSync(oldTeam, { recursive: true, force: true });
  const missing = await runWizardPlan(fx.ctx, planReq(["core", "team"], answers));
  assert.ok(missing.ok, missing.ok ? "" : missing.why);
  if (!missing.ok) return;
  const labels = missing.plan.steps.map((s) => s.label);
  assert.ok(labels.includes("install the team scripts"), `installer runs when the artifact is missing (${labels.join(" | ")})`);
  assert.ok(labels.includes("point the config at the team setup dir"));
  // stale fingerprint (artifact present, sources differ) -> installer steps too
  mkdirSync(oldTeam, { recursive: true, mode: 0o755 });
  writeFileSync(join(oldTeam, "DEPLOYED_FROM"), "from abcdefg\n");
  const staleFp = { ...fp, sources: "0000000000000000" };
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    team: { installedAt: "2026-12-28T00:00:00Z", fingerprint: staleFp },
  }));
  const stale = await runWizardPlan(fx.ctx, planReq(["core", "team"], answers));
  assert.ok(stale.ok, stale.ok ? "" : stale.why);
  if (!stale.ok) return;
  assert.ok(stale.plan.steps.some((s) => s.label === "install the team scripts"), "installer runs when stale");
});

test("[b3c] turn off origin, ollama, claude, team and containers: unset only managed keys, hand-written keys survive, files stay", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const ollama = join(fx.home, "ollama.key");
  const claude = join(fx.home, "claude.json");
  const oldTeam = join(fx.home, "team-old");
  const containersRoot = join(fx.home, "containers");
  writeFileSync(ollama, "fake-key\n", { mode: 0o600 });
  writeFileSync(claude, "{}\n", { mode: 0o600 });
  mkdirSync(oldTeam, { recursive: true, mode: 0o755 });
  writeFileSync(join(oldTeam, "DEPLOYED_FROM"), "from abcdefg\n");
  mkdirSync(containersRoot, { recursive: true, mode: 0o755 });
  const cfg = {
    sessionNamePrefix: "shop", teamAgentCap: 12, allowedHosts: ["relay.example.org"],
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`,
    allowedOrigins: ["https://hw.example.org"], host: "10.1.2.3", allowExternalBind: true, cookieSecure: true,
    ollamaKeyFile: ollama, claudeCredentialsFile: claude, teamSetupDir: oldTeam,
    containers: { enabled: true, roots: [containersRoot], image: "localhost/herdr-webui-agent" },
  };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    origin: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    ollama: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    claude: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    team: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    containers: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const answers = wizardValues(cfg)!;
  const r = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.deepEqual(r.plan.steps.map((s) => s.feature).sort(), ["claude", "containers", "ollama", "origin", "team"]);
  for (const s of r.plan.steps) assert.match(s.label, /stay|nothing is deleted/, `turn-off step says what stays (${s.label})`);
  assert.equal(r.plan.restart, true);
  const removedKeys = ["allowedOrigins", "claudeCredentialsFile", "ollamaKeyFile", "teamSetupDir"];
  for (const k of removedKeys) {
    assert.equal(r.plan.config.find((x) => x.key === k)?.new, "removed", `${k} shows "removed" as the new value, not an empty string`);
  }
  const keys = r.plan.config.map((c) => c.key).sort();
  assert.deepEqual(keys, ["allowExternalBind", "allowedOrigins", "claudeCredentialsFile", "containers.enabled", "cookieSecure", "host", "ollamaKeyFile", "teamSetupDir"]);
  const ap = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: r.plan.hash, consent: [] }));
  assert.equal(ap.ok, true, ap.why);
  assert.equal(ap.job?.state, "done");
  assert.ok(ap.job?.report.warnings.some((w) => w.includes("https://hw.example.org") && /stops answering/.test(w)), "removed address warned about");
  const out = JSON.parse(fileText(join(fx.configDir, "config.json"))) as Record<string, unknown>;
  assert.equal(out.sessionNamePrefix, "shop");
  assert.equal(out.teamAgentCap, 12);
  assert.deepEqual(out.allowedHosts, ["relay.example.org"]);
  for (const k of ["allowedOrigins", "ollamaKeyFile", "claudeCredentialsFile", "teamSetupDir"]) assert.equal(Object.hasOwn(out, k), false, `${k} removed`);
  assert.equal(out.host, "127.0.0.1");
  assert.equal(out.allowExternalBind, false);
  assert.equal(out.cookieSecure, false);
  assert.equal((out.containers as Record<string, unknown>).enabled, false);
  assert.ok(existsSync(ollama) && existsSync(claude) && existsSync(join(oldTeam, "DEPLOYED_FROM")) && existsSync(containersRoot), "files and folders stay on disk");
  const st = await readState(realFs(), join(fx.configDir, "install.json"));
  assert.ok(st.ok && st.state !== undefined);
  if (st.ok && st.state !== undefined) assert.deepEqual(Object.keys(st.state.features), ["core"], "turned-off features removed from install.json");
});

test("[b3c] turning off containers is refused while any container session is listed or the list is unreadable", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = {
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`,
    host: "127.0.0.1", allowExternalBind: false, cookieSecure: false,
    containers: { enabled: true, roots: [join(fx.home, "containers")], image: "localhost/herdr-webui-agent" },
  };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    containers: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const answers = wizardValues(cfg)!;
  mkdirSync(fx.dataDir, { recursive: true, mode: 0o700 }); chmodSync(fx.dataDir, 0o700);
  const modes = join(fx.dataDir, "session-backends.json");
  writeFileSync(modes, JSON.stringify({ v: 1, sessions: { "shop-1": { backend: "podman", dir: "/tmp/shop-1" } } }), { mode: 0o600 });
  const listed = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(!listed.ok, "listening container session refuses the turn-off");
  if (!listed.ok) { assert.match(listed.why, /delete these container sessions first/); assert.notEqual(listed.exit, 0); }
  writeFileSync(modes, "not json\n", { mode: 0o600 });
  const corrupt = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(!corrupt.ok);
  if (!corrupt.ok) assert.match(corrupt.why, /delete these container sessions first/);
  // an empty list is fine
  writeFileSync(modes, JSON.stringify({ v: 1, sessions: {} }) + "\n", { mode: 0o600 });
  const empty = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(empty.ok, empty.ok ? "" : empty.why);
  if (empty.ok) assert.ok(empty.plan.steps.some((s) => s.feature === "containers" && s.label.includes("turn off container sessions")));
});

test("[b3c] quota and ideas cannot be removed; a rerun without them keeps them installed", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, host: "127.0.0.1", allowExternalBind: false, cookieSecure: false };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    quota: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    ideas: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const answers = wizardValues(cfg)!;
  const r = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.deepEqual(r.plan.steps, [], "no step removes quota/ideas");
  const ap = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: r.plan.hash, consent: [] }));
  assert.equal(ap.ok, true, ap.why);
  const st = await readState(realFs(), join(fx.configDir, "install.json"));
  assert.ok(st.ok && st.state !== undefined);
  if (st.ok && st.state !== undefined) assert.deepEqual(Object.keys(st.state.features).sort(), ["core", "ideas", "quota"]);
});

test("[b3c] corrupt config or install.json is refused and left byte for byte unchanged", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfgPath = join(fx.configDir, "config.json");
  const instPath = join(fx.configDir, "install.json");
  fx.writeConfig({ port: 99999 });
  const badCfg = fileText(cfgPath);
  const r1 = await runWizardPlan(fx.ctx, planReq(["core"], {}));
  assert.ok(!r1.ok && /port/.test(r1.why), "invalid config value refused");
  assert.equal(fileText(cfgPath), badCfg, "invalid config unchanged");
  writeFileSync(cfgPath, "{not json\n", { mode: 0o600 });
  const badJson = fileText(cfgPath);
  const r2 = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers: {}, hash: "0".repeat(64), consent: [] }));
  assert.equal(r2.ok, false);
  assert.match(r2.why ?? "", /not valid JSON/);
  assert.equal(fileText(cfgPath), badJson, "corrupt config unchanged after apply refusal");
  writeFileSync(cfgPath, JSON.stringify({ herdrBin: fx.herdr, sessionPath: `${fx.tools}:/usr/bin` }, null, 2) + "\n", { mode: 0o600 });
  mkdirSync(fx.dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(instPath, "not json\n", { mode: 0o600 });
  const badInst = fileText(instPath);
  const r3 = await runWizardPlan(fx.ctx, planReq(["core"], {}));
  assert.ok(!r3.ok && /install\.json/.test(r3.why), "corrupt install.json refused");
  assert.equal(fileText(instPath), badInst, "corrupt install.json unchanged");
});

test("[b3c] check sends 'the service runs this version' on step 8 (no restart)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const r = await runWizardCheck(fx.ctx, checkReq(["core"], {}));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  const it = r.answer.items.find((i) => /the service runs this version/.test(i.text));
  assert.ok(it !== undefined, "service version item is sent");
  if (it === undefined) return;
  assert.equal(it.step, 8);
  assert.equal(it.state, "ok");
  const restarts = fx.runs().filter((x) => x.mode === "apply" && x.argv.some((a) => /^restart$/.test(a)));
  assert.equal(restarts.length, 0, "check never restarts");
});

test("[b3a-r P1-1] an existing 0755 working folder is accepted (not chmodded) and apply succeeds", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const projects = join(fx.home, "projects");
  mkdirSync(projects, { mode: 0o755, recursive: true }); chmodSync(projects, 0o755);
  const answers = { "origin.url": "https://hw.example.org", "origin.proxy": "other-machine", "origin.host": "10.1.2.3", workingDir: projects };
  const planned = await runWizardPlan(fx.ctx, planReq(["origin"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["origin"], answers, hash: planned.plan.hash, consent: ["lan-bind"] }));
  assert.equal(r.exit, 0, `apply with existing 0755 folder (${r.why ?? ""}; err ${fx.err.join(" | ")})`);
  assert.equal(r.job?.state, "done");
  assert.equal(statSync(projects).mode & 0o777, 0o755, "existing folder mode untouched");
});

test("[b3a-r P1-2] a blocking core check (missing loginctl) and a wrong-mode config dir refuse the plan before writing", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const bins = fx.ctx.bins as Record<string, string | undefined>;
  const saved = bins.loginctl;
  delete bins.loginctl;
  const r1 = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr, "core.enable": false }));
  bins.loginctl = saved;
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.match(r1.why, /loginctl/);
  assert.equal(existsSync(fx.configDir), false, "nothing written on a core block");
  // wrong-mode config folder is refused by the preflight (not chmod-ed)
  mkdirSync(fx.configDir, { recursive: true, mode: 0o755 }); chmodSync(fx.configDir, 0o755);
  writeFileSync(join(fx.configDir, "config.json"), JSON.stringify({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] }), { mode: 0o600 });
  const r2 = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr, "core.enable": false }, "secure"));
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.match(r2.why, /config/i);
  assert.equal(statSync(fx.configDir).mode & 0o777, 0o755, "wrong-mode config dir left alone");
});

test("[b3a-r P1-3a] killed run retry rolls back to the ORIGINAL snapshot bytes", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const oldCfg = { herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] };
  fx.writeConfig(oldCfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const oldCfgText = fileText(join(fx.configDir, "config.json"));
  const oldInstText = fileText(join(fx.configDir, "install.json"));
  // killed after writing the NEW config: disk has the new value, rollback.json the old
  fx.writeConfig({ ...oldCfg, herdrBin: fx.herdr2 });
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 }); chmodSync(fx.setupDir, 0o700);
  writeFileSync(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldCfgText }, install: { existed: true, text: oldInstText } }), { mode: 0o600 });
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("is-active")) return { stdout: "inactive\n", code: 3 };
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.job?.state, "failed", "still down after rollback");
  assert.equal(fileText(join(fx.configDir, "config.json")), oldCfgText, "original config restored byte for byte");
  assert.equal(fileText(join(fx.configDir, "install.json")), oldInstText, "original install restored byte for byte");
  assert.ok(existsSync(join(fx.setupDir, "rollback.json")), "[r2 design] a rollback that did not verify keeps the record for a retry");
});

test("[b3a-r P1-3b] a refused retry keeps rollback.json; the next apply forces the restart instead of forgetting it", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const oldCfg = { herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] };
  fx.writeConfig(oldCfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const oldCfgText = fileText(join(fx.configDir, "config.json"));
  const oldInstText = fileText(join(fx.configDir, "install.json"));
  fx.writeConfig({ ...oldCfg, herdrBin: fx.herdr2 });
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 }); chmodSync(fx.setupDir, 0o700);
  writeFileSync(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldCfgText }, install: { existed: true, text: oldInstText } }), { mode: 0o600 });
  const base = realFs();
  fx.ctx.fs = { ...base, readFile: async (p: string): Promise<string> => {
    if (p.endsWith("/cgroup.procs")) return "123\n";
    if (p === "/proc/123/cmdline") return "bash\u0000herdr-team-full.sh\u0000";
    return base.readFile(p);
  } };
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=/user.slice/test.scope\n" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const first = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(first.ok, false);
  assert.match(first.why ?? "", /host team start/i);
  assert.ok(existsSync(join(fx.setupDir, "rollback.json")), "refused retry keeps rollback.json");
  fx.ctx.fs = base;
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("show") && a.includes("MainPID")) return { stdout: `MainPID=${process.pid}\n` };
    if (a.includes("is-active")) return { stdout: "active\n" };
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const before = fx.runs().filter((x) => x.mode === "apply" && x.argv.includes("restart")).length;
  const second = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(second.exit, 0, second.why ?? fx.err.join(" | "));
  assert.equal(second.job?.state, "done");
  assert.ok(fx.runs().filter((x) => x.mode === "apply" && x.argv.includes("restart")).length > before, "the next apply still restarts");
  assert.ok(!existsSync(join(fx.setupDir, "rollback.json")));
});

test("[r2 rev1-2 P2 5c] a late host-team-start refusal restores the snapshot but keeps the record while a previous run restarted", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const oldCfg = { herdrBin: fx.herdr, port: 8787, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(oldCfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr2 }, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const oldCfgText = fileText(join(fx.configDir, "config.json"));
  const oldInstText = fileText(join(fx.configDir, "install.json"));
  fx.writeConfig({ ...oldCfg, port: 9000 });
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 }); chmodSync(fx.setupDir, 0o700);
  writeFileSync(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldCfgText }, install: { existed: true, text: oldInstText } }), { mode: 0o600 });
  let cgCalls = 0;
  const base = realFs();
  fx.ctx.fs = { ...base, readFile: async (p: string): Promise<string> => {
    if (p.endsWith("/cgroup.procs")) return "123\n";
    if (p === "/proc/123/cmdline") return "bash\u0000herdr-team-full.sh\u0000";
    return base.readFile(p);
  } };
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("show") && a.includes("ControlGroup")) {
      cgCalls += 1;
      return { stdout: cgCalls === 1 ? "ControlGroup=\n" : "ControlGroup=/user.slice/test.scope\n" };
    }
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    if (a.includes("is-active")) return { stdout: "active\n" };
    return { code: 0, stdout: "" };
  });
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers: { herdrBin: fx.herdr2 }, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.ok, false);
  assert.match(r.why ?? "", /host team start/i);
  assert.ok(!fx.runs().some((x) => x.mode === "apply" && x.argv.includes("restart")), "no restart");
  assert.ok(existsSync(join(fx.setupDir, "rollback.json")), "the record stays while a restart is still owed");
});

test("[b3a-r P1-3c] a core step failing after the config write restores config.json and install.json", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const oldCfg = { herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] };
  fx.writeConfig(oldCfg);
  await fx.writeInstall(installOf({ origin: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  const cfgBytes = fileText(join(fx.configDir, "config.json"));
  const instBytes = fileText(join(fx.configDir, "install.json"));
  const origPlan = FEATURES.core!.plan;
  FEATURES.core = { ...FEATURES.core!, plan: async (a) => [
    { id: "core", feature: "core", phase: "config", kind: "config", label: "write config.json", patch: { set: { herdrBin: typeof a.herdrBin === "string" ? a.herdrBin : fx.herdr2 } } },
    { id: "core", feature: "core", phase: "unit", kind: "run", label: "fail after config", argv: ["/bin/false"], timeoutMs: 1000, network: false },
  ] };
  try {
    const planned = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr2, "core.enable": false }));
    assert.ok(planned.ok, planned.ok ? "" : planned.why);
    if (!planned.ok) return;
    fx.setRunner((r) => (r.opts.argv[0] === "/bin/false" ? { code: 7, stdout: "" } : { code: 0, stdout: "" }));
    const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers: { herdrBin: fx.herdr2, "core.enable": false }, hash: planned.plan.hash, consent: [] }));
    assert.equal(r.ok, false);
    assert.equal(r.job?.state, "failed");
    assert.equal(fileText(join(fx.configDir, "config.json")), cfgBytes, "config.json restored after a post-config core failure");
    assert.equal(fileText(join(fx.configDir, "install.json")), instBytes, "install.json restored after a post-config core failure");
    assert.ok(!existsSync(join(fx.setupDir, "rollback.json")));
  } finally {
    FEATURES.core = { ...FEATURES.core!, plan: origPlan };
  }
});

test("[b3a-r P1-4] rollback uses the normal poll and checks the second restart exit code", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  delete (fx.ctx.state as Record<string, unknown>).verifyPollMs;
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [] });
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  let restarts = 0;
  let active = 0;
  let fetches = 0;
  const prevFetch = fx.ctx.fetch;
  fx.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    fetches += 1;
    if (fetches === 1) return new Response("", { status: 500 });
    return prevFetch(input, init);
  }) as typeof fetch;
  fx.setRunner((r) => {
    const a = r.opts.argv;
    if (a.includes("is-system-running")) return { stdout: "running\n" };
    if (a.includes("show") && a.includes("ControlGroup")) return { stdout: "ControlGroup=\n" };
    if (a.includes("is-active")) { active += 1; return active === 1 ? { stdout: "inactive\n", code: 3 } : { stdout: "active\n", code: 0 }; }
    if (a.includes("restart")) { restarts += 1; return restarts === 2 ? { code: 5, stdout: "" } : { code: 0, stdout: "" }; }
    if (a[0]?.endsWith("/herdr") || a[0]?.endsWith("/herdr2")) return { stdout: "herdr 0.9.5\n" };
    return { code: 0, stdout: "" };
  });
  const answers = { herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "herdr"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "herdr" }));
  assert.equal(r.job?.state, "failed", "a failed rollback restart never reports rolled_back");
  assert.match(r.why ?? "", /rollback restart failed \(exit 5\)/);
  assert.ok(fetches >= 2, "the rollback verification used the normal poll (retried after a 500)");
});

test("[b3a-r P2-1] dir/file step paths are shown and are part of the plan hash", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const wa = join(fx.home, "work-a");
  const wb = join(fx.home, "work-b");
  const base = { "origin.url": "https://hw.example.org", "origin.proxy": "same-host", herdrBin: fx.herdr };
  const a = await runWizardPlan(fx.ctx, planReq(["origin"], { ...base, workingDir: wa }));
  const b = await runWizardPlan(fx.ctx, planReq(["origin"], { ...base, workingDir: wb }));
  assert.ok(a.ok && b.ok, a.ok ? (b.ok ? "" : b.why) : a.why);
  if (!a.ok || !b.ok) return;
  const step = a.plan.steps.find((s) => s.label === "ensure the working folder");
  assert.ok(step?.command?.includes(wa), `the working folder path is shown (${step?.command})`);
  assert.ok(b.plan.steps.some((s) => s.command?.includes(wb)), "the other path is shown too");
  assert.notEqual(a.plan.hash, b.plan.hash, "another working folder = another hash");
});

test("[b3a-r P2-2] tokenFp is kept / recorded when missing, scoped applies preserve other fingerprints, verify.token warns without rollback", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: ["https://hw.example.org"] });
  writeFileSync(join(fx.configDir, "token.hash"), "tok-B", { mode: 0o600 });
  const oldFp = { unit: "u-old", lockfile: "l-old", tokenFp: "deadbeef" };
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: oldFp } }));
  const answers = { herdrBin: fx.herdr };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers, "secure"));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [], scope: "secure" }));
  assert.equal(r.exit, 0, `changed token warns, never rolls back (${r.why ?? ""})`);
  assert.equal(r.job?.state, "done");
  assert.ok(r.job?.report.warnings.some((w) => /CHANGED/.test(w)), "verify.token surfaced as warning");
  const st = await readState(realFs(), join(fx.configDir, "install.json"));
  assert.ok(st.ok && st.state !== undefined);
  if (st.ok && st.state !== undefined) assert.deepEqual(st.state.features.core?.fingerprint, oldFp, "stored tokenFp kept and other core fingerprints untouched on a scoped apply");
  // when the record has no tokenFp, the current one is recorded
  const fx2 = mkWFx();
  fx2.writeConfig({ herdrBin: fx2.herdr, cookieSecure: false, allowedOrigins: ["https://hw.example.org"] });
  writeFileSync(join(fx2.configDir, "token.hash"), "tok-A", { mode: 0o600 });
  await fx2.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: { unit: "u-old" } } }));
  const p2 = await runWizardPlan(fx2.ctx, planReq(["core"], { herdrBin: fx2.herdr }, "secure"));
  assert.ok(p2.ok, p2.ok ? "" : p2.why);
  if (!p2.ok) return;
  const r2 = await runWizardApply(fx2.ctx, applyReq({ features: ["core"], answers: { herdrBin: fx2.herdr }, hash: p2.plan.hash, consent: [], scope: "secure" }));
  assert.equal(r2.exit, 0, r2.why ?? "");
  const st2 = await readState(realFs(), join(fx2.configDir, "install.json"));
  assert.ok(st2.ok && st2.state !== undefined);
  if (st2.ok && st2.state !== undefined) {
    assert.equal(st2.state.features.core?.fingerprint.tokenFp, tokenFingerprintOf(Buffer.from("tok-A")));
    assert.equal(st2.state.features.core?.fingerprint.unit, "u-old", "scoped apply leaves unit fingerprint alone");
  }
});

test("[b3a-r P2-4] S9 overlap compares real paths too (symlinked tool folder into a root)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.tools, "sub"), { mode: 0o755 });
  symlinkSync(join(fx.tools, "sub"), join(fx.home, "link-to-root"));
  fx.writeConfig({ herdrBin: fx.herdr, cookieSecure: false, allowedOrigins: [], containers: { roots: [fx.tools] } });
  await seedInstall(fx);
  const r = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr, "core.sessionPath": [join(fx.home, "link-to-root")] }, "herdr"));
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.why, /overlap/i);
});

test("[b3a-r P2-5] origin.proxy other-machine wins over a spoofed access.mode same-host (cookieSecure stays true)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const answers = { "access.mode": "same-host", "origin.url": "https://hw.example.org", "origin.proxy": "other-machine", "origin.host": "10.1.2.3" };
  const planned = await runWizardPlan(fx.ctx, planReq(["origin"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.equal(planned.plan.config.find((c) => c.key === "cookieSecure")?.new, "true", "not stripped by the spoofed access.mode");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["origin"], answers, hash: planned.plan.hash, consent: ["lan-bind"] }));
  assert.equal(r.exit, 0, r.why ?? fx.err.join(" | "));
  assert.equal((JSON.parse(fileText(join(fx.configDir, "config.json"))) as { cookieSecure?: boolean }).cookieSecure, true);
});

test("[b3a-r P2-6] applied feature verify non-ok checks are surfaced as report warnings", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const orig = FEATURES.origin!;
  FEATURES.origin = { ...orig, verify: async () => [{ id: "origin.extra", ok: false, level: "warn", text: "feature verify warning text" }] };
  try {
    const answers = { "origin.url": "https://hw.example.org", "origin.proxy": "other-machine", "origin.host": "10.1.2.3" };
    const planned = await runWizardPlan(fx.ctx, planReq(["origin"], answers));
    assert.ok(planned.ok, planned.ok ? "" : planned.why);
    if (!planned.ok) return;
    const r = await runWizardApply(fx.ctx, applyReq({ features: ["origin"], answers, hash: planned.plan.hash, consent: ["lan-bind"] }));
    assert.equal(r.exit, 0, r.why ?? fx.err.join(" | "));
    assert.ok(r.job?.report.warnings.some((w) => w.includes("feature verify warning text")), "feature verify warning surfaced");
  } finally {
    FEATURES.origin = orig;
  }
});

test("[b3a-r F3-3] check folders = current sessionPath entries plus the found tool folders", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const extra = join(fx.home, "extra-tools");
  mkdirSync(extra, { mode: 0o755 }); chmodSync(extra, 0o755);
  fx.writeConfig({ herdrBin: fx.herdr, port: 8787, cookieSecure: false, allowedOrigins: [], sessionPath: `${fx.tools}:${extra}` });
  const r = await runWizardCheck(fx.ctx, checkReq(["core"], {}));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.ok(r.answer.folders?.includes(extra), `current sessionPath entry kept (${JSON.stringify(r.answer.folders)})`);
  assert.ok(r.answer.folders?.includes(fx.tools), "found/current tool folder included");
});

test("[w99197bf0-sec-r P1-3] checkHerdr accepts a trusted herdr symlink and refuses one into a writable folder", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const link = join(fx.bin, "herdr-link");
  symlinkSync(fx.herdr, link);
  const ok = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: link, "core.enable": false }, "herdr"));
  assert.ok(ok.ok, ok.ok ? "" : ok.why);
  const writable = join(fx.home, "writable");
  mkdirSync(writable, { mode: 0o777 }); chmodSync(writable, 0o777);
  const real = join(writable, "herdr-real");
  writeExec(real, "#!/bin/sh\necho 'herdr 0.9.5'\n");
  const badLink = join(fx.bin, "herdr-bad");
  symlinkSync(real, badLink);
  const bad = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: badLink, "core.enable": false }, "herdr"));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.why, /not a trusted executable/);
});

test("[r2 design] an interrupted LAN run then this computer: the plan shows the host reset and applies 127.0.0.1", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const oldCfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(oldCfg);
  // [r3] install.json is written after config.json: it knows only core after an interrupted first LAN run
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  const oldCfgText = fileText(join(fx.configDir, "config.json"));
  const oldInstText = fileText(join(fx.configDir, "install.json"));
  // killed run 1 left the LAN bind live on disk; rollback.json holds the pre-run files
  const live = { ...oldCfg, cookieSecure: true, allowedOrigins: ["https://hw.example.org"], host: "0.0.0.0", allowExternalBind: true };
  fx.writeConfig(live);
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 }); chmodSync(fx.setupDir, 0o700);
  writeFileSync(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldCfgText }, install: { existed: true, text: oldInstText } }), { mode: 0o600 });
  const answers = { ...wizardValues(live)!, "access.mode": "local", "origin.url": undefined, "origin.proxy": undefined, "origin.host": undefined, "origin.pushSubject": undefined };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.equal(planned.plan.config.find((c) => c.key === "host")?.new, "127.0.0.1", "the plan is against config.json as the user sees it");
  assert.equal(planned.plan.config.find((c) => c.key === "allowExternalBind")?.new, "false", "allowExternalBind reset");
  assert.ok(planned.plan.restart, "the pending rollback needs a restart");
  assert.ok(planned.plan.steps.some((s) => /restart the service/i.test(s.label)), "the restart is shown as a step");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [] }));
  assert.equal(r.exit, 0, `${r.why ?? ""}; ${fx.err.join(" | ")}`);
  const cfg = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { host?: string; allowExternalBind?: boolean; allowedOrigins?: string[] };
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.allowExternalBind, false);
  assert.deepEqual(cfg.allowedOrigins ?? [], [], "origin turned off");
  assert.equal(existsSync(join(fx.setupDir, "rollback.json")), false, "a good verify removes the rollback record");
});

test("[r3] an interrupted first containers run then unticking containers shows the turn-off and S6 runs", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const oldCfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(oldCfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-01-01T00:00:00Z", fingerprint: {} } }));
  const oldCfgText = fileText(join(fx.configDir, "config.json"));
  const oldInstText = fileText(join(fx.configDir, "install.json"));
  // killed run 1 enabled containers in config.json but died before install.json was written
  const live = { ...oldCfg, containers: { enabled: true, roots: [join(fx.home, "containers")], image: "localhost/herdr-webui-agent" } };
  fx.writeConfig(live);
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 }); chmodSync(fx.setupDir, 0o700);
  writeFileSync(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldCfgText }, install: { existed: true, text: oldInstText } }), { mode: 0o600 });
  const answers = { ...wizardValues(live)!, "containers.enable": false };
  mkdirSync(fx.dataDir, { recursive: true, mode: 0o700 }); chmodSync(fx.dataDir, 0o700);
  const modes = join(fx.dataDir, "session-backends.json");
  writeFileSync(modes, JSON.stringify({ v: 1, sessions: { "shop-1": { backend: "podman", dir: "/tmp/shop-1" } } }), { mode: 0o600 });
  const blocked = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(!blocked.ok, "S6 refuses while a container session is listed");
  if (!blocked.ok) assert.match(blocked.why, /delete these container sessions first/);
  writeFileSync(modes, JSON.stringify({ v: 1, sessions: {} }) + "\n", { mode: 0o600 });
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.ok(planned.plan.steps.some((s) => s.feature === "containers" && s.label.includes("turn off container sessions")), "containers counted as installed from config.json");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [] }));
  assert.equal(r.exit, 0, `${r.why ?? ""}; ${fx.err.join(" | ")}`);
  const cfg = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { containers?: { enabled?: boolean } };
  assert.equal(cfg.containers?.enabled, false, "containers turned off");
  assert.equal(existsSync(join(fx.setupDir, "rollback.json")), false, "a good verify removes the rollback record");
});

const failAddon = (fx: WFx): (() => void) => {
  const saved = FEATURES.containers!;
  FEATURES.containers = {
    ...saved,
    check: async () => [{ id: "containers.fake", ok: true, level: "warn", text: "ok" }],
    questions: () => [],
    plan: async () => [{ id: "containers.fail", feature: "containers", phase: "features", kind: "run", label: "failing add-on", argv: ["/usr/bin/failing-addon"], timeoutMs: 10_000, network: false }],
  };
  fx.setRunner((r) => (r.opts.argv.includes("/usr/bin/failing-addon") ? { code: 1, stderr: "add-on failed" } : undefined as unknown as Partial<RunResult>));
  return () => { FEATURES.containers = saved; };
};

test("[r2 sec1-2 P1-1a] a failing add-on after a good verify does not keep a LAN rollback record for the next apply", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const restore = failAddon(fx);
  try {
    const lan = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: true, allowedOrigins: ["https://old.example.org"], host: "0.0.0.0", allowExternalBind: true };
    fx.writeConfig(lan);
    await fx.writeInstall(installOf({
      core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
      origin: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    }));
    const answers = { ...wizardValues(lan)!, "access.mode": "local", "origin.url": undefined, "origin.proxy": undefined, "origin.host": undefined, "origin.pushSubject": undefined };
    const p1 = await runWizardPlan(fx.ctx, planReq(["core", "containers"], answers));
    assert.ok(p1.ok, p1.ok ? "" : p1.why);
    if (!p1.ok) return;
    const r1 = await runWizardApply(fx.ctx, applyReq({ features: ["core", "containers"], answers, hash: p1.plan.hash, consent: p1.plan.consents.map((c) => c.token) }));
    assert.equal(r1.exit, 3, `${r1.why ?? ""}; ${fx.err.join(" | ")}`);
    const after1 = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { host?: string; allowExternalBind?: boolean };
    assert.equal(after1.host, "127.0.0.1", "run 1 applied the reset before the add-on failed");
    assert.equal(after1.allowExternalBind, false);
    assert.equal(existsSync(join(fx.setupDir, "rollback.json")), false, "good verify cleared rollback even though the job failed on an add-on");
    // run 2: scope herdr only; the LAN snapshots must not come back
    const p2 = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr2 }, "herdr"));
    assert.ok(p2.ok, p2.ok ? "" : p2.why);
    if (!p2.ok) return;
    const r2 = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers: { herdrBin: fx.herdr2 }, hash: p2.plan.hash, consent: [], scope: "herdr" }));
    assert.equal(r2.exit, 0, `${r2.why ?? ""}; ${fx.err.join(" | ")}`);
    const after2 = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { host?: string; allowExternalBind?: boolean };
    assert.equal(after2.host, "127.0.0.1", "the second apply does not restore the old LAN bind");
    assert.equal(after2.allowExternalBind, false);
  } finally { restore(); }
});

test("[r2 sec1-2 P1-1b] finishing securing after a failing add-on keeps the new https address", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const restore = failAddon(fx);
  try {
    const base = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
    fx.writeConfig(base);
    await fx.writeInstall(installOf({ core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} } }));
    const answers = { ...wizardValues(base)!, "access.mode": "same-host", "origin.proxy": "same-host", "origin.url": "https://new.example.org" };
    const p1 = await runWizardPlan(fx.ctx, planReq(["core", "origin", "containers"], answers));
    assert.ok(p1.ok, p1.ok ? "" : p1.why);
    if (!p1.ok) return;
    const r1 = await runWizardApply(fx.ctx, applyReq({ features: ["core", "origin", "containers"], answers, hash: p1.plan.hash, consent: p1.plan.consents.map((c) => c.token) }));
    assert.equal(r1.exit, 3, `${r1.why ?? ""}; ${fx.err.join(" | ")}`);
    const after1 = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { allowedOrigins?: string[] };
    assert.deepEqual(after1.allowedOrigins, ["https://new.example.org"], "the address was written before the add-on failed");
    assert.equal(existsSync(join(fx.setupDir, "rollback.json")), false, "good verify cleared rollback");
    // run 2: secure scope finishes the https address
    const p2 = await runWizardPlan(fx.ctx, planReq(["core", "origin"], { ...answers }, "secure"));
    assert.ok(p2.ok, p2.ok ? "" : p2.why);
    if (!p2.ok) return;
    const r2 = await runWizardApply(fx.ctx, applyReq({ features: ["core", "origin"], answers: { ...answers }, hash: p2.plan.hash, consent: [], scope: "secure" }));
    assert.equal(r2.exit, 0, `${r2.why ?? ""}; ${fx.err.join(" | ")}`);
    const after2 = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { cookieSecure?: boolean; allowedOrigins?: string[] };
    assert.equal(after2.cookieSecure, true);
    assert.deepEqual(after2.allowedOrigins, ["https://new.example.org"], "the secure plan does not restore the old empty allowedOrigins");
  } finally { restore(); }
});

test("[r2 rev1-2 P1 1] an installed core still plans and applies the linger opt-in", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const cfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} } }));
  const answers = { ...wizardValues(cfg)!, "core.linger": true };
  const p = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(p.ok, p.ok ? "" : p.why);
  if (!p.ok) return;
  assert.ok(p.plan.steps.some((s) => (s.command ?? "").includes("enable-linger")), `linger is planned for an installed core: ${JSON.stringify(p.plan.steps)}`);
  assert.ok(p.plan.consents.some((c) => c.token === "linger"), "linger asks consent");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: p.plan.hash, consent: ["linger"] }));
  assert.equal(r.exit, 0, `${r.why ?? ""}; ${fx.err.join(" | ")}`);
  assert.equal(fx.runs().filter((x) => x.mode === "apply" && x.argv.includes("enable-linger")).length, 1, "enable-linger ran");
  // already on: skipped, nothing to apply
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} } }));
  fx.setRunner((r) => (r.opts.argv.includes("show-user") ? { stdout: "Linger=yes\n" } : undefined as unknown as Partial<RunResult>));
  const p2 = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(p2.ok, p2.ok ? "" : p2.why);
  if (!p2.ok) return;
  assert.deepEqual(p2.plan.steps, [], "linger already on: nothing to apply");
  assert.deepEqual(p2.plan.consents, [], "no consent asked");
});


test("[r2 rev1-2 P1 3] a retry after an interrupted port change keeps 9000 and still owes the restart", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const oldCfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(oldCfg);
  await seedInstall(fx, { core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} } });
  const oldCfgText = fileText(join(fx.configDir, "config.json"));
  const oldInstText = fileText(join(fx.configDir, "install.json"));
  // killed after writing port 9000
  fx.writeConfig({ ...oldCfg, port: 9000 });
  mkdirSync(fx.setupDir, { recursive: true, mode: 0o700 }); chmodSync(fx.setupDir, 0o700);
  writeFileSync(join(fx.setupDir, "rollback.json"), JSON.stringify({ v: 1, config: { existed: true, text: oldCfgText }, install: { existed: true, text: oldInstText } }), { mode: 0o600 });
  const answers = { ...wizardValues({ ...oldCfg, port: 9000 })!, port: 9000 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.equal(planned.plan.config.some((c) => c.key === "port"), false, "9000 is already on disk: no port change planned");
  assert.equal(planned.plan.restart, true, "the pending rollback still needs a restart");
  assert.ok(planned.plan.steps.some((s) => /restart the service/i.test(s.label)), "not Nothing to apply");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [] }));
  assert.equal(r.exit, 0, `${r.why ?? ""}; ${fx.err.join(" | ")}`);
  assert.equal((JSON.parse(fileText(join(fx.configDir, "config.json"))) as { port: number }).port, 9000, "the port stays 9000");
  assert.equal(existsSync(join(fx.setupDir, "rollback.json")), false, "a good verify clears the record");
});

test("[r2 rev1-2 P1 4] an other-machine origin answer does not force cookieSecure when origin is not selected", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "projects"), { mode: 0o755, recursive: true });
  const cfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(cfg);
  await seedInstall(fx);
  const answers = { ...wizardValues(cfg)!, "origin.proxy": "other-machine", herdrBin: fx.herdr2 };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.equal(planned.plan.config.some((c) => c.key === "cookieSecure"), false, "no cookieSecure forced without origin");
  assert.equal(planned.plan.config.find((c) => c.key === "herdrBin")?.new, fx.herdr2);
});

test("[r2 12] a missing working folder is planned and created on a rerun with no other change", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(cfg);
  await seedInstall(fx);
  const wd = join(fx.home, "projects", "fresh");
  const answers = { ...wizardValues(cfg)!, workingDir: wd };
  const planned = await runWizardPlan(fx.ctx, planReq(["core"], answers));
  assert.ok(planned.ok, planned.ok ? "" : planned.why);
  if (!planned.ok) return;
  assert.ok(planned.plan.steps.some((s) => /working folder/i.test(s.label)), "the missing working folder is planned");
  const r = await runWizardApply(fx.ctx, applyReq({ features: ["core"], answers, hash: planned.plan.hash, consent: [] }));
  assert.equal(r.exit, 0, `${r.why ?? ""}; ${fx.err.join(" | ")}`);
  assert.ok(statSync(wd).isDirectory(), "the folder exists after Apply");
});

test("[r2 sec4] a trusted symlink through a writable folder to a trusted binary is refused", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const writable = join(fx.home, "writable");
  mkdirSync(writable, { mode: 0o777 }); chmodSync(writable, 0o777);
  const mid = join(writable, "mid");
  symlinkSync(fx.herdr, mid);
  const first = join(fx.bin, "first");
  symlinkSync(mid, first);
  const r = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: first, "core.enable": false }, "herdr"));
  assert.equal(r.ok, false, "the intermediate writable folder is refused");
  if (!r.ok) assert.match(r.why, /not a trusted executable/);
});

// --- [w99197bf0-b4-r] review fixes: access mode, port back, symlink, hand-made scopes ------

test("[b4-r 2/12] other-machine config, same-host answers: the plan resets host/allowExternalBind and applies it", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = {
    herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`,
    allowedOrigins: ["https://hw.example.org"], host: "10.1.2.3", allowExternalBind: true, cookieSecure: true,
  };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    origin: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const answers = { ...wizardValues(cfg)!, "access.mode": "same-host", "origin.proxy": "same-host", "origin.host": undefined };
  const r = await runWizardPlan(fx.ctx, planReq(["core", "origin"], answers));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.equal(r.plan.config.find((c) => c.key === "host")?.new, "127.0.0.1", "non-loopback host reset to loopback");
  assert.equal(r.plan.config.find((c) => c.key === "allowExternalBind")?.new, "false", "allowExternalBind reset");
  assert.ok(r.plan.steps.length > 0, "not Nothing to apply");
  const ap = await runWizardApply(fx.ctx, applyReq({ features: ["core", "origin"], answers, hash: r.plan.hash, consent: [] }));
  assert.equal(ap.exit, 0, `${ap.why ?? ""}; ${fx.err.join(" | ")}`);
  const out = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { host: string; allowExternalBind: boolean };
  assert.equal(out.host, "127.0.0.1");
  assert.equal(out.allowExternalBind, false);
});

test("[b4-r 12] changed access mode local -> same-host plans and applies the new origin", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  const cfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({ core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} } }));
  const answers = { ...wizardValues(cfg)!, "access.mode": "same-host", "origin.url": "https://hw.example.org", "origin.proxy": "same-host" };
  const r = await runWizardPlan(fx.ctx, planReq(["core", "origin"], answers));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.ok(r.plan.config.some((c) => c.key === "allowedOrigins" && c.new.includes("https://hw.example.org")), "origin added");
  assert.ok(r.plan.restart, "the change restarts the service");
  const ap = await runWizardApply(fx.ctx, applyReq({ features: ["core", "origin"], answers, hash: r.plan.hash, consent: [] }));
  assert.equal(ap.exit, 0, `${ap.why ?? ""}; ${fx.err.join(" | ")}`);
  const out = JSON.parse(fileText(join(fx.configDir, "config.json"))) as { allowedOrigins: string[] };
  assert.deepEqual(out.allowedOrigins, ["https://hw.example.org"]);
});

test("[b4-r 7] an unchanged rerun is not refused when the working folder is a symlink to a real folder", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  mkdirSync(join(fx.home, "real-projects"), { mode: 0o755 });
  rmSync(join(fx.home, "projects"), { recursive: true, force: true });
  symlinkSync(join(fx.home, "real-projects"), join(fx.home, "projects"));
  const cfg = { herdrBin: fx.herdr, port: 8787, sessionPath: `${fx.tools}:/usr/bin`, cookieSecure: false, allowedOrigins: [] as string[] };
  fx.writeConfig(cfg);
  await fx.writeInstall(installOf({
    core: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
    quota: { installedAt: "2026-12-28T00:00:00Z", fingerprint: {} },
  }));
  const r = await runWizardPlan(fx.ctx, planReq(["core", "quota"], wizardValues(cfg)!));
  assert.ok(r.ok, r.ok ? "" : r.why);
  if (!r.ok) return;
  assert.deepEqual(r.plan.steps, [], "nothing to do and no refusal");
});

test("[b4-r 8] scopes herdr and secure refuse a hand-made install (no install.json)", { timeout: 60_000 }, async () => {
  const fx = mkWFx();
  fx.writeConfig({ herdrBin: fx.herdr, port: 8787, cookieSecure: false, allowedOrigins: [] });
  const herdr = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr }, "herdr"));
  assert.equal(herdr.ok, false);
  if (!herdr.ok) assert.match(herdr.why, /made by hand.*adopt/i);
  const secure = await runWizardPlan(fx.ctx, planReq(["core"], { herdrBin: fx.herdr }, "secure"));
  assert.equal(secure.ok, false);
  if (!secure.ok) assert.match(secure.why, /made by hand.*adopt/i);
});
