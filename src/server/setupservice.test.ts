// [w99197bf0-b4] the setup service against fakes: systemd-run/systemctl, hub, lifecycle, models. Temp folders only.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { parseSetupJobAnswer, parseSetupRequest, parseSetupServerMsg, parseSetupJob, type SetupClientMsg, type SetupServerMsg, type SetupJob } from "../shared/setup.ts";
import { createSetupService, dropLoginsIfMarked, unitArg, type SetupServiceDeps } from "./setupservice.ts";

const HASH = "a".repeat(64);
const report = () => ({ done: [], warnings: [], failed: [], manual: [], secretsShown: 0 as const });
const jobOf = (over: Partial<SetupJob> = {}): SetupJob => ({ v: 1, id: "0123456789abcdef", op: "apply", state: "done", steps: [], startedAt: 1, endedAt: 2, report: report(), ...over });
const plan = (over: Record<string, unknown> = {}) => ({ hash: HASH, restart: true, steps: [], config: [], consents: [{ token: "linger", risk: "stays on" }], dropped: [], ...over });

interface Unit { args: string[]; op: string; request: any; mode: number; env: NodeJS.ProcessEnv; finish(code?: number): void }
interface Behaviour { check?: () => { out?: string; err?: string; code?: number }; plan?: () => { out?: string; err?: string; code?: number }; hold?: boolean; runCode?: number; writeJob?: boolean }

