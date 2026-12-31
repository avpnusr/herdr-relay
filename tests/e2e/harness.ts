// End-to-end harness: a THROWAWAY herdr server (session webui-test-<rand>), the real `src/server/main.ts` against a temp config dir
// and a free port, and a Playwright chromium. Needs `npm run build` first (the server serves dist/web).
// Every process of `node --test` runs ONE harness with its own RUN_ID: all names, units and the cleanup are scoped to `webui-test-<RUN_ID>-`, so e2e runs and
// screenshot scripts that run in parallel on one host never touch each other's sessions (docs/e2e.md).
// Safety rules (see docs/e2e.md):
//   * every herdr call goes through `herdr()` which always passes `--session <throwaway>` and a clean env (no HERDR_*, which panes export);
//   * names must match webui-test-<RUN_ID>-<alnum>; `default`, `myproject` and every other run's sessions are refused before anything is started or stopped;
//   * stop() and the exit/SIGINT/SIGTERM handlers stop and delete every throwaway session, kill the app and remove the temp dir, also after failures.
//   * sessions the APP starts (lifecycle e2e) are real transient units `herdr-webui-<name>-<hex>.service`; the cleanup sweeps the sessions of THIS run (unit stop by
//     the exact unit names listed for the run's prefix, never a glob; session stop; delete); it never touches another name.
//   * the app runs with HOME=<temp home> (its .bashrc puts tests/e2e/stubs first, no alias; docs/spike-lifecycle.md d2) and XDG_CONFIG_HOME=<this process's temp config dir>
//     (`configRoot`), so a web-started pane's `pi` is the stub and the app lists only this run's sessions, never the user's real ones or another test file's.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpsServer } from "node:https";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { connect as netConnect, createServer as netServer } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Locator, type Page, type WebSocketRoute } from "playwright-core";
import WebSocket from "ws";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const DEPS_DIR = join(homedir(), ".local", "lib", "pi-cc-deps"); // optional user-space chromium libs (used when the directory exists)
const FONTS_CONF = join(homedir(), ".local", "share", "pi-cc-fonts", "fonts.conf"); // chromium aborts without any fontconfig
const FORBIDDEN = new Set(["default", "myproject"]);
/** 8 hex digits, fixed per process (each test file is its own process); the app's sessionNamePrefix is `webui-test-<RUN_ID>-` (matches ^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$). */
export const RUN_ID = randomBytes(4).toString("hex");
export const PREFIX = `webui-test-${RUN_ID}-`;
/** The app's own unit in unit mode (`startHarness({ unit: true })`); never matches the session units (`herdr-webui-webui-test-...`). */
export const APP_UNIT = `herdr-webui-e2e-${RUN_ID}.service`;
const NAME_RE = new RegExp(`^${PREFIX}[A-Za-z0-9]+$`);
/** A fresh throwaway session name of this run: prefix + alphanumeric. */
export const throwawayName = (tag = "e2e") => `${PREFIX}${tag}${Math.random().toString(36).slice(2, 8)}`;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Playwright's storage state (the cookies and the localStorage of the origins). */
export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/**
 * The storage state of a context that logs in through the UI (no cookie yet): no localStorage of the origin.
 * There is NO UI mode any more [lc63 T6]: the room is the home of a session and the key `hw.ui` is ignored (nothing writes it).
 */
export const anonymousState = (origin: string): StorageState => ({ cookies: [], origins: [{ origin, localStorage: [] }] });
/** Throws unless `name` is a throwaway session name of THIS run. Called before every start, stop, delete and herdr command. */
export function guardSession(name: string): string {
  if (FORBIDDEN.has(name) || !NAME_RE.test(name)) throw new Error(`refusing to touch herdr session "${name}" (only ${PREFIX}<id> is allowed)`);
  return name;
}

/** Clean environment for the herdr CLI and chromium: no HERDR_* (a pane exports HERDR_SESSION/HERDR_SOCKET_PATH and would redirect us to the outer session). */
export function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HERDR_")) env[k] = v;
  if (existsSync(DEPS_DIR) && !env.LD_LIBRARY_PATH?.split(":").includes(DEPS_DIR)) env.LD_LIBRARY_PATH = [DEPS_DIR, env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  if (!env.FONTCONFIG_FILE && existsSync(FONTS_CONF)) env.FONTCONFIG_FILE = FONTS_CONF;
  return { ...env, ...extra };
}

function herdrBinary(): string {
  const local = join(homedir(), ".local", "bin", "herdr");
  if (existsSync(local)) return local;
  const w = spawnSync("which", ["herdr"], { encoding: "utf8", env: cleanEnv() }).stdout.trim();
  if (!w) throw new Error("herdr binary not found");
  return w;
}

const freePort = () => new Promise<number>((resolve) => {
  const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});

export interface Fixture { tab: string; panes: string[] }

export interface Throwaway {
  name: string;
  /** the first shell pane (workspace "e2e") */
  pane: string;
  /** workspace id of "e2e" and the id of its first tab (which holds `pane` alone) */
  workspace: string;
  tab: string;
  /** a NEW tab of 4 shell panes in a 2x2 split (herdr's layout), panes in reading order [top-left, top-right, bottom-left, bottom-right]; each prints FIX-<n> */
  splitFixture(): Promise<Fixture>;
  /** a NEW tab of 5 panes: the 2x2 above plus a fifth below the bottom-right pane */
  splitFixture5(): Promise<Fixture>;
  /** sets the pty of a pane to `cols` wide (and `rows` high when given, else unchanged) by attaching a controller and releasing it; headless the size stays (spike M0 item 1) */
  widen(pane: string, cols?: number, rows?: number): Promise<void>;
  cwd: string;
  /** herdr CLI against this session only; returns stdout */
  herdr(...args: string[]): string;
  /** visible screen text of a pane */
  read(pane?: string, lines?: number): string;
  /** `herdr pane run`: runs a command line in the pane */
  run(command: string, pane?: string): void;
  running(): boolean;
}

