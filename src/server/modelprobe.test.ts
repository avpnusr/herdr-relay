// [lc90-t1] The model probe: fake systemd-run + fake pi executables in a temp dir (never the real
// pi or systemd-run), argv/env/cwd/stdin pinned, stdout cap, timeout, single-flight, cache,
// stale list after failure and the 30 s refresh limit.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import {
  FAIL_CACHE_MS, GOOD_CACHE_MS, PROBE_DEADLINE_MS, PROBE_STDOUT_MAX, REFRESH_DEADLINE_MS, REFRESH_GAP_MS,
  createModelProbe,
} from "./modelprobe.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(join(d, "bin", "systemd-run"), 0o700); chmodSync(join(d, "bin", "pi"), 0o700); } catch { /* gone */ } } });

const line = (list: unknown): string => `HERDR-MODELS ${JSON.stringify(list)}\n`;
const GOOD = {
  default: { p: "LocalAI", id: "llama-3" },
  providers: [{ p: "LocalAI", name: "LocalAI", n: 1 }],
  models: [{ p: "LocalAI", id: "llama-3", name: "Llama 3" }],
};

interface Rig { base: string; bin: string; runner: string; out: string; log: string; clock: { t: number }; sessionPath: string }

const rig = (o: { out?: string; exit?: number; sleep?: number; snapshotAtStart?: boolean } = {}): Rig => {
  const base = tmpDir("modelprobe-");
  dirs.push(base);
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(base, "log.txt");
  const out = join(base, "out.txt");
  writeFileSync(out, o.out ?? line(GOOD));
  const runner = join(bin, "systemd-run");
  writeFileSync(runner, `#!/bin/sh
d='${base}'
{ printf 'PWD:%s\\n' "$PWD"; printf 'PATH:%s\\n' "$PATH"; printf 'REFRESH:%s\\n' "\${HERDR_MODELS_REFRESH-}"; for a in "$@"; do printf 'ARG:%s\\n' "$a"; done; } >> "$d/log.txt"
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--" ]; then shift; break; fi
  shift
done
exec "$@"
`);
  const pi = join(bin, "pi");
  writeFileSync(pi, `#!/bin/sh
d='${base}'
{ printf 'PI_ARGS:%s\\n' "$*"; printf 'PI_PWD:%s\\n' "$PWD"; printf 'PI_MODE:%s\\n' "$(stat -c %a "$PWD")"; printf 'PI_FILES:%s\\n' "$(ls -A "$PWD" | wc -l)"; if [ -S /dev/stdin ] || [ -p /dev/stdin ]; then printf 'STDIN:PIPE\\n'; else printf 'STDIN:OTHER\\n'; fi; } >> "$d/log.txt"
${o.snapshotAtStart === true ? `content=$(/bin/cat "$d/out.txt" 2>/dev/null)` : ""}
${o.sleep !== undefined ? `/bin/sleep ${o.sleep}` : ""}
${o.snapshotAtStart === true ? `printf '%s\\n' "$content"` : `/bin/cat "$d/out.txt" 2>/dev/null`}
exit ${o.exit ?? 0}
`);
  chmodSync(runner, 0o700);
  chmodSync(pi, 0o700);
  return { base, bin, runner, out, log, clock: { t: 1_000_000 }, sessionPath: `${bin}:/usr/bin:/bin` };
};

const service = (r: Rig, o: { probeDeadlineMs?: number; refreshDeadlineMs?: number } = {}) =>
  createModelProbe({
    systemdRunBin: r.runner, sessionPath: r.sessionPath, now: () => r.clock.t,
    ...o,
  });

test("[lc90-t1] probe argv, env, private empty 0700 cwd, stdin kept open, only the HERDR-MODELS line used", async () => {
  assert.equal(PROBE_DEADLINE_MS, 15_000);
  assert.equal(REFRESH_DEADLINE_MS, 45_000);
  assert.equal(PROBE_STDOUT_MAX, 1024 * 1024);
  const r = rig({ out: `warning: something\n${line(GOOD)}noise after\n` });
  const svc = service(r);
  const res = await svc.get();
  assert.equal(res.state, "ok");
  if (res.state !== "ok") return;
  assert.deepEqual(res.list, GOOD);
  assert.equal(res.at, r.clock.t);
  assert.equal("stale" in res, false);
  const log = readFileSync(r.log, "utf8");
  for (const want of [
    "ARG:--user", "ARG:--scope", "ARG:--quiet", "ARG:--collect",
    "ARG:MemoryMax=600M", "ARG:MemorySwapMax=0", "ARG:RuntimeMaxSec=20", "ARG:TasksMax=64", "ARG:--",
    "ARG:--mode", "ARG:rpc", "ARG:--offline", "ARG:--no-session", "ARG:--no-tools", "ARG:--no-skills",
    "ARG:--no-prompt-templates", "ARG:--no-themes", "ARG:--no-context-files", "ARG:--no-approve",
    "ARG:-e", "modelprobe-ext.ts",
    `PATH:${r.sessionPath}`, "REFRESH:\n",
    "PI_MODE:700", "PI_FILES:0", "STDIN:PIPE",
  ]) assert.ok(log.includes(want), `log has ${JSON.stringify(want)}:\n${log}`);
  const cwdLine = /PI_PWD:(.*)/.exec(log)?.[1];
  assert.ok(cwdLine && !existsSync(cwdLine), "the temp cwd is removed after the probe");
  assert.equal(svc.stats().probes, 1);
});

