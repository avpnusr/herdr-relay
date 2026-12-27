// E2E for container sessions ([lc35] T20): the web UI against a session that runs in a REAL rootless Podman container (the real image, the real
// systemd user manager, the real policy proxy), driven through the real browser. Throwaway names only: sessions `webui-test-<run id>-e2e<alnum>`,
// containers/units `herdr-webui-webui-test-...`, temp dirs under os.tmpdir(); NO real credential anywhere (every credentials path is a temp fixture with a
// FAKE value; the real pi INSTALL and node are mounted read-only because they are code, not secrets). The harness app has alertIgnoreSessions [] and its own
// HOME, so nothing of the owner's data dir is read or written. The tests run IN ORDER and share one container session (maxSessions is 1 on purpose).
// SKIPS with one clear line when podman, the image (TEST_CONTAINER_IMAGE, default localhost/herdr-webui-agent), systemd or the real pi install is missing.
// Run from a build copy: see docs/e2e.md ("Container sessions").
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, PREFIX, rawClient, sleep, startHarness, takeControl, trackWs, waitMode, waitUntil, type Harness, type RawClient } from "./harness.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const IMAGE = process.env.TEST_CONTAINER_IMAGE ?? "localhost/herdr-webui-agent";
const PODMAN = process.env.TEST_PODMAN_BIN ?? "/usr/bin/podman";
const REAL_HOME = homedir();
const REAL_PI = join(REAL_HOME, ".pi", "agent");
const run = (bin: string, args: string[]) => spawnSync(bin, args, { encoding: "utf8" });
const sh = (cmd: string, args: string[]): string => run(cmd, args).stdout.trim();

let h: Harness;
let skipWhy = "";
let base = ""; // the credential fixtures live under this temp dir
let rbase = ""; // the roots dir (a SEPARATE temp dir: the forbidden table refuses a project below the grandparent of the bridge dir)
let roots = "";
let proj = "";
let projReal = "";
let name = ""; // the one container session of the run
let tabHash = ""; // the route of its lead tab
const contexts: BrowserContext[] = [];
const clients: RawClient[] = [];
const decoys: Server[] = [];

/** `before` gate: everything the container feature needs on THIS host, one skip line otherwise. */
function probe(): string {
  if (run(PODMAN, ["info", "--format", "{{.Host.Security.Rootless}}"]).stdout.trim() !== "true") return "podman missing or not rootless";
  if (run(PODMAN, ["image", "exists", IMAGE]).status !== 0) return `the image ${IMAGE} does not exist: build it with deploy/containers/build.sh`;
  if (run("systemctl", ["--user", "show", "-p", "Version", "--value"]).status !== 0) return "no systemd --user manager";
  if (!existsSync(join(REAL_PI, "install", "current-version")) || !existsSync(join(REAL_PI, "bin", "pi")) || !existsSync(join(REAL_PI, "extensions", "quota-guard"))) return "no pi install to mount read-only (code only)";
  if (!existsSync(join(REAL_HOME, ".local", "share", "pi-node", "current", "bin", "node"))) return "no pi-managed node to mount read-only";
  const uid = process.getuid?.() ?? 0;
  const ctl = (() => { try { return readFileSync(`/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/cgroup.controllers`, "utf8").trim().split(/\s+/); } catch { return []; } })();
  if (!["cpu", "memory", "pids"].every((c) => ctl.includes(c))) return "cgroup v2 cpu/memory/pids are not delegated to the user manager (the pre-flight would answer `cgroup`)";
  try { accessSync("/dev/shm", fsConstants.W_OK); } catch { return "/dev/shm is not writable: the short harness layout (HOME under /dev/shm) is not available"; }
  return "";
}

