// herdr CLI adapter: session list / stop and the lifecycle wrappers (lifecycle spec).
// Argv arrays only, never a shell; free text never goes into argv. Error text
// (stdout/stderr) is never propagated; failures surface as Error with a code
// message ("failed" | "not_found").
import { TEAM_MODEL_RE } from "../../shared/team.ts";
import { splitLaunchRef } from "../../shared/launchmodels.ts";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { childEnv } from "./env.ts";
import { assertSafePodmanArgv, type ContainerSpec } from "../podmanargv.ts";
import { MOUNT_PATH_RE } from "../sessionmodes.ts";
import { isPaneId, isSessionName, isUnitName } from "../ids.ts";
/**
 * [A2 + the reviews] NOTHING under /proc is ever a reach path (the absolute-symlink escape
 * is real: /proc/<pid>/root, /proc/self/root, /proc/<pid>/task/<tid>/root, /proc/<pid>/cwd,
 * doubled slashes, /./ components). The check runs against the RESOLVED path.
 */
export const PROC_ROOT_RE = /^\/proc(?:\/|$)/;

/** What a session-scoped call carries: the reach root plus the data dir it must live under. */
export interface Reach {
  root: string;
  dataDir: string;
}

/**
 * [T6-fix m1] The ONE trusted data dir: set once at startup by containersFor (realpath'd);
 * a second call with a DIFFERENT value throws. The CLI/socket/stream modules validate reach
 * roots against THIS value, never a per-call one - a forged Reach with an attacker-chosen
 * root+dataDir pair cannot pass.
 */
let trustedDataDir: string | undefined;
export function setReachDataDir(dataDir: string): void {
  const real = resolve(dataDir); // [r4] the CALLER realpaths: T17 passes the realpath'd data dir (noted in its row)
  if (trustedDataDir !== undefined && trustedDataDir !== real) throw new Error("failed"); // set once
  trustedDataDir = real;
}
/** The trusted data dir once set (undefined before the T17 startup wiring). */
export function trustedReachDataDir(): string | undefined {
  return trustedDataDir;
}

/**
 * [A2 + secrev m1/Opus M1 + T6-fix m1] The reach root is EXACTLY
 * `<dataDir>/r/<8 hex>` ([BUG #6] the short form) - a lookalike under a project dir or any /proc
 * shape refuses. The dataDir is the TRUSTED one when set; a per-call value is only
 * consulted before the startup wiring (tests that never set it).
 */
export function validReachRoot(cfgRoot: string): boolean {
  const trusted: string | undefined = trustedDataDir;
  if (trusted === undefined || trusted === "" || !trusted.startsWith("/") || trusted.includes("..")) return false; // [T6-fix2 O5] fail CLOSED until setReachDataDir ran (T17 calls it once at startup)
  if (!MOUNT_PATH_RE.test(cfgRoot) || resolve(cfgRoot) !== cfgRoot) return false;
  if (PROC_ROOT_RE.test(cfgRoot)) return false; // the wide /proc refusal, on the resolved path above
  // [BUG #6 + BUG #7] the reach root is SHORT: <dataDir>/r/<8 hex> - the budget is the
  // LONGEST socket (herdr-client.sock: <dataDir>/r/<hex>/herdr/sessions/<name>/
  // herdr-client.sock <= 107, see reachSocketPathLen); the old 'container-reach' spelled
  // the reach out of budget.
  const suffix = /\/r\/([0-9a-f]{8})$/.exec(cfgRoot);
  if (suffix === null) return false;
  const prefix = resolve(trusted, "r");
  return cfgRoot === join(prefix, suffix[1]!);
}

export const TIMEOUT_MS = 10_000; // the shared CLI wrapper cap (list, unitState, stop)
export const SPAWN_TIMEOUT_MS = 10_000; // systemd-run itself must return at once
const UNIT_TIMEOUT_MS = 20_000; // systemctl stop / workspace create
const AGENT_START_TIMEOUT_MS = 75_000; // herdr waits for the agent to become ready
const MAX_OUTPUT = 8 * 1024 * 1024; // spec: cap a child's stdout

export interface CliSession {
  name: string;
  running: boolean;
  directory: string;
  socket: string;
  default: boolean;
}

