// Session lifecycle (lifecycle spec): new / start / delete behind one process-wide
// mutex with an at-once `busy` refusal, stop via a per-name lock that bypasses the
// mutex, a 2 s global cooldown, a 150 s hard ceiling, and ownership-checked cleanup.
// Servers start as transient systemd user services (see herdr/cli.ts for the argv);
// session names and directories are validated, never passed through a shell.
import * as cliModule from "./herdr/cli.ts";
import { SPAWN_TIMEOUT_MS, TIMEOUT_MS as CLI_TIMEOUT_MS } from "./herdr/cli.ts";
import { herdrConfigRoot, requestOnce } from "./herdr/socket.ts";
import { childEnv } from "./herdr/env.ts";
import { isPaneId, isSessionName } from "./ids.ts";
import type { Audit } from "./audit.ts";
import type { Config } from "./config.ts";
import { ERROR_CODES, PROTOCOL, isCwd, type ErrorCode, type SessionState, type SessionSummary, type SessionTree } from "../shared/protocol.ts";
import {
  OP_CEILING_MS, TEAM_CEILING, TEAM_EXTRA_STEP_MS, TEAM_GRACE_MS, TEAM_MODEL_RE, TEAM_POST_RUN_MS, teamCeiling, validTeamExtraModel, validTeamExtraModels,
  type LaunchedModel, type TeamExtraProgress, type TeamExtraResult, type TeamRequest, type TeamResult, type TeamWhy,
} from "../shared/team.ts";
import type { TeamExtraCode } from "../shared/team.ts";
import { MEMBER_ADD_DEADLINE_MS, type MemberAddInput, type MemberResultBody } from "./memberops.ts";
import type { TemplatesState } from "../shared/templates.ts";
import type { TemplateTextResult } from "./templateservice.ts";
import { randomBytes } from "node:crypto";
import type { TeamService } from "./team.ts";
import { verifyLaunch, type LaunchWant } from "./launchverify.ts";
import type { ModelDefault } from "../shared/launchmodels.ts";
import { teamPreflight } from "./teampreflight.ts";
import { teamEnv, type TakeToken } from "./team.ts";
import { teamNamePathWhy } from "./teampreflight.ts";
import type { SessionLeftovers } from "./sessionleftovers.ts";
import type { ContainerWhy } from "../shared/containers.ts";
import type { ContainerRuntime, ContainerStart } from "./containerruntime.types.ts";
import { isAbsolute, join } from "node:path";
import { existsSync } from "node:fs";
import { readFile, readdir, readlink } from "node:fs/promises";

export interface SessionProgress {
  step: "server" | "workspace" | "agent" | "team" | "extra" | "done" | "failed";
  code?: ErrorCode;
  path?: string;
  why?: TeamWhy | ContainerWhy; // the fixed refusal token (start team spec + the container refusals)
  /** [T7-fix m1] set for CONTAINER refusals: 'off'/'cap' exist in both why sets, the
   *  client must not read a team text for a container refusal (T19 writes the texts). */
  container?: true;
  team?: TeamResult; // the team step's outcome on done
  models?: LaunchedModel[]; // [lc130] a Solo start with a model: what pi reports, on done (a team's ride in team.models)
  /** [lc94-p13] one chosen extra specialist's step (start/done/failed), emitted in order. */
  extra?: TeamExtraProgress;
}

type ProgressFn = (p: SessionProgress) => void;

// structural on purpose: the Hub gains refresh() in the wiring task; this module only
// needs the four members, and a structural type keeps the tree compilable until then
type HubLike = {
  sessions(): SessionSummary[];
  tree(name: string): SessionTree | undefined;
  instanceOf?(name: string): string | undefined;
  refresh(): void;
  onList(fn: (s: SessionSummary[]) => void): () => void;
  onTree(name: string, fn: (t: SessionTree | { disconnected: true }) => void): () => void;
};

type FsLike = {
  lstat(path: string): Promise<unknown>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
  access(path: string, mode?: number): Promise<void>;
};

type Cli = Pick<typeof cliModule,
  "listSessions" | "spawnServer" | "unitState" | "stopUnit" | "workspaceCreate"
  | "agentStart" | "deleteSession" | "stopSession" | "unitNameFor">;

export interface Lifecycle {
  newSession(req: { name: string; cwd: string; team?: TeamRequest; container?: true; model?: string }, onProgress: ProgressFn, browserFp: string): Promise<void>;
  startSession(name: string, onProgress: ProgressFn, browserFp: string): Promise<void>;
  deleteSession(name: string, typedName: string, browserFp: string): Promise<void>;
  stopSession(name: string, typedName: string, browserFp: string): Promise<void>;
  /** Aborts every running team start (Stop's kill switch, logout-all, shutdown); resolves when they are gone. */
  cancelTeams(): Promise<void>;
  /** [lc94-p5b] Run a short non-lifecycle operation under the process-wide mutex (one at a time)
   *  and count it in runningOps, so waitIdle/shutdown and other operations see it. Throws busy
   *  at once when another operation holds the mutex. */
  withMutex<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Awaits every in-flight operation, bounded by timeoutMs (main.ts drains on SIGTERM). */
  waitIdle(timeoutMs: number): Promise<boolean>;
  /** ONE-WAY: new operations refuse busy while main.ts drains in-flight ones on shutdown. */
  closing(): void;
}

// the error codes live in shared/protocol.ts (ERROR_CODES); the protocol version too

/** One audit line per (event, code) per second: a cookie holder looping messages must
 * not flood the journal. Shared by the lifecycle's <event>_refused lines and the ws
 * layer's session_stop_failed lines. */
export function createCodeAuditLimiter(audit: Audit, now: () => number): (event: string, fields: Record<string, string | number>, browser?: string) => void {
  const lastAt = new Map<string, number>();
  return (event, fields, browser) => {
    const key = `${event}:${fields.code}`;
    const at = lastAt.get(key) ?? -Infinity;
    if (now() - at < 1000) return;
    lastAt.set(key, now());
    audit.log(event, fields, browser);
  };
}
const codeOf = (err: unknown): ErrorCode => {
  const m = (err as Error | undefined)?.message;
  return typeof m === "string" && ERROR_CODES.includes(m as ErrorCode) ? (m as ErrorCode) : "failed";
};

const COOLDOWN_MS = 2_000; // global, between lifecycle operations
const CEILING_MS = 150_000; // hard per-operation limit; the mutex survives a stuck step
const UNIT_POLL_MS = 250; // systemd-run returns at once: poll until the unit is really up
const UNIT_POLL_DEADLINE_MS = 5_000; // the unit must be active within 5 s
const POLL_ATTEMPT_MS = 2_000; // one unitState attempt may straddle the deadline
const PING_POLL_MS = 250; // Type=simple lies: active long before herdr listens
const PING_DEADLINE_MS = 10_000; // the session socket must answer ping within 10 s
const CTR_PROOF_POLL_MS = 200; // [BUG #5] the container post-spawn poll step (the debugger measured ~275 ms to the bind)
const CTR_PROOF_DEADLINE_MS = 20_000; // the container init + herdr bind bound (the unit's own start timeout dominates)
const LIST_ATTEMPT_MS = 2_000; // one list lookup inside the ping loop
const PING_ATTEMPT_MS = 3_000; // one ping attempt inside the loop
const CONFIRM_UNITSTATE_MS = 2_000; // the post-ping unit re-check
const WORKSPACE_MS = 15_000;
const SOLO_MODEL_MS = 15_000; // [lc90-t5g] the solo model list check must not hold the op forever
const AGENT_MS = 75_000; // herdr waits for the agent's readiness (its own --timeout matches)
const VERIFY_MARGIN_MS = 5_000; // the launch check ends this far before the op's ceiling
const STOP_UNIT_MS = 20_000;
const DONE_WAIT_MS = 30_000; // the hub must show the session running with a tree

// Worst-case step budgets: the caps are IMPORTED from the cli wrappers, and the
// poll/ping phases include one straddling attempt each (an in-flight call can
// outlive its loop deadline). Kept tight enough that everything before the agent
// step plus the agent step fits the 150 s ceiling; pinned by a test.
export const STEP_BUDGETS = {
  list: CLI_TIMEOUT_MS, // the fresh list at the start of the op
  spawn: SPAWN_TIMEOUT_MS, // systemd-run itself
  poll: UNIT_POLL_DEADLINE_MS + POLL_ATTEMPT_MS,
  ping: PING_DEADLINE_MS + LIST_ATTEMPT_MS + PING_ATTEMPT_MS, // deadline + one straddling iteration
  confirm: CONFIRM_UNITSTATE_MS,
  workspace: WORKSPACE_MS,
  model: SOLO_MODEL_MS, // [lc90-t5g] the solo model list check
  agent: AGENT_MS,
} as const;
export const CEILING = CEILING_MS;
/** The RAW ms left for the team step (no floor): the op's end minus every post-run cost.
 *  start() itself refuses below TEAM_MIN_MS (the late marker) after its prep: the decision
 *  lives in ONE place, on the clock the child will actually run under. */
