// Lifecycle module tests: fake herdr/systemd/fs, injected timers and clock (plan Task 3).
// Every test builds its own fixture; no real processes, no real fs, no real timers.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CEILING, createLifecycle, STEP_BUDGETS, unixInodesFor, unitCgroupPath, type SessionProgress } from "./lifecycle.ts";
import type { CliSession } from "./herdr/cli.ts";
import type { SessionState, SessionSummary, SessionTree } from "../shared/protocol.ts";
import { isUnitName } from "./ids.ts";
import { createQueueHistory } from "./queuehistory.ts";
import { encodeQueueEvent, foldQueue, openEntries } from "../shared/queue.ts";
import { createTeamService, type TeamService } from "./team.ts";
import { createSessionLeftovers, type SessionLeftovers } from "./sessionleftovers.ts";
import { modesPath } from "./sessionmodes.ts";
import type { ModelProbeReply } from "./modelprobe.ts";

// --- fixture -----------------------------------------------------------------------------------

import { validLaunchModels } from "../shared/team.ts";
const summary = (name: string, state: SessionState): SessionSummary => ({
  name, state, directory: "/d", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 },
});
const tree = (name: string): SessionTree => ({ name, instance: "boot-1", workspaces: [], panes: {} });
const cliSession = (name: string, running: boolean): CliSession => ({
  name, running, directory: "/d", socket: "/s", default: false,
});

const tick = () => new Promise((r) => setImmediate(r));
// A CONDITION wait bounded by wall clock, not by a tick count: the two real-ping
// tests do real inter-process socket I/O (a fakeherdr child answers), whose latency
// is unbounded under a loaded machine - 1000 setImmediates are only ~54 ms of real
// time, which is exactly how the test flaked in a full parallel npm test run.
const until = async (cond: () => boolean, what = "condition") => {
  const end = Date.now() + 3000;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout waiting for " + what);
    await tick(); // cheap polling: no sleeps
  }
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
    pendingCount: () => [...pending].filter((h) => !h.cleared && !h.fired).length,
  };
};

const makeHub = () => {
  const listFns = new Set<(s: SessionSummary[]) => void>();
  const treeFns = new Map<string, Set<(t: SessionTree | { disconnected: true }) => void>>();
  let refreshes = 0;
  const state = { summaries: [] as SessionSummary[], trees: {} as Record<string, SessionTree | undefined> };
  return {
    state,
    sessions: (): SessionSummary[] => state.summaries,
    tree: (name: string): SessionTree | undefined => state.trees[name],
    refresh: () => { refreshes++; },
    promptGate: () => ({ ok: true }), // reply-box T3: inert (these tests never prompt)
    prompt: async () => {},
    tabExists: () => true, // tab rename R2: inert (these tests never rename)
    tabGate: () => ({ ok: true, unchanged: false }),
    renameTab: async () => {},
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

const fakeBin = new URL("./fakeherdr.mjs", import.meta.url).pathname;
const realChildren: ChildProcess[] = [];
const realDirs: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
after(async () => {
  for (const c of realChildren) { try { c.kill("SIGKILL"); } catch { /* already gone */ } }
  // a dying socket server can still write into its root (state, logs): wait for
  // real death before rm, else ENOTEMPTY fails the file or the dir leaks
  const end = Date.now() + 3000;
  while (Date.now() < end && realChildren.some((c) => c.pid !== undefined && alive(c.pid))) await sleep(20);
  for (const d of realDirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** Boot a REAL fakeherdr socket server under a fresh XDG root, for tests that use the real ping path. */
const bootSocketServer = async (state: Record<string, unknown>) => {
  const root = tmpDir("hw-ping-");
  realDirs.push(root);
  mkdirSync(join(root, "herdr-webui"), { recursive: true });
  writeFileSync(join(root, "herdr-webui", "fakeherdr-state.json"), JSON.stringify(state));
  const sockDir = join(root, "herdr", "sessions", "webui-test-1");
  mkdirSync(sockDir, { recursive: true });
  const sock = join(sockDir, "herdr.sock");
  const child = spawn(process.execPath, [fakeBin, "socket", sock], { env: { ...process.env, XDG_CONFIG_HOME: root }, stdio: ["ignore", "pipe", "pipe"] });
  realChildren.push(child);
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 30));
    if (await new Promise<boolean>((res) => { const c = connect(sock); c.once("connect", () => { c.destroy(); res(true); }); c.once("error", () => res(false)); })) return { root, sock };
  }
  throw new Error("socket server did not come up");
};

const mk = (o: { prefix?: string; seqUnits?: boolean; env?: NodeJS.ProcessEnv; realPing?: boolean; team?: TeamService; memberWiring?: { teamStarted(name: string): void; sessionDeleted(name: string): void }; members?: { add(input: never): Promise<unknown> }; templates?: { state(): Promise<unknown>; text(id: string): Promise<unknown> }; leftovers?: SessionLeftovers; modelDefault?: "unset" | "pi" | "model"; containers?: true } = {}) => {
  const cfg = {
    herdrBin: "/usr/bin/herdr", systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
    sessionPath: "/usr/bin:/bin", sessionNamePrefix: o.prefix ?? "", teamAgentCap: 30,
  };
  const dirs = new Set<string>(["/home/u/dev"]);
  const files = new Set<string>();
  const enterable = new Set<string>(["/home/u/dev"]);
  const links = new Map<string, string>();
  const sessions: CliSession[] = [];
  const calls: string[] = [];
  const timers = makeTimers();
  const clock = { t: 10_000 };
  const hub = makeHub();
  const progress: SessionProgress[] = [];
  const auditLines: { event: string; fields: Record<string, string | number>; browser?: string }[] = [];
  const spawnCalls: { name: string; unit: string; path: string; env: NodeJS.ProcessEnv; xdgConfigHome?: string }[] = [];
  const stopUnitCalls: string[] = [];
  const deleteCalls: string[] = [];
  const stopCalls: string[] = [];
  const agentCalls: [string, string][] = [];
  const agentModels: Array<{ leadName?: string; model?: string }> = [];
  const workspaceCalls: [string, string, string][] = [];
  // behavior flags the tests flip mid-flight
  const fl = {
    listHang: false, spawnFail: false, spawnErr: "", unitActive: true,
    hold: undefined as Promise<void> | undefined, // when set, the list step waits for it
    stopGate: undefined as Promise<void> | undefined, // when set, the cli session stop waits for it
    unitStates: undefined as Array<{ active: boolean; mainPid: number }> | undefined, // scripted sequence, else unitActive
    pingFails: 0, pingNever: false, // the fake socket answers after N failed pings, or never
    pingProtocol: 22, // what the fake pong claims
    pingNoPong: false, // answer without a pong object
    ownsResult: true, // the /proc ownership proof (faked): false = the socket is not ours
    cgroupV2: true, // unified cgroup v2 present (faked): the proof needs it
    registerOnSpawn: true, // herdr lists a session once its server runs; the socket uses herdr's spelling
    spawnSocket: "", // empty: derive /cfg/herdr/sessions/<name>/herdr.sock
    agentHold: undefined as Promise<void> | undefined, // when set, agentStart waits for it
    workspaceFail: false, workspaceHang: false,
    agentFail: "", deleteFail: false, cliStopFail: "", stopUnitFail: false,
    onSpawn: undefined as (() => void) | undefined, onWorkspace: undefined as (() => void) | undefined,
  };
  const fs = {
    lstat: async (p: string) => { calls.push("lstat"); if (dirs.has(p)) return {}; throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); },
    realpath: async (p: string) => {
      calls.push("realpath");
      const q = p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p; // the real fs drops a trailing slash
      if (links.has(q)) return links.get(q)!;
      if (dirs.has(q) || files.has(q)) return q;
      throw new Error("ENOENT");
    },
    stat: async (p: string) => {
      calls.push("stat");
      if (dirs.has(p)) return { isDirectory: () => true };
      if (files.has(p)) return { isDirectory: () => false };
      throw new Error("ENOENT");
    },
    access: async (p: string, _mode?: number) => { calls.push("access"); if (!enterable.has(p)) throw new Error("EACCES"); },
  };
  const cli = {
    listSessions: async () => { calls.push("list"); await fl.hold; if (fl.listHang) return new Promise<CliSession[]>(() => {}); return sessions.map((s) => ({ ...s })); },
    spawnServer: async (x: { name: string; unit: string; path: string; env: NodeJS.ProcessEnv }) => {
      calls.push("spawn:" + x.unit);
      spawnCalls.push(x);
      fl.onSpawn?.();
      if (fl.spawnErr) throw new Error(fl.spawnErr);
      if (fl.spawnFail) throw new Error("failed");
      if (fl.registerOnSpawn) {
        // herdr registers the session when its server starts; the socket path is HERDR's spelling
        sessions.push({
          name: x.name, running: true, directory: `/cfg/herdr/sessions/${x.name}`,
          socket: fl.spawnSocket || `/cfg/herdr/sessions/${x.name}/herdr.sock`, default: false,
        });
      }
    },
    unitState: async () => {
      calls.push("unit");
      if (fl.unitStates?.length) return fl.unitStates.shift()!;
      return { active: fl.unitActive, mainPid: fl.unitActive ? 123 : 0 };
    },
    stopUnit: async (_bin: string, unit: string) => { calls.push("stopUnit"); stopUnitCalls.push(unit); if (fl.stopUnitFail) throw new Error("failed"); },
    workspaceCreate: async (_bin: string, session: string, cwd: string, label: string) => {
      calls.push("workspace");
      workspaceCalls.push([session, cwd, label]);
      fl.onWorkspace?.();
      if (fl.workspaceHang) return new Promise<{ workspaceId: string; rootPane: string }>(() => {});
      if (fl.workspaceFail) throw new Error("failed");
      return { workspaceId: "w1", rootPane: "w1:p1" };
    },
    agentStart: async (_bin: string, session: string, pane: string, _n?: string, _t?: number, leadName?: string, _reach?: unknown, model?: string) => {
      calls.push("agent");
      agentCalls.push([session, pane]);
      agentModels.push({ ...(leadName !== undefined ? { leadName } : {}), ...(model !== undefined ? { model } : {}) });
      await fl.agentHold;
      if (fl.agentFail) throw new Error(fl.agentFail);
    },
    deleteSession: async (_bin: string, name: string) => { calls.push("deleteSession"); deleteCalls.push(name); if (fl.deleteFail) throw new Error("failed"); },
    stopSession: async (_bin: string, name: string) => { calls.push("cliStop"); stopCalls.push(name); if (fl.stopGate) await fl.stopGate; if (fl.cliStopFail) throw new Error(fl.cliStopFail); },
    unitNameFor: (name: string, rand?: () => string) => `herdr-webui-${name}-${rand?.() ?? "0123abcd"}.service`,
  };
  const audit = {
    log: (event: string, fields?: Record<string, string | number>, browser?: string) =>
      auditLines.push({ event, fields: fields ?? {}, browser }),
  };
  let unitCounter = 0;
  const lc = createLifecycle({
    cfg, hub, cli, fs,
    env: o.env ?? { HOME: "/home/u", XDG_CONFIG_HOME: "/cfg", PATH: "/x", LANG: "en_US.UTF-8", SECRET: "nope" },
    owns: async () => { calls.push("owns"); return fl.ownsResult; },
    cgroupV2: () => fl.cgroupV2,
    ...(o.team !== undefined ? { team: o.team } : {}),
    ...(o.memberWiring !== undefined ? { memberWiring: o.memberWiring } : {}),
    ...(o.members !== undefined ? { members: o.members as never } : {}),
    ...(o.templates !== undefined ? { templates: o.templates as never } : {}),
    ...(o.leftovers !== undefined ? { leftovers: o.leftovers } : {}),
    ...(o.containers ? { containers: { mode: () => undefined } as never } : {}), // only what runs before the team checks
    ...(o.modelDefault !== undefined ? { modelDefault: () => (o.modelDefault === "model" ? { mode: "model", ref: "lm/m1" } : { mode: o.modelDefault }) as never } : {}),
    ...(o.realPing ? {} : {
      ping: async () => {
        calls.push("ping");
        if (fl.pingNever) throw new Error("failed");
        if (fl.pingFails > 0) { fl.pingFails--; throw new Error("failed"); }
        if (fl.pingNoPong) return undefined;
        return { type: "pong", protocol: fl.pingProtocol };
      },
    }),
    now: () => clock.t, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    rand: o.seqUnits ? () => String(++unitCounter).padStart(8, "0") : () => "0123abcd",
    audit,
  });
  const P = (x: SessionProgress) => { progress.push(x); };
  return {
    lc, cfg, dirs, files, enterable, links, sessions, calls, timers, clock, hub, progress,
    auditLines, spawnCalls, stopUnitCalls, deleteCalls, stopCalls, agentCalls, agentModels, workspaceCalls, fl, P,
  };
};

// advance the injected clock and fire the pending 250 ms sleeps: drains every
// deadline-bound poll loop (unit poll 10 s, socket ping 15 s) deterministically
const drain = async (f: { timers: ReturnType<typeof makeTimers>; clock: { t: number } }, ms = 30_000) => {
  for (let i = 0; i < ms / 250 + 4; i++) {
    f.timers.fire(250);
    f.clock.t += 250;
    await tick();
  }
};

// --- tests (names from the plan) ----------------------------------------------------------------

test("new session runs the sequence in order and sends progress server, workspace (with the resolved path), agent, done", async () => {
  const f = mk();
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p;
  assert.deepEqual(f.progress, [
    { step: "server" }, { step: "workspace", path: "/home/u/dev" }, { step: "agent" }, { step: "done" },
  ]);
  assert.deepEqual(f.calls, [
    "list", "lstat", "realpath", "stat", "access",
    "spawn:herdr-webui-webui-test-1-0123abcd.service", "unit", "list", "ping", "unit", "owns", "workspace", "agent",
  ]);
  assert.deepEqual(f.workspaceCalls, [["webui-test-1", "/home/u/dev", "webui-test-1"]]);
  assert.deepEqual(f.agentCalls, [["webui-test-1", "w1:p1"]]);
  assert.ok(f.hub.refreshCount() >= 1, "the hub is asked for a refresh");
  const spawn = f.spawnCalls[0];
  assert.equal(spawn.name, "webui-test-1");
  assert.equal(spawn.path, "/usr/bin:/bin");
  assert.equal(spawn.env.HOME, "/home/u");
  assert.equal(spawn.env.XDG_CONFIG_HOME, "/cfg"); // spawnServer allowlists this env itself (cli.test pins childEnv)
  const main = f.auditLines.find((l) => l.event === "session_new");
  assert.equal(main?.fields.name, "webui-test-1");
  assert.equal(main?.fields.code, "ok");
  assert.equal(main?.fields.unit, "herdr-webui-webui-test-1-0123abcd.service");
  assert.equal(main?.browser, "fp-1");
});

test("a second request while one runs is refused with busy and starts nothing", async () => {
  const f = mk();
  f.fl.unitActive = false; // the first op sticks in the unit poll
  const a = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  const aDone = assert.rejects(a, /exists/); // consumed from the start: it settles mid-loop
  await until(() => f.calls.includes("unit"), "the first op reached the unit poll");
  await assert.rejects(f.lc.newSession({ name: "webui-test-2", cwd: "/home/u/dev" }, f.P, "fp-2"), /busy/);
  assert.equal(f.spawnCalls.filter((s) => s.name === "webui-test-2").length, 0, "nothing started for the second");
  assert.ok(!f.progress.some((x) => x.step === "failed"), "the refusal sent no progress");
  await drain(f, 12_000);
  await aDone;
});

test("two connections creating the same name: the second gets exists/busy and cleanup never touches the first's unit or session", async () => {
  const f = mk();
  f.fl.unitActive = false;
  const a = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.calls.includes("unit"), "the first create is in flight");
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-2"), /busy/);
  assert.deepEqual(f.stopUnitCalls, []);
  assert.deepEqual(f.deleteCalls, []);
  // the first create completes and owns the name
  f.fl.unitActive = true;
  await drain(f, 3_000);
  await until(() => f.progress.some((x) => x.step === "agent"), "the first create passed the unit poll");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await a;
  // a later create of the same name loses with exists and cleans nothing
  f.sessions.push(cliSession("webui-test-1", true));
  f.clock.t += 2001; // past the global cooldown
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-3"), /exists/);
  assert.deepEqual(f.stopUnitCalls, [], "the loser never stops the winner's unit");
  assert.deepEqual(f.deleteCalls, [], "the loser never deletes the winner's session");
});