// herdr session list --json -> {sessions:[{default,name,running,session_dir,socket_path}]} (M0 FACT)
function run(bin: string, args: string[], timeoutMs: number = TIMEOUT_MS, cfgRoot?: string, reachDataDir?: string): Promise<{ stdout: string; stderr: string; code: number }> {
  if (cfgRoot !== undefined && !validReachRoot(cfgRoot)) return Promise.reject(new Error("failed")); // validated BEFORE any spawn, against the TRUSTED dataDir only
  const env = childEnv(process.env);
  if (cfgRoot !== undefined) env.XDG_CONFIG_HOME = cfgRoot;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      reject(new Error("failed"));
      return;
    }
    // buffers are concatenated and decoded ONCE on close: decoding chunk by chunk splits multi-byte chars (A1-8)
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill("SIGKILL");
      reject(new Error("failed"));
    }, timeoutMs);
    const onData = (d: Buffer, into: Buffer[]) => {
      if (done) return;
      total += d.length;
      if (total > MAX_OUTPUT) {
        done = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        reject(new Error("failed"));
        return;
      }
      into.push(d);
    };
    child.on("error", () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error("failed"));
    });
    child.stdout?.on("data", (d: Buffer) => onData(d, stdoutChunks));
    child.stderr?.on("data", (d: Buffer) => onData(d, stderrChunks));
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"), // real herdr prints its {error:{code}} answers on stderr (verified 0.9.5)
        code: code ?? -1,
      });
    });
  });
}

// Map a non-zero exit to an Error code; herdr's own error text stays out of the
// message. Real herdr answers errors on STDERR (verified), the fake may use stdout:
// both streams are checked.
function failure(code: number, stdout: string, stderr = ""): Error {
  for (const out of [stdout, stderr]) {
    try {
      const parsed = JSON.parse(out);
      const c = parsed?.error?.code ?? parsed?.code;
      if (typeof c === "string") {
        if (c.includes("not_found")) return new Error("not_found");
        if (c === "timeout") return new Error("timeout"); // herdr's own readiness timeout
      }
    } catch {
      /* not JSON: plain failure */
    }
  }
  return new Error("failed");
}

export async function listSessions(bin: string): Promise<CliSession[]> {
  const { stdout, stderr, code } = await run(bin, ["session", "list", "--json"]);
  if (code !== 0) throw failure(code, stdout, stderr);
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new Error("failed");
  }
  const sessions = (raw as { sessions?: unknown })?.sessions;
  if (!Array.isArray(sessions)) throw new Error("failed");
  const out: CliSession[] = [];
  for (const s of sessions) {
    const e = s as Record<string, unknown>;
    if (
      typeof e.name !== "string" || typeof e.running !== "boolean" || typeof e.default !== "boolean" ||
      typeof e.session_dir !== "string" || typeof e.socket_path !== "string"
    ) {
      throw new Error("failed");
    }
    out.push({ name: e.name, running: e.running, directory: e.session_dir, socket: e.socket_path, default: e.default });
  }
  return out;
}

export async function stopSession(bin: string, name: string, reach?: Reach): Promise<void> {
  if (!isSessionName(name)) throw new Error("not_found"); // last checkpoint before argv
  const { stdout, stderr, code } = await run(bin, ["session", "stop", name, "--json"], TIMEOUT_MS, reach?.root, reach?.dataDir);
  if (code !== 0) throw failure(code, stdout, stderr);
}

export async function deleteSession(bin: string, name: string): Promise<void> {
  if (!isSessionName(name)) throw new Error("not_found"); // last checkpoint before argv
  const { stdout, stderr, code } = await run(bin, ["session", "delete", name, "--json"]);
  if (code !== 0) throw failure(code, stdout, stderr);
}

/** Unit name for one lifecycle request: herdr-webui-<name>-<8 hex>.service, a fresh suffix per call. */
export function unitNameFor(name: string, rand: () => string = () => randomBytes(4).toString("hex")): string {
  return `herdr-webui-${name}-${rand()}.service`;
}

/**
 * Start a herdr server as a transient user service (lifecycle spec, exact argv).
 * The unit is re-checked with isUnitName right before argv - and it must be THIS
 * request's unit: `systemctl stop` expands globs, so nothing that is not one of
 * OUR units for THIS name may ever reach it. The env is allowlisted here
 * (childEnv), never trusted from the caller.
 */
