// [lc35] T17: the wiring helper. ONE factory that assembles the whole container feature
// from the config: the mode file, the net units, the pre-flight (60 s cache), the runtime
// (with its dirCtx/forbidden assembly), the reach for the hub, the status and the startup
// reconcile. Undefined when cfg.containers is absent or enabled:false - the host-only app
// behaves byte for byte as today (the GUARD rows). main.ts calls this ONCE and threads
// the results: containers?.runtime into createLifecycle, containers?.reachOf into the hub,
// containers?.reconcile() at startup (after the hub start), containers?.close() on shutdown.
import { createHash } from "node:crypto";
import { homedir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, realpathSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import type { Config } from "./config.ts";
import type { Audit } from "./audit.ts";
import type { SessionSummary, SessionTree } from "../shared/protocol.ts";
import type { ContainersStatus } from "../shared/containers.ts";
import type { ContainerWhy } from "../shared/containers.ts";
import type { ContainerRuntime } from "./containerruntime.types.ts";
import type { Reach } from "./herdr/cli.ts";
import { createSessionModes, type ModeEntry, type SessionModes } from "./sessionmodes.ts";
import { createContainerRuntime, type RuntimeDeps } from "./containerruntime.ts";
import { createNetUnits, type NetUnitDeps } from "./netunit.ts";
import { teamRamWarning } from "./containersconfig.ts";
import { preflight, type PreflightDeps, type PreflightResult } from "./containerpreflight.ts";
import { owedStopScans, reconcile } from "./containerreconcile.ts";
import { createTeamCapability } from "./containerteamcap.ts";
import { checkTeamTrust } from "./teamtrust.ts";
import { childEnv } from "./herdr/env.ts";
import { realExistsX, realFsSeam, realProcFs, realReadable, mkRunner, mkUnitActive } from "./containerseams.ts";
import { realFsAssets } from "./containerassets.ts";
import { herdrConfigRoot } from "./herdr/socket.ts";
import { readReleaseSource } from "./gitcommit.ts";
import { setReachDataDir, trustedReachDataDir, type CliSession } from "./herdr/cli.ts";
import { netDirHex } from "./containerunits.ts";

export interface Containers {
  runtime: ContainerRuntime;
  modes: SessionModes;
  status(): Promise<ContainersStatus>;
  reachOf(name: string): (Reach & { socket: string; env: NodeJS.ProcessEnv }) | undefined;
  reconcile(): Promise<void>;
  close(): Promise<void>;
  /** [T17-fix4 G2] fired after every successful mode set/remove, adopt and reconcile
   *  (a mode change = a containerSessions change = a status push). Returns the unsubscribe. */
  onChange(cb: () => void): () => void;
}

/** [secrev final m1] the collision audit, ONE line per collision EPISODE: the hub list
 *  ticks every pollMs (5 s) - a persistent collision would flood the journal at ~17k
 *  lines/day. Pass the collided names of ONE list pass; a name logs on its first pass,
 *  goes quiet while the collision persists, and logs again after it ENDED and returned. */
export const collisionEpisodeAudit = (log: (name: string) => void): (names: Iterable<string>) => void => {
  const live = new Set<string>();
  return (names) => {
    const now = new Set(names);
    for (const nm of now) if (!live.has(nm)) { live.add(nm); log(nm); }
    for (const nm of live) if (!now.has(nm)) live.delete(nm); // the episode ended: a return logs again
  };
};

/** [T17-fix4 G1] the HUB list merge: the host `herdr session list` output plus the
 *  container half (the runtime's list: the mode-file entries with the unit state, the
 *  reach socket). A name in BOTH resolves to the CONTAINER session (the T7 rule: the
 *  mode file wins - the host entry is a leftover, ONE watcher with the reach env), and
 *  the collision is reported to the caller for its audit line. Pure: no I/O. */
export const mergeSessionLists = (host: CliSession[], container: CliSession[], onCollision?: (name: string) => void): CliSession[] => {
  const ctrNames = new Set(container.map((s) => s.name));
  const out = [...container];
  for (const h of host) {
    if (ctrNames.has(h.name)) { onCollision?.(h.name); continue; }
    out.push(h);
  }
  return out;
};

type HubLike = { sessions(): SessionSummary[]; tree(name: string): SessionTree | undefined; refresh(): void };

/** The 60 s pre-flight cache: ONE exec per window, shared by every begin. */
const PREFLIGHT_CACHE_MS = 60_000;

export function containersFor(o: {
  cfg: Config;
  home?: string;
  hub: HubLike;
  audit: Audit;
  env: NodeJS.ProcessEnv;
  now?: () => number;
  /** [lc109 wire] the running release.json (tests point at a temp copy; default: this module's release) */
  releaseJson?: string;
  deps?: Partial<RuntimeDeps & NetUnitDeps & PreflightDeps> & { systemctl?: (args: string[]) => Promise<{ code: number; stdout: string }> };
}): Containers | undefined {
  const cfgc = o.cfg.containers;
  if (cfgc === undefined || !cfgc.enabled) return undefined; // absent or disabled: the host-only app, byte for byte
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now;
  const configDir = herdrConfigRoot(o.env);
  const dataDirRaw = join(home, ".local/share/herdr-webui");
  try { mkdirSync(dataDirRaw, { recursive: true, mode: 0o700 }); } catch { /* a half-open app still serves: the begin paths fail closed */ }
  // [T17-fix m1] REALPATH'd ONCE after the mkdir: a symlinked ~/.local/share must not
  // wedge every begin (ensureIdeasDir's realpath === dir check) - setReachDataDir + the
  // runtime + the net units all use THIS one value
  const dataDir = (() => { try { return realpathSync(dataDirRaw); } catch { return dataDirRaw; } })();
  // [lc40] T3] the team RAM warning: pure, logged ONCE at assembly (a warning, never a
  // refusal; fixed fields: none - the event alone is the signal)
  if (teamRamWarning(cfgc, totalmem()) !== undefined) o.audit.log("container_team_ram_warning", {});
  // [T17-fix m6] the instance id comes from the DATA DIR (shared per HOME), not the
  // config root: two installs with one HOME share the mode file, so they MUST share the id
  const instance = createHash("sha256").update(dataDir).digest("hex").slice(0, 8);
  const runtimeDir = o.env.XDG_RUNTIME_DIR !== undefined && o.env.XDG_RUNTIME_DIR !== "" ? o.env.XDG_RUNTIME_DIR : undefined; // absent -> why 'net'
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;

  // [T17-fix4 G2] the status-push hook: ONE subscription set; the modes object is wrapped
  // so EVERY successful set/remove fires (the runtime's begin/stopped/failed/remove/forget
  // marks and entries all ride modes.set/modes.remove - no per-call-site wiring to forget)
  const changeSubs = new Set<() => void>();
  const notifyChange = (): void => { for (const cb of [...changeSubs]) { try { cb(); } catch { /* a bad subscriber never breaks the others */ } } };
  const modes = createSessionModes({ home, log: (event, fields) => o.audit.log(event, fields) });
  const origSet = modes.set.bind(modes);
  const origRemove = modes.remove.bind(modes);
  modes.set = (name: string, entry: ModeEntry) => { const r = origSet(name, entry); if (r === "ok") notifyChange(); return r; };
  modes.remove = (name: string) => { const r = origRemove(name); if (r === "ok") notifyChange(); return r; };

  // the proxy dir: <dataDir>/container-net/<8 hex> ([BUG #5 fix2] netDirHex - the ONE source, the T13-fix contract)
  // [BUG #5 fix2] hex-keyed like the runtime's proxyDirOf (the ONE netDirHex derivation)
  const proxyDir = (name: string): string => join(dataDir, "container-net", netDirHex(instance, name));
  // [lc40] T5] the team capability gate + the exec client's env + the trust seam: wired
  // ONCE here, consumed by the runtime's begin (capability) and execTeam (trust, env)
  const pathDirs = o.cfg.sessionPath.split(":").filter((d) => d !== "");
  const teamCap = createTeamCapability(cfgc, o.cfg.teamSetupDir, {
    exec: (args) => podmanRunner(args), // the existing 10 s podman runner
    exists: async (p) => { try { await fsPromises.stat(p); return true; } catch { return false; } },
    stat: async (p) => { try { const st = await fsPromises.lstat(p); return { uid: st.uid, mode: st.mode, isFile: st.isFile() }; } catch { return undefined; } }, // [secrev m6] no-follow (a symlink is not a regular file)
    readdir: async (p) => (await fsPromises.readdir(p)).sort(),
    trust: async () => o.cfg.teamSetupDir === undefined ? false : (await checkTeamTrust({ dir: o.cfg.teamSetupDir, pathDirs, uid })).ok,
    now,
    audit: { log: (event, fields) => o.audit.log(event, fields) },
  });
  const execEnv: NodeJS.ProcessEnv = { ...childEnv(o.env), ...(cfgc.podmanHome !== undefined ? { HOME: cfgc.podmanHome } : {}) };
  // [T17-fix2 fix3 nit] the proxy script is the CHECKOUT's own netproxy.ts (derived
  // from import.meta.url: absolute, next to the running code, readable under
  // ProtectHome=read-only, its imports resolve naturally) - NEVER a data-dir copy (the
  // deploy would have to ship netproxy.ts + netallow/containersconfig/ids into it).
  const script = fileURLToPath(new URL("./netproxy.ts", import.meta.url));
  const nodeBin = process.execPath;

  // the pre-flight, cached 60 s: the runtime's begin consults the cache, never the disk
  // [T17-fix2 N2] the ONE podman runner, shared by the pre-flight, the runtime and the
  // reconcile (the absolute config binary, childEnv + HOME=podmanHome, the 10 s bound)
  const podmanRunner = mkRunner({ bin: cfgc.podmanBin, env: o.env, ...(cfgc.podmanHome !== undefined ? { podmanHome: cfgc.podmanHome } : {}) });
  // [af1-g P2-B] the rootless-unshare fallback for kept-home/session leftovers a plain rm cannot delete
  const podmanUnshare = async (argv: string[]): Promise<void> => {
    const r = await podmanRunner(["unshare", ...argv]);
    if (r.code !== 0) throw new Error("failed");
  };
  let cached: { at: number; r: PreflightResult } | undefined;
  let inFlight: Promise<PreflightResult> | undefined; // [T17-fix m2] coalesce: ONE exec per window even under a begin stampede
  const preflightCached = async (): Promise<PreflightResult> => {
    const t = now();
    if (cached !== undefined && t - cached.at < PREFLIGHT_CACHE_MS) return cached.r;
    if (inFlight !== undefined) return inFlight;
    // [T17-fix2 N2] the REAL pre-flight seams: the mkRunner on the config's ABSOLUTE
    // podman binary (childEnv + HOME=podmanHome, the 10 s code -1 bound), the real
    // readFile, an absolute-path X_OK exists, and the REAL net layout (the deployed
    // script + this node). The injected deps still override every one of them in tests.
    const base: PreflightDeps = {
      exec: async (_bin: string, args: string[], _env: NodeJS.ProcessEnv) => podmanRunner(args), // [N2] the runner is bound to the config's binary; the (bin, args, env) contract reduces to (args)
      readFile: async (p) => {
        try { return await fsPromises.readFile(p, "utf8"); } catch { throw new Error("ENOENT"); }
      },
      exists: realExistsX,
      readable: realReadable,
      env: o.env,
      net: { proxyScript: script, nodeBin },
    };
    const d = o.deps as Partial<PreflightDeps> | undefined;
    inFlight = preflight(cfgc, { ...base, ...(d !== undefined ? d : {}) }).then((r) => {
      cached = { at: now(), r };
      // [review 6] the plan's audit table, once per 60 s window: the verdict, never raw output
      o.audit.log("container_preflight", { ok: r.ok ? "true" : "false", ...(r.ok ? {} : { why: r.why }) });
      return r;
    }).finally(() => { inFlight = undefined; }); // [m2] a REJECTED pre-flight recovers on the next ask
    return inFlight;
  };

  const netUnits = runtimeDir !== undefined
    ? createNetUnits({
      systemdRunBin: o.cfg.systemdRunBin,
      systemctlBin: o.cfg.systemctlBin,
      nodeBin,
      script,
      allow: cfgc.allow,
      instance,
      proxyDir,
      dataDir,
      env: o.env,
      audit: { log: (event: string, fields: Record<string, string | number>) => o.audit.log(event, fields) }, // [secrev final m2]
      run: (o.deps as Partial<NetUnitDeps> | undefined)?.run ?? (async (bin: string, args: string[]) => {
        // [T17-fix2 N2] the REAL runner: the absolute binary from the argv (always
        // o.systemdRunBin or o.systemctlBin - never a shell, the 10 s code -1 bound)
        const runner = mkRunner({ bin, env: o.env });
        return runner(args);
      }),
    })
    : undefined;

  // the forbidden list (the host-escape defence): the config root, the data dir, the
  // service cwd, teamSetupDir, the sessionPath dirs and the credentials source dirs
  // [T17-fix M2] the forbidden list also covers the code/sockets the HOST executes or
  // loads: herdrBin (spawned per host session), the bridge dir (the owner's pi loads it),
  // claudeCli, piInstallDir, nodeDir, node itself, the podman/systemd binaries, GIT_BIN,
  // XDG_RUNTIME_DIR (systemd/dbus/podman sockets) and the auth dir - each entry AND its
  // dirname, so a project CONTAINING the binary refuses too (herdr built under ~/dev).
  const binaries = [
    o.cfg.herdrBin,
    o.cfg.systemdRunBin,
    o.cfg.systemctlBin,
    cfgc.podmanBin,
    cfgc.credentials.bridgeDir,
    cfgc.credentials.piInstallDir,
    cfgc.credentials.nodeDir,
    ...(cfgc.credentials.claudeCli !== undefined ? [cfgc.credentials.claudeCli] : []),
    process.execPath,
    "/usr/bin/git", // [lc37] the absolute git of the tamper scan (the env knob is gone)
  ].filter((d): d is string => typeof d === "string" && d !== "");
  // [lc109 wire] the checkout a release was built from: while the server runs the app/current
  // copy, process.cwd() no longer names the checkout and the next deploy still builds from it.
  const releaseSource = readReleaseSource(o.releaseJson ?? fileURLToPath(new URL("../../release.json", import.meta.url)));
  const dirCtx = (name: string): RuntimeDeps["dirCtx"] extends (n: string) => infer R ? R : never => {
    const forbidden = [
      configDir,
      dataDir,
      join(home, ".config", "herdr-webui"), // the auth dir (the login token): derived, the Config carries it to createServer
      process.cwd(),
      ...(releaseSource !== undefined ? [releaseSource] : []),
      ...(o.env.XDG_RUNTIME_DIR !== undefined && o.env.XDG_RUNTIME_DIR !== "" ? [o.env.XDG_RUNTIME_DIR] : []),
      ...(o.cfg.teamSetupDir !== undefined ? [o.cfg.teamSetupDir] : []),
      ...o.cfg.sessionPath.split(":").filter((d) => d !== ""),
      cfgc.credentials.piAgentFrom,
      cfgc.credentials.keyDir,
      cfgc.credentials.claudeTokenFile,
      ...(o.cfg.claudeCredentialsFile !== undefined ? [o.cfg.claudeCredentialsFile] : []), // [lc38] the Claude OAuth token file: never a project, never inside one
      ...(o.cfg.claudeUsageFile !== undefined ? [dirname(o.cfg.claudeUsageFile)] : []), // [lc42 fix] the usage poller's dir: a project may not be, contain or lie inside it
      ...(o.cfg.radiusKeyFile !== undefined ? [o.cfg.radiusKeyFile] : []), // [lc42] the Radius API key file: same rule
      ...(o.cfg.openaiAuthFile !== undefined ? [o.cfg.openaiAuthFile] : []), // [lc68] the OpenAI auth file: never a project, never inside one
      ...binaries, // [T17-fix2 m1] the entries ONLY: the dirname+grandparent rules were dropped (the entry itself covers containment both ways; the parents over-refused a whole ~/dev)
    ].filter((d) => d !== "");
    return {
      home,
      roots: cfgc.roots,
      forbidden,
      // [T17-fix M1] per name: the OWN entry is excluded, the others are in it
      otherContainerDirs: modes.names().filter((x) => x !== name).map((x) => modes.get(x)?.dir ?? "").filter((d) => d !== ""),
    };
  };

  let reconcileInFlight: Promise<void> | undefined; // [Opus FINAL M1] the status-ask retry's coalescing
  const retryAdopt = (): void => {
    if (netUnits === undefined || netUnits.ready()) return;
    if (reconcileInFlight !== undefined) return;
    reconcileInFlight = netUnits.adopt()
      .then((a) => { for (const name of a.adopted) runtime.adopt(name); })
      .catch(() => { /* the next ask retries; the status keeps saying why net */ })
      .finally(() => { reconcileInFlight = undefined; });
  };
  const runtime = createContainerRuntime({
    cfg: cfgc,
    modes,
    fs: (o.deps as Partial<RuntimeDeps> | undefined)?.fs ?? realFsSeam(), // [T17-fix M4] the REAL seams are the defaults now
    fsAssets: (o.deps as Partial<RuntimeDeps> | undefined)?.fsAssets ?? realFsAssets(),
    procFs: (o.deps as Partial<RuntimeDeps> | undefined)?.procFs ?? realProcFs(),
    podman: (o.deps as Partial<RuntimeDeps> | undefined)?.podman ?? mkRunner({ bin: cfgc.podmanBin, env: o.env, ...(cfgc.podmanHome !== undefined ? { podmanHome: cfgc.podmanHome } : {}) }),
    podmanUnshare,
    net: netUnits ?? { start: async () => { throw Object.assign(new Error("bad_request"), { why: "net" as ContainerWhy }); }, stop: async () => {}, remove: async () => {}, adopt: async () => ({ adopted: [], removed: [] }), ready: () => false },
    preflight: preflightCached,
    dirCtx,
    dataDir,
    instance,
    herdrBin: o.cfg.herdrBin,
    usageCacheDir: join(dataDir, "container-assets", "usage-cache"),
    ...(o.cfg.teamSetupDir !== undefined ? { teamSetupDir: o.cfg.teamSetupDir } : {}), // [lc40] T4] row 13's source for team entries
    teamCapability: teamCap.check, // [lc40] T5] the stale-install gate before any state is created
    teamTrust: teamCap.trustNow, // [lc40] T5] the trust chain right before every exec
    execEnv, // [lc40] T5] the exec client's env (childEnv + HOME=podmanHome)
    ...(o.cfg.claudeCredentialsFile !== undefined ? { claudeCredentialsFile: o.cfg.claudeCredentialsFile } : {}),
    ...(o.cfg.radiusKeyFile !== undefined ? { radiusKeyFile: o.cfg.radiusKeyFile } : {}), // [lc42] the protected-tree rule for the key file's dir
    ...(o.cfg.openaiAuthFile !== undefined ? { openaiAuthFile: o.cfg.openaiAuthFile } : {}), // [lc68] the protected-file rule for the OpenAI auth file
    assetsOpts: {
      extensions: ["quota-guard", "usage-export", "herdr-agent-state.ts"],
    },
    unitActive: (o.deps as Partial<RuntimeDeps> | undefined)?.unitActive ?? mkUnitActive({ systemctlBin: o.cfg.systemctlBin, env: o.env }),
    now,
    audit: o.audit,
    hubRunning: (name: string) => o.hub.sessions().some((s) => s.name === name && s.state === "running"),
  });

  // the reach data dir is set ONCE at startup (the trusted-dataDir rule: a second call
  // with a different value throws; the runtime + hub + CLI all derive from it)
  try {
    setReachDataDir(dataDir);
  } catch {
    // already set by a previous containersFor in this process. [T17-fix2 fix3 nit] NEVER
    // silent: a diverging value means THIS object's reach dirs would be validated
    // against the FIRST data dir - the divergence is audited (production calls
    // containersFor once per process; only the test fixtures land here).
    const first = trustedReachDataDir();
    if (first !== undefined && first !== dataDir) o.audit.log("container_reach_datadir_divergence", {}); // [review 6] NO paths in audit lines: the event alone is the signal
  }

  return {
    runtime,
    modes,
    status: async (): Promise<ContainersStatus> => {
      const r = await preflightCached();
      const ready = netUnits !== undefined && netUnits.ready();
      if (!ready) retryAdopt(); // [Opus FINAL M1] the failed adopt retries on the next status ask (coalesced)
      if (r.ok && ready) return { enabled: true, ok: true, containerSessions: modes.names() };
      return { enabled: true, ok: false, ...(r.ok ? { why: "net" as ContainerWhy } : { why: r.why }), containerSessions: modes.names() };
    },
    reachOf: (name: string) => runtime.reachOf(name),
    onChange: (cb: () => void): (() => void) => {
      changeSubs.add(cb);
      return () => { changeSubs.delete(cb); };
    },
    reconcile: async (): Promise<void> => {
      if (netUnits === undefined) return; // no runtime dir: nothing to adopt, nothing to sweep
      const owedUnits = owedStopScans(modes); // [af2-host-r2 P2-2] snapshot BEFORE the first await: a session started meanwhile gets a new unit and is never hit
      const a = await netUnits.adopt();
      for (const name of a.adopted) runtime.adopt(name); // [T17-fix M3] the running ones become live in the runtime's state
      await reconcile({
        modes, netUnits, instance, dataDir, owedUnits,
        audit: o.audit,
        podman: (o.deps as Partial<RuntimeDeps> | undefined)?.podman ?? podmanRunner,
        systemctl: (o.deps as { systemctl?: (args: string[]) => Promise<{ code: number; stdout: string }> } | undefined)?.systemctl ?? mkRunner({ bin: o.cfg.systemctlBin, env: o.env }),
        onUnitGone: async (name: string, unit: string) => { // [af2-host A3-2 + af2-host-r P1-1 + af2-host-r2 rev 3] exact unit, scan still owed, no tamper verdict
          const e = modes.get(name);
          if (e?.unit === unit && e.stopScanned !== true && e.gitTamper !== true) await runtime.stopped(name);
        },
      });
      notifyChange(); // [T17-fix4 G2] the adopt/reconcile changed the running set
    },

    close: async (): Promise<void> => {
      // [T17-fix m3] close does NOTHING: an adopt on shutdown can stop+rm an 'activating'
      // net unit, and the process exits immediately after - a restart never stops sessions
    },
  };
}
