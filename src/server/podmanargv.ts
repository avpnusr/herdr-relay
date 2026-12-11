// The podman run argv builder ([lc35] T4): a CONSTANT template with the hardening flags
// (--rm --pull=never --init --userns=keep-id --network none --cap-drop=ALL
// --security-opt=no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev
// --stop-timeout=10), the limits, the server-owned --env-file, the fixed --env constants
// and the mounts as --mount rows (never -v/--volume). A1: no netUnit - the container
// unit carries no dependency on the net unit (A1: a proxy crash must never kill the
// session); the NET unit alone is PartOf/BindsTo/After= the container unit (T13).
// assertSafePodmanArgv is the denylist scan run by
// spawnServer before any child exists: a credential never rides argv (the env file's
// CONTENT is read by entry.sh, its path is argv).
import { isSessionName, isUnitName } from "./ids.ts";
import { MOUNT_PATH_RE } from "./sessionmodes.ts";
import { TEAM_PATH_RE } from "../shared/team.ts";

const INSTANCE_RE = /^[0-9a-f]{8}$/;
const IMAGE_RE = /^[a-z0-9./:_@-]{1,128}$/;
const MEMORY_RE = /^\d{1,5}[mg]$/;
const EXEC_ROLE_RE = /^[a-z][a-z0-9]{0,19}$/; // the exec roles csv element (the spec template)
const EXEC_ROLES_RE = /^[a-z][a-z0-9]{0,19}(,[a-z][a-z0-9]{0,19}){0,15}$/;
const EXEC_DEADLINE_RE = /^(?:[1-9]|[1-9][0-9]{1,2})$/; // 1..600 as a plain integer, no sign, no padding
const TEAM_RUN_SH = "/usr/local/bin/team-run.sh";

/** The ssh-over-proxy command (S2-pending): one clearly named constant, adjusted when the spike result lands. */
export const GIT_SSH_COMMAND = 'ssh -o ProxyCommand="socat - PROXY:127.0.0.1:%h:%p,proxyport=3128"';

/** The ONLY --env entries the container gets (a fixed allowlist, no request-chosen env). */
export const ENV_CONSTANTS: readonly string[] = Object.freeze([
  "HOME=/home/agent",
  "SHELL=/bin/bash",
  "XDG_CONFIG_HOME=/cfg",
  "HTTP_PROXY=http://127.0.0.1:3128",
  "HTTPS_PROXY=http://127.0.0.1:3128",
  "ALL_PROXY=http://127.0.0.1:3128",
  "NO_PROXY=127.0.0.1,localhost",
  "NODE_USE_ENV_PROXY=1",
  "NODE_OPTIONS=--disable-warning=UNDICI-EHPA", // [A3 G2] the bundled node 22.23 warns on every proxied fetch without it
  "SSH_AUTH_SOCK=/run/hw/agent/agent.sock",
  `GIT_SSH_COMMAND=${GIT_SSH_COMMAND}`,
]);

export interface RunInput {
  name: string;
  unit: string;
  uid: number;
  gid: number;
  /** 8 hex of the sha256 of the config dir: the instance label. */
  instance: string;
  image: string;
  limits: { memory: string; cpus: number; pids: number };
  mounts: ReadonlyArray<{ src: string; dst: string; ro: boolean }>;
  /** The server-owned 0600 env file (its CONTENT never rides argv). */
  envFile: string;
}

/** What spawnServer needs to start the container unit (podmanBin/podmanHome ride the systemd env). */
export interface ContainerSpec {
  podmanBin: string;
  podmanHome?: string;
  /** The tail after `--`, starting with "run". */
  argv: readonly string[];
  /** The extra --property rows for the container unit. */
  unitProps: readonly string[];
  /** The server-owned env file (spawnServer re-scans the argv against exactly this path). */
  envFile: string;
}

function safeMountPath(p: unknown): p is string {
  return typeof p === "string" && MOUNT_PATH_RE.test(p);
}

