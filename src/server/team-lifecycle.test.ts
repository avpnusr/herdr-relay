// The team start in the session lifecycle (start team spec, B5b): Solo byte-identical, the
// team op under its own ceiling, the pre-flight refusals, the lead name and done.team.
// Fake cli, fake hub, fake TeamService with a controllable Run, injected timers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join2 } from "node:path";
import { execSync as shellRun } from "node:child_process";
import {
  CEILING, STEP_BUDGETS, agentsRunning, createLifecycle, teamDeadline,
  type SessionProgress,
} from "./lifecycle.ts";
import {
  OP_CEILING_MS, TEAM_EXTRA_MS, TEAM_CEILING, TEAM_MS, TEAM_MIN_MS, TEAM_KILL_MS, TEAM_GRACE_MS,
  TEAM_REFRESH_MS, TEAM_MARGIN_MS,
} from "../shared/team.ts";
import type { CliSession } from "./herdr/cli.ts";
import type { SessionSummary, SessionTree } from "../shared/protocol.ts";
import type { CatalogRole, TeamService } from "./team.ts";
import type { Run, RunResult } from "./teamrun.ts";

const tick = () => new Promise((r) => setImmediate(r));

// the rig env PATH contains NO git: the REAL pre-flight runner answers missing and skips its git step
const emptyBin = mkdtempSync(join2(tmpdir2(), "hw-nobin-"));
process.on("exit", () => { try { rmSync(emptyBin, { recursive: true, force: true }); } catch { /* gone */ } });
const REAL_TMP: string[] = []; // the real-git rows' temp projects
process.on("exit", () => { for (const d of REAL_TMP) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });
const realTmp = (): string => { const d = mkdtempSync(join2(tmpdir2(), "hw-tl-git-")); REAL_TMP.push(d); return d; };

const makeTimers = () => {
  type H = { fn: () => void; ms: number; cleared: boolean; fired: boolean };
  const pending = new Set<H>();
  return {
    setTimer: (fn: () => void, ms: number) => { const h: H = { fn, ms, cleared: false, fired: false }; pending.add(h); return h; },
    clearTimer: (h: unknown) => { (h as H).cleared = true; },
    fire: (ms: number) => { for (const h of [...pending]) if (h.ms === ms && !h.cleared && !h.fired) { h.fired = true; h.fn(); } },
    fireAll: () => { for (const h of [...pending]) if (!h.cleared && !h.fired) { h.fired = true; h.fn(); } },
  };
};

const summary = (name: string, n: number): SessionSummary => ({
  name, state: "running", directory: "/d", counts: { idle: n, working: 0, blocked: 0, done: 0, unknown: 0 },
});

// the fake TeamService with a controllable Run
interface TeamOpts {
  enabled?: boolean;
  prepareRoles?: (roles: string[]) => string[];
  /** [lc51] the catalogue's lead default the fake answers */
  leadModel?: string;
  catalogOk?: boolean;
  takeOk?: boolean;
  runOutcome?: () => { code: number | null; timedOut?: boolean; aborted?: boolean } | { late: true } | undefined;
  /** when true: abort() resolves but leaves run.result pending (the op stays in flight) */
  abortLeavesResult?: boolean;
  /** when set: start() waits for it before returning (the catalogue/trust phase) */
  startHold?: boolean;
  /** when true: the run settles ONLY at its computed deadline (timedOut), like a child that runs to its kill */
  settleAtDeadline?: boolean;
  /** when true: start() mirrors the REAL late check (endsAt - now - the post-run budget < TEAM_MIN_MS) */
  lateBelowMin?: boolean;
}
let takeId = 0; // [lc40] T5-FIX m4] the fake take tokens
const fakeTeam = (o: TeamOpts = {}) => {
  const calls: Array<[string, unknown, unknown?, unknown?]> = [];
  let releaseStart!: () => void;
  const startHeld = new Promise<void>((r) => { releaseStart = r; });
  const aborts: number[] = [];
  const run = { result: undefined as Promise<RunResult> | undefined, held: undefined as undefined | (() => void) };
  const held = { active: false, release: (): void => {} };
  const wired: { now?: () => number; armTimer?: (fn: () => void, ms: number) => unknown } = {};
  const holdRun = (): { release(): void } => {
    held.active = true;
    held.release = () => { held.active = false; const h = run.held; if (h !== undefined) h(); };
    return { release: () => held.release() };
  };
  const svc: TeamService = {
    enabled: () => o.enabled !== false,
    async catalog(): Promise<CatalogRole[] | null> { return o.catalogOk === false ? null : [{ key: "explorer", model: "m", lane: "l", available: true, persona: "explorer-persona", thinking: "high", tab: "build" }] as unknown as CatalogRole[]; },
    async prepare(roles, models) {
      calls.push(["prepare", [...roles], models]);
      if (o.catalogOk === false) return { ok: false, why: "off" };
      const out = o.prepareRoles ? o.prepareRoles([...roles]) : [...roles];
      if (out.length === 0) return { ok: false, why: "roles" }; // the real service refuses an empty selection
      const lead = models?.lead ?? o.leadModel; // the real contract: the lead is resolved HERE, once
      return { ok: true, roles: out, ...(models !== undefined ? { models } : {}), ...(lead !== undefined ? { lead } : {}) };
    },
    async leadModel() { return o.leadModel; },
    take: (fp: string) => { calls.push(["take", fp]); return o.takeOk !== false ? { fp, at: 1, id: ++takeId } : undefined; },
    refund: (token: { fp: string; at: number; id: number }) => { calls.push(["refund", token.fp]); }, // [lc40] T5-FIX m4] the token API
    async start(x) {
      if (o.settleAtDeadline && wired.now !== undefined) {
        calls.push(["start", x, x.endsAt - wired.now() - 17_000, x.runner !== undefined ? "runner" : "host"]); // (the armed deadline, for the rows)
      } else {
        calls.push(["start", x, x.runner !== undefined ? "runner" : "host"]); // [lc40] T6] the runner field is a CONTAINER-only argument
      }
      if (o.startHold) await startHeld; // the catalogue/trust phase: Stop must reach the team
      if (o.lateBelowMin === true && wired.now !== undefined && x.endsAt - wired.now() - 17_000 < 90_000) {
        return { late: true }; // the REAL marker: too late after prep (the push above already recorded the call)
      }
      const out = o.runOutcome ? o.runOutcome() : { code: 0, timedOut: false, aborted: false };
      if (out === undefined) return undefined;
      if ("late" in out) return { late: true }; // F1: 'too late after prep' is a distinct marker
      const r = { code: out.code, signal: null, timedOut: out.timedOut ?? false, aborted: out.aborted ?? false, stdout: "", truncated: false };
      // a controllable run: settles when the test releases the hold (default: at once) or aborts
      let settle!: (v: RunResult) => void;
      const promise = new Promise<RunResult>((res) => { settle = res; });
      run.held = (): void => settle(r); // the default release
      const runFn: Run = {
        result: promise,
        abort: async () => {
          aborts.push(1);
          r.aborted = true;
          r.code = null; // a killed child has no exit code (the real runner resolves null)
          if (!o.abortLeavesResult) settle(r);
          await Promise.resolve();
        },
      };
      run.result = promise;
      if (o.settleAtDeadline && wired.now !== undefined && wired.armTimer !== undefined) {
        // model the REAL contract: the child runs until endsAt - now - the 17 s post-run budget
        const deadline = x.endsAt - wired.now() - 17_000;
        wired.armTimer(() => { r.code = null; r.timedOut = true; settle(r); }, deadline);
      } else {
        queueMicrotask(() => { if (!held.active) run.held!(); }); // settle unless a test holds the run
      }
      return runFn;
    },
  };
  return { svc, calls, aborts: () => aborts.length, holdRun, releaseStart: () => releaseStart(), wire: (now: () => number, armTimer: (fn: () => void, ms: number) => unknown) => { wired.now = now; wired.armTimer = armTimer; } };
};