test("[lc90-t1] refresh sets HERDR_MODELS_REFRESH=1, uses the 45 s deadline and is limited to 1 per 30 s", async () => {
  assert.equal(REFRESH_GAP_MS, 30_000);
  const r = rig();
  const svc = service(r);
  await svc.get();
  await svc.get();
  assert.equal(svc.stats().probes, 1, "the success cache serves the second get");
  const refreshed = await svc.get(true);
  assert.equal(refreshed.state, "ok");
  assert.equal(svc.stats().probes, 2, "refresh probes even inside the success cache");
  let log = readFileSync(r.log, "utf8");
  assert.ok(log.includes("REFRESH:1"));
  assert.ok(log.includes("ARG:RuntimeMaxSec=50"));
  r.clock.t += REFRESH_GAP_MS - 1;
  await svc.get(true);
  assert.equal(svc.stats().probes, 2, "a second refresh within 30 s does not probe");
  r.clock.t += 2;
  await svc.get(true);
  assert.equal(svc.stats().probes, 3, "after 30 s refresh probes again");
});

test("[lc90-t1] success cached 10 min, failure 30 s, stale last good served with its time", async () => {
  assert.equal(GOOD_CACHE_MS, 10 * 60_000);
  assert.equal(FAIL_CACHE_MS, 30_000);
  const r = rig();
  const svc = service(r);
  const first = await svc.get();
  assert.equal(first.state, "ok");
  r.clock.t += GOOD_CACHE_MS - 1;
  await svc.get();
  assert.equal(svc.stats().probes, 1);
  r.clock.t += 2;
  await svc.get();
  assert.equal(svc.stats().probes, 2, "after 10 min it probes again");

  // make the next probe fail: stale list served with the last good time
  const goodAt = r.clock.t;
  writeFileSync(r.out, "not a model line\n");
  r.clock.t += GOOD_CACHE_MS + 1;
  const stale = await svc.get();
  assert.equal(stale.state, "ok");
  if (stale.state !== "ok") return;
  assert.deepEqual(stale.list, GOOD);
  assert.equal(stale.stale, true);
  assert.equal(stale.at, goodAt);
  assert.equal(svc.stats().probes, 3);
  r.clock.t += FAIL_CACHE_MS - 1;
  await svc.get();
  assert.equal(svc.stats().probes, 3, "failure cached 30 s");
  r.clock.t += 2;
  await svc.get();
  assert.equal(svc.stats().probes, 4);

  // a fresh failure with no good list is failed
  const bad = rig({ out: "garbage\n", exit: 0 });
  const svc2 = service(bad);
  const failed = await svc2.get();
  assert.equal(failed.state, "failed");
  await svc2.get();
  assert.equal(svc2.stats().probes, 1);
});

test("[lc90-t1] single-flight: concurrent asks share one probe", async () => {
  const r = rig({ sleep: 0.2 });
  const svc = service(r);
  const [a, b] = await Promise.all([svc.get(), svc.get()]);
  assert.equal(a.state, "ok");
  assert.equal(b.state, "ok");
  assert.equal(svc.stats().probes, 1);
});

test("[lc90-t1] a hanging probe is killed at the deadline; an oversized stdout fails", async () => {
  const hang = rig({ sleep: 5 });
  const svc = service(hang, { probeDeadlineMs: 200 });
  const t0 = Date.now();
  const res = await svc.get();
  assert.equal(res.state, "failed");
  assert.ok(Date.now() - t0 < 2000, "deadline killed it");

  const big = rig({ out: "x".repeat(PROBE_STDOUT_MAX + 10) });
  const svcBig = service(big);
  const r2 = await svcBig.get();
  assert.equal(r2.state, "failed", "output over 1 MiB fails");
});