export async function spawnServer(o: {
  systemdRunBin: string;
  herdrBin: string;
  name: string;
  unit: string;
  path: string;
  env: NodeJS.ProcessEnv;
  /** [lc35] present = a container session: the podman argv replaces the herdr server argv. */
  container?: ContainerSpec;
  /** [T4-fix m2] the app data dir: the expected env-file path is DERIVED here, never trusted from the spec. */
  containerDataDir?: string;
}): Promise<void> { // async so validation throws become rejections for await/assert.rejects callers
  if (!isSessionName(o.name)) throw new Error("failed");
  if (!isUnitName(o.unit) || !o.unit.startsWith(`herdr-webui-${o.name}-`)) throw new Error("failed");
  if (!isAbsolute(o.systemdRunBin) || !isAbsolute(o.herdrBin)) throw new Error("failed");
  if (typeof o.path !== "string" || o.path === "" || o.path.length > 2048 || o.path.split(":").some((d) => !isAbsolute(d))) {
    throw new Error("failed");
  }
  const xdg = o.env.XDG_CONFIG_HOME;
  let containerArgv: readonly string[] | undefined;
  const unitProps: string[] = [];
  if (o.container !== undefined) {
    // [T4-fix m2] the env-file path is DERIVED here (<dataDir>/container-env/<name>.env),
    // never taken from the spec: a forged spec cannot point --env-file anywhere else; and
    // unitProps must EQUAL the constant pair (a forged --property=ExecStartPre is impossible)
    if (typeof o.containerDataDir !== "string" || !o.containerDataDir.startsWith("/") || o.containerDataDir.includes("..")) throw new Error("failed");
    const expectedEnvFile = `${o.containerDataDir}/container-env/${o.name}.env`;
    if (!o.container.podmanBin.startsWith("/") || o.container.podmanBin.includes("..")) throw new Error("failed"); // [m6c] the absolute-binary check (the tautology is gone)
    if (o.container.unitProps.length !== 2 || o.container.unitProps[0] !== "--property=StandardError=journal" || o.container.unitProps[1] !== "--property=TimeoutStopSec=20") throw new Error("failed");
    assertSafePodmanArgv(o.container.argv, expectedEnvFile, o.unit); // the structural scan: the DERIVED env file + THE expected unit
    containerArgv = o.container.argv;
    unitProps.push(...o.container.unitProps); // [A1] the constant pair ONLY: the container unit carries no net dependency
  }
  const argv = [
    "--user", "--collect", "--quiet",
    `--unit=${o.unit}`,
    "--property=Type=simple",
    "--property=KillMode=control-group",
    ...(o.container !== undefined ? [] : ["--property=TimeoutStopSec=15s"]),
    ...unitProps,
    "--property=StandardOutput=null",
    "--property=UnsetEnvironment=HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV",
    `--setenv=PATH=${o.path}`,
    ...(o.container?.podmanHome !== undefined ? [`--setenv=HOME=${o.container.podmanHome}`] : ["--setenv=HOME"]),
    // name-only --setenv resolves from systemd-run's own env; an empty value there would
    // override the manager's locale with "" — so only set what the app actually has (Task 0 fact b)
    ...(o.env.LANG ? ["--setenv=LANG"] : []),
    // XDG_CONFIG_HOME carries its VALUE (the session dir must land in the app's config home)
    ...(o.container === undefined && typeof xdg === "string" && xdg !== "" && isAbsolute(xdg) ? [`--setenv=XDG_CONFIG_HOME=${xdg}`] : []),
    "--", ...(o.container !== undefined ? [o.container.podmanBin, ...containerArgv!] : [o.herdrBin, "--session", o.name, "server"]),
  ];
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(o.systemdRunBin, argv, { env: childEnv(o.env), stdio: "ignore" }); // no shell, no pipes: the server outlives us
    } catch {
      reject(new Error("failed"));
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill("SIGKILL");
      reject(new Error("timeout")); // the start job may still be queued: the caller must be able to tell
    }, SPAWN_TIMEOUT_MS);
    child.on("error", () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error("failed"));
    });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("failed"));
    });
  });
}

/** systemctl --user show -p ActiveState,MainPID <unit>: is the unit up and does it have a main process? */
export async function unitState(systemctlBin: string, unit: string): Promise<{ active: boolean; mainPid: number }> {
  if (!isUnitName(unit) || !isAbsolute(systemctlBin)) throw new Error("failed");
  const { stdout, stderr, code } = await run(systemctlBin, ["--user", "show", "-p", "ActiveState,MainPID", unit]);
  if (code !== 0) throw new Error("failed");
  const active = /^ActiveState=(.*)$/m.exec(stdout)?.[1];
  const pid = /^MainPID=(\d+)$/m.exec(stdout)?.[1];
  if (active === undefined || pid === undefined) throw new Error("failed");
  return { active: active === "active", mainPid: Number(pid) };
}

/** systemctl --user stop <unit> — only ever called with a unit this app created (isUnitName). */
export async function stopUnit(systemctlBin: string, unit: string): Promise<void> {
  if (!isUnitName(unit) || !isAbsolute(systemctlBin)) throw new Error("failed");
  const { stdout, stderr, code } = await run(systemctlBin, ["--user", "stop", unit], UNIT_TIMEOUT_MS);
  if (code !== 0) throw failure(code, stdout, stderr);
}

