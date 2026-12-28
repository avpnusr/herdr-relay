// [lc35] T9b: the runtime assembly implementing ContainerRuntime. begin runs the PINNED
// order (pre-flight -> [a team: the CAPABILITY GATE] -> cap -> the TEAM CAP (a team new) ->
// the mode file -> the dir rules -> the git baseline -> the agent home -> the SESSION DIR
// FIRST (the ideas rules, the marker) -> the mode entry (new) -> the mounts (dev:ino
// recorded) -> the proxy DIR -> the spec); the NET unit
// starts in afterSpawn - AFTER the container unit is up ([A1-confirmed] BindsTo needs the
// container unit to EXIST; a pre-start BindsTo on a not-yet-existing unit fails on real
// systemd). The post-spawn phase (socket()/reach()/owns(), called by the lifecycle AFTER
// spawnServer) does the inspect retry -> resolveInit -> the mount TOCTOU -> the ownership
// proof -> the reach build.
// NEVER a /proc/<pid>/root path is a REACH path (A2); the TOCTOU stat through
// /proc/<pid>/root/<dst> is a read-only dev:ino comparison and nothing else.
// setReachDataDir is wired once at startup by T17's containersFor, never here.
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ContainerRuntime, ContainerStart, NetUnits } from "./containerruntime.types.ts";
import type { ContainersConfig } from "./containersconfig.ts";
import type { DirCtx, FsSeam } from "./containerpaths.ts";
import { checkProjectDir, containerMounts, type MountInput } from "./containerpaths.ts";
import type { FsAssets } from "./containerassets.ts";
import { agentHomeDir, ensureAgentHome, envFileFor, removeAgentHome, type AssetsIn } from "./containerassets.ts";
import type { PreflightResult } from "./containerpreflight.ts";
import { childEnv } from "./herdr/env.ts";
import type { ModeEntry, SessionModes } from "./sessionmodes.ts";
import { modeOf } from "./sessionmodes.ts";
import { guardStart, guardStop } from "./gitguard.ts";
import { ensureIdeasDir } from "./ideasfile.ts";
import { assertSafeExecArgv, podmanExecArgv, podmanRunArgv } from "./podmanargv.ts";
import { runExec } from "./teamexec.ts";
import type { Run } from "./teamrun.ts";
import { TEAM_MARGIN_MS } from "../shared/team.ts";
import { pathsOverlap } from "./containerpaths.ts";
import { createReachRoot, reachDir, removeReachRoot } from "./containerreach.ts";
import { isSessionName } from "./ids.ts";
import { containerOwns, containerPaneSize, isPtyMajorDefault, resolveInit, type InspectInfo, type ProcFs } from "./containerproc.ts";
import { activeStateIsLive, ctrOf, netDirHex, reachSocketPathLen } from "./containerunits.ts";
import type { ContainerWhy } from "../shared/containers.ts";

export interface RuntimeDeps {
  cfg: ContainersConfig;
  modes: SessionModes;
  /** containerpaths/gitguard's seam. */
  fs: FsSeam;
  /** containerassets' seam ([T8-fix m5]: T9b holds BOTH FsAssets and FsSeam - not the same type). */
  fsAssets: FsAssets;
  /** containerproc's seam: the /proc reads + the dev:ino stats. */
  procFs: ProcFs;
  /** The narrow podman runner (T17 wires the real exec with the 10 s timeout; fakepodman in tests). */
  podman(args: readonly string[]): Promise<{ code: number; stdout: string }>;
  /** T13's net-unit manager (faked here, implemented T13): STARTED in afterSpawn (the
   *  [A1-confirmed] BindsTo/After ordering needs the container unit to exist first),
   *  stopped in failed/stopped/remove. */
  net: NetUnits;
  /** The CACHED pre-flight result (the 60 s cache is the caller's, T17). */
  preflight: () => Promise<PreflightResult>;
  /** [T17-fix M1] a PER-NAME factory: otherContainerDirs is computed per begin (a session created after startup is IN it; the session's OWN entry is excluded - a restart never refuses a pre-existing START) */
  dirCtx(name: string): DirCtx;
  /** The trusted app data dir, realpath'd (setReachDataDir is T17, once at startup). */
  dataDir: string;
  /** 8 hex of sha256(config dir): the instance label. */
  instance: string;
  herdrBin: string;
  usageCacheDir: string;
  /** [lc40] T4] the configured teamSetupDir: passed to mountInputFor (row 13) only when the entry/new request is a team. */
  teamSetupDir?: string;
  /** [lc40] T5] the team capability gate (createTeamCapability.check): awaited by begin BEFORE anything is created; absent = refuse root. */
  teamCapability?: () => Promise<{ ok: true } | { ok: false; why: ContainerWhy }>;
  /** [lc40] T5] checkTeamTrust wrapped (execTeam calls it right before the exec); absent = refused trust. */
  teamTrust?: () => Promise<boolean>;
  /** [lc40] T5] the exec client's env (childEnv + HOME=podmanHome, built in containers.ts). */
  execEnv?: NodeJS.ProcessEnv;
  /** [lc40] T5] the exec client's spawn seam (tests record it). */
  execSpawn?: typeof import("node:child_process").spawn;
  /** [lc38] the Claude OAuth credentials file (the usage poller's); its directory joins the read-only-source protected set */
  claudeCredentialsFile?: string;
  /** [lc42] the Radius API key file (the usage poller's); its directory joins the read-only-source protected set */
  radiusKeyFile?: string;
  /** [lc68] the OpenAI auth file (the usage poller's); the file itself joins the read-only-source protected set */
  openaiAuthFile?: string;
  /** The agent-home extras T17 derives (extensions, the signing block, the ssh hosts, the cleanup hooks). */
  assetsOpts: Omit<AssetsIn, "name" | "dataDir" | "creds">;
  /** The podman-unshare fallback runner for the t1 cleanup (T17 wires the real exec). */
  podmanUnshare?: (argv: string[]) => Promise<void>;
  /** The unit-state check for the stopped() guardStop ordering (t2); T17 wires
   *  `systemctl --user show -p ActiveState --value` + activeStateIsLive. [T9-fix FACTS]
   *  TRUE for active/activating/deactivating/reloading; FALSE only for inactive/failed -
   *  a never-existed and a collected (stopped) unit are BOTH `inactive` (an exec error
   *  counts as LIVE: never let a systemctl hiccup end a poll early). */
  unitActive: (unit: string) => Promise<boolean>;
  /** [T9-fix M3] the unitActive poll bound; [T9-fix2 M1b] >= the nudge (10 s) + the
   *  stop grace + margin - 30 s default; the clock is injectable. */
  stopBoundMs?: number;
  /** [T9-fix2 M1e] the ACTIVITY feed hook: one entry per container git event, in
   *  addition to the audit line. T17 wires activityFor's record (a pushed row: never
   *  braked - a security-relevant line is never dropped by the quiet log). */
  record?: (d: { kind: "git_unverified" | "git_tamper"; session: string; outcome: "pushed" }) => number | undefined;
  now(): number;
  audit: { log(event: string, fields?: Record<string, string | number>, browser?: string): void };
  /** A hub session running but not yet in the mode file counts toward the cap. */
  hubRunning: (name: string) => boolean;
}

