// [lc35] T8 rows: the container pre-flight through fakepodman + injected seams. Every
// row FAILS on the pre-T8 code (the module does not exist). Each why token is produced
// by exactly its failing condition; the exec spy pins the read-only, --pull=never-free
// call set and the childEnv+HOME env shape.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { preflight, podmanRootless, cgroupControllersOk, resolveOnPath, type PreflightDeps } from "./containerpreflight.ts";
import { childEnv } from "./herdr/env.ts";
import type { ContainersConfig } from "./containersconfig.ts";

const fakePodmanSrc = fileURLToPath(new URL("./fakepodman.mjs", import.meta.url));

/** The real spawn-based exec the production wiring would use; records every call for the spy. */
const makeExec = () => {
  const calls: Array<{ bin: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  const exec = (bin: string, args: string[], env: NodeJS.ProcessEnv) =>
    new Promise<{ code: number; stdout: string }>((resolve) => {
      calls.push({ bin, args, env: { ...env } });
      let out = "";
      let done = false;
      const c = spawn(bin, args, { env, stdio: ["ignore", "pipe", "ignore"] });
      const timer = setTimeout(() => { if (!done) { done = true; c.kill("SIGKILL"); resolve({ code: -1, stdout: "" }); } }, 10_000);
      c.stdout.on("data", (d: Buffer) => { out += d; });
      c.on("error", () => { if (!done) { done = true; clearTimeout(timer); resolve({ code: -1, stdout: "" }); } });
      c.on("close", (code2) => { if (!done) { done = true; clearTimeout(timer); resolve({ code: code2 ?? -1, stdout: out }); } });
    });
  return { exec, calls };
};

const setup = (state: Record<string, unknown>) => {
  const root = mkdtempSync(join(tmpdir(), "hw-t8-pre-"));
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "cfg", "herdr-webui"), { recursive: true });
  copyFileSync(fakePodmanSrc, join(root, "bin", "podman"));
  chmodSync(join(root, "bin", "podman"), 0o755);
  writeFileSync(join(root, "cfg", "herdr-webui", "fakepodman-state.json"), JSON.stringify(state));
  writeFileSync(join(root, "net-proxy.sh"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(root, "node-bin"), "node\n", { mode: 0o755 });
  writeFileSync(join(root, "net-manager"), "mgr\n", { mode: 0o755 });
  const cfg = {
    enabled: true,
    podmanBin: join(root, "bin", "podman"),
    image: "hw-test-image:1",
    roots: ["/home/u/dev"],
    limits: { memory: "2g", cpus: 2, pids: 256 },
    maxSessions: 4,
    teamLimits: { memory: "8g", cpus: 4, pids: 4096 },
    maxTeamSessions: 1,
    credentials: { piAgentFrom: "/h/.pi/agent", piInstallDir: "/h/.pi/agent/install", nodeDir: "/h/n", bridgeDir: "/h/b", claudeTokenFile: "/h/t", keyDir: "/h/k" },
    signingAgentDir: "/h/s",
    allow: [],
  } as ContainersConfig;
  return { root, cfg };
};

