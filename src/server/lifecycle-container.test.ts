// [lc35] T7: the lifecycle container seam. Every seam row FAILS on the pre-T7 code
// (createLifecycle has no `containers` dep, newSession no `container` flag, the
// ContainerRuntime interface does not exist). They pin: begin BEFORE spawn, the runtime's
// owns is the one consulted, the reach rides workspace/agent/stop, failed() rolls back
// before the existing dir cleanup, and the host path with `containers: undefined` is
// unchanged (the GUARD row, against a committed argv snapshot recorded through
// fakesystemd + fakeherdr).
import { tmpDir } from "./testtmp.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createLifecycle, type SessionProgress } from "./lifecycle.ts";
import { createSessionLeftovers, type SessionLeftovers } from "./sessionleftovers.ts";
import type { ContainerRuntime, ContainerStart } from "./containerruntime.types.ts";
import type { ContainerSpec } from "./podmanargv.ts";
import type { CliSession } from "./herdr/cli.ts";
import type { SessionState, SessionSummary, SessionTree } from "../shared/protocol.ts";
import type { ContainerWhy } from "../shared/containers.ts";
import type { TeamService } from "./team.ts";
import type { Run, RunResult } from "./teamrun.ts";

const fakeHerdBin = fileURLToPath(new URL("./fakeherdr.mjs", import.meta.url));
const fakeSdSrc = fileURLToPath(new URL("./fakesystemd.mjs", import.meta.url));

const summary = (name: string, state: SessionState): SessionSummary => ({
  name, state, directory: "/d", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 },
});
const tree = (name: string): SessionTree => ({ name, instance: "boot-1", workspaces: [], panes: {} });
const cliSession = (name: string, running: boolean): CliSession => ({
  name, running, directory: "/d", socket: "/s", default: false,
});
const tick = () => new Promise((r) => setImmediate(r));
const until = async (cond: () => boolean, what = "condition") => {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (cond()) return;
    await tick();
  }
  throw new Error(`timeout waiting for ${what}`);
};

const makeTimers = () => {
  type H = { fn: () => void; ms: number; cleared: boolean; fired: boolean };
  const pending = new Set<H>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const h: H = { fn, ms, cleared: false, fired: false };
      pending.add(h);
      return h;
    },
    clearTimer: (h: unknown) => { (h as H).cleared = true; },
    fire: (ms: number) => {
      for (const h of [...pending]) if (h.ms === ms && !h.cleared && !h.fired) { h.fired = true; h.fn(); }
    },
  };
};

const makeHub = () => {
  let sess: SessionSummary[] = [];
  const listFns = new Set<(s: SessionSummary[]) => void>();
  const treeFns = new Map<string, Set<(t: SessionTree | { disconnected: true }) => void>>();
  let refreshes = 0;
  return {
    sessions: (): SessionSummary[] => sess,
    setSessions: (x: SessionSummary[]) => { sess = x; },
    tree: (): SessionTree | undefined => undefined,
    refresh: () => { refreshes++; },
    onList: (fn: (s: SessionSummary[]) => void) => { listFns.add(fn); return () => { listFns.delete(fn); }; },
    onTree: (name: string, fn: (t: SessionTree | { disconnected: true }) => void) => {
      let s = treeFns.get(name);
      if (!s) treeFns.set(name, (s = new Set()));
      s.add(fn);
      return () => { s!.delete(fn); };
    },
    emitList: (list: SessionSummary[]) => { for (const f of [...listFns]) f(list); },
    emitTree: (name: string, t: SessionTree) => { for (const f of [...(treeFns.get(name) ?? [])]) f(t); },
    listCount: () => listFns.size,
    refreshCount: () => refreshes,
  };
};

/** The recording fake runtime: every method logs into the SHARED calls array, so ordering
 * against the cli's own log ("begin" before "spawn:...") is one indexOf away. */
const makeRuntime = (o: {
  calls: string[];
  afterSpawnFail?: boolean; // [A1] afterSpawn throws why:'net' (the net-unit failure row)
  mode?: (name: string) => "host" | "podman" | "refused";
  teamSize?: (name: string) => number | undefined; // [lc40] T6] the entry's team value (the agent cap)
  overlapsDir?: (dir: string) => boolean; // [lc40] T6] the host-overlap defence
  execTeamResult?: "ok" | "fail" | "timeout" | "undefined" | "held"; // [lc40] T6] the scripted exec runner answer
  beginErr?: { code: string; why: ContainerWhy }; // when set, begin throws (the cap/root/mode refusals)
  noSocket?: boolean; // socket() resolves undefined FOREVER: the init never came up
  socketUndefinedTimes?: number; // [BUG #5] undefined for the first N calls, then the socket: herdr binds late
  throwSocket?: boolean; // [BUG #5] socket() THROWS: a refusal, never retried
  noCfgRoot?: boolean;
  ownsResult?: boolean;
  reach?: { root: string; dataDir: string; socket: string; env: NodeJS.ProcessEnv } | undefined;
  onCreateDir?: (name: string) => void; // begin "created" the session dir (the cleanupNew rows)
  removeErr?: boolean; // containers.remove throws (the failed podman delete)
  projectDir?: string;
}) => {
  const calls = o.calls;
  const rec = {
    beginCalls: [] as Array<{ kind: "new" | "start"; name: string; unit: string; cwd?: string; fp: string; team?: number }>,
    execTeamCalls: [] as Array<{ name: string; roles: readonly string[]; deadlineMs: number }>, // [lc40] T6]
    execAbortCount: 0,
    releaseExec: (): void => {}, // the "held" run settles through this or the abort
    failedCount: 0, stoppedCount: 0, forgetCount: 0, removeCount: 0, rtStopUnitCount: 0,
    modes: new Map<string, "host" | "podman" | "refused">(), // the mode-file witness: rows set/inspect it
    containerSessions: [] as CliSession[], // the runtime's list(): the merged lookup's container half
    unit: undefined as string | undefined, // the unit a running container is under (set by begin, cleared by stopped)
  };
  const spec: ContainerSpec = {
    podmanBin: "/usr/bin/podman",
    argv: ["run", "--name", "herdr-webui-webui-test-1", "--env-file", "/data/container-env/webui-test-1.env"],
    unitProps: ["--property=StandardError=journal", "--property=TimeoutStopSec=20"],
    envFile: "/data/container-env/webui-test-1.env",
  };
  const start: ContainerStart = {
    spec,
    dataDir: "/data",
    afterSpawn: async () => { calls.push("afterSpawn"); }, // [A1-confirmed] the net-unit seam
    owns: async () => { calls.push("c-owns"); return o.ownsResult ?? true; },
    socket: (() => { let i = 0; return async () => { i += 1; calls.push("c-socket"); if (o.throwSocket === true) throw new Error("refused"); if (o.noSocket === true) return undefined; if (i <= (o.socketUndefinedTimes ?? 0)) return undefined; return "/reach/webui-test-1/herdr.sock"; }; })(),
    reach: async () => { calls.push("c-reach"); return o.noCfgRoot ? undefined : { root: "/reach-root", dataDir: "/data" }; },
    failed: async () => { calls.push("c-failed"); rec.failedCount++; },
  };
  const startWithAfterSpawn = { ...start, afterSpawn: async () => { calls.push("afterSpawn"); if (o.afterSpawnFail === true) throw Object.assign(new Error("bad_request"), { why: "net" }); } };
  const mkRun = (r: RunResult): Run => ({ result: Promise.resolve(r), abort: async () => { rec.execAbortCount++; } });
  let settleExec: ((r: RunResult) => void) | undefined;
  if (o.execTeamResult === "held") {
    const pr = new Promise<RunResult>((res) => { settleExec = res; });
    rec.releaseExec = () => settleExec?.({ code: null, signal: null, timedOut: false, aborted: true, stdout: "", truncated: false });
  }
  const rt: ContainerRuntime = {
    mode: (name: string) => rec.modes.get(name) ?? (o.mode?.(name) ?? "host"),
    teamSize: (name: string) => o.teamSize?.(name), // [lc40] T6] the entry-based agent count
    overlapsDir: (dir: string) => o.overlapsDir?.(dir) === true, // [lc40] T6]
    execTeam: async (name: string, x: { roles: readonly string[]; deadlineMs: number }) => {
      calls.push("execTeam");
      rec.execTeamCalls.push({ name, roles: [...x.roles], deadlineMs: x.deadlineMs });
      switch (o.execTeamResult) {
        case "undefined": return undefined;
        case "fail": return mkRun({ code: 1, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false });
        case "timeout": return mkRun({ code: 124, signal: null, timedOut: true, aborted: false, stdout: "", truncated: false });
        case "held": {
          const pr = new Promise<RunResult>((res) => { settleExec = res; });
          return { result: pr, abort: async () => { rec.execAbortCount++; settleExec?.({ code: null, signal: null, timedOut: false, aborted: true, stdout: "", truncated: false }); } };
        }
        default: return mkRun({ code: 0, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false });
      }
    },
    paneSize: async () => undefined, // [T17-fix2] the pane sizer is the runtime rows' concern
    projectDir: (_name: string) => o.projectDir, // [lc102]
    adopt: (_name: string) => {}, // [T17-fix M3] the seam: adopted names are fed by T17's reconcile row
    list: () => [...rec.containerSessions], // the container half of the merged lookup
    begin: async (b) => {
      calls.push("begin");
      rec.beginCalls.push(b);
      if (o.beginErr !== undefined) throw Object.assign(new Error(o.beginErr.code), { why: o.beginErr.why });
      rec.unit = b.unit; // a running container is under the unit begin was given
      o.onCreateDir?.(b.name);
      return startWithAfterSpawn;
    },
    stopped: async (name) => { calls.push("stopped:" + name); rec.stoppedCount++; rec.unit = undefined; },
    remove: async (name) => { calls.push("remove:" + name); rec.removeCount++; if (o.removeErr) throw new Error("failed"); },
    forget: async (name) => { calls.push("forget:" + name); rec.forgetCount++; },
    reachOf: () => o.reach,
    stopUnit: async (name) => { calls.push("rtStopUnit:" + name); rec.rtStopUnitCount++; },
  };
  return { rt, rec, spec, opts: o };
};