before(async () => {
  skipWhy = probe();
  if (skipWhy !== "") return;
  base = mkdtempSync(join("/tmp", "hspike-e2e-")); // /tmp on purpose: the project and credential fixtures must NOT lie under a dot-dir of $HOME (the forbidden table)
  chmodSync(base, 0o700);
  rbase = mkdtempSync(join("/tmp", "hspike-e2e-roots-"));
  roots = rbase;
  proj = join(roots, "proj1");
  mkdirSync(proj, { recursive: true });
  for (const c of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-q", "--allow-empty", "-m", "init"]]) assert.equal(run("git", ["-C", proj, ...c]).status, 0);
  projReal = realpathSync(proj);
  // credentials: EVERY path a temp fixture with FAKE values (a guard below refuses anything under the real home)
  const pi = join(base, "piagent");
  mkdirSync(join(pi, "extensions"), { recursive: true });
  mkdirSync(join(pi, "bin"), { recursive: true });
  for (const e of ["quota-guard", "usage-export"]) cpSync(join(REAL_PI, "extensions", e), join(pi, "extensions", e), { recursive: true });
  copyFileSync(join(REAL_PI, "extensions", "herdr-agent-state.ts"), join(pi, "extensions", "herdr-agent-state.ts"));
  for (const b of ["pi", "fd", "rg"]) if (existsSync(join(REAL_PI, "bin", b))) { copyFileSync(join(REAL_PI, "bin", b), join(pi, "bin", b)); chmodSync(join(pi, "bin", b), 0o755); }
  writeFileSync(join(pi, "auth.json"), JSON.stringify({ "ollama-cloud": { type: "api_key", key: "fake-ollama-0000" } }), { mode: 0o600 });
  mkdirSync(join(base, "cred", "b", "bridge", "node_modules"), { recursive: true });
  mkdirSync(join(base, "tok"), { mode: 0o700 }); // its own dir: the overlap check treats the token file's PARENT as a protected tree
  writeFileSync(join(base, "tok", "claude-token"), "fake-claude-token-0000\n", { mode: 0o600 });
  mkdirSync(join(base, "keys"), { mode: 0o700 });
  mkdirSync(join(base, "agent"), { mode: 0o700 });
  const containers = {
    enabled: true, podmanBin: PODMAN, podmanHome: REAL_HOME, image: IMAGE, roots: [roots], maxSessions: 1,
    limits: { memory: "512m", cpus: 1, pids: 512 },
    credentials: { piAgentFrom: pi, piInstallDir: join(REAL_PI, "install"), nodeDir: join(REAL_HOME, ".local", "share", "pi-node"), bridgeDir: join(base, "cred", "b", "bridge"), claudeTokenFile: join(base, "tok", "claude-token"), keyDir: join(base, "keys") },
    signingAgentDir: join(base, "agent"),
    allow: [{ host: "example.com", ports: [443], proto: "tls" }],
  };
  for (const p of [containers.credentials.piAgentFrom, containers.credentials.claudeTokenFile, containers.credentials.keyDir, containers.signingAgentDir]) {
    assert.ok(!p.startsWith(`${REAL_HOME}/`), `a test credentials path lies under the real home: ${p}`);
  }
  h = await startHarness({ unit: true, shortBase: true, config: { containers } }); // unit mode = the production shape (NoNewPrivileges, TasksMax, MemoryMax) and restartApp()
  // the usage cache the app mounts read-only lives under ITS data dir (the harness HOME)
  mkdirSync(join(h.home, ".local", "share", "herdr-webui", "container-assets", "usage-cache"), { recursive: true, mode: 0o700 });
});

const containerNames = (): string[] => run(PODMAN, ["ps", "-a", "--filter", `name=herdr-webui-${PREFIX}`, "--format", "{{.Names}}"]).stdout.split("\n").filter(Boolean);

after(async () => {
  // the harness only knows host sessions: stop the container sessions through the product path, then sweep what is left by name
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
    if (units.length) run("systemctl", ["--user", "reset-failed", ...units]); // ONLY our units: a bare reset-failed would clear the owner's real failed services
  }
  for (const s of decoys) s.close();
  await h?.stop();
  if (base) rmSync(base, { recursive: true, force: true });
  if (rbase) rmSync(rbase, { recursive: true, force: true });
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (clients.length) clients.pop()!.close();
});

/** Host processes (NOT container ones: a container's herdr shows up in the host /proc with the same cmdline but a 2-field NSpid) running `herdr --session <name> server`. */
function hostServers(n: string): string[] {
  return run("pgrep", ["-f", `herdr --session ${n} server`]).stdout.split("\n").filter(Boolean).filter((pid) => {
    try { return (/^NSpid:\s*(.*)$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? "").trim().split(/\s+/).length === 1; } catch { return false; }
  });
}
const ctrOf = (): string => run(PODMAN, ["ps", "-a", "--filter", `label=herdr-webui.session=${name}`, "--format", "{{.Names}}"]).stdout.trim();
const dataDir = (): string => join(h.home, ".local", "share", "herdr-webui");
const modeFile = (): string => join(dataDir(), "session-backends.json");
const skipped = (t: { skip(m?: string): void }): boolean => { if (skipWhy !== "") { t.skip(skipWhy); return true; } return false; };