/** Build the constant template. Every input is validated FIRST: a request can never choose flags, paths or the image. */
export function podmanRunArgv(i: RunInput & { podmanBin: string; podmanHome?: string }): ContainerSpec {
  const fail = (): never => {
    throw new Error("failed");
  };
  if (!isSessionName(i.name)) fail();
  if (!isUnitName(i.unit) || !i.unit.startsWith(`herdr-webui-${i.name}-`)) fail();
  if (typeof i.podmanBin !== "string" || !i.podmanBin.startsWith("/") || i.podmanBin.includes("..")) fail();
  if (i.podmanHome !== undefined && (typeof i.podmanHome !== "string" || !i.podmanHome.startsWith("/") || i.podmanHome.includes(".."))) fail();
  if (typeof i.uid !== "number" || !Number.isSafeInteger(i.uid) || i.uid < 1) fail();
  if (typeof i.gid !== "number" || !Number.isSafeInteger(i.gid) || i.gid < 1) fail();
  if (typeof i.instance !== "string" || !INSTANCE_RE.test(i.instance)) fail();
  if (typeof i.image !== "string" || !IMAGE_RE.test(i.image)) fail();
  if (typeof i.limits?.memory !== "string" || !MEMORY_RE.test(i.limits.memory)) fail();
  if (typeof i.limits?.cpus !== "number" || !Number.isFinite(i.limits.cpus) || i.limits.cpus < 0.5 || i.limits.cpus > 64) fail();
  if (typeof i.limits?.pids !== "number" || !Number.isSafeInteger(i.limits.pids) || i.limits.pids < 64 || i.limits.pids > 32768) fail();
  if (!safeMountPath(i.envFile)) fail();
  if (!Array.isArray(i.mounts)) fail();
  for (const m of i.mounts) {
    if (typeof m !== "object" || m === null || !safeMountPath(m.src) || !safeMountPath(m.dst) || typeof m.ro !== "boolean") fail();
  }
  const ctr = i.unit.replace(/\.service$/, "");
  const argv = [
    "run",
    "--rm",
    "--pull=never",
    "--init",
    "--name", ctr,
    "--label", `herdr-webui.session=${i.name}`,
    "--label", `herdr-webui.instance=${i.instance}`,
    "--userns=keep-id",
    "--user", `${i.uid}:${i.gid}`,
    "--network", "none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev",
    "--stop-timeout=10",
    "--memory", i.limits.memory,
    "--memory-swap", i.limits.memory, // [lc40] T3] pinned to memory on EVERY container: podman's default would add as much swap again
    "--cpus", String(i.limits.cpus),
    "--pids-limit", String(i.limits.pids),
    "--ulimit", "nofile=4096:4096", // [T9-fix m3] bounds containerOwns' fd walk; matches the proof caps
    "--env-file", i.envFile,
    ...ENV_CONSTANTS.flatMap((e) => ["--env", e]),
    ...i.mounts.flatMap((m) => ["--mount", `type=bind,src=${m.src},dst=${m.dst}${m.ro ? ",ro" : ""}`]),
    i.image,
    "/usr/local/bin/entry.sh",
    i.name,
  ];
  assertSafePodmanArgv(argv, i.envFile); // the builder's own output must always pass
  return {
    podmanBin: i.podmanBin,
    ...(i.podmanHome !== undefined ? { podmanHome: i.podmanHome } : {}),
    argv,
    unitProps: ["--property=StandardError=journal", "--property=TimeoutStopSec=20"],
    envFile: i.envFile,
  };
}

/** [lc40] T5] The exec argv template inputs: the 64-hex container ID (never the name),
 *  OUR uid:gid, the session name, the roles csv, the INNER deadline seconds and the
 *  project dir (the mode entry's dir). */
export interface ExecInput {
  uid: number;
  gid: number;
  id: string;
  session: string;
  roles: readonly string[];
  deadlineS: number;
  dir: string;
}

/** [lc40] T5] The CONSTANT exec template:
 *  exec --user <uid>:<gid> <64-hex id> /usr/local/bin/team-run.sh <session> <roles-csv> <deadline-s> <project dir>
 *  Every input is validated FIRST (throws Error("failed")); the builder's own output must
 *  always pass assertSafeExecArgv. */
export function podmanExecArgv(i: ExecInput): string[] {
  const fail = (): never => {
    throw new Error("failed");
  };
  if (typeof i.uid !== "number" || !Number.isSafeInteger(i.uid) || i.uid < 1) fail(); // never 0
  if (typeof i.gid !== "number" || !Number.isSafeInteger(i.gid) || i.gid < 1) fail();
  if (typeof i.id !== "string" || !/^[0-9a-f]{64}$/.test(i.id)) fail();
  if (!isSessionName(i.session)) fail();
  if (!Array.isArray(i.roles) || i.roles.length < 1 || i.roles.length > 16 || i.roles.some((r) => typeof r !== "string" || !EXEC_ROLE_RE.test(r))) fail();
  if (typeof i.deadlineS !== "number" || !Number.isSafeInteger(i.deadlineS) || i.deadlineS < 1 || i.deadlineS > 600) fail();
  // the dir: the team path charset AND the mount charset (the entry's dir always passed
  // MOUNT_PATH_RE; a ".." or a space can never ride the exec argv)
  if (typeof i.dir !== "string" || !TEAM_PATH_RE.test(i.dir) || !MOUNT_PATH_RE.test(i.dir)) fail();
  const argv = ["exec", "--user", `${i.uid}:${i.gid}`, i.id, TEAM_RUN_SH, i.session, i.roles.join(","), String(i.deadlineS), i.dir];
  assertSafeExecArgv(argv, { id: i.id, dir: i.dir }); // the builder's own output always passes
  return argv;
}