const mk = (o: { team?: TeamService; envPath?: string; agentCap?: number; rawEnvPath?: string } = {}) => {
  const path = o.envPath ?? emptyBin; // the pre-flight resolves git from cfg.sessionPath: emptyBin = no git (skip)
  const cfg = {
    herdrBin: "/usr/bin/herdr", systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
    sessionPath: path, sessionNamePrefix: "", teamAgentCap: o.agentCap ?? 30,
  };
  const dirs = new Set<string>(["/home/u/dev"]);
  const timers = makeTimers();
  const clock = { t: 10_000 };
  const agentCalls: Array<[string, string, string, string, number, string | undefined, string | undefined]> = [];
  const spawnCalls: string[] = [];
  const deleteCalls: string[] = [];
  const stopCalls: string[] = [];
  const stopUnitCalls: string[] = [];
  const sessions: CliSession[] = [{ name: "other", running: true, directory: "/d", socket: "/s", default: false }];
  const trees: Record<string, SessionTree | undefined> = {};
  let listHold: Promise<void> | undefined;
  let stopHold: Promise<void> | undefined;
  let runningAgents = 0; // what the hub's summaries count (the cap check reads it)
  let refreshes = 0;
  const progress: SessionProgress[] = [];
  const auditLines: Array<{ event: string; fields: Record<string, string | number>; browser?: string }> = [];
  const cli = {
    listSessions: async () => { if (listHold !== undefined) await listHold; return sessions.map((x) => ({ ...x })); },
    spawnServer: async (x: { unit: string; name: string }) => {
      spawnCalls.push(x.unit);
      sessions.push({ name: x.name, running: true, directory: "/d", socket: "/s", default: false });
      if (trees[x.name] === undefined) trees[x.name] = { name: x.name, instance: "i", workspaces: [], panes: {} }; // a test's override wins
    },
    unitState: async () => ({ active: true, mainPid: 123 }),
    stopUnit: async (_b: string, unit: string) => { stopUnitCalls.push(unit); },
    workspaceCreate: async () => ({ workspaceId: "w1", rootPane: "w1:p1" }),
    agentStart: async (bin: string, session: string, pane: string, name?: string, timeoutMs?: number, leadName?: string, _reach?: unknown, leadModel?: string) => {
      agentCalls.push([bin, session, pane, name ?? "pi", timeoutMs ?? 75_000, leadName, leadModel]);
    },
    deleteSession: async (_b: string, name: string) => { deleteCalls.push(name); },
    stopSession: async (_b: string, name: string) => { stopCalls.push(name); if (stopHold !== undefined) await stopHold; },
    unitNameFor: () => "herdr-webui-x-0123abcd.service",
  };
  const lc = createLifecycle({
    cfg,
    hub: {
      sessions: () => sessions.filter((x) => x.running).map((x) => summary(x.name, runningAgents)),
      tree: (name: string) => trees[name],
      refresh: () => { refreshes++; },
      onList: () => () => {},
      onTree: () => () => {},
    } as never,
    cli,
    fs: {
      lstat: async (p: string) => { if (dirs.has(p)) return {}; throw Object.assign(new Error("no"), { code: "ENOENT" }); },
      realpath: async (p: string) => p,
      stat: async (p: string) => { if (dirs.has(p)) return { isDirectory: () => true }; throw new Error("ENOENT"); },
      access: async () => {},
    },
    env: { HOME: "/home/u", PATH: o.rawEnvPath ?? path }, // (m-b rows: the RAW request PATH can differ from cfg.sessionPath)
    owns: async () => true,
    cgroupV2: () => true,
    ping: async () => ({ type: "pong", protocol: 22 }),
    now: () => clock.t, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    rand: () => "0123abcd",
    audit: { log: (event: string, fields?: Record<string, string | number>, browser?: string) => auditLines.push({ event, fields: fields ?? {}, browser }) },
    ...(o.team !== undefined ? { team: o.team } : {}),
  });
  const P = (p: SessionProgress) => progress.push(p);
  const runNew = async (team?: { roles: string[]; models?: Record<string, string> }, name = "webui-test-1", cwd = "/home/u/dev") => {
    const p = lc.newSession({ name, cwd, ...(team ? { team } : {}) }, P, "fp").then(() => true, (err: Error) => err.message);
    const drain2 = drain();
    void drain2;
    // drain while the op runs
    for (let i = 0; i < 900; i++) {
      timers.fire(250); // the poll loops
      if (i % 20 === 0) timers.fire(5_000); // the team step's grace
      clock.t += 250; await tick();
      if (await Promise.race([p.then(() => true, () => true), Promise.resolve(false)])) break;
    }
    return p;
  };
  const drain = async (ms = 200_000) => {
    for (let i = 0; i < ms / 250 + 8; i++) { timers.fire(250); clock.t += 250; await tick(); }
  };
  const wiredTeam = o.team as { wire?: (n: () => number, t: (fn: () => void, ms: number) => unknown) => void } | undefined;
  wiredTeam?.wire?.(() => clock.t, timers.setTimer);
  return {
    lc, cfg, timers, clock, agentCalls, spawnCalls, deleteCalls, stopCalls, stopUnitCalls, progress, auditLines, P, runNew, drain, dirs,
    holdList: (p?: Promise<void>) => { listHold = p; }, holdStop: (p?: Promise<void>) => { stopHold = p; },
    get refreshes() { return refreshes; },
    set trees(v: Record<string, SessionTree | undefined>) { for (const [k, t] of Object.entries(v)) trees[k] = t; },
    get trees() { return trees; },
    setRunning(n: number) { runningAgents = n; },
  };
};

