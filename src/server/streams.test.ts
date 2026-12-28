import { tmpDir } from "./testtmp.ts";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createStreamManager, refuses, FILL_HOLD_MS, type StreamManager } from "./streams.ts";
import { setReachDataDir } from "./herdr/cli.ts";
import { createAudit, type Audit } from "./audit.ts";
import type { Hub } from "./hub.ts";
import type { ServerMsg } from "../shared/protocol.ts";

const fakeBin = fileURLToPath(new URL("./fakeherdr.mjs", import.meta.url));
let dir: string;
const managers: StreamManager[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000, what = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(20);
  }
  assert.ok(false, `timeout waiting for ${what}`);
}

const b64 = (s: string) => Buffer.from(s).toString("base64");
// pidFile: every fake child appends its pid, so after() can wait for them to be really gone
const writeState = (s: Record<string, unknown>) =>
  writeFileSync(join(dir, "cfg", "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), ...s }));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const argvLog = () => {
  try {
    return readFileSync(join(dir, "argv.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [] as unknown[];
  }
};
const spawnsOf = (mode: string) => argvLog().filter((e: any) => Array.isArray(e) && e[2] === "terminal" && e[4] === mode);
const exitsOf = () => argvLog().filter((e: any) => Array.isArray(e) && e[0] === "EXIT");

// A controllable Hub stub; the real hub is covered by hub.test.ts.
function fakeHub(opts: { state?: string; panes?: string[] } = {}): Hub & { changeInstance(quiet?: boolean): void } {
  const st = { instance: "inst-1", panes: new Set(opts.panes ?? ["w1:p1", "w1:p2"]) };
  const treeSubs = new Set<(t: unknown) => void>();
  const fire = () => {
    for (const fn of [...treeSubs]) fn({ name: "webui-test-1", instance: st.instance, workspaces: [], panes: {} });
  };
  return {
    sessions: () => [
      {
        name: "webui-test-1", state: (opts.state ?? "running") as any, directory: "/d",
        counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 },
      },
    ],
    tree: () => undefined,
    onList: () => () => {},
    onTree: (_name: string, fn: (t: unknown) => void) => {
      treeSubs.add(fn);
      return () => treeSubs.delete(fn);
    },
    instanceOf: () => st.instance,
    paneExists: (name: string, pane: string, instance: string) =>
      (opts.state ?? "running") === "running" && name === "webui-test-1" && st.panes.has(pane) && instance === st.instance,
    paneSize: () => ({ cols: 100, rows: 30 }),
    promptGate: () => ({ ok: true }), // reply-box T3: inert (these tests never prompt)
    prompt: async () => {},
    tabExists: () => true, // tab rename R2: inert (these tests never rename)
    tabGate: () => ({ ok: true, unchanged: false }),
    renameTab: async () => {},
    stop: async () => {},
    close: () => {},
    changeInstance: (quiet = false) => {
      st.instance = st.instance === "inst-1" ? "inst-2" : "inst-1";
      if (!quiet) fire();
    },
  } as unknown as Hub & { changeInstance(quiet?: boolean): void };
}

function newManager(
  hub: Hub,
  audit?: Audit,
  limits?: Record<string, number>,
  sizeFn?: (session: string, pane: string) => Promise<{ cols: number; rows: number } | undefined>,
  containerSize?: (session: string, pane: string) => Promise<{ cols: number; rows: number } | undefined> | undefined,
  onInput?: (session: string, pane: string) => void,
): StreamManager {
  const mgr = createStreamManager({
    bin: fakeBin,
    hub,
    audit: audit ?? createAudit(() => {}),
    limits: limits as any,
    livePtySize: sizeFn, // undefined -> the real lookup against the fake binary
    ...(containerSize !== undefined ? { containerSize } : {}),
    ...(onInput !== undefined ? { onInput } : {}),
  });
  managers.push(mgr);
  return mgr;
}

function connect(mgr: StreamManager, fp = "fp-a") {
  const msgs: ServerMsg[] = [];
  let amount = 0;
  const conn = mgr.connection(fp, (m) => msgs.push(m), () => amount);
  return { conn, msgs, setAmount: (n: number) => void (amount = n) };
}
const framesOf = (msgs: ServerMsg[], sid: number) =>
  msgs.filter((m): m is Extract<ServerMsg, { t: "term.frame" }> => m.t === "term.frame" && m.sid === sid);

before(() => {
  dir = tmpDir("herdr-streams-");
  setReachDataDir(join(dir, "appdata")); // node --test runs each FILE in its own process: this is the only trusted dir here
  mkdirSync(join(dir, "cfg", "herdr-webui"), { recursive: true });
  process.env.XDG_CONFIG_HOME = join(dir, "cfg");
  chmodSync(fakeBin, 0o755);
});
beforeEach(() => {
  for (const m of managers.splice(0)) m.closeAll();
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 5 });
  try {
    writeFileSync(join(dir, "argv.jsonl"), ""); // spawn/EXIT counts are per-test
  } catch {
    /* first run */
  }
});
after(async () => {
  for (const m of managers) m.closeAll();
  // closeAll only SIGNALS the fake children; each appends its EXIT line to argv.jsonl in `dir` as it
  // dies. rm-ing before they are gone races them: ENOTEMPTY fails the whole file, or the log recreates
  // the removed dir (a leaked /tmp/herdr-streams-*). Wait until every child ever started is dead, then rm.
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

test("open respects the 4 per-connection and 16 global caps", async () => {
  const hub = fakeHub();
  const mgr = newManager(hub);
  const a = connect(mgr, "a");
  for (let sid = 1; sid <= 4; sid++) a.conn.open(sid, "webui-test-1", "w1:p1", "inst-1");
  a.conn.open(5, "webui-test-1", "w1:p1", "inst-1");
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "limit" && m.ref === "5"), 3000, "per-connection limit");
  for (const fp of ["b", "c", "d"]) {
    const c = connect(mgr, fp);
    for (let sid = 1; sid <= 4; sid++) c.conn.open(sid, "webui-test-1", "w1:p1", "inst-1");
  }
  const e = connect(mgr, "e");
  e.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => e.msgs.some((m) => m.t === "error" && m.code === "limit"), 3000, "global limit");
  assert.equal(e.msgs.find((m) => m.t === "error")!.ref, "1");
});

test("open of a pane not in the tree is refused", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:pZ", "inst-1");
  a.conn.open(2, "no-such-session", "w1:p1", "inst-1");
  const inc = connect(mgr, "x");
  const mgr2 = newManager(fakeHub({ state: "incompatible" }));
  const b = connect(mgr2);
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => a.msgs.filter((m) => m.t === "error").length >= 2, 3000, "not_found errors");
  assert.deepEqual(
    a.msgs.filter((m) => m.t === "error").map((m) => (m as any).code),
    ["not_found", "not_found"],
  );
  assert.equal(a.msgs.find((m) => m.t === "error")!.ref, "1");
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "incompatible"), 3000, "incompatible error");
  await sleep(150);
  // Scope the spawn count to what THIS test could spawn: a dying child of a previous
  // test can boot and log its argv after this test's log truncate under load.
  const foreignSafe = argvLog().filter(
    (e: any) => Array.isArray(e) && e[0] === "--session" && (String(e[5]) === "w1:pZ" || String(e[1]) === "no-such-session"),
  );
  assert.equal(foreignSafe.length, 0, "no children were spawned for the refused opens");
});

test("observe frames are forwarded verbatim with seq", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "first frame");
  const f = framesOf(a.msgs, 1)[0]!;
  // observe always asks the generous width (task 0 f: herdr crops frames to the
  // request, so a narrower one hides the right edge of a wider pty)
  assert.deepEqual(f, {
    t: "term.frame", sid: 1, seq: 1, full: true, width: 320, height: 30, bytes: b64("hello"),
  });
  // spawned observe wide, never control
  assert.deepEqual(spawnsOf("observe").at(-1), [
    "--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "320", "--rows", "30",
  ]);
});