/** [lc40] T6] the fake TeamService: mirrors the REAL start contract - with a runner the
 * run is the runner's answer (the lifecycle passes containers.execTeam), without one it
 * answers undefined (the host rows live in team-lifecycle.test.ts). */
let takeSeq = 0; // [lc40] T5-FIX m4] the fake take tokens
const makeTeamSvc = (o: { calls?: string[]; prepareRoles?: (r: readonly string[]) => string[]; prepareModels?: (m: Record<string, string>) => Record<string, string> | undefined; takeOk?: boolean; startLate?: boolean } = {}): { svc: TeamService; calls: unknown[][] } => {
  const calls: unknown[][] = o.calls !== undefined ? (o.calls as unknown as unknown[][]) : [];
  const svc: TeamService = {
    enabled: () => true,
    catalog: async () => [],
    leadModel: async () => undefined,
    prepare: async (roles, models) => {
      calls.push(["prepare", [...roles], models]);
      const out = o.prepareRoles !== undefined ? o.prepareRoles(roles) : [...roles];
      // models the real contract: deviations kept ONLY when a test says so (defaults stripped)
      const dev = o.prepareModels !== undefined ? o.prepareModels(models ?? {}) : models;
      const lead = (models ?? {})["lead"];
      return { ok: true as const, roles: out, ...(dev !== undefined && Object.keys(dev).length > 0 ? { models: dev } : {}), ...(lead !== undefined ? { lead } : {}) };
    },
    take: (fp) => { calls.push(["take", fp]); return o.takeOk !== false ? { fp, at: Date.now(), id: ++takeSeq } : undefined; },
    refund: (token) => { calls.push(["refund", token.fp]); },
    async start(x) {
      calls.push(["start", x]);
      if (o.startLate === true) return { late: true };
      if (x.runner !== undefined) {
        const r = await x.runner({ roles: x.roles, deadlineMs: 55_000 });
        calls.push(["runner-answer", r === undefined ? "undefined" : "run"]);
        return r;
      }
      return undefined;
    },
  };
  return { svc, calls };
};

const mk = (o: { runtime?: (calls: string[]) => ReturnType<typeof makeRuntime>; team?: (calls: string[]) => { svc: TeamService; calls: unknown[][] }; agentCap?: number; leftovers?: SessionLeftovers } = {}) => {
  const cfg = {
    herdrBin: "/usr/bin/herdr", systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
    sessionPath: "/usr/bin:/bin", sessionNamePrefix: "", teamAgentCap: o.agentCap ?? 30,
  };
  const dirs = new Set<string>(["/home/u/dev"]);
  const files = new Set<string>();
  const enterable = new Set<string>(["/home/u/dev"]);
  const links = new Map<string, string>();
  const sessions: CliSession[] = [];
  const calls: string[] = [];
  const runtime = o.runtime?.(calls);
  const teamFake = o.team?.(calls);
  const timers = makeTimers();
  const clock = { t: 10_000 };
  const hub = makeHub();
  const progress: SessionProgress[] = [];
  const pingEnvs: Array<NodeJS.ProcessEnv | undefined> = []; // [BUG #6] the reach env the container ping carries
  const auditLines: { event: string; fields: Record<string, string | number>; browser?: string }[] = [];
  const spawnCalls: { name: string; unit: string; path: string; env: NodeJS.ProcessEnv; container?: unknown; containerDataDir?: string }[] = [];
  const stopUnitCalls: string[] = [];
  const deleteCalls: string[] = [];
  const stopCalls: Array<[string, { root: string; dataDir: string } | undefined]> = [];
  const agentCalls: Array<[string, string, { root: string; dataDir: string } | undefined, string | undefined]> = [];
  const workspaceCalls: Array<[string, string, string, { root: string; dataDir: string } | undefined]> = [];
  const fl = {
    spawnFail: false, unitActive: true, registerOnSpawn: true,
    pingProtocol: 22, ownsResult: true,
    workspaceFail: false, agentFail: "", deleteFail: false, cliStopFail: false,
    agentHold: undefined as Promise<void> | undefined,
  };
  const fs = {
    lstat: async (p: string) => { if (dirs.has(p)) return {}; throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); },
    realpath: async (p: string) => {
      const q = p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
      if (links.has(q)) return links.get(q)!;
      if (dirs.has(q) || files.has(q)) return q;
      throw new Error("ENOENT");
    },
    stat: async (p: string) => {
      if (dirs.has(p)) return { isDirectory: () => true };
      if (files.has(p)) return { isDirectory: () => false };
      throw new Error("ENOENT");
    },
    access: async (p: string) => { if (!enterable.has(p)) throw new Error("EACCES"); },
  };
  const cli = {
    listSessions: async () => sessions.map((s) => ({ ...s })),
    spawnServer: async (x: { name: string; unit: string; path: string; env: NodeJS.ProcessEnv; container?: unknown; containerDataDir?: string }) => {
      calls.push("spawn:" + x.unit);
      spawnCalls.push(x);
      if (fl.spawnFail) throw new Error("failed");
      if (fl.registerOnSpawn) {
        sessions.push({
          name: x.name, running: true, directory: `/cfg/herdr/sessions/${x.name}`,
          socket: `/cfg/herdr/sessions/${x.name}/herdr.sock`, default: false,
        });
      }
    },
    unitState: async () => ({ active: fl.unitActive, mainPid: fl.unitActive ? 123 : 0 }),
    stopUnit: async (_bin: string, unit: string) => { calls.push("stopUnit"); stopUnitCalls.push(unit); },
    workspaceCreate: async (_bin: string, session: string, cwd: string, label: string, reach?: { root: string; dataDir: string }) => {
      calls.push("workspace");
      workspaceCalls.push([session, cwd, label, reach]);
      if (fl.workspaceFail) throw new Error("failed");
      return { workspaceId: "w1", rootPane: "w1:p1" };
    },
    agentStart: async (_bin: string, session: string, pane: string, _n?: string, _t?: number, _l?: string | undefined, reach?: { root: string; dataDir: string }, leadModel?: string) => {
      calls.push("agent");
      agentCalls.push([session, pane, reach, leadModel]);
      await fl.agentHold;
      if (fl.agentFail) throw new Error(fl.agentFail);
    },
    deleteSession: async (_bin: string, name: string) => { calls.push("deleteSession"); deleteCalls.push(name); if (fl.deleteFail) throw new Error("failed"); },
    stopSession: async (_bin: string, name: string, reach?: { root: string; dataDir: string }) => { calls.push("cliStop"); stopCalls.push([name, reach]); if (fl.cliStopFail) throw new Error("failed"); },
    unitNameFor: (name: string, rand?: () => string) => `herdr-webui-${name}-${rand?.() ?? "0123abcd"}.service`,
  };
  const audit = {
    log: (event: string, fields?: Record<string, string | number>, browser?: string) =>
      auditLines.push({ event, fields: fields ?? {}, browser }),
  };
  const lc = createLifecycle({
    cfg, hub, cli, fs,
    env: { HOME: "/home/u", XDG_CONFIG_HOME: "/cfg", PATH: "/x", LANG: "en_US.UTF-8", SECRET: "nope" },
    owns: async () => { calls.push("owns"); return fl.ownsResult; },
    cgroupV2: () => true,
    ping: async (_socket: string, pingEnv?: NodeJS.ProcessEnv) => { pingEnvs.push(pingEnv); return { type: "pong", protocol: fl.pingProtocol }; },
    now: () => clock.t, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    rand: () => "0123abcd",
    audit,
    ...(runtime !== undefined ? { containers: runtime.rt } : {}),
    ...(teamFake !== undefined ? { team: teamFake.svc } : {}),
    ...(o.leftovers !== undefined ? { leftovers: o.leftovers } : {}),
  });
  const P = (x: SessionProgress) => { progress.push(x); };
  const finishDone = async (name: string, p: Promise<unknown>) => {
    await until(() => hub.listCount() > 0, "the done wait subscribes");
    hub.emitList([summary(name, "running")]);
    hub.emitTree(name, tree(name));
    await p;
  };
  return {
    lc, cfg, dirs, files, enterable, links, sessions, calls, timers, clock, hub, progress, pingEnvs,
    auditLines, spawnCalls, stopUnitCalls, deleteCalls, stopCalls, agentCalls, workspaceCalls, fl, P, finishDone,
    addDir: (p: string) => { dirs.add(p); },
    runtime, teamFake,
    tick: async () => { await tick(); },
    untilStart: async (): Promise<boolean> => {
      for (let i = 0; i < 3000; i++) {
        timers.fire(250); clock.t += 250; await tick(); await tick();
        if (teamFake !== undefined && teamFake.calls.some((c) => (c as unknown[])[0] === "start")) return true;
      }
      return false;
    },
  };
};

