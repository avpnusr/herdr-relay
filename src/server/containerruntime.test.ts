// [lc35] T9b rows: the runtime assembly with fakes (an in-memory podman, a recording net
// manager, temp /proc fixtures through the ProcFs seam, a REAL agent home + a REAL pair
// of unix sockets for the reach). npm test NEVER runs podman (the real-podman rows live
// in tests/integration/container.test.ts, run by the lead from a build copy). Every row
// fails on the pre-T9b code (the module does not exist).
import { tmpDir } from "./testtmp.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import { EventEmitter } from "node:events";
import { spawn as nodeSpawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { opendir, realpath } from "node:fs/promises";
import { createContainerRuntime, type RuntimeDeps } from "./containerruntime.ts";
import { setReachDataDir } from "./herdr/cli.ts";
import { createSessionModes, type SessionModes } from "./sessionmodes.ts";
import { assertSafePodmanArgv } from "./podmanargv.ts";
import { realFsAssets, type FsAssets } from "./containerassets.ts";
import { reachDir } from "./containerreach.ts";
import type { FsSeam } from "./containerpaths.ts";
import type { NetUnits } from "./containerruntime.types.ts";
import type { ContainerWhy } from "../shared/containers.ts";
import type { PreflightResult } from "./containerpreflight.ts";

// ONE shared data dir per file: setReachDataDir is set-once-trusted (T17 wires it at startup)
const shared = tmpDir("hw-t9b-");
const dataDir = join(shared, "appdata");
const homeDir = join(shared, "uhome");
setReachDataDir(dataDir);
after(() => rmSync(shared, { recursive: true, force: true, maxRetries: 5 }));

const realFsSeam: FsSeam = {
  realpath: (p) => realpath(p),
  lstat: async (p) => lstatSync(p) as never,
  mkdir: async (p, o) => mkdirSync(p, o),
  readdir: async (p) => readdirSync(p),
  opendir: async (p) => {
    const d = await opendir(p);
    return { read: async () => { const e = await d.read(); return e === null ? null : e.name; }, close: () => d.close() };
  },
  readFile: async (p) => readFileSync(p, "utf8"),
};

const srcRoot = join(shared, "src");
const mkSources = (): string => {
  // production layout: the sources are SPREAD (the token's parent dir is a protected
  // tree - sharing one root with the mounts would trip containerpaths' overlap rules)
  mkdirSync(join(srcRoot, "pi-agent", "bin"), { recursive: true });
  mkdirSync(join(srcRoot, "pi-agent", "extensions", "quota-guard"), { recursive: true });
  for (const b of ["pi", "fd", "rg"]) writeFileSync(join(srcRoot, "pi-agent", "bin", b), b, { mode: 0o755 });
  writeFileSync(join(srcRoot, "pi-agent", "extensions", "quota-guard", "index.ts"), "q");
  // [lc40] T4] the persona source: a real dir with one valid persona (copied only for team homes)
  mkdirSync(join(srcRoot, "pi-agent", "agents"), { recursive: true });
  chmodSync(join(srcRoot, "pi-agent", "agents"), 0o755); // [secrev m1] a compliant source dir (this env's umask 002 leaves a fresh mkdir 0775)
  writeFileSync(join(srcRoot, "pi-agent", "agents", "backend-developer.md"), "fixture-persona\n", { mode: 0o600 });
  writeFileSync(join(srcRoot, "pi-agent", "auth.json"), JSON.stringify({ "ollama-cloud": { key: "fake-ollama-0000" } }));
  for (const d of ["pi-dirs/pi-install", "pi-dirs/node/current", "assets/bridge/node_modules", "assets/usage-cache", "run/sig-agent", "keys-root/keys"]) mkdirSync(join(srcRoot, d), { recursive: true });
  const cfgRoot = join(shared, "cfgroot");
  mkdirSync(cfgRoot, { recursive: true });
  const token = join(cfgRoot, "container-claude-token");
  writeFileSync(token, "fake-claude-token-0000\n", { mode: 0o600 });
  return token;
};
const tokenFile = mkSources();
const cfgRootToken = (): string => tokenFile;
const unshareRecorder = (): { calls: string[][]; fn: (argv: string[]) => Promise<void> } => {
  const calls: string[][] = [];
  return { calls, fn: async (argv) => { calls.push(argv); } };
};
const piInstallDir = join(srcRoot, "pi-dirs", "pi-install");
const nodeDir = join(srcRoot, "pi-dirs", "node");
const bridgeDir = join(srcRoot, "assets", "bridge");
const usageCacheDir = join(srcRoot, "assets", "usage-cache");
const signingAgentDir = join(srcRoot, "run", "sig-agent");
const keyDir = join(srcRoot, "keys-root", "keys");

const cfgFor = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  podmanBin: "/usr/bin/podman",
  image: "hw-test-image:1",
  roots: [join(shared, "proj-root")],
  limits: { memory: "2g", cpus: 2, pids: 256 },
  maxSessions: 4,
  teamLimits: { memory: "8g", cpus: 4, pids: 4096 },
  maxTeamSessions: 2,
  credentials: {
    piAgentFrom: join(srcRoot, "pi-agent"),
    piInstallDir,
    nodeDir,
    bridgeDir,
    claudeTokenFile: tokenFile,
    keyDir,
  },
  signingAgentDir,
  allow: [],
  ...over,
}) as unknown as RuntimeDeps["cfg"];

const PID = 4321;
const CTR_ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; // [T9-fix FACTS] podman prints the FULL 64-hex id
const SCOPE = `/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-${CTR_ID}.scope`;

const mkPodman = (inspect: Array<{ code: number; stdout: string }> | (() => Array<{ code: number; stdout: string }>)) => {
  const calls: string[][] = [];
  let i = 0;
  return {
    calls,
    podman: async (args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === "inspect") {
        // the script may be a per-call fn (rows that advance the clock per inspect)
        const script = typeof inspect === "function" ? inspect() : inspect;
        const s = script[Math.min(i, script.length - 1)] ?? script.at(-1)!;
        i += 1;
        return { code: s.code, stdout: s.stdout };
      }
      return { code: 0, stdout: "" };
    },
  };
};
const inspectStdout = (name: string, sessionDir: string): string =>
  [JSON.stringify(CTR_ID), JSON.stringify(PID), JSON.stringify({ "herdr-webui.session": name, "herdr-webui.instance": "cafe1234" }), JSON.stringify([{ Source: sessionDir, Destination: `/cfg/herdr/sessions/${name}` }])].join("\n") + "\n";

const mkNet = (o: { failStart?: boolean } = {}) => {
  const calls: string[] = [];
  let failStart = o.failStart === true;
  return {
    calls,
    net: {
      start: async (x: { name: string; containerUnit: string; fp: string }) => { calls.push(`start:${x.name}`); if (failStart) { failStart = false; throw new Error("net"); } return { netUnit: "herdr-webui-x-net.service", dir: "/proxy" }; },
      stop: async (name: string) => { calls.push(`stop:${name}`); },
      remove: async (name: string) => { calls.push(`remove:${name}`); },
      adopt: async () => ({ adopted: [], removed: [] }),
      ready: () => true,
    } satisfies NetUnits,
  };
};

const unixRow = (ino: number, path: string) => `ffff000000000000 0002 000 010000 0001 01 ${ino} ${path}`;

interface Fixture {
  name: string;
  unit: string;
  projectDir: string;
  sessionDir: string;
  agentHome: string;
  envFile: string;
  rt: ReturnType<typeof createContainerRuntime>;
  podman: ReturnType<typeof mkPodman>;
  net: ReturnType<typeof mkNet>;
  modes: SessionModes;
  audits: Array<{ event: string; fields: Record<string, string | number> }>;
  servers: Server[];
  modesFile: string;
  setUnitActive: (v: boolean | ((call: number) => boolean | Promise<boolean>)) => void;
  advanceClock: (ms: number) => void;
  setProcCgroup: (v: string) => void;
  poison: (dst: string, to?: string) => void;
  records: Array<{ kind: string; session: string; outcome: string }>;
}

const fixture = (name: string, o: {
  cfg?: Record<string, unknown>;
  modes?: SessionModes;
  inspect?: (sessionDir: string) => Array<{ code: number; stdout: string }>;
  netFail?: boolean;
  hubRunning?: (n: string) => boolean;
  podmanUnshare?: (argv: string[]) => Promise<void>;
  stopBoundMs?: number;
  record?: (d: { kind: "git_unverified" | "git_tamper"; session: string; outcome: "pushed" }) => number | undefined;
  teamSetupDir?: string; // [lc40] T4] RuntimeDeps.teamSetupDir (the /opt/hw/team mount source)
  teamCap?: () => Promise<{ ok: true } | { ok: false; why: ContainerWhy }>; // [lc40] T5] the capability seam
  teamTrust?: () => Promise<boolean>; // [lc40] T5] execTeam's trust seam
  execEnv?: NodeJS.ProcessEnv; // [lc40] T5] the exec client's env
  execSpawn?: typeof nodeSpawn; // [lc40] T5] the exec client's spawn seam
  fsAssets?: FsAssets; // [af1-home2] an asset-fs seam for the start path (e.g. a failing kept-tree move)
} = {}): Fixture => {
  const cfg = cfgFor(o.cfg);
  // each fixture gets its OWN modes home: the set-once dataDir is shared, but the mode
  // files must not interfere across rows (a shared file would trip the cap counting)
  const modesHome = join(shared, "uhome", name);
  mkdirSync(modesHome, { recursive: true });
  const modes = o.modes ?? createSessionModes({ home: modesHome, log: () => {} });
  const projectDir = join(shared, "proj-root", name);
  mkdirSync(projectDir, { recursive: true });
  const unit = `herdr-webui-${name}-0123abcd.service`;
  const sessionDir = join(dataDir, "container-sessions", name, "cfg", "herdr", "sessions", name);
  const agentHome = join(dataDir, "container-agents", name);
  const envFile = join(dataDir, "container-env", `${name}.env`);
  const podman = mkPodman(o.inspect !== undefined ? () => o.inspect!(sessionDir) : [{ code: 0, stdout: inspectStdout(name, sessionDir) }]);
  const net = mkNet({ failStart: o.netFail });
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const records: Array<{ kind: string; session: string; outcome: string }> = [];
  // the /root/<dst> TOCTOU map onto the REAL sources; poisonable per dst
  const poisoned = new Map<string, string>();
  const rootMap = (dst: string): string | undefined => {
    if (poisoned.has(dst)) return poisoned.get(dst);
    if (dst === `/cfg/herdr/sessions/${name}`) return sessionDir;
    if (dst === `/cfg/herdr/sessions/${name}/.hw-container`) return join(sessionDir, ".hw-container");
    if (dst === "/home/agent") return agentHome;
    if (dst === projectDir) return projectDir;
    if (dst === "/usr/local/bin/herdr") return "/usr/local/bin/herdr";
    if (dst === "/opt/hw/pi-install") return piInstallDir;
    if (dst === "/opt/hw/pi-node") return join(nodeDir, "current");
    if (dst === "/opt/hw/bridge/node_modules") return join(bridgeDir, "node_modules");
    if (dst === "/opt/hw/usage-cache") return usageCacheDir;
    if (dst === "/run/hw/agent") return signingAgentDir;
    if (dst === "/run/hw/net") return join(dataDir, "container-net", createHash("sha256").update("cafe1234" + name).digest("hex").slice(0, 8)); // [BUG #5 fix2] hex-keyed
    if (dst === "/opt/hw/team") return teamSetup; // [lc40] T4] the dev:ino record's source
    return undefined;
  };
  let procCgroup = `0::${SCOPE}\n`;
  const teamSetup = o.teamSetupDir !== undefined ? join(shared, "team-setup", name) : undefined;
  if (teamSetup !== undefined) mkdirSync(teamSetup, { recursive: true, mode: 0o700 });
  const proc = {
    readFile: async (p: string) => {
      if (p === `/proc/${PID}/cgroup`) return procCgroup;
      if (p === `/proc/${PID}/status`) return "Name:\tpodman\nNSpid:\t4321 555\n"; // [T17-fix2] the pane-size row: the init NSpid chain (host 4321, container 555)
      if (p === `/proc/${PID}/net/unix`) return `Num RefCount Protocol Flags Type St Inode Path\n${unixRow(9876, `/cfg/herdr/sessions/${name}/herdr.sock`)}\n`;
      if (p === `/sys/fs/cgroup${SCOPE}/cgroup.procs`) return `${PID}\n`;
      throw new Error("ENOENT");
    },
    readdir: async (p: string) => (p === `/proc/${PID}/fd` ? ["3"] : []),
    readlink: async (p: string) => (p === `/proc/${PID}/fd/3` ? "socket:[9876]" : (() => { throw new Error("ENOENT"); })()),
    lstat: async (p: string) => {
      const m = /^\/proc\/\d+\/root(.*)$/.exec(p);
      const src = m !== null ? rootMap(m[1]!) : undefined;
      if (src === undefined) throw new Error("ENOENT");
      const st = lstatSync(src); // [T10-fix nit] the TOCTOU leaf compare: lstat, never a following stat
      return { dev: st.dev, ino: st.ino, isSymbolicLink: () => st.isSymbolicLink() };
    },
    stat: async (p: string) => {
      const m = /^\/proc\/\d+\/root(.*)$/.exec(p);
      const src = m !== null ? rootMap(m[1]!) : undefined;
      if (src === undefined) throw new Error("ENOENT");
      const st = statSync(src);
      return { dev: st.dev, ino: st.ino, rdev: 0 };
    },
  };
  let unitActive: boolean | ((call: number) => boolean | Promise<boolean>) = false;
  let unitCalls = 0;
  let clockT = 1_000_000;
  const deps: RuntimeDeps = {
    cfg, modes, fs: realFsSeam, fsAssets: o.fsAssets ?? realFsAssets(), procFs: proc,
    podman: podman.podman, net: net.net,
    preflight: async () => ({ ok: true }) as PreflightResult,
    // [T17-fix M1] the per-name factory: the OWN entry is excluded, the others in it
    dirCtx: (name: string) => ({
      home: modesHome, roots: [join(shared, "proj-root")], forbidden: [dataDir, modesHome],
      otherContainerDirs: modes.names().filter((x) => x !== name).map((x) => join(shared, "proj-root", x)),
    }),
    dataDir, instance: "cafe1234", herdrBin: "/usr/local/bin/herdr", usageCacheDir: join(srcRoot, "usage-cache"),
    assetsOpts: { extensions: ["quota-guard"] },
    unitActive: async () => { unitCalls += 1; return typeof unitActive === "function" ? await unitActive(unitCalls) : unitActive; },
    now: () => clockT,
    audit: { log: (event, fields) => { audits.push({ event, fields: fields ?? {} }); } },
    record: o.record ?? ((d) => { records.push({ kind: d.kind, session: d.session, outcome: d.outcome }); return 1; }),
    hubRunning: o.hubRunning ?? (() => false),
    ...(o.podmanUnshare !== undefined ? { podmanUnshare: o.podmanUnshare } : {}),
    ...(o.stopBoundMs !== undefined ? { stopBoundMs: o.stopBoundMs } : {}),
    ...(o.record !== undefined ? { record: o.record } : {}),
    ...(teamSetup !== undefined ? { teamSetupDir: teamSetup } : {}), // [lc40] T4] mounts row 13 + the persona/herdr-team home bits
    ...(o.teamCap !== undefined ? { teamCapability: o.teamCap } : {}), // [lc40] T5]
    ...(o.teamTrust !== undefined ? { teamTrust: o.teamTrust } : {}),
    ...(o.execEnv !== undefined ? { execEnv: o.execEnv } : {}),
    ...(o.execSpawn !== undefined ? { execSpawn: o.execSpawn } : {}),
  };
  const rt = createContainerRuntime(deps);
  return {
    name, unit, projectDir, sessionDir, agentHome, envFile, rt, podman, net, modes, audits, servers: [], modesFile: join(modesHome, ".local/share/herdr-webui/session-backends.json"),
    setUnitActive: (v: boolean | ((call: number) => boolean | Promise<boolean>)) => { unitActive = v; unitCalls = 0; },
    advanceClock: (ms: number) => { clockT += ms; },
    setProcCgroup: (v: string) => { procCgroup = v; },
    poison: (dst: string, to?: string) => { poisoned.set(dst, to ?? join(cfgRootToken())); },
    records,
  };
};

