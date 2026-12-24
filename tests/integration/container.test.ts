// [lc35] REAL-podman integration rows - OUTSIDE the npm test and e2e globs on purpose:
// nothing in `npm test` may call podman. The lead runs this file from a build copy
// (from a build copy of the checkout) in T20/T22; a missing podman or image SKIPS here.
// The rows exist so FIXTURE DRIFT cannot hide again: the exact INSPECT_FMT the runtime
// sends is run against a real throwaway container (named hspike-* per the spike rules,
// always removed in the finally).
import { tmpDir } from "../../src/server/testtmp.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { INSPECT_FMT } from "../../src/server/containerruntime.ts";

const PODMAN = process.env.TEST_PODMAN_BIN ?? "podman";
const IMAGE = process.env.TEST_CONTAINER_IMAGE ?? "localhost/herdr-webui-agent";

/** HW_REQUIRE_CONTAINER=1 (the gate): a missing precondition FAILS instead of skipping, so a skip cannot hide at the gate. */
function skipOrFail(t: { skip(m?: string): void }, why: string): void {
  if (process.env.HW_REQUIRE_CONTAINER === "1") assert.fail(`HW_REQUIRE_CONTAINER=1 and a precondition is missing: ${why}`);
  t.skip(why);
}
const podmanOk = (args: string[]): boolean => spawnSync(PODMAN, args, { encoding: "utf8" }).status === 0;
const preconditions = (): boolean => podmanOk(["info", "--format", "{{.Host.Arch}}"]) && podmanOk(["image", "exists", IMAGE]);

test("REAL podman: the runtime's exact INSPECT_FMT parses - the 64-hex ID, the numeric pid, the labels object (with the buildah extra), the capitalised mounts array", { timeout: 120_000 }, (t) => {
  if (!preconditions()) return skipOrFail(t, `podman or ${IMAGE} is missing: run from a build copy`);
  const name = "hspike-inspect-fmt";
  execFileSync(PODMAN, ["rm", "-f", name], { encoding: "utf8" }); // a leftover from a crashed run
  execFileSync(PODMAN, [
    "run", "--rm", "-d", "--name", name,
    "--label", "herdr-webui.session=hspike-inspect-fmt",
    "--entrypoint", "/bin/sh", IMAGE, "-c", "sleep 30",
  ], { encoding: "utf8" });
  try {
    // give the container a moment to settle, then run the EXACT format the runtime uses
    for (let i = 0; i < 50 && !podmanOk(["inspect", "--format", "{{.State.Running}}", name]); i++) {
      spawnSync("sleep", ["0.1"]);
    }
    const out = execFileSync(PODMAN, ["inspect", "--format", INSPECT_FMT, name], { encoding: "utf8" });
    const lines = out.trim().split("\n");
    assert.equal(lines.length, 4, "the 4-line narrow format");
    assert.match(JSON.parse(lines[0]), /^[0-9a-f]{64}$/, "the FULL 64-hex ID ({{json .ID}} - .Id fails template eval)");
    const pid = JSON.parse(lines[1]);
    assert.ok(Number.isSafeInteger(pid) && pid > 0, "the numeric init pid");
    const labels = JSON.parse(lines[2]);
    assert.equal(labels["herdr-webui.session"], "hspike-inspect-fmt", "our label round-trips");
    assert.equal(typeof labels["io.buildah.version"], "string", "the EXTRA buildah label is present: the real shape");
    const mounts = JSON.parse(lines[3]);
    assert.ok(Array.isArray(mounts), "the mounts array");
    // the runtime maps Source/Destination - the row proves the keys are capitalised
    for (const m of mounts) {
      assert.equal(typeof m.Source, "string", "the capitalised Source key");
      assert.equal(typeof m.Destination, "string", "the capitalised Destination key");
    }
  } finally {
    execFileSync(PODMAN, ["rm", "-f", name], { encoding: "utf8" });
  }
});

// =====================================================================================================================
// [lc35] T20: the REAL-OS rows. Everything below runs against the real podman and the real systemd user manager (the
// fakes of `npm test` cannot prove these): throwaway containers/units named hspike-* / herdr-webui-hspike-*, temp dirs,
// FAKE values only, never a real session. Each row SKIPS with one line when podman/the image/systemd is missing.
// =====================================================================================================================
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer as netServer, connect as netConnect, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { containerOwns, resolveInit, type InitInfo, type InspectInfo } from "../../src/server/containerproc.ts";
import { containerPaneSize, isPtyMajorDefault } from "../../src/server/containerproc.ts";
import { pinSocket } from "../../src/server/containerreach.ts";
import { mkUnitActive, realClose, realOpenPty, realProcFs } from "../../src/server/containerseams.ts";
import { createNetUnits } from "../../src/server/netunit.ts";
import { sttyOnFd } from "../../src/server/ptysize.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const UID = process.getuid!();
const GID = process.getgid!();
const INSTANCE = "0a0b0c0d";
const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const rnd = (): string => Math.random().toString(16).slice(2, 8);
const run = (bin: string, args: string[]) => spawnSync(bin, args, { encoding: "utf8" });
const systemdOk = (): boolean => run("systemctl", ["--user", "show", "-p", "Version", "--value"]).status === 0;
const absBin = (n: string): string => { for (const d of ["/usr/bin", "/bin", "/usr/local/bin"]) if (existsSync(join(d, n))) return join(d, n); throw new Error(`${n} not found`); };

