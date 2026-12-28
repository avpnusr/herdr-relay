// [lc41] T1: the runner. Argument arrays only (never a shell), argv[0] absolute, a
// bounded time per step (SIGTERM then SIGKILL after 2 s, the whole process group), the
// 64 KiB capture cap with `truncated` (the drain never blocks the child), facts from
// the UN-truncated stream, the output redacted with the caller's scan list, the env
// allowlist + the wizard's constants, an elapsed tick for long steps. `probe` (read-only)
// and `apply` (mutating) are the same mechanics; the dry run injects the throwing apply.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { childEnv } from "../herdr/env.ts";
import type { RunOpts, RunResult, Runner } from "./types.ts";

/** The step timeout table (spec section 8: build/bridge/image take minutes, probes seconds). */
export const TIMEOUTS = { probe: 10_000, git: 60_000, npm: 600_000, build: 600_000, bridge: 900_000, image: 900_000, installer: 120_000 } as const;

const CAP = 64 * 1024;
const KILL_DELAY_MS = 2_000;
const DRAIN_MS = 2_000; // [secrev m9] the post-exit stream drain bound

// [af2-host A3-5 + af2-host-r] every live detached child: an interrupt/terminate
// signal must end its whole process group too, or the step outlives the wizard
// holding fd 9 and the setup lock. SIGINT, SIGTERM and SIGHUP all send SIGTERM
// (never SIGKILL) so installers can run their cleanup traps.
const liveChildren = new Set<ChildProcess>();
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
let signalKillIgnored = false;
/** [af2-host A3-5 + af2-host-r] the release critical section ignores the signals entirely (no child kill either). */
export function setSignalKillIgnored(ignored: boolean): void { signalKillIgnored = ignored; }
export const killLiveGroups = (): void => {
  if (signalKillIgnored) return;
  for (const c of [...liveChildren]) {
    if (c.pid === undefined) continue;
    try { process.kill(-c.pid, "SIGTERM"); } catch { /* already gone */ }
  }
};
const trackChild = (c: ChildProcess): void => {
  if (liveChildren.size === 0) for (const sig of SIGNALS) process.on(sig, killLiveGroups);
  liveChildren.add(c);
};
const untrackChild = (c: ChildProcess): void => {
  if (!liveChildren.delete(c)) return;
  if (liveChildren.size === 0) for (const sig of SIGNALS) process.removeListener(sig, killLiveGroups);
};

/** The child env: the childEnv allowlist + the wizard's constants (spec section 8) +
 *  [secrev M5] the TRUSTED PATH (computed once by the caller with the resolver rule -
 *  never the user's PATH verbatim: a planted ./bin or a refused-dir entry never reaches
 *  an installer, build.sh, bridge.sh, npm or systemctl). */
export function buildEnv(src: NodeJS.ProcessEnv, configPath: string, trustedPath: string): NodeJS.ProcessEnv {
  const out = childEnv(src);
  if (src.DBUS_SESSION_BUS_ADDRESS !== undefined) out.DBUS_SESSION_BUS_ADDRESS = src.DBUS_SESSION_BUS_ADDRESS;
  out.LC_ALL = "C";
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]) {
    if (src[k] !== undefined) out[k] = src[k];
  }
  out.HERDR_WEBUI_CONFIG = configPath;
  out.PATH = trustedPath;
  return out;
}

/** Replaces every scan entry (a canary, a secret path) with `***`. */
export function redact(text: string, scan: readonly string[]): string {
  let out = text;
  for (const s of scan) out = out.split(s).join("***");
  return out;
}

/** The dry run's apply: throws DryRunWrite before anything spawns. */
export class DryRunWrite extends Error {
  public constructor() {
    super("dry run: apply refused");
    this.name = "DryRunWrite";
  }
}

/** probe delegates, apply throws: a dry run never mutates anything. */
export function dryRunner(real: Runner): Runner {
  return {
    probe: (o) => real.probe(o),
    apply: async () => {
      throw new DryRunWrite();
    },
  };
}

export interface CreateRunnerOpts {
  spawn?: typeof nodeSpawn;
  env: NodeJS.ProcessEnv;
  configPath: string;
  /** [secrev M5] the trusted PATH (see buildEnv); required - never the user's PATH verbatim. */
  trustedPath: string;
  tickMs?: number;
}

/** The one exec behind probe and apply. Never throws on a child failure: the RunResult
 *  carries it; only a non-absolute argv[0] throws (before any spawn). */