test("a terminal user wins the name race: our unit dies and their socket answers ping -> exists, nothing of theirs touched", async () => {
  const f = mk();
  // our unit forks (active, pid 123) and then dies; the socket answers - it is THEIR server
  f.fl.unitStates = [{ active: true, mainPid: 123 }, { active: false, mainPid: 0 }];
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /exists/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "exists" });
  assert.equal(f.spawnCalls.length, 1);
  assert.ok(!f.calls.includes("workspace"), "the workspace step never ran against their server");
  assert.deepEqual(f.deleteCalls, [], "their session is never deleted");
  assert.deepEqual(f.stopCalls, [], "no herdr session stop");
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "only OUR dead unit is stopped");
});

test("failure after the server start stops the unit and deletes the session only because this request created both", async () => {
  const f = mk();
  f.fl.workspaceFail = true;
  f.fl.onWorkspace = () => f.dirs.add("/cfg/herdr/sessions/webui-test-1"); // the server created the session dir
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /failed/);
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"]);
  assert.deepEqual(f.deleteCalls, ["webui-test-1"]);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "failed" });
  assert.ok(f.auditLines.some((l) => l.event === "session_new_cleanup" && l.fields.cleanup === "ok"));
});

test("a pre-existing session dir is never deleted by cleanup", async () => {
  const f = mk();
  f.dirs.add("/cfg/herdr/sessions/webui-test-1"); // a stale dir for a name the list does not show
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1"), /exists/);
  assert.equal(f.spawnCalls.length, 0, "refused before any spawn");
  assert.deepEqual(f.deleteCalls, []);
  // a failure whose cleanup finds no session dir stops the unit but deletes nothing
  const f2 = mk();
  f2.fl.workspaceFail = true; // the dir never appears this time
  await assert.rejects(f2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f2.P, "fp-1"), /failed/);
  assert.deepEqual(f2.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"]);
  assert.deepEqual(f2.deleteCalls, [], "no session dir appeared: nothing to delete");
});

test("failed start of an existing session stops only the unit", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", false));
  f.fl.unitActive = false;
  const p = f.lc.startSession("webui-test-1", f.P, "fp-1");
  const pDone = assert.rejects(p, /exists/);
  await drain(f, 12_000);
  await pDone;
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"]);
  assert.deepEqual(f.deleteCalls, [], "the pre-existing session is never deleted");
});

test("no cleanup after the agent step succeeded; a slow list gives failed timeout", async () => {
  const f = mk();
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.timers.fire(30_000); // the hub never confirms
  await assert.rejects(p, /timeout/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "timeout" });
  assert.deepEqual(f.stopUnitCalls, [], "the healthy session stays");
  assert.deepEqual(f.deleteCalls, []);
  assert.ok(await f.lc.waitIdle(100), "the mutex is free again");
  f.clock.t += 2001;
  await assert.rejects(f.lc.deleteSession("webui-test-none", "webui-test-none", "fp-9"), /not_found/, "a new op would get busy if the lock leaked");
});

test("a step that hangs is cut at its timeout and the mutex is released", async () => {
  const f = mk();
  f.fl.workspaceHang = true;
  f.fl.onWorkspace = () => f.dirs.add("/cfg/herdr/sessions/webui-test-1");
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.calls.includes("workspace"), "the workspace step is hung");
  f.timers.fire(15_000); // the workspace step's own limit
  await assert.rejects(p, /timeout/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "timeout" });
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"]);
  assert.deepEqual(f.deleteCalls, ["webui-test-1"]);
  assert.ok(await f.lc.waitIdle(100), "the mutex is free again");
  f.clock.t += 2001;
  await assert.rejects(f.lc.deleteSession("webui-test-none", "webui-test-none", "fp-9"), /not_found/, "a new op would get busy if the lock leaked");
});

test("the 150 s ceiling releases the mutex", async () => {
  const f = mk();
  f.fl.listHang = true; // the very first step never returns and has no step timeout of its own
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.timers.pendingCount() >= 1, "the ceiling timer exists");
  f.timers.fire(150_000);
  await assert.rejects(p, /timeout/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "timeout" });
  assert.ok(await f.lc.waitIdle(100), "the ceiling freed the mutex");
  assert.equal(f.spawnCalls.length, 0, "nothing was started");
  f.clock.t += 2001;
  // this fixture's list never resolves, so the probe only needs to PASS the mutex
  const probe = f.lc.deleteSession("webui-test-none", "webui-test-none", "fp-9");
  await until(() => f.calls.filter((c) => c === "list").length >= 2, "the probe passed the mutex (it would get busy if the lock leaked)");
  void probe; // it hangs on the held list; the test only proves the lock is free
});

test("stop of an idle name works while a create is hung", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-2", true));
  f.fl.unitActive = false;
  const create = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  const createDone = assert.rejects(create, /exists/);
  await until(() => f.calls.includes("unit"), "the create is stuck in the unit poll");
  // stop of the OTHER name is not stuck behind the create
  await f.lc.stopSession("webui-test-2", "webui-test-2", "fp-2");
  assert.deepEqual(f.stopCalls, ["webui-test-2"]);
  // stop of the name that is mid-create is refused
  await assert.rejects(f.lc.stopSession("webui-test-1", "webui-test-1", "fp-3"), /busy/);
  await drain(f, 12_000);
  await createDone;
});

test("[lc94-p5c P1-3] Stop works while a membership operation holds the mutex", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", true));
  let release!: () => void;
  const held = f.lc.withMutex("webui-test-1", async () => new Promise<void>((res) => { release = res; }));
  await until(() => release !== undefined, "the mutex is held");
  await f.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  assert.deepEqual(f.stopCalls, ["webui-test-1"], "Stop went through during the member operation");
  release();
  await held;
});

test("cooldown 2 s between operations", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", false));
  await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
  await assert.rejects(f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-2"), /busy/);
  await assert.rejects(f.lc.stopSession("webui-test-1", "webui-test-1", "fp-2"), /limit/, "stop's cooldown answers limit (pinned)");
  f.clock.t += 2001;
  await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-3");
  f.clock.t += 2001;
  await f.lc.stopSession("webui-test-1", "webui-test-1", "fp-3");
  assert.deepEqual(f.deleteCalls, ["webui-test-1", "webui-test-1"]);
  assert.deepEqual(f.stopCalls, ["webui-test-1"]);
});

test("caps 16 running and 64 total give limit", async () => {
  const f = mk();
  for (let i = 0; i < 16; i++) f.sessions.push(cliSession(`webui-test-r${i}`, true));
  await assert.rejects(f.lc.newSession({ name: "webui-test-new", cwd: "/home/u/dev" }, f.P, "fp-1"), /limit/);
  assert.equal(f.spawnCalls.length, 0);
  const f2 = mk();
  for (let i = 0; i < 16; i++) f2.sessions.push(cliSession(`webui-test-r${i}`, true));
  for (let i = 0; i < 48; i++) f2.sessions.push(cliSession(`webui-test-s${i}`, false));
  await assert.rejects(f2.lc.newSession({ name: "webui-test-new", cwd: "/home/u/dev" }, f2.P, "fp-1"), /limit/);
  const f3 = mk();
  f3.sessions.push(cliSession("webui-test-1", false));
  for (let i = 0; i < 16; i++) f3.sessions.push(cliSession(`webui-test-r${i}`, true));
  await assert.rejects(f3.lc.startSession("webui-test-1", f3.P, "fp-1"), /limit/);
  assert.equal(f3.spawnCalls.length, 0);
});