test("[lc90-t2] get(false, maxAgeMs) re-probes when the good list is older than maxAge; fail cache still applies", async () => {
  const r = rig();
  const svc = service(r);
  assert.equal((await svc.get()).state, "ok");
  assert.equal(svc.stats().probes, 1);
  r.clock.t += 4 * 60_000;
  await svc.get(false, 5 * 60_000);
  assert.equal(svc.stats().probes, 1, "within maxAge: cached");
  r.clock.t += 60_001;
  const fresh = await svc.get(false, 5 * 60_000);
  assert.equal(fresh.state, "ok");
  assert.equal(svc.stats().probes, 2, "older than maxAge: probed again");
  const goodAt = r.clock.t;
  writeFileSync(r.out, "garbage\n");
  r.clock.t += 5 * 60_001;
  const stale = await svc.get(false, 5 * 60_000);
  assert.equal(stale.state, "ok");
  if (stale.state === "ok") {
    assert.equal(stale.stale, true);
    assert.equal(stale.at, goodAt, "the old list keeps its own time so the caller can see it is too old");
  }
  assert.equal(svc.stats().probes, 3);
  await svc.get(false, 5 * 60_000);
  assert.equal(svc.stats().probes, 3, "the 30 s failure cache stops another probe");
});

test("[lc90-t4f] a refresh while a normal probe runs waits for it, then runs its own refresh probe", async () => {
  const r = rig({ sleep: 0.3 });
  const svc = service(r);
  const normal = svc.get();
  const refreshed = svc.get(true);
  await Promise.all([normal, refreshed]);
  assert.equal(svc.stats().probes, 2, "the offline probe cannot answer a refresh");
  assert.deepEqual([...readFileSync(r.log, "utf8").matchAll(/^REFRESH:(.*)$/gm)].map((m) => m[1]), ["", "1"]);
});


test("[lc130-p2d] get(false, 0) skips the failure cache and never returns a list from a probe that started before", async () => {
  // failure cache: after a failed probe get(false, 0) probes again and gets the new list
  const r = rig();
  const svc = service(r);
  const first = await svc.get();
  assert.equal(first.state, "ok");
  writeFileSync(r.out, "garbage\n");
  r.clock.t += GOOD_CACHE_MS + 1;
  const stale = await svc.get(false, 5 * 60_000);
  assert.equal(stale.state, "ok");
  if (stale.state === "ok") assert.equal(stale.stale, true);
  assert.equal(svc.stats().probes, 2);
  // failure cached for normal asks, but maxAgeMs === 0 must not accept the failed cache
  const NEW = { ...GOOD, default: { p: "LocalAI", id: "new-model" }, models: [{ p: "LocalAI", id: "new-model", name: "New" }] };
  writeFileSync(r.out, line(NEW));
  const fresh = await svc.get(false, 0);
  assert.equal(fresh.state, "ok");
  if (fresh.state === "ok") {
    assert.equal(fresh.stale === true, false);
    assert.deepEqual(fresh.list, NEW);
  }
  assert.equal(svc.stats().probes, 3, "maxAge 0 skips the 30 s failure cache");

  // a probe that started before get(false, 0) must be awaited and then asked again
  const OLD = { ...GOOD, default: { p: "LocalAI", id: "old-model" }, models: [{ p: "LocalAI", id: "old-model", name: "Old" }] };
  const r2 = rig({ sleep: 0.2, snapshotAtStart: true, out: line(OLD) });
  const svc2 = service(r2);
  const slow = svc2.get();
  await new Promise((res) => setTimeout(res, 50));
  writeFileSync(r2.out, line(NEW));
  const exact = await svc2.get(false, 0);
  await slow;
  assert.equal(exact.state, "ok");
  if (exact.state === "ok") assert.deepEqual(exact.list, NEW, "not the list of the probe that started before");
  assert.equal(svc2.stats().probes, 2, "waited for the running probe, then asked again");
});

test("[lc130-p1] a broken models.json is reported as problem models_json and extension ids ride along (cached with the list)", async () => {
  const meta = {
    ...GOOD,
    modelsError: true,
    extensions: ["my-ext", "bad id", "my-ext", 7],
  };
  const r = rig({ out: line(meta) });
  const svc = service(r);
  const res = await svc.get();
  assert.equal(res.state, "ok");
  if (res.state !== "ok") return;
  assert.equal(res.problem, "models_json");
  assert.deepEqual(res.extensions, ["my-ext"], "only provider-shaped ids, unique, bounded");
  assert.deepEqual(res.list, GOOD, "the list fields stay unchanged");
  // cached metadata survives on the cache hit
  r.clock.t += 1000;
  const again = await svc.get();
  assert.equal(again.state === "ok" && again.problem, "models_json");
  assert.deepEqual(again.state === "ok" ? again.extensions : undefined, ["my-ext"]);
  assert.equal(svc.stats().probes, 1);
  // a clean probe carries neither field
  const clean = rig();
  const ok = await service(clean).get();
  assert.equal(ok.state, "ok");
  assert.equal(ok.state === "ok" && "problem" in ok, false);
  assert.equal(ok.state === "ok" && "extensions" in ok, false);
});
