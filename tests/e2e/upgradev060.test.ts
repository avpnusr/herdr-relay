// [lc130-t3] Upgrade / rollback compatibility with v0.6.0 (tag v0.6.0).
// Extracts the real v0.6.0 code, builds both trees in a temp copy, and runs both servers on the
// SAME temp HOME: v0.6.0 data -> current writes (modelDefault, saved preset, team record, Home visit)
// -> v0.6.0 starts/reads and writes one setting (dropping modelDefault) -> current starts/reads again.
// Also checks launch plan parity with modelDefault unset and v0.6.0 restore of a current backup.
// Temp HOME/data only, no network beyond the self-started 127.0.0.1 server, synthetic Pi sentinels only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer as netServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebSocket from "ws";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { cleanEnv, waitUntil } from "./harness.ts";
import { createPiHome, type PiHome, type PiHomeSnapshot } from "./pihome.ts";
import { SENTINELS, assertNoSecret } from "./sentinels.ts";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const TIMEOUT = 240_000;
const PASS = "correct-horse-battery-lc130-upgrade";
const OLD_PRESET = { name: "Shop pair", roles: ["backend", "tests"], models: { backend: "ollama-cloud/glm-5.3", tests: "claude-bridge/claude-opus-5-6" } };
const NEW_PRESET = { name: "Relay pair", roles: ["backend", "reviewer"], models: { reviewer: "ollama-cloud/glm-5.3" } };
const MODEL_DEFAULT = { mode: "model", ref: "ollama-cloud/glm-5.3" };
const PROMPT_LEGACY = "# Reviewer\nRead the diff before the upgrade.\n";
const PROMPT_NEW = "# Backend\nKeep the upgrade small.\n";

let root = "", home = "", configDir = "", dataRoot = "", teamsDir = "", piDir = "";
let cur = "", v060 = "", bin = "", port = 0, url = "", token = "", cookie = "", cookieName = "hw_session";
let browser: Browser | undefined;
let active: ChildProcess | undefined;
let pihome: PiHome;
let baseSnap: PiHomeSnapshot;
let running = false;
const serverLogs: string[] = [];

type Snap = Map<string, string>;

const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const configPath = (h: string): string => join(h, ".config", "herdr-webui", "config.json");
const dataRootOf = (h: string): string => join(h, ".local", "share", "herdr-webui");
const teamsDirOf = (h: string): string => join(dataRootOf(h), "teams");
const settingsFile = (): string => join(configDir, "settings.json");
const presetJson = (settings: Record<string, unknown>): string => JSON.stringify(settings.teamPresets);

/** Content+mode snapshot of the Relay state files (config dir + data root); .cache and .pi are separate. */
function snapshotState(): Snap {
  const out: Snap = new Map();
  const walk = (rootDir: string, prefix: string, rel: string): void => {
    const abs = rel === "" ? rootDir : join(rootDir, rel);
    let st;
    try { st = lstatSync(abs); } catch { return; }
    if (st.isSymbolicLink()) { out.set(`${prefix}/${rel}`, `link:${readlinkSync(abs)}`); return; }
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) walk(rootDir, prefix, rel === "" ? name : `${rel}/${name}`);
      return;
    }
    if (st.isFile()) out.set(`${prefix}/${rel}`, `file:${sha(readFileSync(abs))}:${(st.mode & 0o777).toString(8)}`);
  };
  walk(configDir, "config", "");
  walk(dataRoot, "data", "");
  return out;
}

function changes(before: Snap, after: Snap): { added: string[]; removed: string[]; changed: string[] } {
  const added: string[] = [], removed: string[] = [], changed: string[] = [];
  for (const k of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(k), b = after.get(k);
    if (a === undefined) added.push(k);
    else if (b === undefined) removed.push(k);
    else if (a !== b) changed.push(k);
  }
  return { added, removed, changed };
}

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  const e = cleanEnv({
    HOME: home,
    PI_CODING_AGENT_DIR: piDir,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    ...extra,
  });
  delete e.HERDR_WEBUI_CONFIG;
  return e;
}