// --- the seam rows --------------------------------------------------------------------------------

test("T7: a container new session: begin BEFORE spawn, the spawn carries the spec, the runtime's owns is the one consulted, workspace/agent carry the cfgRoot, no failed() on success", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
  await g.finishDone("webui-test-1", p);
  const rt = g.runtime!;
  assert.deepEqual(rt.rec.beginCalls, [{ kind: "new", name: "webui-test-1", unit: "herdr-webui-webui-test-1-0123abcd.service", cwd: "/home/u/dev", fp: "fp-1" }]);
  assert.ok(g.calls.indexOf("begin") < g.calls.indexOf("spawn:herdr-webui-webui-test-1-0123abcd.service"), "begin runs before spawnServer");
  assert.equal(g.spawnCalls.length, 1);
  assert.deepEqual(g.spawnCalls[0].container, rt.spec, "spawn receives the runtime's spec");
  assert.equal(g.spawnCalls[0].containerDataDir, "/data");
  assert.ok(g.calls.includes("c-owns"), "the runtime's owns is the one consulted");
  assert.ok(!g.calls.includes("owns"), "the host /proc proof is never consulted for a container session");
  assert.deepEqual(g.workspaceCalls[0], ["webui-test-1", "/home/u/dev", "webui-test-1", { root: "/reach-root", dataDir: "/data" }]);
  assert.deepEqual(g.agentCalls[0], ["webui-test-1", "w1:p1", { root: "/reach-root", dataDir: "/data" }, undefined]); // [lc51 t4b] no lead model on a solo/container-default start unless resolved
  assert.equal(rt.rec.failedCount, 0, "a success never calls failed()");
  assert.deepEqual(g.progress.map((x) => x.step), ["server", "workspace", "agent", "done"]);
});

test("T7: a container proof failure (socket never came up / owns false) rolls back: failed() runs and nothing leaks", async () => {
  for (const o of [{ noSocket: true }, { ownsResult: false }] as const) {
    const g = mk({ runtime: (calls) => makeRuntime({ calls, ...o }) }); // begin's dir is under dataDir: cleanupNew never sees it
    const rt = g.runtime!;
    const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
    p.catch(() => { /* handled by assert.rejects below (the clock loop must not race it) */ });
    if (o.noSocket === true) {
      // [BUG #5] the undefined proof now POLLS to the 20 s deadline: drive the fake clock
      for (let i = 0; i < 110; i++) { g.timers.fire(200); g.clock.t += 200; await new Promise((r) => setImmediate(r)); }
    }
    await assert.rejects(p, /failed/);
    assert.equal(rt.rec.failedCount, 1, `failed() ran (${JSON.stringify(o)})`);
    assert.ok(g.calls.includes("c-failed"), "failed() ran");
    // [T7-fix2 m1] the unit stop precedes the runtime rollback: a still-RUNNING container
    // must never have its dir/reach/net unit removed underneath it
    assert.ok(g.calls.indexOf("stopUnit") < g.calls.indexOf("c-failed"), "stopUnit BEFORE c.failed()");
    assert.ok(g.stopUnitCalls.every((u) => u === "herdr-webui-webui-test-1-0123abcd.service"), "only OUR unit is ever stopped");
    assert.deepEqual(g.deleteCalls, [], "the container dir lives under dataDir (A2): cleanupNew finds no HOST dir; the dir is the runtime's business");
    assert.deepEqual(g.progress.map((x) => x.step), ["server", "failed"]);
  }
});

test("BUG #5: confirmOurs POLLS the container proof - a socket that comes up late (undefined x5, then the bind) still creates the session; a thrown refusal never retries", async () => {
  // [the real-host shape] herdr binds ~0.3-1.5 s after the unit start: the runtime's
  // socket() is undefined for the first calls. The one-shot ask failed EVERY real start.
  const g = mk({ runtime: (calls) => makeRuntime({ calls, socketUndefinedTimes: 5 }) });
  const rt = g.runtime!;
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
  p.catch(() => { /* handled below */ });
  for (let i = 0; i < 10; i++) { g.timers.fire(200); g.clock.t += 200; await new Promise((r) => setImmediate(r)); }
  await g.finishDone("webui-test-1", p); // the session is CREATED: the done wait runs like every success row
  assert.equal(rt.rec.failedCount, 0, "no rollback: the late bind is normal");
  assert.ok(g.calls.filter((c) => c === "c-socket").length >= 6, "the poll retried the proof");
  assert.deepEqual(g.progress.map((x) => x.step), ["server", "workspace", "agent", "done"], "the full progress");
  // a THROWN refusal ends at once: never retried (the proof stays strict)
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls, throwSocket: true }) });
  await assert.rejects(g2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g2.P, "fp-1"), /failed/);
  assert.equal(g2.calls.filter((c) => c === "c-socket").length, 1, "exactly ONE call: the throw is final");
});

test("BUG #5: a proof that NEVER answers fails at the 20 s deadline with the rollback (the fake clock)", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, noSocket: true }) });
  const rt = g.runtime!;
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
  p.catch(() => { /* handled below */ });
  for (let i = 0; i < 99; i++) { g.timers.fire(200); g.clock.t += 200; await new Promise((r) => setImmediate(r)); }
  await new Promise((r) => setImmediate(r));
  // not yet: 19.8 s < the 20 s deadline - still polling
  assert.equal(rt.rec.failedCount, 0, "before the deadline: no rollback");
  // the deadline is computed at confirmOurs entry (after the first clock advances): fire
  // until the poll crosses it - deterministic on the fake clock, bounded in real ms
  const spin = Date.now() + 2000;
  while (Date.now() < spin && rt.rec.failedCount === 0) {
    g.timers.fire(200); g.clock.t += 200;
    await new Promise((r) => setImmediate(r));
  }
  await assert.rejects(p, /failed/);
  assert.equal(rt.rec.failedCount, 1, "failed() ran at the deadline");
  assert.ok(g.calls.indexOf("stopUnit") < g.calls.indexOf("c-failed"), "stopUnit BEFORE the runtime rollback");
  assert.deepEqual(g.progress.map((x) => x.step), ["server", "failed"]);
});

test("T7: an agent_unavailable on a container new session rolls back: failed() + the dir cleanup, and a workspace failure too", async () => {
  for (const fl of [{ agentFail: "x" }, { workspaceFail: true }] as const) {
    const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
    const rt = g.runtime!;
    Object.assign(g.fl, fl);
    await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1"), /agent_unavailable|failed/);
    assert.equal(rt.rec.failedCount, 1, `failed() ran (${JSON.stringify(fl)})`);
    assert.deepEqual(g.deleteCalls, [], "no host dir: the rollback is the runtime's failed()");
  }
});

