// [lc35] T17 rows: the wiring helper. The GUARD first: a config without `containers`
// (or enabled:false) returns undefined and the app behaves byte for byte as today.
import { tmpDir } from "./testtmp.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { containersFor } from "./containers.ts";
import { createSessionModes, type ModeEntry } from "./sessionmodes.ts";
import { validateContainers } from "./containersconfig.ts";
import { createHash } from "node:crypto";
import type { Config } from "./config.ts";
import type { Audit } from "./audit.ts";

const root = tmpDir("hw-t17-");
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const baseCfg = (containers?: unknown): Config => ({
  herdrBin: "/usr/bin/herdr", systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
  sessionPath: "/usr/bin:/bin", sessionNamePrefix: "", teamAgentCap: 30, pushSubject: "s", authDir: "/auth",
  ollamaKeyFile: "/k", claudeUsageFile: "/c", cookieSecure: true,
  ...(containers !== undefined ? { containers: containers as never } : {}),
}) as unknown as Config;

const hub = { sessions: (): [] => [], tree: (): undefined => undefined, refresh: (): void => {} };
const audit: Audit = { log: (_e: string, _f?: Record<string, string | number>): void => {} };

const fakeDeps = (): Partial<import("./containerruntime.ts").RuntimeDeps> & Partial<import("./netunit.ts").NetUnitDeps> & Partial<import("./containerpreflight.ts").PreflightDeps> & { systemctl?: (args: string[]) => Promise<{ code: number; stdout: string }> } => ({
  // the pre-flight: a podman that answers ok
  exec: async () => ({ code: 0, stdout: JSON.stringify({ host: { security: { rootless: true } } }) }), // [T17-fix2 BUG #2 the REAL shape
  readFile: async (p: string): Promise<string> => {
    if (p === "/proc/self/cgroup") return "0::/user.slice/user-1000.slice/user@1000.service/user.slice/libpod-abc.scope\\n";
    if (p === "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers") return "cpu memory pids";
    throw new Error("ENOENT");
  },
  exists: (async (_p: string) => true) as never,
  readable: async () => true,
  net: { proxyScript: "/opt/hw/netproxy.ts", nodeBin: "/usr/bin/node" } as never,
  // the podman runner + the unit state + the net unit runner: all recording fakes
  podman: async (args: string[]) => ({ code: args[0] === "ps" ? 0 : 0, stdout: "" }),
  systemctl: async () => ({ code: 1, stdout: "inactive" }),
  unitActive: async () => false,
  run: async () => ({ code: 0, stdout: "" }),
  // the fs seams: minimal no-op fakes (the runtime rows cover them; here only the wiring matters)
  fs: { realpath: async (p: string) => p, lstat: async () => { throw new Error("ENOENT"); }, mkdir: async () => {}, readdir: async () => [], readFile: async () => { throw new Error("ENOENT"); } } as never,
  fsAssets: {} as never,
  procFs: {} as never,
});

const ENABLED = { enabled: true, podmanBin: "/usr/bin/podman", image: "localhost/herdr-webui-agent", roots: ["/home/u/dev"], limits: { memory: "2g", cpus: 2, pids: 256 }, teamLimits: { memory: "64m", cpus: 1, pids: 64 }, maxSessions: 4, maxTeamSessions: 1, credentials: { piAgentFrom: "/h/.pi/agent", piInstallDir: "/h/.pi/agent/install", nodeDir: "/h/n", bridgeDir: "/h/b", claudeTokenFile: "/h/t", keyDir: "/h/k" }, signingAgentDir: "/h/s", allow: [] }; // [lc40] T3] teamLimits/maxTeamSessions: every validated config carries them (a 64m team limit keeps the assembly-time RAM warning off this fixture)


test("T17 GUARD: containersFor returns undefined for an absent or disabled config (the host-only app, byte for byte)", () => {
  assert.equal(containersFor({ cfg: baseCfg(), hub, audit, env: {}, deps: fakeDeps() }), undefined, "absent");
  assert.equal(containersFor({ cfg: baseCfg({ ...ENABLED, enabled: false }), hub, audit, env: {}, deps: fakeDeps() }), undefined, "enabled:false");
});

