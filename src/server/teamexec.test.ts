// [lc40] T5: the exec runner (runExec): a detached `podman exec` client with stdio
// ignored, resolving on 'exit' NEVER on 'close' (an in-container grandchild holding the
// pipes cannot hang the run), the 124 -> timedOut mapping, the hard bound
// (deadline + kill delay + 3 s) and abort() that resolves once the CLIENT is gone (the
// in-container run is bounded by its own inner timeout - the T0 spike: killing the
// client never stops it). Real tiny shell scripts in a temp dir as the bin, like
// teamrun.test.ts. No podman, no systemd.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runExec } from "./teamexec.ts";

const dir = tmpDir("hw-teamexec-");
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const bin = (name: string, body: string): string => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ARGV = ["exec", "--user", "1000:1000", "a".repeat(64), "/usr/local/bin/team-run.sh", "sess-a", "backend,tests", "120", "/home/u/dev/proj"];

test("the exit-code mapping: 0 -> code 0; 124 -> timedOut; 1, 3, 125, 126, 127 -> as-is, script_failed shape", async () => {
  const r0 = await runExec({ bin: bin("ok.sh", "exit 0"), env: {}, argv: ARGV, deadlineMs: 10_000 }).result;
  assert.deepEqual([r0.code, r0.signal, r0.timedOut, r0.aborted, r0.stdout, r0.truncated], [0, null, false, false, "", false], "0 = started; stdout is always empty");
  const r124 = await runExec({ bin: bin("t124.sh", "exit 124"), env: {}, argv: ARGV, deadlineMs: 10_000 }).result;
  assert.deepEqual([r124.code, r124.timedOut], [124, true], "124 = the in-container timeout fired");
  for (const code of [1, 3, 125, 126, 127, 137, 255]) {
    const r = await runExec({ bin: bin(`rc${code}.sh`, `exit ${code}`), env: {}, argv: ARGV, deadlineMs: 10_000 }).result;
    assert.deepEqual([r.code, r.timedOut], [code, false], `${code} passes as-is (script_failed)`);
  }
});

test("resolves on 'exit' BEFORE an in-container grandchild holding stdio ends; a stdio-ignore client has no pipes at all", { timeout: 10_000 }, async () => {
  // the shape of the spike: the client exits while a grandchild (sleep 5) keeps running
  const grand = bin("grand.sh", "sleep 5 &\nexit 0");
  const t0 = Date.now();
  const r = await runExec({ bin: grand, env: {}, argv: ARGV, deadlineMs: 60_000 }).result;
  const elapsed = Date.now() - t0;
  assert.equal(r.code, 0);
  assert.ok(elapsed < 2000, `resolved in ${elapsed} ms, long before the 5 s grandchild`);
});

test("the hard bound (deadline + killDelay + 3 s) SIGKILLs a hanging client and resolves timedOut; fake timers drive it", { timeout: 10_000 }, async () => {
  const timers: Array<{ fn: () => void; ms: number; fired: boolean }> = [];
  const setTimer = (fn: () => void, ms: number): unknown => { const t = { fn, ms, fired: false }; timers.push(t); return t; };
  const clearTimer = (h: unknown): void => { (h as { fired: boolean }).fired = true; };
  const hang = bin("hang.sh", "sleep 30");
  const run = runExec({ bin: hang, env: {}, argv: ARGV, deadlineMs: 1000, killDelayMs: 2000, setTimer, clearTimer });
  await sleep(100); // the child is up
  assert.equal(timers.length, 1, "ONE timer: the hard bound");
  assert.equal(timers[0]!.ms, 1000 + 2000 + 3000, "the bound is deadline + kill delay + 3 s");
  const done = run.result.then((r) => r);
  timers[0]!.fn(); // the bound fires
  const r = await done;
  assert.equal(r.timedOut, true, "the bound resolves timedOut");
  assert.equal(r.code, null, "the killed client resolves code null (script_failed, never a hang)");
});