test("applied sizes feed only control spawns and are dropped when the lease is released", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  const observeArgv = () => argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session" && String(e[5]) === "w1:p1" && e[4] === "observe").at(-1);
  assert.deepEqual(observeArgv(), ["--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "320", "--rows", "30"]);
  // control applies the estimate (rows=viewport_rows, cols=rect estimate)
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "100", "--rows", "30"]);
  // a fit_resize updates the applied size
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 120, 40);
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 120x40")), 3000, "fit applied");
  a.conn.close(1); // the release drops the applied size: a stale entry must never crop a later, externally widened pty (task 0 f2)
  a.conn.open(2, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 2).length >= 1, 3000, "reopened");
  assert.deepEqual(observeArgv(), ["--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "320", "--rows", "30"], "observe always asks the generous width, never a remembered size");
  // a new control lease starts from the estimate again
  a.conn.control(2, false);
  await until(() => spawnsOf("control").length >= 2, 3000, "the new control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "100", "--rows", "30"], "the released lease's size is gone");
});

test("control takes the lease and a second browser gets busy; non-holder input is dropped", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.sid === 1 && m.mode === "control"), 3000, "control mode");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  b.conn.control(1, false);
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy error");
  a.conn.input(1, lease, "hi\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("hi\r")), 3000, "echo of holder input");
  b.conn.input(1, lease, "evil\r"); // non-holder: silently dropped
  await sleep(200);
  assert.ok(!framesOf(b.msgs, 1).some((f) => f.bytes === b64("evil\r")), "non-holder input reached the pane");
  assert.ok(!framesOf(a.msgs, 1).some((f) => f.bytes === b64("evil\r")), "non-holder input reached the pane");
});

test("takeover demotes the first browser and bumps the lease; stale lease input is dropped", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a controls");
  await until(() => spawnsOf("control").length >= 1, 3000, "a's control child booted"); // boot before the takeover kills it
  const lease1 = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  b.conn.control(1, true); // takeover
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.lease === lease1 + 1), 3000, "b took over");
  await until(() => a.msgs.filter((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1).length >= 1, 3000, "a demoted");
  // both control children must have booted (and logged argv) before counting
  await until(() => spawnsOf("control").length >= 2, 3000, "control children booted");
  const spawnCountBefore = spawnsOf("control").length;
  a.conn.input(1, lease1, "STALE\r"); // stale lease: dropped
  await sleep(200);
  assert.ok(!framesOf(a.msgs, 1).some((f) => f.bytes === b64("STALE\r")), "stale-lease input reached the pane");
  assert.ok(!framesOf(b.msgs, 1).some((f) => f.bytes === b64("STALE\r")), "stale-lease input reached the pane");
  assert.equal(spawnsOf("control").length, spawnCountBefore, "no control respawn for a stale lease");
});

test("instance change demotes a control stream and closes it, never adopting the new instance", async () => {
  const hub = fakeHub();
  const mgr = newManager(hub);
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  const observeBefore = spawnsOf("observe").length;
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode")!.lease!;
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  hub.changeInstance(); // herdr restarted: same pane ids, new instance; the tree notification drives the handler
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "demoted");
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "instance"), 3000, "closed with reason instance");
  await sleep(200);
  assert.equal(spawnsOf("control").length, 1, "control is never respawned");
  assert.equal(spawnsOf("observe").length, observeBefore, "no observe respawn under the adopted instance");
  a.conn.input(1, lease, "EVIL\r"); // old lease on the reused pane id must never land (Review Focus 1)
  await sleep(200);
  assert.ok(!framesOf(a.msgs, 1).some((f) => f.bytes === b64("EVIL\r")), "input reached the pane under a new instance");
  a.conn.control(1, false); // the stream is gone, not adopted
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "not_found" && m.ref === "1"), 3000, "not_found");
});

test("a slow connection: only that pane is killed, resynced and respawned after drain", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.open(2, "webui-test-1", "w1:p2", "inst-1");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode")!.lease!;
  // let both panes' initial frames land BEFORE the buffer fills, so only the echo overflows
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(a.msgs, 2).length >= 1, 3000, "initial frames");
  const framesP1Before = framesOf(a.msgs, 1).length;
  const framesP2Before = framesOf(a.msgs, 2).length;
  a.setAmount(2 * 1024 * 1024); // the phone stopped reading
  a.conn.input(1, lease, "x");
  await until(() => a.msgs.some((m) => m.t === "term.resync" && m.sid === 1), 3000, "resync of the slow pane");
  assert.ok(!a.msgs.some((m) => m.t === "term.resync" && m.sid === 2), "the other pane was not killed");
  assert.ok(!a.msgs.some((m) => m.t === "term.closed" && m.sid === 2), "the other pane was not closed");
  assert.equal(exitsOf().filter((e: any) => String(e[1]).includes("w1:p1")).length >= 1, true, "the slow pane's child was killed");
  a.setAmount(200_000); // the buffer drains past highWaterBytes/4 (another pane may keep it above 0 forever)
  await until(() => framesOf(a.msgs, 1).length > framesP1Before, 3000, "respawn after drain");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "demoted to observe on respawn");
  assert.equal(framesOf(a.msgs, 2).length, framesP2Before, "the healthy pane kept its frames flowing or quiet, untouched");
});

test("respawn rate limit ends in term.closed paused", async () => {
  const tick = `{"type":"terminal.frame","seq":1,"full":false,"width":100,"height":30,"encoding":"ansi","bytes":"${b64("tick")}"}\n`;
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, noInitialFrame: true, frames: Array(200).fill(tick) });
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "frames flowing");
  let lastFrames = framesOf(a.msgs, 1).length;
  for (let cycle = 1; cycle <= 7; cycle++) {
    a.setAmount(2 * 1024 * 1024);
    await until(() => a.msgs.filter((m) => m.t === "term.resync").length >= cycle, 3000, `resync ${cycle}`);
    lastFrames = framesOf(a.msgs, 1).length; // frames stop while the child is dead
    a.setAmount(0);
    if (cycle < 7) await until(() => framesOf(a.msgs, 1).length > lastFrames, 3000, `respawn ${cycle}`);
  }
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "paused"), 3000, "paused");
  const framesAtPause = framesOf(a.msgs, 1).length;
  await sleep(150);
  assert.equal(framesOf(a.msgs, 1).length, framesAtPause, "no frames after paused");
});

test("resize is clamped and audited, and only from the lease holder", async () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l));
  const mgr = newManager(fakeHub(), audit);
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode")!.lease!;
  a.conn.resize(1, lease - 1, 10, 10); // stale lease: dropped
  await sleep(100);
  assert.ok(!lines.some((l) => l.includes("fit_resize")), "stale-lease resize was audited");
  a.conn.resize(1, lease, 9999, 1);
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 500x2")), 3000, "clamped resize reached the pane");
  const entry = lines.map((l) => JSON.parse(l)).find((r) => r.event === "fit_resize");
  assert.ok(entry, "fit_resize audited");
  assert.equal(entry.cols, 500);
  assert.equal(entry.rows, 2);
  assert.equal(entry.session, "webui-test-1");
});

test("[af2-edge A1-6] a throw while starting control answers failed and leaves the connection usable", async () => {
  let reachCalls = 0;
  const lines: string[] = [];
  const mgr = createStreamManager({
    bin: fakeBin, hub: fakeHub(), audit: createAudit((l) => lines.push(l)),
    reachOf: () => {
      reachCalls++;
      return reachCalls === 2 ? { root: "/proc/4242/root/cfg", dataDir: join(dir, "appdata") } : undefined;
    },
  });
  managers.push(mgr);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "failed" && m.ref === "1"), 3000, "failed answered");
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "error"), 3000, "stream closed as error");
  const internal = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "internal_error");
  assert.equal(internal.length, 1, "one internal_error audit line");
  assert.equal(internal[0].code, "stream");
  assert.equal(internal[0].name, "Error");
  assert.ok(!lines.join("\n").includes("bad_request"), "the error message is never logged");
  a.conn.open(2, "webui-test-1", "w1:p2", "inst-1");
  await until(() => framesOf(a.msgs, 2).length >= 1, 3000, "a later open still works");
});