function harness(over: { install?: string[] | null; config?: Record<string, unknown>; behaviour?: Behaviour; cfg?: Partial<SetupServiceDeps["cfg"]>; catalogue?: SetupServiceDeps["catalogue"]; modelDefault?: SetupServiceDeps["modelDefault"] } = {}) {
  const base = mkdtempSync(join(tmpdir(), "setupsvc-"));
  const home = join(base, "home");
  const configDir = join(home, ".config", "herdr-webui");
  const dataDir = join(home, ".local", "share", "herdr-webui");
  const root = join(base, "root");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, "projects"), { recursive: true });
  const config = over.config ?? { port: 8790, herdrBin: "/opt/herdr/herdr", sessionPath: "/opt/pi/bin:/usr/bin", cookieSecure: false };
  writeFileSync(join(configDir, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const install = over.install === undefined ? ["core", "quota"] : over.install;
  if (install !== null) {
    writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, features: Object.fromEntries(install.map((f) => [f, { installedAt: "x", fingerprint: {} }])) }), { mode: 0o600 });
  }
  const behaviour: Behaviour = { writeJob: true, ...over.behaviour };
  const units: Unit[] = [];
  const activeUnits: string[] = [];
  const setupDir = join(dataDir, "setup");

  const spawn = ((command: string, args: readonly string[], o: any) => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { child.emit("close", null); return true; };
    const end = (code: number, out = "", err = "") => {
      child.stdout.write(out); child.stderr.write(err);
      setImmediate(() => child.emit("close", code));
    };
    if (command.endsWith("systemctl")) { setImmediate(() => end(0, activeUnits.map((u) => `${u} loaded active running x\n`).join(""))); return child; }
    const at = args.indexOf("--request");
    const file = args[at + 1]!;
    const op = args[at - 1]!.replace("wizard-", "");
    const unit: Unit = { args: [...args], op, request: JSON.parse(readFileSync(file, "utf8")), mode: statSync(file).mode & 0o777, env: o.env, finish: (c = 0) => end(c) };
    assert.ok(parseSetupRequest(readFileSync(file, "utf8")) !== undefined, "the engine takes the request");
    units.push(unit);
    setImmediate(() => {
      if (op === "check") { const r = behaviour.check?.() ?? { out: JSON.stringify({ t: "setup.check", items: [{ id: "pi", state: "ok", text: "pi" }] }) + "\n" }; end(r.code ?? 0, r.out, r.err); return; }
      if (op === "plan") { const r = behaviour.plan?.() ?? { out: JSON.stringify({ t: "setup.plan", plan: plan() }) + "\n" }; end(r.code ?? 0, r.out, r.err); return; }
      if (behaviour.writeJob) {
        mkdirSync(setupDir, { recursive: true });
        writeFileSync(join(setupDir, "job.json"), JSON.stringify(jobOf({ id: `${units.length}`.padStart(16, "f"), op: op as "apply", state: behaviour.hold ? "running" : "done", ...(behaviour.hold ? { endedAt: undefined } : {}) })), { mode: 0o600 });
      }
      if (!behaviour.hold) end(behaviour.runCode ?? 0);
    });
    return child;
  }) as any;

  const sessions = new Map<string, { running: boolean; pane: boolean; status?: string }>();
  const agent = { pane: true, status: "idle" }; // what the next new session shows
  const calls: string[] = [];
  const prompts: { name: string; text: string }[] = [];
  let gate: { ok: true } | { ok: false; code: string; why: string } = { ok: true };
  const hub = {
    sessions: () => [...sessions].map(([name, s]) => ({ name, state: s.running ? "running" : "stopped" })),
    tree: (name: string) => {
      const s = sessions.get(name);
      if (s === undefined || !s.running) return undefined;
      return { name, instance: "i1", workspaces: [], panes: s.pane ? { p1: { paneId: "p1", agent: "pi", status: s.status ?? "idle", gen: "0a0b0c0d" } } : {} };
    },
    onTree: () => () => {},
    promptGate: () => gate,
    prompt: async (name: string, _p: string, _i: string, _g: string, text: string) => { prompts.push({ name, text }); },
  } as unknown as SetupServiceDeps["hub"];
  const fail = { newSession: undefined as string | undefined, stopLimit: 0, busy: 0 };
  const lifecycle = {
    newSession: async (req: { name: string; cwd: string }) => {
      calls.push(`new ${req.name} ${req.cwd}`);
      if (fail.newSession !== undefined) throw new Error(fail.newSession);
      if (fail.busy > 0) { fail.busy--; throw new Error("busy"); }
      assert.equal(req.cwd, realpathSync(req.cwd), "the lifecycle refuses a symlinked folder");
      sessions.set(req.name, { running: true, pane: agent.pane, status: agent.status });
    },
    stopSession: async (name: string, typed: string) => {
      assert.equal(typed, name);
      if (fail.stopLimit > 0) { fail.stopLimit--; throw new Error("limit"); }
      calls.push(`stop ${name}`);
      const s = sessions.get(name); if (s === undefined) throw new Error("not_found"); s.running = false;
    },
    deleteSession: async (name: string) => {
      calls.push(`delete ${name}`);
      if (!sessions.has(name)) throw new Error("not_found");
      sessions.delete(name);
    },
  } as unknown as SetupServiceDeps["lifecycle"];
  const list = { providers: [{ p: "anthropic", name: "anthropic", n: 1 }], models: [{ p: "anthropic", id: "a", name: "a" }] };
  const testCalls: string[] = [];
  const rowProbes: unknown[] = [];
  let testOutcome: any = { ok: true, word: "ok", result: "answered", ms: 1200 };
  let testKindSeen: string | undefined;
  const providers = {
    authStatus: async (id: string) => (id === "google" ? "not_signed_in" : "not_found"),
    extensionDir: (id: string) => (id === "ollama-cloud" ? "/x" : undefined),
    rows: async (ids: string[], l: unknown, prefer: string[], probe?: unknown) => { testCalls.push(`rows ${ids.join(",")} ${l === undefined ? "-" : "list"} ${prefer.join(",")}`); rowProbes.push(probe); return ids.map((id) => ({ id, name: id, kind: "builtin" as const, status: "signed_in" as const, models: [], test: "not_tested" as const })); },
    test: async (ref: string, _l: unknown, kind?: string) => { testKindSeen = kind; testCalls.push(`test ${ref}`); return testOutcome; },
    lastTest: () => undefined,
  } as unknown as SetupServiceDeps["providers"];
  let modelsReply: any = { state: "ok" as const, at: 1, list };
  const audits: { event: string; fields: Record<string, unknown>; fp: string | undefined }[] = [];
  const deps: SetupServiceDeps = {
    cfg: { systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl", sessionPath: "/opt/pi/bin:/usr/bin", ...over.cfg },
    root, home, configDir, dataDir, configPath: join(configDir, "config.json"),
    hub, lifecycle, providers,
    ...(over.modelDefault !== undefined ? { modelDefault: over.modelDefault } : {}),
    models: { get: async () => modelsReply },
    catalogue: over.catalogue ?? {
      catalog: async () => [{ key: "dev", persona: "developer", model: "anthropic/a", thinking: "low", tab: "dev", lane: "build", available: true, access: "write" as const }],
      leadModel: async () => "anthropic/a",
    },
    audit: { log: (event, fields = {}, fp) => { audits.push({ event, fields, fp }); } },
    spawn, env: { HOME: home, XDG_RUNTIME_DIR: "/run/user/1", SECRET_TOKEN: "no" }, sleep: async () => {}, nodeExec: "/opt/node/bin/node",
  };
  let service = createSetupService(deps);
  const sent: SetupServerMsg[] = [];
  const conn = { fp: "abcd1234", origin: "http://127.0.0.1:8790", send: (m: SetupServerMsg) => { assert.ok(parseSetupServerMsg(JSON.stringify(m)) !== undefined, `the page's parser takes ${JSON.stringify(m).slice(0, 200)}`); sent.push(m); } };
  /** Sends one message and returns the answers it caused (background work not awaited). */
  const ask = async (m: SetupClientMsg, c = conn): Promise<SetupServerMsg[]> => {
    const from = sent.length;
    await service.handle(m, c);
    return sent.slice(from);
  };
  const one = async (m: SetupClientMsg, c = conn): Promise<any> => (await ask(m, c))[0];
  return {
    base, home, configDir, dataDir, setupDir, root, units, activeUnits, behaviour, agent, sessions, calls, prompts, fail, testCalls, rowProbes, audits, sent, conn, ask, one,
    setModels: (r: unknown) => { modelsReply = r; },
    testKindSeen: () => testKindSeen,
    setGate: (g: typeof gate) => { gate = g; },
    setTest: (o: any) => { testOutcome = o; },
    draft: () => (existsSync(join(setupDir, "draft.json")) ? JSON.parse(readFileSync(join(setupDir, "draft.json"), "utf8")) : null),
    restart: () => { service = createSetupService(deps); },
    idle: () => service.idle(),
    done: () => rmSync(base, { recursive: true, force: true }),
  };
}

