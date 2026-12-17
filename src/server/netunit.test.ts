// [lc35] T13 rows: the net unit manager. The exact-argv rows run against the REAL
// fakesystemd script (its argvLog pins the unit shape); the adopt/refusal rows use an
// in-memory run. Every row fails on the pre-T13 code (the module does not exist).
import { tmpDir } from "./testtmp.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { createHash } from "node:crypto";
import { createNetUnits, type NetUnitDeps } from "./netunit.ts";
import { isSessionName } from "./ids.ts";
import type { AllowEntry } from "./containersconfig.ts";

const root = tmpDir("hw-t13-");
after(async () => {
  for (const s of fakeServers) await new Promise<void>((res) => s.close(() => res()));
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const fakeSdSrc = fileURLToPath(new URL("./fakesystemd.mjs", import.meta.url));
const ALLOW: AllowEntry[] = [{ host: "api.anthropic.com", ports: [443], allowPrivate: false, proto: "tls" }];

/** The REAL fakesystemd as the systemd binaries: copied to a private bin dir (755, the
 *  file name selects the mode), the state file + argvLog under the state dir. */
const mkFakesystemdRun = (stateDir: string): { binDir: string; run(bin: string, args: string[]): Promise<{ code: number; stdout: string }> } => {
  const binDir = join(stateDir, "bin");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(stateDir, "herdr-webui"), { recursive: true });
  for (const name of ["systemd-run", "systemctl"]) {
    copyFileSync(fakeSdSrc, join(binDir, name));
    chmodSync(join(binDir, name), 0o755);
  }
  const state = { argvLog: join(stateDir, "sd-argv.jsonl"), showActive: "active" };
  writeFileSync(join(stateDir, "herdr-webui", "fakesystemd-state.json"), JSON.stringify(state));
  return {
    binDir,
    run: async (bin: string, args: string[]): Promise<{ code: number; stdout: string }> => {
      const r = await new Promise<{ code: number; stdout: string }>((res) => {
        let out = "";
        const c = spawn(bin, args, { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, XDG_CONFIG_HOME: stateDir }, stdio: ["ignore", "pipe", "ignore"] });
        c.stdout.on("data", (d: Buffer) => { out += d; });
        c.on("error", () => res({ code: 1, stdout: "" }));
        c.on("close", (code2) => res({ code: code2 ?? 1, stdout: out }));
      });
      return r;
    },
  };
};
const dirnameOfNode = (): string => dirname(process.execPath);

/** An in-memory run: records argv, scripts list-units, creates p.sock after N polls. */
const fakeServers: Array<import("node:net").Server> = [];
const mkFakeRun = (o: { listUnits?: string; neverSocket?: boolean; makeSockAfter?: number } = {}) => {
  const calls: Array<[string, string[]]> = [];
  let polls = 0;
  let sockPath = "";
  return {
    calls,
    get sockPath() { return sockPath; },
    run: async (bin: string, args: string[]): Promise<{ code: number; stdout: string }> => {
      calls.push([bin, [...args]]);
      if (args[1] === "list-units") return { code: 0, stdout: o.listUnits ?? "" };
      if (bin.includes("systemd-run")) {
        sockPath = args[args.length - 2] ?? ""; // [T13-fix M1] the argv tail is <sock> <json>: the socket is -2
        if (o.neverSocket === true) return { code: 0, stdout: "" };
        polls += 1;
        if (o.makeSockAfter === undefined || polls >= o.makeSockAfter) {
          mkdirSync(dirname(sockPath), { recursive: true, mode: 0o700 });
          const s = createServer(() => {});
          fakeServers.push(s);
          await new Promise<void>((res) => s.listen(sockPath, () => res()));
        }
        return { code: 0, stdout: "" };
      }
      return { code: 0, stdout: "" };
    },
  };
};

const depsFor = (runtimeDir: string, dataDir: string, run: NetUnitDeps["run"], o: { now?(): number; sleep?(ms: number): Promise<void>; allow?: AllowEntry[] } = {}): NetUnitDeps => ({
  systemdRunBin: "/usr/bin/systemd-run",
  systemctlBin: "/usr/bin/systemctl",
  nodeBin: process.execPath,
  script: "/opt/hw/netproxy.ts",
  allow: o.allow ?? ALLOW,
  instance: "cafe1234",
  // [BUG #5 fix2] the production proxyDir is HEX-KEYED (<dataDir>/container-net/<8 hex>): mirror it
  proxyDir: (name: string) => join(dataDir, "container-net", hex("cafe1234", name)),
  dataDir,
  env: { PATH: process.env.PATH },
  run,
  ...(o.now !== undefined ? { now: o.now } : {}),
  ...(o.sleep !== undefined ? { sleep: o.sleep } : {}),
});