test("T13/A1: a net-unit start failure (afterSpawn) leaves no container unit, no net unit, no dir - why:'net' reaches the client", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, afterSpawnFail: true }) });
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1"), (e: Error) => /bad_request/.test(e.message) && (e as { why?: string }).why === "net");
  assert.ok(g.calls.includes("spawn:herdr-webui-webui-test-1-0123abcd.service"), "the container unit WAS spawned");
  assert.ok(g.calls.includes("afterSpawn"), "the net seam ran");
  assert.ok(g.calls.includes("stopUnit"), "the running container unit is stopped (mandatory)");
  assert.ok(g.calls.includes("c-failed"), "the runtime rollback ran (net + reach + the entry for new)");
  assert.deepEqual(g.deleteCalls, [], "no host delete for a container name");
  assert.equal(g.progress.at(-1)?.why, "net", "the why token reaches the client");
});

test("[lc40] T6] container:true with NO runtime is refused off (the team-in-container refusal is GONE)", async () => {
  const g = mk({});
  await assert.rejects(
    g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["lead"] } }, g.P, "fp-1"),
    /bad_request/,
  );
  assert.equal(g.progress.at(-1)?.why, "off");
  assert.equal(g.progress.at(-1)?.container, true, "the discriminator is set: no team text may render for it");
});

test("T7fix m2/m1: the cap refusal (inside begin) is BEFORE armed: no cooldown, no needless unit stop, and the container discriminator is set", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, beginErr: { code: "limit", why: "cap" } }) });
  const rt = g.runtime!;
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1"), /limit/);
  assert.equal(g.progress.at(-1)?.why, "cap");
  assert.equal(g.progress.at(-1)?.container, true, "the cap is the CONTAINER cap, not the team cap");
  assert.equal(g.spawnCalls.length, 0, "nothing spawned");
  assert.deepEqual(g.stopUnitCalls, [], "a begin refusal stops no unit: nothing was started");
  assert.equal(rt.rec.failedCount, 0, "begin never returned: no rollback of a start that never was");
  // NOT armed: a new 300 ms later (inside the 2 s cooldown, past the 250 ms guard) proceeds
  rt.opts.beginErr = undefined;
  g.clock.t += 300;
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-2");
  await g.finishDone("webui-test-1", p);
  assert.deepEqual(g.progress.map((x) => x.step).slice(-4), ["server", "workspace", "agent", "done"], "the second new completed: no cooldown answered limit");
});

test("T7/T7fix M1b start refusals: mode first (refused -> the audit, nothing spawned), the podman start finds its entry in the MERGED list, begin why root is bad_request with NO host spawn; a host start is unchanged", async () => {
  // refused: the mode verdict fires BEFORE any list work
  const g = mk({ runtime: (calls) => makeRuntime({ calls, mode: () => "refused" }) });
  const rtRefused = g.runtime!;
  await assert.rejects(g.lc.startSession("webui-test-1", g.P, "fp-1"), /failed/);
  assert.equal(g.spawnCalls.length, 0);
  assert.ok(g.auditLines.some((l) => l.event === "session_start_refused" && l.fields.name === "webui-test-1"), "the audit row");
  assert.equal(rtRefused.rec.beginCalls.length, 0);
  // podman + begin root refusal: the entry comes from the runtime's list, never a fake host list
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls, mode: () => "podman", beginErr: { code: "bad_request", why: "root" } }) });
  const rtRoot = g2.runtime!;
  rtRoot.rec.containerSessions.push(cliSession("webui-test-1", false));
  await assert.rejects(g2.lc.startSession("webui-test-1", g2.P, "fp-1"), /bad_request/);
  assert.equal(g2.progress.at(-1)?.why, "root");
  assert.equal(g2.progress.at(-1)?.container, true, "a START begin rejection carries the discriminator too (T7-fix2 m4)");
  assert.equal(g2.spawnCalls.length, 0, "no host spawn EVER in a container row");
  assert.equal(rtRoot.rec.beginCalls.length, 1, "begin was consulted (kind start)");
  assert.equal(rtRoot.rec.beginCalls[0].kind, "start");
  // host start unchanged
  const g3 = mk({ runtime: (calls) => makeRuntime({ calls }) });
  g3.sessions.push(cliSession("webui-test-1", false));
  const p = g3.lc.startSession("webui-test-1", g3.P, "fp-1");
  await g3.finishDone("webui-test-1", p);
  assert.equal(g3.spawnCalls.length, 1);
  assert.equal(g3.spawnCalls[0].container, undefined, "the host start spawns WITHOUT a container spec");
  assert.deepEqual(g3.stopCalls, []);
});

test("T7fix M1: a host OR container new over a container session's name refuses exists and the mode entry stays INTACT; a corrupt mode file fails a host new closed", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt = g.runtime!;
  rt.rec.modes.set("webui-test-1", "podman"); // a container session owns the name (running or stopped)
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, g.P, "fp-1"), /exists/, "the host new refuses");
  g.clock.t += 300; // the in-mutex refusal armed the 250 ms guard
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-2"), /exists/, "the container new refuses too");
  assert.equal(rt.rec.modes.get("webui-test-1"), "podman", "the mode entry is INTACT: no drop, no second server");
  assert.equal(rt.rec.beginCalls.length, 0, "begin is never called");
  assert.equal(g.spawnCalls.length, 0, "nothing spawned");
  assert.equal(g.calls.includes("c-failed"), false, "no rollback either: nothing was started");
  // a corrupt mode file fails closed for NEW too (host and container)
  rt.rec.modes.set("webui-test-2", "refused");
  g.clock.t += 300;
  await assert.rejects(g.lc.newSession({ name: "webui-test-2", cwd: "/home/u/dev" }, g.P, "fp-3"), /failed/);
  assert.equal(g.progress.at(-1)?.why, "mode", "the why token reaches the client (T7-fix2 m3)");
  assert.equal(g.progress.at(-1)?.container, true, "with the container discriminator");
  assert.ok(g.auditLines.some((l) => l.event === "session_new_refused" && l.fields.name === "webui-test-2" && l.fields.reason === "mode"), "the audit row");
  g.clock.t += 300;
  await assert.rejects(g.lc.newSession({ name: "webui-test-2", cwd: "/home/u/dev", container: true }, g.P, "fp-4"), /failed/);
  assert.equal(g.spawnCalls.length, 0);
  // and a host new with NO runtime: today's behaviour (the mode witness simply absent)
  const h = mk();
  const p = h.lc.newSession({ name: "webui-test-3", cwd: "/home/u/dev" }, h.P, "fp-5");
  await h.finishDone("webui-test-3", p);
  assert.deepEqual(h.progress.map((x) => x.step), ["server", "workspace", "agent", "done"]);
});

test("T7fix m1a: a container new whose unit dies before the pid shows up is a FAILED start: failed() runs, no entry/dir/net-unit leak, the error is failed never exists", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt = g.runtime!;
  g.fl.unitActive = false; // the unit dies: pollUnitPid's exists
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
  const done = assert.rejects(p, /failed/, "mapped to failed, not exists: our unit died, the rollback must run");
  // drain the 250 ms unit poll until its 5 s clock deadline
  for (let i = 0; i < 26; i++) { g.timers.fire(250); g.clock.t += 250; await new Promise((r) => setImmediate(r)); }
  await done;
  assert.equal(rt.rec.failedCount, 1, "c.failed() ran: no mode entry, session dir or net unit leak");
  assert.ok(g.calls.indexOf("stopUnit") < g.calls.indexOf("c-failed"), "the unit stop precedes the rollback (T7-fix2 m1)");
  assert.ok(g.stopUnitCalls.every((u) => u === "herdr-webui-webui-test-1-0123abcd.service"), "only OUR unit is ever stopped");
  assert.deepEqual(g.deleteCalls, [], "cleanupNew finds no host dir (the container dir is the runtime's business)");
});