export const teamDeadline = (opEndsAt: number, now: number): number =>
  opEndsAt - now - TEAM_POST_RUN_MS;
/** The host's running agents (approximate): the sum of every counts value. */
export const agentsRunning = (list: readonly { counts: Record<string, number> }[]): number =>
  list.reduce((n, s) => n + Object.values(s.counts).reduce((a, b) => a + b, 0), 0);

/** [lc40] T6, decision 8] the agent-cap count for the team pre-flight: a host session
 *  counts its tree exactly as `agentsRunning` always did; a RUNNING podman session
 *  counts the MODE ENTRY's `team` value (a solo = 1) - NEVER the tree, which a hostile
 *  container could inflate (to block every team start) or under-report; a stopped
 *  podman session counts 0. `agentsRunning` stays exported and unchanged (host rows). */
export const agentsRunningWith = (
  list: readonly { name: string; state: SessionState; counts: Record<string, number> }[],
  containers: ContainerRuntime | undefined,
): number =>
  list.reduce((n, s) => {
    if (containers !== undefined && containers.mode(s.name) === "podman") {
      return s.state === "running" ? n + (containers.teamSize?.(s.name) ?? 1) : n;
    }
    return n + Object.values(s.counts).reduce((a, b) => a + b, 0);
  }, 0);
const MAX_RUNNING = 16;
const MAX_TOTAL = 64;
const X_OK = 1; // fs.constants.X_OK on Linux
const REFUSAL_COOLDOWN_MS = 250; // in-mutex refusals before the spawn: one cookie cannot loop a taken name

/** All LISTENING socket inodes /proc/net/unix lists for the EXACT path. Linux copies
 * the listener's address onto every ACCEPTED socket, so each open connection (the
 * hub's events.subscribe, a slow ping) adds a row with the same path and its own
 * inode - only __SO_ACCEPTCON (Flags 0x10000) rows in listening state (St 01) count.
 * A header line never matches; spaces are legal in paths. More than one = ambiguous. */
export { unixInodesFor } from "./procunix.ts"; // [T9-fix nit] the parser moved; re-exported for the existing importers
import { unixInodesFor } from "./procunix.ts";

/** The 0::<path> cgroup line of a process, only when it ends EXACTLY with /<unit>
 * (a unit name that is a substring of another unit must never match). */
export function unitCgroupPath(cgroup: string, unit: string): string | undefined {
  for (const line of cgroup.split("\n")) {
    if (line.startsWith("0::")) {
      const path = line.slice(3);
      return path.endsWith("/" + unit) ? path : undefined;
    }
  }
  return undefined;
}

