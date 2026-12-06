import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentStart, deleteSession, listSessions, spawnServer, stopSession, stopUnit, unitNameFor, unitState, workspaceCreate } from "./cli.ts";
import { childEnv } from "./env.ts";
import { isPaneId, isSessionName, isUnitName } from "../ids.ts";

const fakeBin = fileURLToPath(new URL("../fakeherdr.mjs", import.meta.url));
const fakeSd = fileURLToPath(new URL("../fakesystemd.mjs", import.meta.url));
let dir: string;
let runBin: string, ctlBin: string;
// pidFile: every fake herdr child appends its pid, so after() can wait for them to be really gone
const writeState = (s: unknown) => writeFileSync(join(dir, "cfg", "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), ...(s as object) }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const writeSd = (s: unknown) => writeFileSync(join(dir, "cfg", "herdr-webui", "fakesystemd-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), ...(s as object) }));
const argvLog = () =>
  readFileSync(join(dir, "argv.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const sdLog = () =>
  readFileSync(join(dir, "sdargv.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

// Shape from the M0 spike: herdr session list --json -> {sessions:[{default,name,running,session_dir,socket_path}]}
const sessions = [
  { default: true, name: "default", running: true, session_dir: "/home/u/.config/herdr", socket_path: "/home/u/.config/herdr/herdr.sock" },
  { default: false, name: "webui-test-1", running: false, session_dir: "/home/u/.config/herdr/sessions/webui-test-1", socket_path: "/home/u/.config/herdr/sessions/webui-test-1/herdr.sock" },
];

before(() => {
  dir = mkdtempSync(join(tmpdir(), "herdr-cli-"));
  mkdirSync(join(dir, "cfg", "herdr-webui"), { recursive: true });
  process.env.XDG_CONFIG_HOME = join(dir, "cfg");
  chmodSync(fakeBin, 0o755);
  writeState({ sessions, argvLog: join(dir, "argv.jsonl") });
  // the fake systemd-run/systemctl: same script, its name decides which one it is
  mkdirSync(join(dir, "bin"), { recursive: true });
  for (const name of ["systemd-run", "systemctl"]) {
    copyFileSync(fakeSd, join(dir, "bin", name));
    chmodSync(join(dir, "bin", name), 0o755);
  }
  runBin = join(dir, "bin", "systemd-run");
  ctlBin = join(dir, "bin", "systemctl");
  writeSd({ argvLog: join(dir, "sdargv.jsonl") });
});
after(async () => {
  // rm-ing while a fake child still writes into `dir` races it: ENOTEMPTY fails the
  // whole file, or the child recreates the removed dir (a leaked /tmp/herdr-cli-*).
  // Wait until every fake herdr child ever started is dead, then rm.
  let pids: number[] = [];
  try {
    pids = readFileSync(join(dir, "pids.txt"), "utf8").split("\n").filter(Boolean).map(Number);
  } catch {
    /* no child was ever started */
  }
  const end = Date.now() + 3000;
  while (Date.now() < end && pids.some(alive)) await sleep(20);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test("listSessions parses the fake herdr's json", async () => {
  assert.deepEqual(await listSessions(fakeBin), [
    { name: "default", running: true, directory: "/home/u/.config/herdr", socket: "/home/u/.config/herdr/herdr.sock", default: true },
    { name: "webui-test-1", running: false, directory: "/home/u/.config/herdr/sessions/webui-test-1", socket: "/home/u/.config/herdr/sessions/webui-test-1/herdr.sock", default: false },
  ]);
});

test("stopSession runs argv [session,stop,name,--json] with no shell", async () => {
  await stopSession(fakeBin, "default");
  assert.deepEqual(argvLog().at(-1), ["session", "stop", "default", "--json"]);
});

test("cli failures map to error codes, never stderr text", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), stopFail: "session_not_found" });
  await assert.rejects(stopSession(fakeBin, "nope"), /not_found/);
  writeState({ argvLog: join(dir, "argv.jsonl"), stopFail: "server_not_running" });
  await assert.rejects(stopSession(fakeBin, "default"), /failed/);
  await assert.rejects(listSessions("/nonexistent/herdr"), /failed/);
});

test("stopSession rejects option-shaped names before spawning", async () => {
  const before = argvLog().length; // the log accumulates across this file's tests
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await assert.rejects(stopSession(fakeBin, "-evil"), /not_found/);
  await assert.rejects(stopSession(fakeBin, "../x"), /not_found/);
  await assert.rejects(stopSession(fakeBin, ""), /not_found/);
  assert.equal(argvLog().length, before, "no child was spawned");
});

// --- lifecycle wrappers (session lifecycle spec) -----------------------------------------------

const unit = "herdr-webui-webui-test-1-0123abcd.service";

test("x.service is a valid session name and the unit name still ends with a random suffix and .service", () => {
  assert.ok(isSessionName("x.service"));
  const pinned = unitNameFor("x.service", () => "0123abcd");
  assert.equal(pinned, "herdr-webui-x.service-0123abcd.service");
  assert.ok(isUnitName(pinned));
  const r = unitNameFor("webui-test-1");
  assert.match(r, /^herdr-webui-webui-test-1-[0-9a-f]{8}\.service$/);
  assert.notEqual(r, unitNameFor("webui-test-1"), "a fresh suffix every call");
});

// built inside each test: runBin and XDG_CONFIG_HOME only exist after before() ran
const spawnOpts = () => ({
  systemdRunBin: runBin, herdrBin: "/usr/bin/herdr", name: "webui-test-1", unit,
  path: "/usr/bin:/bin",
  // the fake runs via `#!/usr/bin/env node`, so its PATH must contain node itself;
  // production systemd-run is a real binary and needs nothing from PATH
  env: { PATH: dirname(process.execPath), HOME: "/h", LANG: "en_US.UTF-8", XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME! },
});

const specArgv = (o: { unit: string; path: string; xdg?: string; lang?: boolean; herdrBin?: string }) => [
  "--user", "--collect", "--quiet",
  `--unit=${o.unit}`,
  "--property=Type=simple",
  "--property=KillMode=control-group",
  "--property=TimeoutStopSec=15s",
  "--property=StandardOutput=null",
  "--property=UnsetEnvironment=HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV",
  `--setenv=PATH=${o.path}`,
  "--setenv=HOME",
  ...(o.lang ? ["--setenv=LANG"] : []), // only when the app's own LANG is non-empty (task 0 fact b)
  ...(o.xdg ? [`--setenv=XDG_CONFIG_HOME=${o.xdg}`] : []), // the VALUE: never a bare name
  "--", o.herdrBin ?? "/usr/bin/herdr", "--session", "webui-test-1", "server",
];

test("spawnServer argv equals the spec command exactly (fake systemd-run records argv)", async () => {
  writeSd({ argvLog: join(dir, "sdargv.jsonl") });
  await spawnServer(spawnOpts());
  const rec = sdLog().at(-1);
  assert.equal(rec.mode, "systemd-run");
  assert.deepEqual(rec.argv, specArgv({ unit, path: "/usr/bin:/bin", lang: true, xdg: process.env.XDG_CONFIG_HOME }));
  // no LANG in env: no --setenv=LANG (XDG still carries its value)
  await spawnServer({ ...spawnOpts(), env: { PATH: dirname(process.execPath), HOME: "/h", XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME! } });
  assert.deepEqual(sdLog().at(-1).argv, specArgv({ unit, path: "/usr/bin:/bin", xdg: process.env.XDG_CONFIG_HOME }));
  // empty or relative values set nothing (XDG_RUNTIME_DIR keeps the fake reachable)
  await spawnServer({ ...spawnOpts(), env: { ...spawnOpts().env, LANG: "", XDG_CONFIG_HOME: "relative", XDG_RUNTIME_DIR: join(dir, "cfg") } });
  assert.deepEqual(sdLog().at(-1).argv, specArgv({ unit, path: "/usr/bin:/bin" }));
});

test("spawnServer passes no shell and an allowlisted env", async () => {
  writeSd({ argvLog: join(dir, "sdargv.jsonl") });
  // the wrapper allowlists the env ITSELF: the caller cannot smuggle anything through
  await spawnServer({ ...spawnOpts(), env: { ...spawnOpts().env, SECRET: "nope", USER: "u" } });
  const rec = sdLog().at(-1);
  assert.deepEqual(rec.envKeys, ["HOME", "LANG", "PATH", "USER", "XDG_CONFIG_HOME"], "childEnv, nothing inherited");
  // an exact argv array also proves no shell: `sh -c` would hand the child a single string
  assert.ok(rec.argv.includes("--property=UnsetEnvironment=HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV"));
  // invalid names/units/paths are refused before any child exists
  const n = sdLog().length;
  writeSd({ argvLog: join(dir, "sdargv.jsonl") });
  await assert.rejects(spawnServer({ ...spawnOpts(), unit: "herdr-webui-*.service" }), /failed/);
  await assert.rejects(spawnServer({ ...spawnOpts(), unit: "herdr-webui-other-1-0123abcd.service" }), /failed/, "the unit belongs to THIS request's name");
  await assert.rejects(spawnServer({ ...spawnOpts(), name: "-x" }), /failed/);
  await assert.rejects(spawnServer({ ...spawnOpts(), systemdRunBin: "systemd-run" }), /failed/);
  await assert.rejects(spawnServer({ ...spawnOpts(), herdrBin: "herdr" }), /failed/);
  await assert.rejects(spawnServer({ ...spawnOpts(), path: "" }), /failed/);
  await assert.rejects(spawnServer({ ...spawnOpts(), path: "/usr/bin:relative" }), /failed/, "every :-part must be absolute");
  await assert.rejects(spawnServer({ ...spawnOpts(), path: "/" + "a".repeat(2048) }), /failed/, "at most 2048 chars");
  assert.equal(sdLog().length, n, "no child was spawned");
  // a non-zero exit from systemd-run itself is a failure
  writeSd({ argvLog: join(dir, "sdargv.jsonl"), runFail: true });
  await assert.rejects(spawnServer(spawnOpts()), /failed/);
});

test("unitState parses ActiveState and MainPID", async () => {
  writeSd({ argvLog: join(dir, "sdargv.jsonl"), showActive: "inactive", showMainPid: 0 });
  assert.deepEqual(await unitState(ctlBin, unit), { active: false, mainPid: 0 });
  const rec = sdLog().at(-1);
  assert.equal(rec.mode, "systemctl");
  assert.deepEqual(rec.argv, ["--user", "show", "-p", "ActiveState,MainPID", unit]);
  writeSd({ argvLog: join(dir, "sdargv.jsonl"), showActive: "active", showMainPid: 999 });
  assert.deepEqual(await unitState(ctlBin, unit), { active: true, mainPid: 999 });
  writeSd({ argvLog: join(dir, "sdargv.jsonl"), showFail: true });
  await assert.rejects(unitState(ctlBin, unit), /failed/);
});

test("stopUnit refuses a name that is not isUnitName", async () => {
  writeSd({ argvLog: join(dir, "sdargv.jsonl") });
  const n = sdLog().length;
  for (const bad of ["herdr-webui-x.service", "herdr-webui-x-0123ABC.service", "herdr-webui-*.service", "a/b", ""]) {
    await assert.rejects(stopUnit(ctlBin, bad), /failed/, bad);
  }
  assert.equal(sdLog().length, n, "no child was spawned");
  await stopUnit(ctlBin, unit);
  assert.deepEqual(sdLog().at(-1).argv, ["--user", "stop", unit]);
  writeSd({ argvLog: join(dir, "sdargv.jsonl"), stopFail: true });
  await assert.rejects(stopUnit(ctlBin, unit), /failed/);
});

test("workspaceCreate returns the root pane and rejects a malformed pane id", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl") });
  const got = await workspaceCreate(fakeBin, "webui-test-1", "/home/u/dev", "webui-test-1");
  assert.deepEqual(got, { workspaceId: "w1", rootPane: "w1:p1" });
  assert.deepEqual(argvLog().at(-1), ["--session", "webui-test-1", "workspace", "create", "--cwd", "/home/u/dev", "--label", "webui-test-1"]);
  writeState({ argvLog: join(dir, "argv.jsonl"), rootPane: "bad pane" });
  await assert.rejects(workspaceCreate(fakeBin, "webui-test-1", "/home/u/dev", "l"), /failed/);
  writeState({ argvLog: join(dir, "argv.jsonl"), workspaceCreateFail: "workspace_create_failed" });
  await assert.rejects(workspaceCreate(fakeBin, "webui-test-1", "/home/u/dev", "l"), /failed/);
  // names, labels and a relative cwd are refused before spawning (a label is a
  // positional argument: anything option-shaped would be read as an option)
  const n = argvLog().length;
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await assert.rejects(workspaceCreate(fakeBin, "../x", "/d", "l"), /failed/);
  await assert.rejects(workspaceCreate(fakeBin, "webui-test-1", "relative", "l"), /failed/);
  await assert.rejects(workspaceCreate(fakeBin, "webui-test-1", "/d", "-x"), /failed/);
  assert.equal(argvLog().length, n, "no child was spawned");
});

test("listSessions maps the default flag", async () => {
  writeState({
    argvLog: join(dir, "argv.jsonl"),
    sessions: [
      { default: true, name: "default", running: true, session_dir: "/a", socket_path: "/a/s" },
      { default: false, name: "x", running: false, session_dir: "/b", socket_path: "/b/s" },
    ],
  });
  const got = await listSessions(fakeBin);
  assert.equal(got[0].default, true);
  assert.equal(got[1].default, false);
});

test("agentStart has its own 75 s limit (injectable)", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await agentStart(fakeBin, "webui-test-1", "w1:p1"); // agent name defaults to pi
  // the wrapper limit is herdr's timeout + 5 s: herdr's own error wins, SIGKILL is the backstop
  assert.deepEqual(argvLog().at(-1), ["--session", "webui-test-1", "agent", "start", "pi", "--kind", "pi", "--pane", "w1:p1", "--timeout", "70000"]);
  // an injected limit reaches herdr too (9 s wrapper -> 4 s herdr, still above its 3 s floor)
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await agentStart(fakeBin, "webui-test-1", "w1:p1", "pi", 9_000);
  assert.deepEqual(argvLog().at(-1).slice(-2), ["--timeout", "4000"]);
  // herdr's own timeout error arrives on stderr and is mapped to "timeout"
  writeState({ argvLog: join(dir, "argv.jsonl"), agentStartFail: "timeout" });
  await assert.rejects(agentStart(fakeBin, "webui-test-1", "w1:p1"), /timeout/);
  writeState({ argvLog: join(dir, "argv.jsonl"), agentStartFail: "agent_not_ready" });
  await assert.rejects(agentStart(fakeBin, "webui-test-1", "w1:p1"), /failed/);
  // limits that would give herdr <= 3000 ms (its floor) or > 300000 (its cap) are refused
  const n = argvLog().length;
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await assert.rejects(agentStart(fakeBin, "webui-test-1", "w1:p1", "pi", 8_000), /failed/);
  await assert.rejects(agentStart(fakeBin, "webui-test-1", "w1:p1", "pi", 400_000), /failed/);
  // the agent NAME is positional: option-shaped names are refused before argv
  await assert.rejects(agentStart(fakeBin, "webui-test-1", "w1:p1", "--kind"), /failed/);
  await assert.rejects(agentStart(fakeBin, "../x", "w1:p1"), /failed/);
  await assert.rejects(agentStart(fakeBin, "webui-test-1", "bad pane"), /failed/);
  assert.equal(argvLog().length, n, "no child was spawned");
});