test("symlinked cwd fails bad_request with path set to the realpath", async () => {
  const f = mk();
  f.links.set("/link", "/home/u/dev");
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/link" }, f.P, "fp-1");
  await assert.rejects(p, /bad_request/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "bad_request", path: "/home/u/dev" });
  assert.equal(f.spawnCalls.length, 0);
  // the refusal armed only the short 250 ms loop guard, not the 2 s cooldown:
  // the user confirms by resending the resolved path
  f.clock.t += 251;
  const p2 = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-2");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p2;
  // a typed path that equals its realpath modulo a trailing slash needs no confirm round trip
  const f2 = mk();
  const p3 = f2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev/" }, f2.P, "fp-3");
  await until(() => f2.hub.listCount() > 0, "the done wait subscribes");
  f2.hub.emitList([summary("webui-test-1", "running")]);
  f2.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p3;
  assert.ok(!f2.progress.some((x) => x.step === "failed"), "no confirm round trip for a trailing slash");
  assert.deepEqual(f2.workspaceCalls, [["webui-test-1", "/home/u/dev", "webui-test-1"]], "the canonical path is used");
});

test("relative, NUL and non-directory cwd are refused before any spawn", async () => {
  const f = mk();
  f.files.add("/home/u/file");
  f.dirs.add("/home/u/nolook");
  f.enterable.delete("/home/u/nolook");
  for (const cwd of ["relative/path", "/a\u0000b", "/a\u0001b", "/" + "a".repeat(4097), "/home/u/file", "/home/u/nolook", "/gone"]) {
    f.clock.t += 251; // in-mutex refusals arm the short loop guard
    await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd }, f.P, "fp-1"), /bad_request/, cwd);
  }
  assert.equal(f.spawnCalls.length, 0);
});

test("a session named x.service gets an explicit .service suffixed unit", async () => {
  const f = mk();
  const p = f.lc.newSession({ name: "x.service", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.hub.emitList([summary("x.service", "running")]);
  f.hub.emitTree("x.service", tree("x.service"));
  await p;
  assert.equal(f.spawnCalls[0].unit, "herdr-webui-x.service-0123abcd.service");
  assert.ok(isUnitName(f.spawnCalls[0].unit));
  assert.deepEqual(f.agentCalls, [["x.service", "w1:p1"]]);
});

test("prefix set: names without it are forbidden for new, start, stop and delete", async () => {
  const f = mk({ prefix: "webui-test-" });
  await assert.rejects(f.lc.newSession({ name: "other", cwd: "/home/u/dev" }, f.P, "fp-1"), /forbidden/);
  await assert.rejects(f.lc.startSession("other", f.P, "fp-1"), /forbidden/);
  await assert.rejects(f.lc.stopSession("other", "other", "fp-1"), /forbidden/);
  await assert.rejects(f.lc.deleteSession("other", "other", "fp-1"), /forbidden/);
  await assert.rejects(f.lc.stopSession("default", "default", "fp-1"), /forbidden/, "even default while a prefix is set");
  assert.deepEqual(f.calls, [], "nothing ran at all");
  // every refusal is audited with its code, never the typed text
  const refused = f.auditLines.filter((l) => l.event.endsWith("_refused"));
  assert.ok(refused.some((l) => l.event === "session_new_refused" && l.fields.code === "forbidden"));
  assert.ok(refused.some((l) => l.event === "session_start_refused" && l.fields.code === "forbidden"));
  assert.ok(refused.some((l) => l.event === "session_delete_refused" && l.fields.code === "forbidden"));
  assert.ok(!refused.some((l) => l.event === "session_stop_refused"), "stop refusals are audited once, by the ws layer");
  assert.ok(!JSON.stringify(f.auditLines).includes("typedName"), "never the typed text");
});

test("delete refuses running, default-flagged, wrong typedName, and re-checks stopped in a fresh list", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-run", true));
  f.sessions.push({ ...cliSession("webui-test-def", false), default: true });
  f.sessions.push(cliSession("webui-test-ok", false));
  await assert.rejects(f.lc.deleteSession("webui-test-run", "webui-test-run", "fp-1"), /forbidden/);
  f.clock.t += 251; // in-mutex refusals arm the short loop guard
  await assert.rejects(f.lc.deleteSession("webui-test-def", "webui-test-def", "fp-1"), /forbidden/);
  await assert.rejects(f.lc.deleteSession("webui-test-ok", "wrong", "fp-1"), /forbidden/, "typedName must match");
  f.clock.t += 251;
  await assert.rejects(f.lc.deleteSession("webui-test-missing", "webui-test-missing", "fp-1"), /not_found/);
  f.clock.t += 251; // past the short guard the last refusal armed
  await f.lc.deleteSession("webui-test-ok", "webui-test-ok", "fp-1");
  assert.deepEqual(f.deleteCalls, ["webui-test-ok"]);
  f.clock.t += 2001; // the SUCCESS arms the cooldown; the refusals before it did not
  // the fresh list is the truth: it says running again, the delete is refused
  f.sessions.find((s) => s.name === "webui-test-ok")!.running = true;
  await assert.rejects(f.lc.deleteSession("webui-test-ok", "webui-test-ok", "fp-1"), /forbidden/);
  assert.deepEqual(f.deleteCalls, ["webui-test-ok"]);
});

test("a spawn that times out but came up leaves no running unit behind", async () => {
  const f = mk();
  f.fl.spawnErr = "timeout"; // systemd-run timed out, but the job may be queued anyway
  f.fl.unitActive = true; // ... and the unit DID come up
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /timeout/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "timeout" });
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "a live unit of ours is stopped");
  assert.deepEqual(f.deleteCalls, [], "no session dir existed: nothing to delete");
  assert.ok(await f.lc.waitIdle(100), "the mutex is free again");
  // a plain non-zero exit still stops the unit: a queued start job is cancelled by stop
  const f2 = mk();
  f2.fl.spawnErr = "failed";
  f2.fl.unitActive = false;
  await assert.rejects(f2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f2.P, "fp-1"), /failed/);
  assert.deepEqual(f2.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"]);
  assert.deepEqual(f2.deleteCalls, []);
  assert.ok(await f2.lc.waitIdle(100), "the mutex is free again");
  f.clock.t += 2001;
  await assert.rejects(f.lc.deleteSession("webui-test-none", "webui-test-none", "fp-9"), /not_found/, "a new op would get busy if the lock leaked");
});

test("audit lines carry name, fp, code, step, unit, cleanup outcome and never the cwd", async () => {
  const f = mk();
  f.fl.workspaceFail = true;
  f.fl.onWorkspace = () => f.dirs.add("/cfg/herdr/sessions/webui-test-1");
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1"), /failed/);
  const main = f.auditLines.find((l) => l.event === "session_new");
  assert.equal(main?.fields.name, "webui-test-1");
  assert.equal(main?.fields.code, "failed");
  assert.equal(main?.fields.step, "workspace");
  assert.equal(main?.fields.unit, "herdr-webui-webui-test-1-0123abcd.service");
  assert.equal(main?.browser, "fp-1");
  const cleanup = f.auditLines.find((l) => l.event === "session_new_cleanup");
  assert.equal(cleanup?.fields.cleanup, "ok");
  for (const l of f.auditLines) {
    assert.ok(!JSON.stringify(l).includes("/home/u/dev"), "the directory never reaches the audit");
  }
});

// --- fix round 2 ---------------------------------------------------------------------------------

test("a late request after the ceiling never touches the second's session", async () => {
  const f = mk({ seqUnits: true }); // distinct unit suffixes per request
  f.fl.unitActive = false; // the first request hangs in the unit poll, past its spawn
  f.fl.registerOnSpawn = false; // A never registers: it dies in the poll, and B must own the name
  const a = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.calls.includes("unit"), "the first request is hung in the unit poll");
  f.timers.fire(150_000); // the ceiling frees the mutex and aborts the body
  await assert.rejects(a, /timeout/);
  assert.ok(await f.lc.waitIdle(100), "the mutex is free again");
  // the user retries the same name; the second request completes fully
  f.clock.t += 2001;
  f.fl.unitActive = true;
  f.fl.registerOnSpawn = true;
  const b = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-2");
  await until(() => f.hub.listCount() > 0, "the retry waits for done");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await b;
  assert.deepEqual(f.deleteCalls, [], "the second's session was never deleted");
  // the first request's late body wakes: after an abort no new step runs, only its
  // OWN unit may be stopped - never a session delete (that would hit the second's)
  for (let i = 0; i < 8; i++) { f.timers.fire(250); f.clock.t += 250; await tick(); }
  await until(() => f.stopUnitCalls.includes("herdr-webui-webui-test-1-00000001.service"), "its own unit is stopped");
  assert.equal(f.workspaceCalls.length, 1, "the first request never reached a new step: only the second's workspace exists");
  assert.deepEqual(f.deleteCalls, [], "still never a session delete after an abort");
  assert.ok(!f.stopUnitCalls.includes("herdr-webui-webui-test-1-00000002.service"), "the second's unit is untouched");
  assert.ok(f.auditLines.some((l) => l.event === "session_new_cleanup" && l.fields.cleanup === "aborted"));
  assert.ok(await f.lc.waitIdle(100), "the mutex is free again");
  f.clock.t += 2001;
  await assert.rejects(f.lc.deleteSession("webui-test-none", "webui-test-none", "fp-9"), /not_found/, "a new op would get busy if the lock leaked");
});

test("the hub already holding the state satisfies the done wait at once", async () => {
  const f = mk();
  f.hub.state.summaries = [summary("webui-test-1", "running")];
  f.hub.state.trees["webui-test-1"] = tree("webui-test-1");
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await p; // no list/tree push needed: the current state already says running with a tree
  assert.deepEqual(f.progress.at(-1), { step: "done" });
  assert.ok(f.hub.refreshCount() >= 1, "a refresh was still requested");
});

test("our unit is alive but the server never listens: cleanup, not someone else's win", async () => {
  const f = mk();
  f.fl.pingNever = true; // the socket never answers
  f.fl.onSpawn = () => f.dirs.add("/cfg/herdr/sessions/webui-test-1"); // the server made its dir
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  const pDone = assert.rejects(p, /failed/);
  await drain(f, 20_000); // the 15 s ping deadline passes on the injected clock
  await pDone;
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "failed" });
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"]);
  assert.deepEqual(f.deleteCalls, ["webui-test-1"], "our broken server's fresh session is cleaned up");
});

test("no absolute session dir from the env: fail closed before any spawn", async () => {
  const f = mk({ env: { PATH: "/x" } }); // neither XDG_CONFIG_HOME nor HOME
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1"), /failed/);
  assert.equal(f.spawnCalls.length, 0);
});

// --- fix round 3 ---------------------------------------------------------------------------------

test("their socket answers while our unit stays active: exists, nothing of theirs touched (new)", async () => {
  const f = mk();
  // our unit is alive with our pid, the ping answers - but the /proc proof says
  // the listening socket belongs to someone else's process
  f.fl.ownsResult = false;
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /exists/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "exists" });
  assert.equal(f.workspaceCalls.length, 0, "the workspace never goes into their session");
  assert.deepEqual(f.deleteCalls, [], "their session is never deleted");
  assert.deepEqual(f.stopCalls, [], "no herdr session stop");
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "our own unit is stopped; it can only kill our cgroup");
});

test("their socket answers while our unit stays active: exists, nothing of theirs touched (start)", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", false));
  f.fl.ownsResult = false;
  const p = f.lc.startSession("webui-test-1", f.P, "fp-1");
  await assert.rejects(p, /exists/);
  assert.equal(f.workspaceCalls.length, 0);
  assert.deepEqual(f.deleteCalls, []);
  assert.deepEqual(f.stopCalls, []);
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "our own unit is stopped");
});