test("T7fix2 m4: a container START whose unit dies before the pid shows up is a FAILED start (the exists mapping, like the new path): failed() runs and the error is failed never exists", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, mode: () => "podman" }) });
  const rt = g.runtime!;
  rt.rec.containerSessions.push(cliSession("webui-test-1", false)); // the merged lookup's half
  g.fl.unitActive = false; // the unit dies: pollUnitPid's exists
  const p = g.lc.startSession("webui-test-1", g.P, "fp-1");
  const done = assert.rejects(p, /failed/, "mapped to failed, not exists: the rollback must run");
  for (let i = 0; i < 26; i++) { g.timers.fire(250); g.clock.t += 250; await new Promise((r) => setImmediate(r)); }
  await done;
  assert.equal(rt.rec.failedCount, 1, "the runtime rollback ran");
  assert.ok(g.calls.indexOf("stopUnit") < g.calls.indexOf("c-failed"), "the unit stop precedes the rollback");
  assert.ok(g.stopUnitCalls.every((u) => u === "herdr-webui-webui-test-1-0123abcd.service"), "only OUR unit is ever stopped");
  assert.deepEqual(g.deleteCalls, [], "a start never deletes a session dir");
});

test("T7fix m1b: a ceiling abort of a container new runs failed() - the abort leaks no entry, dir or net unit", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt = g.runtime!;
  let release!: () => void;
  g.fl.agentHold = new Promise<void>((r) => (release = r)); // hang mid-agent
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
  await until(() => g.calls.includes("agent"), "the agent step is in flight");
  g.timers.fire(150_000); // the ceiling fires while herdr is still starting pi
  g.timers.fire(75_000); // the agent step's own timeout lets the body resume
  release();
  await assert.rejects(p, /timeout/);
  assert.equal(rt.rec.failedCount, 1, "the abort path rolls the container back");
  assert.deepEqual(g.progress.at(-1), { step: "failed", code: "timeout" });
  assert.ok(await g.lc.waitIdle(100), "the mutex is free again");
});

test("T7/T7fix m2 stop order: a podman stop passes the reach to cli.stopSession and calls stopped after; a host stop carries no reach and no stopped", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, reach: { root: "/reach-root", dataDir: "/data", socket: "/reach/s", env: {} } }) });
  const rt = g.runtime!;
  rt.rec.modes.set("webui-test-1", "podman");
  await g.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  assert.deepEqual(g.stopCalls, [["webui-test-1", { root: "/reach-root", dataDir: "/data" }]], "the stop goes through the reach");
  assert.equal(rt.rec.stoppedCount, 1);
  assert.ok(g.calls.indexOf("cliStop") < g.calls.indexOf("stopped:webui-test-1"), "stopped runs after the cli stop");
  // host stop: no reach, no stopped (byte for byte)
  const h = mk({ runtime: (calls) => makeRuntime({ calls }) });
  h.sessions.push(cliSession("webui-test-1", true));
  await h.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  assert.deepEqual(h.stopCalls, [["webui-test-1", undefined]]);
  assert.equal(h.calls.includes("stopped:webui-test-1"), false);
});

test("T7fix m2: a container stop whose herdr stop FAILS still runs stopped (the finally): no net-unit/reach leak", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, reach: { root: "/reach-root", dataDir: "/data", socket: "/reach/s", env: {} } }) });
  const rt = g.runtime!;
  rt.rec.modes.set("webui-test-1", "podman");
  g.fl.cliStopFail = true;
  await assert.rejects(g.lc.stopSession("webui-test-1", "webui-test-1", "fp-1"), /failed/);
  assert.equal(rt.rec.stoppedCount, 1, "stopped ran in the finally despite the failed herdr stop");
  assert.equal(rt.rec.rtStopUnitCount, 1, "the container UNIT was stopped as the fallback (T7-fix2 m2): it does not keep running");
  assert.equal(rt.rec.unit, undefined, "the runtime's unit bookkeeping was cleared");
});

test("T7fix m2/M1e: a running container with a BROKEN reach stops via the runtime's stopUnit directly and runs stopped - never the host stop path", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) }); // no reach: reachOf is undefined
  const rt = g.runtime!;
  rt.rec.modes.set("webui-test-1", "podman");
  await g.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  assert.deepEqual(g.stopCalls, [], "the host stop path NEVER runs for a podman name");
  assert.equal(rt.rec.rtStopUnitCount, 1, "the container unit is stopped directly (the runtime's fallback)");
  assert.equal(rt.rec.stoppedCount, 1, "stopped runs after the unit stop (the finally)");
});

