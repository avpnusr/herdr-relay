import { tmpDir } from "../testtmp.ts";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openStream, type TermFrame, type TermStream } from "./stream.ts";
import { setReachDataDir } from "./cli.ts";

const fakeBin = fileURLToPath(new URL("../fakeherdr.mjs", import.meta.url));
let dir: string;
// pidFile: every fake child appends its pid, so after() can wait for them to be really gone
const writeState = (s: Record<string, unknown>) =>
  writeFileSync(join(dir, "cfg", "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), ...s }));
const argvLog = () =>
  readFileSync(join(dir, "argv.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(f: () => boolean, ms = 3000, what = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return;
    await sleep(20);
  }
  assert.ok(false, `timeout waiting for ${what}`);
}

const open = (opts: Partial<Parameters<typeof openStream>[0]>): TermStream =>
  openStream({ bin: fakeBin, session: "webui-test-1", pane: "w1:p1", mode: "observe", cols: 80, rows: 24, ...opts });

const nextClose = (st: TermStream) => new Promise<string>((r) => st.onClose(r));
const nextFrameWhere = (st: TermStream, pred: (f: TermFrame) => boolean) =>
  new Promise<TermFrame>((r) => st.onFrame((f) => { if (pred(f)) r(f); }));

before(() => {
  dir = tmpDir("herdr-stream-");
  setReachDataDir(join(dir, "appdata")); // the trusted data dir for the reach rows
  mkdirSync(join(dir, "cfg", "herdr-webui"), { recursive: true });
  process.env.XDG_CONFIG_HOME = join(dir, "cfg");
  chmodSync(fakeBin, 0o755);
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10 });
});
after(async () => {
  // rm-ing while a fake child still writes into `dir` races it: ENOTEMPTY fails the
  // whole file, or the child recreates the removed dir (a leaked /tmp/herdr-stream-*).
  // Wait until every child ever started is dead, then rm.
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

test("openStream argv starts with [--session,name,terminal,session,mode,pane,--cols,...]", async () => {
  const st = open({});
  await nextFrameWhere(st, (f) => f.seq === 1); // initial frame proves the child ran (and logged argv)
  const closed = nextClose(st);
  st.kill();
  assert.equal(await closed, "closed");
  assert.deepEqual(argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session").at(-1), [
    "--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "80", "--rows", "24",
  ]);
});

test("stream observe has no stdin and input()/resize() throw", async () => {
  const st = open({});
  assert.throws(() => st.input("x"));
  assert.throws(() => st.resize(10, 10));
  await sleep(150);
  assert.ok(!argvLog().some((e) => Array.isArray(e) && e[0] === "STDIN"), "observe child received stdin data");
  const closed = nextClose(st);
  st.kill();
  await closed;
});

test("stream control writes terminal.input and terminal.resize lines", async () => {
  const st = open({ mode: "control" });
  const frames: TermFrame[] = [];
  st.onFrame((f) => frames.push(f));
  st.input("hi\r");
  st.resize(100, 50);
  await waitFor(() => frames.length >= 3, 3000, "echoed frames");
  assert.equal(Buffer.from(frames[1].bytes, "base64").toString(), "hi\r");
  assert.equal(frames[2].width, 100);
  assert.equal(frames[2].height, 50);
  st.kill();
  await nextClose(st);
});

test("stream reassembles frames split across chunks", async () => {
  writeState({
    argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, noInitialFrame: true, exitAfterFrames: true,
    frames: [
      '{"type":"terminal.frame","seq":9,"full":true,"width":4,"height":2,"encoding":"an',
      'si","bytes":"aGVsbG8="}\n',
    ],
  });
  const st = open({});
  const f = await nextFrameWhere(st, (f) => f.seq === 9);
  assert.ok(f.full);
  assert.equal(Buffer.from(f.bytes, "base64").toString(), "hello");
  assert.equal(await nextClose(st), "closed"); // child exits after frames, no terminal.closed line
});

test("stream kills the child on an 8 MB line", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, noInitialFrame: true, bigLine: true });
  const st = open({});
  assert.equal(await nextClose(st), "line_too_long");
});