async function client(): Promise<RawClient> { const c = await rawClient(h); clients.push(c); return c; }
const progress = (c: RawClient, n: string) => c.msgs.filter((m) => m.t === "session.progress" && m.name === n) as unknown as { step: string; code?: string; why?: string; container?: true }[];
const finalOf = (c: RawClient, n: string) => progress(c, n).find((p) => p.step === "done" || p.step === "failed");
const finished = async (c: RawClient, n: string, ms = 120_000) => { await waitUntil(`progress done/failed for ${n}`, () => finalOf(c, n) !== undefined, ms); return finalOf(c, n)!; };
const gap = () => sleep(2400); // the lifecycle has a global 2 s cooldown between operations
/** Stop, and wait until the OPERATION is over, not only the container gone: a Start or Delete sent while a Stop is in flight is refused `busy`. */
async function stopAndWait(c: RawClient): Promise<void> {
  const stops = (): number => h.serverLog().split("\n").filter((l) => l.includes('"event":"session_stop"') && l.includes(name)).length;
  const n = stops();
  c.send({ t: "session.stop", name, typedName: name });
  await waitUntil(`the stop of ${name} to finish`, () => stops() > n, 90_000).catch((e: Error) => { throw new Error(`${e.message} | replies: ${JSON.stringify(c.msgs.filter((m) => m.t === "error"))}`); });
  assert.equal(ctrOf(), "", "the container is gone");
}