/** The app behind a TLS-terminating reverse proxy on another host name (what a Caddy on another machine looks like to the app). */
export interface Proxied {
  /** https://webui.test:<proxyPort>: the only name the browser uses */
  url: string;
  appPort: number;
  /** address the app listens on and the proxy connects to (the machine's LAN address when it has one) */
  appHost: string;
  token: string;
  /** a chromium that resolves webui.test to 127.0.0.1 (no /etc/hosts change) */
  browser: Browser;
  /** a context of the proxied app (an anonymous state unless the caller passes one) */
  newContext(opts?: { storageState?: StorageState }): Promise<BrowserContext>;
  /** a raw HTTP request straight to the app port with arbitrary Host/Origin headers (no proxy, no browser) */
  direct(opts: { method?: string; path: string; host: string; origin?: string; body?: string }): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>;
  log(): string;
}

/** The model list the e2e probe stub answers (`HERDR-MODELS`): three providers, one id under two providers, one unknown provider. */
export const PROBE_MODELS = {
  default: { p: "claude-bridge", id: "claude-sonnet-5-5" },
  providers: [
    { p: "claude-bridge", name: "Claude Bridge", n: 3 },
    { p: "ollama-cloud", name: "Ollama Cloud", n: 5 },
    { p: "mystery-lab", name: "Mystery Lab", n: 1 },
  ],
  models: [
    { p: "claude-bridge", id: "claude-opus-5-5", name: "Claude Opus 5.5", ctx: 1_000_000, reasoning: true, image: true },
    { p: "claude-bridge", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", ctx: 1_000_000, reasoning: true, image: true },
    { p: "claude-bridge", id: "shared-model", name: "Shared Model", ctx: 131_072 },
    { p: "ollama-cloud", id: "glm-5.3", name: "GLM 5.3", ctx: 131_072 },
    { p: "ollama-cloud", id: "glm-5.3-flash", name: "GLM 5.3 Flash", ctx: 131_072 },
    { p: "ollama-cloud", id: "deepseek-v4.1-flash:1214", name: "DeepSeek V4.1 Flash", ctx: 131_072, reasoning: true },
    { p: "ollama-cloud", id: "minimax-m3.1-flash", name: "MiniMax M3.1 Flash", ctx: 131_072 },
    { p: "ollama-cloud", id: "shared-model", name: "Shared Model (Ollama)", ctx: 131_072 },
    { p: "mystery-lab", id: "mystery-1", name: "Mystery One" },
  ],
} as const;

export interface Harness {
  url: string;
  token: string;
  bin: string;
  session: Throwaway;
  /** pid of the app (in unit mode the unit's MainPID, refreshed by restartApp()) */
  serverPid: number;
  /** unit mode only: the transient user service the app runs in */
  appUnit?: string;
  /** unit mode only: `systemctl --user restart <appUnit>`, waits until the app answers again; the old logins are dead afterwards (invalidateState) */
  restartApp(): Promise<void>;
  /** unit mode only: SIGKILL to the whole unit (a crash: no drain, no cleanup); Restart=on-failure brings the app back after RestartSec (3 s), this waits for it */
  killApp(): Promise<void>;
  browser: Browser;
  /** cookie of a logged-in browser (the server limits logins; reused by every test except the login test) */
  storageState(): Promise<StorageState>;
  invalidateState(): void;
  /** opens the app (the explicit terminals route of the given session, or of the harness's own) in a logged-in page and waits for the sidebar's session rows */
  openWorkspace(page: Page, session?: Throwaway): Promise<void>;
  /** a second, independent throwaway session (e.g. for the stop test) */
  newSession(): Promise<Throwaway>;
  /** starts a second app instance (non-loopback bind, cookieSecure) plus an https reverse proxy in front of it; torn down by stop() */
  startProxied(): Promise<Proxied>;
  serverLog(): string;
  /** the temp HOME of the app (and of every pane it starts): the stub pi writes `pi-started` there; `pi-mode` = `stuck` makes it never become ready; the app's XDG_CONFIG_HOME is `configRoot` */
  home: string;
  /** the app's config dir (where config.json and token.hash live): the settings store keeps settings.json here */
  configDir: string;
  /** a scratch directory inside the harness's temp dir (removed by stop()) */
  mkdir(name: string): string;
  /** lines the stub pi wrote (one per start) */
  piStarts(): string[];
  setPiMode(mode: "ready" | "stuck"): void;
  /** Controls the fake `pi --mode rpc` model probe (never the real pi). */
  setProbeMode(mode: "ok" | "fail"): void;
  /** Replaces the `HERDR-MODELS` JSON the fake probe answers (the next probe read, normal or Refresh). */
  setProbeModels(models: unknown): void;
  /** every session of the host with name -> running, from `herdr session list --json` */
  sessionList(): Record<string, { running: boolean; default: boolean }>;
  /** `herdr --session <throwaway> ...` for a session the APP created (guardSession applies) */
  herdr(name: string, ...args: string[]): string;
  /** names of this run's `herdr-webui-<PREFIX>*` units that systemd still knows (any state) */
  testUnits(): string[];
  /** stops and deletes every session and unit of THIS run now (the same sweep stop() runs) */
  sweep(): void;
  stop(): Promise<void>;
}

/**
 * herdr keeps its sessions under XDG_CONFIG_HOME, and the app counts every session it sees (its running-session cap). So each test process gets its own
 * config root: parallel files, and the sessions of the host's user, never see each other. Set in process.env so every `herdr` call here uses it too.
 */
export let configRoot = ""; // set by the first startHarness(): importing this module changes nothing
const removeConfigRoot = () => { try { rmSync(configRoot, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a late write of a killed server */ } };

/** The units of THIS run's throwaway sessions that systemd knows (loaded, any state); exact names, the glob only narrows the listing. */
export function listTestUnits(): string[] {
  const r = spawnSync("systemctl", ["--user", "list-units", "--all", "--plain", "--no-legend", `herdr-webui-${PREFIX}*`], { env: cleanEnv(), encoding: "utf8", timeout: 15_000 });
  const unitRe = new RegExp(`^herdr-webui-${PREFIX}[A-Za-z0-9]+-[0-9a-f]{8}\\.service$`);
  return r.stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((u) => unitRe.test(u ?? ""));
}

/**
 * `config` is merged into the written config.json (the harness's own keys win); `settingsFile` seeds settings.json. All harnesses of one process share RUN_ID and
 * stop() sweeps every throwaway of the run: start them one after the other, never two at once.
 * `unit: true` runs the built app as a transient user SERVICE with the hardening of deploy/herdr-webui.service (NoNewPrivileges, TasksMax=200, MemoryMax=1G,
 * KillMode=control-group, Restart=on-failure, the unit's PATH shape) instead of as a plain child: the ownership proof of the lifecycle (/proc/net/unix, cgroup, /proc/<pid>/fd)
 * only means something under those limits. The unit is `APP_UNIT`, stopped (and --collect'ed) by stop() and the exit handlers.
 */
export async function startHarness(opts: { unit?: boolean; settingsFile?: string; config?: Record<string, unknown>; /** the container e2e: a SHORT base (/dev/shm/hXXXXXX, the base itself is the HOME) so the app's unix socket paths stay under sun_path and outside the proxy unit's PrivateTmp */ shortBase?: boolean } = {}): Promise<Harness> {
  if (configRoot === "") {
    configRoot = mkdtempSync(join(tmpdir(), "hw-cfg-"));
    process.env.XDG_CONFIG_HOME = configRoot; // every `herdr` call of this process uses it too
  }
  const unitMode = opts.unit === true;
  if (!existsSync(join(REPO, "dist", "web", "index.html"))) throw new Error("dist/web is missing: run `npm run build` first");
  const bin = herdrBinary();
  const base = opts.shortBase === true ? mkdtempSync("/dev/shm/h") : mkdtempSync(join(tmpdir(), "hw-e2e-"));
  const cfgDir = join(base, "config");
  mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  // the settings store reads its file at startup: a seeded (e.g. corrupt) file must be in place before the app starts
  if (opts.settingsFile !== undefined) writeFileSync(join(cfgDir, "settings.json"), opts.settingsFile);
  const home = opts.shortBase === true ? base : join(base, "home");
  mkdirSync(home, { recursive: true });
  const stubs = join(REPO, "tests", "e2e", "stubs");
  // Model probe stub: the server runs `systemd-run ... pi --mode rpc ... -e <modelprobe-ext.ts>`. A fake systemd-run answers that
  // invocation with one HERDR-MODELS line (never the real pi); every other invocation goes to the real systemd-run (lifecycle units).
  const probeBin = join(base, "probe-bin");
  mkdirSync(probeBin, { recursive: true, mode: 0o700 });
  const probeModels = join(base, "probe-models.txt");
  writeFileSync(probeModels, `HERDR-MODELS ${JSON.stringify(PROBE_MODELS)}\n`, { mode: 0o600 });
  const fakeSystemdRun = join(probeBin, "systemd-run");
  const shq = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
  const realSystemdRun = spawnSync("which", ["systemd-run"], { encoding: "utf8", env: cleanEnv() }).stdout.trim() || "/usr/bin/systemd-run";
  writeFileSync(fakeSystemdRun, `#!/bin/sh
probe=0
for a in "$@"; do
  case "$a" in */modelprobe-ext.ts) probe=1 ;; esac
done
if [ "$probe" = 1 ]; then
  if [ "$(cat "$HOME/modelprobe-mode" 2>/dev/null)" = fail ]; then exit 1; fi
  cat ${shq(probeModels)}
  exit 0
fi
exec ${shq(realSystemdRun)} "$@"
`, { mode: 0o700 });
  chmodSync(fakeSystemdRun, 0o700);
  writeFileSync(join(home, ".bashrc"), `export PATH=${stubs}:$PATH\nPS1='e2e$ '\n`);
  writeFileSync(join(home, ".profile"), `[ -f ~/.bashrc ] && . ~/.bashrc\n`);
  const sessions = new Map<string, { proc: ChildProcess }>();
  let server: ChildProcess | undefined;
  let browser: Browser | undefined;
  let log = "";
  let exited = false;
  let cached: StorageState | undefined;
  const extraKills: (() => void)[] = []; // sync teardown of everything startProxied() created

  const herdrSync = (name: string, args: string[], timeout = 15_000) =>
    spawnSync(bin, ["--session", guardSession(name), ...args], { env: cleanEnv(), encoding: "utf8", timeout });

  const makeThrowaway = async (): Promise<Throwaway> => {
    const name = guardSession(throwawayName());
    const cwd = join(base, `cwd-${name.slice(-6)}`);
    mkdirSync(cwd, { recursive: true });
    const proc = spawn(bin, ["--session", name, "server"], { env: cleanEnv(), detached: true, stdio: "ignore" });
    sessions.set(name, { proc });
    proc.unref();
    const running = () => {
      const r = spawnSync(bin, ["session", "list", "--json"], { env: cleanEnv(), encoding: "utf8", timeout: 10_000 });
      try { return (JSON.parse(r.stdout).sessions as { name: string; running: boolean }[]).some((s) => s.name === name && s.running); } catch { return false; }
    };
    for (let i = 0; i < 100 && !running(); i++) await sleep(150);
    if (!running()) throw new Error(`throwaway herdr server ${name} did not start`);
    const call = (...args: string[]) => {
      const r = herdrSync(name, args);
      if (r.status !== 0) throw new Error(`herdr ${args.slice(0, 3).join(" ")} failed (${r.status}): ${(r.stdout + r.stderr).slice(0, 300)}`);
      return r.stdout;
    };
    const created = JSON.parse(call("workspace", "create", "--cwd", cwd, "--label", "e2e", "--no-focus")) as { result: { root_pane: { pane_id: string }; workspace: { workspace_id: string }; tab: { tab_id: string } } };
    const pane = created.result.root_pane.pane_id;
    const workspace = created.result.workspace.workspace_id;
    let fixtures = 0;
    // new tab in the throwaway's workspace, split into a grid with `herdr --session <throwaway> pane split` (guardSession runs inside herdrSync)
    const makeFixture = (five: boolean): Fixture => {
      const n = ++fixtures;
      const tabInfo = JSON.parse(call("tab", "create", "--workspace", workspace, "--cwd", cwd, "--label", `grid${n}`)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
      const split = (from: string, dir: "right" | "down") => (JSON.parse(call("pane", "split", from, "--direction", dir, "--no-focus")) as { result: { pane: { pane_id: string } } }).result.pane.pane_id;
      const tl = tabInfo.result.root_pane.pane_id;
      const tr = split(tl, "right");
      const bl = split(tl, "down");
      const br = split(tr, "down");
      const panes = [tl, tr, bl, br];
      if (five) panes.push(split(br, "down"));
      panes.forEach((p, i) => call("pane", "run", p, `echo FIX-${i + 1}`));
      return { tab: tabInfo.result.tab.tab_id, panes };
    };
    const t: Throwaway = {
      name, pane, workspace, tab: created.result.tab.tab_id, cwd, herdr: call, running,
      widen: async (p, cols = 200, rowsWanted) => {
        const rows = rowsWanted ?? (JSON.parse(call("pane", "get", p)) as { result: { pane: { scroll: { viewport_rows: number } } } }).result.pane.scroll.viewport_rows;
        const ctl = spawn(bin, ["--session", name, "terminal", "session", "control", p, "--cols", String(cols), "--rows", String(rows)], { env: cleanEnv(), stdio: ["pipe", "ignore", "ignore"] });
        await sleep(1500);
        ctl.stdin!.write(JSON.stringify({ type: "terminal.release" }) + "\n");
        await new Promise<void>((r) => { ctl.once("close", () => r()); setTimeout(() => { ctl.kill("SIGKILL"); r(); }, 3000); });
      },
      splitFixture: async () => makeFixture(false),
      splitFixture5: async () => makeFixture(true),
      read: (p = pane, lines = 40) => call("pane", "read", p, "--source", "visible", "--lines", String(lines)),
      run: (command, p = pane) => { call("pane", "run", p, command); },
    };
    // wait for the shell prompt so tests start from a known state
    for (let i = 0; i < 100 && !/[$#] ?$/m.test(t.read().trimEnd()); i++) await sleep(150);
    return t;
  };

  const killServer = () => {
    if (unitMode) { spawnSync("systemctl", ["--user", "stop", APP_UNIT], { env: cleanEnv(), timeout: 60_000 }); return; }
    try { if (server?.pid) process.kill(-server.pid, "SIGKILL"); } catch { /* group already gone */ }
  };
  // stop + delete every throwaway session of THIS run (also the ones the app started through systemd) and their units; synchronous so the exit handler can use it.
  // Names that do not match NAME_RE (this run's prefix) are never touched; units are stopped by exact name, never by glob.
  const listNames = (): string[] => {
    const r = spawnSync(bin, ["session", "list", "--json"], { env: cleanEnv(), encoding: "utf8", timeout: 10_000 });
    try { return (JSON.parse(r.stdout).sessions as { name: string }[]).map((x) => x.name).filter((n) => NAME_RE.test(n)); } catch { return []; }
  };
  const sweep = () => {
    const units = listTestUnits();
    if (units.length) spawnSync("systemctl", ["--user", "stop", ...units], { env: cleanEnv(), timeout: 60_000 });
    for (const name of new Set([...sessions.keys(), ...listNames()])) {
      try {
        herdrSync(name, ["session", "stop", name, "--json"]);
        herdrSync(name, ["session", "delete", name, "--json"]);
      } catch { /* best effort */ }
      try { const s = sessions.get(name); if (s?.proc.pid) process.kill(-s.proc.pid, "SIGKILL"); } catch { /* gone */ }
    }
    sessions.clear();
  };
  const cleanSessions = sweep;
  const killExtras = () => { while (extraKills.length) { try { extraKills.pop()!(); } catch { /* best effort */ } } };
  const onExit = () => { killExtras(); killServer(); cleanSessions(); rmSync(base, { recursive: true, force: true }); };
  const onSignal = (sig: NodeJS.Signals) => { onExit(); removeConfigRoot(); process.kill(process.pid, sig); };
  process.once("exit", onExit);
  process.off("exit", removeConfigRoot).once("exit", removeConfigRoot); // last: every harness's sweep still needs the sessions
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const stop = async () => {
    process.off("exit", onExit);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await browser?.close().catch(() => {});
    killExtras();
    if (!unitMode && server && !exited) {
      server.kill("SIGTERM");
      for (let i = 0; i < 100 && !exited; i++) await sleep(100);
    }
    killServer();
    cleanSessions();
    rmSync(base, { recursive: true, force: true });
  };

  try {
    const first = await makeThrowaway();
    const port = await freePort();
    const cfgPath = join(cfgDir, "config.json");
    // `opts.config` (e.g. { pushSubject }) first: the harness's own keys always win (one exception: `sessionPath`, which the team e2e must point at a trusted copy of the stubs)
    writeFileSync(cfgPath, JSON.stringify({ ...opts.config, port, cookieSecure: false, herdrBin: bin, systemdRunBin: fakeSystemdRun, sessionNamePrefix: PREFIX, alertIgnoreSessions: opts.config?.alertIgnoreSessions ?? [], hideSessions: opts.config?.hideSessions ?? [], sessionPath: typeof opts.config?.sessionPath === "string" ? opts.config.sessionPath : `${stubs}:/usr/local/bin:/usr/bin:/bin` })); // alertIgnoreSessions []: the push/activity e2e must still see its throwaway sessions (overridable)
    const env = cleanEnv({ HERDR_WEBUI_CONFIG: cfgPath });
    // the app (and so every session it starts) runs with the temp HOME and this run's `configRoot` as XDG_CONFIG_HOME
    const appEnv: Record<string, string> = { ...env, HOME: home, XDG_CONFIG_HOME: configRoot };
    const main = join(REPO, "src", "server", "main.ts");
    const init = spawnSync(process.execPath, [main, "init"], { env: appEnv, encoding: "utf8", timeout: 30_000 });
    const token = init.stdout.trim(); // `init` prints the token alone on stdout (explanation goes to stderr)
    if (init.status !== 0 || token === "") throw new Error(`main.ts init failed (${init.status}): ${init.stderr.slice(0, 300)}`);

    const unitMainPid = () => Number(spawnSync("systemctl", ["--user", "show", "-p", "MainPID", "--value", APP_UNIT], { env: cleanEnv(), encoding: "utf8", timeout: 10_000 }).stdout.trim()) || 0;
    const journal = () => spawnSync("journalctl", ["--user", "-u", APP_UNIT, "--no-pager", "-o", "cat"], { env: cleanEnv(), encoding: "utf8", timeout: 15_000 }).stdout;
    if (unitMode) {
      // mirror of deploy/herdr-webui.service: the unit's env is only what is set here (+ the user manager's), PATH like the unit's, the same limits
      const set = (k: string) => `--setenv=${k}=${appEnv[k]}`;
      const r = spawnSync("systemd-run", [
        "--user", "--collect", "--quiet", `--unit=${APP_UNIT}`, "--property=Type=simple", "--property=KillMode=control-group", "--property=TimeoutStopSec=20",
        "--property=Restart=on-failure", "--property=RestartSec=3", "--property=TasksMax=200", "--property=MemoryMax=1G", "--property=NoNewPrivileges=yes",
        `--property=WorkingDirectory=${REPO}`, set("HERDR_WEBUI_CONFIG"), set("HOME"), set("XDG_CONFIG_HOME"),
        `--setenv=PATH=${join(homedir(), ".local", "bin")}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        "--", process.execPath, main, "serve",
      ], { env: cleanEnv(), encoding: "utf8", timeout: 30_000 });
      if (r.status !== 0) throw new Error(`systemd-run for the app unit failed (${r.status}): ${(r.stdout + r.stderr).slice(0, 300)}`);
    } else {
      server = spawn(process.execPath, [main, "serve"], { env: appEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      server.stdout!.on("data", (d) => (log += d));
      server.stderr!.on("data", (d) => (log += d));
      server.on("exit", () => { exited = true; });
    }
    const url = `http://127.0.0.1:${port}`;
    const waitUp = async () => {
      for (let i = 0; i < 300 && !exited; i++) {
        if (await fetch(`${url}/api/me`).then((r) => r.status === 401 || r.status === 200).catch(() => false)) return true;
        await sleep(100);
      }
      return false;
    };
    if (!(await waitUp())) throw new Error(`app did not start:\n${(unitMode ? journal() : log).slice(0, 2000)}`);
    browser = await chromium.launch({ env });

    const h: Harness = {
      url, token, bin, session: first, serverPid: unitMode ? unitMainPid() : server!.pid!, browser,
      appUnit: unitMode ? APP_UNIT : undefined,
      async killApp() {
        if (!unitMode) throw new Error("killApp needs unit mode");
        const r = spawnSync("systemctl", ["--user", "kill", "--signal=SIGKILL", APP_UNIT], { env: cleanEnv(), encoding: "utf8", timeout: 30_000 });
        if (r.status !== 0) throw new Error(`systemctl kill failed: ${r.stderr}`);
        await sleep(500); // the old process is gone; do not mistake it for the restarted one
        if (!(await waitUp())) throw new Error(`app did not restart after the kill:\n${journal().slice(-1500)}`);
        h.serverPid = unitMainPid();
        cached = undefined;
      },
      async restartApp() {
        if (!unitMode) throw new Error("restartApp needs unit mode");
        const r = spawnSync("systemctl", ["--user", "restart", APP_UNIT], { env: cleanEnv(), encoding: "utf8", timeout: 60_000 });
        if (r.status !== 0) throw new Error(`systemctl restart failed: ${r.stderr}`);
        if (!(await waitUp())) throw new Error(`app did not come back:\n${journal().slice(-1500)}`);
        h.serverPid = unitMainPid();
        cached = undefined; // logins live in the app's memory
      },
      async storageState() {
        if (cached) return cached;
        // API login (the UI login is covered by its own test); same-origin Origin header as the app requires
        const ctx = await browser!.newContext({ storageState: anonymousState(url) });
        const res = await ctx.request.post(`${url}/api/login`, { data: { token }, headers: { Origin: url, "Content-Type": "application/json" } });
        if (!res.ok()) throw new Error(`api login failed: ${res.status()}`);
        cached = await ctx.storageState();
        await ctx.close();
        return cached;
      },
      invalidateState() { cached = undefined; },
      newSession: makeThrowaway,
      async openWorkspace(page, session) {
        // the EXPLICIT terminals route [lc63 T6]: the home of a session is its room, so a test that wants a terminal asks for it
        const target = session ?? h.session;
        await page.goto(`${url}/#/s/${encodeURIComponent(target.name)}/terminals`);
        await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
        await page.locator(`[data-testid="session-row"][data-session="${target.name}"]`).waitFor({ timeout: 20_000 });
      },
      async startProxied() {
        const main2 = join(REPO, "src", "server", "main.ts");
        const dir = join(base, "proxied");
        mkdirSync(join(dir, "config"), { recursive: true, mode: 0o700 });
        // self-signed certificate for webui.test (valid one day, only in the temp dir)
        execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1",
          "-subj", "/CN=webui.test", "-addext", "subjectAltName=DNS:webui.test"], { stdio: "ignore", timeout: 30_000 });
        const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
        const appHost = lan ?? "0.0.0.0"; // non-loopback: needs allowExternalBind, as in the real deployment
        const connectHost = lan ?? "127.0.0.1";
        const appPort = await freePort();
        const proxyPort = await freePort();
        const origin = `https://webui.test:${proxyPort}`;
        const cfg = join(dir, "config", "config.json");
        writeFileSync(cfg, JSON.stringify({ host: appHost, port: appPort, allowExternalBind: true, allowedOrigins: [origin], cookieSecure: true, herdrBin: bin, hideSessions: [] }));
        const penv: Record<string, string> = { ...env, HERDR_WEBUI_CONFIG: cfg, HOME: home, XDG_CONFIG_HOME: configRoot }; // never the user's HOME: the app writes state there
        const init2 = spawnSync(process.execPath, [main2, "init"], { env: penv, encoding: "utf8", timeout: 30_000 });
        const token2 = init2.stdout.trim();
        if (init2.status !== 0 || token2 === "") throw new Error(`proxied main.ts init failed (${init2.status}): ${init2.stderr.slice(0, 300)}`);
        let plog = "";
        const app = spawn(process.execPath, [main2, "serve"], { env: penv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        app.stdout!.on("data", (d) => (plog += d));
        app.stderr!.on("data", (d) => (plog += d));
        extraKills.push(() => { try { process.kill(-app.pid!, "SIGKILL"); } catch { /* gone */ } });

        // the proxy: TLS in, plain HTTP/WebSocket out, every header (Host, Origin, Cookie) unchanged
        const proxy = httpsServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (req, res) => {
          const up = httpRequest({ host: connectHost, port: appPort, method: req.method, path: req.url, headers: req.headers, agent: false }, (ur) => { res.writeHead(ur.statusCode!, ur.headers); ur.pipe(res); });
          up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
          req.pipe(up);
        });
        proxy.on("upgrade", (req, sock, head) => {
          const up = netConnect(appPort, connectHost, () => {
            let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
            for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
            up.write(`${raw}\r\n`);
            if (head.length) up.write(head);
            sock.pipe(up);
            up.pipe(sock);
          });
          up.on("error", () => sock.destroy());
          sock.on("error", () => up.destroy());
          sock.on("close", () => up.destroy());
        });
        await new Promise<void>((resolve) => proxy.listen(proxyPort, "127.0.0.1", resolve));
        extraKills.push(() => { proxy.close(); proxy.closeAllConnections(); });

        let up = false;
        for (let i = 0; i < 200 && !up; i++) {
          up = await new Promise<boolean>((resolve) => {
            const r = httpRequest({ host: connectHost, port: appPort, path: "/api/me", headers: { Host: `webui.test:${proxyPort}` } }, (res) => { res.resume(); resolve(res.statusCode === 401); });
            r.on("error", () => resolve(false));
            r.end();
          });
          if (!up) await sleep(100);
        }
        if (!up) throw new Error(`proxied app did not start:\n${plog.slice(0, 2000)}`);

        const pbrowser = await chromium.launch({ env, args: ["--host-resolver-rules=MAP webui.test 127.0.0.1"] });
        extraKills.push(() => { void pbrowser.close().catch(() => {}); });
        return {
          url: origin, appPort, appHost: connectHost, token: token2, browser: pbrowser,
          newContext: async (opts?: { storageState?: StorageState }) => { const c = await pbrowser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 800 }, storageState: opts?.storageState ?? anonymousState(origin) }); await guardStreams(c); return c; },
          direct: (o) => new Promise((resolve, reject) => {
            const headers: Record<string, string> = { Host: o.host, "Content-Type": "application/json" };
            if (o.origin) headers.Origin = o.origin;
            const r = httpRequest({ host: connectHost, port: appPort, method: o.method ?? "GET", path: o.path, headers, agent: false }, (res) => {
              let body = "";
              res.on("data", (d) => (body += d));
              res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
            });
            r.on("error", reject);
            r.end(o.body);
          }),
          log: () => plog,
        };
      },
      serverLog: () => (unitMode ? journal() : log),
      home,
      configDir: cfgDir,
      mkdir: (name) => { const d = join(base, name); mkdirSync(d, { recursive: true }); return d; },
      piStarts: () => (existsSync(join(home, "pi-started")) ? readFileSync(join(home, "pi-started"), "utf8").split("\n").filter(Boolean) : []),
      setPiMode: (mode) => { if (mode === "stuck") writeFileSync(join(home, "pi-mode"), "stuck\n"); else rmSync(join(home, "pi-mode"), { force: true }); },
      setProbeMode: (mode) => { if (mode === "fail") writeFileSync(join(home, "modelprobe-mode"), "fail\n"); else rmSync(join(home, "modelprobe-mode"), { force: true }); },
      setProbeModels: (models) => { writeFileSync(probeModels, `HERDR-MODELS ${JSON.stringify(models)}\n`, { mode: 0o600 }); },
      sessionList: () => {
        const r = spawnSync(bin, ["session", "list", "--json"], { env: cleanEnv(), encoding: "utf8", timeout: 10_000 });
        const list = JSON.parse(r.stdout).sessions as { name: string; running: boolean; default?: boolean }[];
        return Object.fromEntries(list.map((x) => [x.name, { running: x.running, default: x.default === true }]));
      },
      herdr: (name, ...args) => {
        const r = herdrSync(name, args);
        if (r.status !== 0) throw new Error(`herdr ${args.slice(0, 3).join(" ")} failed (${r.status}): ${(r.stdout + r.stderr).slice(0, 300)}`);
        return r.stdout;
      },
      testUnits: listTestUnits,
      sweep,
      stop,
    };
    return h;
  } catch (err) {
    await stop();
    throw err;
  }
}

export interface Problems { console: string[]; pageErrors: string[]; csp: string[] }
export interface E2EPage { page: Page; context: BrowserContext; problems: Problems; /** term.open messages the guard dropped because they named a session that is not a throwaway one */ blocked: string[] }

/**
 * The ONE place with the stream-guard rule: a term.open for a session that is not a throwaway of THIS run is dropped (the app
 * lists the user's real sessions and `#/` opens the first running one). `onSocket` (optional) sees every intercepted socket.
 */
function routeGuardedWs(context: BrowserContext, blocked: string[], onSocket?: (ws: WebSocketRoute) => void): Promise<void> {
  return context.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    onSocket?.(ws);
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      try {
        const o = JSON.parse(String(m)) as { t?: string; session?: string };
        if (o.t === "term.open" && !NAME_RE.test(String(o.session))) { blocked.push(String(o.session)); return; }
      } catch { /* not JSON: forward, the server rejects it */ }
      server.send(m);
    });
    server.onMessage((m) => ws.send(m));
    ws.onClose((code, reason) => { void server.close({ code, reason }); });
    server.onClose((code, reason) => { void ws.close({ code, reason }); });
  });
}