test("constants: TEAM_MS = TEAM_EXTRA_MS, the pinned sums, the RAW remainder", () => {
  assert.equal(CEILING, OP_CEILING_MS);
  assert.equal(TEAM_MS, TEAM_EXTRA_MS);
  assert.equal(TEAM_CEILING, 330_000);
  // a team request can never carry a solo model (lifecycle refuses team + model), so its
  // worst case never includes STEP_BUDGETS.model
  const stepSum = Object.values(STEP_BUDGETS).reduce((a, b) => a + b, 0) - STEP_BUDGETS.model;
  // the pinned sum: every phase + the team minimum + the post-run costs + the catalogue
  // deadline TWICE (prepare AND start can each run it on a cache miss) + the git deadline
  assert.ok(stepSum + 30_000 + TEAM_MIN_MS + TEAM_KILL_MS + TEAM_GRACE_MS + TEAM_REFRESH_MS + TEAM_MARGIN_MS
    + 2 * 20_000 + 5_000 <= TEAM_CEILING, "everything fits the ceiling");
  assert.equal(teamDeadline(330_000, 0), 330_000 - 17_000, "a fresh op gets almost all of it");
  // the RAW remainder (no floor): the caller skips below TEAM_MIN_MS
  assert.equal(teamDeadline(0, 100_000), -100_000 - 17_000, "no floor: a raw (negative) remainder");
  assert.ok(teamDeadline(330_000, 240_000) < TEAM_MIN_MS, "an over-run op falls below the minimum");
  assert.equal(agentsRunning([summary("a", 2), summary("b", 3)]), 5);
});

test("Solo is byte-identical: no team touch, no leadName", async () => {
  const t = fakeTeam();
  const f = mk({ team: t.svc });
  assert.equal(await f.runNew(), true);
  assert.deepEqual(f.progress.map((p) => p.step), ["server", "workspace", "agent", "done"]);
  assert.equal("team" in f.progress.at(-1)!, false, "done has no team key");
  assert.equal(f.agentCalls[0]![5], undefined, "no leadName");
  assert.equal(f.agentCalls[0]![3], "pi", "a solo agent keeps the herdr name pi");
  assert.equal(t.calls.length, 0, "the team service is never touched");
});

test("the happy team: leadName <name>.lead, canonical roles, the team step, done.team, the audit", async () => {
  const t = fakeTeam({ prepareRoles: (r) => ["explorer", "backend", "tests"].filter((k) => r.includes(k)) });
  const f = mk({ team: t.svc });
  assert.equal(await f.runNew({ roles: ["tests", "explorer", "backend"] }), true);
  assert.deepEqual(f.progress.map((p) => p.step), ["server", "workspace", "agent", "team", "done"]);
  assert.equal(f.agentCalls[0]![5], "webui-test-1.lead", "the lead name");
  assert.equal(f.agentCalls[0]![3], "lead", "the team lead's herdr agent is named lead");
  const start = t.calls.find((c) => c[0] === "start")![1] as unknown as { name: string; dir: string; roles: string[]; endsAt: number; leadPane?: string };
  assert.equal(start.name, "webui-test-1");
  assert.equal(start.dir, "/home/u/dev");
  assert.deepEqual(start.roles, ["explorer", "backend", "tests"], "canonical (catalogue) order");
  assert.ok(start.endsAt > 0 && Number.isFinite(start.endsAt), "the op end travels to start (the child deadline is derived there)");
  assert.equal(start.leadPane, "w1:p1", "the host team start gets the lead's root pane");
  assert.deepEqual(f.progress.at(-1)!.team, { started: 3, failed: [] });
  assert.equal(f.refreshes, 1, "only waitDone's own seed refresh: the team step adds none on success");
  const line = f.auditLines.find((l) => l.event === "team_start")!;
  assert.ok(line.fields.workers === 3 && line.fields.started === 3 && line.fields.failed === 0 && line.fields.reason === "none" && line.fields.roles === "explorer,backend,tests", "the fixed fields");
  assert.equal("container" in line.fields, false, "[lc40] T6] a HOST team_start has NO container key (byte for byte)");
  assert.equal(line.browser, "fp");
  const startCall = t.calls.find((c) => c[0] === "start")![2];
  assert.equal(startCall, "host", "[lc40] T6] a host start carries NO runner");
});