test("stream onClose gives 'detached' from terminal.closed", async () => {
  writeState({
    argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, noInitialFrame: true, exitAfterFrames: true,
    frames: [
      '{"type":"terminal.frame","seq":2,"full":false,"width":80,"height":24,"encoding":"ansi","bytes":"eA=="}\n',
      '{"type":"terminal.closed","reason":"detached"}\n',
    ],
  });
  const st = open({});
  const f = await nextFrameWhere(st, (x) => x.seq === 2);
  assert.equal(Buffer.from(f.bytes, "base64").toString(), "x");
  assert.equal(await nextClose(st), "detached");
});

test("openStream validates ids and dimensions (bad_request) and clamps argv sizes", async () => {
  assert.throws(() => open({ session: "-x" }), /bad_request/);
  assert.throws(() => open({ session: "a/b" }), /bad_request/);
  assert.throws(() => open({ pane: "w1:p1;rm" }), /bad_request/);
  assert.throws(() => open({ cols: NaN }), /bad_request/);
  assert.throws(() => open({ rows: Infinity }), /bad_request/);
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10 }); // do not inherit the previous test's noInitialFrame/exitAfterFrames state
  const st = open({ cols: 9999 });
  await nextFrameWhere(st, (f) => f.seq === 1);
  const closed = nextClose(st);
  st.kill();
  await closed;
  assert.deepEqual(argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session").at(-1), [
    "--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "500", "--rows", "24",
  ]);
});

test("resize clamps before it reaches the pane", async () => {
  const st = open({ mode: "control" });
  const frames: TermFrame[] = [];
  st.onFrame((f) => frames.push(f));
  st.resize(9999, 1);
  await waitFor(() => frames.some((f) => f.bytes === Buffer.from("resize 500x2").toString("base64")), 3000, "clamped resize echo");
  st.kill();
  await nextClose(st);
});

test("control: writing after the child exited does not crash (EPIPE path)", async () => {
  const st = open({ mode: "control" });
  await nextFrameWhere(st, (f) => f.seq === 1);
  const closed = nextClose(st);
  st.release(); // the fake exits on terminal.release
  st.input("boom\r"); // race window: stdin may already be dead; must not crash the process
  st.input("boom2\r");
  assert.equal(await closed, "released");
  st.input("after\r"); // after close: guarded, no crash
});

test("kill escalates to SIGKILL after 2 s for a hung child", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, ignoreSigterm: true });
  const st = open({});
  await nextFrameWhere(st, (f) => f.seq === 1);
  const closed = nextClose(st);
  const t0 = Date.now();
  st.kill(); // the fake ignores SIGTERM
  const winner = await Promise.race([closed.then(() => "closed"), sleep(6000).then(() => "timeout")]);
  assert.equal(winner, "closed");
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 1900, `SIGKILL came too early (${elapsed}ms)`);
  assert.ok(elapsed < 5000, `SIGKILL came too late (${elapsed}ms)`);
});

test("finish() escalates SIGTERM to SIGKILL after 2 s for a hung child", async () => {
  const pidFile = join(dir, "pids.txt");
  writeState({
    argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, pidFile,
    ignoreSigterm: true, noInitialFrame: true, exitAfterFrames: false,
    frames: ['{"type":"terminal.closed","reason":"detached"}\n'],
  });
  const st = open({ pane: "w1:p9" });
  const closed = nextClose(st);
  assert.equal(await closed, "detached"); // finish() ran; the child ignores its SIGTERM
  await waitFor(() => existsSync(pidFile), 3000, "pid file");
  const pid = Number(readFileSync(pidFile, "utf8").trim().split("\n").at(-1));
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(alive(), "the child survived the SIGTERM (it ignores it)");
  const t0 = Date.now();
  await waitFor(() => !alive(), 5000, "SIGKILL escalation from finish()");
  assert.ok(Date.now() - t0 < 3500, `escalation came too late (${Date.now() - t0}ms)`);
});