test("[af2-edge-r rev2+3] a throw while opening answers failed, removes the stream, frees its slot and audits internal_error once per second", async () => {
  let reachCalls = 0;
  const lines: string[] = [];
  const mgr = createStreamManager({
    bin: fakeBin, hub: fakeHub(), audit: createAudit((l) => lines.push(l)),
    reachOf: () => {
      reachCalls++;
      return reachCalls <= 2 ? { root: "/proc/4242/root/cfg", dataDir: join(dir, "appdata") } : undefined;
    },
  });
  managers.push(mgr);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "failed" && m.ref === "1"), 3000, "failed answered");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => a.msgs.filter((m) => m.t === "error" && m.code === "failed" && m.ref === "1").length === 2, 3000, "second failed answered");
  const closed = a.msgs.filter((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "error");
  assert.equal(closed.length, 2, "each failed open sends term.closed error");
  const internal = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "internal_error");
  assert.equal(internal.length, 1, "two throws in one second audit once");
  assert.equal(internal[0].code, "stream");
  assert.ok(!lines.join("\n").includes("bad_request"), "the error message is never logged");
  for (const sid of [2, 3, 4, 5]) a.conn.open(sid, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 5).length >= 1, 3000, "all four slots are free after the failed opens");
});

test("[af2-edge-r rev2+3] a throw while respawning after a drain ends the stream cleanly and audits internal_error", async () => {
  const tick = `{"type":"terminal.frame","seq":1,"full":false,"width":100,"height":30,"encoding":"ansi","bytes":"${b64("tick")}"}\n`;
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, noInitialFrame: true, frames: Array(100).fill(tick) });
  let reachCalls = 0;
  const lines: string[] = [];
  const mgr = createStreamManager({
    bin: fakeBin, hub: fakeHub(), audit: createAudit((l) => lines.push(l)),
    reachOf: () => {
      reachCalls++;
      return reachCalls === 2 ? { root: "/proc/4242/root/cfg", dataDir: join(dir, "appdata") } : undefined;
    },
  });
  managers.push(mgr);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "frames flowing");
  a.setAmount(2 * 1024 * 1024);
  await until(() => a.msgs.some((m) => m.t === "term.resync" && m.sid === 1), 3000, "resync");
  a.setAmount(0);
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "error"), 3000, "closed with reason error");
  const internal = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "internal_error");
  assert.equal(internal.length, 1);
  assert.equal(internal[0].code, "stream");
  assert.equal(internal[0].name, "Error");
  assert.ok(!lines.join("\n").includes("bad_request"), "the error message is never logged");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "not_found" && m.ref === "1"), 3000, "the stream is gone");
});
test("[af2-host P2-1] a throw while respawning observe after control ends fails the stream cleanly", async () => {
  let reachCalls = 0;
  const lines: string[] = [];
  const mgr = createStreamManager({
    bin: fakeBin, hub: fakeHub(), audit: createAudit((l) => lines.push(l)),
    reachOf: () => {
      reachCalls++;
      return reachCalls >= 3 ? { root: "/proc/4242/root/cfg", dataDir: join(dir, "appdata") } : undefined;
    },
  });
  managers.push(mgr);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.sid === 1), 3000, "control confirmed");
  a.conn.release(1);
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "error"), 3000, "closed with reason error");
  const internal = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "internal_error");
  assert.equal(internal.length, 1, "one internal_error audit line");
  assert.equal(internal[0].code, "stream");
  assert.equal(internal[0].name, "Error");
  assert.ok(!lines.join("\n").includes("bad_request"), "the error message is never logged");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "not_found" && m.ref === "1"), 3000, "the stream is gone and its slot freed");
});

test("[af2-edge A1-5] input and resize on an unconfirmed control lease are dropped; first keys after confirmation pass", async () => {
  const calls: Array<[string, string]> = [];
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 250 });
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 90, rows: 30 }), undefined, (s, p) => calls.push([s, p]));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 250 }); // the control child reads this at spawn
  a.conn.control(1, false);
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "the lease is not confirmed yet");
  a.conn.input(1, 1, "EARLY\r");
  a.conn.resize(1, 1, 120, 40);
  await sleep(80);
  assert.ok(!framesOf(a.msgs, 1).some((f) => f.bytes === b64("EARLY\r")), "input on an unconfirmed lease never reached the pane");
  assert.deepEqual(calls, [], "an unconfirmed lease never counts as input");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.input(1, lease, "first\r");
  a.conn.resize(1, lease, 130, 45);
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("first\r")), 3000, "first keys after confirmation accepted");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("resize 130x45")), 3000, "resize after confirmation accepted");
  assert.deepEqual(calls, [["webui-test-1", "w1:p1"]], "the accepted input counts exactly once");
});

test("[af2-edge-r rev1] a fast resize loop audits fit_resize at most five times per second per pane", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  for (let i = 0; i < 25; i++) a.conn.resize(1, lease, 120 + i, 40);
  await sleep(100);
  const entries = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "fit_resize");
  assert.equal(entries.length, 5, "25 resizes in one second leave five fit_resize audit lines");
  assert.deepEqual(entries.map((e) => [e.cols, e.rows]), [[120, 40], [121, 40], [122, 40], [123, 40], [124, 40]]);
});

test("[af2-edge-r rev1] every resize inside the audit budget is audited, also the same size again", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 120, 40);
  a.conn.resize(1, lease, 120, 40);
  a.conn.resize(1, lease, 121, 40);
  await sleep(100);
  const entries = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "fit_resize");
  assert.deepEqual(entries.map((e) => [e.cols, e.rows]), [[120, 40], [120, 40], [121, 40]]);
});

test("dispose kills every child of the connection", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr);
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.open(2, "webui-test-1", "w1:p2", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(a.msgs, 2).length >= 1, 3000, "both streams");
  a.conn.dispose();
  await until(() => exitsOf().length >= 2, 3000, "children exited");
});

test("two connections with the same browser fingerprint hold separate leases (same sid)", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "same-fp");
  const b = connect(mgr, "same-fp"); // another tab: same cookie, same fp, sids count from 1
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a controls");
  const leaseA = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode")!.lease!;
  b.conn.control(1, false); // same fp, same sid, DIFFERENT connection: must be busy
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy");
  assert.equal(a.msgs.filter((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1).length, 0, "A was not demoted");
  await until(() => spawnsOf("control").length >= 1, 3000, "a's control child booted");
  a.conn.release(1);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "a released");
  b.conn.control(1, false);
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b controls after a released");
  const leaseB = b.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  assert.ok(leaseB !== leaseA, "lease ids grow with every change of holder");
  a.conn.release(1); // same fp + sid: must NOT touch B's lease
  await sleep(200);
  b.conn.input(1, leaseB, "still\r");
  await until(() => framesOf(b.msgs, 1).some((f) => f.bytes === b64("still\r")), 3000, "b still controls after a's rogue release");
});

test("control during a backpressure wait is busy; exactly one child survives the drain", async () => {
  // a dedicated pane id: late EXIT markers of earlier tests' children must not skew the live count
  const mgr = newManager(fakeHub({ panes: ["w1:p1", "w1:p2", "w1:p7"] }));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p7", "inst-1");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode")!.lease!;
  a.setAmount(2 * 1024 * 1024);
  a.conn.input(1, lease, "x");
  await until(() => a.msgs.some((m) => m.t === "term.resync" && m.sid === 1), 3000, "resync");
  a.conn.control(1, false); // during the backpressure wait: busy, and no orphan control child
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy during drain");
  a.setAmount(0);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "demoted at respawn");
  await sleep(300);
  const live = () => {
    const spawns = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session" && String(e[5]) === "w1:p7" && e[2] === "terminal").length;
    const exits = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "EXIT" && String(e[1]).includes("w1:p7")).length;
    return spawns - exits;
  };
  assert.equal(live(), 1, `exactly one live child after the drain, got ${live()}`);
  a.conn.dispose();
  await until(() => live() === 0, 3000, "dispose kills every child");
});