/**
 * Safety: the app lists the user's real sessions and `#/` opens the first running one. Never let a browser open a stream on a session
 * that is not a throwaway one (observe is read-only, but the e2e still must not touch them): such term.open messages are dropped here.
 * Returns the list of dropped session names.
 */
export async function guardStreams(context: BrowserContext): Promise<string[]> {
  const blocked: string[] = [];
  await routeGuardedWs(context, blocked);
  return blocked;
}

/**
 * Like guardStreams, but the intercepted sockets can be dropped on demand: a reconnect test needs the page's socket to die
 * (the browser's offline mode does NOT close an open websocket). The same guard rule applies (see routeGuardedWs).
 */
export async function guardStreamsDroppable(context: BrowserContext): Promise<{ blocked: string[]; drop(): void }> {
  const blocked: string[] = [];
  const sockets: WebSocketRoute[] = [];
  await routeGuardedWs(context, blocked, (ws) => { sockets.push(ws); });
  return { blocked, drop: () => { for (const s of sockets) { try { s.close(); } catch { /* already gone */ } } } };
}

/** A desktop-size context. Console errors, page errors and CSP violations are collected in `problems`. `loggedIn` reuses the cached login cookie. */
export async function openPage(h: Harness, loggedIn = true, size = { width: 1100, height: 800 }): Promise<E2EPage> {
  const context = await h.browser.newContext({ viewport: size, storageState: loggedIn ? await h.storageState() : anonymousState(h.url) });
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const blocked = await guardStreams(context);
  const page = await context.newPage();
  // the boot probe of /api/me answers 401 while logged out: Chrome logs that as a resource error, by design
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  return { page, context, problems, blocked };
}