async function open(): Promise<Page> {
  const p = await openPage(h, true, { width: 1400, height: 850 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(30_000);
  return p.page;
}
const pane = (page: Page) => page.locator(".main .term-wrap .xterm-rows").first();
/** The text of the terminal, polled until `re` matches. */
async function screenMatch(page: Page, re: RegExp, timeout = 30_000): Promise<string> {
  const end = Date.now() + timeout;
  let last = "";
  while (Date.now() < end) { last = await pane(page).innerText({ timeout: 5000 }).catch(() => ""); if (re.test(last)) return last; await sleep(250); }
  throw new Error(`the screen never matched ${re}; last:\n${last.slice(-700)}`);
}
/** Runs a command in the agent pane's pi through its `!` bash escape (the agent pane is the only pane); markers `E2E:<key>=<value>` are read back. */
async function bang(page: Page, cmd: string, until: RegExp, ms = 45_000): Promise<string> {
  // keystrokes typed right after a pane re-render (the fill resize, the previous command's output) are sometimes DROPPED (the leading `!bash /tmp/` is gone and the
  // rest is submitted as a prompt: "No API key found"): check that the WHOLE command is in the editor before Enter, else clear it and type again
  const squash = (t: string): string => t.replace(/\s+/g, "");
  const want = squash(`!${cmd}`);
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.locator(".main .term-wrap").first().click();
    await page.keyboard.press("Control+u"); // drop anything half-typed from a lost attempt
    await sleep(300);
    await page.keyboard.type(`!${cmd}`);
    await sleep(500);
    if (squash(await pane(page).innerText({ timeout: 5000 }).catch(() => "")).includes(want)) break;
  }
  await page.keyboard.press("Enter");
  for (let i = 0; i < 3; i++) { // Enter is consumed when the typed `!cmd` has left the editor (the transcript shows `$ cmd`); a lost Enter is pressed again
    await sleep(700);
    if (!squash(await pane(page).innerText({ timeout: 5000 }).catch(() => "")).includes(want)) break;
    await page.keyboard.press("Enter");
  }
  return screenMatch(page, until, ms);
}
const markers = (screen: string): Record<string, string> => Object.fromEntries([...screen.matchAll(/E2E:([a-z0-9_]+)=(\S*)/g)].map((m) => [m[1]!, m[2]!]));
async function openTab(): Promise<Page> {
  const page = await open();
  const log = trackWs(page);
  await page.goto(`${h.url}/${tabHash}`);
  try {
    await page.locator(".main .term-wrap").first().waitFor();
    await page.locator('.main [data-testid="take-control"]:not([disabled]), .main [data-testid="release"]').first().waitFor();
  } catch (e) {
    const head = await page.locator(".main").first().innerText().catch(() => "(no .main)");
    const msgs = log.received.filter((m) => /^term\.|error|tree/.test(String(m.t))).slice(-8).map((m) => JSON.stringify(m).slice(0, 160));
    throw new Error(`${(e as Error).message.split("\n")[0]} | main: ${head.replace(/\s+/g, " ").slice(0, 300)} | ws: ${msgs.join(" ; ")} | audit: ${h.serverLog().split("\n").filter((l) => /stream|term|container|refus/.test(l)).slice(-6).join(" ")}`);
  }
  return page;
}

// ---------------------------------------------------------------------------------------------------------------------------------------

test("forbidden directories (checked BEFORE any container session exists: the cap answers first otherwise): outside roots, a symlink escaping roots, $HOME, a dir containing the checkout -> the fixed `root` refusal, no container", { timeout: 300_000 }, async (t) => {
  if (skipped(t)) return;
  const outside = mkdtempSync(join(base, "outside-"));
  symlinkSync(outside, join(roots, "escape"));
  let nIdx = 0;
  const k = await client();
  const rows: [string, string][] = [["outside roots", outside], ["a symlink escaping roots", join(roots, "escape")], ["$HOME", h.home], ["a dir containing the checkout", resolve(REPO, "..")]];
  for (const [label, dir] of rows) {
    const n = `${PREFIX}${"xzvw"[nIdx++]}`;
    await gap();
    k.send({ t: "session.new", name: n, cwd: dir, container: true });
    const r = await finished(k, n, 60_000);
    assert.equal(r.step, "failed", `${label}: ${JSON.stringify(progress(k, n))}`);
    assert.equal(r.code, "bad_request", `${label}: ${JSON.stringify(progress(k, n))}`);
    // the lifecycle's own path check refuses a symlinked cwd BEFORE the container rules (a bare bad_request with the resolved path, no `why`): both are refusals, neither starts anything
    if (label !== "a symlink escaping roots") assert.equal(r.why, "root", `${label}: the fixed root refusal: ${JSON.stringify(progress(k, n))}`);
    assert.equal(run(PODMAN, ["ps", "-a", "--filter", `label=herdr-webui.session=${n}`, "--format", "{{.Names}}"]).stdout.trim(), "", `${label}: no container`);
    assert.equal(run("systemctl", ["--user", "list-units", "--all", "--no-legend", `herdr-webui-${n}-*`]).stdout.trim(), "", `${label}: no unit`);
  }
});

test("create from the dialog: tick 'Run in a container' -> progress reaches done, the sidebar row carries the container tag, podman shows ONE container with both labels and its unit is active, the mode file holds the entry", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  name = `${PREFIX}c`; // SHORT (21 chars): <dataDir>/r/<8hex>/herdr/sessions/<name>/herdr-client.sock must stay <= 107 chars (the harness HOME is /dev/shm/hXXXXXX)
  // the pre-flight must pass on this host (a failure names the fixed `why` token): asked over the read-only ws message
  const probeC = await client();
  probeC.send({ t: "containers.status" });
  await waitUntil("the containers answer", () => probeC.msgs.some((m) => m.t === "containers"), 30_000);
  const st = (probeC.msgs.find((m) => m.t === "containers") as unknown as { status: { enabled: boolean; ok: boolean; why?: string } }).status;
  assert.deepEqual({ enabled: st.enabled, ok: st.ok, why: st.why }, { enabled: true, ok: true, why: undefined }, `the pre-flight must pass: ${JSON.stringify(st)}`);
  const page = await open();
  const log = trackWs(page);
  await h.openWorkspace(page);
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(proj);
  await dlg.getByLabel("Session name").fill(name);
  await dlg.getByTestId("new-container").waitFor({ timeout: 30_000 }); // the box appears only when the pre-flight passes
  await dlg.getByTestId("new-container").check();
  await gap();
  await dlg.getByTestId("new-session-submit").click();
  try {
    await waitUntil("the dialog to close", async () => (await page.getByTestId("new-session-dialog").count()) === 0, 150_000);
  } catch (e) {
    const dlgText = await page.getByTestId("new-session-dialog").innerText().catch(() => "(no dialog)");
    throw new Error(`${(e as Error).message} | dialog: ${dlgText.replace(/\s+/g, " ").slice(0, 300)} | progress: ${JSON.stringify(log.received.filter((m) => m.t === "session.progress").slice(-4))} | audit: ${h.serverLog().split("\n").filter((l) => /container|session_|git|refus/.test(l)).slice(-8).join(" ")} | units: ${run("systemctl", ["--user", "list-units", "--all", "--no-legend", `herdr-webui-${name}*`]).stdout.trim().slice(0, 300)}`);
  }
  const steps = log.received.filter((m) => m.t === "session.progress" && m.name === name).map((m) => m.step as string);
  assert.equal(steps.at(-1), "done", `progress: ${steps.join(",")} | audit: ${h.serverLog().split("\n").filter((l) => /container|session_new/.test(l)).slice(-6).join(" ")}`);
  await waitUntil("the route of the new session", async () => decodeURIComponent(await page.evaluate(() => location.hash)) === `#/s/${name}/room`, 30_000); // the new session opens in its room [lc63 T6]
  // the terminals are the explicit entry: the later cases open the lead tab
  await page.goto(`${h.url}/#/s/${encodeURIComponent(name)}/terminals`);
  await waitUntil("the lead tab", async () => decodeURIComponent(await page.evaluate(() => location.hash)).startsWith(`#/s/${name}/t/`), 30_000);
  tabHash = await page.evaluate(() => location.hash);
  await page.locator(`[data-testid="session-row"][data-session="${name}"]`).waitFor();
  assert.equal(await page.locator(`[data-testid="session-row"][data-session="${name}"] [data-testid="container-tag"]`).count(), 1, "the sidebar row carries the container tag");
  const ctrs = run(PODMAN, ["ps", "-a", "--filter", `label=herdr-webui.session=${name}`, "--format", '{{.Names}}|{{index .Labels "herdr-webui.session"}}|{{index .Labels "herdr-webui.instance"}}']).stdout.trim().split("\n").filter(Boolean);
  assert.equal(ctrs.length, 1, `exactly one container: ${ctrs.join(";")}`);
  const [cname, sessLabel, instLabel] = ctrs[0]!.split("|");
  assert.match(cname!, new RegExp(`^herdr-webui-${name}-[0-9a-f]{8}$`));
  assert.equal(sessLabel, name, "the session label");
  assert.match(instLabel!, /^[0-9a-f]{8}$/, "the instance label");
  assert.equal(sh("systemctl", ["--user", "is-active", `${cname}.service`]), "active", "the container unit is active");
  const modes = JSON.parse(readFileSync(modeFile(), "utf8")) as { sessions: Record<string, { backend: string; dir: string }> };
  assert.equal(modes.sessions[name]?.backend, "podman", "the mode file holds the entry");
  assert.equal(modes.sessions[name]?.dir, projReal);
  assert.ok(!(name in h.sessionList()), "the container session is NOT in the real herdr config root's list");
  assert.deepEqual(hostServers(name), [], "no host herdr server process for the session");
});