test("control requires the instance the browser opened; a newer instance is not adopted", async () => {
  const hub = fakeHub();
  const mgr = newManager(hub);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "frame");
  hub.changeInstance(true); // quiet: no tree notification, the stream still holds inst-1
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "not_found" && m.ref === "1"), 3000, "not_found");
  assert.equal(spawnsOf("control").length, 0, "no control child was spawned");
});

test("an instance change during a backpressure wait closes the stream, never adopts it", async () => {
  const tick = `{"type":"terminal.frame","seq":1,"full":false,"width":100,"height":30,"encoding":"ansi","bytes":"${b64("tick")}"}\n`;
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, noInitialFrame: true, frames: Array(100).fill(tick) });
  const hub = fakeHub();
  const mgr = newManager(hub);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "frames flowing");
  a.setAmount(2 * 1024 * 1024);
  await until(() => a.msgs.some((m) => m.t === "term.resync" && m.sid === 1), 3000, "resync (backpressure wait)");
  hub.changeInstance(true); // herdr restarted while the pane's child is dead and the drain pending
  a.setAmount(0); // the buffer drains
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1 && m.reason === "instance"), 3000, "closed with reason instance");
  a.conn.control(1, false); // the stream is gone, not adopted
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "not_found" && m.ref === "1"), 3000, "not_found after close");
  await sleep(200);
  assert.equal(spawnsOf("observe").length, 1, "no respawn under the adopted instance");
});

test("an external attached client refuses control: busy with ref, the terminal keeps rendering", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, controlRefuseAttach: true });
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false); // herdr refuses the attach before any frame
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy with ref");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "control was never confirmed");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), "the client never saw control, so it must not see a demotion either");
  await until(() => framesOf(a.msgs, 1).length >= 2, 3000, "the observe respawn keeps rendering");
  a.conn.control(1, true); // the client's explicit Take over
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "takeover succeeds");
});

test("a double tap on Take control respawns with --takeover (our own child was attached)", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  const before = spawnsOf("control").length;
  a.conn.control(1, false); // same stream, still controlling: the previous child is ours
  await until(() => spawnsOf("control").length === before + 1, 3000, "control respawned");
  const argv = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session" && String(e[5]) === "w1:p1" && e[4] === "control").at(-1);
  assert.ok(argv!.includes("--takeover"), "the respawn passes --takeover when the previous attached client was our own child");
});

test("applied sizes do not survive an instance change (same pane id, new server)", async () => {
  const hub = fakeHub();
  const mgr = newManager(hub);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.sid === 1), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 120, 40); // the server applies 120x40 to the pty
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 120x40")), 3000, "size applied");
  a.conn.close(1);
  hub.changeInstance(true); // herdr restarted: the same pane id now names a different pty
  a.conn.open(2, "webui-test-1", "w1:p1", "inst-2");
  await until(() => framesOf(a.msgs, 2).length >= 1, 3000, "reopened under the new instance");
  const argv = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session" && String(e[5]) === "w1:p1" && e[4] === "observe").at(-1);
  assert.deepEqual(argv, ["--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "320", "--rows", "30"], "observe asks the generous width under the new instance");
  a.conn.control(2, false);
  await until(() => spawnsOf("control").length >= 2, 3000, "control under the new instance");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "100", "--rows", "30"], "the old pty's applied size must not be reused for the new instance");
});

test("two views of one pane on one connection: no false busy, --takeover respawn, audit on confirmation", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.open(2, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(a.msgs, 2).length >= 1, 3000, "both views render");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.sid === 1), 3000, "sid1 controls");
  await until(() => lines.some((l) => l.includes('"take_control"')), 3000, "audited when the first frame confirms it");
  a.conn.control(2, false); // the second view of the SAME pane on the SAME connection
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.sid === 2), 3000, "sid2 took over");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "sid1 demoted");
  assert.ok(!a.msgs.some((m) => m.t === "error" && m.code === "busy"), "two views of one connection must never see a false busy");
  const argv = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session" && String(e[5]) === "w1:p1" && e[4] === "control").at(-1);
  assert.ok(argv!.includes("--takeover"), "the respawn passes --takeover (the previously attached child was our own)");
});

test("an attach refusal is audited as take_control_refused, never as a confirmed take_control", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, controlRefuseAttach: true });
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false); // herdr refuses the attach before any frame
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy with ref");
  await until(() => lines.some((l) => l.includes('"take_control_refused"')), 3000, "refusal audited");
  assert.ok(!lines.some((l) => l.includes('"take_control"')), "an unconfirmed attempt must not be audited as take_control");
});

test("[lc120-s1fix] a double tap on Take control before the first frame still passes --takeover", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 300 });
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "not confirmed yet");
  a.conn.control(1, false);
  await until(() => spawnsOf("control").length >= 2, 3000, "respawn");
  assert.ok(spawnsOf("control")[1]!.includes("--takeover"), "our own child may still be attached");
});

test("applied sizes are pruned when the session's instance changes", async () => {
  const hub = fakeHub();
  const mgr = newManager(hub);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.sid === 1), 3000, "control");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 120, 40); // the server applies 120x40 under inst-1
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 120x40")), 3000, "size applied");
  // a second live stream keeps the manager subscribed to the session's tree
  // notifications; the instance change must prune the old instance's sizes
  a.conn.open(2, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 2).length >= 1, 3000, "second view");
  hub.changeInstance(); // inst-2: tree notification -> prune + both streams close
  await until(() => a.msgs.some((m) => m.t === "term.closed" && m.sid === 1) && a.msgs.some((m) => m.t === "term.closed" && m.sid === 2), 3000, "streams closed on the instance change");
  hub.changeInstance(); // back to inst-1 (same pane id); no listener is needed for this one
  a.conn.open(3, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 3).length >= 1, 3000, "reopened under the restored instance");
  const argv = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session" && String(e[5]) === "w1:p1" && e[4] === "observe").at(-1);
  assert.deepEqual(argv, ["--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "320", "--rows", "30"], "observe asks the generous width under the restored instance");
  a.conn.control(3, false);
  await until(() => spawnsOf("control").length >= 2, 3000, "control under the restored instance");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "100", "--rows", "30"], "the old instance's applied size was pruned, not reused");
});

test("T10-fix m3: a container session NEVER falls back to the host sizer - containerSize resolving undefined means NO size, not the host lookup", async () => {
  // the T17 contract: containerSize returns a PROMISE (resolving undefined) for every
  // podman-mode session, keyed on containers.mode(name), never on runtime state
  let hostCalled = 0;
  const mgr = newManager(fakeHub(), createAudit(() => {}), undefined, async () => {
    hostCalled += 1;
    return { cols: 111, rows: 11 };
  }, async () => Promise.resolve(undefined)); // containerSize: present, resolves undefined
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  assert.equal(hostCalled, 0, "the HOST sizer is never consulted for a container session");
  const spawn = spawnsOf("control").at(-1)!;
  assert.ok(!spawn.includes("111"), "the host sizer's value never leaked into the spawn");
});

test("take control keeps the pane's real pty size; size_source pty is audited", async () => {
  const lines: string[] = [];
  let calls = 0;
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)), undefined, async () => {
    calls++;
    return { cols: 208, rows: 49 };
  });
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "208", "--rows", "49"], "the REAL pty size is applied, not the estimate");
  assert.equal(calls, 1, "exactly one size lookup per control start");
  await until(() => lines.some((l) => l.includes('"take_control"')), 3000, "audited on confirmation");
  const entry = lines.map((l) => JSON.parse(l)).find((r) => r.event === "take_control");
  assert.equal(entry.size_source, "pty");
});