/** A throwaway container started like the product's template (hardening, keep-id, labels, the session dir mount) with a pty: socat listens on herdr.sock, `sleep` holds the tty. */
interface Ctr { name: string; session: string; sessDir: string; init: InitInfo; info: InspectInfo; sleepPid: number; cleanup(): void }
async function startCtr(): Promise<Ctr> {
  const h = rnd();
  const name = `hspike-int-${h}`;
  const session = `hspike-int-${h}`;
  const sessDir = tmpDir("hspike-intsess-");
  chmodSync(sessDir, 0o700);
  const cleanup = (): void => { spawnSync(PODMAN, ["rm", "-f", "-t", "1", name]); rmSync(sessDir, { recursive: true, force: true }); };
  const r = spawnSync(PODMAN, [
    "run", "-d", "-t", "--rm", "--pull=never", "--init", "--name", name,
    "--label", `herdr-webui.session=${session}`, "--label", `herdr-webui.instance=${INSTANCE}`,
    "--userns=keep-id", "--user", `${UID}:${GID}`, "--network", "none", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev",
    "--mount", `type=bind,src=${sessDir},dst=/cfg/herdr/sessions/${session}`,
    IMAGE, "bash", "-c", `socat UNIX-LISTEN:/cfg/herdr/sessions/${session}/herdr.sock,fork /dev/null & exec sleep 600`,
  ], { encoding: "utf8" });
  if (r.status !== 0) { cleanup(); throw new Error(`podman run failed: ${r.stderr.slice(0, 300)}`); }
  try {
    for (let i = 0; i < 100 && !existsSync(join(sessDir, "herdr.sock")); i++) await sleepMs(100);
    const raw = spawnSync(PODMAN, ["inspect", "--format", INSPECT_FMT, name], { encoding: "utf8" }).stdout.trim().split("\n");
    const mounts = (JSON.parse(raw[3]!) as { Source: string; Destination: string }[]).map((m) => ({ source: m.Source, destination: m.Destination }));
    const info: InspectInfo = { id: JSON.parse(raw[0]!), pid: JSON.parse(raw[1]!), labels: JSON.parse(raw[2]!), mounts };
    const init = await resolveInit(info, { name: session, instance: INSTANCE, sessionDirSource: sessDir }, realProcFs());
    assert.ok(init, "resolveInit must accept the real inspect output of a container started like the template");
    // the container pid of `sleep` (it holds the pty on fd 0)
    const top = spawnSync(PODMAN, ["top", name, "pid", "comm"], { encoding: "utf8" }).stdout.split("\n").map((l) => l.trim().split(/\s+/));
    const row = top.find((c) => c[1] === "sleep");
    assert.ok(row, `no sleep process in podman top: ${JSON.stringify(top)}`);
    return { name, session, sessDir, init: init!, info, sleepPid: Number(row![0]), cleanup };
  } catch (e) { cleanup(); throw e; }
}

test("REAL podman: resolveInit accepts the real inspect shape, the init scope ends in libpod-<id>.scope, and a WRONG instance / session label / mount source / id is refused", { timeout: 120_000 }, async (t) => {
  if (!preconditions()) return skipOrFail(t, `podman or ${IMAGE} is missing: run from a build copy`);
  const c = await startCtr();
  try {
    assert.match(c.init.scope, new RegExp(`/libpod-${c.info.id}\\.scope$`), "the 0:: cgroup path of the init ends in libpod-<id>.scope (no /container suffix)");
    assert.equal(c.init.pid, c.info.pid);
    const fs = realProcFs();
    const ok = { name: c.session, instance: INSTANCE, sessionDirSource: c.sessDir };
    assert.equal(await resolveInit(c.info, { ...ok, instance: "deadbeef" }, fs), undefined, "a wrong instance label (the live service's container) is refused");
    assert.equal(await resolveInit(c.info, { ...ok, name: "other-session" }, fs), undefined, "a wrong session label");
    assert.equal(await resolveInit(c.info, { ...ok, sessionDirSource: `${c.sessDir}x` }, fs), undefined, "a wrong mount source");
    assert.equal(await resolveInit({ ...c.info, id: "0".repeat(64) }, ok, fs), undefined, "a reused pid / another container's scope: the inspected id must be the scope's id");
  } finally { c.cleanup(); }
});

test("REAL podman: containerOwns is true for the socket the container binds (the IN-CONTAINER path) and false for another path or the HOST path", { timeout: 120_000 }, async (t) => {
  if (!preconditions()) return skipOrFail(t, `podman or ${IMAGE} is missing: run from a build copy`);
  const c = await startCtr();
  try {
    const fs = realProcFs();
    assert.equal(await containerOwns(`/cfg/herdr/sessions/${c.session}/herdr.sock`, c.init, fs), true, "the bound socket is owned");
    assert.equal(await containerOwns(`/cfg/herdr/sessions/${c.session}/other.sock`, c.init, fs), false, "a path it does not bind");
    assert.equal(await containerOwns(join(c.sessDir, "herdr.sock"), c.init, fs), false, "the HOST path never appears in the container's table");
  } finally { c.cleanup(); }
});

test("REAL podman: containerPaneSize equals the container's own `stty size` (host pid via the scope's NSpid map)", { timeout: 120_000 }, async (t) => {
  if (!preconditions()) return skipOrFail(t, `podman or ${IMAGE} is missing: run from a build copy`);
  const c = await startCtr();
  try {
    const set = spawnSync(PODMAN, ["exec", c.name, "bash", "-c", `stty rows 31 cols 97 < /proc/${c.sleepPid}/fd/0`], { encoding: "utf8" });
    assert.equal(set.status, 0, set.stderr);
    const own = spawnSync(PODMAN, ["exec", c.name, "bash", "-c", `stty size < /proc/${c.sleepPid}/fd/0`], { encoding: "utf8" }).stdout.trim();
    assert.equal(own, "31 97", "the container's own view");
    const size = await containerPaneSize(c.session, "w1:p1", {
      init: c.init, fs: realProcFs(), processInfo: async () => [c.sleepPid],
      openPty: realOpenPty, stty: sttyOnFd, close: realClose, isPtyMajor: isPtyMajorDefault,
    });
    assert.deepEqual(size, { rows: 31, cols: 97 }, "the host-side lookup equals the container's own size");
    // a pid that is not in the container's scope is never resolved (a HOST process with the same number must not be consulted)
    const other = await containerPaneSize(c.session, "w1:p1", { init: c.init, fs: realProcFs(), processInfo: async () => [999_999], openPty: realOpenPty, stty: sttyOnFd, close: realClose, isPtyMajor: isPtyMajorDefault });
    assert.equal(other, undefined);
  } finally { c.cleanup(); }
});