test("works like a session: the pane streams, Take control + typing (!echo E2E-42), the filled terminal size equals the container pty, Reply reaches the agent", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  const page = await open();
  const log = trackWs(page);
  await page.goto(`${h.url}/${tabHash}`);
  await page.locator(".main .term-wrap").first().waitFor();
  try { await page.locator('.main [data-testid="take-control"]:not([disabled]), .main [data-testid="release"]').first().waitFor(); } catch (e) {
    const head = await page.locator(".main").first().innerText().catch(() => "(no .main)");
    const msgs = log.received.filter((m) => /^term\.|error|tree/.test(String(m.t))).slice(-8).map((m) => JSON.stringify(m).slice(0, 160));
    throw new Error(`${(e as Error).message.split("\n")[0]} | main: ${head.replace(/\s+/g, " ").slice(0, 300)} | ws: ${msgs.join(" ; ")} | audit: ${h.serverLog().split("\n").filter((l) => /stream|term|container|refus/.test(l)).slice(-6).join(" ")}`);
  }
  // let the page's fill settle first: every term.resize it sent must have been applied by the server (one `fit_resize` audit line each) and no new one for 1.5 s; typing into a pane that is still being refitted loses keystrokes
  const fits = (): number => h.serverLog().split("\n").filter((l) => l.includes('"event":"fit_resize"') && l.includes(name)).length;
  const sentN = (): number => log.sent.filter((m) => m.t === "term.resize").length;
  let stableSince = Date.now(), lastN = -1;
  await waitUntil("the page's fill resizes to be applied and quiet", () => { const n = sentN(); if (n !== lastN) { lastN = n; stableSince = Date.now(); } return n > 0 && fits() >= n && Date.now() - stableSince > 1500; }, 30_000);
  await takeControl(page);
  const screen = await bang(page, "echo E2E-$((6*7)); echo E2E:size=$(stty size < /proc/$PPID/fd/0 | tr ' ' x)", /E2E:size=\d+x\d+/);
  assert.match(screen, /E2E-42/, "typed through the web UI, executed in the container");
  const [rows, cols] = markers(screen).size!.split("x").map(Number);
  const resize = log.sent.filter((m) => m.t === "term.resize").at(-1) as { cols: number; rows: number } | undefined;
  assert.ok(resize, "the page sent a resize (fill mode)");
  assert.deepEqual({ cols, rows }, { cols: resize!.cols, rows: resize!.rows }, `the pty size inside the container equals the size the page applied (resizes sent: ${JSON.stringify(log.sent.filter((m) => m.t === "term.resize"))}; control starts: ${h.serverLog().split("\n").filter((l) => /take_control|fit_resize/.test(l) && l.includes(name)).join(" ")})`);
  // the REAL pty size reached Take control (not the estimate): the audit line of the control start says where the size came from
  const take = h.serverLog().split("\n").find((l) => l.includes('"event":"take_control"') && l.includes(name)) ?? ""; // the FIRST control start (later ones reuse the applied size)
  assert.match(take, /"size_source":"pty"/, `Take control used the container's REAL pty size: ${take}`);
  // Reply: the agent pane (the real pi of the image, no model, no network) reports idle through herdr-agent-state
  await page.locator('.main [data-testid="release"]').first().click();
  await waitMode(page, "observe");
  await page.locator('[data-testid="pane-reply"]').first().waitFor({ timeout: 60_000 });
  await page.locator('[data-testid="pane-reply"]').first().click();
  await page.getByTestId("reply-text").fill("hello from the e2e");
  await sleep(1800);
  await page.getByTestId("reply-send").click();
  await waitUntil("prompt_sent in the audit log", () => h.serverLog().split("\n").some((l) => l.includes('"event":"prompt_sent"') && l.includes(name)), 30_000);
  await screenMatch(page, /hello from the e2e|No API key|No models/, 30_000);
});

