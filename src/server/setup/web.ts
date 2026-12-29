// w99197bf0-b2: the `web` command behind deploy/setup.sh web - one command from a fresh
// machine to a claimed login. It runs the wizard preflight, builds+switches a release
// only when there is no config yet, writes the first config (herdrBin, cookieSecure,
// trusted sessionPath; --origin/--local adjust it), starts the service on the setup
// gate (setup.code + a resumable draft), waits until the unit is ACTIVE and /proc/net/tcp
// proves OUR uid owns the 127.0.0.1 LISTEN socket (S2), and only then prints the URL and
// the one-time code. A second run before a token exists issues a new code without a
// rebuild; with a token it only reports the URL and where Setup lives (--local/--origin
// change the bind and restart). Never prints the code on a failed health check.
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { applyConfig } from "./configmerge.ts";
import { runPreflight } from "./preflight.ts";
import { hostTeamStarts, releaseDeploy } from "./release.ts";
import { applyRemotePin } from "./update.ts";
import { SETUP_CODE_FILE, SETUP_CODE_TTL_MS, newSetupCode, writeSetupCode } from "../setupcode.ts";
import { resolveBinary, trustedPath } from "./resolve.ts";
import { refusedDirs } from "./checks.ts";
import { readState, writeState } from "./state.ts";
import { clearRollback } from "./wizard.ts";
import { TIMEOUTS } from "./runner.ts";
import { EXIT } from "./exit.ts";
import type { ConfigPatch, Ctx } from "./types.ts";

export const WEB_SETUP_CODE_FILE = SETUP_CODE_FILE;
export const WEB_SETUP_CODE_TTL_MS = SETUP_CODE_TTL_MS;

export interface WebOpts {
  /** Injected in tests: build + switch the release. Default: releaseDeploy (no restart). */
  build?: () => Promise<{ ok: boolean; why?: string }>;
  /** Injected in tests: proof that our uid owns the 127.0.0.1 LISTEN socket. */
  portOwned?: (port: number, uid: number) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  waitAttempts?: number;
  waitIntervalMs?: number;
  readTcp?: () => string | undefined;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const defaultTcp = (): string | undefined => {
  try { return readFileSync("/proc/net/tcp", "utf8"); } catch { return undefined; }
};

/** [S2] True only when /proc/net/tcp has a LISTEN entry for 127.0.0.1:<port> OWNED BY uid.
 *  The kernel prints uppercase hex; a wildcard bind (00000000) or another uid never counts.
 *  When inodes are given (from /proc/<MainPID>/fd), the LISTEN row must also be one of
 *  the service process's own sockets (not another user process on the same port). */
export function ownsLoopbackListen(tcp: string, port: number, uid: number, inodes?: readonly string[]): boolean {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const local = `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  const lines = tcp.split("\n");
  for (let i = 1; i < lines.length; i++) {
    const f = lines[i]!.trim().split(/\s+/);
    if (f.length < 10) continue;
    if (f[1] !== local || f[3] !== "0A") continue;
    if (f[7] !== String(uid)) continue;
    if (inodes === undefined) return true;
    if (f[9] !== undefined && inodes.includes(f[9])) return true;
  }
  return false;
}

/** Bounded set of socket inodes open by pid (for the MainPID port proof). */
export async function socketInodesOf(pid: number): Promise<Set<string>> {
  const out = new Set<string>();
  if (!Number.isSafeInteger(pid) || pid <= 1) return out;
  let names: string[];
  try { names = readdirSync(`/proc/${pid}/fd`); } catch { return out; }
  for (const n of names.slice(0, 4096)) {
    try {
      const target = readlinkSync(`/proc/${pid}/fd/${n}`);
      const m = /^socket:\[(\d+)\]$/.exec(target);
      if (m !== null) out.add(m[1]!);
    } catch { /* fd closed while reading */ }
  }
  return out;
}

async function ensurePrivateDir(ctx: Ctx, dir: string): Promise<void> {
  const st = await ctx.fs.lstat(dir).catch(() => undefined);
  if (st === undefined) await ctx.fs.mkdir(dir, 0o700);
  else if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${dir} is not a directory`);
  await ctx.fs.chmod(dir, 0o700);
}

