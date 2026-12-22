// E2E in UNIT MODE: the built app runs as a transient user SERVICE with the hardening of deploy/herdr-webui.service (NoNewPrivileges=yes, TasksMax=200,
// MemoryMax=1G, KillMode=control-group, Restart=on-failure, the unit's PATH shape), not as a plain child. The lifecycle's ownership proof (/proc/net/unix, the
// unit's cgroup, /proc/<pid>/fd) has to work under exactly these limits, and a restart of the app unit must not take the sessions it started with it.
// Same safety rules as the other e2e files: names and cleanup are scoped to this run's id (harness.ts), the user's sessions are never touched.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { APP_UNIT, cleanEnv, configRoot, openPage, pgrep, PREFIX, rawClient, sleep, startHarness, throwawayName, unfoldStopped, waitUntil, type Harness, type RawClient } from "./harness.ts";


let h: Harness;
const contexts: BrowserContext[] = [];
const clients: RawClient[] = [];
before(async () => { h = await startHarness({ unit: true }); });
after(async () => { await h?.stop(); });
afterEach(async () => {
  h?.setPiMode("ready");
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (clients.length) clients.pop()!.close();
});

const DESKTOP = { width: 1400, height: 850 };
const GAP = 2400; // the lifecycle's global 2 s cooldown
const gap = () => sleep(GAP);
const sessionDir = (name: string) => join(configRoot, "herdr", "sessions", name);
const sh = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { env: cleanEnv(), encoding: "utf8", timeout: 60_000 });
const show = (unit: string, ...props: string[]) => Object.fromEntries(sh("systemctl", "--user", "show", unit, ...props.flatMap((p) => ["-p", p])).stdout.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const unitsOf = (name: string) => h.testUnits().filter((u) => u.startsWith(`herdr-webui-${name}-`));
const panesOf = (name: string) => (JSON.parse(h.herdr(name, "pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes;
const fgPids = (name: string, pane: string) => (JSON.parse(h.herdr(name, "pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes: { pid: number }[] } } }).result.process_info.foreground_processes.map((p) => p.pid).sort();
const progressOf = (c: RawClient, name: string) => c.msgs.filter((m) => m.t === "session.progress" && m.name === name) as unknown as { step: string; code?: string }[];
const auditTail = () => h.serverLog().split("\n").filter((l) => l.includes("session_")).slice(-8).join("\n");

async function open() {
  const p = await openPage(h, true, DESKTOP);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await h.openWorkspace(p.page);
  return p;
}
async function client(): Promise<RawClient> { const c = await rawClient(h); clients.push(c); return c; }
async function createViaWs(name: string, cwd: string): Promise<RawClient> {
  await gap();
  const c = await client();
  c.send({ t: "session.new", name, cwd });
  await waitUntil(`progress done/failed of ${name}`, () => progressOf(c, name).some((p) => p.step === "done" || p.step === "failed"), 90_000);
  const last = progressOf(c, name).find((p) => p.step === "done" || p.step === "failed")!;
  assert.equal(last.step, "done", `creating ${name}: ${JSON.stringify(progressOf(c, name))}\n${auditTail()}`);
  await waitUntil(`${name} running`, () => h.sessionList()[name]?.running === true, 20_000);
  return c;
}
const row = (page: import("playwright-core").Page, name: string, state?: string) => page.locator(`[data-testid="session-row"][data-session="${name}"]${state ? `[data-state="${state}"]` : ""}`);

let first = ""; // the session of the first test

test("the app runs as a hardened user unit (NoNewPrivileges, TasksMax=200, MemoryMax=1G, KillMode=control-group)", async () => {
  assert.equal(h.appUnit, APP_UNIT);
  const p = show(APP_UNIT, "ActiveState", "MainPID", "NoNewPrivileges", "TasksMax", "MemoryMax", "KillMode", "Restart");
  assert.equal(p.ActiveState, "active");
  assert.equal(p.NoNewPrivileges, "yes");
  assert.equal(p.TasksMax, "200");
  assert.equal(p.MemoryMax, String(1024 ** 3));
  assert.equal(p.KillMode, "control-group");
  assert.equal(p.Restart, "on-failure");
  const pid = Number(p.MainPID);
  assert.ok(pid > 0 && pid === h.serverPid);
  assert.match(readFileSync(`/proc/${pid}/status`, "utf8"), /NoNewPrivs:\s*1/, "the app process really runs with no_new_privs");
});

test("new session through the browser under NoNewPrivileges: the ownership proof passes, the stub pi marker exists, the session itself is NOT hardened", async () => {
  const name = (first = throwawayName());
  const dir = h.mkdir("unit-dir");
  const { page } = await open();
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.getByLabel("Start directory").fill(dir);
  await dlg.getByLabel("Session name").fill(name);
  await gap();
  await dlg.getByTestId("new-session-submit").click();
  try {
    await waitUntil("the new session's route", async () => decodeURIComponent(await page.evaluate(() => location.hash)) === `#/s/${name}/room`, 90_000); // the new session opens in its room [lc63 T6]
  } catch (err) {
    throw new Error(`${(err as Error).message}; dialog: ${(await dlg.innerText().catch(() => "gone")).replace(/\s+/g, " ").slice(0, 200)}\n${auditTail()}`);
  }
  await row(page, name, "running").waitFor();
  assert.ok(h.piStarts().some((l) => l.includes(realpathSync(dir))), "the stub pi ran in the chosen directory");
  assert.equal(unitsOf(name).length, 1);
  const audit = auditTail();
  assert.ok(audit.includes(`"name":"${name}"`) && audit.includes('"code":"ok"'), `session_new audit says ok:\n${audit}`);
  assert.ok(!audit.includes("session_new_cleanup"), "no cleanup ran for the new session");
  assert.ok(!/EACCES|EPERM/.test(h.serverLog()), "the app's journal has no EACCES/EPERM");
  // a web-started session is a separate unit WITHOUT the app's hardening: its panes can use sudo
  // (the first pane runs the stub pi in the foreground: use a fresh shell pane next to it)
  const pane = (JSON.parse(h.herdr(name, "pane", "split", panesOf(name)[0].pane_id, "--direction", "down", "--no-focus")) as { result: { pane: { pane_id: string } } }).result.pane.pane_id;
  await waitUntil("a shell prompt in the new pane", () => /\$ ?$/m.test(h.herdr(name, "pane", "read", pane, "--source", "visible", "--lines", "10").trimEnd()), 15_000);
  h.herdr(name, "pane", "run", pane, "echo NNP-$(grep NoNewPrivs /proc/self/status | tr -d '[:space:]')");
  await waitUntil("the NoNewPrivs line of the pane", () => /^NNP-NoNewPrivs:\d\s*$/m.test(h.herdr(name, "pane", "read", pane, "--source", "visible", "--lines", "20")), 15_000);
  assert.match(h.herdr(name, "pane", "read", pane, "--source", "visible", "--lines", "20"), /^NNP-NoNewPrivs:0\s*$/m, "the session's panes do not inherit NoNewPrivileges");
});

test("the /proc reads of the ownership proof work for a process with the app's limits (readability probe, no EACCES)", async () => {
  assert.ok(first, "needs the session of the previous test");
  const [u] = unitsOf(first);
  const pid = show(u, "MainPID").MainPID;
  const socket = join(sessionDir(first), "herdr.sock");
  const r = sh("systemd-run", "--user", "--wait", "--collect", "--pipe", "--quiet", "--property=NoNewPrivileges=yes", "--property=TasksMax=200", "--property=MemoryMax=1G",
    `--setenv=PATH=${process.env.PATH}`, "--", process.execPath, join(import.meta.dirname, "stubs", "procprobe.mjs"), socket, pid, u);
  assert.equal(r.status, 0, `probe failed: ${r.stdout}${r.stderr}`);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!) as { nnp: string; errors: string[]; unixRows: number; listeningRows: number; cgroupMatchesUnit: boolean; cgroupProcs: number; holders: number };
  console.log("PROC-PROBE", JSON.stringify(out));
  assert.equal(out.nnp, "1", "the probe runs under no_new_privs like the app");
  assert.deepEqual(out.errors, [], "every /proc and cgroup read the proof needs is permitted (no EACCES/EPERM)");
  assert.ok(out.listeningRows >= 1, `the session socket has a LISTENING row in /proc/net/unix: ${JSON.stringify(out)}`);
  assert.equal(out.cgroupMatchesUnit, true, "the main pid's 0:: cgroup line ends exactly with /<unit>");
  assert.ok(out.cgroupProcs >= 1);
  assert.ok(out.holders >= 1, `a process of the session's own cgroup holds the listening socket's inode: ${JSON.stringify(out)}`);
});

test("stop, start and delete through the browser against the unit-mode app", async () => {
  assert.ok(first);
  const { page } = await open();
  await row(page, first, "running").waitFor();
  await gap();
  await page.getByRole("button", { name: `Menu of ${first}` }).click();
  await page.getByTestId("session-stop").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(first);
  await page.getByRole("dialog").getByRole("button", { name: "Stop session" }).click();
  await unfoldStopped(page); // [lc76-2b]
  await row(page, first, "stopped").waitFor({ timeout: 30_000 });
  await waitUntil("the unit to be gone", () => unitsOf(first).length === 0, 20_000);

  await gap();
  await page.getByRole("button", { name: `Menu of ${first}` }).click();
  await page.getByTestId("session-start").click();
  await row(page, first, "running").waitFor({ timeout: 60_000 });
  assert.equal(unitsOf(first).length, 1, "the restored session runs in a new unit");
  assert.ok(!/EACCES|EPERM/.test(h.serverLog()));

  await gap();
  await page.getByRole("button", { name: `Menu of ${first}` }).click();
  await page.getByTestId("session-stop").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(first);
  await page.getByRole("dialog").getByRole("button", { name: "Stop session" }).click();
  await row(page, first, "stopped").waitFor({ timeout: 30_000 });
  await gap();
  await page.getByRole("button", { name: `Menu of ${first}` }).click();
  await page.getByTestId("session-delete").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(first);
  await page.getByRole("dialog").getByRole("button", { name: "Delete session" }).click();
  await row(page, first).waitFor({ state: "detached", timeout: 30_000 });
  await waitUntil("herdr to forget the session", () => h.sessionList()[first] === undefined, 20_000);
  assert.equal(existsSync(sessionDir(first)), false);
});

test("a restart of the app unit does NOT kill a session it started", async () => {
  const name = throwawayName();
  await createViaWs(name, h.mkdir("restart-dir"));
  const [unit] = unitsOf(name);
  const before = { unit, pid: show(unit, "MainPID").MainPID, pane: panesOf(name)[0].pane_id, app: h.serverPid };
  const pi = fgPids(name, before.pane);
  assert.ok(pi.length > 0);
  const starts = h.piStarts().length;

  await h.restartApp();
  assert.notEqual(h.serverPid, before.app, "the app got a new main pid");
  const after = show(before.unit, "ActiveState", "MainPID");
  assert.deepEqual([after.ActiveState, after.MainPID], ["active", before.pid], "the session's unit is untouched by the app's restart");
  assert.equal(h.sessionList()[name]?.running, true);
  assert.deepEqual(fgPids(name, before.pane), pi, "the agent process in the pane is the same process");
  assert.equal(h.piStarts().length, starts, "no new pi was started");
  // the restarted app lists it and the browser can use it
  const { page } = await open();
  await row(page, name, "running").waitFor();
  assert.equal(unitsOf(name).length, 1);
  // and the new app process can still stop it (the ownership proof is not needed for stop): clean up through the UI
  await gap();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  await page.getByTestId("session-stop").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Stop session" }).click();
  await unfoldStopped(page); // [lc76-2b]
  await row(page, name, "stopped").waitFor({ timeout: 30_000 });
});

/** Starts a create that hangs in the agent step (the stub never becomes ready) and waits until the app is really in it. */
async function stuckCreate(name: string, dir: string): Promise<RawClient> {
  h.setPiMode("stuck");
  await gap();
  const c = await client();
  c.send({ t: "session.new", name, cwd: dir });
  await waitUntil("the agent step", () => progressOf(c, name).some((p) => p.step === "agent"), 60_000);
  await waitUntil("the stub to have started", () => h.piStarts().some((l) => l.includes(realpathSync(dir))), 30_000);
  return c;
}

test("a graceful restart (SIGTERM) during an in-flight create drains it: the create fails and its half session is cleaned up", async () => {
  const name = throwawayName();
  const c = await stuckCreate(name, h.mkdir("drain-dir"));
  const appBefore = h.serverPid;
  const t0 = Date.now();
  await h.restartApp(); // systemd SIGTERMs the whole cgroup, the app waits up to 15 s for the operation
  const took = Date.now() - t0;
  assert.notEqual(h.serverPid, appBefore);
  assert.equal(progressOf(c, name).some((p) => p.step === "done"), false);
  console.log(`RESTART-DRAIN took ${took} ms; progress: ${progressOf(c, name).map((p) => p.step + (p.code ? ":" + p.code : "")).join(",")}`);
  assert.ok(took < 25_000, `the restart finished within TimeoutStopSec (${took} ms)`);
  await waitUntil("the half session to be cleaned up", () => h.sessionList()[name] === undefined && unitsOf(name).length === 0, 30_000);
  assert.equal(existsSync(sessionDir(name)), false, "no session directory left");
  h.setPiMode("ready");
});

test("a crash (SIGKILL) during an in-flight create leaves a half session that the UI shows and can stop and delete", async () => {
  const name = throwawayName();
  const dir = h.mkdir("half-dir");
  const c = await stuckCreate(name, dir);
  const appBefore = h.serverPid;

  await h.killApp(); // no drain, no cleanup: the half session is left behind (spec: shown in the list, stoppable, deletable)
  assert.notEqual(h.serverPid, appBefore);
  assert.equal(progressOf(c, name).some((p) => p.step === "done"), false);
  assert.equal(h.sessionList()[name]?.running, true, "the half-started session is still running");
  assert.equal(unitsOf(name).length, 1, "its unit is still there (the app's death did not stop it)");
  assert.equal(panesOf(name).length, 1, "the workspace was created before the crash");
  h.setPiMode("ready");

  const { page } = await open();
  await row(page, name, "running").waitFor(); // the sidebar shows it
  // the new app process starts with a free mutex: another create works at once while the half session is still there
  const other = throwawayName();
  await gap();
  const c2 = await client();
  c2.send({ t: "session.new", name: other, cwd: dir });
  await waitUntil("the second create", () => progressOf(c2, other).some((p) => p.step === "done" || p.step === "failed"), 90_000);
  assert.equal(progressOf(c2, other).at(-1)!.step, "done", `${JSON.stringify(progressOf(c2, other))}\n${auditTail()}`);

  // stop and delete the half session through the UI
  await gap();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  await page.getByTestId("session-stop").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Stop session" }).click();
  await unfoldStopped(page); // [lc76-2b]
  await row(page, name, "stopped").waitFor({ timeout: 30_000 });
  await waitUntil("its unit to be gone", () => unitsOf(name).length === 0, 20_000);
  await gap();
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  await page.getByTestId("session-delete").click();
  await page.getByRole("dialog").getByLabel("Session name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Delete session" }).click();
  await row(page, name).waitFor({ state: "detached", timeout: 30_000 });
  await waitUntil("herdr to forget it", () => h.sessionList()[name] === undefined, 20_000);
  assert.equal(existsSync(sessionDir(name)), false);
  assert.equal(h.sessionList()[other]?.running, true, "the other session is untouched");
});

test("nothing of this run is left after the suite: no app unit, no session unit, no session, no process, no temp dir", async () => {
  await h.stop();
  const listed = sh("systemctl", "--user", "list-units", "--all", "--plain", "--no-legend", APP_UNIT, `herdr-webui-${PREFIX}*`).stdout.trim();
  assert.equal(listed, "", `units left behind:\n${listed}`);
  assert.deepEqual(h.testUnits(), []);
  assert.deepEqual(Object.keys(h.sessionList()).filter((n) => n.startsWith(PREFIX)), []);
  assert.deepEqual(pgrep(`--session ${PREFIX}`), []);
  assert.equal(existsSync(h.home), false);
});