test("REAL kernel (the G1 proof): a container-planted ABSOLUTE symlink named herdr.sock is refused by the pin and a decoy HOST socket gets ZERO connections; a naive path connect WOULD have reached it", { timeout: 120_000 }, async (t) => {
  if (!preconditions()) return skipOrFail(t, `podman or ${IMAGE} is missing: run from a build copy`);
  const c = await startCtr();
  const decoyDir = tmpDir("hspike-decoy-");
  const decoy = join(decoyDir, "decoy.sock");
  let hits = 0;
  const server: Server = netServer((s) => { hits++; s.destroy(); });
  try {
    await new Promise<void>((res) => server.listen(decoy, res));
    const host = join(c.sessDir, "herdr.sock");
    const before = pinSocket(host);
    assert.ok(before, "the real socket pins");
    before!.release();
    const plant = spawnSync(PODMAN, ["exec", c.name, "bash", "-c", `cd /cfg/herdr/sessions/${c.session} && mv herdr.sock real.sock && ln -s ${decoy} herdr.sock`], { encoding: "utf8" });
    assert.equal(plant.status, 0, plant.stderr);
    assert.ok(lstatSync(host).isSymbolicLink(), "the container really replaced the entry with a symlink");
    assert.equal(pinSocket(host), undefined, "the pin refuses the symlink (race-free: O_PATH|O_NOFOLLOW + fstat)");
    await sleepMs(300);
    assert.equal(hits, 0, "the decoy host socket received NO connection from the pin path");
    // the control: a plain connect through the path follows the planted link (this is the escape the pin exists for)
    await new Promise<void>((res) => { const s = netConnect(host); s.on("connect", () => s.destroy()); s.on("error", () => res()); s.on("close", () => res()); });
    await sleepMs(300);
    assert.ok(hits >= 1, "a naive connect reaches the decoy: the escape is real, the pin is what stops it");
  } finally { server.close(); rmSync(decoyDir, { recursive: true, force: true }); c.cleanup(); }
});

// ---- the real systemd user manager ---------------------------------------------------------------------------------

test("REAL systemd: the activeState semantics the runtime relies on (mkUnitActive): running = live, stopped / never existed / failed = not live; the exact is-active strings and exit codes", { timeout: 60_000 }, async (t) => {
  if (!systemdOk()) return skipOrFail(t, "no systemd --user manager");
  const id = rnd();
  const live = `hspike-int-live-${id}.service`;
  const failed = `hspike-int-fail-${id}.service`;
  const active = mkUnitActive({ systemctlBin: absBin("systemctl"), env: process.env });
  try {
    assert.equal(run("systemd-run", ["--user", "--collect", "--quiet", `--unit=${live}`, "sleep", "600"]).status, 0);
    assert.equal(await active(live), true, "a running unit is live");
    const ia = run("systemctl", ["--user", "is-active", live]);
    assert.deepEqual([ia.stdout.trim(), ia.status], ["active", 0]);
    run("systemctl", ["--user", "stop", live]);
    assert.equal(await active(live), false, "a stopped (collected) unit is not live");
    const gone = run("systemctl", ["--user", "is-active", live]);
    assert.deepEqual([gone.stdout.trim(), gone.status], ["inactive", 4], "a collected / never-existed unit: inactive, exit 4");
    assert.equal(await active(`hspike-int-never-${id}.service`), false, "a never-existed unit is not live");
    assert.equal(run("systemd-run", ["--user", "--quiet", `--unit=${failed}`, "false"]).status, 0);
    await sleepMs(500);
    const fa = run("systemctl", ["--user", "is-active", failed]);
    assert.deepEqual([fa.stdout.trim(), fa.status], ["failed", 3], "a failed unit: failed, exit 3");
    assert.equal(await active(failed), false, "a failed unit is not live");
  } finally { run("systemctl", ["--user", "stop", live, failed]); run("systemctl", ["--user", "reset-failed", failed]); }
});

// A crashed run may have left its base under the real home (the ONE row that needs it, below): sweep only that exact prefix.
before(() => {
  const cache = join(homedir(), ".cache");
  try { for (const e of readdirSync(cache)) if (e.startsWith("hspike-int-")) rmSync(join(cache, e), { recursive: true, force: true }); } catch { /* no ~/.cache */ }
});

/**
 * The net-unit rows need the proxy SCRIPT outside /tmp (the unit has PrivateTmp=yes). Default base: /dev/shm (or the OS temp dir), nothing in the real home.
 * `underHome`: `$HOME/.cache/hspike-int-<hex>`, production's case (ProtectHome=read-only + ReadWritePaths=<proxy dir>): ONE row only, always removed in its `finally` (cleanup) and swept at the start of the file.
 */
function netRig(underHome = false) {
  const parent = underHome ? join(homedir(), ".cache") : existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
  if (underHome) mkdirSync(parent, { recursive: true });
  const base = mkdtempSync(join(parent, "hspike-int-"));
  chmodSync(base, 0o700);
  cpSync(join(REPO, "src"), join(base, "copy", "src"), { recursive: true });
  cpSync(join(REPO, "package.json"), join(base, "copy", "package.json"));
  const name = `hspike-int-${rnd()}`;
  const ctr = `herdr-webui-${name}-aaaaaaaa.service`;
  const nu = createNetUnits({
    systemdRunBin: absBin("systemd-run"), systemctlBin: absBin("systemctl"), nodeBin: process.execPath, script: join(base, "copy", "src", "server", "netproxy.ts"),
    allow: [{ host: "hspike-priv.localhost", ports: [443], allowPrivate: false, proto: "tls" }, { host: "hspike-up.localhost", ports: [18443], allowPrivate: true, proto: "tls" }],
    instance: INSTANCE, proxyDir: (n) => join(base, "net", n), dataDir: base, env: process.env,
    run: async (bin, args) => { const r = spawnSync(bin, args, { encoding: "utf8" }); return { code: r.status ?? 1, stdout: r.stdout }; },
  });
  const unitOf = (): string => run("systemctl", ["--user", "list-units", "--all", "--no-legend", `herdr-webui-${name}-*-net.service`]).stdout.trim().split(/\s+/)[0] ?? "";
  const cleanup = (): void => {
    const net = unitOf();
    run("systemctl", ["--user", "stop", ...(net ? [net] : []), ctr]);
    run("systemctl", ["--user", "reset-failed"]);
    rmSync(base, { recursive: true, force: true });
  };
  return { base, name, ctr, nu, unitOf, cleanup };
}

/** CONNECT through the proxy's unix socket; resolves with the status line. */
const connectVia = (sock: string, target: string): Promise<string> => new Promise((res) => {
  const s = netConnect(sock); let buf = "";
  s.setEncoding("utf8");
  s.on("connect", () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  s.on("data", (d) => { buf += d; if (buf.includes("\r\n")) { res(buf.split("\r\n")[0]!); s.destroy(); } });
  s.on("close", () => res(buf.split("\r\n")[0] || "(closed)"));
  s.on("error", (e) => res(`error ${(e as NodeJS.ErrnoException).code}`));
  setTimeout(() => { res("(timeout)"); s.destroy(); }, 4000);
});
const journalOf = (unit: string): string[] => run("journalctl", ["--user", "-u", unit, "--no-pager", "-o", "cat"]).stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => l);