const REAL_CGROUP_LINE = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui.service\n"; // [T8-fix M2] the verified real shape
const makeDeps = (o: {
  root: string;
  exec: PreflightDeps["exec"];
  cgroup?: string | undefined; // undefined = the fixture is unreachable -> why cgroup
  cgroupLine?: string; // a hostile/wrong /proc/self/cgroup line
  newuidmap?: boolean;
  net?: PreflightDeps["net"] | "absent"; // "absent" = deps.net is undefined (pre-T13)
  env?: NodeJS.ProcessEnv;
}) => {
  const calls: Array<[string, unknown]> = [];
  const deps: PreflightDeps = {
    exec: o.exec,
    readFile: async (p) => {
      calls.push(["readFile", p]);
      if (p === "/proc/self/cgroup") return o.cgroupLine ?? REAL_CGROUP_LINE;
      if (p === "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers") {
        if (o.cgroup === undefined) throw new Error("ENOENT");
        return o.cgroup;
      }
      throw new Error("ENOENT");
    },
    exists: async (b) => {
      calls.push(["exists", b]);
      // [T17-fix2 fix3 P1] the helpers now arrive PATH-RESOLVED (an absolute candidate),
      // never as the bare name; the flag still steers the uidmap cases
      if (b.endsWith("/newuidmap") || b === "newuidmap") return o.newuidmap ?? true;
      if (b.endsWith("/newgidmap") || b === "newgidmap") return o.newuidmap ?? true;
      return existsSync(b);
    },
    readable: async (b) => { calls.push(["readable", b]); return existsSync(b); },
    env: o.env ?? { HOME: "/home/u", XDG_CONFIG_HOME: join(o.root, "cfg"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LANG: "en_US.UTF-8", SECRET: "nope" }, // the fake runs via #!/usr/bin/env node
    net: o.net === "absent" ? undefined : (o.net ?? { proxyScript: join(o.root, "net-proxy.sh"), nodeBin: join(o.root, "node-bin"), manager: join(o.root, "net-manager") }),
  };
  return { deps, calls };
};

test("T17-fix2 BUG #2: the REAL podman info JSON shape (a stripped sample captured from this host) passes the rootless read", async () => {
  const sample = JSON.parse(readFileSync(fileURLToPath(new URL("./testdata/podman-info-sample.json", import.meta.url)), "utf8"));
  // [the sample is stripped: only host.security.rootless; store paths are NOT needed]
  assert.equal((sample.host.security as { rootless?: unknown }).rootless, true);
  // the pre-flight reads EXACTLY that path: the row fails on a fixture drift. All the
  // other gates are faked green, so a refusal can ONLY come from the rootless read.
  const f = setup({}); // the full cfg shape via the setup helper (no disk access: the exec is overridden)
  const r = await preflight(f.cfg, {
    exec: async (_bin: string, args: string[]) => ({ code: 0, stdout: args[0] === "info" ? JSON.stringify(sample) : "" }),
    readFile: async (p: string) => (p === "/proc/self/cgroup" ? "0::/user.slice/user-1000.slice/user@1000.service/x.slice/y.scope\n" : p.endsWith("/cgroup.controllers") ? "cpu memory pids\n" : (() => { throw new Error("ENOENT"); })()),
    exists: async () => true,
    readable: async () => true,
    env: {},
    net: { proxyScript: "/s", nodeBin: "/n" },
  } as never);
  assert.ok(r.ok, `the REAL shape passes the rootless gate (the old host.rootless read would refuse it); got: ${JSON.stringify(r)}`);
});

test("T17-fix2 fix3 P1: the REAL X_OK exists seam + the PATH-resolved uidmap helpers (a bare name was a cwd-relative always-false)", async () => {
  const { realExistsX, realReadable } = await import("./containerseams.ts");
  const root = mkdtempSync(join(tmpdir(), "hw-t8-p1-"));
  try {
    // the REAL seam over a temp dir: an executable answers true, a non-executable false
    writeFileSync(join(root, "run-me"), "x", { mode: 0o755 });
    writeFileSync(join(root, "noexec"), "x", { mode: 0o644 }); // present but NOT runnable: F_OK would pass it
    assert.equal(await realExistsX(join(root, "run-me")), true, "an executable file exists X_OK");
    assert.equal(await realExistsX(join(root, "noexec")), false, "a non-executable file is NOT executable");
    assert.equal(await realExistsX(join(root, "missing")), false, "a missing file");
    assert.equal(await realExistsX("newuidmap"), false, "a BARE name never reaches the FS (no cwd-relative guess)");
    // the pre-flight resolves the helpers on PATH: a bin dir with BOTH executable maps passes,
    // a dir whose maps are non-executable refuses why 'uidmap' (the REAL seam, not a fake)
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "newuidmap"), "x", { mode: 0o755 });
    writeFileSync(join(bin, "newgidmap"), "x", { mode: 0o755 });
    const { root: sroot, cfg } = setup({});
    const sample = JSON.stringify({ host: { security: { rootless: true } } });
    const green = {
      exec: async (_b: string, args: string[]) => ({ code: 0, stdout: args[0] === "info" ? sample : "" }),
      readFile: async (p: string) => (p === "/proc/self/cgroup" ? "0::/user.slice/user-1000.slice/user@1000.service/x.slice/y.scope\n" : p.endsWith("/cgroup.controllers") ? "cpu memory pids\n" : (() => { throw new Error("ENOENT"); })()),
      exists: realExistsX,
      readable: realReadable,
      env: { PATH: bin },
      net: { proxyScript: join(sroot, "net-proxy.sh"), nodeBin: join(sroot, "node-bin") },
    } as PreflightDeps;
    const okR = await preflight(cfg, green);
    assert.ok(okR.ok, `the PATH-resolved executable helpers pass the gate; got: ${JSON.stringify(okR)}`);
    chmodSync(join(bin, "newuidmap"), 0o644); // present but not executable -> X_OK refuses
    const badR = await preflight(cfg, { ...green, env: { PATH: bin } });
    assert.deepEqual(badR, { ok: false, why: "uidmap" }, "a non-executable newuidmap on PATH refuses why uidmap");
    const noneR = await preflight(cfg, { ...green, env: { PATH: join(root, "empty-bin") } });
    assert.deepEqual(noneR, { ok: false, why: "uidmap" }, "no helper on PATH refuses why uidmap");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});