test("BUG #10: a re-take spawns at the APPLIED fit size, never a lagging pty read (the host livePtySize decoy)", async () => {
  // [the debugger's e2e shape] take_control (the pty read) -> fit_resize 146x46 (the
  // page's fill) -> take_control again from the SAME connection: the second control
  // child must start at 146x46 - the pty read here is a STALE decoy (119x40) exactly as
  // the container read lagged the fit its child was killed before applying
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 119, rows: 40 }));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  await until(() => spawnsOf("control").length >= 1, 3000, "the first control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "119", "--rows", "40"], "the FIRST take uses the pty read");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 146, 46);
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 146x46")), 3000, "fit applied");
  a.conn.control(1, false); // the re-take (the user's click after the fill's own take)
  await until(() => spawnsOf("control").length >= 2, 3000, "the second control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "146", "--rows", "46", "--takeover"], "[BUG #10] the re-take spawns at the APPLIED fit size, not the stale pty decoy");
});

test("BUG #10: a CONTAINER re-take spawns at the APPLIED fit size, never the stale container pty read (the 119x40 decoy)", async () => {
  // the same flow through the CONTAINER sizer: containerSize resolves the stale decoy
  // (the containerPaneSize read lagging the fit), the re-take must still spawn at the fit
  const mgr = newManager(fakeHub(), undefined, undefined, undefined, async () => ({ cols: 119, rows: 40 }));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  await until(() => spawnsOf("control").length >= 1, 3000, "the first control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "119", "--rows", "40"], "the FIRST take uses the container pty read");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 146, 46);
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 146x46")), 3000, "fit applied");
  a.conn.control(1, false);
  await until(() => spawnsOf("control").length >= 2, 3000, "the second control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "146", "--rows", "46", "--takeover"], "[BUG #10] the container re-take spawns at the APPLIED fit size, not the stale container pty read");
});

test("without a live pty size control falls back applied then estimate, each audited", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)), undefined, async () => undefined);
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false); // no pty answer: the old estimate applies
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  await until(() => spawnsOf("control").length >= 1, 3000, "control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "100", "--rows", "30"]);
  await until(() => lines.some((l) => l.includes('"take_control"')), 3000, "audited");
  assert.equal(lines.map((l) => JSON.parse(l)).find((r) => r.event === "take_control").size_source, "estimate");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.resize(1, lease, 120, 40); // the server applied 120x40
  await until(() => a.msgs.some((m) => m.t === "term.frame" && m.bytes === b64("resize 120x40")), 3000, "fit applied");
  a.conn.control(1, false); // double tap: the applied size beats the estimate
  await until(() => spawnsOf("control").length >= 2, 3000, "control respawned");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "120", "--rows", "40", "--takeover"]);
  await until(() => lines.filter((l) => l.includes('"take_control"')).length >= 2, 3000, "second audit");
  assert.equal(lines.map((l) => JSON.parse(l)).filter((r) => r.event === "take_control").at(-1).size_source, "applied");
});

test("a refused control never looks the pty size up; the pane closing mid-lookup spawns no child", async () => {
  let calls = 0;
  const mgr = newManager(fakeHub(), undefined, undefined, async () => {
    calls++;
    return { cols: 208, rows: 49 };
  });
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a controls");
  const callsAtA = calls;
  b.conn.control(1, false); // a holds the lease: refused without any lookup
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy");
  assert.equal(calls, callsAtA, "a refused control spawns no size lookup");
  a.conn.release(1);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "released");
  // the pane closes while the size lookup is in flight: no control child may spawn
  let release!: (v: { cols: number; rows: number } | undefined) => void;
  const mgr2 = newManager(fakeHub(), undefined, undefined, () => new Promise((r) => (release = r)));
  const c = connect(mgr2, "c");
  c.conn.open(1, "webui-test-1", "w1:p2", "inst-1");
  await until(() => framesOf(c.msgs, 1).length >= 1, 3000, "observe frames");
  c.conn.control(1, false);
  c.conn.close(1); // the stream dies while the lookup awaits
  release({ cols: 208, rows: 49 });
  await sleep(300);
  assert.equal(spawnsOf("control").filter((e: any) => String(e[5]) === "w1:p2").length, 0, "no control child after the race");
});

test("rapid duplicate control requests start exactly one size lookup and one child", async () => {
  let calls = 0;
  const mgr = newManager(fakeHub({ panes: ["w1:p1", "w1:p9"] }), undefined, undefined, async () => {
    calls++;
    await sleep(120);
    return { cols: 90, rows: 40 };
  });
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p9", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  for (let i = 0; i < 5; i++) a.conn.control(1, false); // one burst of five
  await until(() => spawnsOf("control").some((e: any) => String(e[5]) === "w1:p9"), 3000, "control child booted");
  await sleep(300); // let any duplicate leak show
  assert.equal(calls, 1, "exactly one lookup for the burst");
  assert.equal(spawnsOf("control").filter((e: any) => String(e[5]) === "w1:p9").length, 1, "exactly one control child");
  assert.deepEqual(spawnsOf("control").filter((e: any) => String(e[5]) === "w1:p9").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p9", "--cols", "90", "--rows", "40"]);
});

test("a release during the size lookup cancels the pending control; a later control works", async () => {
  let calls = 0;
  let release!: (v: { cols: number; rows: number } | undefined) => void;
  const mgr = newManager(fakeHub(), undefined, undefined, () => {
    calls++;
    return calls === 1 ? new Promise((r) => (release = r)) : Promise.resolve({ cols: 70, rows: 35 });
  });
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  a.conn.release(1); // during the await: the pending control is cancelled
  release({ cols: 208, rows: 49 });
  await sleep(300);
  assert.equal(spawnsOf("control").length, 0, "no control child was granted");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "control was never confirmed");
  a.conn.control(1, false); // the cancelled lookup freed its slot: a fresh control works
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control after the cancel");
  await until(() => spawnsOf("control").length >= 1, 3000, "the control child booted");
  assert.deepEqual(spawnsOf("control").at(-1), ["--session", "webui-test-1", "terminal", "session", "control", "w1:p1", "--cols", "70", "--rows", "35"]);
  assert.equal(calls, 2, "the cancelled attempt did not leak a lookup slot");
});

test("a takeover arriving during the size lookup is not lost by the dedupe (the control ends as a takeover)", async () => {
  const lines: string[] = [];
  let calls = 0;
  let release!: (v: { cols: number; rows: number } | undefined) => void;
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)), undefined, () => {
    calls++;
    return calls === 1 ? new Promise((r) => (release = r)) : Promise.resolve({ cols: 90, rows: 40 });
  });
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false); // the plain ask: its lookup hangs
  b.conn.control(1, false); // b wins the race and takes the lease
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b controls");
  const leaseB = b.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.control(1, true); // Take over while a's lookup is still in flight: must not be lost
  release(undefined);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.lease === leaseB + 1), 3000, "a took over");
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "b demoted");
  await until(() => spawnsOf("control").length >= 2, 3000, "control children booted");
  assert.ok(spawnsOf("control").at(-1)!.includes("--takeover"), "the merged takeover reached the spawn");
  await until(() => lines.some((l) => l.includes('"takeover"')), 3000, "audited as a takeover");
  assert.equal(lines.filter((l) => l.includes('"take_control"')).length, 1, "only b's plain take is a take_control; the merged takeover must not be");
  assert.equal(lines.filter((l) => l.includes('"takeover"')).length, 1, "the merged takeover audited exactly once");
  assert.equal(calls, 2, "exactly one lookup per stream (the dedupe held)");
});

test("take_control_refused is rate-limited to one line per pane per 30 s; take_control/takeover are not", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a controls");
  for (let i = 0; i < 3; i++) b.conn.control(1, false); // three rapid refusals
  await until(() => b.msgs.filter((m) => m.t === "error" && m.code === "busy").length >= 3, 3000, "three busy errors");
  await sleep(200);
  assert.equal(lines.filter((l) => l.includes("take_control_refused")).length, 1, "the refusals are rate-limited to one audit line");
  b.conn.control(1, true); // a successful takeover still audits, never suppressed
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b took over");
  await until(() => lines.some((l) => l.includes('"take_control"')), 3000, "a's take_control audited");
  await until(() => lines.filter((l) => l.includes('"takeover"')).length === 1, 3000, "b's takeover audited exactly once");
});