test("partial: exit 1, refresh + grace, the tally from the tree", async () => {
  const t = fakeTeam({ runOutcome: () => ({ code: 1 }) });
  const f = mk({ team: t.svc });
  // the tree shows 2 of 3 roles as pane agentNames
  f.trees = {
    "webui-test-1": {
      name: "webui-test-1", instance: "i", workspaces: [],
      panes: { "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", agentName: "explorer", cwd: "/", title: "" }, "w1:p2": { paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", agentName: "tests", cwd: "/", title: "" } },
    } as SessionTree,
  };
  assert.equal(await f.runNew({ roles: ["explorer", "backend", "tests"] }), true, "the op still ends done");
  assert.equal(f.refreshes, 2, "the seed plus the team step's refresh");
  assert.equal(f.deleteCalls.length, 0, "never a cleanup");
  assert.deepEqual(f.progress.at(-1)!.team, { started: 2, failed: ["backend"], reason: "script_failed" });
});

test("timeout, start refusing (undefined) and throwing: script_failed, the op still done", async () => {
  const t1 = fakeTeam({ runOutcome: () => ({ code: null, timedOut: true }) });
  const f1 = mk({ team: t1.svc });
  assert.equal(await f1.runNew({ roles: ["backend"] }), true);
  assert.deepEqual(f1.progress.at(-1)!.team, { started: 0, failed: ["backend"], reason: "timeout" });
  const t2 = fakeTeam({ runOutcome: () => undefined });
  const f2 = mk({ team: t2.svc });
  assert.equal(await f2.runNew({ roles: ["backend"] }), true);
  assert.deepEqual(f2.progress.at(-1)!.team, { started: 0, failed: ["backend"], reason: "script_failed" });
  const t3 = fakeTeam();
  t3.svc.start = async () => { throw new Error("boom"); };
  const f3 = mk({ team: t3.svc });
  assert.equal(await f3.runNew({ roles: ["backend"] }), true, "the team step never throws");
  assert.deepEqual(f3.progress.at(-1)!.team, { started: 0, failed: ["backend"], reason: "script_failed" });
});

test("the refusals: each fails with the code and the why, the session never spawns", async () => {
  // a) no service / disabled
  for (const [svc, expectCode, expectWhy] of [
    [undefined, "bad_request", "off"],
  ] as const) {
    const f = mk(svc !== undefined ? { team: fakeTeam(svc).svc } : {});
    const msg = await f.runNew({ roles: ["explorer"] });
    assert.equal(msg, expectCode, "the op refuses with the code");
    assert.equal(f.progress.at(-1)!.code, expectCode);
    assert.equal(f.progress.at(-1)!.why, expectWhy);
    assert.equal(f.spawnCalls.length, 0, "nothing spawned");
  }
  // b) prepare not ok (roles)
  const fB = mk({ team: fakeTeam({ prepareRoles: () => [] }).svc });
  assert.equal(await fB.runNew({ roles: ["nonesuch"] }), "bad_request");
  assert.equal(fB.progress.at(-1)!.why, "roles");
  assert.equal(fB.spawnCalls.length, 0);
  // c) the rate (take false)
  const fC = mk({ team: fakeTeam({ takeOk: false }).svc });
  assert.equal(await fC.runNew({ roles: ["explorer"] }), "limit");
  assert.equal(fC.progress.at(-1)!.why, "rate");
  assert.equal(fC.spawnCalls.length, 0);
  // d) a 42-char name with a team
  const fD = mk({ team: fakeTeam().svc });
  const dMsg = await fD.runNew({ roles: ["explorer"] }, "a".repeat(42));
  assert.equal(dMsg, "bad_request");
  assert.equal(fD.progress.at(-1)!.why, "name");
  assert.equal(fD.spawnCalls.length, 0);
  // e) a dir with a space with a team
  const fE = mk({ team: fakeTeam().svc });
  fE.dirs.add("/home/u/dev x"); // the dir EXISTS: only the team path rule refuses it
  const eMsg = await fE.runNew({ roles: ["explorer"] }, "webui-test-1", "/home/u/dev x");
  assert.equal(eMsg, "bad_request");
  assert.equal(fE.progress.at(-1)!.why, "path");
  assert.equal(fE.spawnCalls.length, 0);
});

test("a rate refusal consumes no budget slot: the service's take is called exactly once", async () => {
  const t = fakeTeam({ takeOk: false });
  const f = mk({ team: t.svc });
  assert.equal(await f.runNew({ roles: ["explorer"] }), "limit");
  assert.equal(t.calls.filter((c) => c[0] === "take").length, 1);
  assert.equal(t.calls.filter((c) => c[0] === "start").length, 0);
});

test("the ceiling: a team op runs under 330 s, Solo and start/delete under 150 s", async () => {
  // pinned by the constants; the behavioural row (a team op failing only at 330 s) needs the fake timers of the whole op
  assert.equal(CEILING, 150_000);
  assert.equal(TEAM_CEILING, 330_000);
  assert.equal(TEAM_CEILING, CEILING + TEAM_MS);
});

// --- B5c: the kill switch (teamAbort, the Stop bypass, cancelTeams, closing, the ceiling) ---------

test("Stop during the team step: the abort runs, the op ends done reason stopped, no cleanup, a Stop for a non-team op is busy", async () => {
  const t = fakeTeam();
  const f = mk({ team: t.svc });
  let stopped = false;
  const held = t.holdRun(); // hold BEFORE the op: the fake run settles ONLY through the abort
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer", "backend"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  // wait for the team run to start (the fake service's start call)
  const untilStart = async () => {
    for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; }
    return false;
  };
  assert.ok(await untilStart(), "the team run started");
  void held;
  for (let i = 0; i < 5; i++) await tick();
  const stopP = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => "stop-err:" + e.message);
  await tick(); await tick();
  assert.equal(t.aborts(), 1, "abort ran exactly once");
  // two Stops during one team step: the SECOND answers busy (the abort is done, the name is still inFlight via the op)
  const stop2 = await f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message).catch((e) => e.message);
  assert.ok(stop2 === "busy" || stop2 === "limit", `the second Stop answers busy or the cooldown, got ${stop2}`);
  const msg = await op;
  assert.equal(msg, "done", "the new-session op ends done");
  const done = f.progress.filter((p) => p.step === "done").at(-1)!;
  assert.deepEqual(done.team, { started: 0, failed: ["explorer", "backend"], reason: "stopped" });
  assert.equal(f.deleteCalls.length, 0, "never a delete");
  assert.equal(f.stopUnitCalls.length, 0, "never a unit cleanup");
  await stopP.then((v) => { stopped = v === "stop-ok"; });
  assert.ok(stopped, "the Stop resolved after the abort");
  // a Stop for an in-flight NON-team op is still busy
  const f2 = mk({ team: fakeTeam().svc });
  let releaseList!: () => void;
  f2.holdList(new Promise<void>((r) => { releaseList = r; }));
  const busyOp = f2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f2.P, "fp").then(() => "done", (e) => (e as Error).message);
  await tick();
  const busy = await f2.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  assert.equal(busy, "busy", "a NON-team op keeps Stop busy");
  releaseList();
  void busyOp.then(() => {});
});

test("cancelTeams aborts every registered start; closing fires it BEFORE waitIdle; the ceiling aborts a registered start", async () => {
  const t = fakeTeam();
  const f = mk({ team: t.svc });
  const held = t.holdRun(); // hold before the op: only the abort can settle the run
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart());
  void held;
  for (let i = 0; i < 5; i++) await tick();
  await f.lc.cancelTeams();
  assert.equal(t.aborts(), 1, "cancelTeams aborted the registered start");
  assert.equal(await op, "done");
  assert.deepEqual(f.progress.filter((p) => p.step === "done").at(-1)!.team, { started: 0, failed: ["explorer"], reason: "stopped" });
});

test("a marker string in the fake run's stderr never appears in any audit line, progress or console", async () => {
  const t = fakeTeam({ runOutcome: () => ({ code: 1 }) });
  const f = mk({ team: t.svc });
  f.trees = {};
  await f.runNew({ roles: ["explorer"] });
  const text = JSON.stringify({ audits: f.auditLines, progress: f.progress });
  assert.ok(!text.includes("TEAM-MARKER-77"), "no script output anywhere");
  void 0;
});

// --- B5c-fix: the bypass Stop must not release the op's inFlight entry ----------------------------

test("the bypass Stop keeps the op's entry: busy (not limit) past the cooldown, Start/Delete/New busy, then free", async () => {
  const t = fakeTeam({ abortLeavesResult: true });
  const f = mk({ team: t.svc });
  f.holdList(undefined);
  const held = t.holdRun();
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart(), "the team run started");
  void held;
  for (let i = 0; i < 5; i++) await tick(); // the team step's teamAbort.set runs in a continuation
  // the bypass Stop resolves (the abort resolved, the result is still held)
  const stop1 = await f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  assert.equal(stop1, "stop-ok");
  assert.equal(f.stopCalls.length, 1, "exactly one cli.stopSession");
  // advance PAST the cooldown: the entry must still hold the name
  f.clock.t += 2_000 + 1_000; // past COOLDOWN_MS (2 s)
  const stop2 = await f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  assert.equal(stop2, "busy", "the op's entry survives the bypass: busy, not limit");
  assert.equal(f.stopCalls.length, 1, "no second cli.stopSession");
  // Start / Delete / New for the name answer busy
  assert.equal(await f.lc.startSession("webui-test-1", f.P, "fp").then(() => "start-ok", (e) => e.message), "busy");
  assert.equal(await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp").then(() => "del-ok", (e) => e.message), "busy");
  assert.equal(await f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp").then(() => "new-ok", (e) => e.message), "busy");
  // release the run: the op settles, the name is free again
  held.release();
  assert.equal(await op, "done");
  f.clock.t += 2_000 + 1_000; // past the stop cooldown the bypass armed
  const stop3 = await f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  assert.equal(stop3, "stop-ok", "the name is free again after the op settles");
  assert.equal(f.stopCalls.length, 2, "the later Stop reaches cli.stopSession");
});

test("two overlapping Stops during the team step: abort once, cli.stopSession exactly once", async () => {
  const t = fakeTeam({ abortLeavesResult: true });
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart());
  void held;
  for (let i = 0; i < 5; i++) await tick();
  const s1 = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  const s2 = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  const [r1, r2] = await Promise.all([s1, s2]);
  assert.ok([r1, r2].includes("stop-ok"), `one of the Stops proceeds, got ${r1}/${r2}`);
  assert.ok([r1, r2].some((x) => x === "busy"), `the other answers busy, got ${r1}/${r2}`);
  assert.equal(t.aborts(), 1, "abort ran exactly once");
  assert.equal(f.stopCalls.length, 1, "cli.stopSession exactly once");
  held.release();
  assert.equal(await op, "done");
});