test("T7/T7fix M1c delete order: a PODMAN delete is containers.remove (never cli.deleteSession), a HOST delete forgets only after cli.deleteSession resolved", async () => {
  // the podman branch: the runtime removes the dirs + the entry; the host delete NEVER runs
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt = g.runtime!;
  rt.rec.modes.set("webui-test-1", "podman");
  rt.rec.containerSessions.push(cliSession("webui-test-1", false)); // the merged lookup's half
  await g.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
  assert.equal(rt.rec.removeCount, 1, "containers.remove ran");
  assert.deepEqual(g.deleteCalls, [], "cli.deleteSession NEVER runs for a podman name (it would hit the real root)");
  assert.equal(rt.rec.forgetCount, 0, "remove's contract ends with the mode entry: no separate forget");
  // a RUNNING container session is still forbidden: stop first
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt2 = g2.runtime!;
  rt2.rec.modes.set("webui-test-1", "podman");
  rt2.rec.containerSessions.push(cliSession("webui-test-1", true));
  await assert.rejects(g2.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1"), /forbidden/);
  assert.equal(rt2.rec.removeCount, 0);
  // a podman name the runtime does not list: not_found
  const g3 = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt3 = g3.runtime!;
  rt3.rec.modes.set("webui-test-1", "podman");
  await assert.rejects(g3.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1"), /not_found/);
  // a failed remove: the op rejects, the host delete never ran
  const g4 = mk({ runtime: (calls) => makeRuntime({ calls, removeErr: true }) });
  const rt4 = g4.runtime!;
  rt4.rec.modes.set("webui-test-1", "podman");
  rt4.rec.containerSessions.push(cliSession("webui-test-1", false));
  await assert.rejects(g4.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1"), /failed/);
  assert.deepEqual(g4.deleteCalls, []);
  // the host branch: cli.deleteSession then forget LAST; a failed delete leaves the entry alone
  const h = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const hrt = h.runtime!;
  h.sessions.push(cliSession("webui-test-1", false));
  await h.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
  assert.equal(hrt.rec.forgetCount, 1);
  assert.ok(h.calls.indexOf("deleteSession") < h.calls.indexOf("forget:webui-test-1"), "the entry goes LAST");
  const h2 = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const h2rt = h2.runtime!;
  h2.sessions.push(cliSession("webui-test-1", false));
  h2.fl.deleteFail = true;
  await assert.rejects(h2.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1"), /failed/);
  assert.equal(h2rt.rec.forgetCount, 0, "a failed delete leaves the entry alone");
});

test("T7fix M1d (a REGRESSION row: passes on 7687880 too - coverage, not fix evidence): a spawnServer failure on a container new rolls back: failed() runs, no entry/dir/net-unit leak", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const rt = g.runtime!;
  g.fl.spawnFail = true;
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1"), /failed/);
  assert.equal(rt.rec.failedCount, 1, "the runtime rollback ran (entry, container dir, net unit)");
  assert.deepEqual(g.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "the queued/dead unit is stopped");
  assert.deepEqual(g.deleteCalls, [], "never a host delete for a container name");
});

// --- the GUARD row: the host path with containers UNDEFINED, byte for byte --------------------------

test("GUARD T7: with containers undefined a new/stop/start/stop/delete sequence produces the recorded argv log (host byte for byte)", async () => {
  const root = tmpDir("hw-t7-guard-");
  try {
    mkdirSync(join(root, "bin"), { recursive: true });
    mkdirSync(join(root, "cfg", "herdr-webui"), { recursive: true });
    mkdirSync(join(root, "home", "dev"), { recursive: true });
    copyFileSync(fakeSdSrc, join(root, "bin", "systemd-run"));
    copyFileSync(fakeSdSrc, join(root, "bin", "systemctl"));
    chmodSync(join(root, "bin", "systemd-run"), 0o755);
    chmodSync(join(root, "bin", "systemctl"), 0o755);
    const argvLog = join(root, "sd-argv.jsonl");
    const herdLog = join(root, "herd-argv.jsonl"); // [T7-fix M2a] fakeherdr's own argv log rides the snapshot too
    const sdState = join(root, "cfg", "herdr-webui", "fakesystemd-state.json");
    const herdState = join(root, "cfg", "herdr-webui", "fakeherdr-state.json");
    writeFileSync(sdState, JSON.stringify({ argvLog, showMainPid: 4242 }));
    const sess = (running: boolean) => [{
      name: "webui-test-1", running, session_dir: join(root, "cfg", "herdr", "sessions", "webui-test-1"),
      socket_path: "/nonexistent.sock", default: false,
    }];
    const herd = (o: Record<string, unknown>) => JSON.stringify({ argvLog: herdLog, ...o });
    writeFileSync(herdState, herd({ sessions: [] })); // empty: the new's exists check passes
    const oldXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = join(root, "cfg");
    const hub = makeHub();
    const auditLines: { event: string; fields: Record<string, string | number> }[] = [];
    const clock = { t: 10_000 };
    let spawnLines = 0;
    const spawned = () => {
      try { return readFileSync(argvLog, "utf8").split("\n").filter((l) => l.includes('"systemd-run"')).length; } catch { return 0; }
    };
    try {
      const lc = createLifecycle({
        cfg: {
          herdrBin: fakeHerdBin, systemdRunBin: join(root, "bin", "systemd-run"), systemctlBin: join(root, "bin", "systemctl"),
          sessionPath: `${dirname(process.execPath)}:/usr/bin:/bin`, sessionNamePrefix: "", teamAgentCap: 30,
        },
        hub,
        env: { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "cfg"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LANG: "en_US.UTF-8" },
        ping: async () => ({ type: "pong", protocol: 22 }),
        owns: async () => true,
        cgroupV2: () => true,
        now: () => clock.t, // the cooldowns/deadlines run on this clock; the children are real
        rand: () => "0123abcd",
        audit: { log: (event, fields) => { auditLines.push({ event, fields: fields ?? {} }); } },
      });
      const P = () => {};
      const runDone = async (p: Promise<unknown>) => {
        await until(() => hub.listCount() > 0, "the done wait subscribes");
        hub.emitList([summary("webui-test-1", "running")]);
        hub.emitTree("webui-test-1", tree("webui-test-1"));
        await p;
      };
      // new: the exists check sees the empty list, the spawn logs, then herdr lists the session
      const p1 = lc.newSession({ name: "webui-test-1", cwd: join(root, "home", "dev") }, P, "fp-1");
      await until(() => (spawnLines = spawned()) === 1, "the new's systemd-run ran");
      writeFileSync(herdState, herd({ sessions: sess(true) }));
      await runDone(p1);
      assert.ok(auditLines.some((l) => l.event === "session_new" && l.fields.code === "ok"), "the new succeeded");
      // stop (cooldown: advance the injected clock)
      clock.t += 2001;
      await lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
      // start: herdr lists it stopped, the spawn logs again, then it is running
      writeFileSync(herdState, herd({ sessions: sess(false) }));
      clock.t += 2001;
      const p2 = lc.startSession("webui-test-1", P, "fp-1");
      await until(() => (spawnLines = spawned()) === 2, "the start's systemd-run ran");
      writeFileSync(herdState, herd({ sessions: sess(true) }));
      await runDone(p2);
      clock.t += 2001;
      await lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
      // delete
      writeFileSync(herdState, herd({ sessions: sess(false) }));
      clock.t += 2001;
      await lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
    } finally {
      if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = oldXdg;
    }
    // [T7-fix M2] BOTH argv logs (fakesystemd AND fakeherdr), normalised, must equal the
    // snapshot that was RECORDED against the PRE-T7 lifecycle (7687880^): that is what
    // makes it a real guard instead of a self-snapshot of the new code.
    const normArgv = (a: unknown[]) => a.map((x) => String(x).replaceAll(root, "<ROOT>").replaceAll(fakeHerdBin, "<FAKEHERDR>").replaceAll(dirname(process.execPath), "<NODEBIN>"));
    // fakesystemd logs {mode, argv, envKeys} objects; fakeherdr logs plain argv ARRAYS
    const normLog = (path: string) =>
      readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as unknown)
        .map((l) => Array.isArray(l)
          ? { argv: normArgv(l) }
          : { mode: (l as { mode: string }).mode, argv: normArgv((l as { argv: unknown[] }).argv) });
    const norm = { system: normLog(argvLog), herdr: normLog(herdLog) };
    // the snapshot was RECORDED against the PRE-T7 lifecycle (7687880^): a host change
    // anywhere in the seam shows up here as a diff, and the row passes on the old code
    const snapshot = JSON.parse(readFileSync(fileURLToPath(new URL("./testdata/lifecycle-host-argv.json", import.meta.url)), "utf8"));
    assert.deepEqual(norm, snapshot);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("BUG #6: the container ping carries the REACH env (XDG_CONFIG_HOME = the reach root) - checkSocketPath accepts the reach socket, the host root refuses it", async () => {
  // 1) through a real container session: confirmOurs' ping receives the reach env
  const g = mk({ runtime: (calls) => makeRuntime({ calls }) });
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true }, g.P, "fp-1");
  p.catch(() => { /* handled by finishDone */ });
  await g.finishDone("webui-test-1", p);
  const reachPing = g.pingEnvs.at(-1);
  assert.ok(reachPing !== undefined, "the container ping was recorded");
  assert.equal(reachPing!.XDG_CONFIG_HOME, "/reach-root", "the ping env is the REACH root, never the host XDG root");
  // 2) the real checkSocketPath: a reach-shaped socket ACCEPTS with the reach env and
  // REFUSES with the host root (the silent ENOENT class the debugger hit)
  const { checkSocketPath } = await import("./herdr/socket.ts");
  const { setReachDataDir } = await import("./herdr/cli.ts");
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join: j } = await import("node:path");
  const dd = tmpDir("hw-b6-");
  setReachDataDir(dd);
  const reachRoot = j(dd, "r", "abcd1234");
  const sock = j(reachRoot, "herdr", "sessions", "sess-a", "herdr.sock");
  for (const d of [reachRoot, j(reachRoot, "herdr"), j(reachRoot, "herdr", "sessions"), j(reachRoot, "herdr", "sessions", "sess-a")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  const { createServer } = await import("node:net");
  const srv = createServer(() => {});
  await new Promise<void>((res, rej) => { srv.once("error", rej); srv.listen(sock, () => res()); });
  try {
    await checkSocketPath(sock, { XDG_CONFIG_HOME: reachRoot, HOME: "/home/u" }); // the reach env: accepts
    await assert.rejects(checkSocketPath(sock, { XDG_CONFIG_HOME: "/cfg", HOME: "/home/u" }), "the HOST root refuses the reach socket (fail closed, never a silent connect)");
  } finally {
    await new Promise<void>((res) => srv.close(() => res()));
  }
});

// --- [lc40] T6: the team IN the container (the lifecycle wiring) ----------------------------------

test("[lc40] T6 (a): team + container happy: progress to done, begin team: roles+1, the runner reaches execTeam, done.team, the audit carries container:1 - and the HOST pre-flight never touched the dir", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls }) });
  // [reviewer 2] a REAL project dir holding .herdr-team/state.json: a real teamPreflight
  // would answer state_exists DETERMINISTICALLY (the lstat/git half never runs for a
  // container team) - the row reaching done is the proof
  const proj = tmpDir("hw-t6-pref-");
  try {
    mkdirSync(join(proj, ".herdr-team"), { recursive: true });
    writeFileSync(join(proj, ".herdr-team", "state.json"), "{}");
    g.addDir(proj);
    g.enterable.add(proj);
    const p = g.lc.newSession({ name: "webui-test-1", cwd: proj, container: true, team: { roles: ["explorer", "backend"] } }, g.P, "fp-1");
    await g.finishDone("webui-test-1", p);
  } finally {
    rmSync(proj, { recursive: true, force: true, maxRetries: 5 });
  }
  const rt = g.runtime!;
  assert.deepEqual(g.progress.map((x) => x.step), ["server", "workspace", "agent", "team", "done"]);
  assert.ok(g.progress.every((x) => x.why === undefined), "no refusal token anywhere");
  assert.equal(rt.rec.beginCalls[0]!.cwd, proj, "the project dir reaches begin");
  assert.equal(rt.rec.beginCalls[0]!.team, 3, "begin gets team: roles.length + 1");
  assert.equal(rt.rec.beginCalls[0]!.name, "webui-test-1");
  const startCall = g.teamFake!.calls.find((c) => c[0] === "start")![1] as { runner?: unknown; leadPane?: unknown };
  assert.ok(startCall.runner !== undefined, "start got a runner");
  assert.equal(startCall.leadPane, undefined, "[lc90-t13] a container team start gets no leadPane");
  assert.deepEqual(rt.rec.execTeamCalls, [{ name: "webui-test-1", roles: ["explorer", "backend"], deadlineMs: 55_000 }], "the runner reached execTeam with the roles and the deadline");
  assert.deepEqual(g.progress.at(-1)!.team, { started: 2, failed: [] }, "done.team");
  const line = g.auditLines.find((l) => l.event === "team_start")!;
  assert.equal(line.fields.container, 1, "the audit carries container: 1");
  assert.equal("cwd" in line.fields || "path" in line.fields || "dir" in line.fields, false, "no path in the audit line");
  assert.deepEqual(g.teamFake!.calls.filter((c) => c[0] === "refund"), [], "no refund on the happy path");
});