const save = (rev: number, over: Record<string, unknown> = {}): SetupClientMsg => ({ t: "setup.save", rev, step: 2, features: ["core"], answers: { port: 9000 }, ...over }) as SetupClientMsg;
/** A pre-existing empty draft for tests that exercise save on an installed machine (a plain save on no draft is refused, b4-r 1). */
const seedDraft = (h: { setupDir: string }, over: Record<string, unknown> = {}): void => {
  mkdirSync(h.setupDir, { recursive: true });
  writeFileSync(join(h.setupDir, "draft.json"), JSON.stringify({ v: 1, rev: 0, step: 1, features: ["core"], answers: {}, ...over }), { mode: 0o600 });
};

test("[w99197bf0-b4] a plain get creates nothing: no draft stays no draft; installed, working folder and catalogue are answered", async () => {
  const h = harness();
  mkdirSync(join(h.root, "team-setup", "personas"), { recursive: true, mode: 0o755 });
  writeFileSync(join(h.root, "team-setup", "personas", "developer.md"), "persona\n", { mode: 0o644 });
  const s = await h.one({ t: "setup.get" });
  assert.equal(s.draft, null);
  assert.deepEqual(s.installed, ["core", "quota"]);
  assert.equal(s.workingDir, join(h.home, "projects"));
  assert.equal(s.port, 8790, "[r2 10] the real config port is sent with setup.state");
  assert.deepEqual(s.teamCatalog.roles[0], { key: "dev", persona: "developer", model: "anthropic/a", thinking: "low", tab: "dev", lane: "build", available: true, access: "write" });
  assert.equal(s.teamCatalog.leadModel, "anthropic/a");
  assert.equal(h.draft(), null);
  h.done();
});

test("[w99197bf0-b4] rerun hands out a fresh open draft from the current values; a plain get never reopens; an open draft is kept", async () => {
  const h = harness();
  const s = await h.one({ t: "setup.get", rerun: true });
  assert.deepEqual(s.draft.features, ["core", "quota"]);
  assert.equal(s.draft.step, 1);
  assert.equal(s.draft.finished, undefined);
  assert.equal(s.draft.answers.port, 8790);
  assert.equal(s.draft.answers.herdrBin, "/opt/herdr/herdr");
  assert.equal(statSync(join(h.setupDir, "draft.json")).mode & 0o777, 0o600);
  await h.ask(save(s.draft.rev, { step: 4, answers: { port: 9000 } }));
  const kept = await h.one({ t: "setup.get", rerun: true });
  assert.equal(kept.draft.step, 4, "a rerun in progress is not thrown away");
  await h.ask({ t: "setup.finish" });
  const plain = await h.one({ t: "setup.get" });
  assert.equal(plain.draft.finished, true);
  const again = await h.one({ t: "setup.get", rerun: true });
  assert.equal(again.draft.finished, undefined);
  assert.equal(again.draft.step, 1);
  assert.ok(again.draft.rev > plain.draft.rev);
  h.done();
});

test("[w99197bf0-b4] save: features and answers echoed exactly; an old rev is refused; with no draft the first rev is 0", async () => {
  const h = harness();
  seedDraft(h);
  assert.equal((await h.one(save(3))).code, "rev");
  const answers = { "core.sessionPath": ["/opt/b", "/opt/a"], port: 9000, workingDir: join(h.home, "projects", "x") };
  const s = await h.one(save(0, { features: ["quota", "core"], answers }));
  assert.equal(s.t, "setup.state");
  assert.deepEqual(s.draft.features, ["quota", "core"]);
  assert.deepEqual(s.draft.answers, answers);
  assert.equal(s.draft.rev, 1);
  assert.equal(s.workingDir, answers.workingDir);
  assert.deepEqual(await h.one(save(0)), { t: "setup.error", code: "rev", ref: "setup.save" });
  assert.equal(h.draft().rev, 1);
  h.done();
});

test("[w99197bf0-b4] check: the release's own door in a transient unit, a private request file, the answer passed on", async () => {
  const h = harness();
  seedDraft(h);
  await h.ask(save(0));
  const r = await h.one({ t: "setup.check" });
  assert.deepEqual(r, { t: "setup.check", items: [{ id: "pi", state: "ok", text: "pi" }] });
  const u = h.units[0]!;
  assert.deepEqual(u.request, { v: 1, op: "check", features: ["core"], answers: { port: 9000 } });
  assert.equal(u.mode, 0o600);
  for (const a of ["--user", "--collect", "--quiet", "--pipe", "--wait"]) assert.ok(u.args.includes(a), a);
  assert.ok(!u.args.some((a) => a.startsWith("--expand-environment")), "that flag does not exist before systemd 254");
  assert.ok(u.args.some((a) => /^--unit=herdr-webui-setup-read-[0-9a-f]{8}$/.test(a)));
  assert.ok(u.args.includes(`--setenv=PATH=/opt/node/bin:/opt/pi/bin:/usr/bin`), "the unit's PATH holds node");
  assert.ok(u.args.includes(`--setenv=HOME=${h.home}`));
  assert.ok(u.args.includes("--setenv=XDG_RUNTIME_DIR=/run/user/1"), "the engine talks to the user manager");
  assert.ok(u.args.includes(`--setenv=HERDR_WEBUI_CONFIG=${join(h.configDir, "config.json")}`));
  assert.deepEqual(u.args.slice(u.args.indexOf("/bin/bash"), u.args.indexOf("/bin/bash") + 3), ["/bin/bash", join(h.root, "deploy", "setup.sh"), "wizard-check"]);
  assert.equal(u.env.SECRET_TOKEN, undefined);
  assert.deepEqual(readdirSync(h.setupDir).filter((f) => f.startsWith("request-")), [], "the request is removed");
  h.done();
});