test("REAL systemd: the net unit started through createNetUnits (container unit FIRST) binds p.sock 0600 in a 0700 dir under $HOME and answers a CONNECT with a REAL reason (host / addr), never resolve or own; restarts after kill -9; follows the container unit down", { timeout: 120_000 }, async (t) => {
  if (!systemdOk()) return skipOrFail(t, "no systemd --user manager");
  const r = netRig(true);
  try {
    assert.equal(run("systemd-run", ["--user", "--collect", "--quiet", `--unit=${r.ctr}`, "sleep", "600"]).status, 0);
    const started = await r.nu.start({ name: r.name, containerUnit: r.ctr, fp: "t20" });
    const sock = join(started.dir, "p.sock");
    assert.ok(started.dir.startsWith(`${homedir()}/`), "the proxy dir lies under the real $HOME: ProtectHome=read-only + ReadWritePaths=<proxy dir> works there (production's case)");
    assert.equal(lstatSync(sock).isSocket(), true);
    assert.equal((lstatSync(sock).mode & 0o777).toString(8), "600");
    assert.equal((statSync(started.dir).mode & 0o777).toString(8), "700");
    // a name that is NOT on the allowlist: the `host` line, with the session from HW_NET_SESSION
    assert.equal(await connectVia(sock, "not-allowed.example:443"), "HTTP/1.1 403 Forbidden");
    await sleepMs(1300); // the proxy logs one line per second per reason
    // an allowlisted name that resolves to a loopback address: the address filter must answer (addr), not a swallowed throw (resolve / own)
    assert.equal(await connectVia(sock, "hspike-priv.localhost:443"), "HTTP/1.1 403 Forbidden");
    await sleepMs(400);
    const lines = journalOf(r.unitOf()).map((l) => JSON.parse(l) as { ts: number; session: string; host: string; port: number; why: string });
    const host = lines.find((l) => l.host === "not-allowed.example");
    const priv = lines.find((l) => l.host === "hspike-priv.localhost");
    assert.ok(host && priv, `journal lines: ${JSON.stringify(lines)}`);
    assert.deepEqual(Object.keys(host!).sort(), ["host", "port", "session", "ts", "why"], "exactly {ts, session, host, port, why}");
    assert.equal(host!.session, r.name, "session = the HW_NET_SESSION value");
    assert.equal(host!.why, "host");
    assert.equal(priv!.why, "addr", "a loopback answer is refused by the address filter");
    for (const l of lines) assert.ok(!["resolve", "own"].includes(l.why), `the reason '${l.why}' is the AF_NETLINK / swallowed-throw failure mode of the sandbox`);
    const bad = run("journalctl", ["--user", "-u", r.unitOf(), "--no-pager", "-o", "cat"]).stdout;
    assert.ok(!/SIGSYS|status=31|Operation not permitted|Permission denied|Cannot find module/.test(bad), "no sandbox / seccomp trouble in the journal");
    // kill -9: Restart=on-failure brings it back, the container unit is untouched
    const unit = r.unitOf();
    const pid0 = Number(run("systemctl", ["--user", "show", unit, "-p", "MainPID", "--value"]).stdout.trim());
    process.kill(pid0, "SIGKILL");
    let pid1 = 0;
    for (let i = 0; i < 60 && (pid1 === 0 || pid1 === pid0); i++) { await sleepMs(100); pid1 = Number(run("systemctl", ["--user", "show", unit, "-p", "MainPID", "--value"]).stdout.trim()); }
    assert.ok(pid1 > 0 && pid1 !== pid0, "restarted with a new pid");
    await sleepMs(500);
    assert.equal(await connectVia(sock, "not-allowed.example:443"), "HTTP/1.1 403 Forbidden", "the restarted proxy answers on the same socket path");
    assert.equal(run("systemctl", ["--user", "is-active", r.ctr]).stdout.trim(), "active", "the container unit survived");
    // the container unit goes down: the net unit follows (BindsTo) and the socket is gone
    run("systemctl", ["--user", "stop", r.ctr]);
    for (let i = 0; i < 50 && run("systemctl", ["--user", "is-active", unit]).stdout.trim() === "active"; i++) await sleepMs(100);
    assert.equal(run("systemctl", ["--user", "is-active", unit]).stdout.trim(), "inactive", "BindsTo: the net unit stops with the container unit");
    await r.nu.stop(r.name);
    assert.equal(existsSync(started.dir), false, "stop() removes the proxy dir");
  } finally { r.cleanup(); }
});

test("REAL systemd: the net unit started BEFORE its container unit exists fails (BindsTo needs the unit to exist) and leaves no unit behind: begin must start the container unit first", { timeout: 60_000 }, async (t) => {
  if (!systemdOk()) return skipOrFail(t, "no systemd --user manager");
  const r = netRig();
  try {
    await assert.rejects(r.nu.start({ name: r.name, containerUnit: r.ctr, fp: "t20" }), /failed/);
    assert.equal(r.unitOf(), "", "no net unit is left loaded");
    assert.equal(run("systemctl", ["--user", "is-active", r.ctr]).stdout.trim(), "inactive", "the container unit was never created by the net start");
  } finally { r.cleanup(); }
});


// =====================================================================================================================
// [lc40] T9a: the TEAM rows. A real team container started like the product (real ensureAgentHome({team}), real containerMounts incl. row 13,
// real podmanRunArgv with the real entry.sh, the real exec argv + runExec) over the real image, the real package tree, the real herdr and a REAL
// deploy-team-setup.sh copy. Throwaway names hspike-t*, FAKE credentials, --network none, the container's own herdr session. SKIPS with one line when
// podman / the image / its label / the tree / herdr / the pi install are missing. TEST_BRIDGE_TREE = a prebuilt <dir> that contains node_modules
// (never written: it is mounted read-only); unset = built once with deploy/containers/bridge.sh (needs the network).
// =====================================================================================================================
import { appendFileSync, copyFileSync, lstatSync as lstatSyncT, readFileSync, writeFileSync } from "node:fs";
import { ensureAgentHome, realFsAssets } from "../../src/server/containerassets.ts";
import { containerMounts } from "../../src/server/containerpaths.ts";
import { realFsSeam } from "../../src/server/containerseams.ts";
import { ENV_CONSTANTS, podmanExecArgv, podmanRunArgv } from "../../src/server/podmanargv.ts";
import { runExec } from "../../src/server/teamexec.ts";
import { createTeamCapability, imageRevOk, ociRuntimeOk, TEAM_IMAGE_LABEL } from "../../src/server/containerteamcap.ts";
import { sameInode } from "../../src/server/containerruntime.ts";
import { checkTeamTrust } from "../../src/server/teamtrust.ts";
import type { ContainersConfig } from "../../src/server/containersconfig.ts";