async function readPort(ctx: Ctx, configDir: string): Promise<number> {
  const rd = await ctx.fs.fdRead(join(configDir, "config.json"), { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
  if (rd !== undefined && rd.ok) {
    try {
      const o = JSON.parse(rd.text) as { port?: unknown };
      if (typeof o.port === "number" && Number.isInteger(o.port) && o.port >= 1 && o.port <= 65535) return o.port;
    } catch { /* fall through */ }
  }
  return 8787;
}

export async function runWeb(ctx: Ctx, opts: WebOpts = {}): Promise<number> {
  const out = ctx.io.out;
  const err = ctx.io.err;
  const st = ctx.state as Record<string, unknown>;
  const refuse = (st.refuse as readonly string[] | undefined) ?? await refusedDirs({
    env: ctx.env, fs: ctx.fs, home: ctx.home, repo: ctx.repo, configDir: ctx.configDir, uid: ctx.uid, dataDir: ctx.dataDir,
  });
  // 1. preflight: every block BEFORE any write (same rules as install)
  const checks = await runPreflight(ctx, { platform: process.platform, euid: (st.euid as number | undefined) ?? process.geteuid?.() ?? ctx.uid });
  const blocking = checks.filter((c) => !c.ok && c.level === "block");
  if (blocking.length > 0) {
    for (const c of blocking) err(`refused: ${c.text}`);
    return EXIT.refused;
  }
  const configPath = join(ctx.configDir, "config.json");
  const statePath = join(ctx.configDir, "install.json");
  const tokenPath = join(ctx.configDir, "token.hash");
  const cfgRead = await ctx.fs.fdRead(configPath, { uid: ctx.uid, max: 1024 * 1024 }).catch(() => undefined);
  const cfgMissing = cfgRead === undefined || (!cfgRead.ok && cfgRead.why === "missing");
  if (cfgRead !== undefined && !cfgRead.ok && cfgRead.why !== "missing") {
    err(`refused: config.json cannot be read safely (${cfgRead.why})`);
    return EXIT.refused;
  }
  let cfgObj: Record<string, unknown> = {};
  if (cfgRead !== undefined && cfgRead.ok) {
    try {
      const parsed = JSON.parse(cfgRead.text) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) cfgObj = parsed as Record<string, unknown>;
    } catch { /* applyConfig reports invalid JSON below */ }
  }
  const hasToken = await ctx.fs.lstat(tokenPath).then((s) => s.isFile(), () => false);
  const stRead = await readState(ctx.fs, statePath);
  if (!stRead.ok) {
    err(`refused: ${stRead.reason} - fix or remove it`);
    return EXIT.refused;
  }
  const hadState = stRead.state !== undefined;
  const unitPath = join(ctx.home, ".config", "systemd", "user", "herdr-webui.service");
  const unitFile = await ctx.fs.lstat(unitPath).catch(() => undefined);
  const unitExists = unitFile !== undefined && unitFile.isFile() && !unitFile.isSymbolicLink();
  // what to say when the service does not answer and there is no unit at all (a linked unit counts)
  const noUnit = unitFile !== undefined ? "" : hadState
    ? " - the unit file is missing: run deploy/install.sh, then systemctl --user enable --now herdr-webui"
    : " - the service is not installed yet: run deploy/setup.sh install";
  const currentLink = join(ctx.dataDir, "app", "current");
  const hasRelease = await ctx.fs.lstat(currentLink).then((s) => s.isSymbolicLink(), () => false);

  // 2. trusted PATH + herdr binary (absent herdr is fine for the gate: default path)
  const childPath = await trustedPath({ env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse, nodeReal: ctx.bins.node ?? process.execPath });
  const foundHerdr = await resolveBinary("herdr", { env: ctx.env, uid: ctx.uid, fs: ctx.fs, refuse }).catch(() => undefined);
  const herdrBin = foundHerdr !== undefined && foundHerdr.ok ? foundHerdr.path : join(ctx.home, ".local", "bin", "herdr");

  try {
    await ensurePrivateDir(ctx, ctx.configDir);
  } catch (e) {
    err(`refused: cannot prepare the config directory (${(e as Error).message})`);
    return EXIT.refused;
  }

  const origin = ctx.flags.webOrigin;
  const local = ctx.flags.webLocal === true;
  const tokenChanges = hasToken && (local || origin !== undefined);

  // 2b. a restart of an existing service must not cut a host team start off; refuse before any write
  if (hasToken ? tokenChanges : !cfgMissing || unitExists || hadState) {
    const starts = await hostTeamStarts(ctx).catch(() => undefined);
    if (starts === undefined || starts.length > 0) {
      const why = starts === undefined
        ? "the running processes could not be read, so a host team start cannot be ruled out"
        : `${starts.length} host team start(s) are running in the app's own cgroup and the restart would cut them off (${starts.join(", ")})`;
      err(`refused: restart refused: ${why}; nothing was changed`);
      return EXIT.refused;
    }
  }

  // 3. build + switch a release when app/current is missing and no unit is installed;
  // a token never triggers a build/unit/install.json/draft (hand-made installs -> adopt)
  const needBuild = !hasToken && !hasRelease && !unitExists;
  if (needBuild) {
    if (ctx.bins.npm === undefined) { err("refused: npm was not found in a trusted directory: install Node.js/npm, then re-run"); return EXIT.refused; }
    out("Installing the Node dependencies (npm ci --ignore-scripts) - this can take a minute or two...");
    const ci = await ctx.runner.apply({ argv: [ctx.bins.npm, "ci", "--ignore-scripts"], cwd: ctx.repo, timeoutMs: TIMEOUTS.npm, network: true });
    if (ci.code !== 0) {
      const last = (ci.stderr.trim() || ci.stdout.trim()).split("\n").filter((l) => l.trim() !== "").pop();
      err(`refused: npm ci failed (exit ${ci.code})${last !== undefined ? `: ${last.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 400)}` : ""}`);
      return EXIT.refused;
    }
    const built = opts.build !== undefined
      ? await opts.build()
      : await releaseDeploy(ctx, { noRestart: true }).then((r) => ({ ok: r.code === 0, why: r.failed.join("; ") || "the release build failed" }));
    if (!built.ok) {
      err(`refused: ${built.why ?? "the release build failed"}`);
      return EXIT.refused;
    }
  }

  // 4. config: fresh defaults (herdrBin, cookieSecure, trusted sessionPath); --origin
  // appends to allowedOrigins; --local resets the bind; a plain rerun changes nothing.
  const patches: ConfigPatch[] = [];
  if (cfgMissing && !hasToken) {
    const set: Record<string, unknown> = { herdrBin, cookieSecure: origin !== undefined };
    if (childPath !== "") set.sessionPath = childPath;
    if (origin !== undefined) set.allowedOrigins = [origin];
    patches.push({ set });
  } else {
    if (local) patches.push({ set: { host: "127.0.0.1", allowExternalBind: false, cookieSecure: false } });
    if (origin !== undefined) patches.push({ set: { cookieSecure: true }, append: { allowedOrigins: [origin] } });
  }
  let applied: { ok: boolean; warnings: string[]; written: boolean };
  if (!hasToken || patches.length > 0) {
    const res = await applyConfig(ctx, patches, { dryRun: false });
    if (!res.ok) {
      err(`refused: ${res.message}`);
      return EXIT.refused;
    }
    for (const w of res.warnings) err(`warning: ${w}`);
    applied = res;
    if (res.written) await clearRollback(ctx);
    if (cfgMissing && !hasToken) {
      cfgObj = { ...cfgObj, herdrBin, cookieSecure: origin !== undefined, ...(origin !== undefined ? { allowedOrigins: [origin] } : {}) };
    }
    if (local) cfgObj = { ...cfgObj, host: "127.0.0.1", allowExternalBind: false };
    if (origin !== undefined) {
      const prevOrigins = Array.isArray(cfgObj.allowedOrigins) ? cfgObj.allowedOrigins.filter((x): x is string => typeof x === "string") : [];
      cfgObj = { ...cfgObj, allowedOrigins: [...new Set([...prevOrigins, origin])] };
    }
  } else {
    applied = { ok: true, warnings: [], written: false };
  }
  const port = await readPort(ctx, ctx.configDir);

  // 5. the resumable draft (first run without a token only; with a token never unasked)
  if (!hasToken) {
    try {
      const setupDir = join(ctx.dataDir, "setup");
      await ensurePrivateDir(ctx, ctx.dataDir);
      await ensurePrivateDir(ctx, setupDir);
      const draftPath = join(setupDir, "draft.json");
      const draftExists = await ctx.fs.lstat(draftPath).then(() => true, () => false);
      if (!draftExists) {
        const draft = { v: 1, rev: 0, step: 1, features: ["core"], answers: {} };
        const tmp = join(setupDir, `.draft.json.${randomBytes(6).toString("hex")}.tmp`);
        await ctx.fs.writeNew(tmp, JSON.stringify(draft) + "\n", 0o600);
        try { await ctx.fs.fsyncPath(tmp); await ctx.fs.rename(tmp, draftPath); }
        catch (e) { await ctx.fs.unlink(tmp).catch(() => {}); throw e; }
      }
    } catch (e) {
      err(`refused: cannot write the setup state (${(e as Error).message})`);
      return EXIT.refused;
    }
  }

  // 6. the setup code: written/overwritten on every run without a token; the plaintext
  // only leaves this function after the proof below. Uses the one setupcode.ts copy.
  let code: string | undefined;
  if (!hasToken) {
    code = newSetupCode();
    try {
      writeSetupCode(ctx.configDir, code, ctx.now());
    } catch (e) {
      err(`refused: cannot write the setup code (${(e as Error).message})`);
      return EXIT.refused;
    }
  }

  // 7. unit + start/restart
  const systemctl = ctx.bins.systemctl ?? "/usr/bin/systemctl";
  if (!hasToken && !unitExists) {
    const unitRun = await ctx.runner.apply({
      argv: [ctx.bins.bash ?? "/usr/bin/bash", join(ctx.repo, "deploy", "install.sh")],
      cwd: ctx.repo, timeoutMs: TIMEOUTS.installer, network: false,
    });
    if (unitRun.code !== 0) {
      const last = (unitRun.stderr.trim() || unitRun.stdout.trim()).split("\n").filter((l) => l.trim() !== "").pop();
      err(`refused: deploy/install.sh failed (exit ${unitRun.code})${last !== undefined ? `: ${last.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 400)}` : ""}`);
      return EXIT.refused;
    }
  }
  if (!hasToken && !hadState) {
    try {
      const nowIso = new Date(ctx.now()).toISOString();
      let repoCommit: string | null = null;
      let remoteUrlSha256: string | undefined;
      if (ctx.bins.git !== undefined) {
        const sha = await ctx.runner.probe({ argv: [ctx.bins.git, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", ctx.repo, "rev-parse", "HEAD"], timeoutMs: 10_000 }).catch(() => undefined);
        if (sha !== undefined && sha.code === 0 && /^[0-9a-f]{40}$/.test(sha.stdout.trim())) repoCommit = sha.stdout.trim();
        const p = await applyRemotePin(ctx, ctx.bins.git, { stored: null, repin: false, doorVerified: false }).catch(() => ({ pin: undefined, lines: [] }));
        remoteUrlSha256 = p.pin;
      }
      await writeState(ctx.fs, statePath, {
        v: 1, installedAt: nowIso, updatedAt: nowIso, repoCommit, prevCommit: null, remoteUrl: null,
        ...(remoteUrlSha256 !== undefined ? { remoteUrlSha256 } : {}),
        features: { core: { installedAt: nowIso, fingerprint: {} } },
      });
      await clearRollback(ctx);
    } catch (e) {
      err(`refused: cannot write install.json (${(e as Error).message})`);
      return EXIT.refused;
    }
  }
  if (!hasToken) {
    // always enable (a rerun after a crash before enable must not leave it disabled),
    // then restart so the running unit picks up the config/code
    const en = await ctx.runner.apply({ argv: [systemctl, "--user", "enable", "--now", "herdr-webui"], timeoutMs: 60_000, network: false });
    if (en.code !== 0) { err(`refused: the service did not start (exit ${en.code})`); return EXIT.refused; }
    const rs = await ctx.runner.apply({ argv: [systemctl, "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
    if (rs.code !== 0) { err(`refused: the service did not restart (exit ${rs.code})`); return EXIT.refused; }
  } else if (tokenChanges) {
    const rs = await ctx.runner.apply({ argv: [systemctl, "--user", "restart", "herdr-webui"], timeoutMs: 60_000, network: false });
    if (rs.code !== 0) { err(`refused: the service did not restart (exit ${rs.code})${noUnit}`); return EXIT.refused; }
  }
  void applied;

  // 8. health proof: without a token, unit ACTIVE + /proc/net/tcp LISTEN socket owned
  // by the service's MainPID; with a token, only is-active (no code to protect).
  const sleep = opts.sleep ?? defaultSleep;
  const attempts = opts.waitAttempts ?? 50;
  const interval = opts.waitIntervalMs ?? 200;
  const readTcp = opts.readTcp ?? defaultTcp;
  const portOwned = opts.portOwned ?? (async (p: number, uid: number) => {
    const tcp = readTcp();
    if (tcp === undefined) return false;
    const show = await ctx.runner.probe({ argv: [systemctl, "--user", "show", "-p", "MainPID", "herdr-webui"], timeoutMs: TIMEOUTS.probe }).catch(() => undefined);
    const m = show !== undefined && show.code === 0 ? /^MainPID=([0-9]{1,10})$/m.exec(show.stdout.trim()) : null;
    if (m === null) return false;
    const pid = Number(m[1]);
    if (!Number.isSafeInteger(pid) || pid <= 1) return false;
    const inodes = await socketInodesOf(pid).catch(() => new Set<string>());
    if (inodes.size === 0) return false;
    return ownsLoopbackListen(tcp, p, uid, [...inodes]);
  });
  let ready = false;
  let lastWhy = "the service is not active";
  for (let i = 0; i < attempts; i++) {
    const act = await ctx.runner.probe({ argv: [systemctl, "--user", "is-active", "herdr-webui"], timeoutMs: TIMEOUTS.probe }).catch(() => undefined);
    const active = act !== undefined && act.stdout.trim() === "active";
    if (active) {
      if (hasToken) { ready = true; break; }
      if (await portOwned(port, ctx.uid)) { ready = true; break; }
      lastWhy = `port ${port} on 127.0.0.1 is not listened on by the service process`;
    } else {
      lastWhy = "the service is not active";
    }
    if (i + 1 < attempts) await sleep(interval);
  }
  if (!ready) {
    if (hasToken) {
      err(`refused: ${lastWhy}${noUnit || " - check: systemctl --user status herdr-webui"}`);
    } else {
      err(`refused: ${lastWhy}; the setup code was not shown (its hash is in ${join(ctx.configDir, WEB_SETUP_CODE_FILE)}) - check: systemctl --user status herdr-webui`);
    }
    return EXIT.refused;
  }

  // 9. print the URL and (only now) the one-time code, or the existing-install pointer
  let url: string;
  let alsoAllowed: string | undefined;
  if (hasToken) {
    const origins = Array.isArray(cfgObj.allowedOrigins) ? cfgObj.allowedOrigins.filter((x): x is string => typeof x === "string") : [];
    const host = typeof cfgObj.host === "string" && cfgObj.host !== "" ? cfgObj.host : "127.0.0.1";
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    const https = origins.filter((o) => o.startsWith("https://")).at(-1);
    const loopbackUrl = `http://127.0.0.1:${port}`;
    // cfgObj is the config before this run's patches: --local and --origin win over it
    // cookieSecure false = --local was used (or securing is not finished): the https address is only mentioned
    const secured = cfgObj.cookieSecure !== false ? https : undefined;
    url = local ? loopbackUrl : (origin ?? secured ?? (loopback ? loopbackUrl : (origins[0] ?? `http://${host}:${port}`)));
    if (!local && origin === undefined && secured === undefined && https !== undefined && url !== https) alsoAllowed = https;
  } else {
    url = origin ?? `http://127.0.0.1:${port}`;
  }
  if (code !== undefined) {
    out(`Herdr Relay will be at ${url}`);
    out(`Setup code: ${code}`);
    out("The code is shown once and is valid for 60 minutes. Open the URL, enter it and claim your login token.");
    if (url.startsWith("http://127.0.0.1:")) out(`On a remote server, open it with: ssh -L ${port}:127.0.0.1:${port} user@server`);
  } else {
    out(`Herdr Relay is running at ${url}`);
    if (alsoAllowed !== undefined) out(`An https address is also allowed: ${alsoAllowed}`);
    out("Your login token already exists. Open Settings > System health > Status > Run setup again to change settings.");
    if (!hadState) out("No install.json was found (a hand-made install): run deploy/setup.sh adopt to record it first.");
  }
  if (local) {
    err("warning: the service now listens on 127.0.0.1 only and the login cookie is not limited to https - use it on this machine or over an ssh tunnel.");
    err("Finish securing it for a remote browser with: deploy/setup.sh web --origin https://your.domain");
  }
  return EXIT.ok;
}