test("no cleanup after the agent step succeeded, even when the ceiling fires mid-agent", async () => {
  const f = mk();
  let releaseAgent!: () => void;
  f.fl.agentHold = new Promise<void>((r) => (releaseAgent = r));
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.calls.includes("agent"), "the agent step is in flight");
  f.timers.fire(150_000); // the ceiling fires while herdr is still starting pi
  releaseAgent(); // ... and herdr finishes successfully
  await assert.rejects(p, /timeout/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "timeout" });
  assert.deepEqual(f.stopUnitCalls, [], "a fully created session with pi running is never stopped");
  assert.deepEqual(f.deleteCalls, []);
  assert.ok(await f.lc.waitIdle(100), "the mutex is free again");
  f.clock.t += 2001;
  await assert.rejects(f.lc.deleteSession("webui-test-none", "webui-test-none", "fp-9"), /not_found/, "a new op would get busy if the lock leaked");
});

test("a taken name cannot be looped: in-mutex refusals arm a short 250 ms guard", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", true));
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1"), /exists/);
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-2"), /busy/, "looped at once");
  f.clock.t += 251;
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-3"), /exists/, "past the guard, the real answer again");
});

test("the ping path honors XDG_CONFIG_HOME while HOME differs (real ping)", async () => {
  const srv = await bootSocketServer({});
  const f = mk({ realPing: true, env: { HOME: "/home/u-elsewhere", XDG_CONFIG_HOME: srv.root, PATH: "/x", LANG: "C" } });
  f.fl.spawnSocket = srv.sock; // the fresh list must spell the REAL socket
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p; // the REAL requestOnce ping reached the XDG-rooted socket
  assert.deepEqual(f.workspaceCalls, [["webui-test-1", "/home/u/dev", "webui-test-1"]]);
});

test("an incompatible herdr fails the server step early, not at the workspace", async () => {
  const srv = await bootSocketServer({ pingProtocol: 23 });
  const f = mk({ realPing: true, env: { HOME: "/home/u-elsewhere", XDG_CONFIG_HOME: srv.root, PATH: "/x", LANG: "C" } });
  f.fl.spawnSocket = srv.sock;
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /incompatible/); // fast: no 15 s ping deadline first
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "incompatible" });
  assert.equal(f.workspaceCalls.length, 0);
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "our unit is cleaned up");
  assert.deepEqual(f.deleteCalls, []);
});

// --- fix round 4 ---------------------------------------------------------------------------------

test("their server answers with another protocol while our unit is alive: exists, their session untouched", async () => {
  const f = mk();
  f.fl.pingProtocol = 23; // THEIR server (another herdr version) answers the ping
  f.fl.ownsResult = false; // the /proc proof says the socket is not ours
  f.fl.onSpawn = () => f.dirs.add("/cfg/herdr/sessions/webui-test-1"); // THEIR dir appears mid-race
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /exists/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "exists" });
  assert.equal(f.workspaceCalls.length, 0);
  assert.deepEqual(f.deleteCalls, [], "the protocol is only checked AFTER the ownership proof: their dir is never deleted");
  assert.deepEqual(f.stopCalls, []);
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "our own unit is stopped");
});

test("the /proc/net/unix parse counts only LISTENING rows (spaces, duplicates, accepted sockets)", () => {
  const unix = [
    "Num       RefCount Protocol Flags    Type St Inode Path",
    "00000000: 00000002 00000000 00010000 0001 01 111 /tmp/ok.sock",
    "00000000: 00000002 00000000 00010000 0001 01 222 /tmp/a path with spaces.sock",
    // Linux copies the listener's address onto every ACCEPTED socket: the hub's
    // long-lived events.subscribe connection repeats the path with St 03, Flags 0
    "00000000: 00000002 00000000 00000000 0001 03 777 /tmp/a path with spaces.sock",
    "00000000: 00000002 00000000 00000000 0001 03 888 /tmp/a path with spaces.sock",
    // two LISTENERS on one path stays ambiguous: not provable
    "00000000: 00000002 00000000 00010000 0001 01 333 /tmp/a path with spaces.sock",
  ].join("\n");
  assert.deepEqual(unixInodesFor(unix, "/tmp/a path with spaces.sock"), ["222", "333"], "only the __SO_ACCEPTCON/St 01 rows count");
  assert.deepEqual(unixInodesFor(unix, "/tmp/ok.sock"), ["111"]);
  assert.deepEqual(unixInodesFor(unix, "/tmp/absent.sock"), []);
  // a listener plus its accepted connections: ONE inode, proven despite the open connections
  const single = [
    "00000000: 00000002 00000000 00010000 0001 01 999 /tmp/s.sock",
    "00000000: 00000002 00000000 00000000 0001 03 1000 /tmp/s.sock",
    "00000000: 00000002 00000000 00000000 0001 03 1001 /tmp/s.sock",
  ].join("\n");
  assert.deepEqual(unixInodesFor(single, "/tmp/s.sock"), ["999"]);
});

test("the unit cgroup match is exact, never a substring of another unit", () => {
  const cg = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui-webui-test-1-0123abcd.service\n";
  assert.equal(unitCgroupPath(cg, "herdr-webui-webui-test-1-0123abcd.service"), "/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui-webui-test-1-0123abcd.service");
  assert.equal(unitCgroupPath(cg, "herdr-webui-webui-test-1-0123abcd"), undefined, "no .service suffix");
  assert.equal(unitCgroupPath(cg, "webui-test-1-0123abcd.service"), undefined, "substring of another unit");
  assert.equal(unitCgroupPath("1:name=systemd:/x\n0::/other.service\n", "x"), undefined, "only the 0:: line counts");
  assert.equal(unitCgroupPath(cg.replace("0::", "2::"), "herdr-webui-webui-test-1-0123abcd.service"), undefined);
});

test("refusal audits are rate-limited to one line per event and code per second", async () => {
  const f = mk({ prefix: "webui-test-" });
  for (const name of ["other1", "other2", "other3"]) {
    await assert.rejects(f.lc.newSession({ name, cwd: "/home/u/dev" }, f.P, "fp-1"), /forbidden/);
  }
  assert.equal(f.auditLines.filter((l) => l.event === "session_new_refused").length, 1, "one line per second");
  f.clock.t += 1001;
  await assert.rejects(f.lc.newSession({ name: "other4", cwd: "/home/u/dev" }, f.P, "fp-1"), /forbidden/);
  assert.equal(f.auditLines.filter((l) => l.event === "session_new_refused").length, 2, "the next second logs again");
});

test("a missing or malformed pong counts as incompatible once ownership is proven", async () => {
  const f = mk();
  f.fl.pingNoPong = true; // the server answered but sent nothing usable
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await assert.rejects(p, /incompatible/);
  assert.deepEqual(f.progress.at(-1), { step: "failed", code: "incompatible" });
  assert.deepEqual(f.stopUnitCalls, ["herdr-webui-webui-test-1-0123abcd.service"], "post-proof, so cleanup is safe");
});

// --- final wave ---------------------------------------------------------------------------------

test("the worst-case step budgets stay under the ceiling", () => {
  // the cli/socket caps are IMPORTED, not literals; poll/ping include one straddling
  // attempt each (an in-flight unitState/list/ping can outlive its loop deadline)
  const worst = STEP_BUDGETS.list + STEP_BUDGETS.spawn + STEP_BUDGETS.poll
    + STEP_BUDGETS.ping + STEP_BUDGETS.confirm + STEP_BUDGETS.workspace + STEP_BUDGETS.model + STEP_BUDGETS.agent;
  assert.ok(worst < CEILING, `worst case ${worst} must fit the ${CEILING} ceiling`);
});

test("no unified cgroup v2: new and start refuse with failed before any spawn", async () => {
  const f = mk();
  f.fl.cgroupV2 = false;
  await assert.rejects(f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1"), /failed/);
  assert.equal(f.spawnCalls.length, 0, "nothing was started without the ownership proof");
  f.sessions.push(cliSession("webui-test-1", false));
  f.clock.t += 251; // past the refusal loop guard
  await assert.rejects(f.lc.startSession("webui-test-1", f.P, "fp-1"), /failed/);
  assert.equal(f.spawnCalls.length, 0);
});

test("waitIdle awaits an in-flight operation, bounded by its timeout", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", false));
  let release!: () => void;
  f.fl.hold = new Promise<void>((r) => (release = r)); // the list step holds the op
  const p = f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
  const bounded = f.lc.waitIdle(300);
  f.timers.fire(300); // the bound passes while the op still runs
  assert.equal(await bounded, false, "bounded, not stuck");
  release();
  await p;
  assert.equal(await f.lc.waitIdle(300), true, "idle once the op settled");
});

test("delete and stop ask the hub for a refresh once they succeed", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", false));
  const r0 = f.hub.refreshCount();
  await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
  assert.ok(f.hub.refreshCount() > r0, "a finished delete refreshes the hub at once");
  const r1 = f.hub.refreshCount();
  f.clock.t += 2001;
  await f.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  assert.ok(f.hub.refreshCount() > r1, "a finished stop refreshes the hub at once");
});

test("closing refuses new lifecycle ops with busy while an in-flight op drains", async () => {
  const f = mk();
  f.sessions.push(cliSession("webui-test-1", false));
  let release!: () => void;
  f.fl.hold = new Promise<void>((r) => (release = r)); // the list step holds the op
  const p = f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1"); // in flight
  await until(() => f.calls.includes("list"), "the op is in flight");
  f.lc.closing(); // main.ts sets this before draining
  await assert.rejects(f.lc.newSession({ name: "webui-test-2", cwd: "/home/u/dev" }, f.P, "fp-2"), /busy/);
  await assert.rejects(f.lc.startSession("webui-test-2", f.P, "fp-2"), /busy/);
  await assert.rejects(f.lc.deleteSession("webui-test-2", "webui-test-2", "fp-2"), /busy/);
  await assert.rejects(f.lc.stopSession("webui-test-2", "webui-test-2", "fp-2"), /busy/);
  assert.equal(f.calls.filter((c) => c === "list").length, 1, "no new op reached herdr");
  release(); // the in-flight op still finishes
  await p;
  assert.equal(f.calls.filter((c) => c === "deleteSession").length, 1, "the in-flight op completed");
  assert.ok(await f.lc.waitIdle(100), "drained");
  f.clock.t += 2001;
  await assert.rejects(f.lc.deleteSession("webui-test-2", "webui-test-2", "fp-3"), /busy/, "closing is one-way");
});

// --- [lc90-t2] solo model ------------------------------------------------------------------------
// the real team service over a fake model probe: its list check is what a solo start uses
const NOW = 1_000_000;
const listed = (...refs: string[]): ModelProbeReply => ({
  state: "ok", at: NOW,
  list: { providers: [], models: refs.map((r) => ({ p: r.slice(0, r.indexOf("/")), id: r.slice(r.indexOf("/") + 1), name: r })) },
});
const withModels = (get?: () => Promise<ModelProbeReply>): TeamService => createTeamService({
  cfg: { teamSetupDir: "", sessionPath: "", herdrBin: "" }, audit: { log: () => {} }, now: () => NOW,
  ...(get !== undefined ? { models: { get } } : {}),
});

test("[lc90-t4f] a solo model is checked against pi's list before anything is spawned", async () => {
  const want = "ollama-cloud/glm-5.3";
  const cases: Array<[string, TeamService | undefined]> = [
    ["unlisted id", withModels(async () => listed("ollama-cloud/glm-5.2"))],
    ["case clash", withModels(async () => listed(want, "ollama-cloud/GLM-5.3"))],
    ["failed probe", withModels(async () => ({ state: "failed", at: NOW }))],
    ["probe throws", withModels(async () => { throw new Error("boom"); })],
    ["only an old list", withModels(async () => ({ ...listed(want), at: NOW - 6 * 60_000 }))],
    ["no probe", withModels()],
    ["no team service", undefined],
  ];
  for (const [what, team] of cases) {
    const f = mk(team !== undefined ? { team } : {});
    const e = await f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", model: want }, f.P, "fp-1").then(() => undefined, (x: Error & { why?: string }) => x);
    assert.deepEqual([e?.message, e?.why, f.spawnCalls.length, f.agentCalls.length], ["bad_request", "model", 0, 0], what);
  }
});