test("isolation seen from INSIDE the pane: only `agent` in /home, no ~/.ssh, the project writable but .git/hooks and .git/config read-only, the usage cache read-only, no uploads dir, uid = host uid, read-only rootfs; no token in the audit log or the web UI's environment", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  writeFileSync(join(proj, "iso.sh"), [
    'echo "E2E:home=$(ls /home | tr "\\n" "+")"',
    'echo "E2E:ssh=$(test -e ~/.ssh && echo present || echo absent)"',
    `echo "E2E:projw=$(touch ${projReal}/w.txt 2>/dev/null && echo rw || echo ro)"`,
    `echo "E2E:hooks=$(touch ${projReal}/.git/hooks/x 2>/dev/null && echo rw || echo ro)"`,
    `echo "E2E:gitcfg=$(sh -c 'echo x >> ${projReal}/.git/config' 2>/dev/null && echo rw || echo ro)"`,
    'echo "E2E:usage=$(touch /opt/hw/usage-cache/x 2>/dev/null && echo rw || echo ro)"',
    'echo "E2E:uploads=$(ls -d ~/.local/share/herdr-webui 2>/dev/null | wc -l)"',
    'echo "E2E:uid=$(id -u)"',
    'echo "E2E:usr=$(touch /usr/x 2>/dev/null && echo rw || echo ro)"',
    'echo "E2E:token=$(test -n "$CLAUDE_CODE_OAUTH_TOKEN" && echo set || echo unset)"',
    'echo "E2E:end=1"',
  ].join("\n"));
  const page = await openTab();
  await takeControl(page);
  const m = markers(await bang(page, `bash ${projReal}/iso.sh`, /E2E:end=1/));
  assert.deepEqual({ home: m.home, ssh: m.ssh, projw: m.projw, hooks: m.hooks, gitcfg: m.gitcfg, usage: m.usage, uploads: m.uploads, uid: m.uid, usr: m.usr },
    { home: "agent+", ssh: "absent", projw: "rw", hooks: "ro", gitcfg: "ro", usage: "ro", uploads: "0", uid: String(process.getuid!()), usr: "ro" }, JSON.stringify(m));
  assert.equal(m.token, "set", "the fake token reaches the container's environment by design (a mounted credential)");
  assert.ok(!h.serverLog().includes("fake-claude-token-0000"), "the token never reaches the audit log / the app's output");
  assert.ok(!readFileSync(`/proc/${h.serverPid}/environ`, "utf8").includes("fake-claude-token"), "the web UI process's environment never holds the token");
  assert.ok(!sh("ps", ["-eo", "args"]).includes("fake-claude-token"), "the token is on no command line");
});

test("network: a non-allowlisted host fails from inside and the PROXY's journal has the refusal; an allowlisted host answers; the host's addresses and raw TCP/DNS are unreachable", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  writeFileSync(join(proj, "net.sh"), [
    'echo "E2E:deny=$(curl -sS -m 8 -o /dev/null -w "%{http_code}" https://example.org 2>/dev/null || echo fail)"',
    'echo "E2E:allow=$(curl -sS -m 15 -o /dev/null -w "%{http_code}" https://example.com 2>/dev/null || echo fail)"',
    'echo "E2E:raw=$(curl -sS -m 3 --noproxy "*" -o /dev/null -w "%{http_code}" http://203.0.113.9/ 2>/dev/null || echo fail)"',
    `echo "E2E:ui=$(curl -sS -m 3 --noproxy "*" -o /dev/null -w "%{http_code}" http://127.0.0.1:${new URL(h.url).port}/ 2>/dev/null || echo fail)"`,
    'echo "E2E:dns=$(getent hosts example.com | wc -l)"',
    'echo "E2E:end=2"',
  ].join("\n"));
  const page = await openTab();
  await takeControl(page);
  const m = markers(await bang(page, `bash ${projReal}/net.sh`, /E2E:end=2/));
  assert.match(m.deny ?? "", /^(000)?fail$/, `a non-allowlisted host must fail: ${JSON.stringify(m)}`);
  assert.match(m.allow ?? "", /^(200|301|302|403|404)$/, `the allowlisted host answers through the proxy: ${JSON.stringify(m)}`);
  assert.match(m.raw ?? "", /^(000)?fail$/, "a raw connection to another address fails (no network)");
  assert.match(m.ui ?? "", /^(000)?fail$/, "the web UI's own port is unreachable from inside");
  assert.equal(m.dns, "0", "no DNS from inside");
  const j = run("journalctl", ["--user", "-u", `herdr-webui-${name}-*-net.service`, "--no-pager", "-o", "cat"]).stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { session: string; host: string; why: string });
  const refused = j.find((l) => l.host === "example.org");
  assert.ok(refused, `the proxy journal names the refused host: ${JSON.stringify(j)}`);
  assert.equal(refused!.why, "host");
  assert.equal(refused!.session, name);
});