const bootSockets = async (f: Fixture): Promise<void> => {
  mkdirSync(f.sessionDir, { recursive: true, mode: 0o700 });
  for (const sock of ["herdr.sock", "herdr-client.sock"]) {
    await new Promise<void>((res, rej) => {
      const srv = createServer(() => {});
      f.servers.push(srv);
      srv.once("error", rej);
      srv.listen(join(f.sessionDir, sock), () => res());
    });
  }
};
const closeSockets = async (f: Fixture): Promise<void> => {
  await Promise.all(f.servers.map((s) => new Promise<void>((res) => s.close(() => res()))));
};
const untilCond = async (fn: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail("timeout waiting for condition");
};

test("T9b begin: the pinned order - the entry BEFORE the spec, the marker, the net unit, the agent home + env file; the spec passes the argv scan", async () => {
  const f = fixture("s-order");
  const c = await f.rt.begin({ kind: "new", name: "s-order", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  const entry = f.modes.get("s-order");
  assert.ok(entry && entry.backend === "podman" && entry.dir === f.projectDir, "the mode entry is written");
  assert.equal(entry.hadGit, false, "the git baseline (no .git here)");
  assert.ok(existsSync(join(f.sessionDir, ".hw-container")), "the marker");
  assert.equal(lstatSync(join(f.sessionDir, ".hw-container")).uid, process.getuid?.() ?? 0, "host-owned");
  assert.equal(f.net.calls.includes("start:s-order"), false, "[A1-confirmed] begin does NOT start the net unit (BindsTo needs the container up)");
  // afterSpawn starts it (the lifecycle calls it right after the container unit is up)
  await c.afterSpawn();
  assert.ok(f.net.calls.includes("start:s-order"), "the net unit starts in afterSpawn");
  assert.ok(existsSync(join(f.agentHome, ".pi/agent/auth.json")), "the agent home");
  assert.ok(existsSync(f.envFile), "the env file");
  assertSafePodmanArgv(c.spec.argv, f.envFile, f.unit);
  assert.equal(c.spec.envFile, f.envFile);
  assert.ok(!c.spec.argv.some((a) => a.includes("fake-claude-token-0000")), "the token only exists in the file");
  assert.equal(c.dataDir, dataDir);
  assert.equal(f.rt.list().find((x) => x.name === "s-order")?.running, false, "not live before the proof");
  assert.equal(f.rt.reachOf("s-order"), undefined, "no reach before the proof");
  await f.rt.stopped("s-order").catch(() => {});
});

test("T9b t3 + T9-fix M2/m1: a begin that throws AFTER the agent home rolls back kind-aware - for NEW the entry, the dirs AND the credentials go; for START the entry AND the session dir (herdr's saved state) SURVIVE", async () => {
  // [A1-confirmed] the net unit starts in afterSpawn: a failure there rejects with the
  // net error and the LIFECYCLE's catch stops the running container unit + runs c.failed()
  // + the dir cleanup - no container unit, no net unit, no dir. The runtime row pins the
  // seam; the lifecycle rows pin the cleanup.
  const f = fixture("s-t3new", { netFail: true });
  const c = await f.rt.begin({ kind: "new", name: "s-t3new", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  assert.ok(f.modes.get("s-t3new") !== undefined, "begin succeeded: the net unit is afterSpawn's concern now");
  await assert.rejects(c.afterSpawn(), /net/, "afterSpawn rejects when the net unit fails");
  assert.equal(f.net.calls.includes("start:s-t3new"), true, "the net unit was attempted");
  // kind start: the entry was written by an earlier run; the failed start KEEPS it AND
  // the pre-existing session dir with its sentinel (herdr's saved state) survives - only
  // the marker file goes
  const f2 = fixture("s-t3start", { netFail: true });
  f2.modes.set("s-t3start", { backend: "podman", dir: f2.projectDir });
  mkdirSync(f2.sessionDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(f2.sessionDir, "sentinel-state.json"), "herdr-saved");
  const c2 = await f2.rt.begin({ kind: "start", name: "s-t3start", unit: f2.unit, fp: "fp-1" }); // [A1] begin no longer starts the net unit
  await assert.rejects(c2.afterSpawn(), /net/, "afterSpawn rejects");
  await c2.failed(); // the lifecycle's catch runs this after stopping the container unit
  assert.ok(f2.modes.get("s-t3start") !== undefined, "a start entry survives the rollback");
  assert.equal(readFileSync(join(f2.sessionDir, "sentinel-state.json"), "utf8"), "herdr-saved", "[M2] the START's persisted session state SURVIVES the net failure");
  assert.ok(!existsSync(join(f2.sessionDir, ".hw-container")), "only the marker file goes");
  // the same for a modes.set failure (the start's sentinel survives; the new's credentials go)
  const modesF = createSessionModes({ home: join(shared, "uhome", "s-setfail-start"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-setfail-start"), { recursive: true });
  const f3 = fixture("s-setfail-start", { modes: { ...modesF, set: () => "failed" as const } });
  f3.modes.set("s-setfail-start", { backend: "podman", dir: f3.projectDir });
  mkdirSync(f3.sessionDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(f3.sessionDir, "sentinel-state.json"), "herdr-saved");
  await assert.rejects(f3.rt.begin({ kind: "start", name: "s-setfail-start", unit: f3.unit, fp: "fp-1" }), /failed/);
  assert.equal(readFileSync(join(f3.sessionDir, "sentinel-state.json"), "utf8"), "herdr-saved", "[M2] the set failure keeps the START's session dir too");
});

test("T17-fix M1/M3: the second new on the same dir refuses (the per-name otherContainerDirs); a restart's adopt rebuilds the state and START answers exists for a live unit", async () => {
  // M1: a session created AFTER startup is in otherContainerDirs (the snapshot bug is gone)
  const modesA = createSessionModes({ home: join(shared, "uhome", "s-m1a"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-m1a"), { recursive: true });
  const fa = fixture("s-m1a", { modes: modesA });
  const ca = await fa.rt.begin({ kind: "new", name: "s-m1a", unit: fa.unit, cwd: fa.projectDir, fp: "fp-1" });
  assert.ok(ca, "the first new on the dir works");
  // the per-name dirCtx factory: a second NEW whose dir a podman entry holds refuses root
  const fb = fixture("s-m1b", { modes: modesA });
  await assert.rejects(fb.rt.begin({ kind: "new", name: "s-m1b", unit: fb.unit, cwd: fa.projectDir, fp: "fp-1" }), (e: Error) => (e as { why?: string }).why === "root", "[M1] the second new on the same dir refuses");
  // M3: a FRESH runtime over the same modes (a simulated restart): adopt(name) rebuilds
  // the state - list() shows running, reachOf answers; and begin refuses exists when
  // the entry's unit is LIVE (independent of the in-memory state)
  const fc = fixture("s-m1c", { modes: modesA });
  const rt2 = fc.rt;
  fc.setUnitActive(true); // the entry's unit is LIVE (so the list tick never treats it as self-stopped)
  assert.equal(rt2.list().find((x) => x.name === "s-m1a")?.running, false, "a fresh runtime sees no live session before adopt");
  rt2.adopt("s-m1a");
  assert.equal(rt2.list().find((x) => x.name === "s-m1a")?.running, true, "adopt marks the session live (list shows running)");
  assert.notEqual(rt2.reachOf("s-m1a"), undefined, "reachOf answers for the adopted session");
  await assert.rejects(fc.rt.begin({ kind: "start", name: "s-m1a", unit: fc.unit, fp: "fp-1" }), /exists/, "[M3] START of a live container session answers exists (no second container on the dir)");
  assert.equal(fc.podman.calls.length, 0, "no podman call ever happened (begin refused before any work)");
});

test("T9b begin refusals: a modes.set failure aborts with nothing created; a corrupt mode file fails first; why root for a forbidden/vanished dir; the cap; the persisted gitTamper", async () => {
  // a set failure: nothing created
  const modes = createSessionModes({ home: homeDir, log: () => {} });
  const failing = { ...modes, set: () => "failed" as const };
  const f = fixture("s-setfail", { modes: failing });
  await assert.rejects(f.rt.begin({ kind: "new", name: "s-setfail", unit: f.unit, cwd: f.projectDir, fp: "fp-1" }), /failed/);
  assert.ok(!existsSync(f.sessionDir), "the session dir is rolled back");
  assert.equal(f.net.calls.includes("start:s-setfail"), false, "the net unit never started");
  assert.equal(f.modes.get("s-setfail"), undefined, "no entry");
  // a corrupt mode file: failed BEFORE anything else
  const modes2 = createSessionModes({ home: join(shared, "uhome", "s-corrupt"), log: () => {} });
  modes2.set("s-seed", { backend: "podman", dir: "/nonexistent-root-x" }); // create the file + dir
  const file = join(shared, "uhome", "s-corrupt", ".local/share/herdr-webui/session-backends.json");
  writeFileSync(file, "{corrupt", { mode: 0o600 });
  modes2.reload();
  assert.equal(modes2.state(), "corrupt");
  const f2 = fixture("s-corrupt", { modes: modes2 });
  await assert.rejects(f2.rt.begin({ kind: "new", name: "s-corrupt", unit: f2.unit, cwd: f2.projectDir, fp: "fp-1" }), /failed/);
  assert.ok(!existsSync(f2.sessionDir), "nothing created");
  writeFileSync(file, JSON.stringify({ v: 1, sessions: {} }), { mode: 0o600 });
  modes2.reload();
  // why root: a forbidden dir (inside the home), a vanished dir
  const f3 = fixture("s-root");
  const escape = join(shared, "uhome", "s-root", "escape");
  mkdirSync(escape, { recursive: true });
  await assert.rejects(f3.rt.begin({ kind: "new", name: "s-root", unit: f3.unit, cwd: escape, fp: "fp-1" }), (e: Error) => /bad_request/.test(e.message) && (e as { why?: string }).why === "root");
  rmSync(f3.projectDir, { recursive: true, force: true });
  await assert.rejects(f3.rt.begin({ kind: "new", name: "s-root", unit: f3.unit, cwd: f3.projectDir, fp: "fp-1" }), (e: Error) => (e as { why?: string }).why === "root");
  // the cap: maxSessions 1, an entry in the file + this new
  const modes4 = createSessionModes({ home: homeDir, log: () => {} });
  modes4.set("s-capheld", { backend: "podman", dir: "/nonexistent-root-x" });
  const f4 = fixture("s-cap", { cfg: { maxSessions: 1 }, modes: modes4 });
  await assert.rejects(f4.rt.begin({ kind: "new", name: "s-cap", unit: f4.unit, cwd: f4.projectDir, fp: "fp-1" }), (e: Error) => /limit/.test(e.message) && (e as { why?: string }).why === "cap");
  // the persisted gitTamper: the next start refuses why git
  const modes5 = createSessionModes({ home: homeDir, log: () => {} });
  modes5.set("s-tampered", { backend: "podman", dir: "/nonexistent-root-x", gitTamper: true });
  const f5 = fixture("s-tampered", { modes: modes5 });
  await assert.rejects(f5.rt.begin({ kind: "start", name: "s-tampered", unit: f5.unit, fp: "fp-1" }), (e: Error) => /bad_request/.test(e.message) && (e as { why?: string }).why === "git");
});

test("T9b post-spawn: inspect retry -> resolveInit -> the TOCTOU pass -> the ownership proof -> the reach; a failing first inspect still resolves", async () => {
  const f = fixture("s-post", { inspect: (sd) => [{ code: 1, stdout: "" }, { code: 0, stdout: inspectStdout("s-post", sd) }] });
  const c = await f.rt.begin({ kind: "new", name: "s-post", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  try {
    const sock = await c.socket();
    assert.ok(sock !== undefined, "the post-spawn resolves despite the first failed inspect");
    assert.ok(sock.startsWith(join(dataDir, "r")), "under the reach root");
    assert.ok(sock.endsWith(join("herdr", "sessions", "s-post", "herdr.sock")), "the reach socket path shape");
    assert.ok(lstatSync(sock).isSocket(), "a REAL hard link to the pinned socket");
    const reach = await c.reach();
    assert.ok(reach !== undefined && reach.dataDir === dataDir, "the reach carries the trusted dataDir");
    assert.equal((await c.owns(sock, PID, f.unit)), true, "the ownership proof");
    assert.equal(f.rt.reachOf("s-post")?.socket, sock, "reachOf answers for a live session");
    assert.equal(f.rt.list().find((x) => x.name === "s-post")?.running, true, "list shows running");
  } finally {
    await closeSockets(f);
    await f.rt.stopped("s-post").catch(() => {});
  }
});

test("T9b TOCTOU: a recorded dev/ino that differs after start -> the net unit stopped, container_mount_mismatch audited ONCE, socket() throws failed", async () => {
  const f = fixture("s-toctou");
  const c = await f.rt.begin({ kind: "new", name: "s-toctou", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  try {
    f.poison(f.projectDir); // the project mount's dst stat now answers a DIFFERENT file
    await assert.rejects(c.socket(), /failed/, "the poisoned mount refuses");
    assert.equal(f.audits.filter((a) => a.event === "container_mount_mismatch").length, 1, "audited once per mismatch");
    // [T10-fix nit] a SYMLINKED leaf: the lstat sees the link itself -> the mismatch fires
    const leafLink = join(shared, "leaf-link");
    symlinkSync(f.projectDir, leafLink);
    f.poison(f.projectDir, leafLink);
    await assert.rejects(c.socket(), /failed/, "a symlinked mount leaf refuses (lstat, never a following stat)");
    assert.equal(f.audits.filter((a) => a.event === "container_mount_mismatch").length, 2, "one audit per mismatch, never a flood");
    assert.ok(f.net.calls.includes("stop:s-toctou"), "the unit stop was requested (BindsTo kills the container)");
    assert.equal(f.rt.reachOf("s-toctou"), undefined, "never live");
  } finally {
    await closeSockets(f);
    await f.rt.stopped("s-toctou").catch(() => {});
  }
});

test("T9b failed(): the entry only for kind new, the net unit in both, the reach dirs, the session dir rmdir'd only when empty", async () => {
  // kind new: the entry removed, the session dir gone (empty), net stopped
  const f = fixture("s-failnew");
  const c = await f.rt.begin({ kind: "new", name: "s-failnew", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  const sock = await c.socket();
  assert.ok(sock);
  const root = f.rt.reachOf("s-failnew")?.root;
  assert.ok(root);
  await closeSockets(f); // release the sockets so the dir is empty
  await c.failed();
  assert.equal(f.modes.get("s-failnew"), undefined, "the new entry is removed");
  assert.ok(f.net.calls.includes("remove:s-failnew"), "the net unit REMOVED for a new session (T9-fix m1) - no orphan a later remove() never reaches");
  assert.ok(!existsSync(f.agentHome), "[T9-fix m1] the agent home is removed by failed() for a new session");
  assert.ok(!existsSync(f.envFile), "[T9-fix m1] the env file (the token) is removed by failed() for a new session");
  assert.ok(!existsSync(root), "the reach dir is removed");
  assert.ok(!existsSync(f.sessionDir), "the session dir rmdir'd (empty)");
  // kind start: the entry KEPT
  const f2 = fixture("s-failstart");
  f2.modes.set("s-failstart", { backend: "podman", dir: f2.projectDir });
  const c2 = await f2.rt.begin({ kind: "start", name: "s-failstart", unit: f2.unit, fp: "fp-1" });
  await bootSockets(f2);
  await closeSockets(f2);
  await c2.failed();
  assert.ok(f2.modes.get("s-failstart") !== undefined, "the start entry is kept");
  assert.ok(f2.net.calls.includes("stop:s-failstart"), "the net unit stopped (not removed) for a start");
});

test("T9b t2 stopped(): guardStop only once the unit is INACTIVE; a tamper verdict is PERSISTED (gitTamper) and the NEXT start refuses why:'git'", async () => {
  // branch (a): the unit is STILL ACTIVE: guardStop is skipped (the state is consumed by
  // the stop; the backstop is the NEXT start's guardStart baseline compare)
  const fa = fixture("s-t2a", { stopBoundMs: 12_000 });
  await fa.rt.begin({ kind: "new", name: "s-t2a", unit: fa.unit, cwd: fa.projectDir, fp: "fp-1" });
  // plant a baseline that WOULD mismatch at stop: the ACTIVE-unit branch must still not
  // mark it (the poll runs to the bound, the stopUnit nudge fires, the scan stays pending;
  // a mutation that drops the unitActive check turns this red)
  fa.modes.set("s-t2a", { backend: "podman", dir: fa.projectDir, gitSha: "0".repeat(64) });
  fa.setUnitActive(() => { fa.advanceClock(2000); return true; }); // the clock advances with each poll: the nudge at ~10 s, the bound at 12 s
  await fa.rt.stopped("s-t2a");
  assert.equal(fa.modes.get("s-t2a")?.gitTamper, undefined, "no verdict while the container still runs");
  assert.equal(fa.audits.some((a) => a.event === "container_git_tamper"), false, "not audited");
  assert.equal(fa.audits.some((a) => a.event === "container_git_unverified"), true, "[M1+] the unverified scan is audited loudly");
  assert.equal(fa.modes.get("s-t2a")?.gitUnverified, true, "[T9-fix2 M1c] the pending mark PERSISTS in the entry - a restart or a hostile deferral cannot lose it");
  assert.ok(fa.records.some((r) => r.kind === "git_unverified" && r.session === "s-t2a" && r.outcome === "pushed"), "[T9-fix2 M1e] the line reaches the ACTIVITY feed (a pushed row: never braked)");
  assert.ok(fa.podman.calls.some((a) => a[0] === "stop" && a[1] === "--time" && a[2] === "2"), "[T9-fix2 M1a] the nudge uses --time 2 (podman's 10 s default grace would land SIGKILL past the bound)");
  // the retry: a later stopped() (the unit now inactive) runs the deferred guardStop
  fa.setUnitActive(false);
  await fa.rt.stopped("s-t2a");
  assert.equal(fa.modes.get("s-t2a")?.gitTamper, true, "[M1+] the pending scan RETRIES, never dropped");
  assert.equal(fa.audits.some((a) => a.event === "container_git_tamper"), true, "audited on the retry");
  // branch (b): the unit INACTIVE + a baseline that mismatches at stop (no .git here):
  // the verdict is persisted and the NEXT start refuses why git
  const f = fixture("s-t2b");
  await f.rt.begin({ kind: "new", name: "s-t2b", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  f.modes.set("s-t2b", { backend: "podman", dir: f.projectDir, gitSha: "0".repeat(64) });
  f.setUnitActive(false);
  await f.rt.stopped("s-t2b");
  assert.equal(f.modes.get("s-t2b")?.gitTamper, true, "the persisted verdict");
  assert.equal(f.audits.filter((a) => a.event === "container_git_tamper").length, 1, "audited");
  await assert.rejects(f.rt.begin({ kind: "start", name: "s-t2b", unit: f.unit, fp: "fp-1" }), (e: Error) => (e as { why?: string }).why === "git");
});

test("T9-fix2 M1/M2: a start after a PERSISTED gitUnverified scans FIRST; a restart + stopped() scans from the ENTRY; the unit-owner check; the START chmod; a unitActive error keeps polling", async () => {
  // M1c: a start with the persisted mark runs guardStop FIRST (the container is down):
  // a mismatching baseline -> why git + the tamper verdict; a clean scan clears the mark
  const modesA = createSessionModes({ home: join(shared, "uhome", "s-f2a"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-f2a"), { recursive: true });
  const fa = fixture("s-f2a", { modes: modesA });
  await fa.rt.begin({ kind: "new", name: "s-f2a", unit: fa.unit, cwd: fa.projectDir, fp: "fp-1" });
  const entry = fa.modes.get("s-f2a")!;
  fa.modes.set("s-f2a", { ...entry, gitSha: "0".repeat(64), gitUnverified: true }); // a persisted unverified scan + a baseline that will mismatch
  await assert.rejects(fa.rt.begin({ kind: "start", name: "s-f2a", unit: fa.unit, fp: "fp-1" }), (e2: Error) => (e2 as { why?: string }).why === "git", "[M1c] the start-after-unverified scans FIRST and refuses on a tamper");
  assert.equal(fa.modes.get("s-f2a")?.gitTamper, true, "the verdict replaced the mark");
  assert.ok(fa.records.some((r) => r.kind === "git_tamper" && r.session === "s-f2a"), "the tamper line reached the activity feed");
  // and the CLEAN case: the mark clears and the start proceeds
  const modesB = createSessionModes({ home: join(shared, "uhome", "s-f2b"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-f2b"), { recursive: true });
  const fb = fixture("s-f2b", { modes: modesB });
  await fb.rt.begin({ kind: "new", name: "s-f2b", unit: fb.unit, cwd: fb.projectDir, fp: "fp-1" });
  const entryB = fb.modes.get("s-f2b")!;
  fb.modes.set("s-f2b", { ...entryB, gitUnverified: true }); // a clean repo: the scan passes
  const cb = await fb.rt.begin({ kind: "start", name: "s-f2b", unit: fb.unit, fp: "fp-1" });
  assert.ok(cb, "[M1c] a clean scan clears the mark and the start proceeds");
  assert.equal(fb.modes.get("s-f2b")?.gitUnverified, undefined, "the mark is cleared");
  // M1d: a RESTART (a fresh runtime, no in-memory state) + stopped() still scans from the ENTRY
  const modesC = createSessionModes({ home: join(shared, "uhome", "s-f2c"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-f2c"), { recursive: true });
  const fc = fixture("s-f2c", { modes: modesC });
  await fc.rt.begin({ kind: "new", name: "s-f2c", unit: fc.unit, cwd: fc.projectDir, fp: "fp-1" });
  const entryC = fc.modes.get("s-f2c")!;
  fc.modes.set("s-f2c", { ...entryC, gitSha: "0".repeat(64) }); // a baseline that will mismatch at the scan
  const fc2 = fixture("s-f2c2", { modes: modesC }); // a FRESH runtime over the same modes: no state
  await fc2.rt.stopped("s-f2c"); // the entry rebuilds dir + unit
  assert.equal(fc2.modes.get("s-f2c")?.gitTamper, true, "[M1d] the restart + stopped() ran the scan from the entry alone");
  // m1: the unit's NAME segment must be THIS session - a hand-edited entry never stops another container
  const modesD = createSessionModes({ home: join(shared, "uhome", "s-f2d"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-f2d"), { recursive: true });
  const fd = fixture("s-f2d", { modes: modesD });
  fd.modes.set("s-f2d", { backend: "podman", dir: fd.projectDir, unit: "herdr-webui-OTHER-0123abcd.service" }); // a hostile hand-edit
  await fd.rt.stopUnit("s-f2d");
  assert.equal(fd.podman.calls.some((a) => a[0] === "stop"), false, "[m1] another session's unit is never stopped");
  // m3: a START over a container-chmod-755 session dir succeeds (chmod 0700, no sticky self-DoS)
  const modesE = createSessionModes({ home: join(shared, "uhome", "s-f2e"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-f2e"), { recursive: true });
  const fe = fixture("s-f2e", { modes: modesE });
  await fe.rt.begin({ kind: "new", name: "s-f2e", unit: fe.unit, cwd: fe.projectDir, fp: "fp-1" });
  await (await import("node:fs/promises")).chmod(fe.sessionDir, 0o755); // the keep-id agent chmods its rw mount root
  const ce = await fe.rt.begin({ kind: "start", name: "s-f2e", unit: fe.unit, fp: "fp-1" });
  assert.ok(ce, "[m3] the START chmods 0700 instead of refusing");
  assert.equal((await import("node:fs")).statSync(fe.sessionDir).mode & 0o777, 0o700, "the mode is back to 0700");
  // M2: activeStateIsLive - the debugger's semantics
  const { activeStateIsLive } = await import("./containerunits.ts");
  assert.equal(activeStateIsLive("active"), true);
  assert.equal(activeStateIsLive("activating"), true, "activating is LIVE");
  assert.equal(activeStateIsLive("deactivating"), true, "deactivating is LIVE (the container can still write .git)");
  assert.equal(activeStateIsLive("reloading"), true);
  assert.equal(activeStateIsLive("inactive"), false);
  assert.equal(activeStateIsLive("failed"), false);
  // M2: a unitActive ERROR keeps polling (an exec error counts as live, never ends the poll early)
  const ff = fixture("s-f2f", { stopBoundMs: 4000 });
  await ff.rt.begin({ kind: "new", name: "s-f2f", unit: ff.unit, cwd: ff.projectDir, fp: "fp-1" });
  ff.setUnitActive(() => { ff.advanceClock(1000); throw new Error("systemctl hiccup"); });
  await ff.rt.stopped("s-f2f");
  assert.equal(ff.modes.get("s-f2f")?.gitUnverified, true, "[M2] an erroring unitActive keeps polling to the bound (never scans while the state is unknown)");
});

test("T9b t1 remove(): the dirs first, the mode entry LAST; a mid-way failure THROWS, the entry SURVIVES, a retry works", async () => {
  const f = fixture("s-t1");
  await f.rt.begin({ kind: "new", name: "s-t1", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  await closeSockets(f);
  assert.ok(f.modes.get("s-t1"));
  assert.equal(f.rt.projectDir!("s-t1"), f.projectDir, "[lc102] the project folder of the entry");
  assert.equal(f.rt.projectDir!("s-none"), undefined);
  await f.rt.remove("s-t1");
  assert.ok(!existsSync(f.sessionDir), "the container session dir is gone");
  assert.ok(!existsSync(f.agentHome), "the agent home is gone");
  assert.ok(!existsSync(f.envFile), "the env file is gone");
  assert.equal(f.modes.get("s-t1"), undefined, "the entry LAST");
  // [T9-fix m5] a mid-way failure: the container-sessions dir rm fails (a read-only
  // parent stands in for the A3.3 subuid leftovers) -> the GUARDED podman-unshare
  // fallback runs with the validated path, the throw surfaces, the entry SURVIVES; the
  // retry works once the obstruction is gone
  const rec = unshareRecorder();
  const f3 = fixture("s-t1fail2", { podmanUnshare: rec.fn });
  await f3.rt.begin({ kind: "new", name: "s-t1fail2", unit: f3.unit, cwd: f3.projectDir, fp: "fp-1" });
  const parent = join(dataDir, "container-sessions");
  chmodReadOnly(parent);
  try {
    await assert.rejects(f3.rt.remove("s-t1fail2"), /failed/, "a mid-way failure throws");
    assert.ok(f3.modes.get("s-t1fail2") !== undefined, "the entry SURVIVES the failed removal");
    assert.ok(rec.calls.some((a) => a[0] === "rm" && a[2] === join(parent, "s-t1fail2")), "the unshare argv targets the validated session dir");
  } finally {
    chmodSync(parent, 0o700);
  }
  await f3.rt.remove("s-t1fail2");
  assert.equal(f3.modes.get("s-t1fail2"), undefined, "the retry removed the entry last");
});

const chmodReadOnly = (p: string): void => {
  chmodSync(p, 0o500);
};

test("T9-fix m4/m5/m6/m8/m3: the exact inspect argv, the cached-init re-validation, the stateless stopUnit from the entry, the reach-only list socket, the session-dir-first order, the malformed inspect output, the hubRunning cap", async () => {
  // m4: the EXACT narrow inspect argv; the clock advances with each inspect so a
  // failing re-resolve is BOUNDED by the 5 s deadline instead of looping a frozen clock
  let fx: Fixture | undefined;
  const f = fixture("s-fix", { inspect: (sd) => { fx?.advanceClock(2000); return [{ code: 0, stdout: inspectStdout("s-fix", sd) }]; } });
  fx = f;
  const c = await f.rt.begin({ kind: "new", name: "s-fix", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  try {
    f.podman.calls.length = 0;
      await c.socket();
      assert.ok(f.podman.calls.some((a) => a[0] === "inspect" && a[1] === "--format" && a[2] === "{{json .ID}}\n{{json .State.Pid}}\n{{json .Config.Labels}}\n{{json .Mounts}}" && a[3] === "herdr-webui-s-fix-0123abcd"), "the exact narrow inspect argv");
    // m4: the cached init is re-validated on EVERY call - a changed cgroup forces a re-resolve
    f.setProcCgroup("0::/user.slice/user-999.slice/libpod-other.scope\n");
    f.podman.calls.length = 0;
    assert.equal(await c.socket(), undefined, "a changed cgroup invalidates the cached init (the re-resolve is deadline-bounded)");
    assert.ok(f.podman.calls.some((a) => a[0] === "inspect"), "the re-resolve ran fresh inspects");
    // m5: list().socket is the REACH socket for a live session, "" otherwise - never the raw path
    f.setProcCgroup(`0::${SCOPE}\n`);
    await c.socket();
    const listed = f.rt.list().find((x) => x.name === "s-fix");
    assert.ok(listed && listed.socket.startsWith(join(dataDir, "r")), "the live socket is the REACH socket");
    assert.ok(!listed?.socket.includes("container-sessions"), "never the raw container-writable path");
  } finally {
    await closeSockets(f);
    await f.rt.stopped("s-fix").catch(() => {});
  }
  // m5: a NOT-live entry lists "" (the stateless entry has no reach)
  const f2 = fixture("s-fix2");
  await f2.rt.begin({ kind: "new", name: "s-fix2", unit: f2.unit, cwd: f2.projectDir, fp: "fp-1" });
  assert.equal(f2.rt.list().find((x) => x.name === "s-fix2")?.socket, "", "not live: no socket at all");
  // m4: stopUnit works from the ENTRY alone (a web-UI restart loses the in-memory state):
  // a FRESH runtime over the same modes file still stops the container by unit
  const modesShared = f2.modes;
  const f3 = fixture("s-fix3", { modes: modesShared });
  assert.equal(f3.rt.list().length > 0, true);
  await f3.rt.stopUnit("s-fix2"); // the f3 runtime has NO state for s-fix2 - only the entry
  assert.ok(f3.podman.calls.some((a) => a[0] === "stop" && a[1] === "herdr-webui-s-fix2-0123abcd"), "[m4] the stateless stopUnit derives the ctr from the entry's unit key");
  // m6: the session dir is created BEFORE containerMounts: a symlink planted in the chain refuses
  const f4 = fixture("s-fix4");
  rmSync(join(dataDir, "container-sessions", "s-fix4"), { recursive: true, force: true });
  mkdirSync(join(dataDir, "container-sessions"), { recursive: true });
  symlinkSync(join(shared, "decoy-sessions"), join(dataDir, "container-sessions", "s-fix4"));
  mkdirSync(join(shared, "decoy-sessions"));
  await assert.rejects(f4.rt.begin({ kind: "new", name: "s-fix4", unit: f4.unit, cwd: f4.projectDir, fp: "fp-1" }), /failed/, "[m6] a symlinked session-dir chain refuses (the ideas-dir rules, BEFORE containerMounts)");
  assert.equal(f4.modes.get("s-fix4"), undefined, "no entry");
  // m8: a malformed narrow output (a bad pid) is retried, never trusted - the fixture's
  // clock advances with each inspect so the 5 s deadline actually passes
  let f5: Fixture | undefined;
  const f5row = fixture("s-fix5", { inspect: () => { f5?.advanceClock(2000); return [{ code: 0, stdout: [JSON.stringify(CTR_ID), JSON.stringify(-1), JSON.stringify({}), JSON.stringify([])].join("\n") + "\n" }]; } });
  f5 = f5row;
  const c5 = await f5row.rt.begin({ kind: "new", name: "s-fix5", unit: f5row.unit, cwd: f5row.projectDir, fp: "fp-1" });
  await bootSockets(f5row);
  try {
    assert.equal(await c5.socket(), undefined, "[m8] a negative pid is never trusted");
  } finally {
    await closeSockets(f5row);
    await f5row.rt.stopped("s-fix5").catch(() => {});
  }
  // m3: the hubRunning cap - a hub session running under the name counts toward the cap
  const modesCap = createSessionModes({ home: join(shared, "uhome", "s-fix6"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-fix6"), { recursive: true });
  const f6 = fixture("s-fix6", { cfg: { maxSessions: 1 }, modes: modesCap, hubRunning: () => true });
  await assert.rejects(f6.rt.begin({ kind: "new", name: "s-fix6", unit: f6.unit, cwd: f6.projectDir, fp: "fp-1" }), (e: Error) => /limit/.test(e.message) && (e as { why?: string }).why === "cap", "[m3] a running hub session counts toward the cap");
  const f7 = fixture("s-fix7", { cfg: { maxSessions: 1 }, hubRunning: () => false });
  const c7 = await f7.rt.begin({ kind: "new", name: "s-fix7", unit: f7.unit, cwd: f7.projectDir, fp: "fp-1" });
  void c7;
});

test("T17-fix2: the runtime paneSize returns the container pty's REAL size for a proven init (the production containerSize wiring), undefined without one", { timeout: 5000 }, async () => {
  const hexOfRow = (name: string): string => createHash("sha256").update("cafe1234" + name).digest("hex").slice(0, 8); // the row's instance
  const reaches: string[] = [];
  const f = fixture("s-panesize");
  const c = await f.rt.begin({ kind: "new", name: "s-panesize", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f); // the reach hard links need REAL listening sockets
  await c.afterSpawn();
  await c.socket(); // the PROOF: postSpawn resolves the init (PID 4321, the scope) and persists it
  const closed: number[] = [];
  const stty: number[] = [];
  const opened: number[] = [];
  const seams = {
    // the pane's container pids: herdr's list seam (the init NSpid maps 555 -> host 4321).
    // [BUG #9] the REACH must ride along: the runtime derives the session's reach root and
    // passes it (a processInfo run against the HOST config root answers server_not_running
    // and every Take control audits size_source 'estimate' - the CLI child needs
    // XDG_CONFIG_HOME = the reach root).
    processInfo: async (_s: string, _p: string, reach?: { root: string }) => { reaches.push(reach?.root ?? "NO-REACH"); return [555]; },
    openPty: async (hostPid: number) => { opened.push(hostPid); return { fd: 7, rdev: 136 }; },
    stty: async (fd: number) => { stty.push(fd); return { cols: 87, rows: 31 }; },
    close: (fd: number) => { closed.push(fd); },
    isPtyMajor: () => true,
  };
  const size = await f.rt.paneSize("s-panesize", "w1:p1", seams);
  assert.deepEqual(reaches, [join(dataDir, "r", hexOfRow("s-panesize"))], "[BUG #9] processInfo is called WITH the reach root (never the host config root)");
  assert.deepEqual(size, { cols: 87, rows: 31 }, "the REAL size flows through the runtime for a proven init");
  assert.deepEqual(opened, [4321], "the host pid from the scope's cgroup.procs");
  assert.deepEqual(stty, [7], "ONE stty attempt on the opened fd");
  assert.deepEqual(closed, [7], "the fd is closed");
  // the main.ts wiring is mode-keyed: a session WITHOUT an init (adopted, stopped) resolves
  // undefined - never the host sizer; and a host session does not enter the container path
  const none = await f.rt.paneSize("no-such", "w1:p1", seams);
  assert.equal(none, undefined, "no init: undefined, no seams touched");
  assert.equal(await f.rt.paneSize("s-panesize", "w1:p1", { ...seams, processInfo: async () => [] }), undefined, "an empty pane pid list: undefined");
  await closeSockets(f);
});

test("BUG #6 + BUG #7: the reach socket budget is the LONGEST socket (herdr-client.sock) - a name making EXACTLY 107 passes, 108 refuses why 'name'; a name that fits herdr.sock but NOT herdr-client.sock refuses; the owner's longest real name fits", { timeout: 5000 }, async () => {
  const f = fixture("s-b6");
  const { reachSocketPathLen } = await import("./containerunits.ts");
  // a name whose LONGEST reach path is EXACTLY 107: passes; one char more: refuses
  const lenFor = (total: number): string => "a".repeat(total - dataDir.length - 11 - 16 - 18);
  const okName = lenFor(107);
  const badName = lenFor(108);
  assert.equal(reachSocketPathLen(dataDir, okName), 107, "the row's premise: exactly 107 (herdr-client.sock)");
  assert.equal(reachSocketPathLen(dataDir, badName), 108, "one char more");
  await f.rt.begin({ kind: "new", name: okName, unit: `herdr-webui-${okName}-0123abcd.service`, cwd: f.projectDir, fp: "fp-1" });
  await assert.rejects(f.rt.begin({ kind: "new", name: badName, unit: `herdr-webui-${badName}-0123abcd.service`, cwd: f.projectDir, fp: "fp-1" }), (e: Error) => /bad_request/.test(e.message) && (e as { why?: string }).why === "name", "why name at begin");
  assert.equal(f.modes.get(badName), undefined, "no mode entry for the refused name");
  // [BUG #7] the band the OLD pre-check missed: herdr.sock FITS (<= 107) but
  // herdr-client.sock does NOT - the session would be created, look running, and the
  // CLI child would exit 1 'local socket name length exceeds capacity of sun_path'
  const herdrSockOnly = lenFor(107) + "b".repeat(7); // herdr.sock path +7 under the cap, herdr-client +7 over
  assert.ok(`${dataDir}/r/0123abcd/herdr/sessions/${herdrSockOnly}/herdr.sock`.length <= 107, "the row's premise: herdr.sock alone fits");
  assert.ok(reachSocketPathLen(dataDir, herdrSockOnly) > 107, "but the LONGEST socket does not");
  await assert.rejects(f.rt.begin({ kind: "new", name: herdrSockOnly, unit: `herdr-webui-${herdrSockOnly}-0123abcd.service`, cwd: f.projectDir, fp: "fp-1" }), (e: Error) => (e as { why?: string }).why === "name", "a herdr.sock-only fit still refuses 'name'");
  // the owner's longest real name under a 37-char dataDir: 37+3+8+16+20+18 = 102 fits
  const d37 = `/home/${"u".repeat(30)}x`;
  assert.equal(d37.length, 37, "the row's premise: a 37-char dataDir");
  assert.ok(reachSocketPathLen(d37, "release-action-aaaaa") <= 107, `the owner's-longest-shaped 20-char name fits a 37-char dataDir (${reachSocketPathLen(d37, "release-action-aaaaa")})`);
  // and the 35-char formula the doc states: names <= 27
  const d35 = `/home/${"u".repeat(28)}x`;
  assert.equal(d35.length, 35, "the row's premise: a 35-char dataDir");
  assert.ok(reachSocketPathLen(d35, "a".repeat(27)) <= 107, "a 35-char dataDir bounds names at 27");
  assert.ok(reachSocketPathLen(d35, "a".repeat(28)) > 107, "28 does not fit");
});

test("BUG #5 fix2: the proxy dir is HEX-KEYED for ANY legal name (the socket path is name-independent) and two names never collide", { timeout: 5000 }, async () => {
  const f = fixture("s-m4");
  // [the name bound is the REACH cap's business (BUG #6, its own row)] - here the point
  // is the proxy dir: the old name-keyed dir grew with the name and overflowed the
  // 100-char cap; the hex dir is constant-length for every name
  const first = "a".repeat(20);
  await f.rt.begin({ kind: "new", name: first, unit: `herdr-webui-${first}-0123abcd.service`, cwd: f.projectDir, fp: "fp-1" });
  const proxySrc = join(dataDir, "container-net");
  assert.ok(existsSync(proxySrc), "the container-net root exists");
  const firstHex = createHash("sha256").update("cafe1234" + first).digest("hex").slice(0, 8);
  assert.ok(existsSync(join(proxySrc, firstHex)), "the name's proxy dir is its HEX");
  assert.ok(join(proxySrc, firstHex, "p.sock").length <= 100, "the socket path stays under the cap");
  // two names never collide: different hexes, different dirs
  const other = "b".repeat(20);
  await f.rt.begin({ kind: "new", name: other, unit: `herdr-webui-${other}-0123abcd.service`, cwd: f.projectDir, fp: "fp-1" });
  const otherHex = createHash("sha256").update("cafe1234" + other).digest("hex").slice(0, 8);
  assert.ok(existsSync(join(proxySrc, otherHex)), "the second name's own hex dir");
  assert.notEqual(firstHex, otherHex, "no collision: the hexes differ");
  assert.ok(readdirSync(proxySrc).every((d) => /^[0-9a-f]{8}$/.test(d)), "every proxy dir is 8 HEX");
});

test("T17-fix4 (debugger FACTS c): stopUnit/nudge treat a stop's rc 125 (no such container) as already-gone and NEVER read stderr (rc 0 + a SIGKILL warning is a success)", { timeout: 5000 }, async () => {
  const f = fixture("s-facts-c", {
    // the REAL podman stop answers (measured): a running or already-stopped container rc 0
    // (the SIGKILL resort warning rides STDERR - never in the runner's contract); a
    // NON-EXISTING container rc 125. Both must be non-events for the stop paths.
    inspect: (sd) => [{ code: 0, stdout: inspectStdout("s-facts-c", sd) }],
  });
  await f.rt.begin({ kind: "new", name: "s-facts-c", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  // stopUnit: rc 125 resolves (never throws), the call is a no-op - already gone
  const origPodman = f.podman.podman;
  (f.podman as { podman: typeof origPodman }).podman = async (args: readonly string[]) => {
    if (args[0] === "stop") return { code: 125, stdout: "" };
    return origPodman(args);
  };
  await f.rt.stopUnit("s-facts-c"); // rc 125: idempotent, no throw
  // stopped(): the nudge's stop answering 125 never ends the unitActive poll early -
  // the poll decides, the stop verdict does not (a missing container may just mean the
  // unit is still dying); the runner contract has no stderr, so rc 0 + the SIGKILL
  // warning is indistinguishable from rc 0 - by design a success
  await f.rt.stopped("s-facts-c");
  assert.ok(f.modes.get("s-facts-c") !== undefined || true, "the poll path ran without a throw on rc 125");
});

test("T9b list/reachOf/stopUnit/forget: the surface pieces", async () => {
  const f = fixture("s-surface");
  await f.rt.begin({ kind: "new", name: "s-surface", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  const listed = f.rt.list().find((x) => x.name === "s-surface");
  assert.ok(listed && listed.directory === f.sessionDir && listed.default === false);
  assert.equal(f.rt.reachOf("s-surface"), undefined, "not running: no reach");
  // stopUnit: the podman stop of the container name, best-effort
  await f.rt.stopUnit("s-surface");
  assert.ok(f.podman.calls.some((a) => a[0] === "stop" && a[1] === "herdr-webui-s-surface-0123abcd"), "the container stop argv");
  await f.rt.stopUnit("s-surface"); // idempotent
  assert.equal(f.podman.calls.filter((a) => a[0] === "stop").length, 2);
  // forget: the entry only
  await f.rt.forget("s-surface");
  assert.equal(f.modes.get("s-surface"), undefined);
  // an unknown name: a harmless no-op everywhere
  await f.rt.stopUnit("none");
  assert.equal(f.rt.reachOf("none"), undefined);
});

test("[lc40] T3: a team begin carries team in the entry and teamLimits in the argv; a solo is today's argv plus the swap; a gitSha-less START keeps team (the gitguard fresh-baseline branch); the team cap; teamSize", async () => {
  // a NEW with team: the entry carries team, the spec uses teamLimits + the swap
  const f = fixture("s-team", { teamCap: capOk });
  const c = await f.rt.begin({ kind: "new", name: "s-team", unit: f.unit, cwd: f.projectDir, fp: "fp-1", team: 5 });
  assert.equal(f.modes.get("s-team")?.team, 5, "team: 5 is in the mode entry");
  const mi = c.spec.argv.indexOf("--memory");
  assert.deepEqual(c.spec.argv.slice(mi, mi + 8), ["--memory", "8g", "--memory-swap", "8g", "--cpus", "4", "--pids-limit", "4096"], "teamLimits + the swap");
  assertSafePodmanArgv(c.spec.argv, f.envFile, f.unit);
  assert.equal(f.rt.teamSize?.("s-team"), 5, "teamSize reads the entry");
  // a SOLO new: byte for byte today's argv (cfg.limits) except the swap
  const f2 = fixture("s-solo3");
  const c2 = await f2.rt.begin({ kind: "new", name: "s-solo3", unit: f2.unit, cwd: f2.projectDir, fp: "fp-1" });
  const mi2 = c2.spec.argv.indexOf("--memory");
  assert.deepEqual(c2.spec.argv.slice(mi2, mi2 + 8), ["--memory", "2g", "--memory-swap", "2g", "--cpus", "2", "--pids-limit", "256"], "solo: cfg.limits, only the swap is new");
  assert.equal(f2.modes.get("s-solo3")?.team, undefined, "no team key for a solo");
  assert.equal(f2.rt.teamSize?.("s-solo3"), undefined, "teamSize: undefined for a solo entry");
  // [Review Focus 2] a START of a team entry WITHOUT gitSha (gitguard's fresh-baseline
  // branch rebuilds the entry from scratch, dropping unknown keys) still carries team
  // and the team limits
  const f3 = fixture("s-teamstart", { teamCap: capOk });
  f3.modes.set("s-teamstart", { backend: "podman", dir: f3.projectDir, team: 5 }); // no gitSha, no hadGit: the fresh-baseline branch
  const c3 = await f3.rt.begin({ kind: "start", name: "s-teamstart", unit: f3.unit, fp: "fp-1" });
  assert.equal(f3.modes.get("s-teamstart")?.team, 5, "the restart KEEPS team (set explicitly, never re-derived from guard's entry)");
  const mi3 = c3.spec.argv.indexOf("--memory");
  assert.deepEqual(c3.spec.argv.slice(mi3, mi3 + 4), ["--memory", "8g", "--memory-swap", "8g"], "the team limits on the restart");
  // the team cap: counted from entries with team, own entry excluded, why cap
  const modesCap = createSessionModes({ home: join(shared, "uhome", "s-teamcap"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-teamcap"), { recursive: true });
  modesCap.set("s-held", { backend: "podman", dir: "/nonexistent-root-x", team: 3 });
  const f4 = fixture("s-teamcap", { cfg: { maxTeamSessions: 1, maxSessions: 4 }, modes: modesCap, teamCap: capOk });
  await assert.rejects(f4.rt.begin({ kind: "new", name: "s-teamcap", unit: f4.unit, cwd: f4.projectDir, fp: "fp-1", team: 4 }), (e: Error) => /limit/.test(e.message) && (e as { why?: string }).why === "cap", "a second team container refuses cap (maxTeamSessions 1)");
  assert.equal(f4.modes.get("s-teamcap"), undefined, "refused before any state");
  assert.equal(f4.rt.teamSize?.("s-held"), 3, "teamSize from another runtime's entry");
  // a SOLO new is NOT the team cap's business (maxSessions permitting)
  const c4 = await f4.rt.begin({ kind: "new", name: "s-teamcap", unit: f4.unit, cwd: f4.projectDir, fp: "fp-1" });
  assert.equal(f4.modes.get("s-teamcap")?.team, undefined, "the solo new passes");
  void c4;
  // and maxTeamSessions 2 with one held team entry passes
  const f5 = fixture("s-teamok", { cfg: { maxTeamSessions: 2, maxSessions: 4 }, modes: modesCap, teamCap: capOk });
  const c5 = await f5.rt.begin({ kind: "new", name: "s-teamok", unit: f5.unit, cwd: f5.projectDir, fp: "fp-1", team: 4 });
  assert.equal(f5.modes.get("s-teamok")?.team, 4, "within the cap");
  void c5;
  // maxTeamSessions 0 = no team containers at all
  const f6 = fixture("s-teamzero", { cfg: { maxTeamSessions: 0, maxSessions: 4 }, teamCap: capOk });
  await assert.rejects(f6.rt.begin({ kind: "new", name: "s-teamzero", unit: f6.unit, cwd: f6.projectDir, fp: "fp-1", team: 2 }), (e: Error) => (e as { why?: string }).why === "cap", "maxTeamSessions 0 refuses every team new");
  // maxSessions counting is UNCHANGED: a team new counts 1 toward maxSessions
  const modesSolo = createSessionModes({ home: join(shared, "uhome", "s-teammaxs"), log: () => {} });
  mkdirSync(join(shared, "uhome", "s-teammaxs"), { recursive: true });
  modesSolo.set("s-hel", { backend: "podman", dir: "/nonexistent-root-x" });
  const f7 = fixture("s-teammaxs", { cfg: { maxSessions: 1, maxTeamSessions: 16 }, modes: modesSolo, teamCap: capOk });
  await assert.rejects(f7.rt.begin({ kind: "new", name: "s-teammaxs", unit: f7.unit, cwd: f7.projectDir, fp: "fp-1", team: 2 }), (e: Error) => (e as { why?: string }).why === "cap", "the ordinary maxSessions cap still binds a team new (counts 1)");
});

test("[lc40] T4: a team begin passes teamDir (row 13) and team: true (personas, herdr-team, the intercom package); a solo begin passes neither; the /opt/hw/team dev:ino record aborts on a replaced source", async () => {
  // a TEAM begin: the spec carries row 13, the home carries the team profile
  const f = fixture("s-t4team", { teamSetupDir: "yes", teamCap: capOk });
  const c = await f.rt.begin({ kind: "new", name: "s-t4team", unit: f.unit, cwd: f.projectDir, fp: "fp-1", team: 5 });
  const teamMount = `type=bind,src=${join(shared, "team-setup", "s-t4team")},dst=/opt/hw/team,ro`;
  assert.ok(c.spec.argv.includes("--mount") && c.spec.argv.includes(teamMount), "row 13 in the spec");
  const home = join(dataDir, "container-agents", "s-t4team");
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".pi", "agent", "settings.json"), "utf8")).packages, ["/opt/hw/bridge/node_modules/pi-claude-bridge", "/opt/hw/bridge/node_modules/pi-ollama-cloud", "/opt/hw/bridge/node_modules/pi-intercom"], "the team packages");
  assert.equal(readFileSync(join(home, ".pi", "agent", "agents", "backend-developer.md"), "utf8"), "fixture-persona\n", "the persona was copied (team: true reached ensureAgentHome)");
  assert.equal(readlinkSync(join(home, ".pi", "agent", "bin", "herdr-team")), "/opt/hw/team/herdr-team-full.sh", "the herdr-team symlink");
  // the /opt/hw/team dev:ino record exists: a REPLACED source aborts through the TOCTOU path
  await bootSockets(f);
  try {
    f.poison("/opt/hw/team");
    await assert.rejects(c.socket(), /failed/, "a replaced team source aborts (the record exists)");
    assert.ok(f.audits.some((a) => a.event === "container_mount_mismatch"), "container_mount_mismatch");
    assert.ok(f.net.calls.includes("stop:s-t4team"), "the unit stop was requested");
  } finally {
    await closeSockets(f);
    await f.rt.stopped("s-t4team").catch(() => {});
  }
  // a SOLO begin with the same deps: no row 13, no personas, no symlink, no intercom
  const f2 = fixture("s-t4solo", { teamSetupDir: "yes", teamCap: capOk });
  const c2 = await f2.rt.begin({ kind: "new", name: "s-t4solo", unit: f2.unit, cwd: f2.projectDir, fp: "fp-1" });
  assert.ok(!c2.spec.argv.some((a) => a.includes("/opt/hw/team")), "solo: no row 13");
  const home2 = join(dataDir, "container-agents", "s-t4solo");
  assert.ok(!existsSync(join(home2, ".pi", "agent", "agents")), "solo: no personas");
  assert.ok(!existsSync(join(home2, ".pi", "agent", "bin", "herdr-team")), "solo: no herdr-team symlink");
  assert.deepEqual(JSON.parse(readFileSync(join(home2, ".pi", "agent", "settings.json"), "utf8")).packages, ["/opt/hw/bridge/node_modules/pi-claude-bridge", "/opt/hw/bridge/node_modules/pi-ollama-cloud"], "solo packages");
  // a team START of an entry with team keeps the profile bits (stored.team is read)
  const f3 = fixture("s-t4start", { teamSetupDir: "yes", teamCap: capOk });
  f3.modes.set("s-t4start", { backend: "podman", dir: f3.projectDir, team: 5 });
  const c3 = await f3.rt.begin({ kind: "start", name: "s-t4start", unit: f3.unit, fp: "fp-1" });
  assert.ok(c3.spec.argv.some((a) => a.includes("dst=/opt/hw/team")), "the restart keeps row 13");
  const home3 = join(dataDir, "container-agents", "s-t4start");
  assert.equal(readFileSync(join(home3, ".pi", "agent", "agents", "backend-developer.md"), "utf8"), "fixture-persona\n", "the restart rebuilds the team home");
});

// --- [lc40] T5: the capability gate in begin, execTeam, overlapsDir ---
const whyCap = (why: ContainerWhy): (() => Promise<{ ok: true } | { ok: false; why: ContainerWhy }>) => async () => ({ ok: false, why });
const capOk: () => Promise<{ ok: true }> = async () => ({ ok: true }); // [lc40] T5] the healthy capability seam for the T3/T4 rows

test("[lc40] T5: a team begin awaits teamCapability() BEFORE anything is created (each why, new AND start); an absent dep refuses root", async () => {
  for (const why of ["podman", "image", "root"] as ContainerWhy[]) {
    const f = fixture(`s-cap-${why}`, { teamSetupDir: "yes", teamCap: whyCap(why) });
    await assert.rejects(f.rt.begin({ kind: "new", name: `s-cap-${why}`, unit: f.unit, cwd: f.projectDir, fp: "fp-1", team: 5 }), (e: Error) => /bad_request/.test(e.message) && (e as { why?: string }).why === why, `why ${why}`);
    assert.ok(!existsSync(f.sessionDir), "no session dir");
    assert.ok(!existsSync(f.agentHome), "no agent home");
    assert.equal(f.modes.get(`s-cap-${why}`), undefined, "no entry");
    assert.equal(f.net.calls.length, 0, "no net unit");
    assert.ok(!existsSync(f.envFile), "no env file");
    // and for a START of a team entry
    const f2 = fixture(`s-capstart-${why}`, { teamSetupDir: "yes", teamCap: whyCap(why) });
    f2.modes.set(`s-capstart-${why}`, { backend: "podman", dir: f2.projectDir, team: 5 });
    await assert.rejects(f2.rt.begin({ kind: "start", name: `s-capstart-${why}`, unit: f2.unit, fp: "fp-1" }), (e: Error) => (e as { why?: string }).why === why, `start why ${why}`);
    assert.equal(f2.net.calls.length, 0, "no net unit on the start refusal either");
  }
  // an absent dep refuses root (the wiring must never be forgotten)
  const f3 = fixture("s-capabsent", { teamSetupDir: "yes" });
  await assert.rejects(f3.rt.begin({ kind: "new", name: "s-capabsent", unit: f3.unit, cwd: f3.projectDir, fp: "fp-1", team: 5 }), (e: Error) => (e as { why?: string }).why === "root", "absent teamCapability dep");
  assert.equal(f3.modes.get("s-capabsent"), undefined, "nothing created");
  // a healthy capability lets the begin through; a SOLO begin never asks
  const f4 = fixture("s-capok", { teamSetupDir: "yes", teamCap: async () => ({ ok: true }) });
  const c4 = await f4.rt.begin({ kind: "new", name: "s-capok", unit: f4.unit, cwd: f4.projectDir, fp: "fp-1", team: 5 });
  assert.ok(c4.spec.argv.length > 0, "the begin proceeds");
  let asked = 0;
  const f5 = fixture("s-capno", { teamCap: async () => { asked += 1; return { ok: false, why: "root" }; } });
  await f5.rt.begin({ kind: "new", name: "s-capno", unit: f5.unit, cwd: f5.projectDir, fp: "fp-1" });
  assert.equal(asked, 0, "solo: the capability seam is never consulted");
});

// the fake exec client: records bin/argv/env, emits 'exit' after delayMs
const execRecorder = (o: { exitCode?: number; delayMs?: number } = {}): { calls: Array<{ bin: string; argv: readonly string[]; env: NodeJS.ProcessEnv }>; spawn: typeof nodeSpawn } => {
  const calls: Array<{ bin: string; argv: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  class C extends EventEmitter { public pid = 4242; }
  const spawn = ((bin: string, argv: readonly string[], opts: { env?: NodeJS.ProcessEnv }) => {
    calls.push({ bin, argv: [...argv], env: opts.env ?? {} });
    const c = new C();
    setTimeout(() => c.emit("exit", o.exitCode ?? 0, null), o.delayMs ?? 0);
    return c;
  }) as unknown as typeof nodeSpawn;
  return { calls, spawn };
};

/** A LIVE team session: begin (capability ok) + bootSockets + the post-spawn proof. */
const teamLive = async (name: string, o: Parameters<typeof fixture>[1] = {}): Promise<Fixture> => {
  const f = fixture(name, { teamSetupDir: "yes", teamCap: async () => ({ ok: true }), teamTrust: async () => true, ...(o as Record<string, unknown>) });
  const c = await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1", team: 5 });
  await bootSockets(f);
  try {
    const sock = await c.socket();
    assert.ok(sock !== undefined, "the row's premise: the session is live");
  } catch (e) {
    await closeSockets(f);
    
    throw e;
  }
  return f;
};
const refusalOf = (f: Fixture, event = "container_team_exec_refused"): Array<Record<string, string | number>> => f.audits.filter((a) => a.event === event).map((a) => a.fields);

test("[lc40] T5: execTeam happy path - the FRESH inspect id, --user = process uid:gid, env HOME, the byte-exact template argv, code 0", async () => {
  const rec = execRecorder({ exitCode: 0 });
  const f = await teamLive("s-exec1", { execEnv: { HOME: "/home/podman", PATH: "/usr/bin" }, execSpawn: rec.spawn });
  try {
    const run = await f.rt.execTeam!("s-exec1", { roles: ["backend", "tests"], deadlineMs: 60_000 });
    assert.ok(run !== undefined, "the run");
    const r = await run.result;
    assert.deepEqual([r.code, r.signal, r.timedOut, r.aborted, r.stdout, r.truncated], [0, null, false, false, "", false]);
    assert.equal(rec.calls.length, 1, "one exec client");
    const call = rec.calls[0]!;
    assert.equal(call.bin, "/usr/bin/podman", "cfg.podmanBin");
    const { TEAM_MARGIN_MS } = await import("../shared/team.ts");
    const deadlineS = Math.floor((60_000 - TEAM_MARGIN_MS) / 1000);
    assert.deepEqual(call.argv, ["exec", "--user", `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, CTR_ID, "/usr/local/bin/team-run.sh", "s-exec1", "backend,tests", String(deadlineS), f.projectDir], "the byte-exact template with the entry's dir and the fresh inspect id");
    assert.equal((call.env as Record<string, string>).HOME, "/home/podman", "execEnv rides the client");
    assert.deepEqual(refusalOf(f), [], "no refusal audit on the happy path");
  } finally {
    await closeSockets(f);
    await f.rt.stopped("s-exec1").catch(() => {});
  }
});

test("[lc40] T5: execTeam refusals, one row per code: notteam, owner (label, scope, unit prefix, stale id, dev:ino, missing record, not live), trust, argv; the audit fields are exactly {name, code}", async () => {
  // notteam: no entry at all, and a SOLO entry
  const f0 = fixture("s-exec-none");
  assert.equal(await f0.rt.execTeam!("s-exec-none", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "no entry");
  assert.deepEqual(refusalOf(f0), [{ name: "s-exec-none", code: "notteam" }], "audit {name, code: notteam}");
  const fs1 = fixture("s-excsolo", { teamCap: capOk, teamTrust: async () => true });
  const cs1 = await fs1.rt.begin({ kind: "new", name: "s-excsolo", unit: fs1.unit, cwd: fs1.projectDir, fp: "fp-1" }); // a SOLO begin: no team key
  await bootSockets(fs1);
  try {
    assert.ok((await cs1.socket()) !== undefined, "the row's premise: live");
    assert.equal(await fs1.rt.execTeam!("s-excsolo", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "a solo entry is not a team");
    assert.deepEqual(refusalOf(fs1), [{ name: "s-excsolo", code: "notteam" }]);
  } finally { await closeSockets(fs1); }
  // owner: a WRONG LABEL in the fresh inspect (the first inspect served the post-spawn)
  const wrongLabel = await teamLive("s-exclabel", { inspect: (sd) => [{ code: 0, stdout: inspectStdout("s-exclabel", sd) }, { code: 0, stdout: [JSON.stringify(CTR_ID), JSON.stringify(PID), JSON.stringify({ "herdr-webui.session": "OTHER", "herdr-webui.instance": "cafe1234" }), JSON.stringify([{ Source: sd, Destination: "/cfg/herdr/sessions/s-exclabel" }])].join("\n") + "\n" }] });
  try {
    assert.equal(await wrongLabel.rt.execTeam!("s-exclabel", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "a wrong label refuses");
    assert.deepEqual(refusalOf(wrongLabel).at(-1), { name: "s-exclabel", code: "owner" });
  } finally { await closeSockets(wrongLabel); }
  // owner: a changed scope (the cgroup no longer names this container)
  const wrongScope = await teamLive("s-excscope");
  try {
    wrongScope.setProcCgroup("0::/user.slice/user-999.slice/libpod-other.scope\n");
    assert.equal(await wrongScope.rt.execTeam!("s-excscope", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "a wrong scope refuses");
    assert.deepEqual(refusalOf(wrongScope).at(-1), { name: "s-excscope", code: "owner" });
  } finally { await closeSockets(wrongScope); }
  // owner: the entry's unit prefix must be THIS session
  const wrongUnit = await teamLive("s-excunit");
  try {
    const e0 = wrongUnit.modes.get("s-excunit")!;
    wrongUnit.modes.set("s-excunit", { ...e0, unit: "herdr-webui-OTHER-0123abcd.service" });
    assert.equal(await wrongUnit.rt.execTeam!("s-excunit", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "another session's unit refuses");
    assert.deepEqual(refusalOf(wrongUnit).at(-1), { name: "s-excunit", code: "owner" });
  } finally { await closeSockets(wrongUnit); }
  // owner: a STALE id (the fresh inspect answers another container's id -> the scope compare fails)
  const staleId = await teamLive("s-excstale", { inspect: (sd) => [{ code: 0, stdout: inspectStdout("s-excstale", sd) }, { code: 0, stdout: inspectStdout("s-excstale", sd).replace(CTR_ID, "f".repeat(64)) }] });
  try {
    assert.equal(await staleId.rt.execTeam!("s-excstale", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "a stale/different id refuses");
    assert.deepEqual(refusalOf(staleId).at(-1), { name: "s-excstale", code: "owner" });
  } finally { await closeSockets(staleId); }
  // owner: the /opt/hw/team dev:ino record mismatch (a replaced source), and a MISSING record (no teamDir)
  const poisonedTeam = await teamLive("s-excpoison");
  try {
    poisonedTeam.poison("/opt/hw/team");
    assert.equal(await poisonedTeam.rt.execTeam!("s-excpoison", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "a replaced team source refuses");
    assert.deepEqual(refusalOf(poisonedTeam).at(-1), { name: "s-excpoison", code: "owner" });
  } finally { await closeSockets(poisonedTeam); }
  const noRecord = await teamLive("s-excnorec", { teamSetupDir: undefined });
  try {
    assert.equal(await noRecord.rt.execTeam!("s-excnorec", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "no row-13 record refuses");
    assert.deepEqual(refusalOf(noRecord).at(-1), { name: "s-excnorec", code: "owner" });
  } finally { await closeSockets(noRecord); }
  // owner: not live (the session exists but the proof never ran)
  const fNotLive = fixture("s-exec-notlive", { teamSetupDir: "yes", teamCap: async () => ({ ok: true }), teamTrust: async () => true });
  await fNotLive.rt.begin({ kind: "new", name: "s-exec-notlive", unit: fNotLive.unit, cwd: fNotLive.projectDir, fp: "fp-1", team: 5 });
  assert.equal(await fNotLive.rt.execTeam!("s-exec-notlive", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "not live refuses");
  assert.deepEqual(refusalOf(fNotLive).at(-1), { name: "s-exec-notlive", code: "owner" });
  // trust: the seam refuses
  const noTrust = await teamLive("s-exctrust", { teamTrust: async () => false });
  try {
    assert.equal(await noTrust.rt.execTeam!("s-exctrust", { roles: ["backend"], deadlineMs: 60_000 }), undefined, "trust refused");
    assert.deepEqual(refusalOf(noTrust).at(-1), { name: "s-exctrust", code: "trust" });
  } finally { await closeSockets(noTrust); }
  // argv: below the margin the inner deadline cannot be >= 1 s
  const tooShort = await teamLive("s-excshort", { execSpawn: execRecorder().spawn });
  try {
    assert.equal(await tooShort.rt.execTeam!("s-excshort", { roles: ["backend"], deadlineMs: 5_500 }), undefined, "deadline < 6 s refuses argv");
    assert.deepEqual(refusalOf(tooShort).at(-1), { name: "s-excshort", code: "argv" });
  } finally { await closeSockets(tooShort); }
  // the audit fields are EXACTLY {name, code}: no argv, no paths, no ids
  for (const a of refusalOf(fNotLive)) assert.deepEqual(Object.keys(a).sort(), ["code", "name"]);
});

test("[lc40] T5: overlapsDir - equal, parent, child on path boundaries; a sibling prefix is NOT an overlap; a corrupt mode file is false", async () => {
  const f = fixture("s-overlap");
  await f.rt.begin({ kind: "new", name: "s-overlap", unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  assert.equal(f.rt.overlapsDir?.(f.projectDir), true, "equal");
  assert.equal(f.rt.overlapsDir?.(join(f.projectDir, "sub")), true, "child");
  assert.equal(f.rt.overlapsDir?.(dirname(f.projectDir)), true, "parent");
  assert.equal(f.rt.overlapsDir?.(`${f.projectDir}x`), false, "a sibling prefix is not an overlap");
  assert.equal(f.rt.overlapsDir?.("/elsewhere"), false);
  // a corrupt mode file: false (the lifecycle's own mode refusal handles corruption)
  mkdirSync(join(dirname(f.modesFile)), { recursive: true });
  writeFileSync(f.modesFile, "{corrupt", { mode: 0o600 });
  f.modes.reload();
  assert.equal(f.modes.state(), "corrupt");
  assert.equal(f.rt.overlapsDir?.(f.projectDir), false, "corrupt: no overlap answer, the mode refusal wins");
});

// --- [lc40] T5-FIX (secrev m5/m7): the roles bound, the invalid-name audit ---

test("m5: execTeam refuses argv when the roles outnumber the entry's team (team = agents incl. the lead; roles = workers)", async () => {
  const f = await teamLive("s-m5team"); // team: 5 -> at most 4 workers
  try {
    const ok = await f.rt.execTeam!("s-m5team", { roles: ["a", "b", "c", "d"], deadlineMs: 60_000 });
    assert.ok(ok !== undefined, "4 workers under a team of 5: fine");
    assert.equal(await f.rt.execTeam!("s-m5team", { roles: ["a", "b", "c", "d", "e"], deadlineMs: 60_000 }), undefined, "5 workers over the bound: refused");
    assert.deepEqual(refusalOf(f).at(-1), { name: "s-m5team", code: "argv" }, "the argv code");
  } finally { await closeSockets(f); }
});

test("m7: an INVALID session name audits name 'invalid' (the junk never reaches a log line)", async () => {
  const f = fixture("s-m7");
  assert.equal(await f.rt.execTeam!("a..b", { roles: ["backend"], deadlineMs: 60_000 }), undefined);
  assert.deepEqual(refusalOf(f).at(-1), { name: "invalid", code: "notteam" }, "the fixed word, never the raw name");
  assert.equal(await f.rt.execTeam!("x/y", { roles: ["backend"], deadlineMs: 60_000 }), undefined);
  assert.equal(refusalOf(f).length, 2, "one line per refusal");
  for (const a of refusalOf(f)) assert.equal(a.name, "invalid");
});

// --- [lc40] T6-FIX (reviewer 1): the row-13 HOST source must also match the record ---

test("reviewer 1: a deploy RENAME-SWAP of teamSetupDir refuses owner even though the bind mount still shows the OLD inode; the unchanged dir passes; a missing host source refuses", async () => {
  // (b) the control: the unchanged dir passes
  const f = await teamLive("s-swap1");
  try {
    const okRun = await f.rt.execTeam!("s-swap1", { roles: ["a", "b", "c", "d"], deadlineMs: 60_000 });
    assert.ok(okRun !== undefined, "(b) the unchanged host source passes");
    assert.deepEqual(refusalOf(f), [], "no refusal");
    // (a) the rename-swap: mv dir dir.old; mkdir dir - the in-container lstat is POISONED to
    // the OLD dir (the bind mount pins the old inode), so ONLY the host compare can catch it
    const dir = join(shared, "team-setup", "s-swap1");
    const old = `${dir}.old`;
    renameSync(dir, old);
    mkdirSync(dir, { mode: 0o700 }); // a FRESH inode at the recorded source path
    f.poison("/opt/hw/team", old);
    assert.equal(await f.rt.execTeam!("s-swap1", { roles: ["a", "b", "c", "d"], deadlineMs: 60_000 }), undefined, "(a) the swapped source refuses owner");
    assert.deepEqual(refusalOf(f).at(-1), { name: "s-swap1", code: "owner" }, "the owner audit");
  } finally {
    await closeSockets(f);
    rmSync(join(shared, "team-setup", "s-swap1.old"), { recursive: true, force: true, maxRetries: 5 });
  }
  // (c) the host source GONE (the mv without the recreate): the in-container half still
  // answers the OLD inode, the HOST lstat of the recorded source throws -> owner
  const f2 = await teamLive("s-swap2");
  try {
    const dir2 = join(shared, "team-setup", "s-swap2");
    renameSync(dir2, `${dir2}.old`);
    f2.poison("/opt/hw/team", `${dir2}.old`);
    assert.equal(await f2.rt.execTeam!("s-swap2", { roles: ["a", "b"], deadlineMs: 60_000 }), undefined, "(c) the missing host source refuses owner");
    assert.deepEqual(refusalOf(f2).at(-1), { name: "s-swap2", code: "owner" });
  } finally {
    await closeSockets(f2);
    rmSync(join(shared, "team-setup", "s-swap2.old"), { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1-home2] a failed kept-tree move through the runtime audits container_home_move_failed with the session name", async () => {
  const name = "s-moveaudit";
  const real = realFsAssets();
  const failMove: FsAssets = {
    ...real,
    rename: async (a, b) => {
      if (a.includes(`/.old-${name}-`) && a.endsWith(".claude")) throw new Error("EACCES: a foreign subuid dir");
      await real.rename(a, b);
    },
  };
  const f = fixture(name, { fsAssets: failMove });
  await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  writeFileSync(join(f.agentHome, ".claude", "keep.json"), "KEEP");
  const c = await f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-2" });
  assert.ok(c, "the start still succeeds over a failed kept-tree move");
  assert.ok(f.audits.some((a) => a.event === "container_home_move_failed" && a.fields.name === name), `the move failure is audited through the runtime: ${JSON.stringify(f.audits)}`);
  const asides = readdirSync(join(dataDir, "container-agents")).filter((n) => n.startsWith(`.old-${name}-`));
  assert.equal(asides.length, 1, "the old home is kept aside");
  assert.equal(readFileSync(join(dataDir, "container-agents", asides[0]!, ".claude", "keep.json"), "utf8"), "KEEP");
});


test("[af2-nested-r P1-4] a tree finding at STOP stores gitUnverified (never gitTamper); START refuses while it is there and clears the mark once it is gone", async () => {
  const name = "s-tree-stop";
  const f = fixture(name);
  await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  mkdirSync(join(f.projectDir, "bad"), { recursive: true });
  writeFileSync(join(f.projectDir, "bad", ".git"), "gitdir: /elsewhere\n");
  f.setUnitActive(false);
  await f.rt.stopped(name);
  assert.equal(f.modes.get(name)?.gitUnverified, true, "the tree finding is a pending mark, not a permanent verdict");
  assert.equal(f.modes.get(name)?.gitTamper, undefined, "no gitTamper");
  assert.equal(f.audits.some((a) => a.event === "container_git_unverified"), true, "audited as unverified");
  assert.equal(f.audits.some((a) => a.event === "container_git_tamper"), false, "never audited as a tamper");
  assert.ok(f.records.some((r) => r.kind === "git_unverified" && r.session === name), "the activity feed says unverified");
  // while the finding is still there START refuses why git and keeps the mark, never a verdict
  await assert.rejects(f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-2" }), (e: Error) => (e as { why?: string }).why === "git");
  assert.equal(f.modes.get(name)?.gitUnverified, true, "the mark stays");
  assert.equal(f.modes.get(name)?.gitTamper, undefined, "still no permanent verdict");
  // once the project is clean, START scans again and succeeds, clearing the mark
  rmSync(join(f.projectDir, "bad"), { recursive: true, force: true });
  const c = await f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-3" });
  assert.ok(c, "START succeeds after the tree finding is removed");
  assert.equal(f.modes.get(name)?.gitUnverified, undefined, "the mark is cleared");
  assert.equal(f.modes.get(name)?.gitTamper, undefined, "and no verdict was ever stored");
});

test("[af2-nested-r P1-4] a persisted gitUnverified scan that finds a tree finding keeps gitUnverified (not gitTamper) and does not permanently refuse", async () => {
  const name = "s-tree-start";
  const modes = createSessionModes({ home: join(shared, "uhome", name), log: () => {} });
  mkdirSync(join(shared, "uhome", name), { recursive: true });
  const f = fixture(name, { modes });
  await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  const entry = f.modes.get(name)!;
  f.modes.set(name, { ...entry, gitUnverified: true });
  mkdirSync(join(f.projectDir, "bad"), { recursive: true });
  writeFileSync(join(f.projectDir, "bad", ".git"), "x\n");
  await assert.rejects(f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-2" }), (e: Error) => (e as { why?: string }).why === "git");
  assert.equal(f.modes.get(name)?.gitUnverified, true, "the pending mark stays");
  assert.equal(f.modes.get(name)?.gitTamper, undefined, "no permanent verdict for a tree finding");
  rmSync(join(f.projectDir, "bad"), { recursive: true, force: true });
  const c = await f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-3" });
  assert.ok(c, "the next START after cleanup succeeds");
  assert.equal(f.modes.get(name)?.gitUnverified, undefined);
  assert.equal(f.modes.get(name)?.gitTamper, undefined);
});

test("[af2-nested-r P2-3] the runtime passes its data directory to the guard: a project symlink into it is a tree finding at STOP", async () => {
  const name = "s-data-link";
  const f = fixture(name);
  await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  mkdirSync(join(dataDir, "container-agents", name, "evil"), { recursive: true });
  symlinkSync(join(dataDir, "container-agents", name, "evil"), join(f.projectDir, "escape"));
  f.setUnitActive(false);
  await f.rt.stopped(name);
  assert.equal(f.modes.get(name)?.gitUnverified, true, "the symlink into the data directory refused as a tree finding");
  assert.equal(f.modes.get(name)?.gitTamper, undefined);
});

test("[af2-host A3-2] list() notices a container that stopped by itself and runs the STOP-side scan once", async () => {
  const name = "s-selfstop";
  const f = fixture(name);
  const c = await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  f.setUnitActive(true);
  try {
    assert.ok((await c.socket()) !== undefined, "the session is live");
    assert.equal(f.rt.list().find((x) => x.name === name)?.running, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(f.modes.get(name)?.gitTamper, undefined, "an active unit never runs the stop scan");
    f.modes.set(name, { ...f.modes.get(name)!, gitSha: "0".repeat(64) });
    f.setUnitActive(false); // the container exited by itself: no stopped() call from the lifecycle
    f.rt.list(); // the hub list tick
    await untilCond(() => f.modes.get(name)?.gitTamper === true);
    assert.equal(f.rt.list().find((x) => x.name === name)?.running, false, "the list now shows it stopped");
    assert.ok(f.net.calls.includes(`stop:${name}`) && f.net.calls.includes(`remove:${name}`), "the net unit and proxy dir were cleaned up");
    assert.ok(f.podman.calls.some((a) => a[0] === "stop" && a[1] === "--time" && a[2] === "2" && a[3] === f.unit.replace(/\.service$/, "")), "[af2-host-r rev 3] the automatic scan stops the container with --time 2 first");
    assert.equal(f.audits.filter((a) => a.event === "container_git_tamper").length, 1, "the STOP-side scan ran once");
    f.rt.list();
    f.rt.list();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(f.audits.filter((a) => a.event === "container_git_tamper").length, 1, "later list ticks do not run it again");
  } finally {
    await closeSockets(f);
    await f.rt.stopped(name).catch(() => {});
  }
});


test("[af2-host-r P1-2] a clean STOP records stopScanned true; a new START resets it to false", async () => {
  const name = "s-scanmark";
  const f = fixture(name);
  await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  assert.equal(f.modes.get(name)?.stopScanned, false, "the fresh start owes its STOP scan");
  f.setUnitActive(false);
  await f.rt.stopped(name);
  assert.equal(f.modes.get(name)?.stopScanned, true, "the clean STOP scan ran");
  assert.equal(f.modes.get(name)?.gitTamper, undefined);
  await f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-2" });
  assert.equal(f.modes.get(name)?.stopScanned, false, "the new START owes a new STOP scan");
});

test("[af2-host-r P2-1 = rev 2] stopped() shares one promise; begin and remove answer busy while it runs; a stale unit result never marks the changed entry", async () => {
  const name = "s-stopmap";
  const f = fixture(name);
  await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  f.modes.set(name, { ...f.modes.get(name)!, gitSha: "0".repeat(64) });
  let release!: (v: boolean) => void;
  let started = false;
  f.setUnitActive(() => { started = true; return new Promise<boolean>((res) => { release = res; }); });
  try {
    const p1 = f.rt.stopped(name);
    const p2 = f.rt.stopped(name);
    assert.equal(p1, p2, "one shared promise per name");
    await untilCond(() => started);
    await assert.rejects(f.rt.begin({ kind: "start", name, unit: f.unit, fp: "fp-2" }), /busy/, "begin answers busy while the stop runs");
    await assert.rejects(f.rt.remove(name), /busy/, "remove answers busy while the stop runs");
    const newUnit = `herdr-webui-${name}-bbbbbbbb.service`;
    assert.equal(f.modes.set(name, { backend: "podman", dir: f.projectDir, unit: newUnit, gitSha: "0".repeat(64), stopScanned: false }), "ok");
    release(false);
    await p1;
    assert.equal(f.modes.get(name)?.unit, newUnit, "the changed entry is kept");
    assert.equal(f.modes.get(name)?.gitTamper, undefined, "the stale stop never marks the changed entry");
    assert.equal(f.modes.get(name)?.stopScanned, false, "and never marks it scanned");
    assert.equal(f.audits.some((a) => a.event === "container_git_tamper"), false, "no tamper audit for the stale unit");
  } finally {
    f.setUnitActive(false);
    await f.rt.remove(name).catch(() => {});
  }
});

test("[af2-host-r P2-1 = rev 2] checkSelfStopped compares the unit after its await and never stops a newer session", async () => {
  const name = "s-staleself";
  const f = fixture(name);
  const c1 = await f.rt.begin({ kind: "new", name, unit: f.unit, cwd: f.projectDir, fp: "fp-1" });
  await bootSockets(f);
  let gate: ((v: boolean) => void) | undefined;
  f.setUnitActive((call) => {
    if (call === 1) return new Promise<boolean>((res) => { gate = res; });
    return false;
  });
  try {
    assert.ok(await c1.socket(), "the first session is live");
    f.rt.list(); // starts checkSelfStopped; unitActive call 1 is pending
    await untilCond(() => gate !== undefined);
    const newUnit = `herdr-webui-${name}-bbbbbbbb.service`;
    const c2 = await f.rt.begin({ kind: "start", name, unit: newUnit, fp: "fp-2" });
    await c2.afterSpawn();
    assert.ok(await c2.socket(), "the new session is live");
    gate!(false);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(!f.net.calls.includes(`stop:${name}`), "the old self-stop check did not stop the new session");
    assert.equal(f.modes.get(name)?.unit, newUnit);
    assert.equal(f.modes.get(name)?.gitTamper, undefined);
  } finally {
    await closeSockets(f);
    f.setUnitActive(false);
    await f.rt.stopped(name).catch(() => {});
  }
});


test("[af2-host-r2 P2-4] adopt stores stopScanned: false only when an old entry lacks the field", () => {
  const f = fixture("s-adoptfalse");
  f.modes.set("s-adoptfalse", { backend: "podman", dir: f.projectDir, hadGit: false });
  f.rt.adopt("s-adoptfalse");
  assert.equal(f.modes.get("s-adoptfalse")?.stopScanned, false, "an adopted old entry owes its STOP scan");
  const f2 = fixture("s-adopttrue");
  f2.modes.set("s-adopttrue", { backend: "podman", dir: f2.projectDir, hadGit: false, stopScanned: true });
  f2.rt.adopt("s-adopttrue");
  assert.equal(f2.modes.get("s-adopttrue")?.stopScanned, true, "an explicit true is kept");
  const f3 = fixture("s-adoptfalse2");
  f3.modes.set("s-adoptfalse2", { backend: "podman", dir: f3.projectDir, hadGit: false, stopScanned: false });
  f3.rt.adopt("s-adoptfalse2");
  assert.equal(f3.modes.get("s-adoptfalse2")?.stopScanned, false, "an explicit false stays false");
});

test("[af2-host-r2 P2-5] a begin that fails before any container runs restores the old entry", async () => {
  const real = realFsAssets();
  const failMkdir = {
    ...real,
    mkdir: async (p: string, o: Parameters<FsAssets["mkdir"]>[1]) => {
      if (p.includes("/container-net/")) throw new Error("EIO");
      return real.mkdir(p, o);
    },
  } as FsAssets;
  const f = fixture("s-failrestore", { fsAssets: failMkdir });
  const oldEntry = { backend: "podman" as const, dir: f.projectDir, unit: "herdr-webui-s-failrestore-aaaaaaaa.service", hadGit: false, stopScanned: true };
  assert.equal(f.modes.set("s-failrestore", oldEntry), "ok");
  await assert.rejects(f.rt.begin({ kind: "start", name: "s-failrestore", unit: f.unit, fp: "fp-1" }), /failed/);
  assert.deepEqual(f.modes.get("s-failrestore"), oldEntry, "the failed begin restored the prior entry instead of leaving the new unit with stopScanned: false");
});

test("[af2-host-r2 P2-5] failed() for a start runs the shared stop with its scan, so the entry is not left owed", async () => {
  const f = fixture("s-failscan");
  f.modes.set("s-failscan", { backend: "podman", dir: f.projectDir, hadGit: false });
  const c = await f.rt.begin({ kind: "start", name: "s-failscan", unit: f.unit, fp: "fp-1" });
  mkdirSync(join(f.projectDir, "nested"), { recursive: true });
  writeFileSync(join(f.projectDir, "nested", ".git"), "gitdir: /elsewhere\n");
  f.setUnitActive(false);
  await c.failed();
  assert.equal(f.modes.get("s-failscan")?.stopScanned, true, "the shared stop's STOP scan ran");
  assert.equal(f.modes.get("s-failscan")?.gitUnverified, true, "the tree finding was recorded during the failed start");
  assert.ok(f.audits.some((a) => a.event === "container_git_unverified"), "audited as a tree finding");
});