const REAL_PI = join(homedir(), ".pi", "agent");
const HERDR = ((): string => { for (const d of [join(homedir(), ".local", "bin"), ...(process.env.PATH ?? "").split(":")]) { const f = join(d, "herdr"); if (existsSync(f)) return f; } return ""; })();
const ROLES4 = ["explorer", "backend", "tests", "reviewer"];
const TEAM_PERSONAS = ["explorer.md", "backend-developer.md", "test-engineer.md", "code-reviewer.md"];
const sh2 = (bin: string, args: string[], o: { timeout?: number } = {}) => spawnSync(bin, args, { encoding: "utf8", timeout: o.timeout ?? 60_000 });
const timeoutOf = (ms: number) => ({ timeout: ms });

/** Everything the team rows need on THIS host; "" = ok, else the one skip line. */
function teamProbe(): string {
  if (!preconditions()) return `podman or ${IMAGE} is missing: run from a build copy`;
  const lab = run(PODMAN, ["image", "inspect", "--format", `{{index .Labels "${TEAM_IMAGE_LABEL}"}}`, IMAGE]);
  if (lab.status !== 0 || !imageRevOk(lab.stdout)) return `${IMAGE} has no ${TEAM_IMAGE_LABEL} >= 2 (an old image): rebuild it with deploy/containers/build.sh`;
  if (!systemdOk()) return "no systemd --user manager";
  if (HERDR === "") return "no herdr binary";
  if (!existsSync(join(REAL_PI, "install", "current-version")) || !existsSync(join(REAL_PI, "bin", "pi")) || !existsSync(join(REAL_PI, "extensions", "quota-guard"))) return "no pi install to mount read-only";
  if (!existsSync(join(homedir(), ".local", "share", "pi-node", "current", "bin", "node"))) return "no pi-managed node to mount read-only";
  for (const f of TEAM_PERSONAS) if (!existsSync(join(REAL_PI, "agents", f))) return `no persona file ${f} under ${REAL_PI}/agents`;
  if (treeErr !== "") return treeErr;
  return "";
}

let treeDir = ""; // the dir that CONTAINS node_modules
let treeErr = "";
let treeBuilt = "";
before(() => {
  const given = process.env.TEST_BRIDGE_TREE;
  if (given !== undefined && given !== "") {
    treeDir = given;
  } else {
    // no prebuilt tree: build it once (network); a failure skips the team rows with one line
    treeBuilt = tmpDir("hspike-tree-");
    const r = spawnSync("bash", [join(REPO, "deploy", "containers", "bridge.sh"), "--data-dir", treeBuilt], { encoding: "utf8", timeout: 600_000 });
    treeDir = join(treeBuilt, "container-assets", "bridge");
    if (r.status !== 0) treeErr = `TEST_BRIDGE_TREE is unset and deploy/containers/bridge.sh failed (needs the network): ${r.stderr.trim().split("\n").at(-1)?.slice(0, 160)}`;
  }
  for (const pkg of ["pi-claude-bridge", "pi-intercom", "pi-ollama-cloud", "tsx"]) {
    if (treeErr === "" && !existsSync(join(treeDir, "node_modules", pkg, "package.json"))) treeErr = `the package tree ${treeDir} lacks ${pkg}`;
  }
  if (treeErr === "" && !existsSync(join(treeDir, "node_modules", "@esbuild", "linux-x64", "bin", "esbuild"))) treeErr = `the package tree ${treeDir} lacks @esbuild/linux-x64`;
});