test("[lc90-t5g] a stalled solo model check times out after 15 s and refuses with model", async () => {
  let asked = 0;
  const team = { ...withModels(), modelListed: () => { asked++; return new Promise<boolean>(() => {}); } } as TeamService;
  const f = mk({ team });
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", model: "ollama-cloud/glm-5.3" }, f.P, "fp-1");
  const err = p.then(() => undefined, (e: Error & { why?: string }) => e);
  await until(() => asked === 1, "the solo model check started");
  f.timers.fire(15_000);
  let raceTo: NodeJS.Timeout | undefined;
  const red = new Promise<"no refusal">((r) => { raceTo = setTimeout(() => r("no refusal"), 100); });
  const e = await Promise.race([err, red]);
  if (raceTo !== undefined) clearTimeout(raceTo);
  assert.notEqual(e, "no refusal", "the solo model check was time-limited");
  const er = e as Error & { why?: string };
  assert.deepEqual([er.message, er.why], ["bad_request", "model"]);
  assert.equal(f.spawnCalls.length, 0);
});

test("[lc90-t4f] no chosen model asks no probe", async () => {
  let asked = 0;
  const f = mk({ team: withModels(async () => { asked++; return listed(); }) });
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f.P, "fp-1");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p;
  assert.equal(asked, 0);
});

test("[lc90-t2] solo session.new model reaches agentStart as the solo model with no lead name", async () => {
  const f = mk({ team: withModels(async () => listed("ollama-cloud/deepseek-v4.1-flash:1214")) });
  const p = f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", model: "ollama-cloud/deepseek-v4.1-flash:1214" }, f.P, "fp-1");
  await finishNew(f, [lcPane("w1:p1", "pi", "ollama-cloud/deepseek-v4.1-flash:1214")]);
  await p;
  assert.deepEqual(f.agentModels, [{ model: "ollama-cloud/deepseek-v4.1-flash:1214" }], "solo model, no lead name, colon unchanged");
  assert.ok(!("leadName" in f.agentModels[0]!), "no lead name for a solo start");
  // no model = no flag, as before
  const f2 = mk();
  const p2 = f2.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev" }, f2.P, "fp-1");
  await until(() => f2.hub.listCount() > 0, "the done wait subscribes");
  f2.hub.emitList([summary("webui-test-1", "running")]);
  f2.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p2;
  assert.deepEqual(f2.agentModels, [{}], "no choice = no model passed");
});

test("[lc90-t2] lifecycle refuses a bad model, model with team, and model with container before any spawn", async () => {
  const f = mk();
  const badShape = await f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", model: "a b" }, f.P, "fp-1").then(() => undefined, (e: Error & { why?: string; container?: true }) => e);
  assert.equal(badShape?.message, "bad_request");
  assert.equal(badShape?.why, "model");
  const withTeam = await f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", model: "ollama-cloud/glm-5.3", team: { roles: ["backend"] } }, f.P, "fp-1").then(() => undefined, (e: Error & { why?: string; container?: true }) => e);
  assert.equal(withTeam?.message, "bad_request");
  assert.equal(withTeam?.why, "model");
  const withContainer = await f.lc.newSession({ name: "webui-test-1", cwd: "/home/u/dev", model: "ollama-cloud/glm-5.3", container: true }, f.P, "fp-1").then(() => undefined, (e: Error & { why?: string; container?: true }) => e);
  assert.equal(withContainer?.message, "bad_request");
  assert.equal(withContainer?.why, "model");
  assert.equal(withContainer?.container, true, "the container discriminator rides along");
  assert.equal(f.spawnCalls.length, 0, "nothing spawned");
  assert.equal(f.agentCalls.length, 0);
  assert.ok(f.auditLines.some((l) => l.event === "session_new_refused" && l.fields.code === "bad_request"));
});

test("[lc94-p4b] host session delete calls memberWiring.sessionDeleted", async () => {
  const deleted: string[] = [];
  const w = { teamStarted: () => {}, sessionDeleted: (n: string) => deleted.push(n) };
  const f = mk({ memberWiring: w });
  f.sessions.push(cliSession("webui-test-1", false));
  await f.lc.deleteSession("webui-test-1", "webui-test-1", "fp-1");
  assert.deepEqual(deleted, ["webui-test-1"]);
  f.clock.t += 2001;
  const g = mk({ memberWiring: w });
  g.sessions.push(cliSession("webui-test-2", false));
  await g.lc.deleteSession("webui-test-2", "webui-test-2", "fp-2");
  assert.deepEqual(deleted, ["webui-test-1", "webui-test-2"]);
});

test("[lc94-r5fixb] S-P1-2/R7: sessionCreating before spawn; teamStarting before start, teamStarted after", async () => {
  const events: string[] = [];
  const team = {
    ...withModels(),
    enabled: () => true,
    catalog: async () => [],
    leadModel: async () => undefined,
    prepare: async (roles: readonly string[]) => ({ ok: true as const, roles: [...roles] }),
    take: () => ({ token: "t" } as never),
    refund: () => {},
    start: async () => {
      events.push("team.start");
      return { result: Promise.resolve({ code: 0, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false }), abort: async () => {} };
    },
  } as unknown as TeamService;
  const w = {
    sessionCreating: (n: string) => events.push(`sessionCreating:${n}`),
    teamStarting: (n: string) => events.push(`teamStarting:${n}`),
    teamStarted: (n: string) => events.push(`teamStarted:${n}`),
    sessionDeleted: () => {},
  };
  const f = mk({ team, memberWiring: w });
  const cwd = tmpDir("lc-r5fixb-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd);
  f.enterable.add(cwd);
  f.fl.onSpawn = () => events.push("spawn");
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: ["backend"] } }, f.P, "fp-1");
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", tree("webui-test-1"));
  await p;
  const idx = (e: string) => events.indexOf(e);
  assert.ok(idx("sessionCreating:webui-test-1") >= 0);
  assert.ok(idx("sessionCreating:webui-test-1") < idx("spawn"), "stale record moved aside before the start");
  assert.ok(idx("teamStarting:webui-test-1") >= 0 && idx("teamStarting:webui-test-1") < idx("team.start"), "skip set before the step");
  assert.ok(idx("teamStarted:webui-test-1") > idx("team.start"), "cleared by teamStarted");
});

test("[lc94-p5b F5] withMutex holds the mutex, counts in runningOps, refuses a second op busy and releases on error", async () => {
  const f = mk();
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const p = f.lc.withMutex("shop", async () => { await hold; return 7; });
  const idle = f.lc.waitIdle(5);
  f.timers.fire(5);
  assert.equal(await idle, false, "counted in runningOps, still busy when waitIdle times out");
  await assert.rejects(() => f.lc.withMutex("other", async () => 1), /busy/, "second op refused at once");
  release();
  assert.equal(await p, 7);
  assert.equal(await f.lc.waitIdle(100), true, "mutex released, idle again");
  await assert.rejects(() => f.lc.withMutex("shop", async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await f.lc.withMutex("shop", async () => 9), 9, "released after a throw");
  f.lc.closing();
  await assert.rejects(() => f.lc.withMutex("shop", async () => 1), /busy/, "refuses after closing");
});


// --- [lc94-p13] extra specialists at team creation ---------------------------------------------
const extraTemplateState = {
  t: "templates.state" as const,
  builtins: [
    { id: "backend-developer", base: "backend", role: "Backend developer", name: "Ada", avatar: "ada" as const, description: "Builds the APIs", access: "write" as const, model: "anthropic/m", thinking: "high" as const },
    { id: "frontend", base: "frontend", role: "Frontend developer", name: "Kit", avatar: "kit" as const, description: "Builds the screens", access: "read" as const, model: "anthropic/m", thinking: "medium" as const },
  ],
  personal: [
    { id: "my-template", rev: 1, name: "Lou", avatar: "lime" as const, role: "Researcher", description: "Looks things up", model: "anthropic/m", thinking: "low" as const, access: "read" as const },
  ],
};
const extraTemplates = (text = "Build the work.") => ({
  templateState: extraTemplateState,
  templates: {
    state: async () => extraTemplateState,
    text: async (id: string) => ["backend-developer", "frontend", "my-template"].includes(id) ? { ok: true as const, text: `${id} text` } : { ok: false as const, code: "gone" as const },
  },
});
const extraTeam = (log: string[], startCode = 0) => {
  const team = {
    ...withModels(),
    enabled: () => true,
    catalog: async () => [],
    leadModel: async () => undefined,
    prepare: async (roles: readonly string[]) => { log.push(`prepare:${roles.join(",")}`); return { ok: true as const, roles: [...roles] }; },
    take: () => ({ token: "t" } as never),
    refund: () => {},
    start: async (o: { roles: readonly string[] }) => {
      log.push(`start:${o.roles.join(",")}`);
      return { result: Promise.resolve({ code: startCode, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false }), abort: async () => {} };
    },
  } as unknown as TeamService;
  return team;
};
const finishNew = async (f: ReturnType<typeof mk>, panes: Array<ReturnType<typeof lcPane>> = []) => {
  await until(() => f.hub.listCount() > 0, "the done wait subscribes");
  const t = { ...tree("webui-test-1"), panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) } as SessionTree;
  f.hub.state.summaries = [summary("webui-test-1", "running")];
  f.hub.state.trees["webui-test-1"] = t;
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", t);
};