test("input flood on a child that does not read stdin is dropped and closes the stream", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), frameDelayMs: 10, controlIgnoreStdin: true });
  const st = open({ mode: "control" });
  await nextFrameWhere(st, (f) => f.seq === 1);
  const closed = nextClose(st);
  for (let i = 0; i < 8; i++) st.input("y".repeat(300_000)); // 2.4 MB into a child that never reads
  const winner = await Promise.race([closed.then(() => "closed"), sleep(4000).then(() => "timeout")]);
  assert.equal(winner, "closed"); // the flood was dropped and reported, memory bounded
  st.kill();
});

test("the default session is addressed explicitly in the terminal argv (I5 regression)", async () => {
  const st = open({ session: "default" });
  await nextFrameWhere(st, (f) => f.seq === 1);
  const closed = nextClose(st);
  st.kill();
  await closed;
  const argv = argvLog().filter((e: any) => Array.isArray(e) && e[0] === "--session").at(-1);
  assert.deepEqual(argv!.slice(0, 2), ["--session", "default"]);
});

// --- [lc35] T5: the reach root on the stream child (A2: /proc/<pid>/root never accepted) ---

test("a cfgRoot points the stream child's XDG_CONFIG_HOME at the session's own state", async () => {
  const dataDirApp = join(dir, "appdata");
  const reachRoot = join(dataDirApp, "r", "abcd1234");
  const reach = { root: reachRoot, dataDir: dataDirApp };
  mkdirSync(join(reachRoot, "herdr-webui"), { recursive: true });
  const argv2 = join(dir, "argv2.jsonl");
  writeFileSync(join(reachRoot, "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), argvLog: argv2, frames: [] }));
  const st = open({ reach });
  await waitFor(() => existsSync(argv2));
  assert.deepEqual(JSON.parse(readFileSync(argv2, "utf8").trim()), ["--session", "webui-test-1", "terminal", "session", "observe", "w1:p1", "--cols", "80", "--rows", "24"]);
  st.kill();
  // without a cfgRoot: today's env (the default state file answers)
  const before = argvLog().length;
  const st2 = open({});
  await nextFrameWhere(st2, () => true).catch(() => undefined); // observe without frames: fine
  st2.kill();
  assert.ok(argvLog().length > before, "the default root still works");
});

test("a bad cfgRoot refuses before any child (bad_request)", () => {
  const dataDirApp = join(dir, "appdata");
  const reachWith = (root: string) => ({ root, dataDir: dataDirApp });
  for (const bad of ["/proc/4242/root/cfg", "relative", "", "/etc", join(dir, "not-reach"), "/proc/self/root/r/abcd1234", "/proc/42/cwd/r/abcd1234", join(dataDirApp, "r", "abcd1234", "x")]) {
    assert.throws(() => open({ reach: reachWith(bad) }), /bad_request/, `reach root ${JSON.stringify(bad)}`);
  }
});

test("r1: a container stream caps lines at 1 MiB; a host stream keeps 8 MiB", async () => {
  const dataDirApp = join(dir, "appdata");
  const reachRoot = join(dataDirApp, "r", "abcd1234");
  mkdirSync(join(reachRoot, "herdr-webui"), { recursive: true });
  // the fake writes one huge frame line: > 1 MiB (a container stream dies), < 8 MiB (a host stream survives)
  const bigFrame = JSON.stringify({ type: "terminal.frame", bytes: "y".repeat(2 * 1024 * 1024) }) + "\n"; // the fake writes raw frames VERBATIM: the newline is ours
  writeFileSync(join(reachRoot, "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), frames: [bigFrame] }));
  const st = open({ reach: { root: reachRoot, dataDir: dataDirApp } });
  const why = await nextClose(st);
  assert.equal(why, "line_too_long", "the 2 MiB frame kills the container stream at the 1 MiB cap");
  // a HOST stream with the same frame: the 8 MiB cap lets it through
  writeState({ frames: [bigFrame] });
  const host = open({});
  await nextFrameWhere(host, (x) => x.bytes.length > 1024 * 1024); // skip the fake's initial "hello" frame

  host.kill();
  st.kill();
});

test("[af2-edge A1-6] a synchronous spawn failure does not escape openStream", async () => {
  const st = open({ bin: "/bin/true\0" });
  assert.equal(await nextClose(st), "error");
  st.kill();
});
