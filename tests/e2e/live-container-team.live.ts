// REQUIRES the real image (localhost/herdr-webui-agent, label herdr-webui.image-rev >= 2), the bridge.sh package tree (TEST_BRIDGE_TREE = the dir that contains node_modules)
// and the host's real persona files; the deploy copy is made by the test itself (the REAL scripts/deploy-team-setup.sh). docs/e2e.md ("Live check") describes S1-S5.
// LIVE CHECK of container teams ([lc40] final gate item, T9): a throwaway app instance (the e2e startHarness shape: unit mode, short base - NEVER herdr-webui.service) with the
// REAL scripts/deploy-team-setup.sh copy as teamSetupDir, the BUILT image, the bridge.sh tree (TEST_BRIDGE_TREE) and FAKE keys, --network none. Real team scripts, real idle pi
// workers (no model call). NOT in the e2e glob (the name does not end in .test.ts): run it by hand from a throwaway copy:
//   TEST_BRIDGE_TREE=<dir containing node_modules> timeout 1500 node --test --test-concurrency=1 --test-timeout=900000 tests/e2e/live-container-team.live.ts
// Every measurement is printed as a `LIVE:` line. Sequence (one session at a time, maxTeamSessions 1): S1 4 roles (done.team, intercom, Take control, RAM/pids, Stop leaves nothing),
// S2 9 roles = 10 panes (ten Take controls timed, RAM/pids), S3 4 roles + a web-UI restart MID-RUN (what happens to the in-container `up`), S4 a deploy swap of the team dir while a
// container is starting (the owner refusal) and S5 the next start after it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { openPage, PREFIX, rawClient, sleep, startHarness, trackWs, waitMode, waitUntil, type Harness, type RawClient } from "./harness.ts";
import { openOverview, openTechnicalDetails } from "./drawertabs.ts";

const REPO = join(fileURLToPath(import.meta.url), "..", "..", "..");
const IMAGE = process.env.TEST_CONTAINER_IMAGE ?? "localhost/herdr-webui-agent";
const PODMAN = "/usr/bin/podman";
const REAL_HOME = homedir();
const REAL_PI = join(REAL_HOME, ".pi", "agent");
const UID = process.getuid!();
const GID = process.getgid!();
const TREE = process.env.TEST_BRIDGE_TREE ?? "";
const SMALL = ["explorer", "backend", "tests", "reviewer"];
const ALL9 = ["architect", "planner", "explorer", "backend", "frontend", "tests", "reviewer", "secrev", "debugger"];
const PERSONAS = ["architect", "planner", "explorer", "backend-developer", "frontend-developer", "test-engineer", "code-reviewer", "security-reviewer", "debugger"];
const run = (bin: string, args: string[], timeout = 60_000) => spawnSync(bin, args, { encoding: "utf8", timeout });
const L = (...a: unknown[]): void => { console.log("LIVE:", ...a); };

let h: Harness;
let base = ""; let roots = ""; let depRoot = ""; let depDest = "";
let proj: Record<string, string> = {};