// herdr workspace create answers {result:{workspace:{workspace_id},tab,root_pane:{pane_id}}}
// (REAL shape, verified against the binary 0.9.5: the IDs are OBJECTS, not strings)
export async function workspaceCreate(bin: string, session: string, cwd: string, label: string, reach?: Reach): Promise<{ workspaceId: string; rootPane: string }> {
  // the label is a POSITIONAL argument: anything option-shaped would be read as an option
  if (!isSessionName(session) || !isSessionName(label) || !isAbsolute(cwd)) throw new Error("failed");
  const { stdout, stderr, code } = await run(bin, ["--session", session, "workspace", "create", "--cwd", cwd, "--label", label], UNIT_TIMEOUT_MS, reach?.root, reach?.dataDir);
  if (code !== 0) throw failure(code, stdout, stderr);
  let raw: any;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new Error("failed");
  }
  const workspaceId = raw?.result?.workspace?.workspace_id;
  const rootPane = raw?.result?.root_pane?.pane_id;
  if (typeof workspaceId !== "string" || workspaceId === "" || !isPaneId(rootPane)) throw new Error("failed");
  return { workspaceId, rootPane };
}

/**
 * herdr agent start <name> --kind pi --pane <id>: herdr itself waits for the agent's
 * readiness. The wrapper limit is herdr's --timeout plus 5 s, so herdr's own timeout
 * error (mapped to "timeout") normally wins and the SIGKILL is only the backstop.
 */
export async function agentStart(bin: string, session: string, pane: string, name: string = "pi", timeoutMs: number = AGENT_START_TIMEOUT_MS, leadName?: string, reach?: Reach, model?: string): Promise<void> {
  // the name is a POSITIONAL argument: anything option-shaped would be read as an option
  if (!isSessionName(session) || !isPaneId(pane) || !isSessionName(name)) throw new Error("failed");
  // the team lead's herdr name (start team spec): <session>.lead, checked BEFORE any spawn
  if (leadName !== undefined && (leadName !== `${session}.lead` || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}[.]lead$/.test(leadName))) throw new Error("failed");
  // [lc51 + lc90-t2] a model (team lead or solo): TEAM_MODEL_RE shape only - never an option injection
  if (model !== undefined && !TEAM_MODEL_RE.test(model)) throw new Error("failed");
  const herdrTimeout = timeoutMs - 5_000;
  if (!(herdrTimeout > 3_000) || herdrTimeout > 300_000) throw new Error("failed"); // herdr's own floor and cap
  // [lc130] the ref's provider rides its own flag, so pi never sends the id to another provider
  const ref = model === undefined ? undefined : splitLaunchRef(model);
  const modelArgs = model === undefined ? [] : ref === undefined ? ["--model", model] : ["--provider", ref.provider, "--model", ref.id];
  const tail = leadName === undefined
    ? (model === undefined ? [] : ["--", ...modelArgs])
    : ["--", "--name", leadName, ...modelArgs];
  const { stdout, stderr, code } = await run(bin, ["--session", session, "agent", "start", name, "--kind", "pi", "--pane", pane, "--timeout", String(herdrTimeout), ...tail], timeoutMs, reach?.root, reach?.dataDir);
  if (code !== 0) throw failure(code, stdout, stderr);
}

/** A pid from herdr's JSON: strictly a small positive integer, in ANY position of argv. */
export function parsePid(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,7}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 && n < 4_194_304 ? n : undefined; // Linux pid_max upper bound
}

/** The pty-size budget: paneProcessInfo stops collecting here (ptysize tries at most this many pids). */
export const MAX_PROCESS_PIDS = 4;

// herdr --session <s> pane process-info --pane <id> answers
// {result:{process_info:{foreground_processes:[{pid,...}],shell_pid}}} (REAL shape,
// verified against the binary; errors land on stderr with rc 1 like the other CLI
// answers). Returns the foreground pids in order, then the shell pid, deduped; the
// collection stops at MAX_PROCESS_PIDS so a huge answer cannot cost an O(n^2) dedupe.
export async function paneProcessInfo(bin: string, session: string, pane: string, reach?: Reach): Promise<number[]> {
  if (!isSessionName(session) || !isPaneId(pane)) throw new Error("failed");
  const { stdout, stderr, code } = await run(bin, ["--session", session, "pane", "process-info", "--pane", pane], TIMEOUT_MS, reach?.root, reach?.dataDir);
  if (code !== 0) throw failure(code, stdout, stderr);
  let raw: any;
  try {
    raw = JSON.parse(stdout);
  } catch {
    throw new Error("failed");
  }
  const info = raw?.result?.process_info;
  if (typeof info !== "object" || info === null) throw new Error("failed");
  const pids: number[] = [];
  const push = (v: unknown) => {
    const pid = parsePid(v);
    if (pid !== undefined && !pids.includes(pid)) pids.push(pid);
  };
  if (Array.isArray(info.foreground_processes)) {
    for (const p of info.foreground_processes) {
      push((p as { pid?: unknown })?.pid);
      if (pids.length >= MAX_PROCESS_PIDS) break; // stop collecting: never dedupe a huge answer
    }
  }
  push(info.shell_pid); // the fallback (dropped by the caller's cap when the foreground filled it)
  return pids;
}