/** A REAL scripts/deploy-team-setup.sh run: the script + team-setup/ are copied into a throwaway git repo (a build copy has no .git) and deployed into a fresh dir. */
function deployCopy(): { dest: string; redeploy(): void; cleanup(): void } {
  const root = mkdtempSync(join("/tmp", "hspike-dep-"));
  chmodSync(root, 0o700);
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(REPO, "scripts", "deploy-team-setup.sh"), join(root, "scripts", "deploy-team-setup.sh"));
  chmodSync(join(root, "scripts", "deploy-team-setup.sh"), 0o755);
  cpSync(join(REPO, "team-setup"), join(root, "team-setup"), { recursive: true });
  for (const c of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"]]) assert.equal(run("git", ["-C", root, ...c]).status, 0);
  const dest = join(root, "deployed");
  const dep = (): void => { const r = run("bash", [join(root, "scripts", "deploy-team-setup.sh"), dest]); assert.equal(r.status, 0, r.stderr); };
  dep();
  return { dest, redeploy: dep, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

interface Rig {
  name: string; id: string; proj: string; base: string; dataDir: string; teamDir: string; hex: string;
  px(args: string[], o?: { timeout?: number }): ReturnType<typeof sh2>; // podman exec as the app does (--user uid:gid, the container's own env)
  hx(args: string[]): ReturnType<typeof sh2>; // the container's herdr
  envFile: string; cleanup(): void;
}
const rigs: Rig[] = [];
const nameOf = (): string => `hspike-t${rnd()}`; // SHORT: the rig paths stay far below the sun_path limit

async function startRig(teamDir: string): Promise<Rig> {
  const name = nameOf();
  const hex = rnd().padEnd(8, "0").slice(0, 8);
  const base = mkdtempSync(join("/tmp", "hspike-ti-"));
  chmodSync(base, 0o700);
  const dataDir = join(base, "d");
  mkdirSync(dataDir, { mode: 0o700 });
  const mk = (...p: string[]): string => { const d = join(base, ...p); mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
  const pi = mk("pi");
  for (const e of ["extensions", "bin", "agents"]) mkdirSync(join(pi, e), { recursive: true });
  chmodSync(join(pi, "agents"), 0o700); // the app refuses a group/world-writable persona dir (secrev final m1); a umask-002 host would create it 0775
  for (const e of ["quota-guard", "usage-export"]) cpSync(join(REAL_PI, "extensions", e), join(pi, "extensions", e), { recursive: true });
  copyFileSync(join(REAL_PI, "extensions", "herdr-agent-state.ts"), join(pi, "extensions", "herdr-agent-state.ts"));
  for (const b of ["pi", "fd", "rg"]) if (existsSync(join(REAL_PI, "bin", b))) { copyFileSync(join(REAL_PI, "bin", b), join(pi, "bin", b)); chmodSync(join(pi, "bin", b), 0o755); }
  for (const f of TEAM_PERSONAS) copyFileSync(join(REAL_PI, "agents", f), join(pi, "agents", f));
  writeFileSync(join(pi, "auth.json"), JSON.stringify({ "ollama-cloud": { type: "api_key", key: "fake-ollama-0000" } }), { mode: 0o600 });
  const tok = join(mk("tok"), "claude-token");
  writeFileSync(tok, "fake-claude-token-0000\n", { mode: 0o600 });
  const keyDir = mk("keys"); const agent = mk("agent"); const proxy = mk("net"); const usage = mk("usage");
  const proj = mk("proj");
  for (const c of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]]) assert.equal(run("git", ["-C", proj, ...c]).status, 0);
  const creds: ContainersConfig["credentials"] = { piAgentFrom: pi, piInstallDir: join(REAL_PI, "install"), nodeDir: join(homedir(), ".local", "share", "pi-node"), bridgeDir: treeDir, claudeTokenFile: tok, keyDir };
  const home = await ensureAgentHome({ name, dataDir, creds, team: true, extensions: ["quota-guard", "usage-export", "herdr-agent-state.ts"] }, realFsAssets());
  assert.ok(home.ok, "ensureAgentHome({team:true}) must succeed over the fixtures");
  const sessionDir = join(dataDir, "container-sessions", name, "cfg", "herdr", "sessions", name);
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(sessionDir, ".hw-container"), "", { mode: 0o600 });
  const m = await containerMounts({
    name, dir: proj, dataDir, agentHome: home.home, herdrBin: HERDR, piInstallDir: creds.piInstallDir, nodeDir: creds.nodeDir, bridgeDir: treeDir,
    usageCacheDir: usage, signingAgentDir: agent, proxyDir: proxy, home: homedir(), keyDir, claudeTokenFile: tok, piAgentFrom: pi, teamDir,
  }, realFsSeam());
  assert.ok(m.ok, "containerMounts must accept the fixtures (incl. row 13)");
  const unit = `herdr-webui-${name}-${hex}.service`;
  const spec = podmanRunArgv({ podmanBin: "/usr/bin/podman", name, unit, uid: UID, gid: GID, instance: INSTANCE, image: IMAGE, limits: { memory: "4g", cpus: 2, pids: 2048 }, mounts: m.mounts, envFile: home.envFile });
  const cname = unit.replace(/\.service$/, "");
  const cleanup = (): void => {
    spawnSync(PODMAN, ["rm", "-f", "-t", "1", cname]);
    if (spawnSync("rm", ["-rf", base]).status !== 0 || existsSync(base)) spawnSync(PODMAN, ["unshare", "rm", "-rf", base]);
    rmSync(base, { recursive: true, force: true });
  };
  const r = spawnSync(PODMAN, ["run", "-d", ...spec.argv.slice(1)], { encoding: "utf8" }); // the template as built, plus -d (the product runs it in a unit instead)
  if (r.status !== 0) { cleanup(); throw new Error(`podman run failed: ${r.stderr.slice(0, 300)}`); }
  const id = r.stdout.trim();
  assert.match(id, /^[0-9a-f]{64}$/);
  const rig: Rig = {
    name, id, proj, base, dataDir, teamDir, hex, envFile: home.envFile, cleanup,
    px: (args, o) => sh2(PODMAN, ["exec", "--user", `${UID}:${GID}`, id, ...args], o),
    hx: (args) => sh2(PODMAN, ["exec", "--user", `${UID}:${GID}`, id, "/usr/local/bin/herdr", "--session", name, ...args], timeoutOf(120_000)),
  };
  rigs.push(rig);
  for (let i = 0; i < 80 && rig.hx(["workspace", "list"]).status !== 0; i++) await sleepMs(250);
  assert.equal(rig.hx(["workspace", "list"]).status, 0, "the container's herdr server (real entry.sh) came up");
  return rig;
}

after(() => {
  for (const r of rigs) r.cleanup();
  real?.dep.cleanup();
  spawnSync(PODMAN, ["rmi", "localhost/hspike-nolabel"]);
  if (treeBuilt !== "") rmSync(treeBuilt, { recursive: true, force: true });
});

/** A `deployed`-shape team dir whose `up` is a stub: sleeps `$PWD/.hw-stub-mode` seconds (default 5) as a CHILD (not exec'd: the inner timeout must kill the group). */
function stubTeamDir(): string {
  const d = mkdtempSync(join("/tmp", "hspike-stub-"));
  chmodSync(d, 0o755);
  mkdirSync(join(d, "lib")); mkdirSync(join(d, "templates")); mkdirSync(join(d, "personas"));
  for (const sub of ["lib", "templates", "personas"]) chmodSync(join(d, sub), 0o755);
  writeFileSync(join(d, "lib", "herdr-team-lib.sh"), "# stub\n", { mode: 0o644 });
  writeFileSync(join(d, "specialists.json"), '{"v":1,"specialists":[]}\n', { mode: 0o644 });
  writeFileSync(join(d, "personas", "frontend-developer.md"), "# stub\n", { mode: 0o644 });
  writeFileSync(join(d, "DEPLOYED_FROM"), "from stub\n", { mode: 0o644 });
  const body = `#!/usr/bin/env bash
case "$1" in
  up) n="$(cat "$PWD/.hw-stub-mode" 2>/dev/null || echo 5)"; sleep "$n"; exit 0 ;;
  *) exit 2 ;;
esac
`;
  for (const f of ["herdr-team-full.sh", "herdr-team-small.sh"]) { writeFileSync(join(d, f), body, { mode: 0o755 }); chmodSync(join(d, f), 0o755); }
  return d;
}
/** `pi-intercom list --json` run INSIDE the container (the CLI of the mounted tree; it reaches the container-local broker): the registered names. */
const intercomNames = (rig: Rig): string[] => {
  const l = rig.px(["node", "/opt/hw/bridge/node_modules/pi-intercom/cli.mjs", "list", "--json"], timeoutOf(30_000));
  if (l.status !== 0) return [];
  try { return (JSON.parse(l.stdout) as { sessions?: Array<{ name?: string }> }).sessions?.map((x) => x.name ?? "") ?? []; } catch { return []; }
};
const keysOf = (envOut: string): string[] => envOut.split("\n").filter(Boolean).map((l) => l.split("=")[0]!).sort();

let real: { rig: Rig; dep: ReturnType<typeof deployCopy> } | undefined;
const realRig = async (t: { skip(m?: string): void }): Promise<Rig | undefined> => {
  const why = teamProbe();
  if (why !== "") { skipOrFail(t, why); return undefined; }
  if (real === undefined) { const dep = deployCopy(); real = { dep, rig: await startRig(dep.dest) }; }
  return real.rig;
};