export const INSPECT_FMT = "{{json .ID}}\n{{json .State.Pid}}\n{{json .Config.Labels}}\n{{json .Mounts}}"; // [T9-fix FACTS] .Id fails podman 5.4.2 template eval; .ID is the 64-hex string
const INSPECT_DEADLINE_MS = 5_000;
const INSPECT_POLL_MS = 250;
const SOCKETS = ["herdr.sock", "herdr-client.sock"] as const;

const whyErr = (code: string, why: ContainerWhy): Error => Object.assign(new Error(code), { why });

/** [lc40] T5] the ONE narrow-inspect parse (postSpawn AND execTeam share it): four JSON
 *  lines -> InspectInfo, every field validated, a malformed output = undefined (fail
 *  closed, the caller retries). */
export const parseNarrowInspect = (stdout: string): InspectInfo | undefined => {
  const lines = stdout.split("\n").filter(Boolean);
  if (lines.length !== 4) return undefined;
  try {
    const id = JSON.parse(lines[0]!);
    const pid = JSON.parse(lines[1]!);
    const labels = JSON.parse(lines[2]!);
    const mountsRaw = JSON.parse(lines[3]!);
    // [T9-fix m8] every field is validated BEFORE use; a malformed narrow output FAILS CLOSED
    // [T9-fix M1] podman's {{json .Mounts}} keys are CAPITALISED (Source/Destination)
    if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return undefined; // podman prints the FULL id
    if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
    if (labels === null || typeof labels !== "object" || Array.isArray(labels)) return undefined;
    if (!Array.isArray(mountsRaw)) return undefined;
    const mounts = mountsRaw.map((m: unknown) => {
      if (m === null || typeof m !== "object") throw new Error("mount");
      const r = m as Record<string, unknown>;
      if (typeof r.Source !== "string" || typeof r.Destination !== "string") throw new Error("mount");
      return { source: r.Source, destination: r.Destination };
    });
    return { id, pid, labels: labels as Record<string, string>, mounts };
  } catch {
    return undefined;
  }
};

/** [lc40] T5] the mount-TOCTOU leaf compare, pure (postSpawn, execTeam and T9's
 *  integration rows all use it): the lstat must not be a symlink and the dev:ino must
 *  equal the recorded source's. */
export const sameInode = (rec: { dev: number; ino: number }, st: { dev: number; ino: number; isSymbolicLink(): boolean }): boolean => !st.isSymbolicLink() && st.dev === rec.dev && st.ino === rec.ino;

/** [review 3 nit] the ONE entry-omit helper (the gitUnverified mark is consumed by the
 *  scan, the gitTamper verdict by the earlier refusal: neither may ride a spread back
 *  into a fresh entry - three call sites did the destructure-and-void dance). */
const omit = <T extends Record<string, unknown>>(e: T, ...keys: string[]): T => {
  const out = { ...e };
  for (const k of keys) delete out[k as keyof T];
  return out;
};

interface SessionState {
  unit: string;
  dir: string;
  sessionDir: string;
  hex: string;
  mountRecords: Array<{ src: string; dst: string; dev: number; ino: number }>;
  kind: "new" | "start";
  init?: InspectInfo & { scope: string };
  root?: string;
  /** [A1-confirmed] the fp of the begin call: afterSpawn starts the net unit with it. */
  fp: string;
}