export const cspViolations = (page: Page) => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

export async function login(h: Harness, page: Page, token = h.token): Promise<void> {
  await page.goto(h.url);
  await page.getByLabel("Token").fill(token);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** The REAL pty size of a pane (rows, cols), measured from /proc: the pane shell's controlling terminal. The app's own helper is never used to check the app. */
export function ptySize(t: Throwaway, pane: string): { rows: number; cols: number } {
  const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as {
    result: { process_info: { foreground_processes?: { pid?: number }[]; shell_pid?: number } };
  };
  const pids = [...(info.result.process_info.foreground_processes ?? []).map((p) => p.pid), info.result.process_info.shell_pid]
    .filter((p): p is number => typeof p === "number");
  for (const pid of pids) {
    for (const fd of ["0", "1", "2"]) {
      let link: string;
      try {
        link = readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue; // the fd is closed
      }
      if (!/^\/dev\/pts\/\d+$/.test(link)) continue;
      const out = execFileSync(existsSync("/usr/bin/stty") ? "/usr/bin/stty" : "stty", ["-F", link, "size"], { encoding: "utf8" }).trim();
      const [rows, cols] = out.split(/\s+/).map(Number);
      if (Number.isInteger(rows) && Number.isInteger(cols)) return { rows, cols };
    }
  }
  throw new Error(`no pty found for pane ${pane} (pids ${pids.join(",")})`);
}

/** The app's URL with the fill mode OFF (`?fill=off`, before the hash). Fill mode (default ON) resizes the REAL pane to what its cell
 * shows; the tests that assume an observe-only pane (tail view, size chip, clipping, the font follows the stage, busy/takeover) open with it.
 */
export const noFill = (url: string): string => url.replace("/#/", "/?fill=off#/");

/** Opens a pane in the workspace screen (its tab's route: a single-pane tab shows it big) and waits until its stream is live ("Take control" enabled). */
export async function openPane(h: Harness, page: Page, opts: { session?: Throwaway; pane?: string; fill?: "off"; base?: string } = {}): Promise<void> {
  const t = opts.session ?? h.session;
  const pane = opts.pane ?? t.pane;
  const base = opts.base ?? h.url;
  const tab = pane === t.pane ? t.tab : (JSON.parse(t.herdr("pane", "get", pane)) as { result: { pane: { tab_id: string } } }).result.pane.tab_id;
  const route = `/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(tab)}`;
  // the fill mode is off with ?fill=off, before the hash (the query belongs to the document, the hash to the app's router)
  await page.goto(opts.fill === "off" ? `${base}/?fill=off#${route}` : `${base}/#${route}`);
  await page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await page.locator('.main [data-testid="take-control"]:not([disabled]), .main [data-testid="release"]').first().waitFor({ timeout: 20_000 });
}

/** Text of the xterm screen of the (first) pane in the main area (DOM renderer rows). */
/** [lc76-2b] The sidebar folds the stopped sessions (only the selected one shows): opens that group; it stays open for the life of the page. */
export async function unfoldStopped(page: Page): Promise<void> {
  const toggle = page.getByTestId("side-stopped-toggle");
  await toggle.waitFor({ timeout: 30_000 });
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
}
export const screenText = (page: Page) => page.locator(".main .term-wrap .xterm-rows").first().innerText({ timeout: 5000 }).catch(() => "");

export async function waitScreen(page: Page, re: RegExp, timeout = 15_000): Promise<string> {
  const end = Date.now() + timeout;
  let last = "";
  while (Date.now() < end) {
    last = await screenText(page);
    if (re.test(last)) return last;
    await sleep(150);
  }
  throw new Error(`screen never matched ${re} within ${timeout} ms; last screen:\n${last.slice(-600)}`);
}

/** The pane's mode as the app shows it: `data-mode` on the pane element is "observe" (read-only) or "control". */
export const waitMode = (page: Page, mode: "observe" | "control", timeout = 15_000) =>
  page.locator(`.main [data-testid="pane"][data-mode="${mode}"]`).first().waitFor({ timeout });

export async function takeControl(page: Page): Promise<void> {
  await page.locator('.main [data-testid="take-control"]').first().click();
  await waitMode(page, "control");
  await page.locator(".main .pill-text", { hasText: "Controlling" }).first().waitFor({ timeout: 15_000 });
}

/** Types into the terminal of the main area (click first so xterm's textarea has focus). */
export async function typeIn(page: Page, text: string): Promise<void> {
  await page.locator(".main .term-wrap").first().click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

/** Processes whose command line matches the regex `needle` (pgrep -f). */
export function pgrep(needle: string): number[] {
  const r = spawnSync("pgrep", ["-f", "--", needle], { encoding: "utf8" });
  return r.stdout.split("\n").filter(Boolean).map(Number).filter((n) => n !== process.pid);
}

/** The herdr children the app spawned for a session: `herdr --session <name> terminal session observe|control ...` */
export const termChildren = (name: string) => pgrep(`--session ${guardSession(name)} terminal session`);

export async function waitUntil(what: string, fn: () => boolean | Promise<boolean>, timeout = 15_000): Promise<void> {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(150); }
  throw new Error(`timed out waiting for ${what}`);
}

export interface RawClient {
  ws: WebSocket;
  msgs: Record<string, unknown>[];
  send(m: object): void;
  /** stops reading from the socket (the kernel buffers fill up: a stalled phone) */
  stall(): void;
  resume(): void;
  close(): void;
}

/** A WebSocket client without a browser: logs in via the cached cookie and records every JSON message. */
export async function rawClient(h: Harness): Promise<RawClient> {
  const state = await h.storageState();
  const cookie = state.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const ws = new WebSocket(`${h.url.replace("http", "ws")}/ws`, { headers: { Origin: h.url, Cookie: cookie } });
  const msgs: Record<string, unknown>[] = [];
  ws.on("message", (d) => { try { msgs.push(JSON.parse(String(d))); } catch { /* ignore */ } });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); ws.once("unexpected-response", (_r, res) => reject(new Error(`ws upgrade refused: ${res.statusCode}`))); });
  const sock = (ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
  return { ws, msgs, send: (m) => ws.send(JSON.stringify(m)), stall: () => sock.pause(), resume: () => sock.resume(), close: () => ws.terminate() };
}