test("[w99197bf0-b4] a failed engine run: only its own refusal line, bounded; never other output", async () => {
  const h = harness();
  h.behaviour.check = () => ({ code: 3, err: "npm ERR /home/u/.npmrc _authToken=SECRET\nrefused: config.json is not valid JSON " + "x".repeat(400) + "\n" });
  const r = await h.one({ t: "setup.check" });
  assert.equal(r.code, "failed");
  assert.equal(r.ref, "setup.check");
  assert.ok(r.why.startsWith("config.json is not valid JSON"));
  assert.ok(r.why.length <= 200);
  h.behaviour.check = () => ({ out: "SECRET junk\n" });
  const j = await h.one({ t: "setup.check" });
  assert.equal(j.code, "failed");
  assert.ok(!JSON.stringify([r, j]).includes("SECRET"));
  h.done();
});

test("[w99197bf0-b4] apply sends what was planned (not the re-read draft), needs the consents, and is audited", async () => {
  const h = harness();
  seedDraft(h);
  await h.ask(save(0));
  assert.equal((await h.one({ t: "setup.apply", plan: HASH, consent: ["linger"] })).code, "changed", "nothing was planned yet");
  assert.equal((await h.one({ t: "setup.plan" })).plan.hash, HASH);
  await h.ask(save(1, { answers: { port: 9999 } }));
  assert.equal((await h.one({ t: "setup.apply", plan: HASH, consent: [] })).code, "consent");
  assert.ok(!h.units.some((u) => u.op === "apply"));
  assert.deepEqual(await h.ask({ t: "setup.apply", plan: HASH, consent: ["linger"] }), [], "the page follows the job");
  await h.idle();
  const u = h.units.at(-1)!;
  assert.equal(u.op, "apply");
  assert.deepEqual(u.request, { v: 1, op: "apply", features: ["core"], answers: { port: 9000 }, hash: HASH, consent: ["linger"] });
  assert.ok(!u.args.includes("--pipe"));
  assert.ok(u.args.some((a) => /^--unit=herdr-webui-setup-run-[0-9a-f]{8}$/.test(a)));
  assert.deepEqual(h.audits.find((a) => a.event === "setup_apply"), { event: "setup_apply", fields: { consent: "linger", scope: "all" }, fp: "abcd1234" });
  h.done();
});

test("[w99197bf0-b4] another hash on the re-plan is 'changed' and nothing is started; a run that leaves no job is reported", async () => {
  const h = harness();
  await h.ask({ t: "setup.plan" });
  h.behaviour.plan = () => ({ out: JSON.stringify({ t: "setup.plan", plan: plan({ hash: "b".repeat(64) }) }) });
  assert.equal((await h.one({ t: "setup.apply", plan: HASH, consent: ["linger"] })).code, "changed");
  assert.ok(!h.units.some((u) => u.op === "apply"));
  delete h.behaviour.plan;
  h.behaviour.writeJob = false;
  h.behaviour.runCode = 3;
  await h.ask({ t: "setup.apply", plan: HASH, consent: ["linger"] });
  await h.idle();
  assert.equal(h.sent.at(-1)!.t, "setup.error");
  assert.deepEqual([(h.sent.at(-1) as any).code, (h.sent.at(-1) as any).ref], ["failed", "setup.apply"]);
  h.done();
});

test("[w99197bf0-b4] one engine run at a time: busy while a run is on, also one started before a restart", async () => {
  const h = harness();
  h.behaviour.hold = true;
  await h.ask({ t: "setup.fix", id: "install-pi", confirm: true });
  assert.deepEqual(h.units[0]!.request, { v: 1, op: "fix", id: "install-pi", confirm: true });
  assert.equal((await h.one({ t: "setup.check" })).code, "busy");
  assert.equal((await h.one({ t: "setup.fix", id: "permissions", index: 1, confirm: true })).code, "busy");
  assert.equal((await h.one({ t: "setup.job" })).interrupted, undefined);
  h.units[0]!.finish(0);
  await h.idle();
  h.restart();
  h.activeUnits.push("herdr-webui-setup-run-12345678.service");
  assert.equal((await h.one({ t: "setup.fix", id: "install-pi", confirm: true })).code, "busy");
  assert.equal(h.units.length, 1);
  assert.equal(h.audits.filter((a) => a.event === "setup_fix")[0]!.fp, "abcd1234");
  h.done();
});

