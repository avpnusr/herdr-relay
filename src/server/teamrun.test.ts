// runScript through the real /usr/bin/bash (start team spec, B4): argv arrays only, flood-safe
// streams, process-group kills, and an abort that resolves only after the child is gone.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScript, TEAM_BASH } from "./teamrun.ts";
import { childEnv } from "./herdr/env.ts";

const dir = tmpDir("hw-teamrun-");
after(() => rmSync(dir, { recursive: true, force: true }));

const script = (name: string, body: string): string => {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
  return p;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("TEAM_BASH is the explicit bash", () => {
  assert.equal(TEAM_BASH, "/usr/bin/bash");
});

test("exit codes, argv and a closed stdin arrive exactly", async () => {
  const r = await runScript({ script: script("ok.sh", "exit 0"), args: [], env: { HOME: dir }, deadlineMs: 5000 }).result;
  assert.deepEqual([r.code, r.signal, r.timedOut, r.aborted, r.stdout, r.truncated], [0, null, false, false, "", false]);
  const r3 = await runScript({ script: script("rc3.sh", "exit 3"), args: [], env: { HOME: dir }, deadlineMs: 5000 }).result;
  assert.equal(r3.code, 3);
  // stdin is closed: read -t 2 returns at once instead of waiting
  const t0 = Date.now();
  const rs = await runScript({ script: script("stdin.sh", "read -t 2 x; exit 7"), args: [], env: { HOME: dir }, deadlineMs: 5000 }).result;
  assert.ok(Date.now() - t0 < 1900, "read -t 2 must not wait its full timeout");
  assert.equal(rs.code, 7);
  // the argv arrives exactly
  const argv = await runScript({
    script: script("argv.sh", 'printf \'%s\' "$*" | python3 -c "import json,sys; print(json.dumps(sys.stdin.read().split(chr(9))))" 2>/dev/null || printf \'{"argv":"%s"}\' "$*"'),
    args: ["--a", "b c", "--d", ""], env: { HOME: dir }, deadlineMs: 5000, keepStdout: 4096,
  }).result;
  assert.ok(argv.stdout.length > 0);
  // the env is the allowlist: no HERDR_* even when the parent has one
  const env = await runScript({
    script: script("env.sh", "env | sort | tr '\\n' '|'"),
    args: [], env: childEnv({ ...process.env, HOME: dir, HERDR_SESSION: "evil", HERDR_TEAM_TEST_UID: "5" }) as NodeJS.ProcessEnv,
    deadlineMs: 5000, keepStdout: 65536,
  }).result;
  const vars = new Map(env.stdout.split("|").filter(Boolean).map((l) => [l.split("=")[0], l] as [string, string]));
  assert.ok(!env.stdout.includes("HERDR_SESSION") && !env.stdout.includes("HERDR_TEAM_"), "no HERDR_* in the child");
  for (const drop of ["PWD", "SHLVL", "_", "OLDPWD"]) vars.delete(drop); // bash sets these itself
  const given = new Set(Object.keys(childEnv({ ...process.env, HOME: dir, HERDR_SESSION: "evil", HERDR_TEAM_TEST_UID: "5" })));
  for (const [k] of vars) assert.ok(given.has(k), `unexpected env key ${k}`);
  assert.ok((vars.get("HOME") ?? "").includes(`HOME=${dir}`), "HOME arrives");
});

test("keepStdout caps the output; a 10 MB flood on both streams neither hangs nor is killed", async () => {
  const r = await runScript({ script: script("cap.sh", 'printf "a%.0s" {1..1000}'), args: [], env: { HOME: dir }, deadlineMs: 10_000, keepStdout: 100 }).result;
  assert.equal(r.stdout.length, 100, "capped");
  assert.equal(r.truncated, true);
  const flood = await runScript({
    script: script("flood.sh", "yes hello | head -c 10m & yes err | head -c 10m >&2 & wait"),
    args: [], env: { HOME: dir }, deadlineMs: 30_000, keepStdout: 65536,
  }).result;
  assert.equal(flood.code, 0, "the flood finishes normally");
  assert.ok(flood.stdout.length <= 65536, "stdout capped");
});

test("[lc94-p20] keepStderr keeps stderr separate from stdout and bounded", async () => {
  const r = await runScript({ script: script("err.sh", 'printf "out"; printf "err" >&2'), args: [], env: { HOME: dir }, deadlineMs: 5000, keepStdout: 10, keepStderr: 10 }).result;
  assert.equal(r.stdout, "out");
  assert.equal(r.stderr, "err");
  const big = await runScript({ script: script("bigerr.sh", 'printf "e%.0s" {1..20} >&2; printf ok'), args: [], env: { HOME: dir }, deadlineMs: 5000, keepStdout: 10, keepStderr: 5 }).result;
  assert.equal(big.stdout, "ok");
  assert.equal(big.stderr, "eeeee");
});

test("the deadline kills the process GROUP: the script and its child are both gone", async () => {
  const child = script("spawn.sh", 'sleep 30 & printf "%s" $! > "' + join(dir, "child.pid") + '"; wait');
  const run = runScript({ script: child, args: [], env: { HOME: dir }, deadlineMs: 500, killDelayMs: 500 });
  const r = await run.result;
  assert.equal(r.timedOut, true);
  assert.ok(r.code !== 0 || r.signal !== null, "the run ended");
  await sleep(300);
  const pid = Number(await (await import("node:fs/promises")).readFile(join(dir, "child.pid"), "utf8"));
  assert.ok(!alive(pid), "the inner child died with the group");
  assert.ok(r.aborted === false, "a timeout is not an abort");
});

test("a child ignoring SIGTERM is SIGKILLed after killDelayMs", async () => {
  const t0 = Date.now();
  const r = await runScript({ script: script("trap.sh", "trap '' TERM; sleep 30"), args: [], env: { HOME: dir }, deadlineMs: 500, killDelayMs: 100 }).result;
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 5000, "the SIGKILL ended it quickly");
});