/** Hash URL of a tab (optionally zoomed on a pane), ids encoded like the app's `tabHref`. */
export const tabUrl = (h: Harness, t: Throwaway, tab: string, pane?: string) =>
  `${h.url}/#/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(tab)}${pane ? `/p/${encodeURIComponent(pane)}` : ""}`;

export interface WsLog { sent: Record<string, unknown>[]; received: Record<string, unknown>[] }

/** Records every JSON message of the page's WebSocket(s). Call before the first navigation. */
export function trackWs(page: Page): WsLog {
  const log: WsLog = { sent: [], received: [] };
  const parse = (p: string | Buffer) => { try { return JSON.parse(String(p)) as Record<string, unknown>; } catch { return undefined; } };
  page.on("websocket", (ws) => {
    ws.on("framesent", (f) => { const o = parse(f.payload); if (o) log.sent.push(o); });
    ws.on("framereceived", (f) => { const o = parse(f.payload); if (o) log.received.push(o); });
  });
  return log;
}

/**
 * Waits until the APP's tree of `session` contains `tab` (a raw client follows the same hub). A page that opens the route of a tab the hub does not know yet
 * is redirected once to the focused tab and stays there (by design), so fixtures created through the herdr CLI must be known before a page opens them.
 */
export async function waitTabKnown(h: Harness, session: string, tab: string, timeout = 20_000): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session });
    await waitUntil(`the app's tree of ${session} to contain tab ${tab}`, () => c.msgs.some((m) => m.t === "tree" && JSON.stringify(m).includes(`"${tab}"`)), timeout);
  } finally {
    c.close();
  }
}