// --- B5-gitfix: the lifecycle's pre-flight runs the REAL git (no seam) ---------------------------

test("the lifecycle pre-flight refuses a TRACKED .herdr-team with a real git (no seam): why tracked, nothing spawned", async () => {
  const dir = realTmp();
  mkdirSync(join2(dir, ".herdr-team"));
  writeFileSync(join2(dir, ".herdr-team", "board.md"), "x");
  shellRun("git init -q", { cwd: dir });
  shellRun("git add -f .herdr-team/board.md", { cwd: dir });
  const t = fakeTeam();
  const f = mk({ team: t.svc, envPath: process.env.PATH });
  f.dirs.add(dir);
  const msg = await (async () => {
    try { await f.lc.newSession({ name: "webui-test-1", cwd: dir, team: { roles: ["explorer"] } }, f.P, "fp"); return "done"; } catch (e) { return (e as Error).message; }
  })();
  assert.equal(msg, "bad_request");
  assert.equal(f.progress.at(-1)!.why, "tracked", "the REAL git check fired: tracked");
  assert.equal(f.spawnCalls.length, 0, "the server was never spawned");
  assert.equal(t.calls.filter((c) => c[0] === "start").length, 0, "the team script never ran");
});

test("the lifecycle pre-flight passes a real non-repo dir with a real git", async () => {
  const dir = realTmp();
  mkdirSync(join2(dir, ".herdr-team"));
  const t = fakeTeam();
  const f = mk({ team: t.svc, envPath: process.env.PATH });
  f.dirs.add(dir);
  const msg = await (async () => {
    try { await f.lc.newSession({ name: "webui-test-1", cwd: dir, team: { roles: ["explorer"] } }, f.P, "fp"); return "done"; } catch (e) { return (e as Error).message; }
  })();
  assert.equal(msg, "done");
  assert.ok(t.calls.some((c) => c[0] === "start"), "the team start ran: the pre-flight passed the clean dir");
});

// --- B-stopfix: M2 + m1-m4 (rows that fail on the current code) -----------------------------------

test("M2: a Stop refused for any reason NEVER calls abort; Stop(A) then within 2 s Stop(B) stops B's team", async () => {
  // Stop(A): A's own stop arms lastOpAt; within 2 s a Stop of B during B's team step must STILL kill B's team
  const fA = mk({ team: fakeTeam().svc });
  fA.dirs.add("/home/u/dev");
  // a plain non-team Stop that completes (arming the cooldown): use a plain lifecycle stop on a session
  await fA.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "ok", (e) => e.message);
  const t = fakeTeam();
  const f = mk({ team: t.svc });
  // first Stop on this lifecycle (not a team op): the cli stop runs, cooldown armed
  await f.lc.stopSession("other", "other", "fp").then(() => "ok", (e) => e.message);
  f.clock.t += 2_000; // past the op cooldown the first Stop armed
  const held = t.holdRun();
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart(), "B's team step started");
  for (let i = 0; i < 5; i++) await tick();
  void held;
  // the second Stop is inside the cooldown: the kill switch must STILL work (M2)
  const stop = await f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  assert.equal(stop, "stop-ok", "the kill switch bypasses the cooldown");
  assert.equal(t.aborts(), 1, "the abort ran");
  assert.equal(f.stopCalls.filter((x) => x === "webui-test-1").length, 1, "cli.stopSession ran for B");
  assert.equal(await op, "done");
  assert.equal(f.progress.filter((p) => p.step === "done").at(-1)?.team?.reason, "stopped", "B ended stopped");
  // a Stop refused for any reason never aborts: a third Stop right after (the entry released by the op settle, cooldown armed by the second Stop)
  f.clock.t += 3_000; // past the op-settle cooldown, into the stop cooldown armed by stop 2
  const abortsBefore = t.aborts();
  const refused = await f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  void refused; // (whatever it answers - it must not abort)
  assert.equal(t.aborts(), abortsBefore, "no new abort from the refused Stop");
});

test("m2: cancelTeams while start() is in its catalogue/trust phase aborts the Run at once", async () => {
  const t = fakeTeam({ startHold: true });
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  void held;
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart(), "start() is held in the catalogue phase");
  for (let i = 0; i < 5; i++) await tick();
  const cancelled = f.lc.cancelTeams();
  await tick(); await tick();
  t.releaseStart(); // start() returns the Run now: it must be aborted at once
  await cancelled;
  assert.equal(await op, "done");
  assert.equal(f.progress.filter((p) => p.step === "done").at(-1)?.team?.reason, "stopped");
});

test("m2: Stop during start()'s catalogue phase also aborts", async () => {
  const t = fakeTeam({ startHold: true });
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  void held;
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart());
  for (let i = 0; i < 5; i++) await tick();
  const stopP = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  await tick(); await tick();
  t.releaseStart();
  await stopP;
  assert.equal(await op, "done");
  assert.equal(f.progress.filter((p) => p.step === "done").at(-1)?.team?.reason, "stopped");
});