/** [lc40] T5] The STRUCTURAL exec scan, positional like the run scan: exactly nine
 *  tokens in this exact order - any extra flag (--env, --env-file, --privileged, -d, -i,
 *  -t, --workdir, ...) shifts a position and fails. The id and the dir are pinned
 *  byte-exact against the caller's freshly-proved values. Throws Error("failed"). */
export function assertSafeExecArgv(argv: readonly string[], expect: { id: string; dir: string }): void {
  const fail = (): never => {
    throw new Error("failed");
  };
  if (!Array.isArray(argv) || argv.length !== 9) fail();
  if (argv[0] !== "exec" || argv[1] !== "--user") fail();
  if (!/^[1-9]\d*:[1-9]\d*$/.test(argv[2]!)) fail(); // OUR uid:gid, never 0:0
  if (argv[3] !== expect.id || !/^[0-9a-f]{64}$/.test(argv[3]!)) fail(); // the fresh 64-hex id, byte-exact
  if (argv[4] !== TEAM_RUN_SH) fail();
  if (argv[5] === undefined || !isSessionName(argv[5])) fail();
  if (argv[6] === undefined || !EXEC_ROLES_RE.test(argv[6])) fail(); // the roles csv
  if (argv[7] === undefined || !EXEC_DEADLINE_RE.test(argv[7]) || Number(argv[7]) > 600) fail();
  if (argv[8] !== expect.dir || !TEAM_PATH_RE.test(argv[8]) || !MOUNT_PATH_RE.test(argv[8])) fail(); // the entry's dir, byte-exact
  for (const a of argv) {
    if (typeof a !== "string" || a.length === 0 || a.includes("\0") || a.includes("\n")) fail();
  }
}

const DENYLIST_SECURITY = new Set(["label=disable", "seccomp=unconfined", "apparmor=unconfined"]);
const MOUNT_ARG_RE = /^type=bind,src=(\/[A-Za-z0-9._@+=/-]{1,1024}),dst=(\/[A-Za-z0-9._@+=/-]{1,1024})(,ro)?$/;
const BAD_MOUNT_RE = /(?:^|,)(?:src|destination|dst)=(?:[^,]*\/\.ssh|[^,]*\/\.config|[^,]*podman\.sock|[^,]*docker\.sock)/i;

/**
 * [T4-fix m1] The STRUCTURAL scan: the argv is walked against the template position by
 * position - the exact flags in this exact order, each value by its own rule, then
 * exactly one image, /usr/local/bin/entry.sh, the name, NOTHING else. A partial denylist
 * keeps lagging podman's option surface; a structure cannot be extended by an attacker.
 * Throws Error("failed") - the caller maps it to a refusal WITHOUT spawning.
 */