/** Opens the "⋯" pane menu of the pane header inside `scope` (a cell, or the page when one pane shows); idempotent. Returns the menu body. The menu holds the zoom button, the size chip and the directory line [lc46]. */
export async function openPaneMenu(scope: Locator | Page): Promise<Locator> {
  const body = scope.getByTestId("pane-menu-body");
  if ((await body.count()) === 0) await scope.getByTestId("pane-menu").click();
  await body.waitFor({ state: "visible" });
  return body;
}

/** Closes the pane menu inside `scope` when it is open (the "⋯" button toggles it; no key is sent, so nothing can reach a controlled terminal) [lc46]. */
export async function closePaneMenu(scope: Locator | Page): Promise<void> {
  const body = scope.getByTestId("pane-menu-body");
  if ((await body.count()) === 0) return;
  await scope.getByTestId("pane-menu").click();
  await body.waitFor({ state: "detached" });
}

/** Opens one tab of the settings panel (settings-tab-look|alerts|quota|replies|models|integrations|diagnostics) and waits until it is selected [lc46, lc49]. */
export async function openSettingsTab(page: Page, id: "look" | "alerts" | "quota" | "replies" | "models" | "integrations" | "diagnostics"): Promise<void> {
  const tab = page.getByTestId(`settings-tab-${id}`);
  await tab.click();
  await waitUntil(`the ${id} settings tab`, async () => (await tab.getAttribute("aria-selected")) === "true", 10_000);
}