test("the planted symlink (the reach proof): replacing herdr.sock from inside with an absolute symlink to a decoy HOST socket never makes the web UI connect to the decoy", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  const decoyDir = mkdtempSync(join(base, "decoy-"));
  const decoy = join(decoyDir, "decoy.sock");
  let hits = 0;
  const srv = createServer((s) => { hits++; s.destroy(); });
  decoys.push(srv);
  await new Promise<void>((r) => srv.listen(decoy, r));
  const page = await openTab();
  await takeControl(page);
  await bang(page, `cd /cfg/herdr/sessions/${name} && mv herdr.sock real.sock && ln -s ${decoy} herdr.sock && echo E2E:planted=1`, /E2E:planted=1/);
  const sessDir = join(dataDir(), "container-sessions", name, "cfg", "herdr", "sessions", name);
  await waitUntil("the planted link on the host side", () => { try { return readdirSync(sessDir).includes("real.sock"); } catch { return false; } }, 15_000);
  await bang(page, "echo E2E:alive=1", /E2E:alive=1/).catch(() => undefined); // the stream keeps going (the pinned reach), the hub keeps polling
  await sleep(6000);
  assert.equal(hits, 0, "the decoy host socket received NO connection from any host process");
  await bang(page, `cd /cfg/herdr/sessions/${name} && rm herdr.sock && mv real.sock herdr.sock && echo E2E:restored=1`, /E2E:restored=1/).catch(() => undefined); // put it back for the later rows
  await waitUntil("herdr.sock is the real socket again (the echoed command alone proves nothing)", () => { try { return !lstatSync(join(sessDir, "herdr.sock")).isSymbolicLink(); } catch { return false; } }, 30_000);
});