test("the attach-refusal path is rate-limited too: rapid repeated external-attach refusals audit one line per pane", async () => {
  const lines: string[] = [];
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 5, controlRefuseAttach: true });
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  for (let i = 0; i < 3; i++) {
    a.conn.control(1, false); // herdr refuses the attach every time (an external TUI holds it)
    await until(() => a.msgs.filter((m) => m.t === "error" && m.code === "busy" && m.ref === "1").length >= i + 1, 3000, `refusal ${i + 1}`);
    await sleep(50); // the observe respawn settles before the next attempt
  }
  await sleep(200);
  assert.equal(lines.filter((l) => l.includes("take_control_refused")).length, 1, "rate-limited to one line per pane per 30 s");
});

// --- [lc35] T6: a container session's stream child gets the reach root (reachOf read once) ---

test("a stream for a session with reachOf spawns the child with the reach env (XDG_CONFIG_HOME read once)", async () => {
  // a SECOND fake state under the reach root: its own argvLog proves the child read THAT state
  const reachRoot = join(dir, "appdata", "r", "abcd1234");
  mkdirSync(join(reachRoot, "herdr-webui"), { recursive: true });
  const argv2 = join(dir, "argv2.jsonl");
  writeFileSync(join(reachRoot, "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), argvLog: argv2, frames: [] }));
  let calls = 0;
  const mgr = createStreamManager({
    bin: fakeBin,
    hub: fakeHub() as unknown as Hub,
    audit: createAudit(() => {}),
    reachOf: (session: string) => {
      calls++;
      if (session === "webui-test-1") return { root: reachRoot, dataDir: join(dir, "appdata") };
      return undefined;
    },
  });
  managers.push(mgr);
  const { conn } = connect(mgr);
  const ok = conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  assert.equal(ok, true);
  await until(() => existsSync(argv2), 3000, "the stream child logged under the reach root");
  const logged = JSON.parse(readFileSync(argv2, "utf8").trim());
  assert.ok(logged[0] === "--session" && logged[1] === "webui-test-1" && logged[2] === "terminal", "the child runs under the reach root");
  // a second stream of the SAME session: reachOf is read once per spawn (calls grows)
  const ok2 = conn.open(2, "webui-test-1", "w1:p1", "inst-1");
  assert.equal(ok2, true);
  conn.close(1);
  conn.close(2);
  mgr.closeAll();
  assert.equal(calls, 2, "reachOf is read exactly once per spawn (two spawns -> two calls)");
  // clean the reach state so later tests are not confused
  rmSync(join(reachRoot, "herdr-webui"), { recursive: true, force: true });
});

// [lc58 N1] the input log hook: ONLY accepted lease-holder input (a grant alone is not input: the fill view takes it by itself)
test("onInput: a confirmed take-control grant does NOT call, an accepted input calls once; non-holder, stale-lease and over-cap do not", async () => {
  const calls: Array<[string, string]> = [];
  const mgr = newManager(fakeHub(), undefined, undefined, undefined, undefined, (session, pane) => calls.push([session, pane]));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.sid === 1 && m.mode === "control"), 3000, "control mode");
  await sleep(150);
  assert.deepEqual(calls, [], "a grant alone (the fill view takes it by itself) is not owner input");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  calls.length = 0;
  a.conn.input(1, lease, "hi\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("hi\r")), 3000, "echo of holder input");
  assert.deepEqual(calls, [["webui-test-1", "w1:p1"]], "accepted input touched once");
  calls.length = 0;
  b.conn.input(1, lease, "evil\r"); // non-holder
  a.conn.input(1, lease + 99, "STALE\r"); // stale lease
  a.conn.input(1, lease, "a".repeat(1_048_577)); // over the 1 MiB cap
  await sleep(250);
  assert.deepEqual(calls, [], "dropped input never touches the log");
  assert.ok(!framesOf(a.msgs, 1).some((f) => f.bytes === b64("STALE\r")), "stale input never reached the pane");
});

test("onInput: a refused control request and a takeover do not call it, the real input after does", async () => {
  const calls: Array<[string, string]> = [];
  const mgr = newManager(fakeHub(), undefined, undefined, undefined, undefined, (session, pane) => calls.push([session, pane]));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a's confirmed grant");
  b.conn.control(1, false); // refused: a holds the pane
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "busy"), 3000, "busy refusal");
  await sleep(100);
  assert.deepEqual(calls, [], "the refused control never touched");
  b.conn.control(1, true); // takeover: a real confirmed grant
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b took over");
  await sleep(150);
  assert.deepEqual(calls, [], "neither a grant nor a takeover is input");
  const lease = b.msgs.filter((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control").at(-1)!.lease!;
  b.conn.input(1, lease, "x");
  await until(() => calls.length === 1, 3000, "the holder's real input");
  assert.deepEqual(calls, [["webui-test-1", "w1:p1"]], "only accepted input touched");
});

test("onInput: a throwing hook does not stop input from reaching the terminal", async () => {
  const mgr = newManager(fakeHub(), undefined, undefined, undefined, undefined, () => {
    throw new Error("hook boom");
  });
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control mode");
  const lease = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.lease!;
  a.conn.input(1, lease, "still\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("still\r")), 3000, "echo of holder input");
});


// --- [lc120-s1] size leases (P1 server) -------------------------------------------------------

test("[lc120-s1] refuses: every Q1 table cell, the 2 s hold, own Take control and idle giving way to use", () => {
  const h = (fill: "use" | "idle" | undefined, at = 1000) => ({ fill, at });
  // nobody
  assert.equal(refuses(undefined, false, false, "use", 1000), undefined);
  assert.equal(refuses(undefined, false, false, "idle", 1000), undefined);
  assert.equal(refuses(undefined, false, false, undefined, 1000), undefined);
  assert.equal(refuses(undefined, false, true, undefined, 1000), undefined);
  // another device holds a size lease in use
  const use = h("use");
  assert.equal(refuses(use, false, false, "idle", 1000), "fit");
  assert.equal(refuses(use, false, false, "use", 1000), "fit");
  assert.equal(refuses(use, false, false, "use", 1000 + FILL_HOLD_MS - 1), "fit");
  assert.equal(refuses(use, false, false, "use", 1000 + FILL_HOLD_MS), undefined);
  assert.equal(refuses(use, false, false, undefined, 1000), undefined, "Take control beats a size lease at once");
  assert.equal(refuses(use, false, true, undefined, 1000), undefined);
  // another device holds an idle size lease: use wins at once, idle waits
  const idle = h("idle");
  assert.equal(refuses(idle, false, false, "idle", 1000), "fit");
  assert.equal(refuses(idle, false, false, "use", 1000), undefined);
  assert.equal(refuses(idle, false, false, undefined, 1000), undefined);
  assert.equal(refuses(idle, false, true, undefined, 1000), undefined);
  // another device pressed Take control: left alone unless Take over
  const control = h(undefined);
  assert.equal(refuses(control, false, false, "idle", 1000), "control");
  assert.equal(refuses(control, false, false, "use", 1000), "control");
  assert.equal(refuses(control, false, false, undefined, 1000), "control");
  assert.equal(refuses(control, false, true, undefined, 1000), undefined);
  // same connection: never downgrade our own Take control; size re-asks and Take control upgrade are fine
  assert.equal(refuses(control, true, false, "use", 1000), "control");
  assert.equal(refuses(control, true, false, "idle", 1000), "control");
  assert.equal(refuses(control, true, false, undefined, 1000), undefined);
  assert.equal(refuses(use, true, false, "use", 1000), undefined);
  assert.equal(refuses(use, true, false, "idle", 1000), undefined);
  assert.equal(refuses(use, true, false, undefined, 1000), undefined);
});

test("[lc120-s1] input under a size lease never reaches the pane; Take control on the same stream types", async () => {
  const calls: Array<[string, string]> = [];
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 90, rows: 30 }), undefined, (s, p) => calls.push([s, p]));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "use");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "size lease confirmed");
  const mode = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!;
  assert.equal(mode.fill, true, "the control message says this is only for the size");
  const lease = mode.lease!;
  a.conn.input(1, lease, "NOPE\r");
  await sleep(200);
  assert.ok(!framesOf(a.msgs, 1).some((f) => f.bytes === b64("NOPE\r")), "input from a size lease never reached the pane");
  assert.deepEqual(calls, [], "a size lease input never calls onInput");
  a.conn.control(1, false); // explicit Take control upgrades the same stream
  await until(() => a.msgs.filter((m) => m.t === "term.mode" && m.mode === "control").length >= 2, 3000, "real control confirmed");
  const real = a.msgs.filter((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control").at(-1)!;
  assert.equal(real.fill, undefined, "a real lease carries no fill flag");
  a.conn.input(1, real.lease!, "typed\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("typed\r")), 3000, "echo after Take control");
  assert.deepEqual(calls, [["webui-test-1", "w1:p1"]], "only the real lease input reached the pane");
});

test("[lc120-s1] a size ask in use displaces the idle holder: observe then one elsewhere, and --takeover", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "idle");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a holds by size");
  assert.equal(a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!.fill, true);
  await until(() => spawnsOf("control").length >= 1, 3000, "a's control child booted");
  b.conn.control(1, false, "use");
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b controls");
  const bMode = b.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!;
  assert.equal(bMode.fill, true, "b's lease is a size lease");
  await until(() => a.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "a told elsewhere");
  const observeIdx = a.msgs.findIndex((m) => m.t === "term.mode" && m.mode === "observe");
  const fitIdx = a.msgs.findIndex((m) => m.t === "term.fit" && m.state === "elsewhere");
  assert.ok(observeIdx >= 0 && fitIdx > observeIdx, "a got observe before elsewhere");
  assert.equal(a.msgs.filter((m) => m.t === "term.fit").length, 1, "exactly one elsewhere to a");
  assert.ok(!a.msgs.some((m) => m.t === "term.fit" && m.state === "free"), "no free while b holds");
  await until(() => spawnsOf("control").length >= 2, 3000, "b's control child booted");
  assert.ok(spawnsOf("control").at(-1)!.includes("--takeover"), "displacing a size lease spawns with --takeover");
});