test("T13 exact argv rows through fakesystemd: the unit shape, the 0600 allowlist JSON, the unit name, stop, the no-follow dir removal", async () => {
  const sd = join(root, "fs-sd");
  const runtimeDir = join(root, "fs-rt");
  const dataDir = join(root, "fs-dd");
  const run = mkFakesystemdRun(sd);
  let unitRan = false;
  const wrap = async (bin: string, args: string[]): Promise<{ code: number; stdout: string }> => {
    const r = await run.run(bin, args);
    if (args[0] === "--user" && args[1] !== "stop" && args[1] !== "list-units") unitRan = true;
    return r;
  };
  // the fake unit's socket: a REAL listening unix socket pre-created at the exact path
  // (the row's exists-seam returns true once systemd-run ran, satisfying the 5 s wait).
  // [T13-fix M2] the socket lives in the PROXY DIR: <dataDir>/container-net/<8 hex>/p.sock
  const sockPath = join(dataDir, "container-net", hex("cafe1234", "sess-a"), "p.sock");
  mkdirSync(dirname(sockPath), { recursive: true, mode: 0o700 });
  const srv = createServer(() => {});
  await new Promise<void>((res) => srv.listen(sockPath, () => res()));
  const units = createNetUnits({ ...depsFor(runtimeDir, dataDir, wrap), systemdRunBin: join(run.binDir, "systemd-run"), systemctlBin: join(run.binDir, "systemctl"), exists: (p) => (unitRan && p === sockPath) || existsSync(p) });
  const r = await units.start({ name: "sess-a", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" });
  srv.close();
  assert.equal(r.netUnit, `herdr-webui-sess-a-${hex("cafe1234", "sess-a")}-net.service`);
  assert.equal(r.dir, join(dataDir, "container-net", hex("cafe1234", "sess-a")), "[T13-fix M2] the dir is the hex-keyed proxy dir");
  assert.ok(lstatSync(r.dir).isDirectory() && (statSync(r.dir).mode & 0o777) === 0o700, "the dir 0700");
  const readLog = (): Array<{ argv: string[] }> => readFileSync(join(sd, "sd-argv.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[] });
  const lines = readLog();
  const runArgv = lines.at(-1)!.argv;
  assert.deepEqual(runArgv, [
    "--user", "--collect", "--quiet",
    `--unit=herdr-webui-sess-a-${hex("cafe1234", "sess-a")}-net.service`,
    "--property=Type=simple",
    "--property=PartOf=herdr-webui-sess-a-0123abcd.service",
    "--property=BindsTo=herdr-webui-sess-a-0123abcd.service", // [A1] the NET unit binds to the container
    "--property=After=herdr-webui-sess-a-0123abcd.service",
    "--property=Restart=on-failure", // [A1] a proxy crash restarts, the session survives
    "--property=RestartSec=1",
    "--property=MemoryMax=128M",
    "--property=TasksMax=64",
    "--property=StandardOutput=journal",
    "--property=StandardError=journal",
    "--property=KillMode=control-group",
    "--property=NoNewPrivileges=yes",
        "--property=ProtectSystem=strict",
    "--property=ProtectHome=read-only",
    `--property=ReadWritePaths=${r.dir}`,
    "--property=PrivateTmp=yes",
    "--property=RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK", // [T13-fix2] AF_NETLINK: own() throws without it (the real-manager proof)
    "--property=SystemCallFilter=@system-service",
    "--setenv=HW_NET_SESSION=sess-a", // [T13-fix M1] the session via the env, never argv
    "--", process.execPath, "/opt/hw/netproxy.ts", `${r.dir}/p.sock`, `${r.dir}/allow.json`, // [T13-fix M1] <sock> <json> ONLY
  ], "the EXACT unit shape");
  // the allowlist JSON: the config entries, 0600, never argv
  const json = JSON.parse(readFileSync(join(r.dir, "allow.json"), "utf8"));
  assert.deepEqual(json.allow, ALLOW);
  assert.equal(statSync(join(r.dir, "allow.json")).mode & 0o777, 0o600);
  assert.ok(!runArgv.some((a) => a.includes("anthropic")), "the allowlist never rides argv");
  assert.ok(isSessionName("sess-a") && /^herdr-webui-sess-a-[0-9a-f]{8}-net\.service$/.test(r.netUnit), "the -net unit name shape");
  // stop: exactly that unit, the dir and the JSON gone; a planted symlink inside the dir is not followed
  const decoy = join(root, "decoy-dir");
  mkdirSync(decoy);
  writeFileSync(join(decoy, "keep.txt"), "DECOY");
  symlinkSync(decoy, join(r.dir, "escape"));
  await units.stop("sess-a");
  const afterStop = readLog(); // a FRESH read: the log grows with the stop child
  assert.ok(afterStop.some((l) => l.argv[0] === "--user" && l.argv[1] === "stop" && l.argv[2] === `herdr-webui-sess-a-${hex("cafe1234", "sess-a")}-net.service`), "stop stops exactly that unit");
  assert.equal(existsSync(join(r.dir, "allow.json")), false, "the JSON gone");
  assert.equal(existsSync(r.dir), false, "the dir removed");
  assert.equal(readFileSync(join(decoy, "keep.txt"), "utf8"), "DECOY", "the decoy untouched (no follow)");
});

const hex = (instance: string, name: string): string => createHash("sha256").update(instance + name).digest("hex").slice(0, 8);
/** [BUG #8] the PRODUCTION record layout: <container-net>/<8 hex>/allow.json (the record
 * IS the ro-mounted allowlist config; the old flat <name>.json sweep matched nothing). */
const writeRec = (dataDir: string, instance: string, name: string, over: Record<string, unknown> = {}): string => {
  const h = hex(instance, name);
  const dir = join(dataDir, "container-net", h);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "allow.json");
  writeFileSync(file, JSON.stringify({ instance, hex: h, unit: `herdr-webui-${name}-${h}-net.service`, allow: [], ...over }), { mode: 0o600 });
  return file;
};

test("T13 start refusals: a socket path over 100 chars, a bad name; a unit that never creates the socket -> failed + stop called (fake clock)", async () => {
  const runtimeDir = join(root, "rt-unused"); // [T13-fix M2] the runtime dir no longer feeds the socket path
  const dataDir = join(root, `${"very-long-data-directory-name-".repeat(4)}`); // [BUG #5 fix2] the HEX-keyed path still overflows with a pathological dataDir: the cap row
  const run = mkFakeRun({ neverSocket: true });
  let t = 10_000;
  const sleeps: number[] = [];
  const clock = { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; } };
  const units = createNetUnits(depsFor(runtimeDir, dataDir, run.run, clock));
  await assert.rejects(units.start({ name: "sess-a", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" }), /bad_request/, "the socket path over 100 chars");
  // a bad name
  const run2 = mkFakeRun({});
  const units2 = createNetUnits(depsFor(join(root, "rt2"), join(root, "dd2"), run2.run));
  await assert.rejects(units2.start({ name: "../x", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" }), /bad_request|failed/, "a bad name refuses");
  // never creates the socket: failed + stop called, the deadline on the fake clock
  const rt3 = join(root, "rt3");
  const run3 = mkFakeRun({ neverSocket: true });
  const units3 = createNetUnits(depsFor(rt3, join(root, "dd3"), run3.run, clock));
  await assert.rejects(units3.start({ name: "sess-a", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" }), /failed/, "no socket within the deadline");
  assert.ok(run3.calls.some(([bin, args]) => args[0] === "--user" && args[1] === "stop"), "stop called after the deadline");
  assert.ok(sleeps.length > 0 && sleeps.every((ms) => ms === 100), `the 100 ms poll step (got ${JSON.stringify(sleeps)})`);
});

test("T13 adopt: this instance's inactive leftover removed, the other instance's NEVER touched, the active ones adopted", async () => {
  const runtimeDir = join(root, "adopt-rt");
  const dataDir = join(root, "adopt-dd");
  mkdirSync(join(dataDir, "container-net"), { recursive: true, mode: 0o700 });
  const myHex = hex("cafe1234", "sess-mine");
  const otherHex = hex("ffffffff", "sess-other");
  mkdirSync(join(runtimeDir, "hw", myHex), { recursive: true, mode: 0o700 });
  mkdirSync(join(runtimeDir, "hw", otherHex), { recursive: true, mode: 0o700 });
  // my active one (adopted), my inactive leftover, the other instance's (active: untouched)
  writeRec(dataDir, "cafe1234", "sess-active");
  writeRec(dataDir, "cafe1234", "sess-mine");
  writeRec(dataDir, "ffffffff", "sess-other");
  mkdirSync(join(runtimeDir, "hw", hex("cafe1234", "sess-active")), { recursive: true, mode: 0o700 });
  const list = [
    `herdr-webui-sess-active-${hex("cafe1234", "sess-active")}-net.service load active running`,
    `herdr-webui-sess-other-${otherHex}-net.service load active running`,
  ].join("\n");
  const run = mkFakeRun({ listUnits: list });
  const units = createNetUnits(depsFor(runtimeDir, dataDir, run.run));
  assert.equal(units.ready(), false, "not ready before adopt");
  const r = await units.adopt();
  assert.deepEqual(r.adopted, ["sess-active"], "the active one of THIS instance adopted");
  assert.deepEqual(r.removed, ["sess-mine"], "this instance's inactive leftover removed");
  assert.equal(existsSync(join(runtimeDir, "hw", otherHex)), true, "the OTHER instance's dir NEVER touched");
  assert.equal(existsSync(join(runtimeDir, "hw", hex("cafe1234", "sess-active"))), true, "the adopted one's dir kept");
  assert.equal(existsSync(join(dataDir, "container-net", otherHex, "allow.json")), true, "the other instance's record kept");
  assert.equal(existsSync(join(dataDir, "container-net", myHex)), false, "the leftover's dir removed (the record went with it)");
  assert.equal(units.ready(), true, "ready after adopt resolved once");
  // the pre-flight maps ready() false to why net (the wiring pin)
  assert.equal(units.ready(), true);
});

test("T17-fix4 G3: an UPPERCASE session name flows through the net unit name, the unit argv AND the proxy env (the real main accepts HW_NET_SESSION=Ab-1)", { timeout: 20000 }, async () => {
  const dataDir = join(root, "g3-dd");
  const fakeRun = mkFakeRun({});
  const units = createNetUnits(depsFor(join(root, "g3-rt"), dataDir, fakeRun.run));
  const net = await units.start({ name: "Ab-1", containerUnit: "herdr-webui-Ab-1-0123abcd.service", fp: "fp-1" });
  assert.ok(/^herdr-webui-Ab-1-[0-9a-f]{8}-net\.service$/.test(net.netUnit), `the net unit name carries the uppercase name: ${net.netUnit}`);
  // the unit argv carries the session env verbatim (no lowercase-only copy anywhere)
  const setenv = fakeRun.calls.find(([, args]) => args.includes("--setenv=HW_NET_SESSION=Ab-1"));
  assert.ok(setenv !== undefined, "the unit argv sets HW_NET_SESSION=Ab-1");
  // the REAL proxy main accepts the uppercase env (the old lowercase-only copy exited
  // and the start ended why 'net' after the 5 s socket wait)
  const sock = join(net.dir, "p.sock");
  const json = join(net.dir, "allow.json");
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [fileURLToPath(new URL("./netproxy.ts", import.meta.url)), sock, json], {
    env: { ...process.env, HW_NET_SESSION: "Ab-1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => { stderr += d; });
  const tryListen = (): Promise<boolean> => new Promise<boolean>((res) => {
    const c = connect(sock);
    c.once("connect", () => { c.destroy(); res(true); });
    c.once("error", () => res(false));
  });
  const deadline = Date.now() + 5000;
  let listening = false;
  while (!listening && Date.now() < deadline) {
    listening = await tryListen();
    if (!listening) await new Promise((r) => setTimeout(r, 50));
  }
  // [the registration race, one retry] under the full parallel suite the handler
  // registration can lag the settle: a raced kill leaves the socket file - retry once
  if (listening) await new Promise((r) => setTimeout(r, 250));
  child.kill("SIGTERM");
  await new Promise((r) => child.once("close", r));
  let unlinked = !existsSync(sock);
  if (!unlinked) {
    try { rmSync(sock, { force: true }); } catch { /* the raced child left it */ }
    const child2 = spawn(process.execPath, [fileURLToPath(new URL("./netproxy.ts", import.meta.url)), sock, json], {
      env: { ...process.env, HW_NET_SESSION: "Ab-1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child2.stderr.on("data", (d: Buffer) => { stderr += d; });
    const listen2 = await tryListen();
    if (listen2) await new Promise((r) => setTimeout(r, 250));
    child2.kill("SIGTERM");
    await new Promise((r) => child2.once("close", r));
    unlinked = !existsSync(sock);
  }
  assert.ok(listening, `the real main LISTENS with the uppercase session env (stderr: ${stderr.slice(0, 120)})`);
  assert.equal(unlinked, true, "the SIGTERM handler unlinked the socket (with one registration-race retry)");
});

test("T17-fix3 2a: the list-units argv carries --plain; a FAILED net unit is never adopted as live (the bullet-column hazard)", async () => {
  const runtimeDir = join(root, "plain-rt");
  const dataDir = join(root, "plain-dd");
  mkdirSync(join(dataDir, "container-net"), { recursive: true, mode: 0o700 });
  const failedHex = hex("cafe1234", "sess-failed");
  mkdirSync(join(runtimeDir, "hw", failedHex), { recursive: true, mode: 0o700 });
  writeRec(dataDir, "cafe1234", "sess-failed");
  // the REAL list shape for a FAILED unit. [review 2a] WITHOUT --plain a failed/not-found
  // unit prints a leading bullet column: cols[2] would read 'loaded' and
  // activeStateIsLive('loaded') would adopt a FAILED unit as live, never swept.
  const list = `herdr-webui-sess-failed-${failedHex}-net.service load failed failed`;
  const run = mkFakeRun({ listUnits: list });
  const units = createNetUnits(depsFor(runtimeDir, dataDir, run.run));
  const r = await units.adopt();
  assert.ok(run.calls.some(([, args]) => args[1] === "list-units" && args.includes("--plain")), "the listing asks --plain (never the bullet column)");
  assert.deepEqual(r.adopted, [], "a FAILED unit is never adopted as live");
  assert.deepEqual(r.removed, ["sess-failed"], "the failed leftover is swept");
  // and the bullet-prefixed line (a --plain-less regression) must never adopt as live either
  const run2 = mkFakeRun({ listUnits: `\u25cf herdr-webui-sess-failed-${failedHex}-net.service load failed failed` });
  const units2 = createNetUnits(depsFor(runtimeDir, dataDir, run2.run));
  const r2 = await units2.adopt();
  assert.deepEqual(r2.adopted, [], "a bullet-shifted line never adopts the unit as live");
});

test("T13-fix M1: the REAL netproxy main accepts the netunit-built argv (the integration row: spawn the main through the unit's argv with a temp dir)", async () => {
  const dataDir = join(root, "main-dd");
  const fakeRun = mkFakeRun({}); // creates the real listening socket after the fake systemd-run
  const units = createNetUnits(depsFor(join(root, "main-rt"), dataDir, fakeRun.run));
  // the netunit's socket path + the JSON under the proxy dir
  const net = await units.start({ name: "sess-a", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" });
  const sock = join(net.dir, "p.sock");
  const json = join(net.dir, "allow.json");
  assert.ok(existsSync(json), "the config exists under the proxy dir");
  // the REAL main's argv contract: <sock> <json> - run it for real: it must listen
  // on the socket and NOT treat the session name as the config path
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [fileURLToPath(new URL("./netproxy.ts", import.meta.url)), sock, json], {
    env: { ...process.env, HW_NET_SESSION: "sess-a" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => { stderr += d; });
  // [review 5] POLL the socket with a deadline, never a fixed sleep: the node child's
  // type-stripping startup can exceed 400 ms under the full parallel suite
  const tryListen = (): Promise<boolean> => new Promise<boolean>((res) => {
    const c = connect(sock);
    c.once("connect", () => { c.destroy(); res(true); });
    c.once("error", () => res(false));
  });
  const deadline = Date.now() + 5000;
  let listening = false;
  while (!listening && Date.now() < deadline) {
    listening = await tryListen();
    if (!listening) await new Promise((r) => setTimeout(r, 50));
  }
  // the SIGTERM handler registers in the SAME tick that follows the listen callback: a
  // settle so the kill does not land in that window (default-kill = no unlink), with ONE
  // retry - under the full parallel suite the registration can lag the settle
  if (listening) await new Promise((r) => setTimeout(r, 250));
  child.kill("SIGTERM");
  await new Promise((r) => child.once("close", r));
  let unlinked = !existsSync(sock);
  if (!unlinked) {
    try { rmSync(sock, { force: true }); } catch { /* the raced child left it */ }
    const child2 = spawn(process.execPath, [fileURLToPath(new URL("./netproxy.ts", import.meta.url)), sock, json], {
      env: { ...process.env, HW_NET_SESSION: "sess-a" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child2.stderr.on("data", (d: Buffer) => { stderr += d; });
    const listen2 = await tryListen();
    if (listen2) await new Promise((r) => setTimeout(r, 250));
    child2.kill("SIGTERM");
    await new Promise((r) => child2.once("close", r));
    unlinked = !existsSync(sock);
  }
  assert.ok(listening, `the REAL main listens on the netunit's socket (stderr: ${stderr.slice(0, 120)})`);
  assert.equal(unlinked, true, "the SIGTERM handler unlinked the socket (with one registration-race retry)");
});

test("T13-fix2: a FAILED systemd-run leaves no proxy dir behind (the name never wedges)", async () => {
  const dataDir = join(root, "fail-dd");
  const run = mkFakeRun({ neverSocket: true });
  const origRun = run.run;
  (run as { run: (bin: string, args: string[]) => Promise<{ code: number; stdout: string }> }).run = async (bin: string, args: string[]) => {
    if (args[0] === "--user" && args[1] === "--collect") return { code: 1, stdout: "" }; // systemd-run FAILS
    return origRun(bin, args);
  };
  const units = createNetUnits(depsFor(join(root, "fail-rt"), dataDir, run.run));
  await assert.rejects(units.start({ name: "sess-a", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" }), /failed/);
  assert.equal(existsSync(join(dataDir, "container-net", "sess-a")), false, "the proxy dir is removed on the failed run");
  assert.equal(existsSync(join(dataDir, "container-net", "sess-a", "allow.json")), false, "the JSON goes too");
});

test("T13-fix m2 + BUG #8: a hand-edited record is FAIL-SAFE - a hostile unit string or another session's name is SKIPPED (nothing stopped, nothing removed); a valid leftover is swept with the DERIVED unit and the '--' guard; 'activating' counts as LIVE", async () => {
  const runtimeDir = join(root, "adopt2-rt");
  const dataDir = join(root, "adopt2-dd");
  mkdirSync(join(dataDir, "container-net"), { recursive: true, mode: 0o700 });
  const myHex = hex("cafe1234", "sess-mine");
  // [BUG #8] the name is recoverable ONLY from the record's unit (the dir is hex-keyed):
  // a HOSTILE unit string -> the record is skipped entirely (fail-safe: the dir leaks
  // until remove(), an arbitrary unit is NEVER stopped)
  writeRec(dataDir, "cafe1234", "sess-mine", { unit: "--root" });
  mkdirSync(join(runtimeDir, "hw", myHex), { recursive: true, mode: 0o700 });
  const run = mkFakeRun({ listUnits: "" }); // NOTHING active
  const units = createNetUnits(depsFor(runtimeDir, dataDir, run.run));
  const r = await units.adopt();
  assert.deepEqual(r.removed, [], "the hostile record is SKIPPED: nothing removed");
  assert.ok(!run.calls.some(([bin, args]) => bin.includes("systemctl") && args[1] === "stop"), "no STOP was issued (the listing is a read-only call)");
  assert.equal(existsSync(join(dataDir, "container-net", myHex)), true, "the skipped dir stays (removed by remove(), never by adopt)");
  // a record whose unit names ANOTHER session: the derived hex pins the dir - skipped
  const victimHex = hex("cafe1234", "sess-victim");
  writeRec(dataDir, "cafe1234", "sess-mine", { unit: `herdr-webui-sess-victim-${victimHex}-net.service` });
  // (the writeRec above OVERWRITES sess-mine's record with the hostile unit again)
  const units2 = createNetUnits(depsFor(runtimeDir, dataDir, run.run));
  const r2 = await units2.adopt();
  assert.deepEqual(r2.removed, [], "a unit naming ANOTHER session derives a mismatched hex: skipped");
  // a VALID leftover record: swept, the stop argv uses the DERIVED unit with the '--' guard
  writeRec(dataDir, "cafe1234", "sess-mine"); // the honest record again
  const units3 = createNetUnits(depsFor(runtimeDir, dataDir, run.run));
  const r3 = await units3.adopt();
  assert.deepEqual(r3.removed, ["sess-mine"], "the valid leftover is swept");
  assert.ok(run.calls.some(([bin, args]) => bin.includes("systemctl") && args[0] === "--user" && args[1] === "stop" && args[2] === "--" && args[3] === `herdr-webui-sess-mine-${myHex}-net.service`), "the DERIVED unit with the -- guard");
  // a mismatched hex record is NOT swept (the record must agree with the derived values)
  {
    const dataDir2 = join(root, "adopt3-dd");
    mkdirSync(join(dataDir2, "container-net"), { recursive: true, mode: 0o700 });
    // [BUG #8] the dir name IS the record's hex: a record claiming ANOTHER hex than its
    // dir is skipped (the entry check)
    writeRec(dataDir2, "cafe1234", "sess-x", { hex: "deadbeef" });
    const run2 = mkFakeRun({ listUnits: "" });
    const units2 = createNetUnits(depsFor(runtimeDir, dataDir2, run2.run));
    const r2 = await units2.adopt();
    assert.deepEqual(r2.removed, [], "a hex mismatch (sess-x has hash " + hex("cafe1234", "sess-x") + ", the record says deadbeef) is NOT swept");
  }
  // 'activating' (auto-restart after a crash) counts as LIVE: adopt does not stop it
  {
    const dataDir3 = join(root, "adopt4-dd");
    mkdirSync(join(dataDir3, "container-net"), { recursive: true, mode: 0o700 });
    const liveHex = hex("cafe1234", "sess-crashed");
    writeRec(dataDir3, "cafe1234", "sess-crashed");
    const list = `herdr-webui-sess-crashed-${liveHex}-net.service load activating activating`;
    const run3 = mkFakeRun({ listUnits: list });
    const units3 = createNetUnits(depsFor(runtimeDir, dataDir3, run3.run));
    const r3 = await units3.adopt();
    assert.deepEqual(r3.adopted, ["sess-crashed"], "'activating' counts as LIVE: the auto-restarting proxy is not stopped");
  }
});

test("T13/A1: the container unit carries NO net dependency - the spec has the constant property pair only; the NET unit alone binds to the container", async () => {
  const { podmanRunArgv } = await import("./podmanargv.ts");
  const run = mkFakeRun({});
  const units = createNetUnits(depsFor(join(root, "cr-rt"), join(root, "cr-dd"), run.run));
  const net = await units.start({ name: "sess-a", containerUnit: "herdr-webui-sess-a-0123abcd.service", fp: "fp-1" });
  // the NET unit's OWN argv: PartOf + BindsTo + After the CONTAINER unit, Restart=on-failure
  const unitArgv = run.calls.find(([bin2, args]) => bin2.includes("systemd-run"))![1];
  assert.ok(unitArgv.includes("--property=PartOf=herdr-webui-sess-a-0123abcd.service"), "PartOf the container unit");
  assert.ok(unitArgv.includes("--property=BindsTo=herdr-webui-sess-a-0123abcd.service"), "BindsTo the container unit");
  assert.ok(unitArgv.includes("--property=After=herdr-webui-sess-a-0123abcd.service"), "After the container unit");
  assert.ok(unitArgv.includes("--property=Restart=on-failure"), "a proxy crash restarts without killing the session");
  // the CONTAINER side: the spec carries NO net unit and no net dependency anywhere
  const spec = podmanRunArgv({
    name: "sess-a", unit: "herdr-webui-sess-a-0123abcd.service", uid: 1000, gid: 1000,
    instance: "cafe1234", image: "hw-test-image:1", limits: { memory: "2g", cpus: 2, pids: 256 },
    mounts: [{ src: "/proj", dst: "/proj", ro: false }],
    envFile: "/dd/container-env/sess-a.env", podmanBin: "/usr/bin/podman",
  });
  assert.equal((spec as { netUnit?: unknown }).netUnit, undefined, "the spec carries NO net unit");
  assert.deepEqual(spec.unitProps, ["--property=StandardError=journal", "--property=TimeoutStopSec=20"], "the constant pair ONLY (A1)");
  assert.ok(!spec.argv.some((a) => a.includes("net.service")), "no net unit name anywhere in the podman argv");
});

test("secrev final m2: an rm that THROWS (an EACCES leftover) never escapes adopt - ready() is set, the failure is audited, the next sweep retries", async () => {
  const runtimeDir = join(root, "rmfail-rt");
  const dataDir = join(root, "rmfail-dd");
  mkdirSync(join(dataDir, "container-net"), { recursive: true, mode: 0o700 });
  writeRec(dataDir, "cafe1234", "sess-stuck"); // this instance's INACTIVE leftover
  const audits: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const run = mkFakeRun({ listUnits: "" }); // nothing active: the leftover must be swept
  const origRun = run.run;
  (run as { run: typeof origRun }).run = async (bin: string, args: string[]) => origRun(bin, args);
  // [the EACCES shape] the parent denies the recursive rm (a subuid leftover the
  // owner-side rm cannot remove): a read-only container-net
  chmodSync(join(dataDir, "container-net"), 0o500);
  try {
    const units = createNetUnits({ ...depsFor(runtimeDir, dataDir, run.run), audit: { log: (event, fields) => audits.push({ event, fields: fields ?? {} }) } });
    const r = await units.adopt(); // must NOT throw
    assert.deepEqual(r.removed, [], "the failed rm is not reported as removed (the next reconcile retries)");
    assert.equal(units.ready(), true, "[m2] adoptedOnce is set regardless: ready() true, the status never says why net forever");
    assert.deepEqual(audits, [{ event: "container_cleanup_failed", fields: { name: "sess-stuck" } }], "the failure is audited");
  } finally {
    chmodSync(join(dataDir, "container-net"), 0o700);
  }
  // the next sweep (the parent writable again) removes the leftover
  const units2 = createNetUnits({ ...depsFor(runtimeDir, dataDir, run.run), audit: { log: () => {} } });
  const r2 = await units2.adopt();
  assert.deepEqual(r2.removed, ["sess-stuck"], "the retry sweeps the leftover");
});

test("Opus FINAL M1: a FAILED listing (systemctl error / the runner's code -1) skips the sweep ENTIRELY - a live record's dir is intact, nothing stopped, ready() false; a following successful listing adopts it", async () => {
  const runtimeDir = join(root, "m1-rt");
  const dataDir = join(root, "m1-dd");
  mkdirSync(join(dataDir, "container-net"), { recursive: true, mode: 0o700 });
  writeRec(dataDir, "cafe1234", "sess-live"); // a VALID record of this instance
  const liveHex = hex("cafe1234", "sess-live");
  // the listing FAILS (the .catch(() => code 1) shape; the mkRunner's code -1 is the same)
  const runFail = { calls: [] as Array<[string, string[]]>, run: async (bin: string, args: string[]): Promise<{ code: number; stdout: string }> => ({ code: 1, stdout: "" }) };
  void runFail;
  const mkFailingRun = (): { calls: Array<[string, string[]]>; run: (bin: string, args: string[]) => Promise<{ code: number; stdout: string }> } => {
    const calls: Array<[string, string[]]> = [];
    return { calls, run: async (bin: string, args: string[]) => { calls.push([bin, [...args]]); return { code: 1, stdout: "" }; } };
  };
  const fail = mkFailingRun();
  const units = createNetUnits(depsFor(runtimeDir, dataDir, fail.run));
  const r = await units.adopt();
  assert.deepEqual(r.adopted, [], "nothing adopted on the failed listing");
  assert.deepEqual(r.removed, [], "nothing REMOVED: the live proxy's dir must NEVER be rm'd on a listing failure (the fail-open class)");
  assert.ok(!fail.calls.some(([bin, args]) => bin.includes("systemctl") && args[1] === "stop"), "no STOP was issued");
  assert.equal(existsSync(join(dataDir, "container-net", liveHex, "allow.json")), true, "the record + proxy dir INTACT");
  assert.equal(existsSync(join(dataDir, "container-net", liveHex, "p.sock")), false, "(no p.sock in this fixture - the dir is what matters)");
  assert.equal(units.ready(), false, "adoptedOnce stays FALSE: the status keeps saying why 'net' (never a false ready)");
  // the RETRY: a following successful listing adopts it
  const okRun = mkFakeRun({ listUnits: `herdr-webui-sess-live-${liveHex}-net.service load active running\n` });
  const units2 = createNetUnits(depsFor(runtimeDir, dataDir, okRun.run));
  const r2 = await units2.adopt();
  assert.deepEqual(r2.adopted, ["sess-live"], "the successful listing adopts it");
  assert.equal(units2.ready(), true, "ready after the retry");
});