function copyCurrent(dest: string): void {
  const files = spawnSync("git", ["-C", SRC, "ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  assert.equal(files.status, 0, files.stderr);
  for (const f of files.stdout.split("\0")) {
    if (f === "" || ((/^(docs|tests|task|team-setup\/tests)\/|^TASK\.md$|^\./.test(f)) && f !== ".gitignore")) continue;
    if (!existsSync(join(SRC, f))) continue;
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    copyFileSync(join(SRC, f), join(dest, f));
  }
}

function build(dir: string, what: string): void {
  const buildHome = join(root, "build-home");
  mkdirSync(buildHome, { recursive: true, mode: 0o700 });
  const r = spawnSync("npm", ["run", "build"], {
    cwd: dir, encoding: "utf8", timeout: 120_000,
    env: cleanEnv({ HOME: buildHome, XDG_CACHE_HOME: join(root, "build-cache") }),
  });
  assert.equal(r.status, 0, `${what} build failed (exit ${r.status})\n${r.stdout.slice(-1500)}\n${r.stderr.slice(-1500)}`);
  assert.ok(existsSync(join(dir, "dist", "web", "index.html")), `${what} built dist/web`);
}

function runNode(tree: string, args: string[], env: Record<string, string>, cwd = tree): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [join(tree, "src", "server", "main.ts"), ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function runScript(tree: string, script: "herdr-team-full.sh" | "herdr-team-small.sh", args: string[], env: Record<string, string>, cwd: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("bash", [join(tree, "team-setup", script), ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

interface Server {
  stop: () => Promise<void>;
}

async function startServer(tree: string): Promise<Server> {
  assert.equal(running, false, "one server at a time on the shared temp HOME");
  running = true;
  const child = spawn(process.execPath, [join(tree, "src", "server", "main.ts"), "serve"], {
    cwd: tree, env: baseEnv(), stdio: ["ignore", "pipe", "pipe"],
  });
  active = child;
  let out = "", err = "";
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  child.stdout!.on("data", (d: string) => { out += d; if (out.length > 200_000) out = out.slice(-100_000); });
  child.stderr!.on("data", (d: string) => { err += d; if (err.length > 200_000) err = err.slice(-100_000); });
  let exited = false;
  const exitPromise = new Promise<number | null>((resolve) => { child.once("exit", (code) => { exited = true; resolve(code); }); });
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGTERM"); } catch { /* gone */ }
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 5000);
      await exitPromise.catch(() => undefined);
      clearTimeout(timer);
    }
    if (active === child) active = undefined;
    running = false;
    serverLogs.push(`--- server ${tree === v060 ? "v0.6.0" : "current"} ---\n${out}\n${err}`);
  };
  try {
    await waitUntil(`${tree === v060 ? "v0.6.0" : "current"} server listening`, () => exited || /listening on 127\.0\.0\.1:/.test(out), 20_000);
    if (exited) throw new Error(`server exited early\n${(out + "\n" + err).slice(-4000)}`);
    if (cookie !== "") {
      const me = await fetch(`${url}/api/me`, { headers: { Cookie: cookie } });
      assert.equal(me.status, 200, "the v0.6.0 login cookie still works after an upgrade/rollback");
    }
    return { stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

interface WsClient {
  ws: WebSocket;
  msgs: Record<string, unknown>[];
  send(m: object): void;
  close(): void;
}

async function connect(urlBase: string): Promise<WsClient> {
  const ws = new WebSocket(`${urlBase.replace("http", "ws")}/ws`, { headers: { Origin: urlBase, Cookie: cookie } });
  const msgs: Record<string, unknown>[] = [];
  ws.on("message", (d) => { try { msgs.push(JSON.parse(String(d)) as Record<string, unknown>); } catch { /* ignore */ } });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
    ws.once("unexpected-response", (_r, res) => reject(new Error(`ws upgrade refused: ${res.statusCode}`)));
  });
  ws.on("error", () => undefined);
  return { ws, msgs, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.terminate() };
}

async function ask(c: WsClient, msg: object, pred: (m: Record<string, unknown>) => boolean, what: string, timeout = 20_000): Promise<Record<string, unknown>> {
  const from = c.msgs.length;
  c.send(msg);
  await waitUntil(what, () => c.msgs.slice(from).some(pred), timeout);
  return c.msgs.slice(from).find(pred)!;
}

const settingsOf = (m: Record<string, unknown>): Record<string, unknown> => m.settings as Record<string, unknown>;

function readSettingsDisk(): { raw: string; json: Record<string, unknown> } {
  const raw = readFileSync(settingsFile(), "utf8");
  return { raw, json: JSON.parse(raw) as Record<string, unknown> };
}

/** Read a member record + prompt through the running server over its WebSocket. */
async function readMember(c: WsClient, session: string, key: string, expectedName: string, expectedPrompt: string): Promise<void> {
  const state = await ask(c, { t: "members.get", session }, (m) => m.t === "members.state" && m.session === session, `members.state ${session}`);
  const members = state.members as { key?: string; name?: string }[] | undefined;
  assert.ok(Array.isArray(members) && members.some((m) => m.key === key && m.name === expectedName), `${session}'s team record carries ${key} (${expectedName})`);
  const text = await ask(c, { t: "member.text", session, key }, (m) => m.t === "member.text" && m.session === session && m.key === key, `member.text ${session}/${key}`);
  assert.equal(text.ok, true, `${session}/${key} prompt reads back`);
  assert.equal(text.text, expectedPrompt, `${session}/${key} prompt text unchanged`);
}

async function homeVisit(): Promise<void> {
  assert.ok(browser !== undefined, "browser started");
  let context: BrowserContext | undefined;
  const problems: string[] = [];
  try {
    // Intentionally empty storageState, not the harness's: there is no harness here, and the login is the cookie this test got itself (added below).
    context = await browser.newContext({ viewport: { width: 1400, height: 600 }, storageState: { cookies: [], origins: [] } });
    await context.addCookies([{ name: cookieName, value: cookie.slice(cookieName.length + 1), url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.push(m.text()); });
    await page.goto(`${url}/#/`);
    await page.getByTestId("home-page").waitFor({ state: "visible" });
    await page.getByText("No herdr sessions on this host.").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("home-row").count(), 0, "Home lists no session on the empty fake herdr host");
    await assertNoSecret(Object.values(SENTINELS), { page, dirs: { "config dir": configDir } });
    assert.deepEqual(problems, [], "the Home visit has no page or console errors");
  } finally {
    await context?.close().catch(() => undefined);
  }
}

function makeConfig(): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  chmodSync(configDir, 0o700);
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  writeFileSync(join(bin, "herdr"), `#!/bin/sh
case "$*" in
  *"session list"*) printf '{"sessions":[]}\\n' ;;
  *"status --json"*) printf '{"server":{"running":true,"status":"running"}}\\n' ;;
  *"--version"*) printf 'herdr 0.9.5\\n' ;;
  *) printf '{}\\n' ;;
esac
`, { mode: 0o755 });
  chmodSync(join(bin, "herdr"), 0o755);
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\nprintf 'inactive\\n'\nexit 3\n", { mode: 0o755 });
  chmodSync(join(bin, "systemctl"), 0o755);
  writeFileSync(join(bin, "systemd-run"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  chmodSync(join(bin, "systemd-run"), 0o755);
  writeFileSync(configPath(home), JSON.stringify({
    port, host: "127.0.0.1", cookieSecure: false,
    herdrBin: join(bin, "herdr"), systemctlBin: join(bin, "systemctl"), systemdRunBin: join(bin, "systemd-run"),
    hideSessions: [], alertIgnoreSessions: [],
  }), { mode: 0o600 });
  chmodSync(configPath(home), 0o600);
}

async function planParity(): Promise<void> {
  const planRoot = join(root, "plan");
  const agents = join(planRoot, "agents"), proj = join(planRoot, "proj"), planHome = join(planRoot, "home"), planBin = join(planRoot, "bin");
  for (const d of [agents, proj, planHome, planBin, join(proj, ".herdr-team")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  for (const p of ["architect", "planner", "explorer", "backend-developer", "frontend-developer", "test-engineer", "code-reviewer", "security-reviewer", "debugger", "senior-developer"]) {
    writeFileSync(join(agents, `${p}.md`), `# ${p}\n`, { mode: 0o600 });
  }
  writeFileSync(join(proj, ".herdr-team", "team.md"), "# team\n", { mode: 0o600 });
  writeFileSync(join(proj, ".herdr-team", "project.md"), "# project\n", { mode: 0o600 });
  // the real fake herdr needs a log path; copy the fixture beside a pi stub so no real pi is reachable
  copyFileSync(join(SRC, "team-setup", "tests", "fakebin", "herdr"), join(planBin, "herdr"));
  chmodSync(join(planBin, "herdr"), 0o755);
  writeFileSync(join(planBin, "pi"), "#!/bin/sh\nexit 98\n", { mode: 0o755 });
  chmodSync(join(planBin, "pi"), 0o755);
  const log = join(planRoot, "herdr.log");
  const realGit = (process.env.PATH ?? "").split(":").map((d) => join(d, "git")).find((p) => existsSync(p));
  assert.ok(realGit !== undefined, "a real git is on PATH for the fake git wrapper");
  const env = (): Record<string, string> => cleanEnv({
    HOME: planHome, PI_CODING_AGENT_DIR: join(planHome, ".pi", "agent"),
    HERDR_TEAM_AGENTS_DIR: agents, FAKE_HERDR_LOG: log, FAKE_CWD: proj,
    REAL_GIT: realGit, PATH: `${planBin}:${SRC}/team-setup/tests/fakebin:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
  });
  const normalize = (s: string): string => s.replace(/--provider ([^ ]+) --model ([^ ]+)/g, "--model $1/$2");
  for (const script of ["herdr-team-full.sh", "herdr-team-small.sh"] as const) {
    writeFileSync(log, "", { mode: 0o600 });
    const old = runScript(v060, script, ["plan", "--session", "T", "--dir", proj], env(), proj);
    writeFileSync(log, "", { mode: 0o600 });
    const curRun = runScript(cur, script, ["plan", "--session", "T", "--dir", proj], env(), proj);
    assert.equal(old.status, 0, `${script} v0.6.0 plan exits 0: ${old.stderr}`);
    assert.equal(curRun.status, 0, `${script} current plan exits 0: ${curRun.stderr}`);
    assert.doesNotMatch(old.stdout, /--provider /, `${script} v0.6.0 has no --provider flag`);
    assert.match(curRun.stdout, /--provider /, `${script} current passes --provider`);
    assert.equal(normalize(curRun.stdout), old.stdout, `${script} plan is v0.6.0 behaviour when modelDefault is unset`);
  }
}

async function runSequence(): Promise<void> {
  // 1. v0.6.0 initial install data: token, config, Pi home, team record, queue and work records; start v0.6.0 and save a preset + palette.
  makeConfig();
  const init = runNode(v060, ["init"], baseEnv());
  assert.equal(init.status, 0, `v0.6.0 init exits 0: ${init.stderr}`);
  token = init.stdout.trim();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/, "v0.6.0 init prints one 43-char token on stdout");
  cookie = "";

  // the temp HOME starts with a Pi-owned tree (synthetic sentinel credentials, settings, models and profiles)
  pihome = createPiHome({ home });
  baseSnap = pihome.snapshot();

  // v0.6.0 writes a team record and its prompt; queue/work logs use the v0.6.0 modules from the extracted tree
  const v060Member = await import(pathToFileURL(join(v060, "src", "server", "memberstore.ts")).href) as {
    createMemberStore(o: { dir: string }): {
      write(r: unknown): { ok: boolean; code?: string; record?: { rev: number; dir: string } };
      writeText(session: string, key: string, text: string, base: { dir: string; rev: number }): { ok: boolean; code?: string };
    };
  };
  const v060Store = v060Member.createMemberStore({ dir: teamsDir });
  const legacyDir = join(root, "proj-legacy");
  const legacyW = v060Store.write({
    v: 1, session: "legacy", dir: legacyDir, prefix: "legacy", rev: 0, order: ["reviewer"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false },
    members: [{
      key: "reviewer", name: "Remy", avatar: "ruby", role: "Reviewer", access: "read",
      model: "ollama-cloud/glm-5.3", thinking: "high", prompt: { from: "own" }, promptRev: 0,
      pane: "w1:p2", state: "active", joinedAt: 1000,
    }],
    former: [], history: [],
  });
  assert.equal(legacyW.ok, true, `v0.6.0 writes the legacy team record (${legacyW.code ?? "ok"})`);
  const legacyRev = legacyW.record!.rev;
  assert.equal(v060Store.writeText("legacy", "reviewer", PROMPT_LEGACY, { dir: legacyDir, rev: legacyRev }).ok, true, "v0.6.0 writes the legacy prompt");

  const v060Queue = await import(pathToFileURL(join(v060, "src", "server", "queuefile.ts")).href) as {
    ensureQueueDir(dir: string): string; appendQueue(dir: string, session: string, e: unknown): string; queueDir(home: string): string;
  };
  const v060Work = await import(pathToFileURL(join(v060, "src", "server", "workstore.ts")).href) as {
    createWorkStore(o: { dir: string }): { append(session: string, e: unknown): string }; workDir(home: string): string;
  };
  const qdir = v060Queue.queueDir(home);
  assert.equal(v060Queue.ensureQueueDir(qdir), "ok", "queue dir 0700");
  const brief = join(root, "brief-legacy.md");
  writeFileSync(brief, "# Legacy brief\n", { mode: 0o600 });
  const qEvents = [
    { t: "add", id: "aaaa0001", worker: "backend", brief, task: "legacy01", dir: legacyDir, by: "lead", ts: 1000, title: "Legacy task" },
    { t: "sent", id: "aaaa0001", ts: 1001 },
    { t: "done", task: "legacy01", worker: "backend", by: "worker", ts: 1002, summary: "Done before upgrade" },
  ];
  for (const ev of qEvents) assert.equal(v060Queue.appendQueue(qdir, "legacy", ev), "ok", `v0.6.0 appends ${ev.t}`);
  const wstore = v060Work.createWorkStore({ dir: v060Work.workDir(home) });
  assert.equal(wstore.append("legacy", {
    t: "mission.create", ts: 1500, op: "0123456789abcdef", id: "m-1a2b3c4d",
    title: "Legacy mission", objective: "Keep the work record", criteria: ["Upgrade"], ideas: [], labels: [],
  }), "ok", "v0.6.0 writes a work record");

  // start v0.6.0: log in, save a preset and a palette (settings.json written by v0.6.0)
  let server = await startServer(v060);
  let ws: WsClient | undefined;
  try {
    const login = await fetch(`${url}/api/login`, {
      method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200, "v0.6.0 login accepts the initial token");
    const setCookie = login.headers.getSetCookie?.()[0] ?? login.headers.get("set-cookie") ?? "";
    cookie = setCookie.split(";")[0]!;
    assert.ok(cookie.startsWith("hw_session="), "v0.6.0 sets the hw_session cookie");
    cookieName = cookie.slice(0, cookie.indexOf("="));
    ws = await connect(url);

    const initial = await ask(ws, { t: "settings.sub" }, (m) => m.t === "settings", "v0.6.0 settings");
    assert.equal(settingsOf(initial).palette, "auto", "v0.6.0 starts with default settings");
    assert.equal("modelDefault" in settingsOf(initial), false, "v0.6.0 has no modelDefault field");

    await ask(ws, { t: "settings.put", key: "teamPresets", value: [OLD_PRESET] },
      (m) => m.t === "settings" && JSON.stringify(settingsOf(m).teamPresets) === JSON.stringify([OLD_PRESET]), "v0.6.0 saves the preset");
    await ask(ws, { t: "settings.set", key: "palette", value: "dark" },
      (m) => m.t === "settings" && settingsOf(m).palette === "dark", "v0.6.0 sets the palette");
  } finally {
    ws?.close();
    await server.stop();
  }
  await waitUntil("v0.6.0 settings.json written", () => existsSync(settingsFile()) && JSON.stringify(readSettingsDisk().json.teamPresets) === JSON.stringify([OLD_PRESET]) && readSettingsDisk().json.palette === "dark", 10_000);
  const v060Settings = readSettingsDisk();
  assert.equal("modelDefault" in v060Settings.json, false, "v0.6.0 settings.json has no modelDefault");
  const baseState = snapshotState();

  // 2. current tree starts on the v0.6.0 home, keeps the SAME login cookie, reads everything, writes new data and visits Home.
  server = await startServer(cur);
  ws = await connect(url);
  let afterCurrentRead = baseState;
  let afterWrites = baseState;
  let afterHome = baseState;
  let currentSettings: Record<string, unknown>;
  try {
    const s = await ask(ws, { t: "settings.sub" }, (m) => m.t === "settings", "current settings on v0.6.0 home");
    currentSettings = settingsOf(s);
    assert.equal(currentSettings.palette, "dark", "current reads the v0.6.0 palette");
    assert.equal(presetJson(currentSettings), JSON.stringify([OLD_PRESET]), "current reads the v0.6.0 preset unchanged");
    assert.deepEqual(currentSettings.modelDefault, { mode: "unset" }, "modelDefault starts unset: v0.6.0 launch behaviour until chosen");
    await readMember(ws, "legacy", "reviewer", "Remy", PROMPT_LEGACY);
    afterCurrentRead = snapshotState();
    assert.deepEqual(changes(baseState, afterCurrentRead), { added: [], removed: [], changed: [] }, "current startup and reads do not rewrite v0.6.0 state");

    await ask(ws, { t: "settings.put", key: "modelDefault", value: MODEL_DEFAULT },
      (m) => m.t === "settings" && JSON.stringify(settingsOf(m).modelDefault) === JSON.stringify(MODEL_DEFAULT), "current saves modelDefault");
    await ask(ws, { t: "settings.put", key: "teamPresets", value: [OLD_PRESET, NEW_PRESET] },
      (m) => m.t === "settings" && JSON.stringify(settingsOf(m).teamPresets) === JSON.stringify([OLD_PRESET, NEW_PRESET]), "current saves a second preset");
    await waitUntil("current settings.json has modelDefault and both presets", () => {
      if (!existsSync(settingsFile())) return false;
      const j = readSettingsDisk().json;
      return JSON.stringify(j.modelDefault) === JSON.stringify(MODEL_DEFAULT)
        && JSON.stringify(j.teamPresets) === JSON.stringify([OLD_PRESET, NEW_PRESET]);
    }, 10_000);
  } finally {
    ws.close();
  }

  // current writes its own team record + prompt (a new-version record for v0.6.0 to read)
  const curMember = await import(pathToFileURL(join(cur, "src", "server", "memberstore.ts")).href) as typeof v060Member;
  const curStore = curMember.createMemberStore({ dir: teamsDir });
  const newDir = join(root, "proj-new");
  const newW = curStore.write({
    v: 1, session: "newpair", dir: newDir, prefix: "newpair", rev: 0, order: ["backend"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p3", rules: false },
    members: [{
      key: "backend", name: "Kit", avatar: "kit", role: "Backend developer", access: "write",
      model: "ollama-cloud/deepseek-v4.1-flash:1214", thinking: "high", prompt: { from: "own" }, promptRev: 0,
      pane: "w1:p4", state: "active", joinedAt: 2000,
    }],
    former: [], history: [],
  });
  assert.equal(newW.ok, true, `current writes the new team record (${newW.code ?? "ok"})`);
  assert.equal(curStore.writeText("newpair", "backend", PROMPT_NEW, { dir: newDir, rev: newW.record!.rev }).ok, true, "current writes the new prompt");
  afterWrites = snapshotState();
  const curPresetsBytes = Buffer.from(JSON.stringify([OLD_PRESET, NEW_PRESET]), "utf8");
  assert.ok(readFileSync(settingsFile()).includes(curPresetsBytes), "current settings.json holds the presets as one byte sequence");
  const writeDiff = changes(baseState, afterWrites);
  assert.deepEqual(writeDiff.removed, [], "current writes removed no v0.6.0 state");
  assert.deepEqual(writeDiff.changed, ["config/settings.json"], "current writes only settings.json (modelDefault + second preset)");
  assert.deepEqual(writeDiff.added.sort(), [
    "data/teams/newpair/prompts/backend.md",
    "data/teams/newpair/record.json",
  ], "current added only the new team record and its prompt");

  // Home visit on the upgraded server (reads needs/diag; must not write state)
  await homeVisit();
  afterHome = snapshotState();
  assert.deepEqual(changes(afterWrites, afterHome), { added: [], removed: [], changed: [] }, "the Home visit wrote nothing");
  assert.deepEqual(pihome.diff(baseSnap, pihome.snapshot()), { same: true, added: [], removed: [], changed: [], modeChanged: [], linksChanged: [], dirsChanged: [] }, "Pi-owned settings/auth/profiles are unchanged after the upgrade and Home visit");
  await server.stop();
  assert.deepEqual(changes(afterWrites, snapshotState()), { added: [], removed: [], changed: [] }, "stopping the upgraded server wrote nothing");

  // 3. backup made by the current tree (while modelDefault exists), read-only for the state
  const backup = join(root, "upgrade.hwbak");
  const pw = join(root, "passphrase.txt");
  const backedUpSettings = readFileSync(settingsFile());
  const backedUpQueue = readFileSync(join(dataRoot, "queue", "legacy.jsonl"));
  const backedUpWork = readFileSync(join(dataRoot, "work", "legacy", "log.jsonl"));
  assert.ok(backedUpSettings.includes(Buffer.from(JSON.stringify(MODEL_DEFAULT), "utf8")), "the backup source settings.json carries modelDefault");
  writeFileSync(pw, `${PASS}\n`, { mode: 0o600 });
  chmodSync(pw, 0o600);
  const backupRun = runNode(cur, ["backup", backup, "--passphrase-file", pw], baseEnv());
  assert.equal(backupRun.status, 0, `current backup exits 0: ${backupRun.stderr}`);
  assert.match(backupRun.stdout, new RegExp(`Backup written: ${backup.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "backup written line");
  assert.equal(existsSync(backup), true, "backup file exists");
  assert.deepEqual(changes(afterWrites, snapshotState()), { added: [], removed: [], changed: [] }, "making a backup wrote nothing");

  // 4. launch plan parity with modelDefault unset (same fake herdr, no real pi)
  await planParity();

  // 5. roll back to the REAL v0.6.0 code on the SAME home: it starts, reads settings/config/presets and new team records
  const currentSettingsDisk = readSettingsDisk().json;
  server = await startServer(v060);
  ws = await connect(url);
  let afterV060Read: Snap;
  let v060ReadSettings: Record<string, unknown>;
  try {
    const s = await ask(ws, { t: "settings.sub" }, (m) => m.t === "settings", "v0.6.0 settings after current wrote them");
    v060ReadSettings = settingsOf(s);
    assert.equal(v060ReadSettings.palette, "dark", "v0.6.0 reads the palette the current version preserved");
    assert.equal(presetJson(v060ReadSettings), JSON.stringify([OLD_PRESET, NEW_PRESET]), "v0.6.0 reads both saved presets unchanged");
    assert.equal("modelDefault" in v060ReadSettings, false, "v0.6.0 ignores the unknown modelDefault key on read");
    await readMember(ws, "legacy", "reviewer", "Remy", PROMPT_LEGACY);
    await readMember(ws, "newpair", "backend", "Kit", PROMPT_NEW);
    afterV060Read = snapshotState();
    assert.deepEqual(changes(afterWrites, afterV060Read), { added: [], removed: [], changed: [] }, "v0.6.0 startup and reads do not rewrite the new version's data");

    // v0.6.0's next settings write drops the unknown key; presets stay byte-identical
    await ask(ws, { t: "settings.set", key: "palette", value: "light" },
      (m) => m.t === "settings" && settingsOf(m).palette === "light", "v0.6.0 writes one setting");
    assert.equal(presetJson(settingsOf((await ask(ws, { t: "settings.sub" }, (m) => m.t === "settings", "v0.6.0 settings after its write")))), JSON.stringify([OLD_PRESET, NEW_PRESET]), "v0.6.0 keeps both presets after its write");
  } finally {
    ws.close();
  }
  await waitUntil("v0.6.0 rewrote settings.json", () => {
    try { return readSettingsDisk().json.palette === "light"; } catch { return false; }
  }, 10_000);
  await server.stop();
  const afterRollback = snapshotState();
  assert.deepEqual(changes(afterV060Read, afterRollback), { added: [], removed: [], changed: ["config/settings.json"] }, "v0.6.0's setting write changed only settings.json");
  const rollbackDisk = readSettingsDisk();
  assert.equal("modelDefault" in rollbackDisk.json, false, "v0.6.0 dropped the unknown modelDefault key on its next settings write");
  assert.equal(presetJson(rollbackDisk.json), JSON.stringify([OLD_PRESET, NEW_PRESET]), "v0.6.0 kept both presets byte-identical");
  assert.ok(readFileSync(settingsFile()).includes(curPresetsBytes), "v0.6.0's settings.json still holds the exact preset bytes");
  const expectedRollback: Record<string, unknown> = { ...currentSettingsDisk, palette: "light" };
  delete expectedRollback["modelDefault"];
  assert.deepEqual(rollbackDisk.json, expectedRollback, "v0.6.0 kept every other known setting and its own write");
  assert.deepEqual(pihome.diff(baseSnap, pihome.snapshot()), { same: true, added: [], removed: [], changed: [], modeChanged: [], linksChanged: [], dirsChanged: [] }, "Pi-owned data is unchanged after the rollback");

  // 6. forward to the current tree again: it starts, reads the rolled-back data, defaults modelDefault to unset, and Home works
  server = await startServer(cur);
  ws = await connect(url);
  try {
    const s = await ask(ws, { t: "settings.sub" }, (m) => m.t === "settings", "current settings after rollback");
    assert.equal(settingsOf(s).palette, "light", "current reads the setting v0.6.0 wrote");
    assert.equal(presetJson(settingsOf(s)), JSON.stringify([OLD_PRESET, NEW_PRESET]), "both presets survived the rollback and re-upgrade");
    assert.deepEqual(settingsOf(s).modelDefault, { mode: "unset" }, "after v0.6.0 dropped it, modelDefault is back to unset until chosen again");
    await readMember(ws, "legacy", "reviewer", "Remy", PROMPT_LEGACY);
    await readMember(ws, "newpair", "backend", "Kit", PROMPT_NEW);
  } finally {
    ws.close();
  }
  await homeVisit();
  assert.deepEqual(changes(afterRollback, snapshotState()), { added: [], removed: [], changed: [] }, "the second upgrade and Home visit wrote nothing");
  await server.stop();
  assert.deepEqual(changes(afterRollback, snapshotState()), { added: [], removed: [], changed: [] }, "stopping the re-upgraded server wrote nothing");
  assert.deepEqual(pihome.diff(baseSnap, pihome.snapshot()), { same: true, added: [], removed: [], changed: [], modeChanged: [], linksChanged: [], dirsChanged: [] }, "Pi-owned data is unchanged after the forward upgrade");

  // 7. does v0.6.0 restore accept a backup made by the current tree?
  const restoreHome = join(root, "restore-home");
  mkdirSync(restoreHome, { recursive: true, mode: 0o700 });
  chmodSync(restoreHome, 0o700);
  const restoreEnv = cleanEnv({
    HOME: restoreHome, PI_CODING_AGENT_DIR: join(restoreHome, ".pi", "agent"),
    XDG_CONFIG_HOME: join(restoreHome, ".config"), XDG_CACHE_HOME: join(restoreHome, ".cache"),
    XDG_DATA_HOME: join(restoreHome, ".local", "share"),
  });
  delete restoreEnv.HERDR_WEBUI_CONFIG;
  const dryRun = runNode(v060, ["restore", backup, "--passphrase-file", pw, "--skip-service-check", "--dry-run"], restoreEnv);
  assert.equal(dryRun.status, 0, `v0.6.0 restore --dry-run accepts the current backup: ${dryRun.stderr}`);
  assert.match(dryRun.stdout, /DRY RUN: nothing was written\./, "dry run says nothing was written");
  assert.equal(existsSync(configPath(restoreHome)), false, "dry run created no config");
  const restored = runNode(v060, ["restore", backup, "--passphrase-file", pw, "--skip-service-check"], restoreEnv);
  assert.equal(restored.status, 0, `v0.6.0 restore accepts the current backup: ${restored.stderr}`);
  assert.doesNotMatch(restored.stdout, /^NOT restored:/m, "v0.6.0 restore refused nothing");
  assert.match(restored.stdout, /^Written:$/m, "v0.6.0 restore lists what it wrote");
  assert.match(restored.stdout, /settings\.json/, "v0.6.0 restore wrote settings.json");
  assert.match(restored.stdout, /config\.json/, "v0.6.0 restore wrote config.json");
  assert.match(restored.stdout, /Config rewritten for this home:/, "v0.6.0 restore rewrote home paths");
  assert.equal(existsSync(configPath(restoreHome)), true, "v0.6.0 restore wrote config.json");
  assert.equal(existsSync(join(restoreHome, ".config", "herdr-webui", "settings.json")), true, "v0.6.0 restore wrote settings.json");
  assert.deepEqual(readFileSync(join(restoreHome, ".config", "herdr-webui", "settings.json")), backedUpSettings, "restored settings.json is byte-identical to the current tree's backup source (including modelDefault)");
  assert.equal(existsSync(join(restoreHome, ".local", "share", "herdr-webui", "queue", "legacy.jsonl")), false, "v0.6.0 restore does not recreate the live queue log");
  assert.deepEqual(readFileSync(join(restoreHome, ".local", "share", "herdr-webui", "queue", "archive", "legacy", "000001.jsonl")), backedUpQueue, "the queue log is restored as archive history with the same bytes (nothing is delivered again)");
  assert.deepEqual(readFileSync(join(restoreHome, ".local", "share", "herdr-webui", "work", "legacy", "log.jsonl")), backedUpWork, "the work log is restored with the same bytes");
  assert.equal(existsSync(join(restoreHome, ".local", "share", "herdr-webui", "teams")), false, "v0.6.0 restore does not restore team records (they are not in backups)");
  const restoredCfgRaw = readFileSync(configPath(restoreHome), "utf8");
  assert.equal(restoredCfgRaw.includes(home), false, "v0.6.0 restore rewrote paths from the old home to the restore home");
  assert.equal(JSON.parse(restoredCfgRaw).herdrBin, join(restoreHome, "bin", "herdr"), "herdrBin points at the restore home");

  // no synthetic sentinel in the server logs, Home page, config dir or CLI output
  await assertNoSecret(Object.values(SENTINELS), {
    texts: {
      "server logs": serverLogs.join("\n"),
      "current backup output": backupRun.stdout + backupRun.stderr,
      "v0.6.0 restore output": dryRun.stdout + dryRun.stderr + restored.stdout + restored.stderr,
    },
    dirs: { "config dir": configDir, "restored config dir": join(restoreHome, ".config", "herdr-webui") },
  });
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), "hw-upgrade-v060-"));
  chmodSync(root, 0o700);
  home = join(root, "home");
  configDir = join(home, ".config", "herdr-webui");
  dataRoot = dataRootOf(home);
  teamsDir = teamsDirOf(home);
  piDir = join(home, ".pi", "agent");
  bin = join(home, "bin");
  cur = join(root, "cur");
  v060 = join(root, "v060");
  mkdirSync(cur, { recursive: true });
  mkdirSync(v060, { recursive: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  for (const d of [teamsDir, join(dataRoot, "queue"), join(dataRoot, "work"), join(dataRoot, "ideas"), join(dataRoot, "activity"), join(dataRoot, "backgrounds")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  // current working tree (committed and uncommitted product code), without tests/docs/tool state
  copyCurrent(cur);
  // the REAL v0.6.0 code from the tag
  const archive = spawnSync("bash", ["-c", 'set -o pipefail; git -C "$1" archive v0.6.0 | tar -x -C "$2"', "bash", SRC, v060], { encoding: "utf8", timeout: 30_000 });
  assert.equal(archive.status, 0, `git archive v0.6.0 failed: ${archive.stderr}`);
  for (const d of [cur, v060]) {
    symlinkSync(realpathSync(join(SRC, "node_modules")), join(d, "node_modules"), "dir");
  }
  build(cur, "current");
  build(v060, "v0.6.0");

  port = await new Promise<number>((resolve) => {
    const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
  url = `http://127.0.0.1:${port}`;
  const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(userInfo().homedir, ".cache", "ms-playwright");
  browser = await chromium.launch({ env: cleanEnv({
    HOME: home, PLAYWRIGHT_BROWSERS_PATH: browsersPath,
    XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"),
  }) });
});

after(async () => {
  try { active?.kill("SIGKILL"); } catch { /* gone */ }
  await browser?.close().catch(() => undefined);
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test("upgrade from v0.6.0, back to v0.6.0 and forward again: nothing lost, presets identical, launch and restore compatible", { timeout: TIMEOUT }, async () => {
  await runSequence();
});
