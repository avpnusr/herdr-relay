// [lc35] REAL-podman integration rows - OUTSIDE the npm test and e2e globs on purpose:
// nothing in `npm test` may call podman. The lead runs this file from a build copy
// (from a build copy of the checkout) in T20/T22; a missing podman or image SKIPS here.
// The rows exist so FIXTURE DRIFT cannot hide again: the exact INSPECT_FMT the runtime
// sends is run against a real throwaway container (named hspike-* per the spike rules,
// always removed in the finally).
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { INSPECT_FMT } from "../../src/server/containerruntime.ts";

const PODMAN = process.env.TEST_PODMAN_BIN ?? "podman";
const IMAGE = process.env.TEST_CONTAINER_IMAGE ?? "localhost/herdr-webui-agent";

const podmanOk = (args: string[]): boolean => spawnSync(PODMAN, args, { encoding: "utf8" }).status === 0;
const preconditions = (): boolean => podmanOk(["info", "--format", "{{.Host.Arch}}"]) && podmanOk(["image", "exists", IMAGE]);

test("REAL podman: the runtime's exact INSPECT_FMT parses - the 64-hex ID, the numeric pid, the labels object (with the buildah extra), the capitalised mounts array", { timeout: 120_000 }, (t) => {
  if (!preconditions()) return t.skip(`podman or ${IMAGE} is missing: run from a build copy`);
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
  const sessDir = mkdtempSync(join(tmpdir(), "hspike-intsess-"));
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
  if (!preconditions()) return t.skip(`podman or ${IMAGE} is missing: run from a build copy`);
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
  if (!preconditions()) return t.skip(`podman or ${IMAGE} is missing: run from a build copy`);
  const c = await startCtr();
  try {
    const fs = realProcFs();
    assert.equal(await containerOwns(`/cfg/herdr/sessions/${c.session}/herdr.sock`, c.init, fs), true, "the bound socket is owned");
    assert.equal(await containerOwns(`/cfg/herdr/sessions/${c.session}/other.sock`, c.init, fs), false, "a path it does not bind");
    assert.equal(await containerOwns(join(c.sessDir, "herdr.sock"), c.init, fs), false, "the HOST path never appears in the container's table");
  } finally { c.cleanup(); }
});

test("REAL podman: containerPaneSize equals the container's own `stty size` (host pid via the scope's NSpid map)", { timeout: 120_000 }, async (t) => {
  if (!preconditions()) return t.skip(`podman or ${IMAGE} is missing: run from a build copy`);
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
  if (!preconditions()) return t.skip(`podman or ${IMAGE} is missing: run from a build copy`);
  const c = await startCtr();
  const decoyDir = mkdtempSync(join(tmpdir(), "hspike-decoy-"));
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
  if (!systemdOk()) return t.skip("no systemd --user manager");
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
  if (!systemdOk()) return t.skip("no systemd --user manager");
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
  if (!systemdOk()) return t.skip("no systemd --user manager");
  const r = netRig();
  try {
    await assert.rejects(r.nu.start({ name: r.name, containerUnit: r.ctr, fp: "t20" }), /failed/);
    assert.equal(r.unitOf(), "", "no net unit is left loaded");
    assert.equal(run("systemctl", ["--user", "is-active", r.ctr]).stdout.trim(), "inactive", "the container unit was never created by the net start");
  } finally { r.cleanup(); }
});
