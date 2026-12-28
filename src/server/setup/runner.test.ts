// [lc41] T1: the runner. Real tiny scripts in a temp dir (the teamrun.test.ts style):
// argv arrays only, the 64 KiB capture cap, process-group timeout, the env allowlist,
// fd-independent facts, redaction, the dry runner and the elapsed-time ticks.
import { tmpDir } from "../testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunner, DryRunWrite, dryRunner, buildEnv, TIMEOUTS } from "./runner.ts";

const dir = tmpDir("hw-setup-runner-");
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
const script = (name: string, body: string): string => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

const TRUSTED = `${dir}:/usr/bin:/bin`;

test("TIMEOUTS and buildEnv shape are pinned", () => {
  assert.deepEqual(TIMEOUTS, { probe: 10_000, git: 60_000, npm: 600_000, build: 600_000, bridge: 900_000, image: 900_000, installer: 120_000 });
  const env = buildEnv({ ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", HTTP_PROXY: "http://p:1", http_proxy: "http://p:1", HOME: "/home/u", NODE_OPTIONS: "--evil", SECRET_TOKEN: "CANARY-XYZ" }, "/cfg/config.json", TRUSTED);
  assert.equal(env.HERDR_WEBUI_CONFIG, "/cfg/config.json");
  assert.equal(env.LC_ALL, "C");
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, "unix:path=/run/user/1000/bus");
  assert.equal(env.HTTP_PROXY, "http://p:1");
  assert.equal(env.http_proxy, "http://p:1");
  assert.ok(env.HOME !== undefined || process.env.HOME === undefined); // the childEnv allowlist decides
  assert.equal("NODE_OPTIONS" in env, false, "NODE_OPTIONS never reaches the child");
  assert.equal("SECRET_TOKEN" in env, false, "a planted secret never reaches the child");
  assert.equal(env.PATH, TRUSTED, "[secrev M5] the child PATH is the TRUSTED one, never the user's verbatim");
});

test("argv[0] must be absolute", async () => {
  const runner = createRunner({ env: { PATH: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  await assert.rejects(runner.probe({ argv: ["rel.sh"], timeoutMs: 5_000 }), /absolute/, "a relative argv[0] throws before any spawn");
  await assert.rejects(runner.probe({ argv: [], timeoutMs: 5_000 }), /absolute/, "an empty argv throws");
});

test("no shell: metacharacters stay literal", async () => {
  const runner = createRunner({ env: { PATH: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const echo = script("echoargs.sh", 'printf \'%s\' "$1"');
  const r = await runner.probe({ argv: [echo, "a;touch /tmp/hw-pwned"], timeoutMs: 5_000 });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "a;touch /tmp/hw-pwned", "the metacharacters arrived as ONE literal argument");
  assert.ok(!existsSync("/tmp/hw-pwned"), "no shell ever ran the injection");
  // a script path with a space is fine too: it is ONE argv element
  const spaced = script("with space.sh", 'printf ok');
  const r2 = await runner.probe({ argv: [spaced], timeoutMs: 5_000 });
  assert.equal(r2.stdout, "ok");
});

test("capture cap 64 KiB sets truncated and keeps draining", { timeout: 10_000 }, async () => {
  const runner = createRunner({ env: { PATH: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const flood = script("flood.sh", 'i=0\nwhile [ $i -lt 2048 ]; do printf "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"; i=$((i+1)); done');
  const r = await runner.probe({ argv: [flood], timeoutMs: 30_000 });
  assert.equal(r.code, 0, "the child finished (the drain never blocks it)");
  assert.equal(r.stdout.length, 64 * 1024, "capped at exactly 64 KiB");
  assert.equal(r.truncated, true);
});

test("timeout kills the process group and reports timedOut", { timeout: 15_000 }, async () => {
  const runner = createRunner({ env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const trapped = script("group.sh", "trap '' TERM\nsleep 60 &\nsleep 60");
  const t0 = Date.now();
  const r = await runner.probe({ argv: [trapped], timeoutMs: 500 });
  assert.equal(r.timedOut, true, "timedOut is set");
  assert.equal(r.code, null, "the killed group leaves no exit code");
  assert.ok(Date.now() - t0 < 8000, `the TERM-ignoring group died on the SIGKILL (took ${Date.now() - t0} ms)`);
  await sleep(1000); // init reaps the killed group asynchronously: give it room before the probe
  // the grandchild is gone too: the WHOLE process group was killed
  const check = await runner.probe({ argv: [script("checkgroup.sh", "ps -eo args | grep -c '[s]leep 60' | tr -d ' '")], timeoutMs: 5_000 });
  assert.equal(check.stdout.trim(), "0", "no straggler sleep survives");
});

test("[af2-host A3-5] SIGINT kills the running step and its process group", { timeout: 15_000 }, async () => {
  const pidFile = join(dir, "sigint-pids.txt");
  const step = script("sigint-step.sh", `echo $$ > ${pidFile}\nsleep 60 &\necho $! >> ${pidFile}\nwait`);
  const runner = createRunner({ env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const p = runner.probe({ argv: [step], timeoutMs: 30_000 });
  try {
    const end = Date.now() + 3000;
    while (Date.now() < end && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean).length >= 2)) await sleep(20);
    const pids = readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean).map(Number);
    assert.equal(pids.length, 2, "the step and its child are running");
    const noop = (): void => {};
    process.on("SIGINT", noop);
    try {
      process.emit("SIGINT", "SIGINT", process);
    } finally {
      process.removeListener("SIGINT", noop);
    }
    await sleep(400);
    for (const pid of pids) assert.equal(alive(pid), false, `pid ${pid} is dead after SIGINT`);
    assert.ok(!alive(pids[0]!), "the detached group leader is gone too");
  } finally {
    // never leave a straggler if the assertion failed on old code
    try {
      const pids = readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean).map(Number);
      for (const pid of pids) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    } catch { /* no pid file */ }
    await Promise.race([p, sleep(1500)]);
  }
});

test("[af2-host-r signals] SIGINT, SIGTERM and SIGHUP send SIGTERM to the running step group so its trap cleans up (not SIGKILL)", { timeout: 20_000 }, async () => {
  const runner = createRunner({ env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const pidFile = join(dir, `${sig}-pids.txt`);
    const marker = join(dir, `${sig}-cleaned.txt`);
    const step = script(`${sig}-trap.sh`, `trap 'echo cleaned > "${marker}"; exit 0' TERM\necho $$ > "${pidFile}"\nsleep 60 &\necho $! >> "${pidFile}"\nwait`);
    const p = runner.probe({ argv: [step], timeoutMs: 30_000 });
    let pids: number[] = [];
    try {
      const end = Date.now() + 3000;
      while (Date.now() < end && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean).length >= 2)) await sleep(20);
      pids = readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean).map(Number);
      assert.equal(pids.length, 2, `${sig}: the step and its child are running`);
      const noop = (): void => {};
      process.on(sig, noop);
      try {
        process.emit(sig, sig, process);
      } finally {
        process.removeListener(sig, noop);
      }
      const res = await Promise.race([p, sleep(3000).then(() => undefined)]);
      assert.ok(res !== undefined, `${sig}: the step ended after SIGTERM (not SIGKILL)`);
      assert.equal(existsSync(marker), true, `${sig}: the TERM trap ran`);
      assert.equal(readFileSync(marker, "utf8").trim(), "cleaned");
      for (const pid of pids) {
        // the background child gets the signal with its parent but may be reaped a moment later
        const until = Date.now() + 2000;
        while (alive(pid) && Date.now() < until) await sleep(20);
        assert.equal(alive(pid), false, `${sig}: pid ${pid} is dead`);
      }
    } finally {
      for (const pid of pids) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
      await Promise.race([p, sleep(1500)]);
    }
  }
});

test("env is the allowlist: a planted SECRET_TOKEN and NODE_OPTIONS never reach the child", async () => {
  const runner = createRunner({ env: { ...process.env, SECRET_TOKEN: "CANARY-SECRET-XYZ", NODE_OPTIONS: "--require /tmp/evil.js", PATH: "/planted:./bin", HOME: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const env = script("env.sh", "env | sort | tr '\\n' '|'");
  const r = await runner.probe({ argv: [env], timeoutMs: 5_000 });
  assert.ok(!r.stdout.includes("CANARY-SECRET-XYZ"), "the secret never reaches the child");
  assert.ok(!r.stdout.includes("NODE_OPTIONS"), "NODE_OPTIONS never reaches the child");
  assert.ok(!r.stdout.includes("--require"), "its VALUE never arrives either");
});

test("HERDR_WEBUI_CONFIG is set per call", async () => {
  const runner = createRunner({ env: { PATH: dir, HOME: dir }, configPath: "/tmp/the-config.json", trustedPath: TRUSTED });
  const show = script("showcfg.sh", 'printf %s "$HERDR_WEBUI_CONFIG"');
  const r = await runner.probe({ argv: [show], timeoutMs: 5_000 });
  assert.equal(r.stdout, "/tmp/the-config.json", "each call carries the config path");
  const r2 = await runner.apply({ argv: [show], timeoutMs: 5_000 });
  assert.equal(r2.stdout, "/tmp/the-config.json");
});

test("facts: the public-key line, the tree sha256 and a missing fact", async () => {
  const runner = createRunner({ env: { PATH: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const out = script("facts.sh", 'echo noise\necho "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample host@user"\necho "tree sha256: 0123abcd"\necho done');
  const r = await runner.probe({
    argv: [out], timeoutMs: 5_000,
    facts: [{ name: "publicKey", re: /^ssh-ed25519 (\S+)/ }, { name: "treeSha", re: /tree sha256: ([0-9a-f]+)/ }, { name: "missing", re: /never-present-(\S+)/ }],
  });
  assert.deepEqual(r.facts, { publicKey: "AAAAC3NzaC1lZDI1NTE5AAAAIExample", treeSha: "0123abcd" }, "the first capture group of each spec; a missing fact is simply absent");
});

test("canary in stdout and stderr is redacted in the result and in the tail", async () => {
  const runner = createRunner({ env: { PATH: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const leak = script("leak.sh", 'printf "ok CANARY-OUT-1\\n"\nprintf "err CANARY-ERR-1\\n" >&2');
  const r = await runner.probe({ argv: [leak], timeoutMs: 5_000, scan: ["CANARY-OUT-1", "CANARY-ERR-1"] });
  assert.ok(!r.stdout.includes("CANARY-OUT-1"), "the stdout canary is gone");
  assert.equal(r.stdout, "ok ***\n", "replaced with ***");
  assert.ok(!r.stderr.includes("CANARY-ERR-1"), "the stderr canary is gone");
  assert.equal(r.stderr, "err ***\n");
});

test("dryRunner: probe runs, apply throws DryRunWrite and spawns nothing", async () => {
  const marker = join(dir, "applied-marker");
  const applier = script("apply.sh", `touch ${marker}`);
  const real = createRunner({ env: { PATH: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED });
  const dry = dryRunner(real);
  const p = await dry.probe({ argv: [script("probe-ok.sh", "exit 0")], timeoutMs: 5_000 });
  assert.equal(p.code, 0, "probe still runs");
  await assert.rejects(dry.apply({ argv: [applier], timeoutMs: 5_000 }), (e: unknown) => e instanceof DryRunWrite, "apply throws DryRunWrite");
  await sleep(200);
  assert.ok(!existsSync(marker), "the apply script never ran");
});

test("onTick fires for a long step", { timeout: 10_000 }, async () => {
  const runner = createRunner({ env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir }, configPath: "/cfg/c.json", trustedPath: TRUSTED, tickMs: 100 });
  const ticks: number[] = [];
  const r = await runner.probe({ argv: [script("slow.sh", "sleep 1")], timeoutMs: 10_000, onTick: (elapsed) => ticks.push(elapsed) });
  assert.equal(r.code, 0);
  assert.ok(ticks.length >= 5, `the tick fired while the step ran (got ${ticks.length})`);
  assert.ok(ticks.at(-1)! >= 900, "the elapsed time grows");
});

test("[secrev m9] a grandchild holding the pipe never hangs the run: the settle is exit + a bounded drain", { timeout: 15_000 }, async () => {
  const runner = createRunner({ env: { PATH: dir, HOME: dir }, configPath: "/cfg/c.json", trustedPath: `${dir}:${process.env.PATH}` });
  // the child exits at once but leaves a grandchild HOLDING the inherited stdout pipe
  const daemon = script("daemon.sh", "sleep 30 &\nexit 0");
  const t0 = Date.now();
  const r = await runner.probe({ argv: [daemon], timeoutMs: 10_000 });
  assert.equal(r.code, 0, "the run settled on exit, not close");
  assert.ok(Date.now() - t0 < 8000, `the drain is bounded (took ${Date.now() - t0} ms)`);
  assert.ok(!r.timedOut, "a held pipe is NOT a timeout");
  await sleep(200); // the orphaned grandchild is outside the killed group: let the OS reap it
});