export function createContainerRuntime(deps: RuntimeDeps): ContainerRuntime {
  const { cfg, modes, fs, fsAssets, procFs, net, audit } = deps;
  const assets = fsAssets; // the caller's seam (T17 builds all three from node:fs)
  const state = new Map<string, SessionState>();
  const live = new Set<string>();
  const pendingScan = new Set<string>(); // [T9-fix M3] a stop whose unit would not die: the scan retries
  const stopping = new Map<string, Promise<void>>(); // [af2-host-r sec P2-1 = rev 2] one shared stop per name

  const sessionDirOf = (name: string): string => join(deps.dataDir, "container-sessions", name, "cfg", "herdr", "sessions", name);
  const hexOf = (name: string): string => netDirHex(deps.instance, name); // [n1] the ONE derivation (containerunits)
  // [BUG #5 fix2] hex-keyed: <dataDir>/container-net/<8 hex> (netDirHex) - the socket path stays ~70 chars for ANY name
  const proxyDirOf = (name: string): string => join(deps.dataDir, "container-net", netDirHex(deps.instance, name));

  const mountInputFor = (name: string, dir: string, team?: number): MountInput => ({
    name, dir, dataDir: deps.dataDir,
    agentHome: agentHomeDir(deps.dataDir, name),
    herdrBin: deps.herdrBin,
    piInstallDir: cfg.credentials.piInstallDir,
    nodeDir: cfg.credentials.nodeDir,
    ...(cfg.credentials.claudeCli !== undefined ? { claudeCli: cfg.credentials.claudeCli } : {}),
    bridgeDir: cfg.credentials.bridgeDir,
    usageCacheDir: deps.usageCacheDir,
    signingAgentDir: cfg.signingAgentDir,
    proxyDir: proxyDirOf(name),
    home: deps.dirCtx(name).home,
    keyDir: cfg.credentials.keyDir,
    claudeTokenFile: cfg.credentials.claudeTokenFile,
    ...(deps.claudeCredentialsFile !== undefined ? { claudeCredentialsFile: deps.claudeCredentialsFile } : {}),
    ...(deps.radiusKeyFile !== undefined ? { radiusKeyFile: deps.radiusKeyFile } : {}),
    ...(deps.openaiAuthFile !== undefined ? { openaiAuthFile: deps.openaiAuthFile } : {}),
    piAgentFrom: cfg.credentials.piAgentFrom,
    // [lc40] T4] row 13's source, only for a team entry/request
    ...(team !== undefined && deps.teamSetupDir !== undefined ? { teamDir: deps.teamSetupDir } : {}),
  });

  const beginInner = async (o: { kind: "new" | "start"; name: string; unit: string; cwd?: string; fp: string; team?: number }): Promise<ContainerStart> => {
    const pre = await deps.preflight();
    if (!pre.ok) throw whyErr("bad_request", pre.why);
    if (modes.state() === "corrupt") throw new Error("failed"); // fail closed, before anything else
    const stored = modes.get(o.name);
    // [lc40] T3] the team profile: set EXPLICITLY, never re-derived from guard's entry
    // (gitguard's fresh-baseline branch rebuilds the entry WITHOUT unknown keys, and a
    // restart would silently drop the profile -> the team limits would be solo's)
    const team = o.kind === "new" ? o.team : stored?.team;
    // [lc40] T5] the team capability gate: a stale install (old OCI runtime, old image,
    // missing tree packages, untrusted/misshapen teamSetupDir) refuses BEFORE anything is
    // created - after the pre-flight, before any state; an absent dep refuses root
    if (team !== undefined) {
      const cap = await (deps.teamCapability !== undefined ? deps.teamCapability().catch(() => ({ ok: false as const, why: "root" as ContainerWhy })) : Promise.resolve({ ok: false as const, why: "root" as ContainerWhy }));
      if (!cap.ok) throw whyErr("bad_request", cap.why);
    }
    if (stored?.gitTamper === true) throw whyErr("bad_request", "git"); // [secrev t2] the persisted STOP-side verdict
    // [T17-fix M3] the LIVE-unit check, independent of the in-memory state: after a
    // restart (before adopt ran) a still-RUNNING container session must answer exists -
    // a second container on the same session dir would corrupt herdr's state
    if (stored !== undefined && stored.unit !== undefined) {
      const active = await deps.unitActive(stored.unit).catch(() => true); // an exec error counts as LIVE (activeStateIsLive)
      if (active) {
        if (state.has(o.name)) live.add(o.name);
        throw new Error("exists");
      }
    }
    // [T9-fix2 M1c] a PERSISTED unverified scan: the container is DOWN here, so the scan
    // runs FIRST - before the cap, the dir rules, anything. A tamper verdict refuses
    // why:'git' (and stays); a clean scan clears the mark and the start proceeds.
    if (stored?.gitUnverified === true) {
      const stop0 = await guardStop(stored.dir, stored, fs, { dataDir: deps.dataDir });
      if (!stop0.ok) {
        if (stop0.tree === true) {
          // [af2-nested-r P1-4] a tree finding is not a permanent verdict: keep the pending mark so the next START scans again
          audit.log("container_git_unverified", { name: o.name });
          deps.record?.({ kind: "git_unverified", session: o.name, outcome: "pushed" });
        } else {
          modes.set(o.name, { ...omit(stored, "gitUnverified"), gitTamper: true }); // the verdict replaces the mark
          audit.log("container_git_tamper", { name: o.name });
          deps.record?.({ kind: "git_tamper", session: o.name, outcome: "pushed" });
        }
        throw whyErr("bad_request", "git");
      }
      modes.set(o.name, omit(stored, "gitUnverified")); // the scan ran: the mark clears
    }
    // the cap: the file's entries, plus this name when it is not in the file yet, plus a
    // hub session running under this name but not yet in the file (it counts too)
    const capCount = modes.names().length + (stored === undefined ? 1 : 0) + (stored === undefined && deps.hubRunning(o.name) ? 1 : 0);
    if (capCount > cfg.maxSessions) throw whyErr("limit", "cap");
    // [lc40] T3] the TEAM container cap: entries with a team key, the own entry excluded
    // (0 = no team containers; the smaller of maxSessions/maxTeamSessions binds)
    if (team !== undefined && o.kind === "new") {
      const teamCount = modes.names().filter((n) => n !== o.name && modes.get(n)?.team !== undefined).length;
      if (teamCount + 1 > cfg.maxTeamSessions) throw whyErr("limit", "cap");
    }
    // [BUG #5 fix2] the SAFETY NET: the proxy dir is hex-keyed (netDirHex), so the
    // socket path is constant-length for ANY legal name - the cap can only fire for a
    // pathological dataDir (a genuinely broken net layout), and 'net' is correct for that.
    if (join(deps.dataDir, "container-net", netDirHex(deps.instance, o.name), "p.sock").length > 100) throw whyErr("bad_request", "net");
    // [BUG #6 + BUG #7] the REACH socket path must fit sun_path (107 usable): the hub,
    // the CLI and the lifecycle CONNECT to it - libuv silently truncates a longer path
    // and the connect reports a bare ENOENT. The budget is the LONGEST socket the CLI
    // derives (herdr-client.sock, not herdr.sock - BUG #7: a session that only fit
    // herdr.sock was created, looked running and was unusable).
    if (reachSocketPathLen(deps.dataDir, o.name) > 107) throw whyErr("bad_request", "name");
    const dir = o.kind === "new" ? o.cwd : stored?.dir;
    if (dir === undefined) throw new Error("failed");
    const dirOk = await checkProjectDir(dir, deps.dirCtx(o.name), fs);
    if (!dirOk.ok) throw whyErr("bad_request", "root"); // a forbidden dir, a changed roots (start), a vanished dir
    const guard = await guardStart(dir, stored, fs, { dataDir: deps.dataDir });
    if (!guard.ok) throw whyErr("bad_request", "git");
    const homeOk = await ensureAgentHome({ name: o.name, dataDir: deps.dataDir, creds: cfg.credentials, ...deps.assetsOpts, cleanup: { audit: (event, fields) => audit.log(event, fields), ...(deps.podmanUnshare !== undefined ? { podmanUnshare: deps.podmanUnshare } : {}) }, ...(team !== undefined ? { team: true } : {}) }, assets); // [lc40] T4] the team profile only for a team entry/request; [af1-home2] cleanup hooks so kept-home move/cleanup failures are audited
    if (!homeOk.ok) throw new Error("failed");
    // [T9-fix m1] EVERY refusal after the agent home rolls back through ONE kind-aware
    // path. For a NEW: the agent home + the 0600 env file (the TOKEN!) go too - a session
    // that never existed must not leave credentials behind. For a START: only the marker
    // FILE - the session dir existed before and holds herdr's saved state ([T9-fix M2]).
    const sessionDir = sessionDirOf(o.name);
    const rollbackBegin = async (): Promise<void> => {
      await net.stop(o.name).catch(() => {});
      removeReachRoot(deps.dataDir, hexOf(o.name));
      state.delete(o.name);
      live.delete(o.name);
      if (o.kind === "new") {
        await Promise.resolve(net.remove(o.name)).catch(() => {}); // [T9-fix2 m2] remove, not stop: the proxy dir goes too
        await removeAgentHome(deps.dataDir, o.name, assets, { audit: (event, fields) => audit.log(event, fields), ...(deps.podmanUnshare !== undefined ? { podmanUnshare: deps.podmanUnshare } : {}) }).catch(() => {});
        await fsAssets.rm(join(deps.dataDir, "container-sessions", o.name), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
        modes.remove(o.name);
      } else {
        await fsAssets.rm(join(sessionDir, ".hw-container"), { force: true }).catch(() => {}); // [T9-fix M2] the START keeps the session dir
      }
    };
    let mounts: Awaited<ReturnType<typeof containerMounts>>;
    let spec: ReturnType<typeof podmanRunArgv>;
    const mountRecords: SessionState["mountRecords"] = [];
    let priorEntry: ModeEntry | undefined;
    let replacedEntry = false;
    try {
      // [T9-fix m6] the session dir is created FIRST (the ideas-dir rules: 0700, uid, no
      // symlink in the chain), then the marker, so containerMounts realpaths and records
      // the session + marker mounts TOO (their dev:ino join the TOCTOU records).
      // [T9-fix2 m3] for a START the dir may exist with a container-changed mode (the
      // keep-id agent chmod 755-ing its own rw mount root): after the lstat/uid/realpath
      // checks pass, CHMOD 0700 instead of refusing - never a sticky self-DoS.
      if (o.kind === "start") {
        const st = await fsAssets.lstat(sessionDir).catch(() => undefined);
        if (st === undefined) {
          if (ensureIdeasDir(sessionDir) !== "ok") throw new Error("failed");
        } else {
          if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== (process.getuid?.() ?? -1) || await fsAssets.realpath(sessionDir).catch(() => "") !== sessionDir) throw new Error("failed");
          await fsAssets.chmod(sessionDir, 0o700).catch(() => { throw new Error("failed"); });
        }
      } else if (ensureIdeasDir(sessionDir) !== "ok") throw new Error("failed");
      await fsAssets.writeFile(join(sessionDir, ".hw-container"), "", { mode: 0o600 }).catch(() => { throw new Error("failed"); });
      mounts = await containerMounts(mountInputFor(o.name, dir, team), fs);
      if (!mounts.ok) throw whyErr("bad_request", "root");
      // the mode entry: written BEFORE the spec is returned; a write failure rolls back.
      // [T9-fix2 M1c] the gitUnverified mark is CONSUMED by the scan above and the
      // gitTamper verdict by the earlier refusal: neither may ride guardStart's
      // {...stored} spread back into the fresh entry.
      const entry: ModeEntry = { ...omit(guard.entry as Record<string, unknown>, "gitUnverified", "gitTamper") as unknown as ModeEntry, unit: o.unit, ...(team !== undefined ? { team } : {}), stopScanned: false }; // [T9-fix m4] the unit persists: stopUnit/stopped work from the entry alone after a restart; [lc40] T3] team rides AFTER the omit (set explicitly, see above); [af2-host-r P1-2] a fresh start owes its STOP scan
      priorEntry = modes.get(o.name);
      if (modes.set(o.name, entry) !== "ok") throw new Error("failed");
      replacedEntry = true; // [af2-host-r2 P2-5] a failure before the spec is returned (nothing spawned) restores the prior entry
      // [A1-confirmed] the proxy DIR + config only: the NET unit starts in afterSpawn,
      // AFTER the container unit is up (BindsTo needs the container unit to EXIST - a
      // pre-start BindsTo on a not-yet-existing unit fails on real systemd)
      await fsAssets.mkdir(proxyDirOf(o.name), { recursive: true, mode: 0o700 }).catch(() => { throw new Error("failed"); });
      // the mount records: the src dev:ino, compared against the mounted dst after start.
      // A source that does not exist keeps NO record: the pre-flight reports it.
      for (const m of mounts.mounts) {
        const st = await fsAssets.stat(m.src).catch(() => undefined);
        if (st !== undefined) mountRecords.push({ src: m.src, dst: m.dst, dev: st.dev, ino: st.ino });
      }
      spec = podmanRunArgv({
        name: o.name, unit: o.unit, uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0,
        instance: deps.instance, image: cfg.image, limits: team !== undefined ? cfg.teamLimits : cfg.limits, mounts: mounts.mounts,
        envFile: envFileFor(deps.dataDir, o.name),
        podmanBin: cfg.podmanBin, ...(cfg.podmanHome !== undefined ? { podmanHome: cfg.podmanHome } : {}),
      });
    } catch (err) {
      await rollbackBegin();
      if (o.kind === "start" && replacedEntry && priorEntry !== undefined) {
        // [af2-host-r2 P2-5] no container was spawned; keeping the new unit with stopScanned:false would later turn an owner's edit into gitTamper
        if (modes.set(o.name, priorEntry) !== "ok" && modes.set(o.name, priorEntry) !== "ok") audit.log("container_git_tamper_unstored", { name: o.name });
      }
      throw err;
    }
    const st: SessionState = { unit: o.unit, dir, sessionDir, hex: hexOf(o.name), mountRecords, kind: o.kind, fp: o.fp };
    state.set(o.name, st);
    live.delete(o.name); // fresh: live only after the post-spawn proof

    // [A1-confirmed] the NET unit starts AFTER the container unit is up (BindsTo needs
    // it to exist): the lifecycle calls afterSpawn right after spawnServer resolves and
    // BEFORE the ownership proof. A failure there stops the container unit and rolls the
    // whole start back (the container is already running: the stop is MANDATORY).
    let afterSpawnDone: Promise<void> | undefined;
    const afterSpawn = async (): Promise<void> => {
      await net.start({ name: o.name, containerUnit: o.unit, fp: st.fp }); // waits <= 5 s for p.sock
    };

    // the post-spawn phase: inspect retry -> resolveInit -> TOCTOU -> ownership -> reach
    let cached: { init: InspectInfo & { scope: string }; root: string } | undefined;
    const postSpawn = async (): Promise<{ init: InspectInfo & { scope: string }; root: string } | undefined> => {
      if (afterSpawnDone === undefined) afterSpawnDone = afterSpawn();
      try {
        await afterSpawnDone;
      } catch {
        // the net unit failed: the container is running - stop it, then the full rollback
        await net.stop(o.name).catch(() => {});
        await rollbackBegin();
        throw whyErr("bad_request", "net");
      }
      if (cached !== undefined) {
        // the init is re-validated on EVERY call: the cgroup must still name the same scope
        const cg = await procFs.readFile(`/proc/${cached.init.pid}/cgroup`).catch(() => undefined);
        if (cg !== undefined && cg.split("\n").some((l) => l === `0::${cached!.init.scope}`)) return cached; // [T9-fix nit] === on the full 0:: value
        cached = undefined; // a reused pid or a gone container: re-resolve
      }
      const ctr = ctrOf(o.unit);
      if (ctr === undefined) return undefined;
      const deadline = deps.now() + INSPECT_DEADLINE_MS;
      let info: InspectInfo & { scope: string } | undefined;
      while (info === undefined && deps.now() < deadline) {
        const r = await deps.podman(["inspect", "--format", INSPECT_FMT, ctr]).catch(() => undefined);
        if (r !== undefined && r.code === 0) {
          // [lc40] T5] the parse is the ONE shared helper (postSpawn and execTeam)
          const parsed = parseNarrowInspect(r.stdout);
          if (parsed !== undefined) {
            const ri = await resolveInit(parsed, { name: o.name, instance: deps.instance, sessionDirSource: sessionDir }, procFs);
            if (ri !== undefined) info = { ...parsed, scope: ri.scope };
          }
        }
        if (info === undefined) await new Promise((res) => setTimeout(res, INSPECT_POLL_MS));
      }
      if (info === undefined) return undefined;
      // the mount TOCTOU: every mounted dst's dev:ino (an LSTAT through /proc/<pid>/root -
      //  [T10-fix nit] the leaf compare, never a following stat: a symlinked mount point
      //  reads as a symlink and the mismatch fires) must equal the recorded src's
      for (const rec of st.mountRecords) {
        const m = await procFs.lstat(`/proc/${info.pid}/root${rec.dst}`).catch(() => undefined);
        if (m === undefined || !sameInode(rec, m)) {
          audit.log("container_mount_mismatch", { name: o.name });
          await net.stop(o.name).catch(() => {}); // stop-via-unit: BindsTo kills the container
          throw new Error("failed");
        }
      }
      // the ownership proof: the IN-CONTAINER socket, exactly one listening inode, a scope pid
      const owns = await containerOwns(`/cfg/herdr/sessions/${o.name}/herdr.sock`, { pid: info.pid, scope: info.scope }, procFs);
      if (!owns) return undefined; // not listening yet: the caller's retry loop re-runs us
      // the reach: pinned + hard-linked from the PROVEN container session dir
      const reach = await createReachRoot({ dataDir: deps.dataDir, hex: st.hex, name: o.name, sessionDir, sockets: [...SOCKETS] });
      if (!reach.ok) return undefined;
      cached = { init: info, root: reach.root };
      // [T17-fix2] PERSIST the proven init into the state: paneSize (the stream
      // manager's containerSize) reads it for a live session
      const s0 = state.get(o.name);
      if (s0 !== undefined) state.set(o.name, { ...s0, init: { ...info, scope: info.scope } });
      live.add(o.name);
      return cached;
    };

    return {
      spec,
      dataDir: deps.dataDir,
      owns: async () => {
        const r = await postSpawn();
        if (r === undefined) return false;
        return containerOwns(`/cfg/herdr/sessions/${o.name}/herdr.sock`, { pid: r.init.pid, scope: r.init.scope }, procFs);
      },
      socket: async () => {
        const r = await postSpawn();
        return r === undefined ? undefined : join(r.root, "herdr", "sessions", o.name, "herdr.sock");
      },
      afterSpawn: async (): Promise<void> => {
        if (afterSpawnDone === undefined) afterSpawnDone = afterSpawn();
        await afterSpawnDone;
      },
      reach: async () => {
        const r = await postSpawn();
        return r === undefined ? undefined : { root: r.root, dataDir: deps.dataDir };
      },
      failed: async () => {
        // best effort: for a NEW session the net unit (removed, not only stopped), the
        // agent home + env file (the token), the reach dirs, the session dir it created
        // (non-recursive rmdir, only when empty) and the entry all go - no orphan a
        // later remove() never reaches; for a START only the runtime-owned bits.
        if (st.kind === "new") {
          await Promise.resolve(net.remove(o.name)).catch(() => {});
          await removeAgentHome(deps.dataDir, o.name, assets, { audit: (event, fields) => audit.log(event, fields), ...(deps.podmanUnshare !== undefined ? { podmanUnshare: deps.podmanUnshare } : {}) }).catch(() => {});
          await fsAssets.rm(join(deps.dataDir, "container-sessions", o.name), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
          modes.remove(o.name);
        } else {
          // [af2-host-r2 P2-5] the container may have run: the shared stop runs the STOP scan so the entry is not left owed
          await doStopped(o.name).catch(() => {});
        }
        removeReachRoot(deps.dataDir, st.hex);
        live.delete(o.name);
        state.delete(o.name);
        // the host-created marker goes first, then the session dir itself with a
        // NON-RECURSIVE rmdir only when EMPTY: a container that wrote anything keeps its
        // dir (the operator cleans); a ping timeout on a fresh container leaves no dir
        await fsAssets.rm(join(sessionDir, ".hw-container"), { force: true }).catch(() => {});
        try { await fsAssets.rmdir(sessionDir); } catch { /* not empty: the operator cleans */ }
      },
    };
  };

  /** [lc40] T5] execTeam: the team start's exec runner. Every refusal = undefined + ONE
   *  audit line container_team_exec_refused {name, code} with the FIXED code words
   *  (argv|owner|notteam|trust) - never the argv, an id or a path. The container is
   *  addressed by the 64-hex ID from a FRESH narrow inspect (never the post-spawn cache),
   *  re-proved (labels, scope, the in-container socket) with the entry's own session dir
   *  and unit prefix, and the /opt/hw/team dev:ino record is compared right before the
   *  exec (a deploy swap cannot hide behind the mount). */
  const execTeam = async (name: string, o: { roles: readonly string[]; deadlineMs: number }): Promise<Run | undefined> => {
    const refused = (code: "argv" | "owner" | "notteam" | "trust"): undefined => {
      audit.log("container_team_exec_refused", { name, code });
      return undefined;
    };
    if (!isSessionName(name)) {
      audit.log("container_team_exec_refused", { name: "invalid", code: "notteam" }); // [secrev m7] the junk never reaches a log line
      return undefined;
    }
    const stored = modes.get(name);
    if (stored?.team === undefined) return refused("notteam");
    const s = state.get(name);
    if (s === undefined || !live.has(name)) return refused("owner"); // the proof never ran or the session is down
    // the entry's unit names THIS session's container (the same rule as stopUnit)
    const unit = stored.unit ?? s.unit;
    const ctr = unit !== undefined ? ctrOf(unit) : undefined;
    if (ctr === undefined || !ctr.startsWith(`herdr-webui-${name}-`)) return refused("owner");
    // the FRESH narrow inspect: id, pid, labels, mounts - parsed by the ONE shared helper
    const r = await deps.podman(["inspect", "--format", INSPECT_FMT, ctr]).catch(() => undefined);
    if (r === undefined || r.code !== 0) return refused("owner");
    const parsed = parseNarrowInspect(r.stdout);
    if (parsed === undefined) return refused("owner"); // a malformed narrow output: fail closed
    const init = await resolveInit(parsed, { name, instance: deps.instance, sessionDirSource: s.sessionDir }, procFs);
    if (init === undefined) return refused("owner"); // wrong labels, a stale id, a reused pid/scope
    const owns = await containerOwns(`/cfg/herdr/sessions/${name}/herdr.sock`, init, procFs);
    if (!owns) return refused("owner");
    // the /opt/hw/team dev:ino record (row 13): a missing record or a mismatch refuses
    const rec = s.mountRecords.find((m) => m.dst === "/opt/hw/team");
    if (rec === undefined) return refused("owner");
    const tm = await procFs.lstat(`/proc/${init.pid}/root/opt/hw/team`).catch(() => undefined);
    if (tm === undefined || !sameInode(rec, tm)) return refused("owner");
    // [reviewer 1, MAJOR] the bind mount pins the OLD inode: the in-container compare alone
    // cannot see deploy-team-setup's rename-swap (mv dir dir.old; mv tmp dir; rm -rf
    // dir.old) - the HOST source must still BE the recorded dev:ino too (no-follow), or
    // the exec would run on a dir teamTrust never saw
    const hs = await assets.lstat(rec.src).catch(() => undefined);
    if (hs === undefined || !sameInode(rec, { dev: hs.dev, ino: hs.ino, isSymbolicLink: () => hs.isSymbolicLink() })) return refused("owner");
    // the trust chain immediately before the exec
    const trust = deps.teamTrust !== undefined ? await deps.teamTrust().catch(() => false) : false;
    if (!trust) return refused("trust");
    // the INNER deadline: the in-container timeout fires before the host's bound
    const secs = Math.floor((o.deadlineMs - TEAM_MARGIN_MS) / 1000);
    if (secs < 1) return refused("argv");
    const deadlineS = Math.min(secs, 600);
    // [secrev m5] the entry's team is the AGENT count (lead + workers): the roles are the
    // workers, so roles.length must stay under team - 1
    if (o.roles.length > stored.team - 1) return refused("argv");
    let argv: string[];
    try {
      argv = podmanExecArgv({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, id: parsed.id, session: name, roles: [...o.roles], deadlineS, dir: stored.dir });
      assertSafeExecArgv(argv, { id: parsed.id, dir: stored.dir });
    } catch {
      return refused("argv");
    }
    return runExec({ bin: cfg.podmanBin, env: deps.execEnv ?? {}, argv, deadlineMs: o.deadlineMs, ...(deps.execSpawn !== undefined ? { spawn: deps.execSpawn } : {}) });
  };

  // [af2-host-r P2-1 = rev 2] after every await the stop checks that the entry and
  // the live state still name the SAME unit; a newer session must never be touched.
  const unitIsCurrent = (name: string, unit: string): boolean => {
    const entry = modes.get(name);
    if (entry === undefined) return false;
    if (entry.unit !== undefined && entry.unit !== unit) return false;
    const cur = state.get(name);
    if (cur !== undefined && cur.unit !== unit) return false;
    return true;
  };
  // [af2-host A3-2 + af2-host-r rev 3] the STOP-side cleanup + guardStop, shared by
  // stopped() and the list tick that notices a container which exited by itself.
  // `forceStop`: the automatic path stops the container (`podman stop --time 2`) before
  // the scan - the lifecycle's stopped() already nudged it; reconcile scans after rm -f.
  const runStopped = async (name: string, forceStop: boolean): Promise<void> => {
    if (!isSessionName(name)) return;
    let s = state.get(name);
    if (s === undefined) {
      // [T9-fix2 M1d] a web-UI restart loses the in-memory state: rebuild from the
      // ENTRY (dir + unit) so the STOP-side scan still runs
      const entry = modes.get(name);
      if (entry === undefined) return;
      s = { unit: entry.unit ?? "", dir: entry.dir, sessionDir: sessionDirOf(name), hex: hexOf(name), mountRecords: [], kind: "start", fp: "" };
      state.set(name, s);
    }
    const unit = s.unit;
    if (!unitIsCurrent(name, unit)) return;
    live.delete(name);
    await Promise.resolve(net.stop(name)).catch(() => {});
    if (!unitIsCurrent(name, unit)) return;
    await Promise.resolve(net.remove(name)).catch(() => {}); // the proxy dir
    if (!unitIsCurrent(name, unit)) return;
    removeReachRoot(deps.dataDir, s.hex);
    // [T9-fix M3] the lifecycle calls stopped() right after the herdr stop, when the
    // unit is very likely still active: POLL unitActive (bounded by TimeoutStopSec 20 s
    // plus margin, the clock injectable) and only then run the STOP-side scan. Still
    // active at the bound: the state and the pending-scan mark are KEPT - the next
    // stopped()/start retries, never dropped (the A3-measured host-exec bypass alert).
    const deadline = deps.now() + (deps.stopBoundMs ?? 30_000);
    const nudgeAt = deps.now() + 10_000;
    let nudged = false;
    for (;;) {
      // [T9-fix2 M2] an exec ERROR counts as LIVE: keep polling, never end the poll on a systemctl hiccup
      if (!(await deps.unitActive(unit).catch(() => true))) break;
      if (!unitIsCurrent(name, unit)) return;
      if (deps.now() >= deadline) {
        // [T9-fix M1+] still active at the bound: the scan is NEVER dropped. The
        // pending mark PERSISTS in the entry ([T9-fix2 M1c]: gitUnverified - a
        // web-UI restart or a hostile SIGTERM-ignore cannot lose it), the state
        // stays for the next stopped()/start, and the line reaches the ACTIVITY feed.
        audit.log("container_git_unverified", { name });
        deps.record?.({ kind: "git_unverified", session: name, outcome: "pushed" });
        const stored0 = modes.get(name);
        if (stored0 !== undefined) modes.set(name, { ...stored0, gitUnverified: true });
        pendingScan.add(name);
        return;
      }
      if (!nudged && deps.now() >= nudgeAt) {
        nudged = true;
        const ctr = ctrOf(unit);
        // [T9-fix2 M1a] --time 2: podman's default 10 s grace would land SIGKILL at
        // ~20 s, past the bound; a 2 s grace keeps the kill inside the window
        if (ctr !== undefined) await deps.podman(["stop", "--time", "2", ctr]).catch(() => {});
        if (!unitIsCurrent(name, unit)) return;
      }
      await new Promise((res) => setTimeout(res, 250));
    }
    if (!unitIsCurrent(name, unit)) return;
    if (forceStop) {
      // [af2-host-r rev 3] the automatic scan (list tick / reconcile) stops the container
      // first with the short grace, so the container cannot write while we check .git.
      const ctr = ctrOf(unit);
      if (ctr !== undefined) await deps.podman(["stop", "--time", "2", ctr]).catch(() => {});
      if (!unitIsCurrent(name, unit)) return;
    }
    state.delete(name);
    // [secrev t2] a tamper verdict is PERSISTED as the gitTamper mark so the NEXT
    // start refuses why:'git'; the STOP scan also records stopScanned so a later
    // startup reconcile never re-judges the owner's config edits.
    const stored = modes.get(name);
    const stop = await guardStop(s.dir, stored, fs, { dataDir: deps.dataDir });
    if (!unitIsCurrent(name, unit)) return;
    const fresh = modes.get(name);
    if (fresh !== undefined) {
      if (!stop.ok) {
        const next = stop.tree === true ? { ...omit(fresh, "gitUnverified"), gitUnverified: true, stopScanned: true } : { ...fresh, gitTamper: true, stopScanned: true };
        if (modes.set(name, next) !== "ok" && modes.set(name, next) !== "ok") audit.log("container_git_tamper_unstored", { name });
        if (stop.tree === true) {
          // [af2-nested-r P1-4] a tree finding is a pending mark, never a permanent gitTamper verdict
          audit.log("container_git_unverified", { name });
          deps.record?.({ kind: "git_unverified", session: name, outcome: "pushed" });
        } else {
          audit.log("container_git_tamper", { name });
          deps.record?.({ kind: "git_tamper", session: name, outcome: "pushed" }); // [T9-fix2 M1e] the activity feed, in addition to the audit
        }
      } else {
        if (modes.set(name, { ...fresh, stopScanned: true }) !== "ok" && modes.set(name, { ...fresh, stopScanned: true }) !== "ok") {
          audit.log("container_git_tamper_unstored", { name });
        }
      }
    }
    pendingScan.delete(name);
  };
  const stopOne = (name: string, forceStop: boolean): Promise<void> => {
    if (!isSessionName(name)) return Promise.resolve();
    const existing = stopping.get(name);
    if (existing !== undefined) return existing;
    const p = runStopped(name, forceStop).finally(() => {
      if (stopping.get(name) === p) stopping.delete(name);
    });
    stopping.set(name, p);
    return p;
  };
  const doStopped = (name: string): Promise<void> => stopOne(name, false);
  const selfStopChecks = new Set<string>();
  const checkSelfStopped = (name: string, s: SessionState): void => {
    if (selfStopChecks.has(name) || !live.has(name) || s.unit === "") return;
    selfStopChecks.add(name);
    void deps.unitActive(s.unit).catch(() => true).then((active) => {
      // [af2-host-r P2-1 = rev 2] compare the unit again after the await: a stop/start
      // replaced the session while unitActive was pending - never scan the new one.
      if (active || !live.has(name) || state.get(name)?.unit !== s.unit) return undefined;
      const entry = modes.get(name);
      if (entry === undefined || (entry.unit !== undefined && entry.unit !== s.unit)) return undefined;
      return stopOne(name, true); // one shared async stop per name (and `busy` for begin/remove)
    }).catch(() => {}).finally(() => { selfStopChecks.delete(name); });
  };

  return {
    mode: (name) => modeOf(modes, name),
    teamSize: (name: string): number | undefined => modes.get(name)?.team, // [lc40] T3] the entry's value (the entry-based count, never the hostile tree)
    // [lc40] T5] the host-overlap defence (the lifecycle's refusal is primary; this is
    //  depth): path-boundary overlap with ANY mode-file entry dir; a corrupt mode file
    //  answers false (the lifecycle's own mode refusal handles corruption)
    overlapsDir: (dir: string): boolean => {
      if (modes.state() === "corrupt") return false;
      return modes.names().some((n) => { const d = modes.get(n)?.dir; return d !== undefined && pathsOverlap(dir, d); });
    },
    execTeam, // [lc40] T5]
    initOf: (name: string) => {
      const s = state.get(name);
      return s !== undefined && s.init !== undefined && live.has(name) ? { pid: s.init.pid, scope: s.init.scope } : undefined;
    },
    paneSize: async (name, pane, seams) => {
      const s = state.get(name);
      if (s === undefined || !live.has(name) || s.init === undefined) return undefined;
      // [BUG #9] the pane's pids are read THROUGH THE REACH: herdr --session runs
      // against the session's config root, and a container session's root is the reach
      // root - without it the CLI child ran against the HOST config root, failed with
      // server_not_running and every Take control audited size_source 'estimate'.
      return containerPaneSize(name, pane, { init: { pid: s.init.pid, scope: s.init.scope }, fs: procFs, processInfo: (sess, p) => seams.processInfo(sess, p, { root: reachDir(deps.dataDir, s.hex), dataDir: deps.dataDir }), stty: seams.stty, openPty: seams.openPty, close: seams.close, isPtyMajor: seams.isPtyMajor });
    },
    adopt: (name: string): void => {
      // [T17-fix M3] rebuild the in-memory state from the mode entry after a restart:
      // the ownership is re-proved lazily by the reach (the hub reads through it)
      const entry = modes.get(name);
      if (entry === undefined) return;
      if (entry.stopScanned === undefined) {
        // [af2-host-r2 P2-4] sessions running across the deploy get the field: their next STOP scan is owed
        const next = { ...entry, stopScanned: false };
        if (modes.set(name, next) !== "ok" && modes.set(name, next) !== "ok") audit.log("container_git_tamper_unstored", { name });
      }
      if (state.has(name)) return; // already known: nothing to rebuild
      state.set(name, { unit: entry.unit ?? "", dir: entry.dir, sessionDir: sessionDirOf(name), hex: hexOf(name), mountRecords: [], kind: "start", fp: "" });
      live.add(name);
    },
    list: () => modes.names().map((name) => {
      const s = state.get(name);
      if (s !== undefined && live.has(name)) checkSelfStopped(name, s); // [af2-host A3-2] a self-exited container: run stopped() once
      // [T9-fix m5] socket is the REACH socket for a live session, "" otherwise - a
      // consumer can NEVER connect through the raw container-writable session-dir path
      // (T16's reconcile adopts running units into `live`; a restart lists stopped until then)
      const reach = s !== undefined && live.has(name) ? reachDir(deps.dataDir, s.hex) : undefined;
      return {
        name,
        running: live.has(name),
        directory: s?.sessionDir ?? sessionDirOf(name),
        socket: reach !== undefined ? join(reach, "herdr", "sessions", name, "herdr.sock") : "",
        default: false,
      };
    }),
    // [review 6] the plan's audit table: every begin refusal and every success
    begin: async (o) => {
      try {
        if (stopping.has(o.name)) throw new Error("busy"); // [af2-host-r P2-1 = rev 2] a stop in flight owns the name
        const r = await beginInner(o);
        audit.log("container_started", { name: o.name, unit: o.unit });
        return r;
      } catch (e) {
        audit.log("container_refused", { name: o.name, code: (e as Error).message.slice(0, 40) });
        throw e;
      }
    },
    stopped: doStopped,
    remove: async (name) => {
      if (!isSessionName(name)) throw new Error("failed"); // never derive a path from an unvalidated name
      if (stopping.has(name)) throw new Error("busy"); // [af2-host-r P2-1 = rev 2] a stop in flight owns the name
      // [secrev t1] the dirs first, the mode entry LAST: ONLY after every removal
      // succeeded. A mid-way failure THROWS and the entry SURVIVES (a retry works).
      const s = state.get(name);
      await Promise.resolve(net.stop(name)).catch(() => {});
      await Promise.resolve(net.remove(name)).catch(() => {});
      removeReachRoot(deps.dataDir, s?.hex ?? hexOf(name));
      const status = await removeAgentHome(deps.dataDir, name, assets, { audit: (event, fields) => audit.log(event, fields), ...(deps.podmanUnshare !== undefined ? { podmanUnshare: deps.podmanUnshare } : {}) });
      if (status === "failed") throw new Error("failed"); // the entry survives: retry works
      try {
        await fsAssets.rm(join(deps.dataDir, "container-sessions", name), { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // [T9-fix m5] subuid leftovers (A3.3) fail EVERY plain retry and the name would be
        // stuck: the guarded podman-unshare fallback, then the throw (the entry survives)
        if (deps.podmanUnshare !== undefined) {
          const dir = join(deps.dataDir, "container-sessions", name);
          const parent = await fsAssets.realpath(join(dir, "..")).catch(() => undefined);
          const expect = await fsAssets.realpath(join(deps.dataDir, "container-sessions")).catch(() => undefined);
          const st = await fsAssets.lstat(dir).catch(() => undefined);
          if (parent !== undefined && parent === expect && st !== undefined && !st.isSymbolicLink() && st.isDirectory()) {
            await deps.podmanUnshare(["rm", "-rf", dir]).catch(() => {});
          }
        }
        throw new Error("failed"); // [t1] a mid-way failure: the entry survives, a retry works
      }
      if (modes.remove(name) !== "ok") throw new Error("failed");
      live.delete(name);
      state.delete(name);
    },
    forget: async (name) => { modes.remove(name); },
    projectDir: (name) => modes.get(name)?.dir,
    reachOf: (name) => {
      const s = state.get(name);
      if (s === undefined || !live.has(name)) return undefined;
      const root = reachDir(deps.dataDir, s.hex);
      return { root, dataDir: deps.dataDir, socket: join(root, "herdr", "sessions", name, "herdr.sock"), env: { ...childEnv(process.env), XDG_CONFIG_HOME: root } };
    },
    stopUnit: async (name) => {
      // best-effort and idempotent: the container stop through podman itself. The unit
      // comes from the in-memory state OR the mode entry ([T9-fix m4]: after a web-UI
      // restart the entry alone is enough - the unit of the LAST start persists there)
      if (!isSessionName(name)) return;
      const s = state.get(name);
      const unit = s?.unit ?? modes.get(name)?.unit;
      const ctr = unit !== undefined ? ctrOf(unit) : undefined;
      // [T9-fix2 m1] the unit's NAME segment must be THIS session: a hand-edited entry
      // with another session's unit never stops someone else's container
      if (ctr === undefined || !ctr.startsWith(`herdr-webui-${name}-`)) return;
      await deps.podman(["stop", ctr]).catch(() => {});
    },
  };
}