test("[w99197bf0-b4 + r2 rev1-2 P2 5] the job: interrupted; restore is offered whenever rollback.json exists and no run is active", async () => {
  const h = harness();
  assert.deepEqual(await h.one({ t: "setup.job" }), { t: "setup.job", job: null });
  mkdirSync(h.setupDir, { recursive: true });
  const running = jobOf({ state: "running", endedAt: undefined });
  delete running.endedAt;
  writeFileSync(join(h.setupDir, "job.json"), JSON.stringify(running), { mode: 0o600 });
  const leftover = join(h.setupDir, `request-${"0".repeat(16)}.json`); // the restart killed the waiting systemd-run
  writeFileSync(leftover, "{}", { mode: 0o600 });
  h.restart();
  assert.ok(!existsSync(leftover));
  assert.deepEqual(await h.one({ t: "setup.job" }), { t: "setup.job", job: running, interrupted: true });
  h.activeUnits.push("herdr-webui-setup-run-12345678.service");
  assert.deepEqual(await h.one({ t: "setup.job" }), { t: "setup.job", job: running });
  // old backups alone never offer restore (sec P1-1)
  writeFileSync(join(h.configDir, "config.json.bak-20261228T101010Z"), "{}", { mode: 0o600 });
  assert.deepEqual(await h.one({ t: "setup.job" }), { t: "setup.job", job: running }, "a .bak alone does not set restore");
  const rollbackPath = join(h.setupDir, "rollback.json");
  writeFileSync(rollbackPath, "{}", { mode: 0o600 });
  // [b4-r 3] a run that is still active never offers restore
  assert.deepEqual(await h.one({ t: "setup.job" }), { t: "setup.job", job: running }, "an active running apply does not offer restore");
  h.activeUnits.pop();
  const ans = await h.one({ t: "setup.job" });
  assert.equal(ans.restore, true);
  assert.equal(ans.job?.restorable, true, "the page learns restorable from the job");
  assert.ok(parseSetupJobAnswer(JSON.stringify(ans))?.job?.restorable === true, "the answer stays within the protocol");
  // [r2 5a] a refused apply or a fix replaced job.json: the offer stays while rollback.json exists
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(rollbackPath, old, old);
  writeFileSync(join(h.setupDir, "job.json"), JSON.stringify(jobOf({ state: "failed", startedAt: Date.now(), endedAt: Date.now() + 1 })), { mode: 0o600 });
  assert.equal((await h.one({ t: "setup.job" })).restore, true, "an old rollback snapshot is still offered");
  writeFileSync(join(h.setupDir, "job.json"), JSON.stringify(jobOf({ op: "fix", fix: "install-pi", state: "failed", startedAt: 1, endedAt: 2 })), { mode: 0o600 });
  const fixAns = await h.one({ t: "setup.job" });
  assert.equal(fixAns.restore, true, "a fix job does not hide the restore offer");
  assert.equal(fixAns.job?.restorable, true);
  // a good apply has cleared the record, so a done job with no record never offers restore
  writeFileSync(join(h.setupDir, "job.json"), JSON.stringify(jobOf({ state: "done", startedAt: 1, endedAt: 2 })), { mode: 0o600 });
  rmSync(rollbackPath, { force: true });
  assert.equal((await h.one({ t: "setup.job" })).restore, undefined, "no record = no restore offer");
  // with a record but no job at all (refused before a job was written), restore is still offered
  assert.equal((await h.one({ t: "setup.get" })).t, "setup.state");
  rmSync(join(h.setupDir, "job.json"), { force: true });
  writeFileSync(rollbackPath, "{}", { mode: 0o600 });
  const noJob = await h.one({ t: "setup.job" });
  assert.equal(noJob.restore, true, "no job file still offers restore when a record exists");
  assert.equal(noJob.job, null);
  writeFileSync(join(h.setupDir, "job.json"), JSON.stringify({ ...running, extra: "SECRET" }), { mode: 0o600 });
  const bad = await h.one({ t: "setup.job" });
  assert.equal(bad.job, null, "an unknown key is not passed on");
  assert.equal(bad.restore, true);
  h.done();
});

test("[b4-r e2e fault 4] before team apply (teamSetupDir unset) a role is available when the release persona exists", async () => {
  const role = (key: string, persona: string, available: boolean) => ({ key, persona, model: "anthropic/a", thinking: "low", tab: key, lane: "build", available, access: "write" as const });
  const h = harness({
    catalogue: {
      catalog: async () => [role("dev", "developer", false), role("ghost", "ghost", false), role("link", "linked", false), role("secrev", "security-reviewer", true)],
      leadModel: async () => "anthropic/a",
    },
  });
  mkdirSync(join(h.root, "team-setup", "personas"), { recursive: true, mode: 0o755 });
  writeFileSync(join(h.root, "team-setup", "personas", "developer.md"), "persona\n", { mode: 0o644 });
  writeFileSync(join(h.root, "outside.md"), "persona\n", { mode: 0o644 });
  symlinkSync(join(h.root, "outside.md"), join(h.root, "team-setup", "personas", "linked.md"));
  const st = await h.one({ t: "setup.get" });
  assert.deepEqual(st.teamCatalog.roles.map((r: { key: string; available: boolean }) => [r.key, r.available]), [
    ["dev", true], ["ghost", false], ["link", false], ["secrev", false],
  ]);
  h.done();
});

test("[b4-r 1] setup.save with no draft on a machine with install.json is refused; only rerun get makes a draft", async () => {
  const h = harness();
  const refused = await h.one(save(0));
  assert.equal(refused.t, "setup.error");
  assert.equal(refused.code, "bad_request");
  assert.equal(refused.ref, "setup.save");
  assert.match(refused.why ?? "", /Run setup again/);
  assert.equal(h.draft(), null, "no draft was made by the refused save");
  const made = await h.one({ t: "setup.get", rerun: true });
  assert.equal(made.t, "setup.state");
  assert.equal(made.draft.step, 1);
  assert.ok(h.draft() !== null, "rerun get creates the draft");
  const fresh = harness({ install: null });
  assert.equal((await fresh.one(save(0))).t, "setup.state", "a machine without install.json may start a draft");
  fresh.done();
  h.done();
});