test("[lc94-p13] only extras chosen: normal one-pi session, no up script, Add per extra with --init-ready first, progress + result", async () => {
  const { templates } = extraTemplates();
  const log: string[] = [];
  const adds: Array<{ session: string; instance: string; op: string; form: Record<string, unknown>; internal?: boolean }> = [];
  const members = {
    add: async (input: { session: string; instance: string; op: string; form: Record<string, unknown>; internal?: boolean }) => {
      adds.push(input);
      return input.form.template === "frontend" ? { op: input.op, ok: true, key: "frontend2", confirmed: true } : { op: input.op, ok: true, key: "my2", confirmed: true };
    },
  };
  const f = mk({ team: extraTeam(log), templates, members: members as never });
  const cwd = tmpDir("lc94-p13-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: [], extras: ["frontend", "my-template"] } }, f.P, "fp-1");
  await finishNew(f);
  await p;
  assert.deepEqual(log, [], "no catalogue prepare and no up script when only extras were chosen");
  assert.equal(f.agentCalls.length, 1);
  assert.deepEqual(f.agentModels, [{}], "normal pi session: no lead name and no team lead model");
  assert.equal(adds.length, 2);
  assert.equal(adds[0]!.session, "webui-test-1");
  assert.equal(adds[0]!.instance, "boot-1");
  assert.match(adds[0]!.op, /^[0-9a-f]{16}$/);
  assert.equal(adds[0]!.internal, true, "called under the lifecycle mutex without re-acquiring it");
  assert.equal(adds[0]!.form.text, "frontend text");
  assert.deepEqual(
    [adds[0]!.form.name, adds[0]!.form.avatar, adds[0]!.form.role, adds[0]!.form.description, adds[0]!.form.model, adds[0]!.form.access, adds[0]!.form.thinking, adds[0]!.form.template],
    ["Kit", "kit", "Frontend developer", "Builds the screens", "anthropic/m", "read", "medium", "frontend"],
  );
  assert.equal(adds[1]!.form.text, "my-template text");
  assert.equal(adds[1]!.form.template, "my-template");
  assert.equal(adds[1]!.form.access, "read");
  // progress steps: extra start, ok for each, done with team result extras
  const extraSteps = f.progress.filter((x) => x.step === "extra");
  assert.deepEqual(extraSteps.map((x) => [x.extra?.id, x.extra?.phase]), [
    ["frontend", "start"], ["frontend", "done"], ["my-template", "start"], ["my-template", "done"],
  ]);
  assert.equal(extraSteps[1]!.extra?.key, "frontend2");
  const done = f.progress.find((x) => x.step === "done")!;
  assert.deepEqual(done.team, { started: 0, failed: [], extras: [{ id: "frontend", ok: true, key: "frontend2", confirmed: true }, { id: "my-template", ok: true, key: "my2", confirmed: true }] });
});

test("[lc94-p13] roles plus extras: up first, then Add one after another; a failed extra does not undo the team and is reported for Try again", async () => {
  const { templates } = extraTemplates();
  const log: string[] = [];
  const members = {
    add: async (input: { op: string; form: Record<string, unknown> }) => {
      log.push(`add:${String(input.form.template)}`);
      return input.form.template === "my-template" ? { op: input.op, ok: false, code: "model" } : { op: input.op, ok: true, key: "backend2", confirmed: false };
    },
  };
  const f = mk({ team: extraTeam(log), templates, members: members as never });
  const cwd = tmpDir("lc94-p13-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: ["backend"], extras: ["backend-developer", "my-template"] } }, f.P, "fp-1");
  await finishNew(f);
  await p;
  assert.deepEqual(log, ["prepare:backend", "start:backend", "add:backend-developer", "add:my-template"]);
  assert.equal(f.spawnCalls.length, 1, "the team is kept after a failed extra");
  assert.equal(f.agentCalls.length, 1);
  assert.deepEqual(f.agentModels, [{ leadName: "webui-test-1.lead" }]);
  const failed = f.progress.find((x) => x.step === "extra" && x.extra?.phase === "failed")!;
  assert.deepEqual(failed.extra, { id: "my-template", phase: "failed", code: "model" });
  const done = f.progress.find((x) => x.step === "done")!;
  assert.deepEqual(done.team, {
    started: 1, failed: [],
    extras: [{ id: "backend-developer", ok: true, key: "backend2", confirmed: false }, { id: "my-template", ok: false, code: "model" }],
  });
  assert.equal(f.progress.some((x) => x.step === "failed"), false, "the op ends done, not failed");
});

test("[lc94-p20] B2: extraModel overrides every extra's template model; invalid extraModel is refused with model", async () => {
  const { templates } = extraTemplates();
  const cwd = tmpDir("lc94-p13-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  for (const team of [
    { roles: ["backend"], extras: ["backend-developer"], extraModel: "bad model" },
    { roles: ["backend"], extraModel: "anthropic/big" },
    { roles: ["backend"], extras: [], extraModel: "anthropic/big" },
  ]) {
    const bad = mk({ team: extraTeam([]), templates });
    bad.dirs.add(cwd); bad.enterable.add(cwd);
    const e = await bad.lc.newSession({ name: "webui-test-1", cwd, team } as never, bad.P, "fp-1").then(() => undefined, (x: Error & { why?: string }) => x);
    assert.deepEqual([e?.message, e?.why, bad.spawnCalls.length], ["bad_request", "model", 0], JSON.stringify(team));
  }
  const adds: Array<Record<string, unknown>> = [];
  const members = {
    add: async (input: { op: string; form: Record<string, unknown> }) => {
      adds.push(input.form);
      return { op: input.op, ok: true, key: input.form.template === "frontend" ? "frontend2" : "backend2", confirmed: true };
    },
  };
  const f = mk({ team: extraTeam([]), templates, members: members as never });
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: [], extras: ["backend-developer", "frontend"], extraModel: "anthropic/big" } }, f.P, "fp-1");
  await finishNew(f, [lcPane("w1:p2", "frontend2", "anthropic/big"), lcPane("w1:p3", "backend2", "anthropic/big")]);
  await p;
  assert.deepEqual(adds.map((x) => x.model), ["anthropic/big", "anthropic/big"]);
});

test("[lc94-p13] the start ceiling grows by 90 s per extra", async () => {
  const { templates } = extraTemplates();
  let hold!: () => void;
  const members = {
    add: async (_input: unknown) => {
      await new Promise<void>((r) => { hold = r; });
      return { op: "0123456789abcdef", ok: true, key: "frontend2" };
    },
  };
  const f = mk({ team: extraTeam([]), templates, members: members as never });
  const cwd = tmpDir("lc94-p13-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: [], extras: ["frontend"] } }, f.P, "fp-1");
  const err = p.then(() => undefined, (e: Error) => e);
  await finishNew(f);
  await until(() => hold !== undefined, "the extra add started");
  f.timers.fire(330_000); // the old team ceiling alone must not abort with one extra
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.progress.some((x) => x.step === "failed"), false, "330 s is not the ceiling with one extra");
  f.timers.fire(90_000); // still no timer at 90 s
  f.timers.fire(420_000); // TEAM_CEILING (330 s) + one 90 s step
  const e = await err;
  assert.equal(e?.message, "timeout");
  hold();
});


test("[lc94-r11fix F5] Stop during an extra aborts the Add script, waits for it, and the script deadline is capped by the op end", async () => {
  const { templates } = extraTemplates();
  const events: string[] = [];
  let deadline: number | undefined;
  let aborted = false;
  const members = {
    add: async (input: { op: string; signal?: AbortSignal; deadlineMs?: number }) => {
      deadline = input.deadlineMs;
      await new Promise<void>((resolve) => {
        const finish = (): void => { events.push("add-done"); resolve(); };
        if (input.signal === undefined) { setTimeout(finish, 60); return; }
        if (input.signal.aborted) { aborted = true; events.push("abort"); finish(); return; }
        input.signal.addEventListener("abort", () => {
          aborted = true;
          events.push("abort");
          setTimeout(finish, 20);
        }, { once: true });
      });
      return { op: input.op, ok: false, code: "failed" as const };
    },
  };
  const f = mk({ team: extraTeam([]), templates, members: members as never });
  const cwd = tmpDir("lc94-r11fix-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: [], extras: ["frontend"] } }, f.P, "fp-1");
  // ceiling started at 10 s, one extra = 420 s -> ends at 430 s; now 250 s leaves 180 s (< 240 s)
  f.clock.t = 250_000;
  await finishNew(f);
  await until(() => deadline !== undefined, "the extra add started");
  assert.equal(deadline, 143_000, "deadline caps by h.endsAt() - now() minus TEAM_POST_RUN_MS and the 20 s confirm");
  const stopP = f.lc.stopSession("webui-test-1", "webui-test-1", "fp-stop");
  f.sessions.push(cliSession("webui-test-1", true));
  await stopP;
  assert.equal(aborted, true, "Stop aborted the running Add script");
  await p;
  assert.deepEqual(events, ["abort", "add-done"], "Stop waited for the Add to finish before stopping the session");
  assert.ok(f.stopCalls.includes("webui-test-1"));
});

test("[lc94-r12fix R3] Stop during an extra waits at most 5 s for the Add and then proceeds", async () => {
  const { templates } = extraTemplates();
  let started = false;
  let aborted = false;
  let releaseAdd!: () => void;
  const members = {
    add: async (input: { op: string; signal?: AbortSignal }) => {
      started = true;
      await new Promise<void>((resolve) => {
        releaseAdd = resolve;
        if (input.signal !== undefined) {
          if (input.signal.aborted) aborted = true;
          else input.signal.addEventListener("abort", () => { aborted = true; }, { once: true });
        }
      });
      return { op: input.op, ok: false, code: "failed" as const };
    },
  };
  const f = mk({ team: extraTeam([]), templates, members: members as never });
  const cwd = tmpDir("lc94-r12fix-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: [], extras: ["frontend"] } }, f.P, "fp-1");
  await finishNew(f);
  await until(() => started, "the extra add started");
  const stopP = f.lc.stopSession("webui-test-1", "webui-test-1", "fp-stop");
  f.sessions.push(cliSession("webui-test-1", true));
  await until(() => aborted, "the Add abort reached the script");
  f.timers.fire(5_000);
  const bounded = await Promise.race([
    stopP.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 200)),
  ]);
  releaseAdd();
  await p.catch(() => {});
  assert.equal(bounded, true, "Stop did not wait for the member-remove undo");
  assert.equal(f.stopCalls.includes("webui-test-1"), true);
});

test("[lc94-r11fix F5] the ceiling aborts the running extra script", async () => {
  const { templates } = extraTemplates();
  let aborted = false;
  let started = false;
  const members = {
    add: async (input: { op: string; signal?: AbortSignal }) => {
      started = true;
      await new Promise<void>((resolve) => {
        const finish = (): void => resolve();
        if (input.signal === undefined) { setTimeout(finish, 80); return; }
        input.signal.addEventListener("abort", () => { aborted = true; finish(); }, { once: true });
      });
      return { op: input.op, ok: false, code: "failed" as const };
    },
  };
  const f = mk({ team: extraTeam([]), templates, members: members as never });
  const cwd = tmpDir("lc94-r11fix-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: [], extras: ["frontend"] } }, f.P, "fp-1");
  const err = p.then(() => undefined, (e: Error) => e);
  await finishNew(f);
  await until(() => started, "the extra add started");
  f.timers.fire(330_000);
  f.timers.fire(420_000);
  const e = await err;
  assert.equal(e?.message, "timeout");
  assert.equal(aborted, true, "ceiling abort reached the script");
});


const holdUpTeam = (log: string[]) => {
  let releaseResult: (() => void) | undefined;
  const team = {
    ...withModels(),
    enabled: () => true,
    catalog: async () => [],
    leadModel: async () => undefined,
    prepare: async (roles: readonly string[]) => { log.push(`prepare:${roles.join(",")}`); return { ok: true as const, roles: [...roles] }; },
    take: () => ({ token: "t" } as never),
    refund: () => {},
    start: async (_o: { roles: readonly string[] }) => {
      log.push("start");
      const result = new Promise<{ code: number | null; signal: string | null; timedOut: boolean; aborted: boolean; stdout: string; truncated: boolean }>((res) => {
        releaseResult = () => res({ code: null, signal: null, timedOut: false, aborted: true, stdout: "", truncated: false });
      });
      return {
        result,
        abort: async () => { log.push("abort"); releaseResult?.(); },
      };
    },
  } as unknown as TeamService;
  return team;
};

for (const mode of ["stop", "cancel", "close"] as const) {
  test(`[lc94-r11fix P1] ${mode} during the up step starts no extra member`, async () => {
    const { templates } = extraTemplates();
    const log: string[] = [];
    const adds: unknown[] = [];
    const members = { add: async (input: { op: string; form: Record<string, unknown> }) => { adds.push(input); return { op: input.op, ok: true, key: "x" }; } };
    const f = mk({ team: holdUpTeam(log), templates, members: members as never });
    const cwd = tmpDir("lc94-r11fix-p1-");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    realDirs.push(cwd);
    f.dirs.add(cwd); f.enterable.add(cwd);
    const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: ["backend"], extras: ["frontend"] } }, f.P, "fp-1");
    await finishNew(f);
    await until(() => log.includes("start"), "the up step started");
    if (mode === "stop") {
      const sp = f.lc.stopSession("webui-test-1", "webui-test-1", "fp-stop");
      f.sessions.push(cliSession("webui-test-1", true));
      await sp;
    } else if (mode === "cancel") {
      await f.lc.cancelTeams();
    } else {
      f.lc.closing();
    }
    await p;
    assert.equal(log.includes("abort"), true, "the up step was aborted");
    assert.equal(adds.length, 0, "no member.add ran after the abort");
  });
}