test("REAL team container row 1: `podman exec` inherits the container env (proxy vars, SSH_AUTH_SOCK, the env-file token) and NO key outside ENV_CONSTANTS + env file + image ENV (names only)", { timeout: 240_000 }, async (t) => {
  const rig = await realRig(t); if (!rig) return;
  const actual = keysOf(rig.px(["/usr/bin/env"]).stdout);
  const consts = ENV_CONSTANTS.map((e) => e.split("=")[0]!);
  const fileKeys = keysOf(readFileSync(rig.envFile, "utf8"));
  const imageEnv = (JSON.parse(run(PODMAN, ["image", "inspect", "--format", "{{json .Config.Env}}", IMAGE]).stdout) as string[]).map((e) => e.split("=")[0]!);
  const allowed = new Set([...consts, ...fileKeys, ...imageEnv, "container"]); // `container=podman` is podman's own marker
  const extra = actual.filter((k) => !allowed.has(k));
  assert.deepEqual(extra, [], `keys outside the allowlist: ${extra.join(",")}`);
  for (const k of [...consts, ...fileKeys]) assert.ok(actual.includes(k), `the exec env lacks ${k}`);
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "SSH_AUTH_SOCK", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.ok(actual.includes(k), `${k} must be inherited`);
  assert.ok(!actual.some((k) => k.startsWith("HERDR_")), "no HERDR_* variable leaks in");
});

test("REAL team container row 2: with the real team agent home `pi --list-models` lists claude-bridge/ and ollama-cloud/ models; the intercom broker starts from the tree and lists the lead", { timeout: 300_000 }, async (t) => {
  const rig = await realRig(t); if (!rig) return;
  const settings = JSON.parse(rig.px(["/bin/cat", "/home/agent/.pi/agent/settings.json"]).stdout) as { packages: string[] };
  assert.deepEqual(settings.packages.map((p) => p.replace("/opt/hw/bridge/node_modules/", "")), ["pi-claude-bridge", "pi-ollama-cloud", "pi-intercom"], "the team profile: bridge, ollama, intercom LAST");
  const models = rig.px(["pi", "--list-models"], timeoutOf(120_000));
  assert.equal(models.status, 0, models.stderr);
  assert.match(models.stdout, /^claude-bridge\s/m, "claude-bridge models are listed");
  assert.match(models.stdout, /^ollama-cloud\s/m, "ollama-cloud models are listed (the provider package is loaded)");
  // the lead pi, as the lifecycle starts it; the broker is started by the intercom package from the mounted tree
  const ws = JSON.parse(rig.hx(["workspace", "create", "--cwd", rig.proj, "--label", rig.name, "--no-focus"]).stdout) as { result: { root_pane: { pane_id: string } } };
  const lead = rig.hx(["agent", "start", "lead", "--kind", "pi", "--pane", ws.result.root_pane.pane_id, "--timeout", "90000", "--", "--name", `${rig.name}.lead`, "--model", "claude-bridge/claude-sonnet-5-5"]);
  assert.equal(lead.status, 0, lead.stderr);
  let names: string[] = [];
  for (let i = 0; i < 60; i++) {
    names = intercomNames(rig);
    if (names.includes(`${rig.name}.lead`)) break;
    await sleepMs(1000);
  }
  assert.ok(names.includes(`${rig.name}.lead`), `pi-intercom list (in the container) must show the lead; saw ${JSON.stringify(names)}`);
});

test("REAL team container row 3a: a 4-role team through the REAL exec argv + runExec + team-run.sh + the REAL deploy copy ends exit 0, 4 workers in `herdr pane list`, lead + 4 on the intercom broker", { timeout: 400_000 }, async (t) => {
  const rig = await realRig(t); if (!rig) return;
  const argv = podmanExecArgv({ uid: UID, gid: GID, id: rig.id, session: rig.name, roles: ROLES4, deadlineS: 200, dir: rig.proj });
  const res = await runExec({ bin: "/usr/bin/podman", env: process.env, argv, deadlineMs: 206_000 }).result;
  assert.equal(res.code, 0, `team up exit code (stderr is ignored by design; panes: ${rig.hx(["pane", "list"]).stdout.slice(0, 400)})`);
  assert.equal(res.timedOut, false);
  const panes = (JSON.parse(rig.hx(["pane", "list"]).stdout) as { result: { panes: Array<{ agent?: string; agent_status?: string }> } }).result.panes;
  const agents = panes.filter((p) => (p.agent ?? "") !== "");
  assert.ok(agents.length >= 5, `lead + 4 workers must show as agents: ${JSON.stringify(panes).slice(0, 600)}`);
  const state = join(rig.proj, ".herdr-team", "state.json");
  assert.ok(existsSync(state), "the script wrote .herdr-team/state.json into the project");
  assert.equal(statSync(state).uid, UID, "the files the container writes are owned by the host user (keep-id)");
  let names: string[] = [];
  for (let i = 0; i < 90; i++) {
    names = intercomNames(rig);
    if (ROLES4.every((r) => names.some((n) => n === `${rig.name}.${r}`)) && names.includes(`${rig.name}.lead`)) break;
    await sleepMs(1000);
  }
  for (const r of [...ROLES4, "lead"]) assert.ok(names.includes(`${rig.name}.${r}`), `intercom lists ${rig.name}.${r}; saw ${JSON.stringify(names)}`);
});

test("REAL team container row 3b: the `podman exec` client does not return before `up` ends (stub up sleeps 5 s: elapsed >= 5 s, exit 0)", { timeout: 240_000 }, async (t) => {
  const why = teamProbe(); if (why !== "") return skipOrFail(t, why);
  const stub = stubTeamDir();
  try {
    const rig = await startRig(stub);
    const argv = podmanExecArgv({ uid: UID, gid: GID, id: rig.id, session: rig.name, roles: ROLES4, deadlineS: 60, dir: rig.proj });
    const t0 = Date.now();
    const res = await runExec({ bin: "/usr/bin/podman", env: process.env, argv, deadlineMs: 65_000 }).result;
    const dt = Date.now() - t0;
    assert.equal(res.code, 0);
    assert.ok(dt >= 5000, `the client returned after ${dt} ms: it must wait for up (>= 5 s)`);
    assert.ok(dt < 15_000, `and not much longer (${dt} ms)`);
  } finally { rmSync(stub, { recursive: true, force: true }); }
});