test("[lc51] a CONTAINER team with a models deviation refuses model AFTER prepare (prep.models), still before take/begin; a default-equal only model is NOT refused", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls }) });
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" } } }, g.P, "fp-1"), /bad_request/);
  assert.equal(g.progress.at(-1)?.why, "model");
  assert.equal(g.progress.at(-1)?.container, true, "the discriminator is set");
  assert.deepEqual(g.teamFake!.calls.filter((c) => c[0] === "prepare").length, 1, "prepare RAN (the check reads prep.models)");
  assert.deepEqual(g.teamFake!.calls.filter((c) => c[0] === "take"), [], "still no budget");
  assert.deepEqual(g.runtime!.rec.beginCalls, [], "begin never called");
  assert.equal(g.spawnCalls.length, 0, "nothing spawned");
  // a container request whose only model equals the default is stripped by prepare: NOT refused
  const gDef = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls, prepareModels: (m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== "vendor/custom-1")) }) });
  const proj = tmpDir("hw-t6-pref-");
  try {
    mkdirSync(join(proj, ".herdr-team"), { recursive: true });
    writeFileSync(join(proj, ".herdr-team", "state.json"), "{}");
    gDef.addDir(proj);
    gDef.enterable.add(proj);
    await gDef.finishDone("webui-test-1", gDef.lc.newSession({ name: "webui-test-1", cwd: proj, container: true, team: { roles: ["backend"], models: { backend: "vendor/custom-1" } } }, gDef.P, "fp-1"));
  } finally {
    rmSync(proj, { recursive: true, force: true, maxRetries: 5 });
  }
  assert.deepEqual(gDef.progress.at(-1)!.team, { started: 1, failed: [] }, "the default-equal model never reached a refusal");
  assert.deepEqual(gDef.teamFake!.calls.filter((c) => c[0] === "take").length, 1);
  // positive control: the same request WITHOUT models still works, the runner call is unchanged
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls }) });
  const proj2 = tmpDir("hw-t6-pref-");
  try {
    mkdirSync(join(proj2, ".herdr-team"), { recursive: true });
    writeFileSync(join(proj2, ".herdr-team", "state.json"), "{}");
    g2.addDir(proj2);
    g2.enterable.add(proj2);
    await g2.finishDone("webui-test-1", g2.lc.newSession({ name: "webui-test-1", cwd: proj2, container: true, team: { roles: ["explorer", "backend"] } }, g2.P, "fp-1"));
  } finally {
    rmSync(proj2, { recursive: true, force: true, maxRetries: 5 });
  }
  assert.deepEqual(g2.progress.map((x) => x.step), ["server", "workspace", "agent", "team", "done"]);
  assert.deepEqual(g2.runtime!.rec.execTeamCalls, [{ name: "webui-test-1", roles: ["explorer", "backend"], deadlineMs: 55_000 }], "the runner call is unchanged (no models reach it)");
  assert.ok(g2.agentCalls[0]![2] !== undefined, "the container reach arg is set");
  assert.equal(g2.agentCalls[0]![3], undefined, "no catalogue lead in this fixture (an old script)");
});

test("[lc40] T6 (b): the pure name/path rules refuse a container team BEFORE any begin", async () => {
  const g = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls }) });
  const longName = "a".repeat(42); // isSessionName allows 64; the TEAM cap is 41
  await assert.rejects(g.lc.newSession({ name: longName, cwd: "/home/u/dev", container: true, team: { roles: ["backend"] } }, g.P, "fp-1"), /bad_request/);
  assert.equal(g.progress.at(-1)?.why, "name", "the pure name rule");
  assert.deepEqual(g.runtime!.rec.beginCalls, [], "begin never called");
  // a path with a space: the pure path rule (TEAM_PATH_RE)
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls }) });
  g2.addDir("/home/u/dev x");
  g2.enterable.add("/home/u/dev x");
  await assert.rejects(g2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev x", container: true, team: { roles: ["backend"] } }, g2.P, "fp-1"), /bad_request/);
  assert.equal(g2.progress.at(-1)?.why, "path", "the pure path rule");
  assert.deepEqual(g2.runtime!.rec.beginCalls, [], "begin never called");
});

test("[lc40] T6 (c): a begin refusal refunds the team slot EXACTLY ONCE, no unit spawned; a rate refusal refunds nothing", async () => {
  for (const why of ["image", "root", "podman", "cap", "git", "net"] as ContainerWhy[]) {
    const g = mk({ runtime: (calls) => makeRuntime({ calls, beginErr: { code: "bad_request", why } }), team: (calls) => makeTeamSvc({ calls }) });
    await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["backend"] } }, g.P, "fp-1"), (e: Error) => /bad_request/.test(e.message) && (e as { why?: string }).why === why, `why ${why}`);
    const last = g.progress.at(-1)!;
    assert.equal(last.step, "failed", `why ${why}: failed progress`);
    assert.equal(last.container, true, `why ${why}: the container discriminator`);
    assert.deepEqual(g.spawnCalls, [], "nothing spawned");
    assert.deepEqual(g.stopUnitCalls, [], "no unit to stop");
    assert.deepEqual(g.teamFake!.calls.filter((c) => c[0] === "take"), [["take", "fp-1"]], "the slot was taken");
    assert.deepEqual(g.teamFake!.calls.filter((c) => c[0] === "refund"), [["refund", "fp-1"]], `why ${why}: refunded exactly once`);
  }
  // a LATER failure (the spawn) refunds NOTHING (the budget was spent creating things)
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls }), team: (calls) => makeTeamSvc({ calls }) });
  g2.fl.spawnFail = true;
  await assert.rejects(g2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["backend"] } }, g2.P, "fp-1"), /failed/);
  assert.deepEqual(g2.teamFake!.calls.filter((c) => c[0] === "refund"), [], "a spawn failure keeps the slot (no refund)");
  // the rate refusal: the take itself refused - no refund, no begin
  const g3 = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls, takeOk: false }) });
  await assert.rejects(g3.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["backend"] } }, g3.P, "fp-1"), (e: Error) => (e as { why?: string }).why === "rate");
  assert.deepEqual(g3.teamFake!.calls.filter((c) => c[0] === "refund"), [], "no refund without a take");
  assert.deepEqual(g3.runtime!.rec.beginCalls, [], "begin never called");
});