test("[b4-r 6] a rerun draft takes working folder, model and team answers from the finished draft, config values on top", async () => {
  const h = harness();
  mkdirSync(h.setupDir, { recursive: true });
  const work = join(h.home, "projects", "team");
  const finished = {
    v: 1, rev: 5, step: 8, finished: true, features: ["core", "team"],
    answers: {
      port: 1234, herdrBin: "/old/herdr", workingDir: work, defaultModel: "anthropic/a",
      "team.preset": "custom", "team.roles": ["dev"], "team.models": { dev: "anthropic/a" }, "team.run": "host",
      "origin.url": "https://old.example.org", "origin.proxy": "other-machine", "origin.host": "10.0.0.1", "origin.pushSubject": "mailto:a@b.c",
      "containers.gitHost": "git.old.example.org", "containers.gitHostPort": 2222, "containers.image": "localhost/old:1",
    },
  };
  writeFileSync(join(h.setupDir, "draft.json"), JSON.stringify(finished), { mode: 0o600 });
  const s = await h.one({ t: "setup.get", rerun: true });
  assert.equal(s.t, "setup.state");
  assert.equal(s.draft.answers.workingDir, work, "working folder kept");
  assert.equal(s.draft.answers.defaultModel, "anthropic/a", "default model kept");
  assert.deepEqual(s.draft.answers["team.roles"], ["dev"], "team roles kept");
  assert.deepEqual(s.draft.answers["team.models"], { dev: "anthropic/a" }, "team models kept");
  assert.equal(s.draft.answers.port, 8790, "config values win over the old draft");
  assert.equal(s.draft.answers.herdrBin, "/opt/herdr/herdr", "config values win over the old draft");
  assert.deepEqual(s.draft.features, ["core", "quota"], "installed features, not the old draft's list");
  for (const k of ["origin.url", "origin.proxy", "origin.host", "origin.pushSubject", "containers.gitHost", "containers.gitHostPort", "containers.image"]) {
    assert.equal(Object.hasOwn(s.draft.answers, k), false, `[r2 sec2/rev4] config-removed ${k} is not brought back from the old draft`);
  }
  h.done();
});

test("[r2 7] an explicit rerun makes a new draft when config.json or install.json is newer than the open draft", async () => {
  const h = harness();
  seedDraft(h, { answers: { port: 1111, workingDir: "/home/u/kept", "origin.proxy": "other-machine" }, features: ["core"] });
  const draftPath = join(h.setupDir, "draft.json");
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(h.configDir, "config.json"), old, old);
  utimesSync(join(h.configDir, "install.json"), old, old);
  utimesSync(draftPath, new Date(), new Date());
  // neither install.json nor config.json newer: the open draft is resumed
  const kept = await h.one({ t: "setup.get", rerun: true });
  assert.equal(kept.draft.answers.port, 1111, "fresh open draft is kept");
  // config.json touched after the draft
  utimesSync(join(h.configDir, "config.json"), new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
  const fresh = await h.one({ t: "setup.get", rerun: true });
  assert.equal(fresh.draft.step, 1, "a new draft is made");
  assert.equal(fresh.draft.answers.port, 8790, "config value wins");
  assert.equal(fresh.draft.answers.workingDir, "/home/u/kept", "working folder carried");
  assert.equal(Object.hasOwn(fresh.draft.answers, "origin.proxy"), false, "config-less old answer is gone");
  h.done();
});

test("[w99197bf0-t1-r 1] a rerun draft carries the rerun marker through save and finish; a first-run draft does not", async () => {
  const h = harness();
  const got = await h.one({ t: "setup.get", rerun: true });
  assert.equal(got.draft.rerun, true, "the rerun marker is in the contract");
  const saved = await h.one({ t: "setup.save", rev: got.draft.rev, step: 2, features: ["core", "quota"], answers: { port: 9000 } });
  assert.equal(saved.draft.rerun, true, "a save keeps the marker");
  const fin = await h.one({ t: "setup.finish" });
  assert.equal(fin.draft.finished, true);
  assert.equal(fin.draft.rerun, true, "a finish keeps the rerun marker");
  const first = harness({ install: null });
  const firstDraft = await first.one({ t: "setup.save", rev: 0, step: 1, features: ["core"], answers: {} });
  assert.deepEqual(firstDraft.draft, { v: 1, rev: 1, step: 1, features: ["core"], answers: {} });
  h.done();
  first.done();
});

test("[b4-r 10] a run that left no job gives a neutral error, not the terminal-holds-it claim", async () => {
  const h = harness({ behaviour: { writeJob: false, runCode: 1 } });
  await h.ask({ t: "setup.fix", id: "install-pi", confirm: true });
  await h.idle();
  const r = h.sent.at(-1) as any;
  assert.equal(r.t, "setup.error");
  assert.equal(r.code, "failed");
  assert.doesNotMatch(r.why ?? "", /terminal holds it/);
  assert.match(r.why ?? "", /setup run failed/);
  h.done();
});