const deploy = (): void => { const r = run("bash", [join(depRoot, "scripts", "deploy-team-setup.sh"), depDest]); assert.equal(r.status, 0, r.stderr); };
before(async () => {
  assert.ok(existsSync(join(TREE, "node_modules", "pi-intercom", "package.json")), "TEST_BRIDGE_TREE must be set to the dir containing node_modules");
  base = mkdtempSync("/tmp/hspike-live-"); chmodSync(base, 0o700);
  roots = mkdtempSync("/tmp/hspike-live-roots-");
  for (const n of ["p1", "p2", "p3", "p4", "p5"]) {
    const d = join(roots, n); mkdirSync(d);
    for (const c of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]]) assert.equal(run("git", ["-C", d, ...c]).status, 0);
    proj[n] = realpathSync(d);
  }
  // the REAL deploy script, run from a throwaway git repo (a build copy has no .git)
  depRoot = mkdtempSync("/tmp/hspike-live-dep-"); chmodSync(depRoot, 0o700);
  mkdirSync(join(depRoot, "scripts")); copyFileSync(join(REPO, "scripts", "deploy-team-setup.sh"), join(depRoot, "scripts", "deploy-team-setup.sh")); chmodSync(join(depRoot, "scripts", "deploy-team-setup.sh"), 0o755);
  cpSync(join(REPO, "team-setup"), join(depRoot, "team-setup"), { recursive: true });
  for (const c of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"]]) assert.equal(run("git", ["-C", depRoot, ...c]).status, 0);
  depDest = join(depRoot, "deployed"); deploy();
  // credentials: all temp fixtures with FAKE values
  const pi = join(base, "piagent");
  for (const d of ["extensions", "bin", "agents"]) mkdirSync(join(pi, d), { recursive: true });
  chmodSync(join(pi, "agents"), 0o700); // the app refuses a group/world-writable persona dir (secrev final m1; this host's umask is 002)
  for (const e of ["quota-guard", "usage-export"]) cpSync(join(REAL_PI, "extensions", e), join(pi, "extensions", e), { recursive: true });
  copyFileSync(join(REAL_PI, "extensions", "herdr-agent-state.ts"), join(pi, "extensions", "herdr-agent-state.ts"));
  for (const b of ["pi", "fd", "rg"]) if (existsSync(join(REAL_PI, "bin", b))) { copyFileSync(join(REAL_PI, "bin", b), join(pi, "bin", b)); chmodSync(join(pi, "bin", b), 0o755); }
  for (const p of PERSONAS) { copyFileSync(join(REAL_PI, "agents", `${p}.md`), join(pi, "agents", `${p}.md`)); chmodSync(join(pi, "agents", `${p}.md`), 0o600); } // the app refuses a group/world-writable persona
  writeFileSync(join(pi, "auth.json"), JSON.stringify({ "ollama-cloud": { type: "api_key", key: "fake-ollama-0000" } }), { mode: 0o600 });
  mkdirSync(join(base, "tok"), { mode: 0o700 }); writeFileSync(join(base, "tok", "claude-token"), "fake-claude-token-0000\n", { mode: 0o600 });
  mkdirSync(join(base, "keys"), { mode: 0o700 }); mkdirSync(join(base, "agent"), { mode: 0o700 });
  // a pi stub bin dir for the app's sessionPath (the team trust check wants trusted PATH dirs; the real script runs `roles --json` on the host only)
  const bin = join(base, "bin"); mkdirSync(bin, { mode: 0o700 }); copyFileSync(join(REPO, "tests", "e2e", "stubs", "pi"), join(bin, "pi")); chmodSync(join(bin, "pi"), 0o755);
  const containers = {
    enabled: true, podmanBin: PODMAN, podmanHome: REAL_HOME, image: IMAGE, roots: [roots], maxSessions: 1, maxTeamSessions: 1,
    credentials: { piAgentFrom: pi, piInstallDir: join(REAL_PI, "install"), nodeDir: join(REAL_HOME, ".local", "share", "pi-node"), bridgeDir: TREE, claudeTokenFile: join(base, "tok", "claude-token"), keyDir: join(base, "keys") },
    signingAgentDir: join(base, "agent"),
    allow: [{ host: "example.com", ports: [443], proto: "tls" }],
  };
  h = await startHarness({ unit: true, shortBase: true, config: { containers, teamSetupDir: depDest, teamAgentCap: 0, sessionPath: `${bin}:/usr/local/bin:/usr/bin:/bin` } });
  // the app's HOME holds the persona files the catalogue's `available` check reads (the real script)
  const agents = join(h.home, ".pi", "agent", "agents"); mkdirSync(agents, { recursive: true, mode: 0o700 });
  for (const d of [join(h.home, ".pi"), join(h.home, ".pi", "agent"), agents]) chmodSync(d, 0o700);
  for (const p of PERSONAS) writeFileSync(join(agents, `${p}.md`), readFileSync(join(REAL_PI, "agents", `${p}.md`)), { mode: 0o600 });
  mkdirSync(join(h.home, ".local", "share", "herdr-webui", "container-assets", "usage-cache"), { recursive: true, mode: 0o700 });
});