test("deleteSession runs argv [session,delete,name,--json] and maps failures", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await deleteSession(fakeBin, "webui-test-1");
  assert.deepEqual(argvLog().at(-1), ["session", "delete", "webui-test-1", "--json"]);
  writeState({ argvLog: join(dir, "argv.jsonl"), deleteFail: "session_not_found" });
  await assert.rejects(deleteSession(fakeBin, "nope"), /not_found/);
  writeState({ argvLog: join(dir, "argv.jsonl"), deleteFail: "session_running" });
  await assert.rejects(deleteSession(fakeBin, "x"), /failed/); // codes only, never herdr's text
  const n = argvLog().length;
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await assert.rejects(deleteSession(fakeBin, "-x"), /not_found/);
  assert.equal(argvLog().length, n, "no child was spawned");
});

// Integration against the REAL herdr binary, so a fake/real drift cannot hide again
// (fix round 1, CRITICAL: the fake once modeled workspace create's answer as strings).
// Opt-in: HW_REAL_HERDR=1. Uses a throwaway webui-test-<hex> session that is stopped
// and deleted afterwards; the session lands under the test's temp XDG_CONFIG_HOME.
test("real herdr: workspace create returns the real object shape (set HW_REAL_HERDR=1)", { skip: process.env.HW_REAL_HERDR === "1" ? false : "set HW_REAL_HERDR=1" }, async () => {
  const bin = join(homedir(), ".local", "bin", "herdr");
  if (!existsSync(bin)) return; // nothing to test against on this machine
  const name = `webui-test-${randomBytes(3).toString("hex")}`;
  const cwd = mkdtempSync(join(tmpdir(), "hw-real-ws-"));
  const child = spawn(bin, ["--session", name, "server"], { env: childEnv(process.env), stdio: "ignore" });
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        up = (await listSessions(bin)).some((s) => s.name === name && s.running);
      } catch {
        /* not up yet */
      }
    }
    assert.ok(up, "the throwaway server came up");
    const ws = await workspaceCreate(bin, name, cwd, name);
    assert.ok(isPaneId(ws.rootPane), `real root_pane.pane_id shape, got ${JSON.stringify(ws)}`);
    assert.ok(ws.workspaceId.length > 0, "real workspace.workspace_id shape");
  } finally {
    try { await stopSession(bin, name); } catch { /* already gone */ }
    try { await deleteSession(bin, name); } catch { /* already gone */ }
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
    const end = Date.now() + 3000; // the dying server may still write into its dirs
    while (Date.now() < end && child.pid !== undefined && alive(child.pid)) await sleep(20);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// --- team start: the lead name (start team spec, B5a) ----------------------------------------------

test("agentStart leadName: valid, the argv ends -- --name <session>.lead; invalid refuses before any spawn", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await agentStart(fakeBin, "webui-test-1", "w1:p1", "pi", 75_000, "webui-test-1.lead");
  assert.deepEqual(argvLog().at(-1), ["--session", "webui-test-1", "agent", "start", "pi", "--kind", "pi", "--pane", "w1:p1", "--timeout", "70000", "--", "--name", "webui-test-1.lead"]);
  // without leadName the argv is byte-identical to before
  writeState({ argvLog: join(dir, "argv.jsonl") });
  await agentStart(fakeBin, "webui-test-1", "w1:p1");
  assert.deepEqual(argvLog().at(-1), ["--session", "webui-test-1", "agent", "start", "pi", "--kind", "pi", "--pane", "w1:p1", "--timeout", "70000"]);
  for (const bad of ["other.lead", "webui-test-1.leader", "-x.lead", "webui-test-1.lead x", "webui-test-1.lead;x", `${"a".repeat(50)}.lead`, "webui-test-1.lead\n"]) {
    writeState({ argvLog: join(dir, "argv.jsonl") });
    const n = argvLog().length;
    await assert.rejects(agentStart(fakeBin, "webui-test-1", "w1:p1", "pi", 75_000, bad), /failed/, JSON.stringify(bad));
    assert.equal(argvLog().length, n, `nothing spawned for ${JSON.stringify(bad)}`);
  }
});