function runOne(o: RunOpts, deps: { spawn: typeof nodeSpawn; baseEnv: NodeJS.ProcessEnv; configPath: string; trustedPath: string; tickMs: number }): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    if (o.argv.length === 0 || typeof o.argv[0] !== "string" || !o.argv[0]!.startsWith("/")) {
      reject(new Error(`runner: argv[0] must be an absolute path (got ${JSON.stringify(o.argv[0])})`));
      return;
    }
    const env = { ...buildEnv(deps.baseEnv, deps.configPath, deps.trustedPath), ...(o.env ?? {}) };
    let child: ChildProcess;
    try {
      child = deps.spawn(o.argv[0] as string, [...o.argv.slice(1)], { detached: true, stdio: ["ignore", "pipe", "pipe"], cwd: o.cwd, env });
    } catch (err) {
      reject(err as Error);
      return;
    }
    trackChild(child);
    const killGroup = (sig: "SIGTERM" | "SIGKILL"): void => {
      if (child.pid === undefined) return;
      try { process.kill(-child.pid, sig); } catch { /* already gone */ }
    };
    // the capture caps + the UN-truncated streams for the facts
    let stdout = "";
    let stderr = "";
    let fullOut = "";
    let truncated = false;
    child.stdout?.on("data", (d: Buffer) => {
      const s = d.toString("utf8");
      fullOut += s; // unbounded in memory? no: capped hard below for facts too
      if (fullOut.length > CAP * 8) fullOut = fullOut.slice(0, CAP * 8); // the facts stream is bounded hard too
      if (stdout.length < CAP) {
        const room = CAP - stdout.length;
        stdout += s.slice(0, room);
        if (s.length > room) truncated = true;
      } else if (s.length > 0) truncated = true;
    });
    child.stderr?.on("data", (d: Buffer) => {
      const s = d.toString("utf8");
      if (stderr.length < CAP) {
        const room = CAP - stderr.length;
        stderr += s.slice(0, room);
        if (s.length > room) truncated = true;
      } else if (s.length > 0) truncated = true;
    });
    let timedOut = false;
    let settled = false;
    const start = Date.now();
    let tick: NodeJS.Timeout | undefined;
    const stopTimers = (): void => {
      if (deadline !== undefined) clearTimeout(deadline);
      if (killTimer !== undefined) clearTimeout(killTimer);
      if (tick !== undefined) clearInterval(tick);
    };
    const deadline = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_DELAY_MS);
    }, o.timeoutMs);
    let killTimer: NodeJS.Timeout | undefined;
    if (o.onTick !== undefined) {
      tick = setInterval(() => { if (!settled) o.onTick!(Date.now() - start); }, deps.tickMs);
    }
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      untrackChild(child);
      stopTimers();
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      const scan = o.scan ?? [];
      // the facts: the UN-truncated stream, line by line, the first match per spec
      const facts: Record<string, string> = {};
      if (o.facts !== undefined) {
        for (const line of fullOut.split("\n")) {
          for (const spec of o.facts) {
            if (facts[spec.name] !== undefined) continue;
            const m = spec.re.exec(line);
            if (m !== null && m[1] !== undefined) facts[spec.name] = m[1];
          }
        }
      }
      resolve({ code, timedOut, stdout: redact(stdout, scan), stderr: redact(stderr, scan), truncated, facts });
    };
    // [secrev m9] the settle is on 'exit' + a bounded 2 s drain, NEVER on 'close' alone:
    // an escaped daemon holding the pipe must not hang the wizard (the door's lock is
    // held). After exit the streams get at most 2 s, then they are destroyed and the run
    // finishes with what it captured.
    let streamsEnded = 0;
    const streamEnd = (): void => { streamsEnded += 1; if (exited) finish(exitCode); };
    let exited = false;
    let exitCode: number | null = null;
    let drainTimer: NodeJS.Timeout | undefined;
    child.stdout?.on("end", streamEnd);
    child.stderr?.on("end", streamEnd);
    child.on("exit", (code) => {
      exited = true;
      exitCode = code;
      if (streamsEnded >= 2) {
        finish(code);
        return;
      }
      drainTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(exitCode);
      }, DRAIN_MS);
    });
    child.on("error", () => {
      exited = true;
      exitCode = null;
      finish(null);
    });
  });
}

export function createRunner(o: CreateRunnerOpts): Runner {
  const deps = { spawn: o.spawn ?? nodeSpawn, baseEnv: o.env, configPath: o.configPath, trustedPath: o.trustedPath, tickMs: o.tickMs ?? 5_000 };
  return {
    probe: (r: RunOpts) => runOne(r, deps),
    apply: (r: RunOpts) => runOne(r, deps),
  };
}