test("m3: after the bypass abort the Stop OWNS the name: Start/Delete during a slow cli.stopSession answer busy", async () => {
  const t = fakeTeam(); // the abort settles the run -> the op settles -> the Stop takes the entry
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart());
  void held;
  for (let i = 0; i < 5; i++) await tick();
  let releaseStop!: () => void;
  f.holdStop(new Promise<void>((r) => { releaseStop = r; }));
  const stopP = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  await tick(); await tick(); await tick();
  // the Stop owns the name now (the op settled during the abort): Start/Delete/New answer busy
  assert.equal(await f.lc.startSession("webui-test-1", f.P, "fp").then(() => "start-ok", (e) => e.message), "busy");
  assert.equal(await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp").then(() => "del-ok", (e) => e.message), "busy");
  assert.equal(await f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp").then(() => "new-ok", (e) => e.message), "busy");
  releaseStop();
  assert.equal(await stopP, "stop-ok");
  assert.equal(await op, "done");
});

test("m4: the agent cap comes from cfg.teamAgentCap (0 = off, custom 40)", async () => {
  // cap 40 with 30+3+1 = 34 running + roles + lead -> passes; 34+1 refused
  const t = fakeTeam();
  const f = mk({ team: t.svc, agentCap: 40 });
  f.setRunning(30);
  const r = await f.runNew({ roles: ["explorer", "backend", "tests"] });
  assert.equal(r, true, "30 running + 3 roles + 1 lead = 34 <= 40: passes");
  const t2 = fakeTeam();
  const f2 = mk({ team: t2.svc, agentCap: 0 });
  f2.setRunning(999);
  const r2 = await f2.runNew({ roles: ["explorer", "backend", "tests"] });
  assert.equal(r2, true, "0 = the resource guard is off");
  // exactly the cap: 36 running + 3 + 1 = 40 passes; 37 + 3 + 1 = 41 refused
  const t3 = fakeTeam();
  const f3 = mk({ team: t3.svc, agentCap: 40 });
  f3.setRunning(36);
  const r3 = await f3.runNew({ roles: ["explorer", "backend", "tests"] });
  assert.equal(r3, true, "exactly 40: passes");
  const t4 = fakeTeam();
  const f4 = mk({ team: t4.svc, agentCap: 40 });
  f4.setRunning(37);
  const r4 = await f4.runNew({ roles: ["explorer", "backend", "tests"] });
  assert.equal(r4, "limit");
  assert.equal(f4.progress.at(-1)!.why, "cap");
  assert.equal(f4.spawnCalls.length, 0, "nothing spawned");
});

// --- C-cleanups: the ceiling parameter, the deadline skip, the tally for timedOut/stopped ------

test("the ceiling: a team op fires no failed at 150 s and failed:timeout at 330 s; Solo still fails at 150 s", async () => {
  const t = fakeTeam({ startHold: true }); // hold start(): the op is mid-flight when the ceiling fires
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  void held;
  const prog: SessionProgress[] = [];
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, (x) => prog.push(x), "fp").then(() => "done", (e) => e.message);
  // drive the op to its team step
  for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) break; }
  assert.ok(t.calls.some((c) => c[0] === "start"), "the op reached start()");
  for (let i = 0; i < 5; i++) await tick();
  // 150 s: a TEAM op must NOT have failed yet (its ceiling is 330 s)
  f.clock.t += 150_000;
  f.timers.fire(150_000);
  await tick(); await tick();
  assert.equal(prog.some((x) => x.step === "failed"), false, "150 s: no failed for a team op");
  // 330 s: the ceiling fires
  f.clock.t += 180_000;
  f.timers.fire(330_000);
  const settled = await Promise.race([p.then((v) => v), new Promise((r) => setTimeout(() => r("PENDING"), 500))]);
  assert.equal(settled, "timeout", "330 s: failed timeout");
  assert.equal(prog.filter((x) => x.step === "failed").at(-1)?.code, "timeout");
  t.releaseStart(); // start() returns the Run: cancelled -> the abort runs now
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.aborts(), 1, "the ceiling aborted the registered team start");
  void settled;

  // a Solo op still runs under CEILING (150 s): its ceiling is CEILING, not TEAM_CEILING - pinned by the constants above
});

test("teamDeadline returns the RAW remainder; start() refuses below TEAM_MIN_MS with the late marker (reason timeout)", async () => {
  // rows of the deadline: a fresh op, the worst case before the team step, an over-run
  const end = 330_000;
  assert.ok(teamDeadline(end, 0) >= TEAM_MIN_MS, "a fresh op has room");
  const worst = end - 150_000; // the worst case before the team step (the solo ceiling worth of steps)
  assert.ok(teamDeadline(end, worst) >= TEAM_MIN_MS, "the worst-case still has the minimum");
  const tooOld = end - 80_000; // now so late that only ~63 s remain: below the minimum
  assert.ok(teamDeadline(end, tooOld) < TEAM_MIN_MS, "an over-run op: below the minimum");
  // the caller no longer pre-skips (F1): start() is CALLED, refuses below the minimum itself
  // with the late marker, and the team step reports reason timeout. The fake mirrors the
  // REAL check (endsAt - now - the post-run budget < TEAM_MIN_MS) on the injected clock.
  const t = fakeTeam({ lateBelowMin: true });
  const f = mk({ team: t.svc });
  t.wire(() => f.clock.t, f.timers.setTimer);
  let releaseList!: () => void;
  f.holdList(new Promise<void>((r) => { releaseList = r; }));
  const prog: SessionProgress[] = [];
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, (x) => prog.push(x), "fp").then(() => "done", (e) => e.message);
  await tick(); await tick();
  f.clock.t += 250_000; // now is far past the point where the deadline falls below the minimum
  releaseList();
  const r = await p;
  assert.equal(r, "done");
  assert.equal(t.calls.filter((c) => c[0] === "start").length, 1, "start IS called: the decision is start()'s, on the clock it runs under");
  assert.deepEqual(prog.filter((x) => x.step === "done").at(-1)?.team, { started: 0, failed: ["explorer"], reason: "timeout" });
});

test("the tally for timedOut and stopped also refreshes and reads the tree", async () => {
  // timedOut: the tree shows 2 of 3 -> failed [third]; no grace wait (unlike script_failed)... grace for timedOut per the review
  const t = fakeTeam({ runOutcome: () => ({ code: null, timedOut: true }) });
  const f = mk({ team: t.svc });
  f.trees = {
    "webui-test-1": {
      name: "webui-test-1", instance: "i", workspaces: [],
      panes: {
        "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", agentName: "explorer", cwd: "/", title: "" },
        "w1:p2": { paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", agentName: "backend", cwd: "/", title: "" },
      },
    } as SessionTree,
  };
  assert.equal(await f.runNew({ roles: ["explorer", "backend", "tests"] }), true);
  const done = f.progress.filter((p) => p.step === "done").at(-1)!;
  assert.deepEqual(done.team, { started: 2, failed: ["tests"], reason: "timeout" }, "timedOut: 2 of 3 present -> failed [tests]");
  assert.ok(f.refreshes >= 2, "the timedOut tally refreshed");
  // stopped: the tree shows 1 of 2 -> failed [other]
  const t2 = fakeTeam({ abortLeavesResult: false });
  // stopped comes from the abort path: hold the run, Stop, the abort settles it
  const f2 = mk({ team: t2.svc });
  const held = t2.holdRun();
  const prog: SessionProgress[] = [];
  const op = f2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer", "backend"] } }, (x) => prog.push(x), "fp").then(() => "done", (e) => e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f2.timers.fire(250); f2.clock.t += 250; await tick(); await tick(); if (t2.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart());
  void held;
  for (let i = 0; i < 5; i++) await tick();
  f2.trees = {
    "webui-test-1": {
      name: "webui-test-1", instance: "i", workspaces: [],
      panes: { "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", agentName: "explorer", cwd: "/", title: "" } },
    } as SessionTree,
  };
  const stop = f2.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  await tick(); await tick(); await tick();
  await stop;
  assert.equal(await op, "done");
  assert.deepEqual(prog.filter((p) => p.step === "done").at(-1)?.team, { started: 1, failed: ["backend"], reason: "stopped" }, "stopped: 1 of 2 present -> failed [backend]");
  assert.ok(f2.refreshes >= 1, "the stopped tally refreshed");
});