test("REAL team container row 4: a stub `up` sleeping 60 s with deadline-s 2 -> exec exit 124 within 6 s, timedOut, and no sleep/timeout process is left in the container", { timeout: 240_000 }, async (t) => {
  const why = teamProbe(); if (why !== "") return skipOrFail(t, why);
  const stub = stubTeamDir();
  try {
    const rig = await startRig(stub);
    writeFileSync(join(rig.proj, ".hw-stub-mode"), "60\n");
    const argv = podmanExecArgv({ uid: UID, gid: GID, id: rig.id, session: rig.name, roles: ROLES4, deadlineS: 2, dir: rig.proj });
    const t0 = Date.now();
    const res = await runExec({ bin: "/usr/bin/podman", env: process.env, argv, deadlineMs: 7000 }).result;
    const dt = Date.now() - t0;
    assert.equal(res.code, 124, `exit code ${res.code} signal ${res.signal}`);
    assert.equal(res.timedOut, true);
    assert.ok(dt < 6000, `124 came after ${dt} ms (deadline 2 s + client start)`);
    await sleepMs(1500);
    const top = run(PODMAN, ["top", rig.id, "pid", "args"]).stdout;
    assert.ok(!/sleep 60|timeout -s TERM|team-run\.sh|herdr-team-full\.sh/.test(top), `stragglers in podman top:\n${top}`);
  } finally { rmSync(stub, { recursive: true, force: true }); }
});

test("REAL team container row 5: a stale install is refused by the REAL createTeamCapability + real podman: no label -> image, tree without pi-intercom -> image, deploy dir with an extra file -> root; the host's real OCI runtime passes ociRuntimeOk; the good case passes", { timeout: 240_000 }, async (t) => {
  const why = teamProbe(); if (why !== "") return skipOrFail(t, why);
  const dep = deployCopy();
  const audit: Array<{ ev: string; f: Record<string, string | number> }> = [];
  const mkCap = (image: string, bridgeDir: string, teamDir: string | undefined) => createTeamCapability(
    { image, credentials: { bridgeDir } } as unknown as ContainersConfig, teamDir, {
      exec: async (args) => { const r = spawnSync(PODMAN, [...args], { encoding: "utf8", timeout: 10_000 }); return { code: r.status ?? 1, stdout: r.stdout }; },
      exists: async (p) => existsSync(p),
      stat: async (p) => { try { const s = lstatSyncT(p); return { uid: s.uid, mode: s.mode, isFile: s.isFile() }; } catch { return undefined; } },
      readdir: async (p) => readdirSync(p),
      trust: async () => (await checkTeamTrust({ dir: teamDir!, pathDirs: [], uid: UID })).ok,
      now: () => Date.now(),
      audit: { log: (ev, f) => { audit.push({ ev, f }); } },
    });
  const tmpTree = mkdtempSync(join("/tmp", "hspike-tree2-"));
  try {
    const info = JSON.parse(run(PODMAN, ["info", "--format", "json"]).stdout);
    assert.equal(ociRuntimeOk(info), true, `this host's OCI runtime (${JSON.stringify(info.host.ociRuntime.version.split("\n")[0])}) passes the minimum`);
    assert.deepEqual(await mkCap(IMAGE, treeDir, dep.dest).check(), { ok: true }, "the good install passes");
    // an image without the label
    assert.equal(run(PODMAN, ["tag", "docker.io/library/debian:13-slim", "localhost/hspike-nolabel"]).status, 0, "tag the base image as a label-less image");
    assert.deepEqual(await mkCap("localhost/hspike-nolabel", treeDir, dep.dest).check(), { ok: false, why: "image" }, "a label-less image");
    // a tree without pi-intercom
    for (const p of ["pi-ollama-cloud", "tsx", "pi-claude-bridge"]) { mkdirSync(join(tmpTree, "node_modules", p), { recursive: true }); writeFileSync(join(tmpTree, "node_modules", p, "package.json"), "{}"); }
    assert.deepEqual(await mkCap(IMAGE, tmpTree, dep.dest).check(), { ok: false, why: "image" }, "a tree without pi-intercom");
    // a deploy dir with an extra file
    writeFileSync(join(dep.dest, "extra.txt"), "x");
    assert.deepEqual(await mkCap(IMAGE, treeDir, dep.dest).check(), { ok: false, why: "root" }, "a deploy dir with an extra file");
    assert.deepEqual(audit.map((a) => `${a.ev}:${a.f.what}`), ["container_team_unavailable:image", "container_team_unavailable:tree", "container_team_unavailable:teamdir"], "change-only audit with the fixed words");
  } finally { dep.cleanup(); rmSync(tmpTree, { recursive: true, force: true }); spawnSync(PODMAN, ["rmi", "localhost/hspike-nolabel"]); }
});

test("REAL team container row 6: after a REAL deploy-team-setup.sh rename-swap into the mounted dir the in-container /opt/hw/team still equals the begin-time record (stale old inode, emptied dir) while the HOST path's dev:ino differs from it (sameInode for both: execTeam must compare BOTH)", { timeout: 240_000 }, async (t) => {
  const rig = await realRig(t); if (!rig) return;
  const dep = real!.dep;
  const rec = (() => { const s = statSync(dep.dest); return { dev: s.dev, ino: s.ino }; })(); // what begin records
  const inCtr = (): { dev: number; ino: number; isSymbolicLink(): boolean } => {
    const o = rig.px(["/usr/bin/stat", "-c", "%d %i", "/opt/hw/team"]).stdout.trim().split(" ").map(Number);
    return { dev: o[0]!, ino: o[1]!, isSymbolicLink: () => false };
  };
  assert.equal(sameInode(rec, lstatSyncT(dep.dest)), true, "before the swap the host path matches the record");
  assert.equal(sameInode(rec, inCtr()), true, "before the swap the in-container mount matches the record");
  assert.match(rig.px(["/bin/ls", "/opt/hw/team"]).stdout, /herdr-team-full\.sh/, "the container sees the deployed scripts");
  dep.redeploy(); // mv dest dest.old; mv tmp dest; rm -rf dest.old
  assert.equal(sameInode(rec, inCtr()), true, "the mount pins the OLD inode: the in-container compare alone PASSES (the hole the reviewer found)");
  assert.equal(rig.px(["/bin/ls", "-A", "/opt/hw/team"]).stdout.trim(), "", "...yet the container's /opt/hw/team is the deleted old dir: empty");
  assert.equal(sameInode(rec, lstatSyncT(dep.dest)), false, "the HOST path is a NEW inode: execTeam must refuse on this one");
});
