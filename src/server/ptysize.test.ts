import { tmpDir } from "./testtmp.ts";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { livePtySize, parseSttySize, ptyPathOf, validPtyPath } from "./ptysize.ts";
import { paneProcessInfo, parsePid } from "./herdr/cli.ts";

const fakeBin = fileURLToPath(new URL("./fakeherdr.mjs", import.meta.url));
let dir: string;

// pidFile: every fake child appends its pid, so after() can wait for them to be really gone
const writeState = (s: Record<string, unknown>) =>
  writeFileSync(join(dir, "cfg", "herdr-webui", "fakeherdr-state.json"), JSON.stringify({ pidFile: join(dir, "pids.txt"), ...s }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

before(() => {
  dir = tmpDir("herdr-ptysize-");
  mkdirSync(join(dir, "cfg", "herdr-webui"), { recursive: true });
  process.env.XDG_CONFIG_HOME = join(dir, "cfg");
  chmodSync(fakeBin, 0o755);
});
beforeEach(() => writeState({ argvLog: join(dir, "argv.jsonl") }));
after(async () => {
  // rm-ing while a fake child still writes into `dir` races it: ENOTEMPTY fails the
  // whole file, or the child recreates the removed dir (a leaked /tmp/herdr-ptysize-*).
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

test("parseSttySize: rows cols, strictly two integers 1..10000", () => {
  assert.deepEqual(parseSttySize("49 208\n"), { cols: 208, rows: 49 });
  assert.deepEqual(parseSttySize("49 208"), { cols: 208, rows: 49 }); // no trailing newline
  assert.deepEqual(parseSttySize("24 80\n"), { cols: 80, rows: 24 });
  for (const bad of ["", "garbage", "49", "49 208 extra", "49  208 7", "99999 208", "0 208", "49 0", "-1 208", "a 208", "49.0 208"]) {
    assert.equal(parseSttySize(bad), undefined, `must refuse: ${JSON.stringify(bad)}`);
  }
});

test("ptyPathOf: ONLY /dev/pts/<n> passes", () => {
  assert.equal(ptyPathOf("/dev/pts/3"), "/dev/pts/3");
  assert.equal(ptyPathOf("/dev/pts/0"), "/dev/pts/0");
  for (const bad of ["/etc/passwd", "/dev/pts/../x", "dev/pts/3", "/dev/pts", "/dev/pts/", "/dev/pts3", "/dev/ptsx3", "", "/dev/pts/3/x"]) {
    assert.equal(ptyPathOf(bad), undefined, `must refuse: ${JSON.stringify(bad)}`);
  }
});

test("parsePid: a small positive integer only", () => {
  assert.equal(parsePid(2177606), 2177606);
  assert.equal(parsePid("2177606"), 2177606);
  for (const bad of [0, -1, 1.5, "abc", "", "99999999999", 4_194_304, null, undefined, {}, NaN]) {
    assert.equal(parsePid(bad), undefined, `must refuse: ${JSON.stringify(bad)}`);
  }
});

test("paneProcessInfo: foreground pids then shell_pid, deduped, validated", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: [11, 12, "abc", -1, 0], processInfoShellPid: 13 });
  assert.deepEqual(await paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), [11, 12, 13]);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: [42, 42], processInfoShellPid: 42 }); // dupes collapse
  assert.deepEqual(await paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), [42]);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoRaw: { result: { process_info: {} } } }); // no pids at all
  assert.deepEqual(await paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), []);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoRaw: { result: {} } }); // malformed shape
  await assert.rejects(paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), /failed/);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoFail: "server_not_running" }); // real herdr's not-running shape
  await assert.rejects(paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), /failed/);
  await assert.rejects(paneProcessInfo(fakeBin, "../x", "w1:p1"), /failed/); // never reaches argv
  await assert.rejects(paneProcessInfo(fakeBin, "webui-test-1", "bad pane"), /failed/);
});

test("livePtySize: no pid / a dead pid / a CLI failure all yield undefined, never a throw", async () => {
  // a pid that does not exist on THIS host: deterministic down from the Linux pid max
  let deadPid = 4_194_303;
  while (existsSync(`/proc/${deadPid}`)) deadPid--;
  writeState({ argvLog: join(dir, "argv.jsonl") }); // no pids configured
  assert.equal(await livePtySize(fakeBin, "webui-test-1", "w1:p1"), undefined);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: [deadPid] }); // parses, but /proc has no such process
  assert.equal(await livePtySize(fakeBin, "webui-test-1", "w1:p1"), undefined);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: ["99999999999"] }); // filtered out by parsePid
  assert.equal(await livePtySize(fakeBin, "webui-test-1", "w1:p1"), undefined);
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoFail: "server_not_running" }); // the CLI itself fails
  assert.equal(await livePtySize(fakeBin, "webui-test-1", "w1:p1"), undefined);
});

test("validPtyPath: needs the ^/dev/pts anchor AND a character device (stat injectable)", () => {
  assert.equal(ptyPathOf("/x/dev/pts/3"), undefined, "nothing may precede /dev/pts");
  const charDev = () => ({ isCharacterDevice: () => true });
  const regFile = () => ({ isCharacterDevice: () => false });
  assert.equal(validPtyPath("/dev/pts/3", charDev as any), "/dev/pts/3");
  assert.equal(validPtyPath("/dev/pts/3", regFile as any), undefined, "a regular file named like a pts is refused");
  assert.equal(validPtyPath("/etc/passwd", charDev as any), undefined);
  assert.equal(validPtyPath("/dev/pts/3", (() => { throw new Error("gone"); }) as any), undefined, "a vanished device is no path");
});

test("livePtySize: many pids are bounded (first 4, one stty max) and still cheap", async () => {
  let deadPid = 4_194_303;
  while (existsSync(`/proc/${deadPid}`)) deadPid--;
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: Array(10).fill(deadPid) });
  const t0 = Date.now();
  assert.equal(await livePtySize(fakeBin, "webui-test-1", "w1:p1"), undefined);
  assert.ok(Date.now() - t0 < 5_000, "bounded, quick");
});

test("paneProcessInfo stops collecting at 4 pids: a 5000-process answer stays fast", async () => {
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: Array.from({ length: 5000 }, (_, i) => i + 1) });
  const t0 = Date.now();
  assert.deepEqual(await paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), [1, 2, 3, 4]);
  assert.ok(Date.now() - t0 < 1000, `slow: ${Date.now() - t0} ms`);
  // a short foreground list keeps its shell_pid fallback (behaviour for <= 4 unchanged)
  writeState({ argvLog: join(dir, "argv.jsonl"), processInfoPids: [11], processInfoShellPid: 12 });
  assert.deepEqual(await paneProcessInfo(fakeBin, "webui-test-1", "w1:p1"), [11, 12]);
});