/** A team picker / new-session choice (radio or checkbox): the input is visually hidden, the user taps its label chip; throws when the input is not checked afterwards [lc46]. */
export async function chooseTeam(scope: Locator | Page, testId: string): Promise<void> {
  await scope.locator(`label.team-choice:has([data-testid="${testId}"])`).click();
  if (!(await scope.getByTestId(testId).isChecked())) throw new Error(`${testId} is not checked after tapping its chip`);
}

/** The roles fold is GONE [lc51]: the rows are always visible. A no-op now; kept so the container e2e (which still calls it) keeps working. */
export async function openRolesFold(_scope: Locator | Page): Promise<void> { /* nothing to open any more */ }

/** A team picker preset chip [lc51]: taps it and waits until it is the pressed one. */
export async function pickPreset(scope: Locator | Page, id: "small" | "medium" | "full"): Promise<void> {
  const chip = scope.getByTestId(`team-preset-${id}`);
  await chip.click();
  await waitUntil(`the ${id} preset chip to be pressed`, async () => (await chip.getAttribute("aria-pressed")) === "true", 5000);
}

/** A role checkbox of the team picker [lc51]: taps it and waits until it is checked (or unchecked). */
export async function tickRole(scope: Locator | Page, key: string, on = true): Promise<void> {
  const box = scope.getByTestId(`team-role-${key}`);
  await box.click();
  await waitUntil(`the ${key} role to be ${on ? "checked" : "unchecked"}`, async () => (await box.isChecked()) === on, 5000);
}

/** A model menu of the team picker [lc51, lc90-t8]: opens the two-step picker, picks `provider/id` and waits until the button shows it. */
export async function pickModel(scope: Locator | Page, key: string, model: string): Promise<void> {
  const btn = scope.getByTestId(`team-model-${key}`);
  await btn.click();
  const picker = scope.getByTestId("model-picker");
  await picker.waitFor({ state: "visible" });
  if (await picker.locator(`[data-testid="model-row"][data-ref="${model}"]`).count() === 0) {
    const back = picker.getByTestId("model-back");
    if (await back.count() > 0) await back.click();
    const provider = model.slice(0, model.indexOf("/"));
    await picker.locator(`[data-testid="model-provider"][data-p="${provider}"]`).click();
  }
  await picker.locator(`[data-testid="model-row"][data-ref="${model}"]`).click();
  await picker.waitFor({ state: "detached" });
  await waitUntil(`the ${key} model to be ${model}`, async () => (await btn.innerText()).includes(model), 5000);
}