test("[lc120-s1] a Take control holder refuses size asks busy; after its release the waiter gets one free after the child exits", async () => {
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false);
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a controls");
  b.conn.control(1, false, "idle");
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "b refused busy");
  assert.ok(!b.msgs.some((m) => m.t === "term.fit"), "no free/elsewhere before a's child exits");
  a.conn.release(1);
  assert.ok(!b.msgs.some((m) => m.t === "term.fit"), "no free synchronously on release, before the child exits");
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "free"), 3000, "b told free");
  await sleep(150);
  assert.equal(b.msgs.filter((m) => m.t === "term.fit" && m.state === "free").length, 1, "exactly one free to b");
  assert.ok(!b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), "no elsewhere for a busy size ask");
});

test("[lc120-s1] Take control beats another device's size lease without Take over", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "use");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a holds by size");
  await until(() => spawnsOf("control").length >= 1, 3000, "a's control child booted");
  b.conn.control(1, false); // plain Take control
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b granted");
  const bMode = b.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!;
  assert.equal(bMode.fill, undefined, "b's lease is a real Take control, not a size lease");
  assert.ok(!b.msgs.some((m) => m.t === "error" && m.code === "busy"), "no Take over was needed");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe"), 3000, "a demoted");
  await until(() => a.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "a told elsewhere");
  await until(() => lines.some((l) => l.includes('"take_control"')), 3000, "audited");
  assert.ok(!lines.some((l) => l.includes('"takeover"')), "plain Take control beat the size lease without a takeover");
  await until(() => spawnsOf("control").length >= 2, 3000, "b's control child booted");
  assert.ok(spawnsOf("control").at(-1)!.includes("--takeover"), "the old holder's child forces --takeover on the spawn");
  const bTake = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "take_control").at(-1);
  assert.equal(bTake.fit, undefined, "a real Take control lease carries no fit audit field");
});

test("[lc120-s1] external attach refusal of a size ask: busy, no free, no second control spawn", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 5, controlRefuseAttach: true });
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "use");
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy");
  await sleep(250);
  assert.ok(!a.msgs.some((m) => m.t === "term.fit"), "no fit free or elsewhere on an external attach refusal");
  assert.equal(spawnsOf("control").length, 1, "no second control spawn (loop guard)");
});

test("[lc120-s1] a holder's child dying by itself sends no free to that same stream", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 5, controlIgnoreStdin: true });
  const mgr = newManager(fakeHub());
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "use");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "size lease confirmed");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe"), 3000, "demoted after the child died");
  await sleep(200);
  assert.ok(!a.msgs.some((m) => m.t === "term.fit"), "no free/elsewhere to the stream whose child died");
  assert.equal(spawnsOf("control").length, 1, "no control respawn for the dead child");
});

test("[lc120-s1] Take control during the lookup of a size ask ends as a real lease", async () => {
  let calls = 0;
  let release!: (v: { cols: number; rows: number } | undefined) => void;
  const mgr = newManager(fakeHub(), undefined, undefined, () => {
    calls++;
    return new Promise((r) => (release = r));
  });
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "use"); // lookup hangs
  a.conn.control(1, false); // explicit Take control while the lookup is in flight
  release({ cols: 90, rows: 40 });
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "control confirmed");
  const mode = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control")!;
  assert.equal(mode.fill, undefined, "the upgraded lease is a real Take control");
  assert.equal(calls, 1, "the dedupe kept one lookup");
  a.conn.input(1, mode.lease!, "ok\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("ok\r")), 3000, "input accepted");
});

test("[lc120-s1] audit: fit:1 on a size lease take, no line for a size-against-size refusal", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "use");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a controls by size");
  await until(() => lines.some((l) => l.includes('"take_control"')), 3000, "take audited");
  const take = lines.map((l) => JSON.parse(l)).find((r) => r.event === "take_control");
  assert.equal(take.fit, 1, "a size lease's take is audited with fit:1");
  b.conn.control(1, false, "idle"); // refused between two size leases: normal, no audit line
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "b told elsewhere");
  await sleep(200);
  assert.equal(lines.filter((l) => l.includes("take_control_refused")).length, 0, "a size-against-size refusal writes no audit line");
});

// --- [lc120-s1fix] four findings on the size leases -------------------------------------------

test("[lc120-s1fix] P1-1 a displaced holder before its first frame gets no control and no audit", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), noInitialFrame: true });
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "fp-a");
  const b = connect(mgr, "fp-b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false, "idle");
  await until(() => spawnsOf("control").length >= 1, 3000, "a's unconfirmed size child spawned");
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 5 }); // the observe respawns will send frames
  b.conn.control(1, false); // plain Take control displaces the pending size lease
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b controls");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "a's observe respawn frame");
  await sleep(200);
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "a was never told it has control");
  const aTake = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "take_control" && r.browser === "fp-a");
  assert.equal(aTake.length, 0, "a's never-confirmed lease wrote no take_control audit");
});

test("[lc120-s1fix] P1-2 an unconfirmed size lease answers another size ask fit, no --takeover", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 120, controlRefuseAttach: true });
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 90, rows: 30 }));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false, "idle");
  b.conn.control(1, false, "use"); // both lookups settle before a's first answer
  await until(() => b.msgs.some((m) => m.t === "term.mode" && m.mode === "control") || b.msgs.some((m) => m.t === "term.fit") || a.msgs.some((m) => m.t === "error" && m.code === "busy"), 3000, "the two asks settle");
  await sleep(150);
  assert.ok(b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), "b was told fit while a's lease is unconfirmed");
  assert.ok(!b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "b never took control");
  assert.ok(!argvLog().some((e: any) => Array.isArray(e) && e.includes("--takeover")), "no spawn ever passed --takeover");
  assert.equal(spawnsOf("control").length, 1, "only a's child spawned");
});

test("[lc120-s1fix] P1-2 plain Take control against an unconfirmed size lease spawns without --takeover", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 120, controlRefuseAttach: true });
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 90, rows: 30 }));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false, "idle");
  b.conn.control(1, false); // plain Take control while a's size lease is unconfirmed
  await until(() => b.msgs.some((m) => m.t === "error" && m.code === "busy") || b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "b's plain Take control settles");
  await sleep(150);
  assert.ok(b.msgs.some((m) => m.t === "error" && m.code === "busy"), "b's plain control was refused by the external client, not forced in");
  assert.ok(!b.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "b did not displace the external client");
  assert.ok(!argvLog().some((e: any) => Array.isArray(e) && e.includes("--takeover")), "no spawn passed --takeover against the unconfirmed lease");
});