test("abort(): resolves right after the CLIENT is gone with aborted:true, idempotent, a no-op after exit, never throws on a missing bin", { timeout: 10_000 }, async () => {
  // a TERM-ignoring client: abort still resolves within the kill delay (the group is SIGKILLed)
  const stubborn = bin("stubborn.sh", "trap '' TERM\nsleep 30");
  const run = runExec({ bin: stubborn, env: {}, argv: ARGV, deadlineMs: 60_000, killDelayMs: 2000 });
  await sleep(200);
  const t0 = Date.now();
  await run.abort();
  assert.ok(Date.now() - t0 < 8000, "abort resolves after the SIGKILL, bounded");
  const r = await run.result;
  assert.equal(r.aborted, true, "aborted flag");
  assert.ok(r.code !== 0 || r.signal !== null, "the client ended");
  // idempotent
  await run.abort();
  assert.equal((await run.result).aborted, true, "the result is stable");
  // a no-op after exit: no signal, no hang
  const quick = runExec({ bin: bin("quick.sh", "exit 0"), env: {}, argv: ARGV, deadlineMs: 10_000 });
  await quick.result;
  await quick.abort(); // must not throw
  assert.equal((await quick.result).code, 0, "stable after the no-op abort");
  // a missing bin: a spawn error resolves code null and abort never throws
  const missing = runExec({ bin: join(dir, "no-such-bin"), env: {}, argv: ARGV, deadlineMs: 10_000 });
  const rm = await missing.result;
  assert.equal(rm.code, null, "a spawn error is an exec failure, never a throw");
  await missing.abort();
});

test("no signal is sent after close: the kill paths are no-ops once the client exited", { timeout: 10_000 }, async () => {
  const signals: string[] = [];
  const origKill = process.kill.bind(process);
  (process as unknown as { kill: unknown }).kill = ((pid: number, sig?: string) => {
    signals.push(`${pid}:${sig ?? "TERM"}`);
    try { return origKill(pid, sig); } catch { return true; }
  }) as never;
  try {
    const run = runExec({ bin: bin("fast.sh", "exit 0"), env: {}, argv: ARGV, deadlineMs: 10_000 });
    const r = await run.result;
    assert.equal(r.code, 0);
    const afterClose = signals.length;
    await run.abort(); // no-op after close
    await sleep(300);
    assert.equal(signals.length, afterClose, "no stray signal after close");
  } finally {
    (process as unknown as { kill: unknown }).kill = origKill as never;
  }
});

// --- [lc40] T5-FIX (secrev m1): abort never orphans run.result ----------------------------------

test("m1: abort with a client that NEVER exits still settles run.result (the hard bound stays armed)", { timeout: 10_000 }, async () => {
  // a fake child that ignores every signal and never emits 'exit'
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const setTimer = (fn: () => void, ms: number): unknown => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
  const clearTimer = (h: unknown): void => { (h as { cleared: boolean }).cleared = true; };
  const { EventEmitter } = await import("node:events");
  const spawn = (() => {
    class C extends EventEmitter { public pid = 424242; }
    const c = new C();
    return c as never;
  }) as unknown as typeof import("node:child_process").spawn;
  const run = runExec({ bin: "/usr/bin/podman", env: {}, argv: ARGV, deadlineMs: 1000, killDelayMs: 2000, spawn, setTimer, clearTimer });
  await run.abort(); // resolves on its own bound, but the RESULT must settle too
  // the hard bound stays armed after the abort: fire it
  const bound = timers.find((t) => t.ms === 1000 + 2000 + 3000 && !t.cleared);
  assert.ok(bound !== undefined, "the hard-bound timer was NOT cleared by abort");
  bound!.fn();
  const r = await run.result;
  assert.equal(r.aborted, true, "the aborted flag survived");
  assert.equal(r.code, null, "the bound settled the result (the client never exited)");
});