export function createLifecycle(deps: {
  cfg: Pick<Config, "herdrBin" | "systemdRunBin" | "systemctlBin" | "sessionPath" | "sessionNamePrefix" | "teamAgentCap">;
  hub: HubLike;
  cli?: Partial<Cli>;
  fs?: FsLike;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  rand?: () => string;
  /** Answers the session socket's ping with herdr's pong; the protocol is gated after the ownership proof. */
  /** [BUG #6] the optional env: a REACH socket needs XDG_CONFIG_HOME = its reach root
   *  (checkSocketPath validates against the env's config root, never the host's). */
  ping?: (socket: string, env?: NodeJS.ProcessEnv) => Promise<unknown>;
  /** PROVES the socket is served by our unit's processes; the default reads /proc. */
  owns?: (socket: string, mainPid: number, unit: string) => Promise<boolean>;
  /** Unified cgroup v2 present? The ownership proof needs it; without it no spawn happens. */
  cgroupV2?: () => boolean;
  audit: Audit;
  /** The team start feature (start team spec); absent = a team request is refused 'off'. */
  team?: TeamService;
  /** [lc130] The Relay default model; absent or `unset` = as v0.6.0. */
  modelDefault?: () => ModelDefault;
  /** [lc35] The container runtime (T7's seam): absent = the host behaviour, byte for byte. */
  containers?: ContainerRuntime;
  /** [lc94-p13] extras at team creation: run the same member.add checks under this op's mutex. */
  members?: { add(input: MemberAddInput): Promise<MemberResultBody> };
  /** [lc94-p13] extras at team creation: resolve a template id to its fields and role text. */
  templates?: { state(): Promise<TemplatesState>; text(id: string): Promise<TemplateTextResult> };
  /** [lc102] move aside what a deleted session left in its project and queue; absent = nothing is touched. */
  leftovers?: SessionLeftovers;
  /** [lc94-p4b] the member wiring: seed after a team start finished, remove a host session's teams dir on delete. */
  memberWiring?: {
    teamStarting?(name: string): void;
    teamStarted(name: string): void;
    sessionCreating?(name: string): void;
    sessionDeleted(name: string): void;
  };
}): Lifecycle {
  const { cfg, hub, audit, containers } = deps; // containers: the T7 seam, undefined = host-only
  const teamSvc = deps.team;
  const cli = { ...cliModule, ...deps.cli } as Cli;
  const fs: FsLike = deps.fs ?? {
    lstat: (p) => import("node:fs/promises").then((m) => m.lstat(p)),
    realpath: (p) => import("node:fs/promises").then((m) => m.realpath(p)),
    stat: (p) => import("node:fs/promises").then((m) => m.stat(p)),
    access: (p, mode) => import("node:fs/promises").then((m) => m.access(p, mode)),
  };
  const env = deps.env ?? process.env;
  const cgroupV2 = deps.cgroupV2 ?? (() => existsSync("/sys/fs/cgroup/cgroup.controllers"));
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const rand = deps.rand;
  // the default ping returns herdr's pong; the PROTOCOL gate runs only after the
  // ownership proof (fix round 4: a pre-proof gate could have deleted a terminal
  // user's session that merely speaks another herdr version)
  const ping = deps.ping ?? ((socket: string, pingEnv?: NodeJS.ProcessEnv) => requestOnce<unknown>(socket, "ping", undefined, pingEnv ?? env));
  // who LISTENS on the socket? The inode(s) /proc/net/unix lists for the exact path
  // must be held by a process of OUR unit. herdr serves the api socket from a forked
  // child, so the candidates are the pids of the unit's own cgroup (read from the
  // main pid's 0:: line, matched EXACTLY, then /sys/fs/cgroup cgroup.procs - bounded
  // to our own processes). Anything ambiguous is NOT provable: fail closed.
  const owns = deps.owns ?? (async (socket: string, mainPid: number, unit: string): Promise<boolean> => {
    try {
      const inodes = unixInodesFor(await readFile("/proc/net/unix", "utf8"), socket);
      if (inodes.length !== 1) return false; // unknown or ambiguous (two sockets on one path)
      const target = `socket:[${inodes[0]}]`;
      const cgPath = unitCgroupPath(await readFile(`/proc/${mainPid}/cgroup`, "utf8"), unit);
      if (!cgPath) return false;
      const holds = async (pid: number): Promise<boolean> => {
        try {
          for (const fd of await readdir(`/proc/${pid}/fd`)) {
            try {
              if ((await readlink(`/proc/${pid}/fd/${fd}`)) === target) return true;
            } catch { /* fd vanished */ }
          }
        } catch { /* process gone */ }
        return false;
      };
      const procs = await readFile(`/sys/fs/cgroup${cgPath}/cgroup.procs`, "utf8");
      for (const p of procs.split("\n")) {
        if (/^\d+$/.test(p) && (await holds(Number(p)))) return true;
      }
      return false;
    } catch {
      return false; // not provable: fail closed
    }
  });

  let mutex: object | undefined; // the token of the op that holds the process-wide mutex
  let closedForOps = false; // set by closing(): the shutdown drain has begun
  let lastOpAt = -Infinity;
  const runningOps = new Set<Promise<unknown>>(); // awaited by waitIdle on shutdown
  const track = <T>(p: Promise<T>): Promise<T> => {
    runningOps.add(p);
    p.then(() => runningOps.delete(p), () => runningOps.delete(p)); // both arms: no derived rejection
    return p;
  };
  let refusalAt = -Infinity; // armed by in-mutex refusals before the spawn (short loop guard)
  const inFlight = new Set<string>(); // every name with an operation in flight
  // the running team starts: name -> an abort that ends the child and the step's tally.
  // A Stop during a team op BYPASSES the busy refusal through this map (B5c).
  const teamAbort = new Map<string, () => Promise<void>>();
  // [lc130] a running launch check holds no lock; Stop, logout-all and shutdown only have to end it
  const checks = new Map<string, () => void>();
  // a per-name stop lock: two Stops for one name run cli.stopSession exactly once
  const stopInFlight = new Set<string>();
  const cancelTeamsInternal = async (): Promise<void> => {
    for (const end of checks.values()) end();
    const aborts = [...teamAbort.values()].map((a) => a().catch(() => {}));
    await Promise.all(aborts);
  };

  const sleep = (ms: number) => new Promise<void>((r) => { setTimer(r, ms); });
  const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
    new Promise((resolve, reject) => {
      const h = setTimer(() => reject(new Error("timeout")), ms);
      p.then((v) => { clearTimer(h); resolve(v); }, (e) => { clearTimer(h); reject(e); });
    });

  // ONE rule with the socket check (fix round 3): XDG_CONFIG_HOME absolute+set, else HOME/.config
  const sessionDir = (name: string) => join(herdrConfigRoot(env), "herdr", "sessions", name);

  // at most ONE refusal audit line per (event, code) per second (the shared limiter)
  const limitedAudit = createCodeAuditLimiter(audit, now);
  const refusalAudit = (event: string, name: string, code: ErrorCode, fp: string) => {
    limitedAudit(`${event}_refused`, { name, code }, fp); // never typed text
  };
  const checkName = (name: string) => {
    if (!isSessionName(name)) throw new Error("not_found");
    if (cfg.sessionNamePrefix !== "" && !name.startsWith(cfg.sessionNamePrefix)) throw new Error("forbidden");
  };
  const acquire = (name: string): { aborted: boolean } => {
    if (closedForOps) throw new Error("busy"); // shutdown: nothing new may start
    if (mutex !== undefined || inFlight.has(name)) throw new Error("busy");
    if (now() - lastOpAt < COOLDOWN_MS || now() - refusalAt < REFUSAL_COOLDOWN_MS) throw new Error("busy");
    const token = { aborted: false };
    mutex = token;
    inFlight.add(name);
    return token;
  };
  const release = (token: object, name: string) => {
    if (mutex === token) mutex = undefined;
    inFlight.delete(name);
  };

  interface OpHandles {
    emit(p: SessionProgress): void;
    finish(p: SessionProgress): void;
    step(s: string): void;
    unit(u: string): void;
    armed(): void; // the op passed validation and started the server: the cooldown applies
    aborted(): boolean; // the 150 s ceiling fired: no new step, no session delete, ever
    endsAt(): number; // the op's wall-clock end: the team step's deadline is derived from it
    unlock(): void; // [lc130] what follows only reads: free the mutex now, the cooldown counts from here
  }

  // one mutex operation under the ceiling; emits the final progress and audits the result
  const runLocked = async (event: string, name: string, fp: string, onProgress: ProgressFn, body: (h: OpHandles) => Promise<void | { team?: TeamResult; models?: LaunchedModel[] }>, ceilingMs: number = CEILING_MS): Promise<void> => {
    const startedAt = now();
    let token: { aborted: boolean };
    try {
      token = acquire(name);
    } catch (err) {
      refusalAudit(event, name, codeOf(err), fp);
      throw err;
    }
    let settled = false;
    let teamOut: TeamResult | undefined;
    let modelsOut: LaunchedModel[] | undefined;
    const ctx = { unit: "", step: "validate", armed: false, unlocked: false };
    const h: OpHandles = {
      emit: (p) => { try { onProgress(p); } catch { /* a dead callback must not kill the op */ } },
      finish: (p) => {
        if (p.step === "done" || p.step === "failed") {
          if (settled) return;
          settled = true;
        }
        h.emit(p);
      },
      step: (s) => { ctx.step = s; },
      unit: (u) => { ctx.unit = u; },
      armed: () => { ctx.armed = true; },
      aborted: () => token.aborted,
      endsAt: () => startedAt + ceilingMs,
      unlock: () => {
        if (ctx.unlocked || token.aborted) return;
        ctx.unlocked = true;
        release(token, name);
        lastOpAt = now();
      },
    };
    let ceiling: unknown;
    let ok = false;
    try {
      await new Promise<void>((resolve, reject) => {
        ceiling = setTimer(() => {
          token.aborted = true; // the late body may only stop its own unit from now on
          const abort = teamAbort.get(name);
          if (abort !== undefined) void abort().catch(() => {}); // the ceiling kills a team start too
          if (!ctx.unlocked) release(token, name); // the mutex must be free even if the body is stuck
          ctx.step = "ceiling";
          h.finish({ step: "failed", code: "timeout" });
          reject(new Error("timeout"));
        }, ceilingMs);
        body(h).then((r) => { if (r !== undefined && r !== null) { teamOut = r.team; modelsOut = r.models; } resolve(); }, reject);
      });
      ok = true;
      h.finish({ step: "done", ...(teamOut !== undefined ? { team: teamOut } : {}), ...(modelsOut !== undefined ? { models: modelsOut } : {}) });
      audit.log(event, { name, code: "ok", step: "done", ...(ctx.unit ? { unit: ctx.unit } : {}) }, fp);
    } catch (err) {
      const code = codeOf(err);
      const why = (err as { why?: TeamWhy | ContainerWhy }).why;
      const container = (err as { container?: true }).container;
      h.finish({ step: "failed", code, ...(why !== undefined ? { why } : {}), ...(container !== undefined ? { container } : {}) });
      audit.log(event, { name, code, step: ctx.step, ...(ctx.unit ? { unit: ctx.unit } : {}) }, fp);
      throw err;
    } finally {
      clearTimer(ceiling);
      // [lc130] an unlocked op frees nothing again: another operation may hold the name by now
      if (!ctx.unlocked) {
        release(token, name); // no-op when the ceiling already released this token
        // a success or a started server arms the full 2 s cooldown; a refusal that
        // made it INTO the mutex but never started anything arms only the 250 ms
        // loop guard, so the user can correct and resend while one cookie cannot
        // hammer session.new for a taken name
        if (ok || ctx.armed) lastOpAt = now();
        else refusalAt = now();
      }
    }
  };

  // poll the transient unit until it is really up (deadline-bound); a unit that
  // never activates lost the name to someone: exists, and our dead unit is stopped
  const pollUnitPid = async (unit: string): Promise<number> => {
    const deadline = now() + UNIT_POLL_DEADLINE_MS;
    for (;;) {
      const st = await withTimeout(cli.unitState(cfg.systemctlBin, unit), POLL_ATTEMPT_MS).catch(() => undefined);
      if (st?.active && st.mainPid > 0) return st.mainPid;
      if (now() >= deadline) {
        await stopUnitQuiet(unit); // ours by the random suffix: harmless, kills a queued job
        throw new Error("exists");
      }
      await sleep(UNIT_POLL_MS);
    }
  };

  // the session socket must answer ping: Type=simple reports active long before
  // herdr listens, so the unit check alone proves nothing about readiness. The
  // socket path comes from a FRESH session list (herdr's own spelling, like the
  // start path) - our derived join(dir, "herdr.sock") could differ from it.
  const waitListedPing = async (name: string): Promise<{ socket: string; pong: unknown } | false> => {
    const deadline = now() + PING_DEADLINE_MS;
    let socket = "";
    for (;;) {
      if (!socket) {
        const list = await withTimeout(cli.listSessions(cfg.herdrBin), LIST_ATTEMPT_MS).catch(() => undefined);
        const entry = list?.find((x) => x.name === name);
        if (entry) socket = entry.socket;
      }
      if (socket) {
        try {
          return { socket, pong: await withTimeout(Promise.resolve(ping(socket)), PING_ATTEMPT_MS) };
        } catch {
          /* registered but not listening yet */
        }
      }
      if (now() >= deadline) return false;
      await sleep(PING_POLL_MS);
    }
  };

  // the listening socket must be PROVEN ours: a ping alone is a timing heuristic
  // (their server answers within milliseconds, before our losing herdr exits), so
  // after the ping we require the socket's inode to be held by a process of OUR
  // unit. Our own random-suffix unit only ever kills our cgroup, so stopping it is
  // always safe; their session is never stopped or deleted on this path.
  const confirmOurs = async (unit: string, name: string, pid0: number, c?: ContainerStart): Promise<void> => {
    if (c !== undefined) {
      // [lc35] the container proof: the socket and the owns check come from the RUNTIME
      // (the pinned reach, never listSessions' entry), and every failure is OURS - a
      // broken container rolls back, it is never 'someone else's win'.
      // [BUG #5] a REAL container needs ~0.3-1.5 s from the unit start to herdr's bind
      // (entry.sh's forwarder wait): the runtime's post-spawn returns undefined while
      // herdr is not listening yet - POLL with a bounded deadline like the host path's
      // waitListedPing, never the one-shot ask that failed every real session start.
      // The proof stays strict: a returned undefined keeps polling; a THROWN refusal
      // (a poisoned mount, a malformed inspect) ends it at once.
      const deadline = now() + CTR_PROOF_DEADLINE_MS;
      for (;;) {
        let sock: string | undefined;
        try {
          sock = await c.socket();
        } catch {
          throw new Error("failed"); // a thrown refusal: never retried
        }
        if (sock !== undefined) {
          if (!(await c.owns(sock, pid0, unit))) throw new Error("failed"); // not our container: roll back
          // [BUG #6] the reach socket lives OUTSIDE the host config root: checkSocketPath
          // validates against the ENV's root, so the ping carries the reach env
          // (XDG_CONFIG_HOME = the reach root) - the host XDG root would refuse the
          // very socket the runtime just proved ours
          const reach = await c.reach().catch(() => undefined);
          const pong = await ping(sock, reach !== undefined ? { ...childEnv(process.env), XDG_CONFIG_HOME: reach.root } : undefined).catch(() => undefined) as { protocol?: unknown } | undefined;
          if (Number(pong?.protocol) !== PROTOCOL) throw new Error("failed"); // our container, wrong herdr: roll back
          return;
        }
        if (now() >= deadline) throw new Error("failed"); // the init never came up
        await sleep(CTR_PROOF_POLL_MS);
      }
    }
    const pinged = await waitListedPing(name);
    const st = await withTimeout(cli.unitState(cfg.systemctlBin, unit), CONFIRM_UNITSTATE_MS).catch(() => ({ active: false, mainPid: 0 }));
    if (!(st.active && st.mainPid === pid0)) {
      await stopUnitQuiet(unit); // ours by suffix, dead: harmless
      throw new Error("exists"); // their server owns the name: never touch their session
    }
    if (!pinged) throw new Error("failed"); // our unit is alive but herdr never listened
    if (!(await owns(pinged.socket, st.mainPid, unit))) {
      await stopUnitQuiet(unit); // ours by the random suffix: stops only our cgroup
      throw new Error("exists");
    }
    // PROVEN ours: only now may the protocol gate run. A pre-proof gate would have
    // treated a terminal user's other-version herdr as OUR broken server and
    // deleted THEIR session (fix round 4). Like the hub, a missing or malformed
    // pong counts as incompatible.
    if (Number((pinged.pong as { protocol?: unknown } | undefined)?.protocol) !== PROTOCOL) {
      throw new Error("incompatible");
    }
  };

  const stopUnitQuiet = async (unit: string): Promise<void> => {
    try { await withTimeout(cli.stopUnit(cfg.systemctlBin, unit), STOP_UNIT_MS); } catch { /* best effort */ }
  };

  // done is sent once the hub shows the session running with a tree; a slow hub only fails the request
  // [lc90-t2] a chosen model must be in pi's list: pi would fuzzy-match an unknown id to another model
  const listed = async (ref: string): Promise<boolean> => {
    try {
      return (await withTimeout(Promise.resolve(teamSvc?.modelListed?.(ref)), SOLO_MODEL_MS)) === true;
    } catch {
      return false; // [lc90-t5g] a timeout or failed check refuses the model, never starts blind
    }
  };

  // [lc130] the launch check can take 20 s: it runs unlocked, and a stopped start sends no model states.
  // `expect` answers empty only for a Solo whose pi default is unknown: nothing to compare, nothing to wait for.
  const checkLaunch = async (name: string, expect: () => readonly LaunchWant[] | Promise<readonly LaunchWant[]>, h: OpHandles): Promise<LaunchedModel[] | undefined> => {
    let stopped = false;
    const end = (): void => { stopped = true; };
    checks.set(name, end); // before the first await: a Stop from here on finds it
    h.unlock();
    try {
      const wants = await expect();
      const models: LaunchedModel[] = wants.length === 0 ? [{ key: "solo", want: "default", state: "not_reported" }]
        : await verifyLaunch(wants, { tree: () => hub.tree(name), now, sleep, endsAt: h.endsAt() - VERIFY_MARGIN_MS, stopped: () => stopped || h.aborted() || closedForOps });
      return stopped || closedForOps ? undefined : models;
    } finally {
      if (checks.get(name) === end) checks.delete(name);
    }
  };

  // [lc130] a Solo under pi's default passes no model: what pi lists as default is only what the check expects
  const piDefaultWant = async (pane: string): Promise<LaunchWant[]> => {
    let ref: string | undefined;
    try {
      ref = await withTimeout(Promise.resolve(teamSvc?.piDefault?.()), SOLO_MODEL_MS);
    } catch {
      ref = undefined;
    }
    return ref !== undefined && (await listed(ref)) ? [{ key: "solo", want: ref, pane }] : [];
  };

  const waitDone = (name: string): Promise<void> =>
    new Promise((resolve, reject) => {
      let listOk = false;
      let treeOk = false;
      let over = false;
      let offList: () => void = () => {};
      let offTree: () => void = () => {};
      let timer: unknown;
      const finish = (fn: () => void) => {
        if (over) return;
        over = true;
        offList();
        offTree();
        clearTimer(timer);
        fn();
      };
      offList = hub.onList((list) => {
        if (list.some((s) => s.name === name && s.state === "running")) {
          listOk = true;
          if (treeOk) finish(resolve);
        }
      });
      offTree = hub.onTree(name, (t) => {
        if (t && !("disconnected" in t)) {
          treeOk = true;
          if (listOk) finish(resolve);
        }
      });
      timer = setTimer(() => finish(() => reject(new Error("timeout"))), DONE_WAIT_MS);
      // the hub may already hold the state (identical pushes are deduped): seed now
      if (hub.sessions().some((s) => s.name === name && s.state === "running")) listOk = true;
      if (hub.tree(name)) treeOk = true;
      if (listOk && treeOk) finish(resolve);
      hub.refresh();
    });

  const spawnOpts = (name: string, unit: string) => ({
    systemdRunBin: cfg.systemdRunBin,
    herdrBin: cfg.herdrBin,
    name,
    unit,
    path: cfg.sessionPath,
    env, // raw: spawnServer applies the childEnv allowlist itself
  });

  // cleanup of a failed new: we own the unit and the session dir was fresh, so stop
  // the unit, then delete the session only if the server actually created its dir
  const cleanupNew = async (name: string, unit: string, dir: string): Promise<"ok" | "failed"> => {
    try {
      await withTimeout(cli.stopUnit(cfg.systemctlBin, unit), STOP_UNIT_MS);
    } catch {
      return "failed";
    }
    try {
      await fs.lstat(dir);
    } catch (err) {
      // only ENOENT means absent: anything else is unknown, so never delete blind
      return (err as { code?: string })?.code === "ENOENT" ? "ok" : "failed";
    }
    try {
      await cli.deleteSession(cfg.herdrBin, name);
      return "ok";
    } catch {
      return "failed";
    }
  };

  // [lc94-p13] one chosen extra: resolve template metadata + text on the server, then the same member.add
  const extraCode = (c: string): TeamExtraCode => c === "off" || c === "gone" || c === "changed" ? c : "failed";
  const runExtra = async (
    session: string, id: string, op: string, h: OpHandles,
    extra: { signal: AbortSignal; onRun: (abort: () => Promise<void>) => void; model?: string },
  ): Promise<MemberResultBody> => {
    const members = deps.members, templates = deps.templates;
    if (members === undefined || templates === undefined) return { op, ok: false, code: "failed" };
    if (extra.signal.aborted || h.aborted()) return { op, ok: false, code: "failed" };
    const st = await templates.state().catch(() => undefined);
    if (st === undefined || extra.signal.aborted || h.aborted()) return { op, ok: false, code: "failed" };
    const personal = st.personal.find((x) => x.id === id);
    const builtin = personal === undefined ? st.builtins.find((x) => x.id === id) : undefined;
    const meta = personal ?? builtin;
    if (meta === undefined) return { op, ok: false, code: "gone" };
    const tx = await templates.text(id).catch(() => undefined);
    if (tx === undefined || !tx.ok) return { op, ok: false, code: tx !== undefined && !tx.ok ? extraCode(tx.code) : "failed" };
    if (extra.signal.aborted || h.aborted()) return { op, ok: false, code: "failed" };
    const tree = hub.tree(session);
    if (tree === undefined) return { op, ok: false, code: "failed" };
    const instance = hub.instanceOf?.(session) ?? tree.instance;
    const thinking = "thinking" in meta && meta.thinking !== undefined ? meta.thinking : "medium";
    const form = {
      name: meta.name, avatar: meta.avatar, role: meta.role,
      ...(meta.description !== undefined ? { description: meta.description } : {}),
      model: extra.model ?? ("model" in meta && typeof meta.model === "string" ? meta.model : ""),
      text: tx.text, template: id, access: meta.access, thinking,
    };
    // [lc94-r11fix F5] cap the Add script deadline by the op's remaining ceiling and hand its abort to the marker
    // [lc94-r12fix R2] leave room for the kill delay, the 20 s confirm and the undo within the ceiling
    const deadlineMs = Math.max(0, Math.min(MEMBER_ADD_DEADLINE_MS, h.endsAt() - now() - TEAM_POST_RUN_MS - 20_000));
    return await members.add({ session, instance, op, form, internal: true, signal: extra.signal, deadlineMs, onRun: extra.onRun });
  };

  return {
    async newSession(req, onProgress, fp) {
      // a fixed-token refusal: the code reaches the ws layer, the why reaches the client (B5)
      const refuse = (code: ErrorCode, why: TeamWhy | ContainerWhy, container?: true): never => { throw Object.assign(new Error(code), { why, ...(container !== undefined ? { container } : {}) }); }; // [lc35] the container refusals share the fixed-token why channel
      try {
        checkName(req.name);
        if (!isCwd(req.cwd)) throw new Error("bad_request"); // shared validator (final wave dedup)
        // [lc90-t2] a solo model is trusted again here: shape only, never with a team or container
        if (req.model !== undefined) {
          if (req.team !== undefined || req.container === true) refuse("bad_request", "model", req.container === true ? true : undefined);
          if (typeof req.model !== "string" || !TEAM_MODEL_RE.test(req.model)) refuse("bad_request", "model");
        }
      } catch (err) {
        refusalAudit("session_new", req.name, codeOf(err), fp);
        throw err;
      }
      const teamSvcRef = teamSvc;
      return track(runLocked("session_new", req.name, fp, onProgress, async (h) => {
      const guard = () => { if (h.aborted()) throw new Error("timeout"); }; // the ceiling fired: stop
        // every check is repeated inside the mutex: another request may have raced us
        const list = await cli.listSessions(cfg.herdrBin);
        guard();
        if (list.some((s) => s.name === req.name)) throw new Error("exists");
        if (list.filter((s) => s.running).length >= MAX_RUNNING || list.length >= MAX_TOTAL) throw new Error("limit");
        // [T7-fix M1] a container session is NOT in the host list and has NO dir under the
        // real root (A2): the list/dir checks below cannot see it - the mode file is the
        // only witness, and it is checked for BOTH a host and a container new. A podman
        // entry means a container session owns the name (running or stopped): exists.
        // [T7-fix2 m3] a refused (corrupt/unreadable) file fails closed for NEW too - and
        // VISIBLY: the audit row + why 'mode' + the container discriminator (T19 shows it).
        const m = containers?.mode(req.name);
        if (m === "podman") throw new Error("exists");
        if (m === "refused") {
          audit.log("session_new_refused", { name: req.name, reason: "mode" }, fp);
          refuse("failed", "mode", true);
        }
        const dir = sessionDir(req.name);
        if (!isAbsolute(dir)) throw new Error("failed"); // neither XDG_CONFIG_HOME nor HOME: fail closed
        try {
          await fs.lstat(dir);
          throw new Error("exists"); // a dir for that name exists: the name is taken
        } catch (err) {
          if ((err as Error).message === "exists") throw err;
          if ((err as { code?: string })?.code !== "ENOENT") throw new Error("failed"); // not "absent": fail closed
        }
        const resolved = await fs.realpath(req.cwd).catch(() => { throw new Error("bad_request"); });
        guard();
        if (resolved !== req.cwd && resolved + "/" !== req.cwd) {
          // a symlink: the user confirms by resending the resolved path
          h.finish({ step: "failed", code: "bad_request", path: resolved });
          throw new Error("bad_request");
        }
        const st = await fs.stat(resolved).catch(() => { throw new Error("bad_request"); });
        if (!st.isDirectory()) throw new Error("bad_request");
        await fs.access(resolved, X_OK).catch(() => { throw new Error("bad_request"); });
        guard();

        // [lc35] the container refusals BEFORE anything spawns: off. The mode/refused
        // verdicts live in the start path too (a new session may hit a RECYCLED name
        // with a stale/corrupt entry).
        // [lc40] T6, decision 2] a HOST new (solo or team) on a directory that overlaps
        // (either direction, path boundary) a container session's dir refuses with the
        // bare code + the audit reason: the host code (team pre-flight lstat/git, the
        // host script, host pi) must never run on a tree a container controls.
        if (req.container === true) {
          if (containers === undefined) refuse("bad_request", "off", true);
        } else if (containers?.overlapsDir?.(resolved) === true) {
          audit.log("session_new_refused", { name: req.name, reason: "overlap" }, fp);
          throw new Error("bad_request");
        }
        // [lc102] the folder may still hold the team of a session that is gone (`list` is this op's fresh one)
        if (req.container !== true) {
          deps.leftovers?.setAside(resolved, (s) => {
            try {
              if (list.some((x) => x.name === s)) return false;
              // containers switched off: their sessions are still recorded, and still exist
              return containers !== undefined ? !containers.list().some((x) => x.name === s) : !deps.leftovers!.recordedContainer(s);
            } catch {
              return false;
            }
          });
        }

        // --- the team pre-flight (start team spec): every foreseeable refusal happens HERE,
        // BEFORE the server exists, so a refusal leaves no unit, no session, no budget spent.
        // (Arms only the 250 ms guard: nothing was started.)
        // [lc40] T6] a CONTAINER team runs the PURE name/path rules only (teamNamePathWhy):
        // the host lstat/git half of teamPreflight must NEVER touch the project dir - the
        // .herdr-team/git questions become in-container script failures after the session
        // exists (spec 4.1, Review Focus 1: a throwing lstat/git seam proves the skip)
        let teamReq: TeamRequest | undefined;
        let teamLead: string | undefined; // [lc51 t4b] the lead model resolved ONCE by prepare
        let roleRefs: Record<string, string> | undefined; // [lc130] what each role starts with
        let leadPane: string | undefined; // [lc90-t13] the lead's root pane, for the host team `up` child
        if (req.team !== undefined) {
          teamReq = req.team;
          if (teamSvcRef === undefined || !teamSvcRef.enabled()) refuse("bad_request", "off");
          const extras = teamReq.extras ?? [];
          // [lc94-p20] extraModel: allowed only with extras and only in TEAM_MODEL_RE shape (direct callers too)
          let extraModel: string | undefined;
          if (teamReq.extraModel !== undefined) {
            extraModel = validTeamExtraModel(teamReq.extraModel, extras);
            if (extraModel === undefined) refuse("bad_request", "model");
          }
          let extraModels: Record<string, string> | undefined;
          if (teamReq.extraModels !== undefined) {
            extraModels = validTeamExtraModels(teamReq.extraModels, extras);
            if (extraModels === undefined) refuse("bad_request", "model");
          }
          let roles = teamReq.roles;
          // [lc130] once a default is chosen the server fills no gap: every slot carries its model, and it is listed
          const strict = (deps.modelDefault?.().mode ?? "unset") !== "unset";
          if (strict) {
            if (req.container === true) refuse("bad_request", "model", true);
            const chosen = teamReq.models ?? {};
            const extraRefs = extras.map((id) => extraModels?.[id] ?? extraModel);
            if (!["lead", ...roles].every((k) => Object.hasOwn(chosen, k)) || extraRefs.includes(undefined)) refuse("bad_request", "model");
            for (const ref of new Set(extraRefs as string[])) if (!(await listed(ref))) refuse("bad_request", "model");
            guard();
          }
          if (roles.length > 0) {
            const prep = await teamSvcRef!.prepare(roles, teamReq.models, strict);
            guard();
            if (!prep.ok) refuse("bad_request", prep.why);
            roles = (prep as { roles: string[] }).roles;
            teamLead = (prep as { lead?: string }).lead;
            roleRefs = (prep as { refs?: Record<string, string> }).refs;
            const models = (prep as { models?: Record<string, string> }).models;
            // canonicalised: what the confirm screen showed (roles + the surviving model deviations)
            teamReq = { roles, ...(models !== undefined ? { models } : {}), ...(extras.length > 0 ? { extras } : {}), ...(extraModel !== undefined ? { extraModel } : {}), ...(extraModels !== undefined ? { extraModels } : {}) };
            // [lc51 t4b] a CONTAINER team runs the presets' defaults only: the check reads the
            // canonical deviations (defaults already stripped), still BEFORE take/begin
            if (req.container === true && teamReq.models !== undefined && Object.keys(teamReq.models).length > 0) refuse("bad_request", "model", true);
          } else if (extras.length > 0) {
            if (deps.members === undefined || deps.templates === undefined) refuse("bad_request", "off");
            // [lc130] specialists only: the lead's model is the one override there is; never drop another silently
            const models = teamReq.models;
            if (models !== undefined && Object.keys(models).some((k) => k !== "lead")) refuse("bad_request", "model");
            teamLead = models?.lead;
            if (teamLead !== undefined && !(await listed(teamLead))) refuse("bad_request", "model");
            guard();
            teamReq = { roles: [], ...(models !== undefined ? { models } : {}), ...(extras.length > 0 ? { extras } : {}), ...(extraModel !== undefined ? { extraModel } : {}), ...(extraModels !== undefined ? { extraModels } : {}) };
          } else {
            // unreachable through the parser (an empty team is refused); fail closed
            refuse("bad_request", "roles");
          }
          const why = req.container === true
            ? teamNamePathWhy(req.name, resolved)
            : await teamPreflight({ name: req.name, dir: resolved, uid: process.getuid?.() ?? 0, env: teamEnv(env, cfg) });
          guard();
          if (why !== undefined) refuse("bad_request", why);
          const cap = cfg.teamAgentCap; // the config key (0 = the resource guard is off)
          if (cap > 0 && agentsRunningWith(hub.sessions(), containers) + roles.length + extras.length + 1 > cap) refuse("limit", "cap");
        }

        // a solo model gets the team start's list check: pi would fuzzy-match an unknown id to
        // another model and start that one without a word
        if (req.model !== undefined) {
          const ok = await listed(req.model);
          guard();
          if (!ok) refuse("bad_request", "model");
        }

        // the ownership proof needs unified cgroup v2: without it nothing may spawn
        if (!cgroupV2()) throw new Error("failed");
        // [lc102] nor may the new session be given the briefs still queued for an old one: a host log that
        // cannot be retired stops the create here, before anything is taken or started
        if (req.container !== true && deps.leftovers?.retireQueue(req.name) === false) {
          audit.log("queue_leftover", { name: req.name }, fp);
          throw new Error("failed");
        }
        // the rate is taken LAST (after every other gate, still before anything spawns):
        // a refused name/path/cap/prepare consumes no budget (review cleanup).
        // [lc40] T5-FIX m4/T6] the take answers a TOKEN; a BEGIN refusal refunds exactly
        // THAT token once (never a later failure)
        let teamTaken: TakeToken | undefined;
        if (teamReq !== undefined) {
          if (teamSvcRef === undefined) refuse("bad_request", "off");
          teamTaken = teamSvcRef!.take(fp);
          if (teamTaken === undefined) refuse("limit", "rate");
        }
        h.step("server");
        h.emit({ step: "server" });
        const unit = cli.unitNameFor(req.name, rand);
        h.unit(unit);
        // [T7-fix m2] begin runs BEFORE h.armed(): a begin refusal (cap/root/mode/net)
        // spends no cooldown, arms no short guard penalty and stops no unit - nothing was started.
        // [lc35] begin (mode entry + session dir + net unit) still runs BEFORE spawnServer.
        let c: ContainerStart | undefined;
        if (req.container === true) {
          try {
            // [lc40] T6] a team begin carries the AGENT count (lead + workers); the capability
            // gate has already run inside begin (T5) - every refusal lands before any state
            c = await containers!.begin({ kind: "new", name: req.name, unit, cwd: resolved, fp, ...(teamReq !== undefined ? { team: teamReq.roles.length + 1 } : {}) });
          } catch (err) {
            // [lc40] T6, Review Focus 4] the budget slot is refunded ONLY here: a begin
            // refusal happened before anything spawned - never in the later failed()/rollback
            if (teamTaken !== undefined) teamSvcRef?.refund(teamTaken);
            throw Object.assign(err as Error, { container: true }); // [T7-fix m1] the discriminator rides the why channel
          }
        }
        // [lc94-r5fixb] S-P1-2: a NEW session of this name never inherits a stale teams/<name>/ record
        deps.memberWiring?.sessionCreating?.(req.name);
        // [lc102] a container session is never delivered to from the queue: retire late, never refuse
        if (req.container === true && deps.leftovers?.retireQueue(req.name) === false) audit.log("queue_leftover", { name: req.name }, fp);
        h.armed(); // from here on the op started something: the cooldown applies
        try {
          await cli.spawnServer(c !== undefined ? { ...spawnOpts(req.name, unit), container: c.spec, containerDataDir: c.dataDir } : spawnOpts(req.name, unit));
          // [A1-confirmed] the NET unit starts AFTER the container unit exists (BindsTo
          // needs it): a failure throws why:'net' and this catch stops the running
          // container + rolls everything back - no container unit, no net unit, no dir
          if (c !== undefined) await c.afterSpawn();
        } catch (err) {
          await stopUnitQuiet(unit); // always: a queued start job is cancelled by stop
          if (c !== undefined) await c.failed().catch(() => {}); // the best-effort rollback AFTER the unit stop
          throw err;
        }
        let agentOk = false; // once the agent step resolved, there is NEVER a cleanup
        try {
          guard();
          // the unit must come up, the server must LISTEN before the workspace step
          // (Type=simple lies about readiness), and the socket must be PROVEN ours
          const pid0 = await pollUnitPid(unit); // handles its own exists + stop of our dead unit
          guard();
          // [lc35] a container session: confirmOurs uses the runtime's socket + owns
          await confirmOurs(unit, req.name, pid0, c);
          guard();
          const reach = c !== undefined ? await c.reach() : undefined;
          guard();
          h.step("workspace");
          h.emit({ step: "workspace", path: resolved });
          const ws = await withTimeout(cli.workspaceCreate(cfg.herdrBin, req.name, resolved, req.name, reach), WORKSPACE_MS);
          guard();
          if (!isPaneId(ws.rootPane)) throw new Error("failed");
          leadPane = ws.rootPane;
          h.step("agent");
          h.emit({ step: "agent" });
          try {
            // [lc51 t4b] the lead's model was resolved ONCE by prepare (the request's override
            // else the catalogue default); [lc90-t2] a solo start passes its chosen model
            // [lc90-t13] a team lead's herdr agent is named `lead` (recognised by teamnames/queue)
            const hasTableRoles = teamReq !== undefined && teamReq.roles.length > 0;
            const modelArg = teamReq !== undefined ? teamLead : req.model;
            await withTimeout(cli.agentStart(cfg.herdrBin, req.name, ws.rootPane, hasTableRoles ? "lead" : "pi", AGENT_MS, hasTableRoles ? `${req.name}.lead` : undefined, reach, modelArg), AGENT_MS);
          } catch (err) {
            throw codeOf(err) === "timeout" ? err : new Error("agent_unavailable");
          }
          agentOk = true;
          // no guard here: the ceiling may have fired mid-agent; the session is fully
          // created with pi running, and it must survive even a failed: timeout request
        } catch (err0) {
          let err = err0 as Error;
          // [T7-fix m1a] for a container, pollUnitPid's 'exists' means OUR unit died
          // quickly - confirmOurs never says exists for containers - so it is a failed
          // start that must roll back, never 'someone else's win'
          if (codeOf(err) === "exists" && c !== undefined) err = new Error("failed");
          if (codeOf(err) === "exists") throw err; // someone else's win: nothing of theirs touched
          if (h.aborted() && !agentOk) {
            // after an abort only OUR unit may be stopped, never a session delete
            await stopUnitQuiet(unit);
            if (c !== undefined) await c.failed().catch(() => {}); // [T7-fix m1b] the abort leaks no entry, dir or net unit
            audit.log("session_new_cleanup", { name: req.name, unit, cleanup: "aborted" }, fp);
            throw err;
          }
          if (agentOk) throw err; // the healthy session stays, whatever happens now
          // [T7-fix2 m1] the container's UNIT stops BEFORE the runtime rollback: failed()
          // removes the dir/reach/net unit, and a still-RUNNING container would rewrite
          // through them (subuid files fail to remove, the container still writes). The
          // host path is untouched: cleanupNew stops the unit as it always did.
          if (c !== undefined) {
            await stopUnitQuiet(unit);
            await c.failed().catch(() => {}); // the runtime rollback, THEN the dir cleanup
          }
          const outcome = await cleanupNew(req.name, unit, dir);
          audit.log("session_new_cleanup", { name: req.name, unit, cleanup: outcome }, fp);
          throw err;
        }
        h.step("done");
        await waitDone(req.name); // timeout only fails the request; the healthy session stays
        if (teamReq === undefined && leadPane !== undefined && req.container !== true) {
          if (req.model !== undefined) return { models: await checkLaunch(req.name, () => [{ key: "solo", want: req.model!, pane: leadPane! }], h) };
          if (deps.modelDefault?.().mode === "pi") return { models: await checkLaunch(req.name, () => piDefaultWant(leadPane!), h) };
        }
        // --- the team step (start team spec): only when a team was asked for and waitDone
        // resolved. OUTSIDE the agentOk try: the session and its lead are healthy by now,
        // and NO cleanup path is reachable from here, whatever the script does.
        if (teamReq !== undefined && teamSvc !== undefined) {
          // [lc94-r5fixb] R7: the wiring skips this session until the web team step finished
          if (req.container !== true) deps.memberWiring?.teamStarting?.(req.name);
          const roles = teamReq.roles;
          const extras = teamReq.extras ?? [];
          const workers = roles.length;
          const result: TeamResult = roles.length > 0 ? { started: 0, failed: [...roles], reason: "script_failed" } : { started: 0, failed: [] };
          let teamCancelled = false; // [lc94-r11fix P1] survives the up block so extras see Stop/logout/close
          const tallyResult = async (r: { aborted: boolean; timedOut: boolean; code: number | null }): Promise<void> => {
            if (r.code === 0) {
              result.started = workers;
              result.failed = [];
              delete result.reason; // everything started: no reason
              return;
            }
            result.reason = r.aborted ? "stopped" : r.timedOut ? "timeout" : "script_failed";
            hub.refresh(); // the tree re-read shows which workers really exist
            if (result.reason !== "stopped") await new Promise<void>((res) => setTimer(res, TEAM_GRACE_MS)); // stopped: no grace, the child just died
            const tree = hub.tree(req.name);
            const present = new Set<string>();
            if (tree !== undefined) {
              for (const p of Object.values(tree.panes)) if (p.agentName !== undefined) present.add(p.agentName);
            }
            result.failed = roles.filter((k) => !present.has(k));
            result.started = workers - result.failed.length;
          };
          if (roles.length > 0) try {
            guard();
            { // (F1) no pre-check: start() refuses below TEAM_MIN_MS itself, with a distinct marker
              h.step("team");
              h.emit({ step: "team" });
              // (m2) register a PENDING abort BEFORE start(): the catalogue/trust phase can take
              // seconds, and Stop/logout-all must reach it. The pending abort resolves only after
              // start() returned AND the Run's abort settled (m-c): cli.stopSession waits behind it.
              let pendingAbort: (() => void) | undefined;
              let startDone: (() => void) | undefined;
              const started = new Promise<void>((res) => { startDone = res; });
              let theRun: Awaited<ReturnType<TeamService["start"]>> extends infer R ? (R extends { late: true } ? never : R) | undefined : undefined; // a real Run only (the late marker aborts nothing)
              let abortOnce: Promise<void> | undefined;
              // ONE entry for the whole team step (pending phase + run phase): Stop/logout-all
              // reach it whether start() is mid-flight or the child is already running. The
              // promise resolves only after the Run's abort SETTLED (m-c): cli.stopSession
              // waits behind it, and MEMOIZED abortOnce keeps two overlapping Stops to one kill.
              const abortNow = (): Promise<void> => {
                if (theRun !== undefined && abortOnce === undefined) abortOnce = theRun.abort().catch(() => {});
                return abortOnce ?? Promise.resolve();
              };
              teamAbort.set(req.name, async () => {
                teamCancelled = true;
                pendingAbort?.();
                await started; // (m-c) never before start() returned
                await abortNow(); // (m-c) and never before the spawned run is gone
              });
              let run: Awaited<ReturnType<TeamService["start"]>> | undefined;
              try {
                // [lc40] T6] a CONTAINER session hands the run to the exec runner (spec 4.1:
                // a missing execTeam = the runner answering undefined = script_failed; the
                // late marker and the prep are TeamService's own, unchanged)
                run = await teamSvc.start({ name: req.name, dir: resolved, roles, endsAt: h.endsAt() - extras.length * TEAM_EXTRA_STEP_MS, ...(teamReq.models !== undefined ? { models: teamReq.models } : {}), ...(req.container !== true && leadPane !== undefined ? { leadPane } : {}), ...(req.container === true ? { runner: (o) => containers?.execTeam !== undefined ? containers.execTeam(req.name, o) : Promise.resolve(undefined) } : {}) });
              } finally {
                theRun = run !== undefined && "late" in run ? undefined : run; // (only a real Run is abortable)
                teamAbort.delete(req.name); // (the pending entry hands over to the run entry below)
                startDone!();
              }
              if (run === undefined) {
                result.reason = "script_failed"; // start refused (a trust failure): nothing ran
              } else if ("late" in run) {
                result.reason = "timeout"; // F1: 'too late after prep' is the ONLY late timeout
              } else {
                // the run phase re-registers ONLY when not cancelled (m-d): after a cancelled
                // start the abort already ran through the pending entry; a later Stop must not
                // take the bypass again
                if (!teamCancelled) teamAbort.set(req.name, async () => { teamCancelled = true; await abortNow(); });
                pendingAbort = () => { void abortNow(); };
                try {
                  const r = await run.result;
                  await tallyResult(r);
                } finally {
                  teamAbort.delete(req.name);
                  pendingAbort = undefined;
                }
              }
            }
          } catch {
            result.reason = "script_failed"; // the step NEVER throws: the op still ends done
          }
          // [lc94-p13] extras: Add one after the other; a failed extra does not undo the team
          if (extras.length > 0) {
            const extraOut: TeamExtraResult[] = [];
            let extraStopped = teamCancelled || closedForOps; // [lc94-r11fix P1] stopped during up / closing
            let extraCtl: AbortController | undefined;
            let extraInFlight: Promise<MemberResultBody> | undefined;
            let extraAbortScript: (() => Promise<void>) | undefined;
            // [lc94-r11fix F5] abort the running Add script and await the Add, as the table team step awaits its Run abort
            const extraMarker = async (): Promise<void> => {
              extraStopped = true;
              teamCancelled = true; // no launch check after a Stop
              extraCtl?.abort();
              const abortScript = extraAbortScript;
              if (abortScript !== undefined) { try { await abortScript(); } catch { /* best effort */ } }
              const inflight = extraInFlight;
              if (inflight !== undefined) {
                // [lc94-r12fix R3] bound the wait: a left joining entry is settled by settleJoining
                try { await withTimeout(inflight.catch(() => {}), TEAM_GRACE_MS); } catch { /* best effort */ }
              }
            };
            teamAbort.set(req.name, extraMarker); // Stop bypasses the busy mutex while an extra runs
            try {
              for (const id of extras) {
                h.emit({ step: "extra", extra: { id, phase: "start" } });
                if (extraStopped || h.aborted() || closedForOps || h.endsAt() - now() < TEAM_EXTRA_STEP_MS) {
                  extraOut.push({ id, ok: false, code: "failed" });
                  h.emit({ step: "extra", extra: { id, phase: "failed", code: "failed" } });
                  continue;
                }
                const op = randomBytes(8).toString("hex");
                const ctl = new AbortController();
                extraCtl = ctl;
                extraAbortScript = undefined;
                let rr: MemberResultBody;
                const want = teamReq.extraModels?.[id] ?? teamReq.extraModel;
                const p = runExtra(req.name, id, op, h, { signal: ctl.signal, onRun: (abort) => { extraAbortScript = abort; }, ...(want !== undefined ? { model: want } : {}) });
                extraInFlight = p;
                try {
                  rr = await p;
                } catch {
                  rr = { op, ok: false, code: "failed" };
                } finally {
                  extraInFlight = undefined;
                  extraAbortScript = undefined;
                  if (extraCtl === ctl) extraCtl = undefined;
                }
                if (rr.ok && !extraStopped) {
                  const e: TeamExtraResult = { id, ok: true, ...(rr.key !== undefined ? { key: rr.key } : {}), ...(rr.confirmed !== undefined ? { confirmed: rr.confirmed } : {}) };
                  extraOut.push(e);
                  h.emit({ step: "extra", extra: { id, phase: "done", ...(rr.key !== undefined ? { key: rr.key } : {}) } });
                } else {
                  const code: TeamExtraCode = rr.ok ? "failed" : (rr.code ?? "failed");
                  extraOut.push({ id, ok: false, code });
                  h.emit({ step: "extra", extra: { id, phase: "failed", code } });
                }
              }
            } finally {
              if (teamAbort.get(req.name) === extraMarker) teamAbort.delete(req.name);
            }
            result.extras = extraOut;
          }
          // the audit line: fixed fields only, never a path or an argument line
          // [lc40] T6] container: 1 ONLY for a container session (the host line is byte for byte)
          audit.log("team_start", {
            name: req.name, workers, started: result.started, failed: result.failed.length,
            reason: result.reason ?? "none", roles: roles.join(","),
            // [lc51 t4b] the surviving deviations, ids only: the CANONICAL roles order, lead last, at most 17 (16 roles + lead)
            ...(teamReq.models !== undefined ? { models: [...teamReq.roles.filter((k) => Object.hasOwn(teamReq.models!, k)).map((k) => `${k}=${teamReq.models![k]}`), ...(["lead"].filter((k) => Object.hasOwn(teamReq.models!, k)).map((k) => `lead=${(teamReq.models as Record<string, string>).lead}`))].join(",") } : {}),
            ...(req.container === true ? { container: 1 } : {}),
          }, fp);
          if (req.container !== true) deps.memberWiring?.teamStarted(req.name); // [lc94-p4b] seed after the team start finished
          // [lc130] the launch check: the lead, the roles that came up and the added specialists (the container
          // runtime installs no model report, so there is nothing to wait for there)
          if (req.container !== true && !teamCancelled && !closedForOps) {
            const wants: LaunchWant[] = [];
            if (teamLead !== undefined && leadPane !== undefined) wants.push({ key: "lead", want: teamLead, pane: leadPane });
            for (const k of roles) if (roleRefs?.[k] !== undefined && !result.failed.includes(k)) wants.push({ key: k, want: roleRefs[k]!, agent: k });
            for (const x of result.extras ?? []) {
              const want = teamReq.extraModels?.[x.id] ?? teamReq.extraModel;
              // rows are named by template id, as the page knows them; a template id that is also a picked role
              // keeps its member key, or the two rows would share one and the client would drop the result
              if (x.ok && x.key !== undefined && want !== undefined) wants.push({ key: wants.some((w) => w.key === x.id) ? x.key : x.id, want, agent: x.key });
            }
            if (wants.length > 0) {
              const models = await checkLaunch(req.name, () => wants, h);
              if (models !== undefined) result.models = models;
            }
          }
          return { team: result };
        }
        return undefined;
      }, req.team !== undefined ? teamCeiling((req.team.extras ?? []).length) : CEILING_MS));
    },

    async startSession(name, onProgress, fp) {
      try {
        checkName(name);
      } catch (err) {
        refusalAudit("session_start", name, codeOf(err), fp);
        throw err;
      }
      return track(runLocked("session_start", name, fp, onProgress, async (h) => {
        const guard = () => { if (h.aborted()) throw new Error("timeout"); };
        // [T7-fix M1b] the mode verdict FIRST: a 'refused' (corrupt/unreadable) file fails
        // closed and is audited before ANY list work; a 'podman' name never falls into
        // the host branch. [lc35] 'podman' goes through the runtime; 'host' is today's code.
        const mode = containers?.mode(name) ?? "host";
        if (mode === "refused") {
          audit.log("session_start_refused", { name, reason: "mode" }, fp);
          throw new Error("failed");
        }
        const hostList = await cli.listSessions(cfg.herdrBin);
        guard();
        // [T7-fix M1b] the MERGED lookup: a container session is NOT in the host list
        // (A2) - without the merge a podman start would answer not_found in production.
        // [T7-fix2 nit] the runtime's list goes FIRST: a container entry wins the lookup.
        // The LIMITS stay host-only (the container cap lives in begin).
        const list = mode === "podman" && containers !== undefined ? [...containers.list(), ...hostList] : hostList;
        const entry = list.find((s) => s.name === name);
        if (!entry) throw new Error("not_found");
        if (entry.running) throw new Error("exists");
        if (hostList.filter((s) => s.running).length >= MAX_RUNNING) throw new Error("limit");
        if (!cgroupV2()) throw new Error("failed");
        h.step("server");
        h.emit({ step: "server" });
        const unit = cli.unitNameFor(name, rand);
        h.unit(unit);
        h.armed();
        let spawned = false;
        let c: ContainerStart | undefined;
        try {
          if (mode === "podman" && containers !== undefined) {
            try {
              c = await containers.begin({ kind: "start", name, unit, fp });
            } catch (err) {
              throw Object.assign(err as Error, { container: true }); // [T7-fix2 m4] the discriminator rides the why channel
            }
          }
          await cli.spawnServer(c !== undefined ? { ...spawnOpts(name, unit), container: c.spec, containerDataDir: c.dataDir } : spawnOpts(name, unit));
          if (c !== undefined) await c.afterSpawn(); // [A1-confirmed] BindsTo needs the container unit up
          spawned = true;
          guard();
          const pid0 = await pollUnitPid(unit);
          guard();
          await confirmOurs(unit, name, pid0, c);
          guard();
        } catch (err0) {
          // [T7-fix2 m4] for a container, pollUnitPid's 'exists' means OUR unit died
          // quickly (confirmOurs never says exists for containers): a failed start that
          // must roll back, exactly like the new path - never 'someone else's win'
          let err = err0 as Error;
          if (codeOf(err) === "exists" && c !== undefined) err = new Error("failed");
          // a spawn failure may still have queued the job: a live unit of ours is stopped;
          // the session dir existed before, so it is never deleted either way
          if (codeOf(err) !== "exists") await stopUnitQuiet(unit);
          if (c !== undefined) await c.failed().catch(() => {}); // net unit + reach; the runtime keeps a 'start' entry
          throw err;
        }
        h.step("done");
        await waitDone(name); // herdr restores the saved layout; no pi is started
      }));
    },

    async deleteSession(name, typedName, fp) {
      try {
        checkName(name);
        if (typedName !== name) throw new Error("forbidden");
      } catch (err) {
        refusalAudit("session_delete", name, codeOf(err), fp);
        throw err;
      }
      return track(runLocked("session_delete", name, fp, () => Promise.resolve(), async () => {
        // [T7-fix M1c] the mode decides the delete: a podman name is removed by the RUNTIME
        // (no-follow dir removal + agent home + env file, the mode entry LAST) - never
        // cli.deleteSession, which would run against the real root. The lookup merges the
        // runtime's list (a container session is not in the host list, A2).
        const mode = containers?.mode(name) ?? "host";
        const hostList = await cli.listSessions(cfg.herdrBin); // the fresh list is the truth
        const list = mode === "podman" && containers !== undefined ? [...containers.list(), ...hostList] : hostList; // the runtime's list FIRST
        const entry = list.find((s) => s.name === name);
        if (!entry) throw new Error("not_found");
        if (entry.running) throw new Error("forbidden"); // stop first: never delete a running session
        if (entry.default) throw new Error("forbidden"); // herdr's default flag, never the literal name
        // [lc102] the project folder is read BEFORE the records that name it are removed
        const project = mode === "podman" ? containers?.projectDir?.(name) : deps.leftovers?.folderOf(name);
        if (mode === "podman" && containers !== undefined) {
          await containers.remove(name); // the dirs first, the mode entry LAST (remove's contract)
        } else {
          await cli.deleteSession(cfg.herdrBin, name);
          if (mode === "host") deps.memberWiring?.sessionDeleted(name); // [lc94-p4b] the host record goes too; a container session's nothing
          if (containers !== undefined) await containers.forget(name).catch(() => {}); // a stale entry of a host name, LAST
        }
        // never in a folder a container session uses (its own entry is gone by now), nor when that is unknown
        if (project !== undefined && mode !== "refused" && containers?.overlapsDir?.(project) !== true) deps.leftovers?.setAside(project, (s) => s === name);
        hub.refresh(); // the list must show the deletion at once
      }));
    },

    async stopSession(name, typedName, fp) {
      // refusals AND failures are audited once, by the ws layer (session_stop_failed);
      // this module's fp only feeds the caller through
      if (closedForOps) throw new Error("busy"); // shutdown: nothing new may start
      checkName(name);
      if (typedName !== name) throw new Error("forbidden");
      // the team-start bypass (B5c): a Stop during a running team op ABORTS the script and
      // then stops the session. EVERY other refusal is evaluated BEFORE the abort (a refused
      // Stop must never kill a team); the kill switch itself skips the cooldown (M2).
      if (stopInFlight.has(name)) throw new Error("busy"); // a stop for this name is already running
      let own = !inFlight.has(name);
      const abort = teamAbort.get(name);
      if (abort !== undefined) {
        // single-shot: the bypass fires once per team start; a later Stop (before the op
        // settles) falls through to the busy check below instead of a second cli.stopSession
        teamAbort.delete(name);
        await abort(); // bounded: the child is gone, the step has tallied
        // (m3) the abort may settle the team op and release its entry while we never took
        // one: the stop now OWNS the name, so its finally releases it (Start/Delete answer busy meanwhile)
        own = !inFlight.has(name);
      } else {
        if (!own) throw new Error("busy"); // no team registered: an in-flight op keeps the name busy
        if (!checks.has(name) && now() - lastOpAt < COOLDOWN_MS) throw new Error("limit"); // pinned: stop's cooldown answers limit
      }
      checks.get(name)?.(); // a refused Stop never gets here
      if (own) inFlight.add(name); // per-name lock: stop never waits for the global mutex
      stopInFlight.add(name);
      const op = (async () => {
        try {
          // [T7-fix m2] the mode decides the path: a podman session stops herdr through
          // the reach; stopped() (net unit, proxy dir, reach dir, guardStop) runs in a
          // finally so a failed herdr stop leaks nothing. A BROKEN reach (reachOf
          // undefined for a podman name) falls back to stopping the container UNIT
          // directly - never the host path, which would run against the real root.
          const m = containers?.mode(name);
          if (m === "podman") {
            const r = containers!.reachOf(name);
            try {
              if (r !== undefined) {
                await cli.stopSession(cfg.herdrBin, name, { root: r.root, dataDir: r.dataDir }).catch(async (err) => {
                  // [T7-fix2 m2] a FAILED herdr stop leaves the container running: stop
                  // its unit directly as the fallback, then let the error surface
                  await containers!.stopUnit(name).catch(() => {});
                  throw err;
                }); // through the reach
              } else {
                // [T7-fix M1e] the reach is gone: stop the container unit directly - the
                // runtime's fallback; never the host stop path (it would hit the real root)
                await containers!.stopUnit(name);
              }
            } finally {
              await containers!.stopped(name).catch(() => {}); // ALWAYS: no net-unit/reach leak
            }
          } else {
            await cli.stopSession(cfg.herdrBin, name); // the host path, byte for byte
          }
          hub.refresh(); // the list must show the stopped session at once
        } finally {
          stopInFlight.delete(name);
          if (own) inFlight.delete(name); // the bypass stop never releases the OP's entry
          lastOpAt = now();
        }
      })();
      return track(op);
    },

    async cancelTeams(): Promise<void> {
      await cancelTeamsInternal();
    },

    closing(): void {
      closedForOps = true;
      void cancelTeamsInternal(); // the kill switch fires BEFORE the drain begins
    },

    async withMutex<T>(name: string, fn: () => Promise<T>): Promise<T> {
      let token: { aborted: boolean };
      try { token = acquire(name); } catch (err) { throw err; }
      // [lc94-p5c P1-3] a member op holds no session start to abort, but Stop must still work:
      // register the same bypass so stopSession does not answer busy behind the mutex.
      const prevAbort = teamAbort.get(name);
      const marker = async (): Promise<void> => {};
      teamAbort.set(name, marker);
      const op = (async () => {
        try { return await fn(); } finally {
          if (teamAbort.get(name) === marker) {
            if (prevAbort !== undefined) teamAbort.set(name, prevAbort); else teamAbort.delete(name);
          }
          release(token, name);
        }
      })();
      return await track(op);
    },

    async waitIdle(timeoutMs: number): Promise<boolean> {
      if (runningOps.size === 0) return true;
      return Promise.race([
        (async () => {
          while (runningOps.size > 0) await Promise.all([...runningOps]);
          return true;
        })(),
        sleep(timeoutMs).then(() => false),
      ]);
    },
  };
}
