// [lc41] T2: the preflight block/warn rows. A virtual fs (fakeFs) answers the HOME tree
// (foreign-uid and loose dirs without touching the real host); a scripted runner
// answers the systemctl probe.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runPreflight } from "./preflight.ts";
import { fakeFs, fakeRunner } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";
import type { Ctx } from "./types.ts";

const UID = 1000;
type Pctx = Pick<Ctx, "env" | "fs" | "home" | "uid" | "repo" | "runner" | "bins">;

const ctxOf = (o: { home?: string; entries?: Record<string, FakeEntry>; env?: NodeJS.ProcessEnv; runner?: ReturnType<typeof fakeRunner> } = {}): Pctx => ({
  env: { PATH: "/usr/bin:/bin", HOME: "/home/u", ...(o.env ?? {}) },
  fs: fakeFs(o.entries ?? { "/home/u": { kind: "dir", mode: 0o755, uid: UID }, "/sys/fs/cgroup/cgroup.controllers": { kind: "file", mode: 0o444, uid: 0, content: "cpuset cpu io memory hugetlbfs pids rdma misc" } }, UID),
  home: o.home ?? "/home/u",
  uid: UID,
  repo: "/home/u/dev/herdr-webui",
  runner: (o.runner ?? fakeRunner((r) => (r.opts.argv.some((a) => a === "is-system-running") ? { stdout: "running\n" } : {}))).runner,
  bins: { systemctl: "/usr/bin/systemctl" },
});

const check = (checks: Awaited<ReturnType<typeof runPreflight>>, id: string) => checks.find((c: { id: string }) => c.id === id);

test("refuses euid 0", async () => {
  const checks = await runPreflight(ctxOf(), { platform: "linux", euid: 0 });
  const c = check(checks, "root")!;
  assert.equal(c.ok, false);
  assert.equal(c.level, "block");
  assert.ok(c.text.length > 0);
});

test("refuses SUDO_USER", async () => {
  for (const key of ["SUDO_USER", "SUDO_UID"]) {
    const checks = await runPreflight(ctxOf({ env: { [key]: "x" } }), { platform: "linux", euid: UID });
    const c = check(checks, "sudo")!;
    assert.equal(c.ok, false, key);
    assert.equal(c.level, "block");
  }
});

test("refuses darwin", async () => {
  const checks = await runPreflight(ctxOf(), { platform: "darwin", euid: UID });
  const c = check(checks, "platform")!;
  assert.equal(c.ok, false);
  assert.equal(c.level, "block");
  assert.ok(c.text.includes("Linux"));
});

test("refuses HOME that is /", async () => {
  const checks = await runPreflight(ctxOf({ home: "/" }), { platform: "linux", euid: UID });
  const c = check(checks, "home-dir")!;
  assert.equal(c.ok, false, "the root is never a HOME");
  assert.equal(c.level, "block");
});

test("refuses a group-writable HOME", async () => {
  const checks = await runPreflight(ctxOf({ entries: { "/home/u": { kind: "dir", mode: 0o770, uid: UID } } }), { platform: "linux", euid: UID });
  const c = check(checks, "home-dir")!;
  assert.equal(c.ok, false);
  assert.ok(checks.filter((x: { id: string }) => x.id === "home-dir").length === 1, "checked ONCE");
});

test("refuses HOME owned by another uid", async () => {
  const checks = await runPreflight(ctxOf({ entries: { "/home/u": { kind: "dir", mode: 0o755, uid: 424242 } } }), { platform: "linux", euid: UID });
  const c = check(checks, "home-dir")!;
  assert.equal(c.ok, false);
});

test("refuses a path with a space", async () => {
  const checks = await runPreflight(ctxOf({ home: "/home/has space" }), { platform: "linux", euid: UID });
  const c = check(checks, "home-path")!;
  assert.equal(c.ok, false);
  assert.ok(!c.text.includes("/home/has space"), "the text explains, it never echoes the path");
  // a repo with a space too
  const checks2 = await runPreflight({ ...ctxOf(), repo: "/home/u/has space" }, { platform: "linux", euid: UID });
  assert.equal(check(checks2, "home-path")!.ok, false);
});

test("refuses XDG_RUNTIME_DIR of another uid", async () => {
  const checks = await runPreflight(ctxOf({ env: { XDG_RUNTIME_DIR: "/run/user/424242" } }), { platform: "linux", euid: UID });
  const c = check(checks, "xdg")!;
  assert.equal(c.ok, false);
  assert.equal(c.level, "block");
  // the right one passes
  const ok = await runPreflight(ctxOf({ env: { XDG_RUNTIME_DIR: "/run/user/1000" } }), { platform: "linux", euid: UID });
  assert.equal(check(ok, "xdg")!.ok, true);
});

test("explains linger when the user manager is offline", async () => {
  const offline = fakeRunner((r) => (r.opts.argv.some((a) => a === "is-system-running") ? { stdout: "offline\n" } : {}));
  const checks = await runPreflight(ctxOf({ runner: offline }), { platform: "linux", euid: UID });
  const c = check(checks, "systemd")!;
  assert.equal(c.ok, false);
  assert.equal(c.level, "block");
  assert.ok(/linger|machinectl/.test(c.text), "the text explains the fix");
  // running passes
  const checks2 = await runPreflight(ctxOf(), { platform: "linux", euid: UID });
  assert.equal(check(checks2, "systemd")!.ok, true);
});