test("[lc94-r11fix P2] the up deadline reserves the extras' 90 s steps and an extra is refused when too little time is left", async () => {
  const { templates } = extraTemplates();
  let endsAt: number | undefined;
  const team = {
    ...withModels(),
    enabled: () => true,
    catalog: async () => [],
    leadModel: async () => undefined,
    prepare: async (roles: readonly string[]) => ({ ok: true as const, roles: [...roles] }),
    take: () => ({ token: "t" } as never),
    refund: () => {},
    start: async (o: { roles: readonly string[]; endsAt: number }) => {
      endsAt = o.endsAt;
      return { result: Promise.resolve({ code: 0, signal: null, timedOut: false, aborted: false, stdout: "", truncated: false }), abort: async () => {} };
    },
  } as unknown as TeamService;
  const adds: unknown[] = [];
  const members = { add: async (input: { op: string; form: Record<string, unknown> }) => { adds.push(input); return { op: input.op, ok: true, key: "x" }; } };
  const f = mk({ team, templates, members: members as never });
  const cwd = tmpDir("lc94-r11fix-p2-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: ["backend"], extras: ["frontend"] } }, f.P, "fp-1");
  await finishNew(f);
  await p;
  // started at 10 s, ceiling 330 s + one 90 s extra = 430 s; up reserves the extra's 90 s
  assert.equal(endsAt, 340_000);

  const adds2: unknown[] = [];
  const members2 = { add: async (input: { op: string; form: Record<string, unknown> }) => { adds2.push(input); return { op: input.op, ok: true, key: "x" }; } };
  const g = mk({ team: extraTeam([]), templates, members: members2 as never });
  const cwd2 = tmpDir("lc94-r11fix-p2-");
  mkdirSync(cwd2, { recursive: true, mode: 0o700 });
  realDirs.push(cwd2);
  g.dirs.add(cwd2); g.enterable.add(cwd2);
  const p2 = g.lc.newSession({ name: "webui-test-1", cwd: cwd2, team: { roles: [], extras: ["frontend"] } }, g.P, "fp-1");
  g.clock.t = 400_000; // 30 s left until the 430 s end: too little for a 90 s extra step
  await finishNew(g);
  await p2;
  assert.equal(adds2.length, 0, "no Add starts with too little time left");
  const done = g.progress.find((x) => x.step === "done")!;
  assert.deepEqual(done.team?.extras, [{ id: "frontend", ok: false, code: "failed" }]);
});

// --- [lc102] a deleted session must not block or disturb a new one in the same folder ------------
const leftoverRig = (state?: string, o: { containerModes?: Record<string, unknown> } = {}) => {
  const queueDir = realpathSync(tmpDir("lc102-q-"));
  const cwd = realpathSync(tmpDir("lc102-p-"));
  realDirs.push(queueDir, cwd);
  mkdirSync(join(cwd, ".herdr-team"), { mode: 0o700 });
  const file = join(cwd, ".herdr-team", "state.json");
  if (state !== undefined) writeFileSync(file, state, { mode: 0o600 });
  const home = realpathSync(tmpDir("lc102-h-"));
  realDirs.push(home);
  if (o.containerModes !== undefined) {
    mkdirSync(join(home, ".local/share/herdr-webui"), { recursive: true, mode: 0o700 });
    writeFileSync(modesPath(home), JSON.stringify({ v: 1, sessions: o.containerModes }), { mode: 0o600 });
  }
  const leftovers = createSessionLeftovers({ queueDir, home, store: { read: () => ({ ok: false, code: "missing" }) } });
  const log: string[] = [];
  let takes = 0;
  const team = { ...extraTeam(log), take: () => { takes++; return { token: "t" } as never; } };
  const f = mk({ team, leftovers });
  f.dirs.add(cwd); f.enterable.add(cwd);
  const addLine = (session: string) => writeFileSync(join(queueDir, `${session}.jsonl`), encodeQueueEvent({ t: "add", id: "cccccc01", worker: "backend", brief: `${cwd}/a.md`, task: "lc1", dir: cwd, by: "lead", ts: 1, title: "Old work" }), { mode: 0o600 });
  const newTeam = () => f.lc.newSession({ name: "webui-test-1", cwd, team: { roles: ["backend"] } }, f.P, "fp-1");
  const started = async () => { const p = newTeam(); await finishNew(f); await p; };
  return { f, log, cwd, file, queueDir, addLine, newTeam, started, takes: () => takes };
};

test("[lc102] delete, then a new team in the same folder starts", async () => {
  const r = leftoverRig('{"session":"webui-test-2"}');
  r.addLine("webui-test-2"); // no team record: the folder comes from the queue log
  r.f.sessions.push(cliSession("webui-test-2", false));
  await r.f.lc.deleteSession("webui-test-2", "webui-test-2", "fp-1");
  assert.equal(existsSync(r.file), false, "set aside by the delete itself");
  assert.equal(existsSync(`${r.file}.old`), true);
  r.f.sessions.length = 0;
  r.f.clock.t += 2001;
  await r.started();
  assert.deepEqual(r.log, ["prepare:backend", "start:backend"]);
});

test("[lc102] a failed delete sets nothing aside", async () => {
  const r = leftoverRig('{"session":"webui-test-2"}');
  r.addLine("webui-test-2");
  r.f.sessions.push(cliSession("webui-test-2", false));
  r.f.fl.deleteFail = true;
  await assert.rejects(r.f.lc.deleteSession("webui-test-2", "webui-test-2", "fp-1"), /failed/);
  assert.equal(existsSync(r.file), true);
});

test("[lc102] a state.json of a session that no longer exists does not block a new team (deleted before, or by the CLI)", async () => {
  for (const session of ["webui-test-9", "webui-test-1"]) {
    const r = leftoverRig(`{"session":"${session}"}`);
    await r.started();
    assert.equal(existsSync(`${r.file}.old`), true, session);
  }
});

test("[lc102] a state.json of a stopped or running session is still refused and untouched", async () => {
  for (const running of [false, true]) {
    const r = leftoverRig('{"session":"webui-test-9"}');
    r.f.sessions.push(cliSession("webui-test-9", running));
    await assert.rejects(r.newTeam(), (e: Error & { why?: string }) => e.why === "state_exists");
    assert.equal(existsSync(r.file), true);
  }
});

test("[lc102] a failed session list sets nothing aside", async () => {
  const r = leftoverRig('{"session":"webui-test-9"}');
  r.f.fl.listHang = false;
  r.f.fl.hold = Promise.reject(new Error("failed"));
  r.f.fl.hold.catch(() => {});
  await assert.rejects(r.newTeam(), /failed/);
  assert.equal(existsSync(r.file), true);
});

test("[lc102] a new session with a reused name never sees the old queue log; history keeps it", async () => {
  const r = leftoverRig();
  r.addLine("webui-test-1");
  await r.started();
  assert.equal(existsSync(join(r.queueDir, "webui-test-1.jsonl")), false);
  const h = await createQueueHistory({ dir: r.queueDir })("webui-test-1");
  assert.deepEqual(h.assigns.map((a) => a.title), ["Old work"]);
});

test("[lc102] a queue log that cannot be retired refuses the create before anything is taken or started", async () => {
  const r = leftoverRig();
  r.addLine("webui-test-1");
  mkdirSync(join(r.queueDir, "archive"), { mode: 0o700 });
  chmodSync(join(r.queueDir, "archive"), 0o755);
  await assert.rejects(r.newTeam(), /failed/);
  assert.equal(r.takes(), 0, "no team budget");
  assert.equal(r.f.spawnCalls.length, 0);
  assert.ok(r.f.auditLines.some((l) => l.event === "queue_leftover"));
  const q = foldQueue(readFileSync(join(r.queueDir, "webui-test-1.jsonl"), "utf8"), null); // still there
  assert.deepEqual(openEntries(q, "backend"), [], "and nothing in it is delivered");
});

test("[lc102] containers switched off: a session of the mode file still counts as existing", async () => {
  const r = leftoverRig('{"session":"webui-test-9"}', { containerModes: { "webui-test-9": { backend: "podman", dir: "/a" } } });
  await assert.rejects(r.newTeam(), (e: Error & { why?: string }) => e.why === "state_exists");
  assert.equal(existsSync(r.file), true);
});

// --- [lc130-L] the exact model: refuse gaps, carry every ref, check what pi reports ------------
const lcRefs = ["lm/m1", "lm/m2", "openrouter/openai/gpt-4.1", "lm/qwen:high"];
const lcTeam = (log: unknown[][] = []) => ({
  ...extraTeam([]),
  modelListed: async (m: string) => lcRefs.includes(m),
  prepare: async (roles: readonly string[], models?: Record<string, string>, strict?: boolean) => {
    log.push(["prepare", [...roles], models, strict]);
    return {
      ok: true as const, roles: [...roles], lead: models?.lead ?? "lm/m1",
      refs: Object.fromEntries(roles.map((k) => [k, models?.[k] ?? "lm/m2"])),
      ...(models !== undefined ? { models: Object.fromEntries(Object.entries(models).filter(([k]) => k !== "lead")) } : {}),
    };
  },
}) as unknown as TeamService;
const lcMembers = (adds: Array<Record<string, unknown>> = []) => ({
  add: async (input: { op: string; form: Record<string, unknown> }) => {
    adds.push(input.form);
    return { op: input.op, ok: true, key: input.form.template === "frontend" ? "frontend2" : "backend2", confirmed: true };
  },
});
const lcCwd = () => {
  const cwd = tmpDir("lc130-L-");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  realDirs.push(cwd);
  return cwd;
};
const lcPane = (paneId: string, agentName: string | undefined, ref?: string) => ({
  paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/", title: "",
  ...(agentName !== undefined ? { agentName } : {}),
  ...(ref !== undefined ? { reported: { provider: ref.slice(0, ref.indexOf("/")), model: ref.slice(ref.indexOf("/") + 1) } } : {}),
});
/** Runs session.new to its end; the hub shows `panes`, and the launch check's 250 ms polls are driven. */
const lcRun = async (f: ReturnType<typeof mk>, req: Record<string, unknown>, panes: Array<ReturnType<typeof lcPane>> = []) => {
  const cwd = lcCwd();
  f.dirs.add(cwd); f.enterable.add(cwd);
  let settled = false;
  const out = f.lc.newSession({ name: "webui-test-1", cwd, ...req } as never, f.P, "fp-1")
    .then(() => undefined, (e: Error & { why?: string; container?: true }) => e)
    .finally(() => { settled = true; });
  await until(() => settled || f.hub.listCount() > 0, "the done wait subscribes");
  const t = { ...tree("webui-test-1"), panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) } as SessionTree;
  f.hub.state.summaries = [summary("webui-test-1", "running")];
  f.hub.state.trees["webui-test-1"] = t;
  f.hub.emitList([summary("webui-test-1", "running")]);
  f.hub.emitTree("webui-test-1", t);
  const from = f.clock.t;
  for (let i = 0; i < 400 && !settled; i++) {
    for (let j = 0; j < 5; j++) await new Promise((r) => setImmediate(r));
    f.clock.t += 250;
    f.timers.fire(250);
  }
  return { error: await out, waited: f.clock.t - from, done: f.progress.filter((p) => p.step === "done").at(-1) };
};

test("[lc130-L] pi or model default: a team missing any model is refused before anything starts", async () => {
  const { templates } = extraTemplates();
  for (const mode of ["pi", "model"] as const) {
    for (const [what, team] of [
      ["no models at all", { roles: ["backend"] }],
      ["no lead", { roles: ["backend"], models: { backend: "lm/m1" } }],
      ["no role", { roles: ["backend", "tests"], models: { lead: "lm/m1", backend: "lm/m1" } }],
      ["specialists only, no lead", { roles: [], extras: ["frontend"], extraModel: "lm/m1" }],
      ["an extra without one", { roles: [], extras: ["frontend", "backend-developer"], models: { lead: "lm/m1" }, extraModels: { frontend: "lm/m1" } }],
      ["a bad extraModels", { roles: ["backend"], extras: ["frontend"], models: { lead: "lm/m1", backend: "lm/m1" }, extraModels: { other: "lm/m1" } }],
      ["an unlisted extra", { roles: [], extras: ["frontend"], models: { lead: "lm/m1" }, extraModel: "lm/gone" }],
    ] as const) {
      const f = mk({ team: lcTeam(), templates, members: lcMembers() as never, modelDefault: mode });
      const r = await lcRun(f, { team });
      assert.deepEqual([r.error?.message, r.error?.why, f.spawnCalls.length], ["bad_request", "model", 0], `${mode}: ${what}`);
    }
  }
});