test("T8 pre-flight: each why token is produced by exactly its failing condition; a passing set is ok", async () => {
  const cases: Array<{ name: string; state: Record<string, unknown>; why: string; tweak?: (o: { cgroup?: string; cgroupLine?: string; newuidmap?: boolean; net?: PreflightDeps["net"] | "absent" }) => void }> = [
    { name: "podman missing (info fails)", state: { infoFail: true }, why: "podman" },
    { name: "rootless false", state: { rootless: false }, why: "rootless" },
    { name: "no memory controller", state: {}, why: "cgroup", tweak: (o) => { o.cgroup = "cpu pids"; } },
    { name: "the controllers file unreachable", state: {}, why: "cgroup", tweak: (o) => { o.cgroup = undefined; } },
    { name: "a process NOT under a user@ manager (a bare session scope)", state: {}, why: "cgroup", tweak: (o) => { o.cgroupLine = "0::/user.slice/user-1000.slice/session-3.scope\n"; } },
    { name: "no 0:: line at all (cgroup v1)", state: {}, why: "cgroup", tweak: (o) => { o.cgroupLine = "1:name=systemd:/\n"; } },
    { name: "image missing", state: { imageMissing: true }, why: "image" },
    { name: "no newuidmap", state: {}, why: "uidmap", tweak: (o) => { o.newuidmap = false; } },
    { name: "the proxy script missing", state: {}, why: "net", tweak: (o) => { o.net = { proxyScript: "/nonexistent/proxy.sh", nodeBin: "/x" }; } },
    { name: "node missing", state: {}, why: "net", tweak: (o) => { o.net = { proxyScript: "/x", nodeBin: "/nonexistent/node" }; } },
    { name: "the manager missing", state: {}, why: "net", tweak: (o) => { o.net = { proxyScript: "/x", nodeBin: "/x", manager: "/nonexistent/mgr" }; } },
    { name: "no net layout at all (pre-T13: the option is unreachable)", state: {}, why: "net", tweak: (o) => { o.net = "absent"; } },
  ];
  for (const c of cases) {
    const { root, cfg } = setup(c.state);
    try {
      const { exec } = makeExec();
      const opts: { cgroup?: string; cgroupLine?: string; newuidmap?: boolean; net?: PreflightDeps["net"] | "absent" } = { cgroup: "cpuset cpu io memory pids", newuidmap: true };
      c.tweak?.(opts);
      const { deps } = makeDeps({ root, exec, cgroup: opts.cgroup, cgroupLine: opts.cgroupLine, newuidmap: opts.newuidmap, net: opts.net });
      const r = await preflight(cfg, deps);
      assert.deepEqual(r, { ok: false, why: c.why }, `${c.name} -> why ${c.why}`);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
  // the passing set
  const { root, cfg } = setup({});
  try {
    const { exec, calls } = makeExec();
    const { deps } = makeDeps({ root, exec, cgroup: "cpuset cpu io memory pids" });
    const r = await preflight(cfg, deps);
    assert.deepEqual(r, { ok: true });
    // the exec spy: read-only calls only, never --pull, exactly info + image exists
    assert.deepEqual(calls.map((x) => x.args[0]), ["info", "image"], "the call set");
    for (const call of calls) assert.ok(!call.args.some((a) => a.includes("--pull")), "never --pull");
    // the env: the childEnv allowlist plus nothing else
    const deps2env = childEnv({ HOME: "/home/u", XDG_CONFIG_HOME: join(root, "cfg"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LANG: "en_US.UTF-8", SECRET: "nope" });
    assert.deepEqual(calls[0].env, deps2env, "the env passed equals childEnv (no secrets ride along)");
    // a podmanHome override adds HOME
    const { exec: exec2, calls: calls2 } = makeExec();
    const { deps: deps2 } = makeDeps({ root, exec: exec2, cgroup: "cpu memory pids" });
    const r2 = await preflight({ ...cfg, podmanHome: "/var/lib/podman-1000" } as ContainersConfig, deps2);
    assert.deepEqual(r2, { ok: true });
    assert.equal(calls2[0].env.HOME, "/var/lib/podman-1000", "HOME=podmanHome when set");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("T8 fakepodman self-test: inspect answers the scripted init pid verbatim; an unscripted verb exits 1; the argv log records the calls", async () => {
  const { root } = setup({});
  const argvLog = join(root, "podman-argv.jsonl");
  writeFileSync(join(root, "cfg", "herdr-webui", "fakepodman-state.json"), JSON.stringify({
    argvLog,
    inspectJson: JSON.stringify({ pid: 4321, id: "abc123", labels: {}, mounts: [] }),
  }));
  try {
    const { exec } = makeExec();
    const env = { HOME: "/home/u", XDG_CONFIG_HOME: join(root, "cfg"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
    const podman = join(root, "bin", "podman");
    const insp = await exec(podman, ["inspect", "--format", "{{.State.Pid}}", "hw-sess-a"], env);
    assert.equal(insp.code, 0);
    assert.equal(JSON.parse(insp.stdout).pid, 4321, "the scripted init pid");
    const bad = await exec(podman, ["version"], env);
    assert.equal(bad.code, 1, "an unscripted verb exits 1");
    const lines = readFileSync(argvLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; envKeys: string[] });
    assert.deepEqual(lines[0].argv, ["inspect", "--format", "{{.State.Pid}}", "hw-sess-a"]);
    assert.ok(!lines.some((l) => l.envKeys.includes("SECRET")), "no secret rides the fake's env");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// --- [lc41] T6: the three exported helpers (the GUARD rows above stay untouched) ------

test("[lc41] podmanRootless: true only when info answers and host.security.rootless === true", async () => {
  const cfg = { podmanBin: "/usr/bin/podman" } as never as ContainersConfig;
  const deps = (info: unknown, code = 0): PreflightDeps => ({
    exec: async () => ({ code, stdout: JSON.stringify(info) }),
    readFile: async () => { throw new Error("ENOENT"); },
    exists: async () => true,
    readable: async () => true,
    env: {},
  });
  assert.equal(await podmanRootless(cfg, deps({ host: { security: { rootless: true } } })), true);
  assert.equal(await podmanRootless(cfg, deps({ host: { security: { rootless: false } } })), false, "not rootless");
  assert.equal(await podmanRootless(cfg, deps({})), false, "the shape absent");
  assert.equal(await podmanRootless(cfg, deps({}, 1)), false, "a failing exec");
  assert.equal(await podmanRootless(cfg, { ...deps({}), exec: async () => { throw new Error("spawn"); } }), false, "a throwing exec");
});

test("[lc41] cgroupControllersOk and resolveOnPath are exported and behave", async () => {
  assert.equal(typeof cgroupControllersOk, "function");
  assert.equal(typeof resolveOnPath, "function");
  // resolveOnPath: an absolute name is checked as-is; a bare name walks the ABSOLUTE PATH entries
  const mk = (paths: Record<string, boolean>): PreflightDeps => ({
    exec: async () => ({ code: 1, stdout: "" }),
    readFile: async () => { throw new Error("ENOENT"); },
    exists: async (p: string) => paths[p] === true,
    readable: async () => true,
    env: { PATH: "/usr/bin:rel:" },
  });
  assert.equal(await resolveOnPath("newuidmap", mk({ "/usr/bin/newuidmap": true })), "/usr/bin/newuidmap");
  assert.equal(await resolveOnPath("newuidmap", mk({})), undefined, "not found");
  assert.equal(await resolveOnPath("/opt/x/bin", mk({ "/opt/x/bin": true })), "/opt/x/bin", "absolute as-is");
});