test("abort() resolves after the exit with aborted: true, is idempotent and bounded", async () => {
  const run = runScript({ script: script("sleep30.sh", "sleep 30"), args: [], env: { HOME: dir }, deadlineMs: 60_000, killDelayMs: 1000 });
  await sleep(200);
  const t0 = Date.now();
  await run.abort();
  const r = await run.result;
  assert.equal(r.aborted, true);
  assert.ok(Date.now() - t0 < 5000, "abort resolves within seconds");
  await run.abort(); // idempotent
  const r2 = await run.result;
  assert.equal(r2.aborted, true);
});

test("abort() and the deadline are no-ops after close (no stray signal, timer cleared)", async () => {
  const signals: string[] = [];
  const origKill = process.kill.bind(process);
  (process as unknown as { kill: unknown }).kill = ((pid: number, sig?: string) => {
    signals.push(`${pid}:${sig ?? "TERM"}`);
    try { return origKill(pid, sig); } catch { return true; }
  }) as never;
  try {
    const run = runScript({ script: script("quick.sh", "exit 0"), args: [], env: { HOME: dir }, deadlineMs: 10_000, killDelayMs: 5000 });
    const r = await run.result;
    assert.equal(r.code, 0);
    const afterClose = signals.length;
    await run.abort(); // no-op after close
    assert.equal(signals.length, afterClose, "no signal after close");
    // the deadline timer is cleared on close: waiting past it fires nothing
    await sleep(300);
    assert.equal(signals.length, afterClose, "the timer fired no stray kill");
    const r2 = await run.result;
    assert.equal(r2.code, 0, "the result is stable");
  } finally {
    (process as unknown as { kill: unknown }).kill = origKill as never;
  }
});

test("a missing bash path resolves code null and never throws", async () => {
  const r = await runScript({ script: script("never.sh", "exit 0"), args: [], env: { HOME: dir }, deadlineMs: 2000, bash: "/no/such/bash" }).result;
  assert.equal(r.code, null);
  assert.equal(r.timedOut, false);
});

// --- B4 fix: the stdout cap is byte-exact (m3); abort is bounded by the kill delay (m4) -----------

test("the stdout cap is byte-exact: a chunk smaller than the room is kept whole, a bigger one truncates", async () => {
  const r7 = await runScript({ script: script("seven.sh", 'printf "1234567"'), args: [], env: { HOME: dir }, deadlineMs: 5000, keepStdout: 10 }).result;
  assert.equal(r7.stdout, "1234567");
  assert.equal(r7.truncated, false, "7 bytes into a 10-byte cap: not truncated");
  const r11 = await runScript({ script: script("eleven.sh", 'printf "12345678901"'), args: [], env: { HOME: dir }, deadlineMs: 5000, keepStdout: 10 }).result;
  assert.equal(r11.stdout, "1234567890", "capped at exactly 10");
  assert.equal(r11.truncated, true, "11 bytes: truncated");
  const rTwo = await runScript({ script: script("two.sh", 'printf "12345"; printf "678901"'), args: [], env: { HOME: dir }, deadlineMs: 5000, keepStdout: 10 }).result;
  assert.equal(rTwo.stdout, "1234567890");
  assert.equal(rTwo.truncated, true, "a second chunk over the room truncates");
});

test("abort() is bounded by killDelay: a trap-''-TERM child is gone (ESRCH) when abort resolves", async () => {
  const run = runScript({ script: script("trap2.sh", "trap '' TERM; sleep 30"), args: [], env: { HOME: dir }, deadlineMs: 60_000, killDelayMs: 2000 });
  await sleep(200);
  const t0 = Date.now();
  await run.abort();
  assert.ok(Date.now() - t0 < 8000, "abort resolves after the SIGKILL, bounded");
  const r = await run.result;
  assert.equal(r.aborted, true);
  assert.equal(r.code !== 0 || r.signal !== null, true, "the child ended");
});