test("refuses HOME inside containers.roots", async () => {
  const entries: Record<string, FakeEntry> = {
    "/home/u": { kind: "dir", mode: 0o755, uid: UID },
    "/home/u/containers": { kind: "dir", mode: 0o755, uid: UID },
    "/home/u/containers/u": { kind: "dir", mode: 0o755, uid: UID },
    "/home/u/containers/u/.config/herdr-webui": { kind: "dir", mode: 0o700, uid: UID },
    "/home/u/containers/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ containers: { enabled: true, roots: ["/home/u/containers"] } }) },
  };
  const checks = await runPreflight(ctxOf({ home: "/home/u/containers/u", entries }), { platform: "linux", euid: UID });
  const c = check(checks, "roots")!;
  assert.equal(c.ok, false);
  assert.equal(c.level, "block");
  // the config path inside the roots refuses too (HOME itself healthy here)
  const entries2: Record<string, FakeEntry> = { ...entries, "/home/u/containers/config.json": { kind: "file", mode: 0o600, uid: UID, content: JSON.stringify({ containers: { enabled: true, roots: ["/home/u/containers"] } }) } };
  const checks2 = await runPreflight({ ...ctxOf({ entries: entries2 }), env: { HERDR_WEBUI_CONFIG: "/home/u/containers/config.json", PATH: "/usr/bin:/bin", HOME: "/home/u" } } as Pctx, { platform: "linux", euid: UID });
  assert.equal(check(checks2, "roots")!.ok, false, "the config path inside a root refuses");
});

test("warns without cgroup v2", async () => {
  const checks = await runPreflight(ctxOf({ entries: { "/home/u": { kind: "dir", mode: 0o755, uid: UID } } }), { platform: "linux", euid: UID });
  const c = check(checks, "cgroup")!;
  assert.equal(c.ok, false);
  assert.equal(c.level, "warn", "a warning, never a block");
  // with the controllers present: ok
  const ok = await runPreflight(ctxOf(), { platform: "linux", euid: UID });
  assert.equal(check(ok, "cgroup")!.ok, true);
});

test("HOME behind a symlink is resolved and checked once", async () => {
  const entries: Record<string, FakeEntry> = {
    "/link": { kind: "symlink", mode: 0o777, uid: UID, target: "/home/real" },
    "/home/real": { kind: "dir", mode: 0o755, uid: UID },
  };
  const checks = await runPreflight(ctxOf({ home: "/link", entries }), { platform: "linux", euid: UID });
  assert.equal(checks.filter((c: { id: string }) => c.id === "home-dir").length, 1, "ONE home-dir check");
  assert.equal(check(checks, "home-dir")!.ok, true, "the resolved target passes");
  // a loose target is caught through the link
  const loose: Record<string, FakeEntry> = { "/link": { kind: "symlink", mode: 0o777, uid: UID, target: "/home/real" }, "/home/real": { kind: "dir", mode: 0o777, uid: UID } };
  const checks2 = await runPreflight(ctxOf({ home: "/link", entries: loose }), { platform: "linux", euid: UID });
  assert.equal(check(checks2, "home-dir")!.ok, false, "the loose target refuses");
});

test("the healthy host passes every block", async () => {
  const checks = await runPreflight(ctxOf({ env: { XDG_RUNTIME_DIR: "/run/user/1000" } }), { platform: "linux", euid: UID });
  assert.deepEqual(checks.filter((c: { level: string; ok: boolean }) => c.level === "block" && !c.ok), [], "no blocks");
});

test("[secrev m3] a relative HERDR_WEBUI_CONFIG refuses: the config dir has ONE source", async () => {
  const checks = await runPreflight(ctxOf({ env: { HERDR_WEBUI_CONFIG: "relative/config.json" } }), { platform: "linux", euid: UID });
  const c = check(checks, "config-dir")!;
  assert.equal(c.ok, false, "refused");
  assert.equal(c.level, "block");
  assert.ok(/absolute/.test(c.text), "the text names the rule");
  assert.equal(checks.at(-1)!.id, "config-dir", "the refusal is the LAST check - nothing after it runs (no systemd, no roots, no cgroup)");
  assert.ok(!checks.some((c: { id: string }) => c.id === "systemd" || c.id === "roots" || c.id === "cgroup"), "the later probes never ran");
  // the SAME dir the cli writes into: HERDR_WEBUI_CONFIG's dirname is checked, not the default
  const entries: Record<string, FakeEntry> = {
    "/home/u": { kind: "dir", mode: 0o755, uid: UID },
    "/alt": { kind: "dir", mode: 0o700, uid: UID },
    "/alt/herdr-webui": { kind: "dir", mode: 0o700, uid: UID },
  };
  const checks2 = await runPreflight({ ...ctxOf({ entries }), env: { HERDR_WEBUI_CONFIG: "/alt/herdr-webui/config.json", PATH: "/usr/bin:/bin" } } as Pctx, { platform: "linux", euid: UID });
  const c2 = check(checks2, "config-dir")!;
  assert.equal(c2.ok, true, "the config-dir check runs against HERDR_WEBUI_CONFIG's dirname");
});