test("[w99197bf0-b4] the test session: created, pi seen, stopped and deleted, told through the job", async () => {
  const h = harness();
  h.fail.stopLimit = 2; // the lifecycle's cooldown right after the start
  await h.ask({ t: "setup.fix", id: "test-session", confirm: true });
  await h.idle();
  const job = parseSetupJob(readFileSync(join(h.setupDir, "job.json"), "utf8"))!;
  assert.deepEqual([job.op, job.fix, job.state], ["fix", "test-session", "done"]);
  assert.ok(job.steps.every((s) => s.state === "done"));
  const name = h.calls[0]!.split(" ")[1]!;
  assert.match(name, /^setup-check-[0-9a-f]{8}$/);
  assert.deepEqual(h.calls, [`new ${name} ${join(h.home, "projects")}`, `stop ${name}`, `delete ${name}`]);
  assert.equal(h.sessions.size, 0);
  h.fail.newSession = "agent_unavailable";
  await h.ask({ t: "setup.fix", id: "test-session", confirm: true });
  await h.idle();
  const failed = parseSetupJob(readFileSync(join(h.setupDir, "job.json"), "utf8"))!;
  assert.equal(failed.state, "failed");
  assert.match(failed.report.failed[0]!.why, /agent_unavailable/);
  h.done();
});

test("[w99197bf0-b4] sign in: the wizard's own session, /login only for an id pi knows, reused while it runs", async () => {
  const h = harness();
  for (const provider of ["nonsense", "claude-bridge"]) {
    const r = await h.one({ t: "setup.signin", provider });
    assert.deepEqual([r.code, r.ref], ["not_found", "setup.signin"], provider);
  }
  assert.equal(h.calls.length, 0);
  const s = await h.one({ t: "setup.signin", provider: "anthropic" });
  const name = s.sessions.signIn;
  assert.match(name, /^setup-[0-9a-f]{8}$/);
  assert.deepEqual(h.prompts, [{ name, text: "/login anthropic" }]);
  const again = await h.one({ t: "setup.signin", provider: "google" });
  assert.equal(again.sessions.signIn, name);
  assert.equal(h.calls.filter((c) => c.startsWith("new ")).length, 1);
  h.setGate({ ok: false, code: "draft", why: "a dialog is open" });
  assert.equal((await h.one({ t: "setup.signin", provider: "openai" })).t, "setup.state", "the dialog is open: the page goes to the terminal");
  assert.equal(h.prompts.length, 2);
  h.restart();
  assert.equal((await h.one({ t: "setup.get" })).sessions.signIn, name, "kept over a restart");
  h.done();
});

test("[w99197bf0-b4] sign in: a symlinked working folder is resolved and the lifecycle's cooldown waited out", async () => {
  const h = harness();
  seedDraft(h);
  mkdirSync(join(h.home, "real"));
  symlinkSync(join(h.home, "real"), join(h.home, "link"));
  await h.ask(save(0, { answers: { workingDir: join(h.home, "link") } }));
  h.fail.busy = 2;
  const s = await h.one({ t: "setup.signin", provider: "anthropic" });
  assert.equal(s.t, "setup.state");
  assert.ok(h.calls.at(-1)!.endsWith(join(h.home, "real")));
  h.done();
});

test("[w99197bf0-b4] sign in: a session without pi is removed, not reused for ever; a busy pi is left alone", async () => {
  const h = harness();
  h.agent.pane = false;
  const r = await h.one({ t: "setup.signin", provider: "anthropic" });
  assert.equal(r.code, "failed");
  assert.equal(h.sessions.size, 0);
  h.agent.pane = true;
  h.agent.status = "blocked";
  const s = await h.one({ t: "setup.signin", provider: "anthropic" });
  assert.equal(s.t, "setup.state", "a dialog is open: go to the terminal");
  assert.equal(h.prompts.length, 0);
  assert.equal(h.sessions.size, 1);
  h.done();
});

test("[lc130-b2] finish drops setup.intent from the finished draft", async () => {
  const h = harness();
  seedDraft(h);
  const saved = await h.one(save(0, { answers: { port: 9000, "setup.intent": "local" } }));
  assert.equal(saved.draft.answers["setup.intent"], "local");
  const done = await h.one({ t: "setup.finish" });
  assert.equal(done.draft.finished, true);
  assert.equal(Object.hasOwn(done.draft.answers, "setup.intent"), false);
  assert.equal(done.draft.answers.port, 9000, "other answers stay");
  assert.equal(Object.hasOwn(h.draft().answers, "setup.intent"), false);
  h.done();
});

test("[w99197bf0-b4] finish sets finished and deletes only the sessions the wizard made", async () => {
  const h = harness();
  h.sessions.set("mine", { running: true, pane: true });
  h.sessions.set("setup-00000000", { running: true, pane: true });
  const s = await h.one({ t: "setup.signin", provider: "anthropic" });
  const done = await h.one({ t: "setup.finish", deleteSessions: true });
  assert.equal(done.draft.finished, true);
  assert.equal(done.draft.step, 8);
  assert.equal(done.sessions, undefined);
  assert.ok(!h.sessions.has(s.sessions.signIn));
  assert.ok(h.sessions.has("mine") && h.sessions.has("setup-00000000"));
  assert.equal(h.audits.find((a) => a.event === "setup_finish")!.fp, "abcd1234");
  h.done();
});