// the smoke fixture: the REAL containersFor over a temp HOME up to the passed pre-flight (shared by the smoke row and the [lc38] forbidden-list rows)
async function smokeSetup(o: { credentialsFile?: (proj: string, home: string) => string; radiusKeyFile?: (proj: string, home: string) => string; openaiAuthFile?: (proj: string, home: string) => string; usageFile?: (proj: string, home: string) => string; releaseSource?: (proj: string, home: string) => string } = {}) {
  // [the 5-times-bitten class: cgroup path, inspect .Id, host.rootless, newuidmap, the
  // usage-cache tree] ONE row that uses the REAL containersFor-derived DEFAULTS for
  // every path (the config's own credential defaults, the dataDir-derived usage cache,
  // bridge, signing dir, proxy dir, the import.meta.url proxy script, process.execPath)
  // and only injects what is HOST-DEPENDENT or systemd: the /proc cgroup reads, the
  // net-unit listing and the unit-active check.
  // [the session socket path must stay under sun_path's 108: a home nested under the
  // shared root would push <home>/.local/share/herdr-webui/container-sessions/... over
  // it and the row's real listener cannot bind (EADDRINUSE is how the too-long path
  // surfaces) - a SHALLOW temp home, cleaned by the row itself]
  const home = tmpDir("hw-sm-");
  const cleanups: Array<() => void> = [];
  const bin = join(root, "smoke-bin");
  mkdirSync(bin, { recursive: true });
  for (const m of ["newuidmap", "newgidmap"]) writeFileSync(join(bin, m), "#!/bin/sh\n", { mode: 0o755 });
  const podman = join(bin, "podman");
  // [BUG #5] the STATEFUL inspect: the first call fails (herdr not up yet - the real
  // shape the post-spawn retry handles), the later ones answer the 4-line contract
  const inspDir = join(root, "smoke-insp");
  mkdirSync(inspDir, { recursive: true });
  const CTR_ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const PID = 4321;
  const SCOPE = `/user.slice/user-1000.slice/user@1000.service/app.slice/libpod-${CTR_ID}.scope`;
  writeFileSync(podman, `#!/bin/sh\nif [ "$1" = info ]; then printf %s '{"host":{"security":{"rootless":true}}}'; exit 0; fi\nif [ "$1" = inspect ]; then\n  n=$(cat ${join(inspDir, "n")} 2>/dev/null || echo 0)\n  echo $((n+1)) > ${join(inspDir, "n")}\n  if [ "$n" -ge 1 ]; then cat ${join(inspDir, "out")}; exit 0; fi\n  exit 1\nfi\nexit 0\n`, { mode: 0o755 });
  // the DEFAULT agent tree at the config's own derived locations
  const mkD = (p: string): string => { mkdirSync(p, { recursive: true }); return p; };
  mkdirSync(join(home, ".pi/agent/bin"), { recursive: true });
  mkdirSync(join(home, ".pi/agent/extensions/quota-guard"), { recursive: true });
  writeFileSync(join(home, ".pi/agent/auth.json"), JSON.stringify({ "ollama-cloud": { key: "fake-ollama-0000" } }));
  writeFileSync(join(home, ".pi/agent/bin/pi"), "pi\n", { mode: 0o755 });
  writeFileSync(join(home, ".pi/agent/extensions/quota-guard/index.ts"), "q");
  // the production assetsOpts copies THREE extensions (a missing one is a hard 'failed'):
  // usage-export is a dir, herdr-agent-state.ts a FILE - mirror the real agent tree
  mkdirSync(join(home, ".pi/agent/extensions/usage-export"), { recursive: true });
  writeFileSync(join(home, ".pi/agent/extensions/usage-export/index.ts"), "u");
  writeFileSync(join(home, ".pi/agent/extensions/herdr-agent-state.ts"), "h");
  mkD(join(home, ".pi/agent/install"));
  mkD(join(home, ".local/share/pi-node/current"));
  const dataDir = join(home, ".local/share/herdr-webui");
  // [the modes file's data dir must be 0700 (the sessionmodes ideas rules): pre-create
  // it exactly as containersFor does, or a 0755 parent reads as a corrupt mode file]
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  // [BUG #5] the inspect answer file: the labels carry the REAL instance hex (sha256 of
  // the dataDir) and the mount Source is the REAL session dir - a production-only drift fails
  const instanceHex = createHash("sha256").update(dataDir).digest("hex").slice(0, 8);
  const sessionDirSm = join(dataDir, "container-sessions", "smoke-1", "cfg", "herdr", "sessions", "smoke-1");
  writeFileSync(join(inspDir, "out"), [JSON.stringify(CTR_ID), JSON.stringify(PID), JSON.stringify({ "herdr-webui.session": "smoke-1", "herdr-webui.instance": instanceHex }), JSON.stringify([{ Source: sessionDirSm, Destination: "/cfg/herdr/sessions/smoke-1" }])].join("\n") + "\n");
  mkD(join(dataDir, "container-assets/bridge/node_modules"));
  mkD(join(dataDir, "container-assets/usage-cache"));
  mkD(join(dataDir, "signing-agent"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(join(home, ".local/bin/herdr"), "h\n", { mode: 0o755 });
  mkdirSync(join(home, ".config/herdr-webui"), { recursive: true });
  writeFileSync(join(home, ".config/herdr-webui/container-claude-token"), "fake-claude-token-0000\n", { mode: 0o600 });
  mkD(join(home, ".config/herdr-webui/container-keys"));
  const projRoot = join(root, "smoke-proj-root");
  const proj = mkD(join(projRoot, "p"));
  const rt = mkD(join(root, "smoke-rt"));
  let releaseJson: string | undefined;
  if (o.releaseSource !== undefined) {
    releaseJson = join(home, "release.json");
    writeFileSync(releaseJson, JSON.stringify({ v: 1, commit: "a".repeat(40), source: o.releaseSource(proj, home), builtAt: "2026-12-26T10:00:00.000Z" }) + "\n");
  }
  // [BUG #5] the TOCTOU map: dst -> the REAL mount source, DERIVED from the spec's own
  // --mount rows after the begin (the post-spawn lstats /proc/<pid>/root/<dst> and the
  // dev:ino must equal the recorded source's)
  const dstToSrc = new Map<string, string>();
  // the config with NO credentials: validateContainers derives every default from home
  const containers = validateContainers({ enabled: true, podmanBin: podman, image: "hw-smoke:1", roots: [projRoot], limits: { memory: "2g", cpus: 2, pids: 256 }, maxSessions: 2, allow: [] }, home);
  assert.ok(containers !== undefined, "the config validates");
  // [lc38] an optional claudeCredentialsFile (a function of the project dir) for the forbidden-list rows; [lc42] the same for radiusKeyFile;
  // [lc42 fix] the usage file defaults to the real derived path (a "/c" fixture would put "/" into the forbidden list)
  const cfg = { ...baseCfg(containers), claudeUsageFile: o.usageFile !== undefined ? o.usageFile(proj, home) : join(home, ".cache/herdr-webui/claude-usage.json"), ...(o.credentialsFile !== undefined ? { claudeCredentialsFile: o.credentialsFile(proj, home) } : {}), ...(o.radiusKeyFile !== undefined ? { radiusKeyFile: o.radiusKeyFile(proj, home) } : {}), ...(o.openaiAuthFile !== undefined ? { openaiAuthFile: o.openaiAuthFile(proj, home) } : {}) } as Config;
  const env = { HOME: home, XDG_RUNTIME_DIR: rt, XDG_CONFIG_HOME: join(home, ".config"), PATH: `${bin}:/usr/bin:/bin`, LANG: "en_US.UTF-8" };
  const c = containersFor({
    cfg, home, hub, audit, env,
    ...(releaseJson !== undefined ? { releaseJson } : {}),
    deps: {
      // ONLY the host-dependent seams: the cgroup reads, the net-unit listing, the unit state
      readFile: async (p: string): Promise<string> => {
        if (p === "/proc/self/cgroup") return "0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.slice/y.scope\n";
        // [review 5] the EXACT derived path, never a p.endsWith catch-all: a path-shape
        // drift (the cgroup slice derivation) must FAIL this row, not sail through it
        if (p === "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers") return "cpu memory pids\n";
        throw new Error("ENOENT");
      },
      run: async () => ({ code: 0, stdout: "" }),
      systemctl: async () => ({ code: 1, stdout: "inactive" }),
      unitActive: async () => false,
      // [BUG #5] the /proc seam: the fake init pid is not a real process (host-dependent)
      procFs: {
        readFile: async (p: string): Promise<string> => {
          if (p === `/proc/${PID}/cgroup`) return `0::${SCOPE}\n`;
          if (p === `/proc/${PID}/net/unix`) return `Num RefCount Protocol Flags Type St Inode Path\nffff000000000000 0002 000 010000 0001 01 9876 /cfg/herdr/sessions/smoke-1/herdr.sock\n`;
          if (p === `/sys/fs/cgroup${SCOPE}/cgroup.procs`) return `${PID}\n`;
          throw new Error("ENOENT");
        },
        readdir: async (p: string): Promise<string[]> => (p === `/proc/${PID}/fd` ? ["0", "1", "2"] : []),
        readlink: async (p: string): Promise<string> => (p === `/proc/${PID}/fd/0` ? "socket:[9876]" : (() => { throw new Error("ENOENT"); })()),
        stat: async () => { throw new Error("ENOENT"); },
        lstat: async (p: string) => {
          const dst = p.replace(`/proc/${PID}/root`, "");
          const src = dstToSrc.get(dst) ?? (dst === "" ? undefined : undefined);
          if (src === undefined) throw new Error("ENOENT");
          const { lstatSync } = await import("node:fs");
          const st = lstatSync(src);
          return { dev: st.dev, ino: st.ino, isSymbolicLink: () => st.isSymbolicLink() };
        },
      } as never,
    } as never,
  });
  assert.ok(c !== undefined, "the object exists");
  // 1) the PRE-FLIGHT through the REAL seams: the mkRunner on the fake podman script,
  //    realExistsX over the PATH-resolved newuidmap/newgidmap, the REAL checkout script
  //    + process.execPath
  const st = await c.status();
  assert.equal(st.ok, false, "not ready until the adopt ran (the net-unit listing is a fake)");
  await c.reconcile();
  const st2 = await c.status();
  assert.ok(st2.ok, `the pre-flight passes with the REAL seams; got: ${JSON.stringify(st2)}`);
  return { home, cleanups, dataDir, proj, dstToSrc, instanceHex, sessionDirSm, c, cfg, env };
}

test("T17-fix2 production-defaults smoke: containersFor over a temp HOME with the DEFAULT derived paths drives the pre-flight AND a begin to the spawn spec", { timeout: 20000 }, async () => {
  const { home, cleanups, dataDir, proj, dstToSrc, instanceHex, sessionDirSm, c, cfg, env } = await smokeSetup();
  // 2) the BEGIN to the spawn spec through the REAL fs seams: the DEFAULT-derived
  //    usage-cache + bridge sources must BOTH be in the mount table (BUG #4)
  const b = await c.runtime.begin({ kind: "new", name: "smoke-1", unit: "herdr-webui-smoke-1-0123abcd.service", cwd: proj, fp: "fp-1" });
  const argv = b.spec.argv.join(" ");
  assert.ok(argv.includes(join(dataDir, "container-assets/usage-cache")), "the DEFAULT usage-cache source is in the spawn spec");
  assert.ok(argv.includes(join(dataDir, "container-assets/bridge/node_modules")), "the DEFAULT bridge source is in the spawn spec");
  assert.ok(/container-net\/[0-9a-f]{8}[,]/.test(argv), "the DEFAULT proxy dir is HEX-KEYED in the spawn spec (the mount src ends at the comma)");
  assert.ok(argv.includes(join(home, ".pi/agent/install")), "the DEFAULT pi install dir is in the spawn spec");
  for (const a of b.spec.argv) {
    const m = /^type=bind,src=(\/[^,]*),dst=(\/[^,]*)(?:,ro)?$/.exec(a);
    if (m !== null) dstToSrc.set(m[2]!, m[1]!); // the TOCTOU map: every mounted dst
  }
  assert.ok(dstToSrc.size > 0, "the mount rows parsed");
  // the agent home was really built by the REAL fsAssets
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(join(dataDir, "container-agents/smoke-1/.pi/agent/auth.json")), "the agent home copy ran");
  // 3) [BUG #5] the POST-SPAWN through the REAL seams: the session socket (a real
  //    listener) + the net unit's p.sock (a real listener), then afterSpawn + the
  //    BOUNDED socket() poll - the FIRST inspect fails (no pid yet), the retry answers,
  //    the reach is pinned from the proven container session dir
  const { createServer } = await import("node:net");
  const servers: Array<import("node:net").Server> = [];
  const boot = async (path: string): Promise<void> => {
    // [the reach hard-link pass in postSpawn can leave the pinned socket from a PRIOR
    // poll attempt: bind is idempotent here - a leftover file is removed first]
    const { unlinkSync } = await import("node:fs");
    try { unlinkSync(path); } catch { /* not there: the normal case */ }
    await new Promise<void>((res, rej) => {
      const srv = createServer(() => {});
      servers.push(srv);
      srv.once("error", rej);
      srv.listen(path, () => res());
    });
  };
  // [BUG #6 shape] the HOST-side session-dir path can exceed sun_path (the CONTAINER binds
  // the short in-container path; the host only ever hard-links the file - link() has no
  // sun_path). Mirror production: bind at a SHORT path, hard-link into the session dir.
  const { linkSync } = await import("node:fs");
  const shortSock = join(root, "s1.sock");
  const shortClient = join(root, "s1c.sock");
  await boot(shortSock);
  await boot(shortClient);
  linkSync(shortSock, join(sessionDirSm, "herdr.sock"));
  linkSync(shortClient, join(sessionDirSm, "herdr-client.sock"));
  const netHex = createHash("sha256").update(instanceHex + "smoke-1").digest("hex").slice(0, 8);
  mkdirSync(join(dataDir, "container-net", netHex), { recursive: true, mode: 0o700 });
  await boot(join(dataDir, "container-net", netHex, "p.sock"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
  try {
    await b.afterSpawn(); // the net unit start finds p.sock at once (the fake run)
    let sock: string | undefined;
    const pollUntil = Date.now() + 5000;
    while (sock === undefined && Date.now() < pollUntil) {
      sock = await b.socket().catch(() => undefined); // [the confirmOurs shape] undefined = keep polling
      if (sock === undefined) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(sock !== undefined, "the post-spawn resolves through the REAL seams (the failed first inspect retried)");
    assert.ok(sock.startsWith(join(dataDir, "r")), "the socket is under the reach root");
    const { lstatSync } = await import("node:fs");
    assert.ok(lstatSync(sock).isSocket(), "a REAL hard link to the pinned socket");
    // 4) [BUG #8] the RESTART: a SECOND containersFor over the SAME home (the first
    //    "process died" - the object is dropped, the listeners stay = the container
    //    and its sockets keep running). The net unit is ACTIVE (the injected listing),
    //    the record under <container-net>/<hex>/allow.json survives - the reconcile's
    //    adopt must find it and mark the session LIVE for the hub list.
    const c2 = containersFor({
      cfg, home, hub, audit, env,
      deps: {
        readFile: async (p: string): Promise<string> => {
          if (p === "/proc/self/cgroup") return "0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.slice/y.scope\n";
          if (p === "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers") return "cpu memory pids\n";
          throw new Error("ENOENT");
        },
        // the net-unit listing: the unit of the FIRST process is still ACTIVE
        run: async (_bin: string, args: string[]): Promise<{ code: number; stdout: string }> =>
          (args[1] === "list-units" ? { code: 0, stdout: `herdr-webui-smoke-1-${netHex}-net.service load active running\n` } : { code: 0, stdout: "" }),
        systemctl: async () => ({ code: 0, stdout: "active" }),
        unitActive: async () => true, // the container unit is still running (the debugger's restart state)
      } as never,
    });
    assert.ok(c2 !== undefined, "the second process assembles");
    await c2.reconcile();
    const listed2 = c2.runtime.list().find((x) => x.name === "smoke-1");
    assert.ok(listed2 !== undefined, "the session is listed after the restart");
    assert.equal(listed2.running, true, "[BUG #8] ADOPT marks the still-running session LIVE (the hub list shows running, not stopped)");
    assert.ok(listed2.socket.startsWith(join(dataDir, "r")), "the socket is the REACH socket (the hard links survived the process death)");
    // the hub's merged list would show it running; a raw connect through the reach link
    // succeeds (what the hub's watcher does)
    const { connect } = await import("node:net");
    assert.ok(await new Promise<boolean>((res) => { const cc = connect(listed2!.socket); cc.once("connect", () => { cc.destroy(); res(true); }); cc.once("error", () => res(false)); }), "the reach link still answers");
    const { mergeSessionLists } = await import("./containers.ts");
    assert.equal(mergeSessionLists([], c2.runtime.list()).find((x: { name: string; running: boolean }) => x.name === "smoke-1")?.running, true, "the hub merge carries running");
    // a second START answers exists (the live-unit check, independent of the in-memory state)
    await assert.rejects(c2.runtime.begin({ kind: "start", name: "smoke-1", unit: "herdr-webui-smoke-1-0123abcd.service", fp: "fp-1" }), (e: Error) => /exists/.test(e.message), "a START of the still-running session answers exists");
  } finally {
    for (const srv of servers) await new Promise<void>((res) => srv.close(() => res()));
    for (const cl of cleanups) cl();
  }
});
test("T17: the assembled object - the status, the instance id, the cache, the reconcile", async () => {
  const home = mkdtempSync(join(root, "home-"));
  let clock = 1_000_000;
  const d = fakeDeps();
  let execCalls = 0;
  const origExec = (d as { exec: (...a: never[]) => Promise<{ code: number; stdout: string }> }).exec;
  (d as { exec?: unknown }).exec = async (...a: unknown[]) => { execCalls += 1; return origExec(...(a as [])); };
  const env = { XDG_RUNTIME_DIR: join(root, "rt"), XDG_CONFIG_HOME: join(root, "cfg"), HOME: "/home/u", PATH: process.env.PATH, LANG: "en_US.UTF-8" };
  const c = containersFor({ cfg: baseCfg(ENABLED), home, hub, audit, env, now: () => clock, deps: d });
  assert.ok(c !== undefined, "the object exists for an enabled config");
  // the status: the pre-flight passes, the net units are not adopted yet -> why 'net'
  const s0 = await c.status();
  assert.equal(s0.enabled, true);
  assert.equal(s0.ok, false);
  assert.equal(s0.why, "net", "not ready until adopt ran once");
  // the reconcile: adopt + the reconcile sweep; then ready
  await c.reconcile();
  const s1 = await c.status();
  assert.equal(s1.ok, true, "ready after the startup adopt");
  assert.deepEqual(s1.containerSessions, [], "no podman entries yet");
  // the 60 s cache: the second status call does not re-run the pre-flight
  const before = execCalls;
  await c.status();
  assert.equal(execCalls, before, "cached within 60 s");
  clock += 61_000;
  await c.status();
  assert.ok(execCalls > before, "a call after 61 s re-runs the pre-flight");
  // the runtime: mode('x') is 'host' for an unknown name (the mode file is empty)
  assert.equal(c.runtime.mode("sess-x"), "host");
  // the instance id: derived from the config dir - two dirs differ, the same dir agrees
  // [T17-fix2 m2 row] a REJECTED pre-flight (a deps exec that THROWS, not a verdict)
  // rejects its caller, and the NEXT ask RE-RUNS (the .finally clear: the in-flight
  // slot never wedges on a dead promise)
  let throwOnce = true;
  const dReject = fakeDeps();
  const origExists = (dReject as { exists: (p: string) => Promise<boolean> }).exists;
  // the exec throws are CAUGHT by the pre-flight (why 'podman'); the uidmap exists call
  // is OUTSIDE any catch: a throwing seam is the one path that rejects the in-flight
  (dReject as { exists?: unknown }).exists = async (p: string) => { if (throwOnce) { throwOnce = false; throw new Error("boom"); } return origExists(p); };
  const cR = containersFor({ cfg: baseCfg(ENABLED), home: mkdtempSync(join(root, "homeR-")), hub, audit, env, now: () => clock, deps: dReject });
  assert.ok(cR !== undefined);
  await assert.rejects(cR.status(), /boom/, "the first ask sees the rejection");
  const sR = await cR.status(); // the .finally clear: the slot is free again
  assert.equal(typeof sR.why, "string", "the second ask re-runs and answers a verdict, never wedged");
  const c2 = containersFor({ cfg: baseCfg(ENABLED), home: mkdtempSync(join(root, "home2-")), hub, audit, env, now: () => clock, deps: fakeDeps() });
  assert.ok(c2 !== undefined);
  assert.notEqual(c.runtime.mode("sess-y"), "refused");
  void c2;
});

test("secrev final m1: the collision audit logs ONCE per collision EPISODE (3 ticks, 1 line; the collision ends and returns: a second line)", async () => {
  const { collisionEpisodeAudit } = await import("./containers.ts");
  const lines: string[] = [];
  const auditPass = collisionEpisodeAudit((name) => lines.push(name));
  // 3 hub ticks with the SAME persistent collision: ONE line
  auditPass(["dup"]);
  auditPass(["dup"]);
  auditPass(["dup"]);
  assert.deepEqual(lines, ["dup"], "3 ticks, 1 line: the persistent collision does not flood the journal (~17k lines/day at a 5 s poll)");
  // the collision ends (the host list no longer carries the name): quiet
  auditPass([]);
  assert.deepEqual(lines, ["dup"], "the ended episode logs nothing");
  // it returns: a SECOND line (a new episode)
  auditPass(["dup"]);
  assert.deepEqual(lines, ["dup", "dup"], "the return logs again");
  // a second colliding name: its own episode
  auditPass(["dup", "dup2"]);
  assert.deepEqual(lines, ["dup", "dup", "dup2"], "each name has its own episode");
});

test("[lc38] containersFor: the configured claudeCredentialsFile is forbidden as a project, in both directions; [lc42] the radiusKeyFile too", { timeout: 20000 }, async () => {
  const begin = (c: Awaited<ReturnType<typeof smokeSetup>>["c"], cwd: string) => c.runtime.begin({ kind: "new", name: "smoke-1", unit: "herdr-webui-smoke-1-0123abcd.service", cwd, fp: "fp-1" });
  const isRoot = (e: unknown): boolean => (e as { why?: string }).why === "root";
  const fixture = async (credentialsFile: boolean) => {
    const f = await smokeSetup(credentialsFile ? { credentialsFile: (proj) => join(proj, "cred", "c.json") } : {});
    mkdirSync(join(f.proj, "cred"), { recursive: true });
    writeFileSync(join(f.proj, "cred", "c.json"), "{}", { mode: 0o600 });
    return f;
  };
  const fs: Array<Awaited<ReturnType<typeof smokeSetup>>> = [];
  try {
    const on1 = await fixture(true);
    fs.push(on1);
    await assert.rejects(begin(on1.c, on1.proj), isRoot, "the project CONTAINS the credentials file");
    const on2 = await fixture(true);
    fs.push(on2);
    await assert.rejects(begin(on2.c, join(on2.proj, "cred")), isRoot, "the project is the file's parent dir");
    // the read-only source check: a credentials file INSIDE the node dir (a mounted source) refuses the mounts
    const ro = await smokeSetup({ credentialsFile: (_proj, home) => join(home, ".local/share/pi-node/current/credentials.json") });
    fs.push(ro);
    await assert.rejects(begin(ro.c, ro.proj), isRoot, "the credentials file's directory is the node dir mount source");
    const off = await fixture(false);
    fs.push(off);
    const b = await begin(off.c, off.proj); // the control: the same project with the key unset begins
    assert.ok(b.spec.argv.length > 0, "the control resolves");
    // [lc42] the radiusKeyFile gets the same rule: never a project, never inside one
    const rad = await smokeSetup({ radiusKeyFile: (proj) => join(proj, "rad", "r.key") });
    fs.push(rad);
    mkdirSync(join(rad.proj, "rad"), { recursive: true });
    writeFileSync(join(rad.proj, "rad", "r.key"), "k\n", { mode: 0o600 });
    await assert.rejects(begin(rad.c, rad.proj), isRoot, "[lc42] the project CONTAINS the radius key file");
    // [lc42 fix P1] a key file INSIDE a read-only source (the usage-cache asset dir, which
    // is EXEMPT from the dataDir tree) must refuse the begin THROUGH the runtime: the
    // protected-tree rule only exists while radiusKeyFile is wired into RuntimeDeps/mountInputFor
    const radRo = await smokeSetup({ radiusKeyFile: (_proj, home) => join(home, ".local/share/herdr-webui/container-assets/usage-cache/radius.key") });
    fs.push(radRo);
    writeFileSync(join(radRo.home, ".local/share/herdr-webui/container-assets/usage-cache/radius.key"), "k\n", { mode: 0o600 });
    await assert.rejects(begin(radRo.c, radRo.proj), isRoot, "[lc42 fix] a key file inside the usage-cache mount source refuses the begin");
    // [lc42 fix] the usage file's DIRECTORY is forbidden as a project, both directions
    const us = await smokeSetup({ usageFile: (proj) => join(proj, "usage", "claude-usage.json") });
    fs.push(us);
    mkdirSync(join(us.proj, "usage"), { recursive: true });
    writeFileSync(join(us.proj, "usage", "claude-usage.json"), "{}\n", { mode: 0o600 });
    await assert.rejects(begin(us.c, join(us.proj, "usage")), isRoot, "[lc42 fix] the project IS the usage dir");
    await assert.rejects(begin(us.c, us.proj), isRoot, "[lc42 fix] the project CONTAINS the usage dir");
    const radOff = await smokeSetup({});
    fs.push(radOff);
    const b2 = await begin(radOff.c, radOff.proj); // the control without the key
    assert.ok(b2.spec.argv.length > 0, "the control resolves");
  } finally {
    for (const f of fs) rmSync(f.home, { recursive: true, force: true, maxRetries: 5 }); // the helper only registers its own cleanup in the smoke row
  }
});

test("[lc68] containersFor: the configured openaiAuthFile is forbidden as a project, in both directions, and as a read-only source", { timeout: 20000 }, async () => {
  const begin = (c: Awaited<ReturnType<typeof smokeSetup>>["c"], cwd: string) => c.runtime.begin({ kind: "new", name: "smoke-1", unit: "herdr-webui-smoke-1-0123abcd.service", cwd, fp: "fp-1" });
  const isRoot = (e: unknown): boolean => (e as { why?: string }).why === "root";
  const fs: Array<Awaited<ReturnType<typeof smokeSetup>>> = [];
  try {
    const p1 = await smokeSetup({ openaiAuthFile: (proj) => join(proj, "oai", "auth.json") });
    fs.push(p1);
    mkdirSync(join(p1.proj, "oai"), { recursive: true });
    writeFileSync(join(p1.proj, "oai", "auth.json"), "{}", { mode: 0o600 });
    await assert.rejects(begin(p1.c, p1.proj), isRoot, "the project CONTAINS the OpenAI auth file");
    const p2 = await smokeSetup({ openaiAuthFile: (proj) => join(proj, "oai", "auth.json") });
    fs.push(p2);
    mkdirSync(join(p2.proj, "oai"), { recursive: true });
    writeFileSync(join(p2.proj, "oai", "auth.json"), "{}", { mode: 0o600 });
    await assert.rejects(begin(p2.c, join(p2.proj, "oai")), isRoot, "the project is the auth file's parent dir");
    await assert.rejects(begin(p2.c, join(p2.proj, "oai", "auth.json", "sub")), isRoot, "the project lies inside the file");
    const ro = await smokeSetup({ openaiAuthFile: (_proj, home) => join(home, ".local/share/herdr-webui/container-assets/usage-cache/auth.json") });
    fs.push(ro);
    writeFileSync(join(ro.home, ".local/share/herdr-webui/container-assets/usage-cache/auth.json"), "{}", { mode: 0o600 });
    await assert.rejects(begin(ro.c, ro.proj), isRoot, "the auth file inside a read-only mount source refuses the begin");
    const off = await smokeSetup({});
    fs.push(off);
    const b = await begin(off.c, off.proj);
    assert.ok(b.spec.argv.length > 0, "the control resolves");
  } finally {
    for (const f of fs) rmSync(f.home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[lc40] T3: the team RAM warning is audited ONCE at assembly when maxSessions x teamLimits.memory exceeds the host RAM, and not when it fits", () => {
  // a config that warns on ANY host: 16 x 256g is beyond every machine
  const events: string[] = [];
  const recAudit: Audit = { log: (e: string): void => { events.push(e); } };
  const warn = validateContainers({ enabled: true, maxSessions: 16, limits: { memory: "64m" }, teamLimits: { memory: "256g" } }, "/home/u")!;
  const cw = containersFor({ cfg: baseCfg(warn), home: mkdtempSync(join(root, "hw-ram-")), hub, audit: recAudit, env: {}, deps: fakeDeps() });
  assert.ok(cw !== undefined, "the object still assembles (a warning, never a refusal)");
  assert.equal(events.filter((e) => e === "container_team_ram_warning").length, 1, "ONE audit line, fixed fields");
  // a config that fits: no line
  const events2: string[] = [];
  const quiet = validateContainers({ enabled: true, maxSessions: 1, teamLimits: { memory: "64m" } }, "/home/u")!;
  const cq = containersFor({ cfg: baseCfg(quiet), home: mkdtempSync(join(root, "hw-ram2-")), hub, audit: { log: (e: string): void => { events2.push(e); } }, env: {}, deps: fakeDeps() });
  assert.ok(cq !== undefined);
  assert.equal(events2.includes("container_team_ram_warning"), false, "fits: silent");
});

test("[lc109 wire] containersFor forbids the checkout named by release.json source as a project", { timeout: 20000 }, async () => {
  const begin = (c: Awaited<ReturnType<typeof smokeSetup>>["c"], cwd: string) => c.runtime.begin({ kind: "new", name: "smoke-1", unit: "herdr-webui-smoke-1-0123abcd.service", cwd, fp: "fp-1" });
  const isRoot = (e: unknown): boolean => (e as { why?: string }).why === "root";
  const fs: Array<Awaited<ReturnType<typeof smokeSetup>>> = [];
  try {
    const on = await smokeSetup({ releaseSource: (proj) => proj });
    fs.push(on);
    await assert.rejects(begin(on.c, on.proj), isRoot, "a project equal to release.json source is refused");
    // the parent containing the source is refused too (containment both directions)
    const on2 = await smokeSetup({ releaseSource: (proj) => join(proj, "sub") });
    fs.push(on2);
    mkdirSync(join(on2.proj, "sub"), { recursive: true });
    await assert.rejects(begin(on2.c, on2.proj), isRoot, "a project containing the release source is refused");
    const off = await smokeSetup({});
    fs.push(off);
    const b = await begin(off.c, off.proj);
    assert.ok(b.spec.argv.length > 0, "the control without a release.json begins");
  } finally {
    for (const f of fs) rmSync(f.home, { recursive: true, force: true, maxRetries: 5 });
  }
});


test("[af1-g P2-B] production wiring passes podmanUnshare: a failed Delete's unshare fallback runs podman unshare rm -rf", { timeout: 20000 }, async () => {
  const home = mkdtempSync(join(root, "unshare-home-"));
  try {
    const marker = join(home, "podman.unshare");
    const bin = join(home, "podman");
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${marker}"\nexit 0\n`, { mode: 0o755 });
    const dataDir = join(home, ".local/share/herdr-webui");
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
    mkdirSync(join(home, ".config"), { recursive: true });
    const agentHome = join(dataDir, "container-agents", "sess-a");
    mkdirSync(join(agentHome, ".claude"), { recursive: true, mode: 0o700 });
    writeFileSync(join(agentHome, ".claude", "keep"), "KEEP");
    const { realFsAssets } = await import("./containerassets.ts");
    const real = realFsAssets();
    let first = true;
    const failing = {
      ...real,
      rm: async (p: string, o: { recursive?: boolean; force?: boolean; maxRetries?: number }) => {
        if (p === agentHome && first) { first = false; throw new Error("EACCES: foreign subuid entry"); }
        await real.rm(p, o);
      },
    } as import("./containerassets.ts").FsAssets;
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: `${home}:/usr/bin:/bin` };
    const cfg = { ...baseCfg({ ...ENABLED, podmanBin: bin }), claudeUsageFile: join(home, ".cache/herdr-webui/claude-usage.json") } as Config;
    const c = containersFor({ cfg, home, hub, audit, env, deps: { ...fakeDeps(), fsAssets: failing } });
    assert.ok(c !== undefined, "the production object assembles");
    await assert.rejects(c.runtime.remove("sess-a"), /failed/, "the first Delete still answers failed");
    assert.ok(existsSync(marker), "the production podmanUnshare wiring ran podman unshare");
    assert.equal(readFileSync(marker, "utf8").trim(), `unshare rm -rf ${agentHome}`, "the exact argv reaches the configured podman binary");
    assert.ok(existsSync(join(agentHome, ".claude", "keep")), "the hostile dir was not actually deleted by the fake podman (exit 0 only records)");
    // the retry now succeeds through the plain remove (the first failure was one-shot)
    await c.runtime.remove("sess-a");
    assert.equal(existsSync(agentHome), false, "the retry removes the home");
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
});


// [af2-host-r] the reconcile -> runtime link: real containersFor over a temp HOME with
// only the host-dependent seams faked; the mode entry drives the STOP-side scan.
async function linkSetup(entries: Record<string, ModeEntry>, o: { ps?: string[]; active?: (unit: string) => boolean; project?: string; run?: (args: string[]) => Promise<{ code: number; stdout: string }> | { code: number; stdout: string } } = {}) {
  const home = tmpDir("hw-t17-link-");
  const dataDir = join(home, ".local", "share", "herdr-webui");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  const projectDir = o.project ?? join(home, "project");
  mkdirSync(projectDir, { recursive: true });
  const rt = join(home, "run");
  mkdirSync(rt, { recursive: true });
  const modes = createSessionModes({ home, log: () => {} });
  for (const [name, e] of Object.entries(entries)) assert.equal(modes.set(name, { ...e, dir: e.dir === "" ? projectDir : e.dir }), "ok");
  const podmanCalls: string[][] = [];
  const unitCalls: string[] = [];
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const psc = o.ps ?? [];
  const active = o.active ?? (() => false);
  const cfg = baseCfg(ENABLED);
  const env = { HOME: home, XDG_RUNTIME_DIR: rt, XDG_CONFIG_HOME: join(home, ".config"), PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" };
  const c = containersFor({
    cfg, home, hub, env,
    audit: { log: (event, fields) => { audits.push({ event, fields: fields ?? {} }); } } as Audit,
    deps: {
      podman: async (args: string[]) => {
        podmanCalls.push([...args]);
        if (args[0] === "ps") return { code: 0, stdout: psc.length > 0 ? `${psc.join("\n")}\n` : "" };
        return { code: 0, stdout: "" };
      },
      systemctl: async (args: string[]) => {
        if (args[1] === "show") return { code: 0, stdout: active(args.at(-1) ?? "") ? "active" : "inactive" };
        return { code: 0, stdout: "" };
      },
      unitActive: async (unit: string) => { unitCalls.push(unit); return false; },
      run: async (_bin: string, args: string[]) => (o.run !== undefined ? await o.run(args) : { code: 0, stdout: "" }),
    } as never,
  });
  assert.ok(c !== undefined);
  return { c, modes, projectDir, podmanCalls, unitCalls, audits };
}

test("[af2-host-r P1-1] reconcile ignores a removed old container when the mode entry names a newer active unit", async () => {
  const oldUnit = "herdr-webui-sess-a-aaaaaaaa.service";
  const newUnit = "herdr-webui-sess-a-bbbbbbbb.service";
  const oldCtr = "herdr-webui-sess-a-aaaaaaaa";
  const newCtr = "herdr-webui-sess-a-bbbbbbbb";
  const f = await linkSetup(
    { "sess-a": { backend: "podman", dir: "", unit: newUnit, gitSha: "0".repeat(64), stopScanned: false } },
    { ps: [oldCtr, newCtr], active: (u) => u === newUnit },
  );
  await f.c.reconcile();
  f.modes.reload(); // containersFor has its OWN SessionModes over the same file
  assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", "--time", "2", oldCtr]], "only the old container is removed");
  assert.equal(f.modes.get("sess-a")?.unit, newUnit, "the entry still names the new unit");
  assert.equal(f.modes.get("sess-a")?.gitTamper, undefined, "the old container's STOP scan did not touch the new session");
  assert.equal(f.unitCalls.length, 0, "runtime.stopped was never called for the old unit");
});

test("[af2-host-r P1-2 + item 8] reconcile scans a vanished container through the runtime link and records the STOP verdict", async () => {
  // 1) planted tree finding in the project + stopScanned false + empty ps -> gitUnverified
  const unit = "herdr-webui-sess-b-0123abcd.service";
  const homeProj = (name: string): string => join(root, `linkproj-${name}`);
  const proj1 = homeProj("tree");
  mkdirSync(join(proj1, "bad"), { recursive: true });
  writeFileSync(join(proj1, "bad", ".git"), "gitdir: /elsewhere\n");
  const f1 = await linkSetup(
    { "sess-b": { backend: "podman", dir: proj1, unit, hadGit: false, stopScanned: false } },
    { ps: [], project: proj1 },
  );
  await f1.c.reconcile();
  f1.modes.reload();
  assert.equal(f1.modes.get("sess-b")?.gitUnverified, true, "the vanished container's STOP scan ran and stored the tree mark");
  assert.equal(f1.modes.get("sess-b")?.gitTamper, undefined, "a tree finding is not a permanent tamper verdict");
  assert.equal(f1.modes.get("sess-b")?.stopScanned, true, "the STOP scan is recorded as done");
  assert.ok(f1.audits.some((a) => a.event === "container_git_unverified"));
  assert.ok(f1.audits.every((a) => a.event !== "container_git_tamper"));
  assert.ok(f1.unitCalls.length > 0, "runtime.stopped polled the unit through the linked callback");
  // 2) a non-tree mismatch in a vanished container: gitTamper stored, rm never called (no container)
  const proj2 = homeProj("tamper");
  mkdirSync(proj2, { recursive: true });
  const f2 = await linkSetup(
    { "sess-b": { backend: "podman", dir: proj2, unit, gitSha: "0".repeat(64), stopScanned: false } },
    { ps: [], project: proj2 },
  );
  await f2.c.reconcile();
  f2.modes.reload();
  assert.equal(f2.modes.get("sess-b")?.gitTamper, true, "the linked scan stored the tamper verdict");
  assert.equal(f2.modes.get("sess-b")?.stopScanned, true);
  assert.ok(f2.audits.some((a) => a.event === "container_git_tamper"));
  assert.ok(!f2.podmanCalls.some((a) => a[0] === "rm"), "no container to remove");
  // 3) stopScanned true (the STOP scan already ran): a later config edit is NOT re-judged
  const proj3 = homeProj("done");
  mkdirSync(proj3, { recursive: true });
  writeFileSync(join(proj3, "changed-after-stop"), "owner edit\n");
  const f3 = await linkSetup(
    { "sess-b": { backend: "podman", dir: proj3, unit, gitSha: "0".repeat(64), stopScanned: true } },
    { ps: [], project: proj3 },
  );
  await f3.c.reconcile();
  f3.modes.reload();
  assert.equal(f3.modes.get("sess-b")?.gitTamper, undefined, "a completed STOP scan is never re-judged at reconcile");
  assert.equal(f3.modes.get("sess-b")?.gitUnverified, undefined);
  assert.equal(f3.unitCalls.length, 0, "runtime.stopped was not called");
  assert.ok(f3.audits.every((a) => a.event !== "container_git_tamper" && a.event !== "container_git_unverified"));
});

test("[af2-host-r P1-2 + rev 3 + item 8] reconcile removes an old container of the entry's exact unit, then the linked scan runs and stores its verdict", async () => {
  const unit = "herdr-webui-sess-c-0123abcd.service";
  const ctr = "herdr-webui-sess-c-0123abcd";
  const proj = join(root, "linkproj-exact");
  mkdirSync(proj, { recursive: true });
  const f = await linkSetup(
    { "sess-c": { backend: "podman", dir: proj, unit, gitSha: "0".repeat(64), stopScanned: false } },
    { ps: [ctr], project: proj },
  );
  await f.c.reconcile();
  f.modes.reload();
  assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", "--time", "2", ctr]]);
  assert.equal(f.modes.get("sess-c")?.gitTamper, true, "the STOP scan ran after rm and stored tamper");
  assert.equal(f.modes.get("sess-c")?.stopScanned, true);
  assert.ok(f.audits.some((a) => a.event === "container_git_tamper"));
  assert.ok(f.audits.some((a) => a.event === "container_orphan_removed"));
});


test("[af2-host-r2 P2-2] a session started while reconcile is in adopt is not hit by the start-up scan", async () => {
  const oldU = "herdr-webui-sess-a-aaaaaaaa.service";
  const newU = "herdr-webui-sess-a-bbbbbbbb.service";
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const inAdopt = new Promise<void>((r) => { entered = r; });
  const proj = join(root, "linkproj-race");
  mkdirSync(proj, { recursive: true });
  const f = await linkSetup(
    { "sess-a": { backend: "podman", dir: proj, unit: oldU, hadGit: false, stopScanned: false } },
    { ps: [], project: proj, run: async (args) => { if (args.includes("list-units")) { entered(); await gate; } return { code: 0, stdout: "" }; } },
  );
  const p = f.c.reconcile();
  await inAdopt;
  // begin writes the NEW unit with stopScanned: false while adopt is still running
  assert.equal(f.c.modes.set("sess-a", { ...f.c.modes.get("sess-a")!, unit: newU, stopScanned: false }), "ok");
  release();
  await p;
  assert.equal(f.c.modes.get("sess-a")?.unit, newU);
  assert.equal(f.c.modes.get("sess-a")?.stopScanned, false, "the session being started still owes its own STOP scan");
  assert.equal(f.unitCalls.length, 0, "runtime.stopped was not called for the new unit");
});

test("[af2-host-r2 P2-3 + rev 3] reconcile reaps a leftover container with rm -f --time 2 but skips the STOP scan when the entry already scanned or is tampered", async () => {
  const unit = "herdr-webui-sess-d-0123abcd.service";
  const ctr = "herdr-webui-sess-d-0123abcd";
  for (const [note, extra, check] of [
    ["already scanned", { stopScanned: true }, (e: ModeEntry | undefined) => e?.stopScanned === true && e?.gitTamper === undefined],
    ["tampered", { stopScanned: false, gitTamper: true }, (e: ModeEntry | undefined) => e?.gitTamper === true && e?.stopScanned === false],
  ] as const) {
    const proj = join(root, `linkproj-left-${note.replace(/[^a-z]/g, "-")}`);
    mkdirSync(proj, { recursive: true });
    const f = await linkSetup(
      { "sess-d": { backend: "podman", dir: proj, unit, gitSha: "0".repeat(64), ...extra } },
      { ps: [ctr], project: proj },
    );
    await f.c.reconcile();
    assert.deepEqual(f.podmanCalls.filter((a) => a[0] === "rm"), [["rm", "-f", "--time", "2", ctr]], `${note}: the orphan is reaped with the short grace`);
    assert.equal(f.unitCalls.length, 0, `${note}: runtime.stopped was not called`);
    assert.equal(check(f.c.modes.get("sess-d")), true, `${note}: the entry keeps its verdict and is not re-judged`);
    assert.ok(f.audits.every((a) => a.event !== "container_git_tamper" && a.event !== "container_git_unverified"), `${note}: no new scan audit`);
  }
});
