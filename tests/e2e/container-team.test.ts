// E2E for container TEAMS ([lc40] T9, spec docs/superpowers/specs/2026-12-11-container-teams-design.md): the web UI starts a whole team (lead + workers) INSIDE one rootless
// Podman container (the real image, the real systemd user manager, the real policy proxy), through the real browser. A SEPARATE file from container.test.ts (its ten rows and
// its maxSessions: 1 stay untouched) with its own harness: maxSessions 1, maxTeamSessions 1, teamLimits 512m/1/512. The team script is the `deployed`-shape STUB of teamstub.ts
// (never a model call, never the real scripts): it logs its argv into the PROJECT (rw in the container) and sleeps on demand. Real here: the exec argv, team-run.sh, the
// exec runner, the capability check, row 13 (/opt/hw/team ro), the team agent home, the limits, the cap, Stop.
// Throwaway names only: sessions `webui-test-<run id>-<letter>`, containers/units `herdr-webui-webui-test-...`, temp dirs; FAKE credentials everywhere. The rows run IN ORDER and
// share ONE team container (the first four); every row is <= 240 s.
// SKIPS with one clear line when podman, the image (TEST_CONTAINER_IMAGE, default localhost/herdr-webui-agent), its `herdr-webui.image-rev` label (>= 2), systemd, the cgroup
// delegation, /dev/shm or the real pi install is missing. (The package tree is a fixture here: minimal no-op node_modules/{pi-intercom,pi-ollama-cloud,tsx} packages, so there is no
// real-tree skip; the real tree is the integration file's.) Run from a build copy: see docs/e2e.md ("Container sessions").
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { chooseTeam, openPage, openRolesFold, PREFIX, rawClient, sleep, startHarness, trackWs, waitUntil, type Harness, type RawClient, type WsLog } from "./harness.ts";
import { makeTeamStub, REAL_ROLES, type TeamStub } from "./teamstub.ts";

const IMAGE = process.env.TEST_CONTAINER_IMAGE ?? "localhost/herdr-webui-agent";
const PODMAN = process.env.TEST_PODMAN_BIN ?? "/usr/bin/podman";
const REAL_HOME = homedir();
const REAL_PI = join(REAL_HOME, ".pi", "agent");
const SMALL = ["explorer", "backend", "tests", "reviewer"]; // the canonical order of a "Small" team
const run = (bin: string, args: string[]) => spawnSync(bin, args, { encoding: "utf8" });
const UID = process.getuid!();
const GID = process.getgid!();

let h: Harness;
let stub: TeamStub;
let skipWhy = "";
let base = "";
let roots = "";
let proj = ""; // the first team project (realpath below)
let projReal = "";
let name1 = ""; // the first team session
const contexts: BrowserContext[] = [];
const clients: RawClient[] = [];

/** `before` gate: everything the container team needs on THIS host, one skip line otherwise. */
function probe(): string {
  if (run(PODMAN, ["info", "--format", "{{.Host.Security.Rootless}}"]).stdout.trim() !== "true") return "podman missing or not rootless";
  if (run(PODMAN, ["image", "exists", IMAGE]).status !== 0) return `the image ${IMAGE} does not exist: build it with deploy/containers/build.sh`;
  const lab = run(PODMAN, ["image", "inspect", "--format", '{{index .Labels "herdr-webui.image-rev"}}', IMAGE]).stdout.trim();
  if (!/^[0-9]+$/.test(lab) || Number(lab) < 2) return `the image ${IMAGE} has no herdr-webui.image-rev label >= 2 (an old image without jq/team-run.sh): rebuild it with deploy/containers/build.sh`;
  if (run("systemctl", ["--user", "show", "-p", "Version", "--value"]).status !== 0) return "no systemd --user manager";
  if (!existsSync(join(REAL_PI, "install", "current-version")) || !existsSync(join(REAL_PI, "bin", "pi")) || !existsSync(join(REAL_PI, "extensions", "quota-guard"))) return "no pi install to mount read-only (code only)";
  if (!existsSync(join(REAL_HOME, ".local", "share", "pi-node", "current", "bin", "node"))) return "no pi-managed node to mount read-only";
  const ctl = (() => { try { return readFileSync(`/sys/fs/cgroup/user.slice/user-${UID}.slice/user@${UID}.service/cgroup.controllers`, "utf8").trim().split(/\s+/); } catch { return []; } })();
  if (!["cpu", "memory", "pids"].every((c) => ctl.includes(c))) return "cgroup v2 cpu/memory/pids are not delegated to the user manager (the pre-flight would answer `cgroup`)";
  try { accessSync("/dev/shm", fsConstants.W_OK); } catch { return "/dev/shm is not writable: the short harness layout (HOME under /dev/shm) is not available"; }
  return "";
}