test("[lc40] T6 (d/e/f/g): the exec runner's answers tally - Stop aborts (stopped), undefined is script_failed (the session stays), late is timeout, 124 is timeout", async () => {
  // (d) Stop during the exec: the abort resolves, the tally is stopped
  const g = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "held" }), team: (calls) => makeTeamSvc({ calls }) });
  const op = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["explorer", "backend"] } }, g.P, "fp-1").then(() => "done", (e) => "err:" + e.message);
  // waitDone: the op waits for the hub list before the team step runs
  for (let i = 0; i < 3000 && g.hub.listCount() === 0; i++) await g.tick();
  g.hub.emitList([summary("webui-test-1", "running")]);
  g.hub.emitTree("webui-test-1", tree("webui-test-1"));
  assert.ok(await g.untilStart(), "the team run started");
  const stopP = g.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => "stop-err:" + e.message);
  for (let i = 0; i < 10; i++) await g.tick();
  assert.equal(g.runtime!.rec.execAbortCount, 1, "the exec client's abort ran");
  assert.equal(await op, "done", "the op ends done");
  const done = g.progress.filter((x) => x.step === "done").at(-1)!;
  assert.deepEqual(done.team, { started: 0, failed: ["explorer", "backend"], reason: "stopped" });
  await stopP;
  // (e) the runner answers undefined: script_failed, the session STAYS
  const g2 = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "undefined" }), team: (calls) => makeTeamSvc({ calls }) });
  const p2 = g2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["explorer"] } }, g2.P, "fp-1");
  await g2.finishDone("webui-test-1", p2);
  assert.deepEqual(g2.progress.at(-1)!.team, { started: 0, failed: ["explorer"], reason: "script_failed" }, "the runner refused: script_failed");
  assert.deepEqual(g2.progress.map((x) => x.step), ["server", "workspace", "agent", "team", "done"], "the session stays (done, not failed)");
  // (f) late: the marker still wins (reason timeout, nothing ran)
  const g3 = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "ok" }), team: (calls) => makeTeamSvc({ calls, startLate: true }) });
  const p3 = g3.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["explorer"] } }, g3.P, "fp-1");
  await g3.finishDone("webui-test-1", p3);
  assert.deepEqual(g3.progress.at(-1)!.team, { started: 0, failed: ["explorer"], reason: "timeout" }, "the late marker");
  assert.deepEqual(g3.runtime!.rec.execTeamCalls, [], "no exec for a late run");
  // (g) exit 124 (the in-container timeout): reason timeout (the 5 s grace runs on the FAKE clock)
  const g4 = mk({ runtime: (calls) => makeRuntime({ calls, execTeamResult: "timeout" }), team: (calls) => makeTeamSvc({ calls }) });
  const p4 = g4.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["explorer", "backend"] } }, g4.P, "fp-1");
  for (let i = 0; i < 3000 && g4.hub.listCount() === 0; i++) await g4.tick();
  g4.hub.emitList([summary("webui-test-1", "running")]);
  g4.hub.emitTree("webui-test-1", tree("webui-test-1"));
  let settled4 = false;
  p4.then(() => { settled4 = true; }, () => { settled4 = true; });
  for (let i = 0; i < 3000 && !settled4; i++) { g4.timers.fire(5000); g4.clock.t += 5000; await g4.tick(); }
  await p4;
  assert.equal(g4.progress.at(-1)!.team!.reason, "timeout", "124 tallies timeout");
});

test("[lc40] T6 (h): the agent cap counts the ENTRY for podman sessions (solo 1, team its size, stopped 0, a hostile 500-agent tree changes nothing), host sessions as today", async () => {
  const mkCap = (o: { teamSize?: (n: string) => number | undefined } = {}) => mk({
    runtime: (calls) => makeRuntime({ calls, mode: (name) => (name.startsWith("pod-") ? "podman" : "host"), ...(o.teamSize !== undefined ? { teamSize: o.teamSize } : {}) }),
    team: (calls) => makeTeamSvc({ calls }),
    agentCap: 12,
  });
  const counts = (n: number) => ({ idle: n, working: 0, blocked: 0, done: 0, unknown: 0 });
  const g = mkCap({ teamSize: (n) => (n === "pod-team" ? 5 : undefined) });
  g.hub.setSessions([
    summary("pod-solo", "running"), // counts 0 in the summary but the TREE would say more: use the hostile row
    summary("pod-team", "running"),
    summary("pod-stopped", "stopped"),
    summary("host-one", "running"),
  ]);
  g.hub.setSessions([
    { name: "pod-solo", state: "running", directory: "/d", counts: counts(500) }, // a hostile 500-agent tree: the entry says SOLO (1)
    { name: "pod-team", state: "running", directory: "/d", counts: counts(0) }, // the entry says 5
    { name: "pod-stopped", state: "stopped", directory: "/d", counts: counts(500) }, // stopped: 0
    { name: "host-one", state: "running", directory: "/d", counts: counts(3) }, // host: the counts as today
  ]);
  // 1 (solo) + 5 (team) + 0 (stopped) + 3 (host) = 9; two roles + the lead = 3 -> 12 fits the cap of 12
  const p = g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["explorer", "backend"] } }, g.P, "fp-1");
  await g.finishDone("webui-test-1", p);
  assert.deepEqual(g.progress.map((x) => x.step), ["server", "workspace", "agent", "team", "done"], "12 = cap: passes");
  // one over: 13 > 12 -> refuse cap, before any begin
  const g2 = mkCap({ teamSize: (n) => (n === "pod-team" ? 6 : undefined) }); // 1 + 6 + 0 + 3 = 10, + 3 = 13
  g2.hub.setSessions([
    { name: "pod-solo", state: "running", directory: "/d", counts: counts(500) },
    { name: "pod-team", state: "running", directory: "/d", counts: counts(0) },
    { name: "pod-stopped", state: "stopped", directory: "/d", counts: counts(500) },
    { name: "host-one", state: "running", directory: "/d", counts: counts(3) },
  ]);
  await assert.rejects(g2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", container: true, team: { roles: ["explorer", "backend"] } }, g2.P, "fp-1"), (e: Error) => (e as { why?: string }).why === "cap");
  assert.deepEqual(g2.runtime!.rec.beginCalls, [], "the cap fires before begin");
});

test("[lc40] T6 (i): a HOST new on a dir overlapping a container dir is refused bad_request + audit reason overlap; no overlap -> today's path", async () => {
  // overlapping (equal): refused, nothing spawned, the audit line
  const g = mk({ runtime: (calls) => makeRuntime({ calls, overlapsDir: (dir) => dir === "/home/u/dev" }) });
  await assert.rejects(g.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, g.P, "fp-1"), /bad_request/);
  assert.deepEqual(g.spawnCalls, [], "nothing spawned");
  assert.deepEqual(g.stopUnitCalls, [], "no unit");
  const refused = g.auditLines.filter((l) => l.event === "session_new_refused");
  assert.ok(refused.some((l) => (l.fields as Record<string, string | number>).reason === "overlap"), "the overlap audit line");
  // a child and a parent overlap too
  for (const cwd of ["/home/u/dev/sub", "/home/u"]) {
    const g2 = mk({ runtime: (calls) => makeRuntime({ calls, overlapsDir: () => true }) });
    g2.addDir(cwd);
    g2.enterable.add(cwd);
    await assert.rejects(g2.lc.newSession({ name: "webui-test-1", cwd }, g2.P, "fp-1"), /bad_request/, `${cwd} refuses`);
  }
  // no overlap: today's host path (a full healthy session)
  const g3 = mk({ runtime: (calls) => makeRuntime({ calls, overlapsDir: () => false }) });
  const p = g3.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, g3.P, "fp-1");
  await g3.finishDone("webui-test-1", p);
  assert.deepEqual(g3.progress.map((x) => x.step), ["server", "workspace", "agent", "done"], "no overlap: the host path");
  assert.deepEqual(g3.auditLines.filter((l) => l.event === "session_new_refused"), [], "no refusal line");
});

test("[lc102] a podman delete sets the project's state.json aside only after the runtime removed the session", async () => {
  for (const removeErr of [true, false]) {
    const cwd = realpathSync(tmpDir("lc102-c-"));
    mkdirSync(join(cwd, ".herdr-team"), { mode: 0o700 });
    const file = join(cwd, ".herdr-team", "state.json");
    writeFileSync(file, '{"session":"webui-test-1"}', { mode: 0o600 });
    const leftovers = createSessionLeftovers({ queueDir: cwd, store: { read: () => ({ ok: false, code: "missing" }) } });
    const f = mk({ runtime: (calls) => makeRuntime({ calls, removeErr, projectDir: cwd }), leftovers });
    f.runtime!.rec.modes.set("webui-test-1", "podman");
    f.runtime!.rec.containerSessions.push(cliSession("webui-test-1", false));
    const p = f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
    if (removeErr) await assert.rejects(p, /failed/);
    else await p;
    assert.equal(existsSync(file), removeErr);
    assert.equal(existsSync(`${file}.old`), !removeErr);
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("[lc102] a host delete leaves a folder alone that a container session uses, and any when the mode file is refused", async () => {
  for (const [overlap, mode, kept] of [[true, "host", true], [false, "refused", true], [false, "host", false]] as const) {
    const cwd = realpathSync(tmpDir("lc102-c-"));
    mkdirSync(join(cwd, ".herdr-team"), { mode: 0o700 });
    const file = join(cwd, ".herdr-team", "state.json");
    writeFileSync(file, '{"session":"webui-test-1"}', { mode: 0o600 });
    const leftovers = createSessionLeftovers({ queueDir: cwd, store: { read: () => ({ ok: true, record: { dir: cwd } as never }) } });
    const f = mk({ runtime: (calls) => makeRuntime({ calls, overlapsDir: () => overlap }), leftovers });
    if (mode === "refused") f.runtime!.rec.modes.set("webui-test-1", "refused");
    f.sessions.push(cliSession("webui-test-1", false));
    await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
    assert.equal(existsSync(file), kept, `${overlap} ${mode}`);
    rmSync(cwd, { recursive: true, force: true });
  }
});