export function assertSafePodmanArgv(argv: readonly string[], allowedEnvFile?: string, expectedUnit?: string): void {
  const fail = (): never => {
    throw new Error("failed");
  };
  if (!Array.isArray(argv) || argv[0] !== "run") fail();
  // the exact template, position by position
  const expect = (k: number, ...words: string[]): void => {
    for (let i = 0; i < words.length; i++) {
      if (argv[k + i] !== words[i]) fail();
    }
  };
  let k = 1;
  expect(k, "--rm", "--pull=never", "--init");
  k += 3;
  expect(k, "--name");
  const ctr = argv[k + 1];
  if (typeof ctr !== "string" || !/^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}$/.test(ctr)) fail(); // the container name (the unit minus .service)
  if (expectedUnit !== undefined && ctr !== expectedUnit.replace(/\.service$/, "")) fail(); // [batch-3 m3] the --name value IS the expected unit minus .service (exact, not a prefix)
  k += 2;
  expect(k, "--label");
  if (argv[k + 1] !== `herdr-webui.session=${ctr.replace(/^herdr-webui-/, "").replace(/-[0-9a-f]{8}$/, "")}`) fail();
  k += 2;
  expect(k, "--label");
  if (argv[k + 1] === undefined || !/^herdr-webui\.instance=[0-9a-f]{8}$/.test(argv[k + 1])) fail();
  k += 2;
  expect(k, "--userns=keep-id");
  k += 1;
  expect(k, "--user");
  if (argv[k + 1] === undefined || !/^[1-9]\d*:[1-9]\d*$/.test(argv[k + 1])) fail(); // [m6b] 0:0 refused
  k += 2;
  expect(k, "--network", "none");
  k += 2;
  expect(k, "--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only");
  k += 3;
  expect(k, "--tmpfs");
  if (argv[k + 1] !== "/tmp:rw,nosuid,nodev") fail();
  k += 2;
  expect(k, "--stop-timeout=10");
  k += 1;
  expect(k, "--memory");
  if (argv[k + 1] === undefined || !/^\d{1,5}[mg]$/.test(argv[k + 1])) fail();
  const mem = argv[k + 1];
  k += 2;
  expect(k, "--memory-swap");
  if (argv[k + 1] !== mem) fail(); // [lc40] T3] exactly the memory value, right after it, on EVERY container
  k += 2;
  expect(k, "--cpus");
  if (argv[k + 1] === undefined || !/^\d+(\.\d+)?$/.test(argv[k + 1])) fail();
  k += 2;
  expect(k, "--pids-limit");
  if (argv[k + 1] === undefined || !/^\d{2,5}$/.test(argv[k + 1])) fail();
  k += 2;
  expect(k, "--ulimit");
  if (argv[k + 1] !== "nofile=4096:4096") fail(); // [T9-fix m3] the fd cap the proof relies on
  k += 2;
  expect(k, "--env-file");
  const envFile = argv[k + 1];
  if (typeof envFile !== "string" || envFile === "" || allowedEnvFile === undefined || envFile !== allowedEnvFile) fail(); // ONLY the exact server-owned path
  k += 2;
  // the fixed --env constants, in order, complete
  for (const e of ENV_CONSTANTS) {
    expect(k, "--env", e);
    k += 2;
  }
  // the mounts: --mount type=bind,src=...,dst=...[,ro] ONLY
  while (argv[k] === "--mount") {
    const v = argv[k + 1];
    if (typeof v !== "string") fail();
    const m = MOUNT_ARG_RE.exec(v);
    if (m === null) fail(); // not type=bind with charset-clean src/dst and at most ,ro
    if (BAD_MOUNT_RE.test(v)) fail(); // ~/.ssh, ~/.config, container sockets
    if (/(?:^|,)src=(?:[^,]*\/run\/user\/[^,]*)(?:,|$)/.test(v)) fail(); // $XDG_RUNTIME_DIR
    if (v.includes("..")) fail();
    const rawSrc: string | undefined = m?.[1];
    const srcPath = typeof rawSrc === "string" && rawSrc.length > 0 ? rawSrc : (fail(), "");
    // [m6d] the root and the system trees are never mount sources: /, /home, /root, /etc, /proc, /sys, /dev, /run, /var, /usr, /boot and their DIRECT children
    const SYSTEM_DIRS = ["/home", "/root", "/etc", "/proc", "/sys", "/dev", "/run", "/var", "/usr", "/boot"];
    if (srcPath === "/" || SYSTEM_DIRS.includes(srcPath) || SYSTEM_DIRS.some((d) => srcPath.startsWith(`${d}/`) && !srcPath.slice(d.length + 1).includes("/"))) fail();
    if (/^\/home\/[^/]+$/.test(srcPath)) fail(); // a home ITSELF is never a mount source
    k += 2;
  }
  // exactly one image, the entrypoint, the name, NOTHING else
  if (typeof argv[k] !== "string" || !/^[a-z0-9.\/:_@-]{1,128}$/.test(argv[k])) fail();
  if (argv[k + 1] !== "/usr/local/bin/entry.sh") fail();
  if (argv[k + 2] !== ctr.replace(/^herdr-webui-/, "").replace(/-[0-9a-f]{8}$/, "")) fail(); // the session name
  if (argv[k + 3] !== undefined) fail(); // NOTHING else
  // malformed args anywhere: empty, NUL, newline
  for (const a of argv) {
    if (typeof a !== "string" || a.length === 0 || a.includes("\0") || a.includes("\n")) fail();
  }
}