const names = (): string[] => run(PODMAN, ["ps", "-a", "--filter", `name=herdr-webui-${PREFIX}`, "--format", "{{.Names}}"]).stdout.split("\n").filter(Boolean);
after(async () => {
  try {
    const k = await rawClient(h);
    for (const n of names()) { const s = n.replace(/^herdr-webui-/, "").replace(/-[0-9a-f]{8}$/, ""); k.send({ t: "session.stop", name: s, typedName: s }); }
    await sleep(4000); k.close();
  } catch { /* best effort */ }
  for (const n of names()) run(PODMAN, ["rm", "-f", "-t", "1", n]);
  const units = run("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${PREFIX}*`]).stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((u): u is string => !!u && u.endsWith(".service"));
  if (units.length) { run("systemctl", ["--user", "stop", ...units]); run("systemctl", ["--user", "reset-failed", ...units]); }
  await h?.stop();
  for (const d of [base, roots, depRoot]) if (d) rmSync(d, { recursive: true, force: true });
});

const dataDir = (): string => join(h.home, ".local", "share", "herdr-webui");
const ctrOf = (n: string): string => run(PODMAN, ["ps", "-a", "--filter", `label=herdr-webui.session=${n}`, "--format", "{{.Names}}"]).stdout.trim();
const ctrx = (n: string, ...args: string[]) => run(PODMAN, ["exec", "--user", `${UID}:${GID}`, ctrOf(n), ...args], 60_000);
const hx = (n: string, ...args: string[]) => ctrx(n, "/usr/local/bin/herdr", "--session", n, ...args);
const audit = (event: string): Record<string, unknown>[] => h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
type Prog = { step: string; code?: string; why?: string; team?: { started: number; failed: string[]; reason?: string } };
const prog = (c: RawClient, n: string): Prog[] => c.msgs.filter((m) => m.t === "session.progress" && m.name === n) as unknown as Prog[];
const fin = (c: RawClient, n: string) => prog(c, n).find((p) => p.step === "done" || p.step === "failed");
const gap = () => sleep(2600);
const intercomNames = (n: string): string[] => {
  const l = ctrx(n, "node", "/opt/hw/bridge/node_modules/pi-intercom/cli.mjs", "list", "--json");
  try { return (JSON.parse(l.stdout) as { sessions: Array<{ name?: string }> }).sessions.map((s) => s.name ?? ""); } catch { return []; }
};
const stats = (n: string): string => run(PODMAN, ["stats", "--no-stream", "--format", "{{.MemUsage}} pids={{.PIDs}} cpu={{.CPUPerc}}", ctrOf(n)]).stdout.trim();
const rssKb = (n: string): number => Number(ctrx(n, "/bin/bash", "-c", "ps -eo rss= | paste -sd+ | bc 2>/dev/null || ps -eo rss= | awk '{s+=$1} END {print s}'").stdout.trim().split("\n").at(-1));
const nothingLeft = (n: string, label: string): void => {
  const d = dataDir();
  assert.equal(ctrOf(n), "", `${label}: no container`);
  assert.equal(run("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${n}-*`]).stdout.trim(), "", `${label}: no unit (container or net)`);
  for (const p of [join(d, "container-net", n)]) assert.equal(existsSync(p), false, `${label}: ${p} is gone`);
};
/** the dialog asks for the catalogue first; a session.new without a cached catalogue is refused `roles` */
async function catalog(c: RawClient): Promise<void> {
  // the app caches the catalogue (successes AND failures) for 60 s: an answer from before the persona files were written must age out
  const end = Date.now() + 90_000;
  let last = "";
  while (Date.now() < end) {
    c.msgs.length = 0;
    c.send({ t: "team.catalog" });
    await waitUntil("the catalogue answer", () => c.msgs.some((m) => m.t === "team.catalog"), 30_000);
    const roles = (c.msgs.find((m) => m.t === "team.catalog") as unknown as { roles: Array<{ key: string; available: boolean }> | null }).roles;
    last = JSON.stringify(roles?.filter((r) => !r.available).map((r) => r.key));
    if (roles !== null && roles.length > 0 && roles.every((r) => r.available)) { c.msgs.length = 0; return; }
    await sleep(5000);
  }
  assert.fail(`the catalogue never showed every persona as available; unavailable: ${last}`);
}
async function startTeam(n: string, cwd: string, roles: string[], c: RawClient, ms = 400_000): Promise<{ elapsed: number; final: Prog }> {
  await catalog(c);
  await gap();
  const t0 = Date.now();
  c.send({ t: "session.new", name: n, cwd, team: { roles }, container: true });
  await waitUntil(`progress done/failed for ${n}`, () => fin(c, n) !== undefined, ms);
  if (fin(c, n)!.step === "failed") L("DIAG failed start:", h.serverLog().split("\n").filter((l) => /container|session_|team/.test(l)).slice(-12).join("\n"));
  return { elapsed: Date.now() - t0, final: fin(c, n)! };
}
async function stopAndDelete(n: string, c: RawClient): Promise<number> {
  await gap();
  const t0 = Date.now();
  c.send({ t: "session.stop", name: n, typedName: n });
  await waitUntil(`${n} container gone`, () => ctrOf(n) === "", 90_000);
  const took = Date.now() - t0;
  await sleep(1500);
  nothingLeft(n, `after Stop of ${n}`);
  await gap();
  c.send({ t: "session.delete", name: n, typedName: n });
  await waitUntil(`${n} dirs gone`, () => !existsSync(join(dataDir(), "container-sessions", n)) && !existsSync(join(dataDir(), "container-agents", n)), 60_000);
  return took;
}
async function page(): Promise<{ page: Page }> {
  const p = await openPage(h, true, { width: 1500, height: 900 });
  p.page.setDefaultTimeout(30_000);
  await h.openWorkspace(p.page);
  return { page: p.page };
}

const N1 = `${PREFIX}a`, N2 = `${PREFIX}b`, N3 = `${PREFIX}c`, N4 = `${PREFIX}d`, N5 = `${PREFIX}e`;

test("S1: a 4-role team: done.team started 4, intercom lists lead + 4 inside, Take control on a worker pane, RAM/pids, Stop leaves nothing", { timeout: 900_000 }, async () => {
  const c = await rawClient(h);
  const { elapsed, final } = await startTeam(N1, proj.p1!, SMALL, c);
  L("S1 start->done", elapsed, "ms", JSON.stringify(final));
  assert.equal(final.step, "done");
  assert.deepEqual({ started: final.team?.started, failed: final.team?.failed }, { started: 4, failed: [] });
  // let the idle workers settle, then the intercom view from INSIDE
  let nm: string[] = [];
  for (let i = 0; i < 60; i++) { nm = intercomNames(N1); if ([...SMALL, "lead"].every((r) => nm.includes(`${N1}.${r}`))) break; await sleep(1000); }
  L("S1 intercom list inside:", nm.filter((x) => x.startsWith(N1)).sort().join(","));
  for (const r of [...SMALL, "lead"]) assert.ok(nm.includes(`${N1}.${r}`), `intercom lists ${N1}.${r}: ${JSON.stringify(nm)}`);
  const panes = (JSON.parse(hx(N1, "pane", "list").stdout) as { result: { panes: Array<{ agent?: string; agent_status?: string }> } }).result.panes;
  L("S1 pane list:", panes.length, "panes, agents:", panes.filter((p) => p.agent).length, "status:", panes.map((p) => p.agent_status ?? "-").join(","));
  L("S1 podman stats (5 idle pi):", stats(N1));
  // Take control on a worker pane in the browser
  const { page: pg } = await page();
  const log = trackWs(pg);
  await pg.goto(`${h.url}/#/s/${encodeURIComponent(N1)}`);
  // [lc67] the sidebar has no agent rows any more: "My team" holds the agents, a row opens the drawer, the drawer has the live terminal
  await pg.locator('[data-testid^="side-team-"]').first().waitFor({ timeout: 60_000 });
  const rows = await pg.locator('[data-testid^="side-team-"]').count();
  L("S1 sidebar team rows:", rows);
  const rowPane = (await pg.locator('[data-testid^="side-team-"]').nth(rows - 1).getAttribute("data-testid"))?.replace("side-team-", "");
  await pg.locator('[data-testid^="side-team-"]').nth(rows - 1).click();
  await openOverview(pg); // [lc74] the link to the live terminal lives in the Overview > Technical details
  await openTechnicalDetails(pg);
  await pg.getByTestId("room-drawer-terminal").click();
  await pg.locator('.main [data-testid="take-control"]:not([disabled]), .main [data-testid="release"]').first().waitFor({ timeout: 60_000 });
  await sleep(2500); // the page's fill settles first
  const t0 = Date.now();
  await pg.locator('.main [data-testid="take-control"]').first().click();
  await waitMode(pg, "control");
  L("S1 Take control on worker pane", rowPane, "->control after", Date.now() - t0, "ms; size_source:", /size_source":"(\w+)"/.exec(h.serverLog().split("\n").filter((l) => l.includes("take_control") && l.includes(N1)).at(-1) ?? "")?.[1]);
  assert.equal(await pg.locator(".main .pill-text", { hasText: "Controlling" }).count() > 0, true, "Controlling pill");
  await pg.keyboard.type("hello-live");
  await sleep(1500);
  const txt = await pg.locator(".main .term-wrap .xterm-rows").first().innerText().catch(() => "");
  L("S1 typed text reached the worker pane:", /hello-live/.test(txt));
  assert.ok(/hello-live/.test(txt), "typing in the controlled worker pane shows up");
  void log;
  const took = await stopAndDelete(N1, c);
  L("S1 Stop->container gone", took, "ms; no container, no unit (container/net), no net dir");
  c.close();
});

test("S2: the full team (9 roles + lead = 10 panes): ten Take controls timed, RAM/pids", { timeout: 1_200_000 }, async () => {
  const c = await rawClient(h);
  const { elapsed, final } = await startTeam(N2, proj.p2!, ALL9, c, 600_000);
  L("S2 start->done", elapsed, "ms", JSON.stringify(final));
  assert.equal(final.step, "done");
  assert.deepEqual({ started: final.team?.started, failed: final.team?.failed }, { started: 9, failed: [] });
  let nm: string[] = [];
  for (let i = 0; i < 90; i++) { nm = intercomNames(N2); if ([...ALL9, "lead"].every((r) => nm.includes(`${N2}.${r}`))) break; await sleep(1000); }
  L("S2 intercom names inside:", nm.filter((x) => x.startsWith(N2)).length, "of 10");
  await sleep(20_000); // idle settle
  L("S2 podman stats (10 idle pi):", stats(N2));
  L("S2 sum RSS of all container processes:", rssKb(N2), "kB;", "pids:", ctrx(N2, "/bin/bash", "-c", "ls /proc | grep -c '^[0-9]'").stdout.trim());
  const { page: pg } = await page();
  await pg.goto(`${h.url}/#/s/${encodeURIComponent(N2)}`);
  await pg.locator('[data-testid^="side-team-"]').first().waitFor({ timeout: 90_000 });
  const rows = await pg.locator('[data-testid^="side-team-"]').count();
  L("S2 sidebar team rows:", rows);
  const times: number[] = [];
  for (let i = 0; i < rows; i++) {
    await pg.locator('[data-testid^="side-team-"]').nth(i).click();
    await openOverview(pg); // [lc74] the link to the live terminal lives in the Overview > Technical details
    await openTechnicalDetails(pg);
    await pg.getByTestId("room-drawer-terminal").click();
    await pg.locator('.main [data-testid="take-control"]:not([disabled]), .main [data-testid="release"]').first().waitFor({ timeout: 60_000 });
    await sleep(1800);
    if (await pg.locator('.main [data-testid="release"]').count() > 0) { await pg.locator('.main [data-testid="release"]').first().click(); await waitMode(pg, "observe"); }
    const t0 = Date.now();
    await pg.locator('.main [data-testid="take-control"]').first().click();
    await waitMode(pg, "control");
    times.push(Date.now() - t0);
    await pg.locator('.main [data-testid="release"]').first().click();
    await waitMode(pg, "observe");
  }
  times.sort((a, b) => a - b);
  L("S2 Take control of", times.length, "panes: min", times[0], "median", times[Math.floor(times.length / 2)], "max", times.at(-1), "ms");
  const takes = h.serverLog().split("\n").filter((l) => l.includes('"event":"take_control"') && l.includes(N2));
  L("S2 take_control audit lines:", takes.length, "size_source pty:", takes.filter((l) => l.includes('"size_source":"pty"')).length);
  L("S2 podman stats after the takes:", stats(N2));
  const took = await stopAndDelete(N2, c);
  L("S2 Stop->container gone", took, "ms");
  c.close();
});

test("S3: a web-UI restart MID-RUN: what happens to the in-container `up`; Stop still stops the container", { timeout: 900_000 }, async () => {
  const c = await rawClient(h);
  await catalog(c);
  await gap();
  c.send({ t: "session.new", name: N3, cwd: proj.p3!, team: { roles: ALL9 }, container: true });
  await waitUntil("the team step", () => prog(c, N3).some((p) => p.step === "team"), 300_000);
  // poll the in-container `up` process while the app restarts
  const upCount = (): number => { const r = run(PODMAN, ["exec", "--user", `${UID}:${GID}`, ctrOf(N3), "/bin/bash", "-c", "ps -eo args | grep -E 'herdr-team-full.sh up|timeout -s TERM' | grep -v grep | wc -l"], 15_000); return Number(r.stdout.trim()); };
  const paneN = (): number => { try { return (JSON.parse(hx(N3, "pane", "list").stdout) as { result: { panes: unknown[] } }).result.panes.length; } catch { return -1; } };
  await sleep(4000);
  const before = { up: upCount(), panes: paneN() };
  L("S3 before the restart: up/timeout procs", before.up, "panes", before.panes);
  assert.ok(before.up >= 1, "the in-container up is running when the app restarts");
  const conmons = (): string => run("bash", ["-c", "for p in $(pgrep -x conmon); do echo \"$p:$(tr '\\0' ' ' < /proc/$p/cmdline | grep -o -- '-u [0-9a-f]\\{8\\}' | head -1):$(cut -d/ -f6- /proc/$p/cgroup)\"; done"]).stdout.trim().split("\n").join(" | ");
  L("S3 conmon processes (pid:exec-id:cgroup) before the restart:", conmons());
  const t0 = Date.now();
  const trace: string[] = [];
  let polling = true;
  const poller = (async () => { while (polling) { trace.push(`+${Date.now() - t0}ms up=${upCount()}`); await sleep(500); } })();
  await h.restartApp();
  L("S3 restartApp returned after", Date.now() - t0, "ms");
  for (let i = 0; i < 160 && upCount() > 0; i++) await sleep(1000); // until the in-container up ends by itself (its inner timeout bounds it)
  const endedAt = Date.now() - t0;
  polling = false; await poller;
  L("S3 the in-container up ended by itself", upCount() === 0, "at +", endedAt, "ms after the restart began; panes then:", paneN(), "; app unit restarted, new conmons:", conmons());
  L("S3 trace of in-container up/timeout procs:", trace.join("; "));
  const after1 = { up: upCount(), panes: paneN() };
  L("S3 after the wait: up/timeout procs", after1.up, "panes", after1.panes, "state.json:", existsSync(join(proj.p3!, ".herdr-team", "state.json")));
  // after the restart the app re-adopts the container; Stop through the new app still stops it
  const c2 = await rawClient(h);
  const rows = run("bash", ["-c", "true"]).status;
  void rows;
  await sleep(3000);
  const took = await stopAndDelete(N3, c2);
  L("S3 Stop (new app process) -> container gone", took, "ms; nothing left");
  L("S3 team_start audit:", JSON.stringify(audit("team_start").filter((o) => o.name === N3)));
  c.close(); c2.close();
});

test("S4: a deploy swap of the team dir while the container is starting: execTeam refuses `owner`; S5: the next start after the swap works", { timeout: 900_000 }, async () => {
  const c = await rawClient(h);
  await catalog(c);
  await gap();
  c.send({ t: "session.new", name: N4, cwd: proj.p4!, team: { roles: SMALL }, container: true });
  await waitUntil("the container of S4", () => ctrOf(N4) !== "", 120_000);
  deploy(); // the REAL rename swap of the mounted team dir: the container keeps the OLD inode
  L("S4 team dir swapped (real deploy-team-setup.sh) right after the container appeared");
  await waitUntil("S4 done/failed", () => fin(c, N4) !== undefined, 300_000);
  const f = fin(c, N4)!;
  const refused = audit("container_team_exec_refused").filter((o) => o.name === N4);
  L("S4 final:", JSON.stringify(f), "audit container_team_exec_refused:", JSON.stringify(refused), "team_start:", JSON.stringify(audit("team_start").filter((o) => o.name === N4)));
  assert.ok(refused.some((o) => o.code === "owner"), `the owner refusal is audited: ${JSON.stringify(refused)}`);
  assert.ok(f.team && f.team.started === 0, "no worker started");
  await stopAndDelete(N4, c);
  const c5 = await rawClient(h);
  const r5 = await startTeam(N5, proj.p5!, SMALL, c5);
  L("S5 start after the swap:", JSON.stringify(r5.final), "in", r5.elapsed, "ms");
  assert.equal(r5.final.team?.started, 4);
  await stopAndDelete(N5, c5);
  c.close(); c5.close();
  void readdirSync;
});