test("[lc130-L] pi or model default: a complete team passes strict to prepare; a container team is refused with its reason; Solo is not touched here", async () => {
  const log: unknown[][] = [];
  const f = mk({ team: lcTeam(log), modelDefault: "pi" });
  const r = await lcRun(f, { team: { roles: ["backend"], models: { lead: "lm/m1", backend: "lm/m2" } } }, [lcPane("w1:p1", "lead", "lm/m1"), lcPane("w1:p2", "backend", "lm/m2")]);
  assert.equal(r.error, undefined);
  assert.equal(log[0]![3], true, "prepare is strict");
  for (const mode of ["pi", "model"] as const) {
    const c = mk({ team: lcTeam(), modelDefault: mode, containers: true });
    const cr = await lcRun(c, { container: true, team: { roles: ["backend"], models: { lead: "lm/m1", backend: "lm/m1" } } });
    assert.deepEqual([cr.error?.message, cr.error?.why, cr.error?.container, c.spawnCalls.length], ["bad_request", "model", true, 0], mode);
  }
  const solo = mk({ team: lcTeam(), modelDefault: "pi" });
  const sr = await lcRun(solo, {});
  assert.equal(sr.error, undefined, "a Solo start without a model is the message handler's business");
  assert.deepEqual(solo.agentModels, [{}]);
  assert.equal(sr.waited < 20_000, true, "no known default here: no wait");
  assert.deepEqual(sr.done!.models, [{ key: "solo", want: "default", state: "not_reported" }]);
});

test("[lc130-L] unset: a team without models starts as before, prepare not strict", async () => {
  const log: unknown[][] = [];
  const f = mk({ team: lcTeam(log), modelDefault: "unset" });
  const r = await lcRun(f, { team: { roles: ["backend"] } }, [lcPane("w1:p1", "lead", "lm/m1"), lcPane("w1:p2", "backend", "lm/m2")]);
  assert.equal(r.error, undefined);
  assert.equal(log[0]![3], false);
});

test("[lc130-L] specialists only: models.lead starts the lead, extraModels reaches each Add (over extraModel)", async () => {
  const { templates } = extraTemplates();
  const adds: Array<Record<string, unknown>> = [];
  const f = mk({ team: lcTeam(), templates, members: lcMembers(adds) as never });
  const r = await lcRun(f, { team: { roles: [], extras: ["frontend", "backend-developer"], models: { lead: "openrouter/openai/gpt-4.1" }, extraModel: "lm/m1", extraModels: { frontend: "lm/qwen:high" } } },
    [lcPane("w1:p1", undefined, "openrouter/openai/gpt-4.1"), lcPane("w1:p2", "frontend2", "lm/qwen:high"), lcPane("w1:p3", "backend2", "lm/m2")]);
  assert.equal(r.error, undefined);
  assert.deepEqual(f.agentModels, [{ model: "openrouter/openai/gpt-4.1" }]);
  assert.deepEqual(adds.map((a) => [a.template, a.model]), [["frontend", "lm/qwen:high"], ["backend-developer", "lm/m1"]]);
  assert.deepEqual(r.done!.team!.models, [
    { key: "lead", want: "openrouter/openai/gpt-4.1", got: "openrouter/openai/gpt-4.1", state: "same" },
    { key: "frontend", want: "lm/qwen:high", got: "lm/qwen:high", state: "same" }, // the template id, not the member key
    { key: "backend-developer", want: "lm/m1", got: "lm/m2", state: "different" },
  ]);
  for (const [what, team] of [
    ["an unlisted lead", { roles: [], extras: ["frontend"], models: { lead: "lm/gone" } }],
    ["a role key", { roles: [], extras: ["frontend"], models: { backend: "lm/m1" } }],
  ] as const) {
    const g = mk({ team: lcTeam(), templates, members: lcMembers() as never });
    const bad = await lcRun(g, { team });
    assert.deepEqual([bad.error?.message, bad.error?.why, g.spawnCalls.length], ["bad_request", "model", 0], what);
  }
});

test("[lc130-L] the launch check: team lead and roles; nothing reported is not_reported after 20 s", async () => {
  const f = mk({ team: lcTeam() });
  const r = await lcRun(f, { team: { roles: ["backend", "tests"] } }, [lcPane("w1:p1", "lead", "lm/m1"), lcPane("w1:p2", "backend", "lm/m1"), lcPane("w1:p3", "tests")]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.done!.team!.models, [
    { key: "lead", want: "lm/m1", got: "lm/m1", state: "same" },
    { key: "backend", want: "lm/m2", got: "lm/m1", state: "different" },
    { key: "tests", want: "lm/m2", state: "not_reported" },
  ]);
  assert.ok(r.waited >= 20_000, `waited ${r.waited}`);
});

test("[lc130-L] the launch check: Solo with a model reports on session.progress; a container team is not checked", async () => {
  const f = mk({ team: lcTeam() });
  const r = await lcRun(f, { model: "lm/m1" }, [lcPane("w1:p1", "pi", "lm/m2")]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.done!.models, [{ key: "solo", want: "lm/m1", got: "lm/m2", state: "different" }]);
});

test("[lc130-L] Stop during the launch check ends it at once and no model states are sent", async () => {
  const f = mk({ team: lcTeam() });
  const cwd = lcCwd();
  f.dirs.add(cwd); f.enterable.add(cwd);
  const p = f.lc.newSession({ name: "webui-test-1", cwd, model: "lm/m1" }, f.P, "fp-1");
  await finishNew(f);
  for (let j = 0; j < 30; j++) await new Promise((r) => setImmediate(r));
  const stop = f.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  for (let i = 0; i < 4; i++) { for (let j = 0; j < 10; j++) await new Promise((r) => setImmediate(r)); f.clock.t += 250; f.timers.fire(250); }
  await stop;
  await p;
  const done = f.progress.filter((x) => x.step === "done").at(-1)!;
  assert.equal("models" in done, false);
  assert.deepEqual(f.stopCalls, ["webui-test-1"]);
});

// --- [lc130-L3] review fixes: the check holds no lock, pi's default is checked, template ids ----
test("[lc130-L3] a specialist whose template id is also a picked role keeps its member key: no key twice", async () => {
  const { templates } = extraTemplates();
  const f = mk({ team: lcTeam(), templates, members: lcMembers() as never });
  const r = await lcRun(f, { team: { roles: ["frontend"], extras: ["frontend"], extraModel: "lm/m1" } },
    [lcPane("w1:p1", "lead", "lm/m1"), lcPane("w1:p2", "frontend", "lm/m2"), lcPane("w1:p3", "frontend2", "lm/m1")]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.done!.team!.models!.map((m) => [m.key, m.state]), [["lead", "same"], ["frontend", "same"], ["frontend2", "same"]]);
  assert.ok(validLaunchModels(r.done!.team!.models), "the client's parser takes it");
});

const pass = async (f: ReturnType<typeof mk>, ms: number) => {
  for (let i = 0; i < ms / 250; i++) {
    for (let j = 0; j < 5; j++) await new Promise((r) => setImmediate(r));
    f.clock.t += 250;
    f.timers.fire(250);
  }
  for (let j = 0; j < 5; j++) await new Promise((r) => setImmediate(r));
};
/** A Solo start with a model whose pane never reports: left inside its launch check. */
const inCheck = async (f: ReturnType<typeof mk>, req: Record<string, unknown> = { model: "lm/m1" }) => {
  const cwd = lcCwd();
  f.dirs.add(cwd); f.enterable.add(cwd);
  const state = { settled: false };
  const p = f.lc.newSession({ name: "webui-test-1", cwd, ...req } as never, f.P, "fp-1").finally(() => { state.settled = true; });
  await finishNew(f, [lcPane("w1:p1", "pi")]);
  for (let j = 0; j < 30; j++) await new Promise((r) => setImmediate(r));
  return { p, state, done: () => f.progress.filter((x) => x.step === "done").at(-1) };
};
const busy = (f: ReturnType<typeof mk>, name: string) => f.lc.withMutex(name, async () => "free").then((v) => v, (e: Error) => e.message);

test("[lc130-L3] the launch check holds no lock: other operations are not busy while it waits, and no cooldown follows it", async () => {
  const f = mk({ team: lcTeam() });
  const c = await inCheck(f);
  await pass(f, 2_250); // the ordinary 2 s cooldown of a finished start
  assert.equal(c.state.settled, false, "still waiting for the report");
  assert.equal(await busy(f, "webui-test-2"), "free");
  await pass(f, 20_000);
  await c.p;
  assert.deepEqual(c.done()!.models, [{ key: "solo", want: "lm/m1", state: "not_reported" }]);
  assert.equal(await busy(f, "webui-test-2"), "free", "the cooldown is not armed a second time");
});

test("[lc130-L3] the start that was checked frees nothing it no longer holds", async () => {
  const f = mk({ team: lcTeam() });
  const c = await inCheck(f);
  await pass(f, 2_250);
  let letGo!: () => void;
  const stopped = new Promise<void>((r) => { letGo = r; });
  f.fl.stopGate = stopped;
  const stop = f.lc.stopSession("webui-test-1", "webui-test-1", "fp-1"); // holds the name while herdr stops
  await pass(f, 500);
  await c.p; // the check ended with the Stop, and the start op is over
  assert.equal("models" in c.done()!, false);
  await pass(f, 2_250); // past any cooldown: only the name's owner may answer busy
  assert.equal(await busy(f, "webui-test-1"), "busy", "the Stop still owns the name");
  letGo();
  await stop;
});

test("[lc130-L3] logout-all ends a running launch check", async () => {
  const f = mk({ team: lcTeam() });
  const c = await inCheck(f);
  await f.lc.cancelTeams();
  await pass(f, 500);
  assert.equal(c.state.settled, true);
  assert.equal("models" in c.done()!, false);
});

test("[lc130-L3] Solo under pi's default: checked against the listed default, no model passed", async () => {
  const withDefault = (ref: string | undefined, asked: string[] = []) => ({ ...lcTeam(), piDefault: async () => { asked.push("piDefault"); return ref; } }) as unknown as TeamService;
  for (const [what, def, reported, want] of [
    ["same", "lm/m1", "lm/m1", [{ key: "solo", want: "lm/m1", got: "lm/m1", state: "same" }]],
    ["different", "lm/m1", "lm/m2", [{ key: "solo", want: "lm/m1", got: "lm/m2", state: "different" }]],
    ["no known default", undefined, "lm/m2", [{ key: "solo", want: "default", state: "not_reported" }]],
    ["a default pi does not list", "lm/gone", "lm/m2", [{ key: "solo", want: "default", state: "not_reported" }]],
  ] as const) {
    const f = mk({ team: withDefault(def), modelDefault: "pi" });
    const r = await lcRun(f, {}, [lcPane("w1:p1", "pi", reported)]);
    assert.equal(r.error, undefined, what);
    assert.deepEqual(f.agentModels, [{}], `${what}: nothing is passed to pi`);
    assert.deepEqual(r.done!.models, want, what);
    assert.ok(validLaunchModels(r.done!.models), what);
    assert.ok(r.waited < 20_000, `${what}: no wait for an expectation that does not exist`);
  }
  for (const mode of ["unset", "model"] as const) {
    const asked: string[] = [];
    const f = mk({ team: withDefault("lm/m1", asked), modelDefault: mode });
    const r = await lcRun(f, {}, [lcPane("w1:p1", "pi", "lm/m2")]);
    assert.deepEqual(["models" in r.done!, asked], [false, []], mode);
  }
});

test("[lc130-L3] Stop while pi's default is still being looked up: not limit, and no states are sent", async () => {
  let answer!: (ref: string) => void;
  const team = { ...lcTeam(), piDefault: () => new Promise<string>((r) => { answer = r; }) } as unknown as TeamService;
  const f = mk({ team, modelDefault: "pi" });
  const c = await inCheck(f, {});
  await f.lc.stopSession("webui-test-1", "webui-test-1", "fp-1");
  answer("lm/m1");
  await pass(f, 500);
  assert.equal(c.state.settled, true);
  assert.equal("models" in c.done()!, false);
});