const gitInit = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
  for (const c of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]]) assert.equal(run("git", ["-C", dir, ...c]).status, 0);
};

before(async () => {
  skipWhy = probe();
  if (skipWhy !== "") return;
  base = mkdtempSync(join("/tmp", "hspike-e2e-t-")); // /tmp on purpose: the credential fixtures must NOT lie under a dot-dir of $HOME (the forbidden table)
  chmodSync(base, 0o700);
  roots = mkdtempSync(join("/tmp", "hspike-e2e-troots-")); // a SEPARATE temp dir: the forbidden table refuses a project below the grandparent of the bridge dir
  proj = join(roots, "proj1");
  gitInit(proj);
  gitInit(join(roots, "proj2"));
  projReal = realpathSync(proj);
  // credentials: EVERY path a temp fixture with FAKE values
  const pi = join(base, "piagent");
  for (const d of ["extensions", "bin", "agents"]) mkdirSync(join(pi, d), { recursive: true });
  chmodSync(join(pi, "agents"), 0o700); // the app refuses a group/world-writable persona dir (secrev final m1); a umask-002 host would create it 0775
  for (const e of ["quota-guard", "usage-export"]) cpSync(join(REAL_PI, "extensions", e), join(pi, "extensions", e), { recursive: true });
  copyFileSync(join(REAL_PI, "extensions", "herdr-agent-state.ts"), join(pi, "extensions", "herdr-agent-state.ts"));
  for (const b of ["pi", "fd", "rg"]) if (existsSync(join(REAL_PI, "bin", b))) { copyFileSync(join(REAL_PI, "bin", b), join(pi, "bin", b)); chmodSync(join(pi, "bin", b), 0o755); }
  writeFileSync(join(pi, "auth.json"), JSON.stringify({ "ollama-cloud": { type: "api_key", key: "fake-ollama-0000" } }), { mode: 0o600 });
  // the package tree fixture: the three packages the capability check stats (minimal loadable no-op packages)
  for (const p of ["pi-intercom", "pi-ollama-cloud", "tsx"]) {
    mkdirSync(join(base, "cred", "b", "bridge", "node_modules", p), { recursive: true });
    // a package pi can LOAD (a bare `{}` makes pi print "Failed to load extension" and the lead never becomes ready): one no-op extension each
    writeFileSync(join(base, "cred", "b", "bridge", "node_modules", p, "package.json"), JSON.stringify({ name: p, version: "0.0.0", type: "module", main: "index.js", pi: { extensions: ["./index.js"] } }));
    writeFileSync(join(base, "cred", "b", "bridge", "node_modules", p, "index.js"), "export default function () {}\n");
  }
  mkdirSync(join(base, "tok"), { mode: 0o700 });
  writeFileSync(join(base, "tok", "claude-token"), "fake-claude-token-0000\n", { mode: 0o600 });
  mkdirSync(join(base, "keys"), { mode: 0o700 });
  mkdirSync(join(base, "agent"), { mode: 0o700 });
  stub = makeTeamStub({ shape: "deployed" });
  // the persona files: in the app's HOME (the catalogue's `available` check) AND in <piAgentFrom>/agents (what the team agent home copies); the same names
  for (const r of REAL_ROLES) writeFileSync(join(pi, "agents", `${r.persona}.md`), `# ${r.persona}\n`, { mode: 0o600 });
  const containers = {
    enabled: true, podmanBin: PODMAN, podmanHome: REAL_HOME, image: IMAGE, roots: [roots], maxSessions: 2, maxTeamSessions: 1,
    limits: { memory: "512m", cpus: 1, pids: 512 },
    teamLimits: { memory: "512m", cpus: 1, pids: 512 },
    credentials: { piAgentFrom: pi, piInstallDir: join(REAL_PI, "install"), nodeDir: join(REAL_HOME, ".local", "share", "pi-node"), bridgeDir: join(base, "cred", "b", "bridge"), claudeTokenFile: join(base, "tok", "claude-token"), keyDir: join(base, "keys") },
    signingAgentDir: join(base, "agent"),
    allow: [{ host: "example.com", ports: [443], proto: "tls" }],
  };
  for (const p of [containers.credentials.piAgentFrom, containers.credentials.claudeTokenFile, containers.credentials.keyDir, containers.signingAgentDir]) {
    assert.ok(!p.startsWith(`${REAL_HOME}/`), `a test credentials path lies under the real home: ${p}`);
  }
  h = await startHarness({ unit: true, shortBase: true, config: { containers, teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
  stub.installPersonas(h.home, { shm: true });
  mkdirSync(join(h.home, ".local", "share", "herdr-webui", "container-assets", "usage-cache"), { recursive: true, mode: 0o700 });
});

const containerNames = (): string[] => run(PODMAN, ["ps", "-a", "--filter", `name=herdr-webui-${PREFIX}`, "--format", "{{.Names}}"]).stdout.split("\n").filter(Boolean);

after(async () => {
  if (skipWhy === "" && h) {
    try {
      const k = await rawClient(h);
      for (const n of containerNames()) {
        const sess = n.replace(/^herdr-webui-/, "").replace(/-[0-9a-f]{8}$/, "");
        k.send({ t: "session.stop", name: sess, typedName: sess });
      }
      await sleep(4000);
      k.close();
    } catch { /* best effort */ }
    for (const n of containerNames()) run(PODMAN, ["rm", "-f", "-t", "1", n]);
    const units = run("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${PREFIX}*`]).stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((u): u is string => !!u && u.endsWith(".service"));
    if (units.length) run("systemctl", ["--user", "stop", ...units]);
    if (units.length) run("systemctl", ["--user", "reset-failed", ...units]); // ONLY our units
  }
  await h?.stop();
  stub?.cleanup();
  if (base) rmSync(base, { recursive: true, force: true });
  if (roots) rmSync(roots, { recursive: true, force: true });
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (clients.length) clients.pop()!.close();
});

/** HW_REQUIRE_CONTAINER=1 (the gate): a missing precondition FAILS instead of skipping, so a skip cannot hide at the gate. */
const skipped = (t: { skip(m?: string): void }): boolean => {
  if (skipWhy === "") return false;
  if (process.env.HW_REQUIRE_CONTAINER === "1") assert.fail(`HW_REQUIRE_CONTAINER=1 and a precondition is missing: ${skipWhy}`);
  t.skip(skipWhy);
  return true;
};
const dataDir = (): string => join(h.home, ".local", "share", "herdr-webui");
const modeFile = (): string => join(dataDir(), "session-backends.json");
const ctrOf = (n: string): string => run(PODMAN, ["ps", "-a", "--filter", `label=herdr-webui.session=${n}`, "--format", "{{.Names}}"]).stdout.trim();
const gap = () => sleep(2600); // the lifecycle has a global 2 s cooldown between operations
async function client(): Promise<RawClient> { const c = await rawClient(h); clients.push(c); return c; }
const progress = (c: RawClient, n: string) => c.msgs.filter((m) => m.t === "session.progress" && m.name === n) as unknown as { step: string; code?: string; why?: string; container?: true; team?: { started: number; failed: string[]; reason?: string } }[];
const finalOf = (c: RawClient, n: string) => progress(c, n).find((p) => p.step === "done" || p.step === "failed");
const finished = async (c: RawClient, n: string, ms = 150_000) => { await waitUntil(`progress done/failed for ${n}`, () => finalOf(c, n) !== undefined, ms); return finalOf(c, n)!; };
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
const stepsOf = (log: WsLog, n: string): string[] => {
  const s = log.received.filter((m) => m.t === "session.progress" && m.name === n).map((m) => m.step as string);
  return s.filter((x, i) => x !== s[i - 1]);
};
/** `podman exec` as the app does it (by name here: the test only reads). */
const inCtr = (n: string, ...args: string[]) => run(PODMAN, ["exec", "--user", `${UID}:${GID}`, ctrOf(n), ...args]);

async function open(): Promise<{ page: Page; log: WsLog }> {
  const p = await openPage(h, true, { width: 1400, height: 900 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(30_000);
  const log = trackWs(p.page); // BEFORE the page loads: the websocket is opened by openWorkspace
  await h.openWorkspace(p.page);
  return { page: p.page, log };
}
/** The dialog: directory, name, Team, the roles, the container box ticked. */
async function fillTeamContainerDialog(page: Page, dir: string, name: string) {
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(dir);
  await dlg.getByLabel("Session name").fill(name);
  await chooseTeam(dlg, "team-mode-team");
  await openRolesFold(dlg); // the role chips sit in a fold [lc46]
  for (const k of SMALL) await dlg.getByTestId(`team-role-${k}`).click();
  await dlg.getByTestId("new-container").waitFor({ timeout: 30_000 }); // the box appears only when the pre-flight passes
  await dlg.getByTestId("new-container").check();
  return dlg;
}

// ---------------------------------------------------------------------------------------------------------------------------------------

test("row 1 the dialog: Team (small, 4 workers) + the container box -> the confirm text names the container and the shared token; Start -> progress server, workspace, agent, team, done; done.team {started:4, failed:[]}; the sidebar row carries the container tag", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  name1 = `${PREFIX}t`; // SHORT (<= 24 chars): <dataDir>/r/<8hex>/herdr/sessions/<name>/herdr-client.sock stays under sun_path
  const st = await (async () => {
    const c = await client();
    c.send({ t: "containers.status" });
    await waitUntil("the containers answer", () => c.msgs.some((m) => m.t === "containers"), 30_000);
    return (c.msgs.find((m) => m.t === "containers") as unknown as { status: { enabled: boolean; ok: boolean; why?: string } }).status;
  })();
  assert.deepEqual({ enabled: st.enabled, ok: st.ok, why: st.why }, { enabled: true, ok: true, why: undefined }, `the pre-flight must pass: ${JSON.stringify(st)}`);
  const { page, log } = await open();
  const dlg = await fillTeamContainerDialog(page, proj, name1);
  await dlg.getByTestId("new-session-submit").click();
  const confirm = await dlg.getByTestId("team-container-confirm").innerText();
  assert.match(confirm, /in one container/);
  assert.match(confirm, /share one Claude token/);
  await gap();
  await dlg.getByTestId("team-confirm-start").click();
  try {
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 200_000);
  } catch (e) {
    throw new Error(`${(e as Error).message} | dialog: ${(await dlg.innerText().catch(() => "(gone)")).replace(/\s+/g, " ").slice(0, 300)}\nprogress: ${JSON.stringify(log.received.filter((m) => m.t === "session.progress").slice(-5))} | audit: ${h.serverLog().split("\n").filter((l) => /container|team_|session_|exec|agent/.test(l)).slice(-30).join("\n")}`);
  }
  assert.deepEqual(stepsOf(log, name1), ["server", "workspace", "agent", "team", "done"], "the progress steps");
  const done = log.received.find((m) => m.t === "session.progress" && m.name === name1 && m.step === "done") as unknown as { team?: { started: number; failed: string[]; reason?: string } };
  assert.deepEqual({ started: done.team?.started, failed: done.team?.failed }, { started: 4, failed: [] }, `done.team: ${JSON.stringify(done.team)}`);
  assert.match((await dlg.getByTestId("team-result").innerText()).replace(/\s+/g, " "), /Team started: 4 workers\./);
  await dlg.getByTestId("team-open").click();
  await waitUntil("the route of the new session", async () => decodeURIComponent(await page.evaluate(() => location.hash)) === `#/s/${name1}/room`, 30_000); // the team opens in its room [lc63 T6]
  await page.locator(`[data-testid="session-row"][data-session="${name1}"]`).waitFor();
  assert.equal(await page.locator(`[data-testid="session-row"][data-session="${name1}"] [data-testid="container-tag"]`).count(), 1, "the sidebar row carries the container tag");
});

test("row 2 what was started: ONE `up` call in the project's log with the canonical argv; the container has the team limits, swap = memory, /opt/hw/team ro, the image label; inside: three packages, personas, the herdr-team link; the mode entry has team: 5; the audit says container:1 and no path", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  const calls = readFileSync(join(proj, ".hw-team-calls.log"), "utf8").split("\n").filter(Boolean);
  assert.equal(calls.length, 1, `exactly one up call: ${calls.join(" | ")}`);
  assert.deepEqual(JSON.parse(calls[0]!), ["up", "--session", name1, "--dir", projReal, "--roles", SMALL.join(",")], "the argument array: canonical role order, the project's realpath");
  const c = ctrOf(name1);
  assert.match(c, new RegExp(`^herdr-webui-${name1}-[0-9a-f]{8}$`));
  const ins = (JSON.parse(run(PODMAN, ["inspect", c]).stdout) as { HostConfig: { Memory: number; MemorySwap: number; NanoCpus: number; PidsLimit: number; ReadonlyRootfs: boolean }; Mounts: { Destination: string; RW: boolean }[]; Image: string }[])[0]!;
  const mem = 512 * 1024 * 1024;
  assert.deepEqual({ mem: ins.HostConfig.Memory, swap: ins.HostConfig.MemorySwap, cpus: ins.HostConfig.NanoCpus, pids: ins.HostConfig.PidsLimit, ro: ins.HostConfig.ReadonlyRootfs }, { mem, swap: mem, cpus: 1_000_000_000, pids: 512, ro: true }, "the TEAM limits, swap pinned to memory");
  const team = ins.Mounts.find((m) => m.Destination === "/opt/hw/team");
  assert.ok(team, "row 13 is mounted");
  assert.equal(team!.RW, false, "/opt/hw/team is read-only");
  assert.equal(run(PODMAN, ["image", "inspect", "--format", '{{index .Labels "herdr-webui.image-rev"}}', ins.Image]).stdout.trim(), "2", "the container's image carries the rev label");
  // inside the container
  const settings = JSON.parse(inCtr(name1, "/bin/cat", "/home/agent/.pi/agent/settings.json").stdout) as { packages: string[] };
  assert.deepEqual(settings.packages.map((p) => p.replace("/opt/hw/bridge/node_modules/", "")), ["pi-claude-bridge", "pi-ollama-cloud", "pi-intercom"], "three packages, intercom last");
  const personas = inCtr(name1, "/bin/ls", "/home/agent/.pi/agent/agents").stdout.split("\n").filter((f) => f.endsWith(".md"));
  assert.ok(personas.includes("explorer.md") && personas.includes("backend-developer.md"), `persona files are present: ${personas.join(",")}`);
  assert.equal(inCtr(name1, "/usr/bin/readlink", "/home/agent/.pi/agent/bin/herdr-team").stdout.trim(), "/opt/hw/team/herdr-team-full.sh", "the herdr-team link");
  // the mode file entry
  const modes = JSON.parse(readFileSync(modeFile(), "utf8")) as { sessions: Record<string, { backend: string; team?: number; dir: string }> };
  assert.equal(modes.sessions[name1]?.backend, "podman");
  assert.equal(modes.sessions[name1]?.team, 5, "lead + 4 workers");
  // the audit line
  const line = audit("team_start").find((o) => o.name === name1);
  assert.ok(line, "a team_start audit line");
  assert.deepEqual({ workers: line.workers, started: line.started, failed: line.failed, reason: line.reason, container: line.container }, { workers: 4, started: 4, failed: 0, reason: "none", container: 1 });
  const text = JSON.stringify(line);
  assert.ok(!text.includes(proj) && !text.includes(projReal) && !text.includes(stub.dir) && !text.includes(h.home), "no path in the audit line");
});

test("row 3 a second team start while one exists answers the team cap (maxTeamSessions 1; maxSessions is 2, so it is the TEAM cap that binds): nothing is created", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  const k = await client();
  const n2 = `${PREFIX}v`;
  await gap();
  k.send({ t: "session.new", name: n2, cwd: join(roots, "proj2"), team: { roles: SMALL }, container: true });
  const r = await finished(k, n2, 60_000);
  assert.equal(r.step, "failed");
  assert.deepEqual({ code: r.code, why: r.why, container: r.container }, { code: "limit", why: "cap", container: true }, `the cap: ${JSON.stringify(r)}`);
  assert.equal(ctrOf(n2), "", "no second container");
  assert.equal(run("systemctl", ["--user", "list-units", "--all", "--no-legend", `herdr-webui-${n2}-*`]).stdout.trim(), "", "no unit");
  assert.equal(audit("team_start").filter((o) => o.name === n2).length, 0, "no team_start for the refused request");
});

test("row 4 Stop while the stub sleeps: the dialog says the team start was stopped, the container is gone within 25 s, podman ps -a is clean, the audit reason is stopped", { timeout: 300_000 }, async (t) => {
  if (skipped(t)) return;
  // free the one team slot: stop and delete the first session
  const k = await client();
  await gap();
  k.send({ t: "session.stop", name: name1, typedName: name1 });
  await waitUntil("the first container to be gone", () => ctrOf(name1) === "", 90_000);
  await gap();
  k.send({ t: "session.delete", name: name1, typedName: name1 });
  await waitUntil("the first mode entry to be gone", () => { try { return !(name1 in (JSON.parse(readFileSync(modeFile(), "utf8")) as { sessions: object }).sessions); } catch { return true; } }, 60_000);
  // the second run: the stub sleeps (the mode file is read INSIDE the container from the project)
  const proj2 = join(roots, "proj2");
  writeFileSync(join(proj2, ".hw-stub-mode"), "sleep\n");
  const name2 = `${PREFIX}u`;
  const { page, log } = await open();
  await gap();
  const dlg = await fillTeamContainerDialog(page, proj2, name2);
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByTestId("team-confirm").waitFor();
  await gap();
  await dlg.getByTestId("team-confirm-start").click();
  await waitUntil("the team step", () => stepsOf(log, name2).includes("team"), 200_000);
  await waitUntil("the stub sleeping inside the container", () => inCtr(name2, "/usr/bin/pgrep", "-x", "sleep").stdout.trim() !== "", 60_000);
  const ctr = ctrOf(name2);
  assert.ok(ctr, "the container runs");
  const c = await client();
  const t0 = Date.now();
  c.send({ t: "session.stop", name: name2, typedName: name2 });
  await waitUntil("the container to be gone", () => ctrOf(name2) === "", 25_000);
  assert.ok(Date.now() - t0 < 25_000, "the container was gone within 25 s");
  await waitUntil("the dialog says the team start was stopped", async () => /The team start was stopped\./.test(await dlg.innerText().catch(() => "")), 30_000);
  assert.equal(containerNames().filter((n) => n.includes(name2)).length, 0, "podman ps -a is clean");
  const line = audit("team_start").find((o) => o.name === name2);
  assert.ok(line && line.reason === "stopped" && line.container === 1, `the audit line says stopped: ${JSON.stringify(line)}`);
  assert.equal(c.msgs.some((m) => m.t === "error" && m.code === "busy"), false, "Stop was not answered busy");
  assert.equal(run("systemctl", ["--user", "list-units", "--all", "--no-legend", `herdr-webui-${name2}-*`]).stdout.trim(), "", "no unit is left after Stop");
  // keep the name for row 5
  stoppedName = name2;
});
let stoppedName = "";

test("row 5 Delete: the session dir, the mode entry, the agent home, the env file, the proxy dir and every unit are gone; podman and systemd are clean", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  assert.ok(stoppedName !== "", "row 4 left a stopped session");
  const k = await client();
  await gap();
  k.send({ t: "session.delete", name: stoppedName, typedName: stoppedName });
  await waitUntil("the mode entry to be gone", () => { try { return !(stoppedName in (JSON.parse(readFileSync(modeFile(), "utf8")) as { sessions: object }).sessions); } catch { return true; } }, 60_000);
  const d = dataDir();
  for (const p of [join(d, "container-sessions", stoppedName), join(d, "container-agents", stoppedName), join(d, "container-env", `${stoppedName}.env`)]) assert.equal(existsSync(p), false, `${p} is gone`);
  // the proxy dir is hex-keyed (container-net/<8 hex>): the parent must hold no entries (dot names aside)
  const netEntries = existsSync(join(d, "container-net")) ? readdirSync(join(d, "container-net")).filter((e) => !e.startsWith(".")) : [];
  assert.deepEqual(netEntries, [], "container-net holds no proxy dir");
  assert.equal(containerNames().length, 0, "no container left");
  assert.equal(run("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${PREFIX}*`]).stdout.trim(), "", "no unit left");
});