// --- B5-last: the child deadline keeps the post-run budget; the git runner fail-closed ------

test("N1: a Run that settles at its deadline leaves the op done (reason timeout), not failed", async () => {
  const t = fakeTeam({ settleAtDeadline: true });
  const f = mk({ team: t.svc });
  t.wire(() => f.clock.t, f.timers.setTimer); // (mk wires o.team; the wrapper t carries .wire)
  let releaseList!: () => void;
  f.holdList(new Promise<void>((r) => { releaseList = r; }));
  const prog: SessionProgress[] = [];
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, (x) => prog.push(x), "fp").then(() => "done", (e) => e.message);
  await tick(); await tick();
  f.clock.t += 60_000;
  releaseList();
  // the child deadline (endsAt - now - the 17 s post-run budget) fires BEFORE the op ceiling
  const ENDS_AT = 10_000 + 330_000; // the rig's op start + TEAM_CEILING
  const NOW = 10_000 + 60_000; // the pre-team part took 60 s of clock
  for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) break; } // drive to the team step
  assert.ok(t.calls.some((c) => c[0] === "start"), "the run started");
  // the armed child deadline (endsAt - now - the post-run budget) from the FAKE's own computation
  const armed = (t.calls.find((c) => c[0] === "start")![2] as number);
  assert.ok(armed + 17_000 <= ENDS_AT - NOW, "the child deadline keeps the post-run budget (fired before the ceiling)");
  f.clock.t += armed; // advance to the child's deadline
  f.timers.fire(armed); // the child's OWN deadline fires (not the op ceiling at 330_000)
  f.timers.fire(5_000); await tick(); f.timers.fire(5_000); // the grace (a 5 s timer) before the tally
  await tick(); await tick(); await tick();
  const r = await p;
  assert.equal(r, "done", "the op ends done: the child deadline keeps the post-run budget");
  assert.deepEqual(prog.filter((x) => x.step === "done").at(-1)?.team, { started: 0, failed: ["explorer"], reason: "timeout" });
  assert.equal(prog.some((x) => x.step === "failed"), false, "no failed: the ceiling did not fire before the child's own deadline");
});

test("N1: the pinned child deadline plus the post-run costs never exceed the op end", () => {
  const OP_START = 10_000;
  const ENDS_AT = OP_START + 330_000;
  for (const prepSpend of [0, 20_000, 60_000, 150_000]) {
    const now = OP_START + prepSpend;
    const deadline = ENDS_AT - now - (TEAM_KILL_MS + TEAM_GRACE_MS + TEAM_REFRESH_MS + TEAM_MARGIN_MS);
    assert.ok(deadline + TEAM_KILL_MS + TEAM_GRACE_MS + TEAM_REFRESH_MS + TEAM_MARGIN_MS <= ENDS_AT - OP_START, `prep ${prepSpend}: the post-run budget is kept`);
  }
});

test("m-c: a Stop during start() reaches cli.stopSession only after the spawned run is gone", async () => {
  const t = fakeTeam({ startHold: true });
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  void held;
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart(), "start() is held in the catalogue phase");
  for (let i = 0; i < 5; i++) await tick();
  const stopP = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(f.stopCalls.length, 0, "no cli.stopSession while start() has not returned");
  t.releaseStart(); // start() returns the Run: the abort settles first, THEN cli.stopSession
  assert.equal(await stopP, "stop-ok");
  assert.equal(f.stopCalls.length, 1, "cli.stopSession ran once, after the run was aborted");
  assert.equal(t.aborts(), 1, "the abort ran once");
  held.release();
  assert.equal(await op, "done");
  assert.equal(f.progress.filter((p) => p.step === "done").at(-1)?.team?.reason, "stopped");
});

test("m-d: a Stop AFTER a cancelled start reuses the SAME entry: no second abort, no second cli.stopSession", async () => {
  const t = fakeTeam({ startHold: true, abortLeavesResult: true }); // the run stays in flight until released
  const f = mk({ team: t.svc });
  const held = t.holdRun();
  void held;
  const op = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer"] } }, f.P, "fp").then(() => "done", (e) => "err:" + e.message);
  const untilStart = async () => { for (let i = 0; i < 3000; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); await tick(); if (t.calls.some((c) => c[0] === "start")) return true; } return false; };
  assert.ok(await untilStart(), "start() is held in the catalogue phase");
  for (let i = 0; i < 5; i++) await tick();
  let releaseStop!: () => void;
  f.holdStop(new Promise<void>((r) => { releaseStop = r; })); // the FIRST Stop's cli.stopSession stays in flight
  const s1 = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message);
  await tick(); await tick();
  t.releaseStart(); // the cancelled start returns the run: the first Stop aborts it through the entry
  for (let i = 0; i < 10; i++) await tick();
  f.clock.t += 2_500; // past the Stop cooldown (a limit answer would hide the real one)
  const s2 = f.lc.stopSession("webui-test-1", "webui-test-1", "fp").then(() => "stop-ok", (e) => e.message); // a LATER Stop
  await tick(); await tick(); await tick();
  assert.equal(t.aborts(), 1, "the abort ran once: the LATER Stop reused the entry, never a fresh registration");
  assert.equal(f.stopCalls.length, 1, "cli.stopSession exactly once: the later Stop answers busy behind the first");
  assert.equal(await s2, "busy", "the later Stop is busy: the entry was never re-registered");
  releaseStop();
  assert.equal(await s1, "stop-ok");
  held.release(); // settle the run: the tally and the op finish
  assert.equal(await op, "done");
});

test("m-b: the pre-flight resolves git from cfg.sessionPath (teamEnv), never the raw request env PATH", async () => {
  const dir = realTmp();
  mkdirSync(join2(dir, ".herdr-team"));
  writeFileSync(join2(dir, ".herdr-team", "board.md"), "x");
  shellRun("git init -q", { cwd: dir });
  shellRun("git add -f .herdr-team/board.md", { cwd: dir }); // a TRACKED repo: a real git must refuse it
  const t = fakeTeam();
  // cfg.sessionPath = emptyBin (NO git): the check is skipped EVEN THOUGH the raw env PATH has git
  const f = mk({ team: t.svc, envPath: emptyBin, rawEnvPath: process.env.PATH });
  f.dirs.add(dir);
  const msg = await (async () => {
    try { await f.lc.newSession({ name: "webui-test-1", cwd: dir, team: { roles: ["explorer"] } }, f.P, "fp"); return "done"; } catch (e) { return (e as Error).message; }
  })();
  assert.equal(msg, "done", "the pre-flight used teamEnv: no git on the VETTED path -> skipped, the raw env PATH never reached it");
  assert.ok(t.calls.some((c) => c[0] === "start"), "the team start ran");
  assert.equal(f.progress.some((p) => p.why === "tracked"), false, "the tracked repo was never checked against the raw env PATH");
});

// --- B5-final: F1 -- the late marker is the ONLY 'too late' timeout; a refusal is script_failed ---