test("the web UI restarts: the running container is re-adopted, listed running, and a second Start answers `exists`", { timeout: 300_000 }, async (t) => {
  if (skipped(t)) return;
  const before = ctrOf();
  assert.ok(before, "the container exists");
  const netState = (): string => { // the net unit(s) of THIS session: name + MainPID (a restarted proxy would have a new pid)
    const us = run("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${name}-*-net.service`]).stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    return us.map((u) => `${u} ${sh("systemctl", ["--user", "is-active", u!])} ${run("systemctl", ["--user", "show", "-p", "MainPID", "--value", u!]).stdout.trim()}`).join(";");
  };
  const netBefore = netState();
  assert.match(netBefore, /-net\.service active \d+$/, `the net unit is running before the restart: ${netBefore}`);
  await h.restartApp(); // the app's own unit (production shape); the containers and the net unit are separate units and keep running
  assert.equal(ctrOf(), before, "the container survived the web UI restart");
  assert.equal(netState(), netBefore, "the net unit kept running through the web UI restart (same unit, same pid)");
  const page = await open();
  await h.openWorkspace(page);
  try {
    await page.locator(`[data-testid="session-row"][data-session="${name}"][data-state="running"]`).waitFor({ timeout: 60_000 });
  } catch (e) {
    const rows = await page.locator('[data-testid="session-row"]').evaluateAll((els) => els.map((x) => `${x.getAttribute("data-session")}:${x.getAttribute("data-state")}`));
    const c2 = await client();
    c2.send({ t: "containers.status" });
    await sleep(1500);
    throw new Error(`${(e as Error).message.split("\n")[0]} | rows: ${rows.join(",")} | status: ${JSON.stringify(c2.msgs.find((m) => m.t === "containers"))} | ctr: ${ctrOf()} units: ${run("systemctl", ["--user", "list-units", "--all", "--no-legend", `herdr-webui-${name}*`]).stdout.trim().replace(/\s+/g, " ").slice(0, 300)} | audit: ${h.serverLog().split("\n").filter((l) => /container|adopt|reconcile|session_/.test(l)).slice(-8).join(" ")}`);
  }
  assert.equal(await page.locator(`[data-testid="session-row"][data-session="${name}"] [data-testid="container-tag"]`).count(), 1, "re-adopted and tagged");
  const k = await client();
  await gap();
  k.send({ t: "session.start", name });
  const r = await finished(k, name, 60_000);
  assert.equal(r.step, "failed");
  assert.equal(r.code, "exists", `a second Start of a running container session: ${JSON.stringify(progress(k, name))}`);
  assert.equal(ctrOf(), before, "still the same container");
  await page.goto(`${h.url}/${tabHash}`);
  await page.locator(".main .term-wrap").first().waitFor();
  await screenMatch(page, /./, 20_000); // the pane streams again after the restart
});

test("stop, start, refusals: Stop removes the container; Start creates a NEW container on the same session dir; a corrupt mode file (read at app start) refuses Start; the app never starts the session on the host", { timeout: 600_000 }, async (t) => {
  if (skipped(t)) return;
  const before = ctrOf();
  assert.ok(before, "the container exists");
  const k = await client();
  await gap();
  await stopAndWait(k);
  assert.notEqual(sh("systemctl", ["--user", "is-active", `${before}.service`]), "active", "the container unit is down");
  assert.deepEqual(hostServers(name), [], "no host server was started in its place");
  await gap();
  k.send({ t: "session.start", name });
  // the whole Start, not only the new container: the Stop below is refused `busy` while this Start is still in flight
  assert.equal((await finished(k, name, 150_000)).step, "done", `Start: ${JSON.stringify(progress(k, name))}`);
  assert.ok(ctrOf() !== "" && ctrOf() !== before, `a NEW container (a new random suffix): ${ctrOf()}`);
  const sessDir = join(dataDir(), "container-sessions", name, "cfg", "herdr", "sessions", name);
  assert.ok(existsSync(join(sessDir, "session.json")), "the session state (the mounted dir) survived: herdr restores the workspaces from it");
  // refusal: with the container stopped and the mode file CORRUPT at app start, Start fails closed and nothing starts
  await gap();
  await stopAndWait(await client());
  const good = readFileSync(modeFile());
  writeFileSync(modeFile(), "{ not json", { mode: 0o600 });
  try {
    await h.restartApp(); // the mode file is read when the app starts
    await gap();
    const k2 = await client();
    k2.send({ t: "session.start", name });
    const r = await finished(k2, name, 60_000);
    assert.equal(r.step, "failed", "a corrupt mode file refuses Start");
    assert.equal(ctrOf(), "", "no container");
    assert.deepEqual(hostServers(name), [], "and no host server");
  } finally { writeFileSync(modeFile(), good, { mode: 0o600 }); }
  await h.restartApp();
  await gap();
  const k3 = await client();
  k3.send({ t: "session.start", name });
  assert.equal((await finished(k3, name, 150_000)).step, "done", "with the file restored Start works again");
});

test("the cap and the limits: a second container session answers the cap (maxSessions 1); the configured memory/cpus/pids and the read-only rootfs are really on the container", { timeout: 300_000 }, async (t) => {
  if (skipped(t)) return;
  const k = await client();
  mkdirSync(join(roots, "proj2"), { recursive: true });
  const n2 = `${PREFIX}y`;
  await gap();
  k.send({ t: "session.new", name: n2, cwd: join(roots, "proj2"), container: true });
  const r2 = await finished(k, n2, 60_000);
  assert.equal(r2.step, "failed");
  assert.ok(r2.code === "limit" || r2.why === "cap", `the cap: ${JSON.stringify(r2)}`);
  const c = ctrOf();
  const ins = (JSON.parse(run(PODMAN, ["inspect", c]).stdout) as { HostConfig: { Memory: number; NanoCpus: number; PidsLimit: number; ReadonlyRootfs: boolean } }[])[0]!.HostConfig;
  assert.deepEqual({ mem: ins.Memory, cpus: ins.NanoCpus, pids: ins.PidsLimit, ro: ins.ReadonlyRootfs }, { mem: 512 * 1024 * 1024, cpus: 1_000_000_000, pids: 512, ro: true });
});

test("Delete: the session dir, the mode entry (last), the agent home, the env file, the proxy dir and both units are gone; podman and systemd are clean", { timeout: 240_000 }, async (t) => {
  if (skipped(t)) return;
  const k = await client();
  await gap();
  await stopAndWait(k);
  await gap();
  k.send({ t: "session.delete", name, typedName: name });
  await waitUntil("the mode entry to be gone", () => { try { return !(name in (JSON.parse(readFileSync(modeFile(), "utf8")) as { sessions: object }).sessions); } catch { return true; } }, 60_000);
  const d = dataDir();
  for (const p of [join(d, "container-sessions", name), join(d, "container-agents", name), join(d, "container-env", `${name}.env`)]) assert.equal(existsSync(p), false, `${p} is gone`); assert.deepEqual(existsSync(join(d, "container-net")) ? readdirSync(join(d, "container-net")).filter((e) => !e.startsWith(".")) : [], [], "container-net (hex-keyed proxy dirs) holds no entries");
  assert.equal(ctrOf(), "", "no container left");
  const units = run("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${name}-*`]).stdout.trim();
  assert.equal(units, "", `no unit left: ${units}`);
});