test("[lc120-s1fix] P2-3 a slow-reader size holder that drains still sends free to the waiter; a size ask is busy during drain and works after", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 200 });
  const mgr = newManager(fakeHub({ panes: ["w1:p1", "w1:p2", "w1:p8"] }));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p8", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p8", "inst-1");
  a.conn.control(1, false, "use");
  a.setAmount(2 * 1024 * 1024); // slow reader before the control's first frame arrives
  await until(() => a.msgs.some((m) => m.t === "term.resync" && m.sid === 1), 3000, "a resync");
  assert.ok(a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "a confirmed control before the slow-reader kill");
  b.conn.control(1, false, "idle");
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "b told elsewhere");
  a.conn.control(1, false, "use"); // during waitingDrain: busy, not swallowed by the P2-4 shortcut
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "busy" && m.ref === "1"), 3000, "busy during drain");
  a.setAmount(0);
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "free"), 3000, "b told free after the drain");
  assert.equal(b.msgs.filter((m) => m.t === "term.fit" && m.state === "free").length, 1, "exactly one free to b");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "observe" && m.sid === 1), 3000, "a demoted at drain");
  a.conn.control(1, false, "use"); // after the child died and the drain ended, a fresh size ask works
  await until(() => a.msgs.filter((m) => m.t === "term.mode" && m.mode === "control").length >= 2, 3000, "a takes a new lease");
});

test("[lc120-s1fix] P2-3 closing a slow-reader holder with its child already dead still sends free", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 150 });
  const mgr = newManager(fakeHub({ panes: ["w1:p1", "w1:p2", "w1:p9"] }));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p9", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p9", "inst-1");
  a.conn.control(1, false, "use");
  a.setAmount(2 * 1024 * 1024);
  await until(() => a.msgs.some((m) => m.t === "term.resync" && m.sid === 1), 3000, "a resync");
  b.conn.control(1, false, "idle");
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "b told elsewhere");
  a.conn.close(1); // the child was killed by the slow-reader resync: no child left to close later
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "free"), 3000, "b told free after close");
  await sleep(150);
  assert.equal(b.msgs.filter((m) => m.t === "term.fit" && m.state === "free").length, 1, "exactly one free to b");
});

test("[lc120-s1fix] P2-4 a repeated size ask by the holder only updates fill/at: no respawn, no audit; Take control still upgrades it", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1 && framesOf(b.msgs, 1).length >= 1, 3000, "observe frames");
  a.conn.control(1, false, "idle");
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), 3000, "a holds by size");
  const controlModes = () => a.msgs.filter((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control");
  assert.equal(spawnsOf("control").length, 1);
  assert.equal(controlModes().length, 1);
  assert.equal(lines.filter((l) => l.includes('"take_control"')).length, 1);
  a.conn.control(1, false, "use"); // repeated size ask by the holder itself
  await sleep(300);
  assert.equal(spawnsOf("control").length, 1, "no control respawn for a repeated size ask");
  assert.equal(controlModes().length, 2, "confirmed holder gets a term.mode control answer without respawn");
  const answer = controlModes().at(-1)!;
  assert.equal(answer.lease, controlModes()[0]!.lease, "the repeated ask answers with the holder's own lease");
  assert.equal(answer.fill, true, "the repeated-ask answer is marked fill: true");
  assert.equal(lines.filter((l) => l.includes('"take_control"')).length, 1, "no second audit line");
  b.conn.control(1, false, "use"); // a's lease is now use with a fresh hold: b gets fit, not a grant
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "b told fit");
  await sleep(150);
  assert.equal(spawnsOf("control").length, 1, "b did not displace a's updated use lease");
  a.conn.control(1, false); // Take control on the stream holding a size lease still upgrades it
  await until(() => controlModes().length >= 3, 3000, "a's Take control confirmed");
  const real = controlModes().at(-1)!;
  assert.equal(real.fill, undefined, "upgraded to a real lease");
  a.conn.input(1, real.lease!, "typed\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("typed\r")), 3000, "input accepted after the upgrade");
});

// --- [lc120-s1fix2] second fix round on the size leases ----------------------------------------

test("[lc120-s1fix2] P1 plain Take control on the same stream reuses its unconfirmed size child and can type", async () => {
  const lines: string[] = [];
  const mgr = newManager(fakeHub(), createAudit((l) => lines.push(l)), undefined, async () => ({ cols: 90, rows: 30 }));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  await until(() => framesOf(a.msgs, 1).length >= 1, 3000, "observe frame");
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 180 });
  a.conn.control(1, false, "use");
  await until(() => spawnsOf("control").length >= 1, 3000, "size child booted");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "size lease not confirmed yet");
  a.conn.control(1, false); // the click after pointerdown's size ask
  await until(() => a.msgs.some((m) => m.t === "term.mode" && m.mode === "control" && m.sid === 1), 3000, "real control confirmed");
  await sleep(80);
  assert.equal(spawnsOf("control").length, 1, "the unconfirmed size child was reused, not respawned");
  const mode = a.msgs.find((m): m is Extract<ServerMsg, { t: "term.mode" }> => m.t === "term.mode" && m.mode === "control" && m.sid === 1)!;
  assert.equal(mode.fill, undefined, "confirmed as a real lease without fill");
  const takes = lines.map((l) => JSON.parse(l)).filter((r) => r.event === "take_control");
  assert.equal(takes.length, 1, "one take_control audit line");
  assert.equal(takes[0].fit, undefined, "no fit field on the upgraded real lease");
  assert.ok(!lines.some((l) => l.includes('"takeover"')), "no takeover audit");
  a.conn.input(1, mode.lease!, "typed\r");
  await until(() => framesOf(a.msgs, 1).some((f) => f.bytes === b64("typed\r")), 3000, "typing works after the upgrade");
});

test("[lc120-s1fix2] sec P2-1 release before the first frame then a size ask on the same stream does not pass --takeover", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 300 });
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 90, rows: 30 }));
  const a = connect(mgr, "a");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false, "use");
  await until(() => spawnsOf("control").length >= 1, 3000, "size child booted");
  assert.ok(!a.msgs.some((m) => m.t === "term.mode" && m.mode === "control"), "not confirmed yet");
  a.conn.release(1); // holder entry is gone, but the own child is still alive and unconfirmed
  a.conn.control(1, false, "use");
  await until(() => spawnsOf("control").length >= 2, 3000, "second control child booted");
  assert.ok(!spawnsOf("control")[1]!.includes("--takeover"), "an unconfirmed own child is not forced with --takeover");
});

test("[lc120-s1fix2] sec P2-2 an external attach refusal sends free to the other waiting view, not to the refused one", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 80, controlRefuseAttach: true });
  const mgr = newManager(fakeHub(), undefined, undefined, async () => ({ cols: 90, rows: 30 }));
  const a = connect(mgr, "a");
  const b = connect(mgr, "b");
  a.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  b.conn.open(1, "webui-test-1", "w1:p1", "inst-1");
  a.conn.control(1, false, "use");
  await until(() => spawnsOf("control").length >= 1, 3000, "a's child booted");
  b.conn.control(1, false, "idle");
  await until(() => b.msgs.some((m) => m.t === "term.fit" && m.state === "elsewhere"), 3000, "b waits for a");
  await until(() => a.msgs.some((m) => m.t === "error" && m.code === "busy"), 3000, "a refused by the external client");
  await sleep(150);
  assert.ok(b.msgs.some((m) => m.t === "term.fit" && m.state === "free"), "the waiting view is told the pane is free");
  assert.equal(b.msgs.filter((m) => m.t === "term.fit" && m.state === "free").length, 1, "exactly one free to b");
  assert.ok(!a.msgs.some((m) => m.t === "term.fit"), "the refused view gets no fit");
  assert.equal(spawnsOf("control").length, 1, "no control loop after the refusal");
});