test("F1: start -> { late: true } reports reason timeout; start -> undefined stays script_failed", async () => {
  const t1 = fakeTeam({ runOutcome: () => ({ late: true }) });
  const f1 = mk({ team: t1.svc });
  assert.equal(await f1.runNew({ roles: ["backend"] }), true);
  assert.deepEqual(f1.progress.at(-1)!.team, { started: 0, failed: ["backend"], reason: "timeout" }, "the late marker is a timeout, never script_failed");
  const t2 = fakeTeam({ runOutcome: () => undefined });
  const f2 = mk({ team: t2.svc });
  assert.equal(await f2.runNew({ roles: ["backend"] }), true);
  assert.deepEqual(f2.progress.at(-1)!.team, { started: 0, failed: ["backend"], reason: "script_failed" }, "a refusal is script_failed, whatever the clock");
});

// --- [lc51] T4: the models flow through the lifecycle ----------------------------------------------

test("[lc51] the team request's models flow: prepare got them, start got the canonical ones, agentStart the lead model, the audit gains them", async () => {
  const t = fakeTeam({ prepareRoles: (r) => ["explorer", "backend"].filter((k) => r.includes(k)) });
  const f = mk({ team: t.svc });
  const models = { backend: "ollama-cloud/glm-5.3", lead: "claude-bridge/claude-opus-5-5" };
  assert.equal(await f.runNew({ roles: ["backend", "explorer"], models }), true);
  assert.deepEqual(f.progress.map((p) => p.step), ["server", "workspace", "agent", "team", "done"]);
  const prep = t.calls.find((c) => c[0] === "prepare")!;
  assert.deepEqual(prep[2], models, "prepare got the requested models");
  const start = t.calls.find((c) => c[0] === "start")![1] as unknown as { roles: string[]; models?: Record<string, string> };
  assert.deepEqual(start.models, models, "start got the canonical models (the fake echoes them)");
  assert.equal(f.agentCalls[0]![5], "webui-test-1.lead", "the lead name");
  assert.equal(f.agentCalls[0]![6], "claude-bridge/claude-opus-5-5", "agentStart got models.lead");
  const line = f.auditLines.find((l) => l.event === "team_start")!;
  assert.equal(line.fields.models, "backend=ollama-cloud/glm-5.3,lead=claude-bridge/claude-opus-5-5", "roles order, lead last");
  // without models: agentStart falls back to the catalogue's lead default; no models field
  const t2 = fakeTeam({ leadModel: "ollama-cloud/glm-5.3" });
  const f2 = mk({ team: t2.svc });
  assert.equal(await f2.runNew({ roles: ["backend"] }), true);
  assert.equal(f2.agentCalls[0]![6], "ollama-cloud/glm-5.3", "the catalogue's lead default rides");
  const line2 = f2.auditLines.find((l) => l.event === "team_start")!;
  assert.equal("models" in line2.fields, false, "no models field without overrides");
  // an old script (leadModel undefined): no --model at all
  const t3 = fakeTeam();
  const f3 = mk({ team: t3.svc });
  assert.equal(await f3.runNew({ roles: ["backend"] }), true);
  assert.equal(f3.agentCalls[0]![6], undefined, "an old script: no lead model");
});

test("[lc51] a prepare 'model' refusal: bad_request why model BEFORE take, no unit, no budget", async () => {
  const t = fakeTeam();
  t.svc.prepare = async () => ({ ok: false as const, why: "model" as const });
  const f = mk({ team: t.svc });
  const err = (await f.runNew({ roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" } })) as string;
  assert.equal(err, "bad_request");
  assert.equal(f.progress.find((p) => p.step === "failed")?.why, "model");
  assert.equal(t.calls.filter((c) => c[0] === "take").length, 0, "no budget consumed");
  assert.equal(f.spawnCalls.length, 0, "no unit");
  assert.equal(f.auditLines.filter((l) => l.event === "team_start").length, 0);
  // positive control: the SAME request with a normal prepare reaches take
  const t2 = fakeTeam();
  const f2 = mk({ team: t2.svc });
  assert.equal(await f2.runNew({ roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" } }), true);
  assert.equal(t2.calls.filter((c) => c[0] === "take").length, 1, "take ran");
});

test("[lc51] a Solo start never passes a lead model", async () => {
  const t = fakeTeam({ leadModel: "ollama-cloud/glm-5.3" });
  const f = mk({ team: t.svc });
  assert.equal(await f.runNew(), true);
  assert.equal(f.agentCalls[0]![5], undefined, "no leadName");
  assert.equal(f.agentCalls[0]![6], undefined, "no lead model");
  assert.equal(t.calls.length, 0, "the team service is never touched");
});

test("[lc51 t4b] the lead model is resolved ONCE in prepare: leadModel() is never called again; the container path gets the catalogue default", async () => {
  const t = fakeTeam({ leadModel: "ollama-cloud/glm-5.3" });
  let lmCalls = 0;
  t.svc.leadModel = async () => { lmCalls++; return "WRONG-model"; }; // what the OLD implementation leaned on
  const f = mk({ team: t.svc });
  assert.equal(await f.runNew({ roles: ["backend"] }), true);
  assert.equal(f.agentCalls[0]![6], "ollama-cloud/glm-5.3", "the prepared lead reached agentStart (not the leadModel answer)");
  assert.equal(lmCalls, 0, "leadModel is a ws-catalogue helper only; the lifecycle never calls it");
  // precedence: a prepared lead from models.lead 'B' beats the catalogue default 'A'
  const t2 = fakeTeam({ leadModel: "claude-bridge/claude-opus-5-5" });
  const f2 = mk({ team: t2.svc });
  assert.equal(await f2.runNew({ roles: ["backend"], models: { lead: "ollama-cloud/glm-5.3" } }), true);
  assert.equal(f2.agentCalls[0]![6], "ollama-cloud/glm-5.3", "models.lead wins (swapping the operands breaks this)");
  // leadModel() rejecting must not matter
  const t3 = fakeTeam({ leadModel: "ollama-cloud/glm-5.3" });
  t3.svc.leadModel = async () => { throw new Error("boom"); };
  const f3 = mk({ team: t3.svc });
  assert.equal(await f3.runNew({ roles: ["backend"] }), true);
  assert.equal(f3.agentCalls[0]![6], "ollama-cloud/glm-5.3");
});

test("[lc51 t4b] the audit pairs follow the CANONICAL roles order (lead last), not the request's key order", async () => {
  const t = fakeTeam();
  const f = mk({ team: t.svc });
  const models = { backend: "ollama-cloud/glm-5.3", explorer: "radius/glm-5.3", lead: "claude-bridge/claude-opus-5-5" };
  assert.equal(await f.runNew({ roles: ["explorer", "backend"], models }), true);
  const line = f.auditLines.find((l) => l.event === "team_start")!;
  assert.equal(line.fields.models, "explorer=radius/glm-5.3,backend=ollama-cloud/glm-5.3,lead=claude-bridge/claude-opus-5-5", "roles order, lead last");
});