test("[w99197bf0-b4] providers and the test call: the list and the team's models go along; audited; limits become codes", async () => {
  const h = harness();
  seedDraft(h);
  await h.ask(save(0, { answers: { defaultModel: "anthropic/a", "team.models": { lead: "openai/b" } } }));
  const a = await h.one({ t: "setup.auth", providers: ["anthropic", "openai"] });
  assert.equal(a.providers.length, 2);
  assert.deepEqual(h.testCalls, ["rows anthropic,openai list anthropic/a,openai/b"]);
  assert.deepEqual(await h.one({ t: "setup.test", model: "anthropic/a", confirm: true }), { t: "setup.test", model: "anthropic/a", kind: "reply", result: "answered", word: "ok", ms: 1200 });
  assert.deepEqual(h.audits.find((x) => x.event === "setup_test"), { event: "setup_test", fields: { model: "anthropic/a", kind: "reply", result: "ok" }, fp: "abcd1234" });
  h.setTest({ ok: false, code: "limit" });
  assert.deepEqual(await h.one({ t: "setup.test", model: "anthropic/a", confirm: true }), { t: "setup.error", code: "limit", ref: "setup.test" });
  h.done();
});

test("[lc130-s1b] setup.auth puts the chosen Relay default and pi's default first in prefer", async () => {
  const h = harness({ modelDefault: () => ({ mode: "model", ref: "openai/m98" }) });
  seedDraft(h);
  const models = Array.from({ length: 100 }, (_, i) => ({ p: "openai", id: `m${i}`, name: `m${i}` }));
  h.setModels({ state: "ok", at: 1, list: { providers: [{ p: "openai", name: "openai", n: 100 }], models, default: { p: "openai", id: "m99" } } });
  const a = await h.one({ t: "setup.auth", providers: ["openai"] });
  assert.equal(a.providers.length, 1);
  assert.deepEqual(h.testCalls.at(-1), "rows openai list openai/m98,openai/m99");
  await h.ask(save(0, { answers: { defaultModel: "anthropic/a", "team.models": { lead: "openai/m50" } } }));
  await h.one({ t: "setup.auth", providers: ["openai"] });
  assert.deepEqual(h.testCalls.at(-1), "rows openai list openai/m98,openai/m99,anthropic/a,openai/m50");
  h.done();
});

test("[lc130-s1b] main gives the setup service the live modelDefault getter", () => {
  const src = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const at = src.indexOf("createSetupService({");
  assert.ok(at > 0);
  const block = src.slice(at, src.indexOf("});", at));
  assert.match(block, /modelDefault: \(\) => settings\.get\(\)\.modelDefault/);
});

test("[lc130-p1] setup.auth forwards the probe's extensions/models.json problem; setup.test forwards kind tools and audits the fixed word", async () => {
  const h = harness();
  seedDraft(h);
  h.setModels({ state: "ok", at: 1, list: { providers: [{ p: "anthropic", name: "anthropic", n: 1 }], models: [{ p: "anthropic", id: "a", name: "a" }] }, problem: "models_json", extensions: ["my-ext"] });
  const a = await h.one({ t: "setup.auth", providers: ["anthropic"] });
  assert.deepEqual(h.rowProbes.at(-1), { extensions: ["my-ext"], modelsProblem: true });
  assert.equal(a.problem, "models_json");
  h.setTest({ ok: true, word: "no_tools", result: "failed" });
  const r = await h.one({ t: "setup.test", model: "anthropic/a", confirm: true, kind: "tools" });
  assert.equal(h.testKindSeen(), "tools");
  assert.deepEqual(r, { t: "setup.test", model: "anthropic/a", kind: "tools", result: "failed", word: "no_tools" });
  assert.deepEqual(h.audits.find((x) => x.event === "setup_test"), { event: "setup_test", fields: { model: "anthropic/a", kind: "tools", result: "no_tools" }, fp: "abcd1234" });
  h.done();
});

test("[w99197bf0-b4] Finish securing: only from the new https address; its apply drops all logins at the next start", async () => {
  const h = harness();
  seedDraft(h);
  await h.ask(save(0, { features: ["core", "origin"], answers: { "access.mode": "same-host", "origin.url": "https://box.example", "origin.proxy": "same-host" } }));
  assert.equal((await h.one({ t: "setup.plan", scope: "secure" })).code, "confirm");
  assert.equal(h.units.length, 0);
  const https = { ...h.conn, origin: "https://box.example" };
  assert.equal((await h.one({ t: "setup.plan", scope: "secure" }, https)).plan.hash, HASH);
  assert.equal((await h.one({ t: "setup.apply", plan: HASH, consent: ["linger"] })).code, "confirm", "apply asks again");
  await h.ask({ t: "setup.apply", plan: HASH, consent: ["linger"] }, https);
  await h.idle();
  assert.equal(h.units.at(-1)!.request.scope, "secure");
  const logins = join(h.configDir, "sessions.json");
  writeFileSync(logins, "{}");
  dropLoginsIfMarked(h.dataDir, h.configDir, false);
  assert.ok(existsSync(logins), "rolled back: nothing changed, logins stay");
  await h.ask({ t: "setup.apply", plan: HASH, consent: ["linger"] }, https);
  await h.idle();
  dropLoginsIfMarked(h.dataDir, h.configDir, true);
  assert.ok(!existsSync(logins));
  writeFileSync(logins, "{}");
  dropLoginsIfMarked(h.dataDir, h.configDir, true);
  assert.ok(existsSync(logins), "only once");
  h.done();
});

test("[w99197bf0] a $ in a path reaches the engine literally", () => {
  assert.equal(unitArg("/home/a$b/$HOME/x"), "/home/a$$b/$$HOME/x");
  assert.equal(unitArg("/plain"), "/plain");
});
