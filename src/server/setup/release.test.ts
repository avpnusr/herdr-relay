// [lc109 T8] the fixed-copy release core: layout, deploy steps 1-6, failure paths,
// back, prune, path rules, release.json and `main.ts check`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  releaseLayout, releaseDeploy, releaseBack, pruneReleases, parseReleaseJson,
  readReleaseInfo, releaseMain, renderReleaseOutcome, RELEASE_KEEP, RELEASE_COMMIT_ENV,
} from "./release.ts";
import { fakeRunner } from "./testkit.ts";
import { realFs } from "./types.ts";
import type { Ctx, RunOpts, RunResult, SetupFs } from "./types.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const COMMIT_A = "a".repeat(40);
const LOCK_A = JSON.stringify({ name: "x", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.0" }, "node_modules/dep": { version: "1.0.0" } } }) + "\n";
const HIDDEN_A = JSON.stringify({ name: "x", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.0" }, "node_modules/dep": { version: "1.0.0" } } }) + "\n";
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const ID_A = "aaaaaaaaaaaa";
const ID_B = "bbbbbbbbbbbb";
const ID_C = "cccccccccccc";

interface Fixture {
  root: string;
  home: string;
  repo: string;
  configDir: string;
  ctx: Ctx;
  runner: ReturnType<typeof fakeRunner>;
  runs: ReturnType<typeof fakeRunner>["runs"];
  calls: string[];
  setRun: (fn: (argv: readonly string[], o: RunOpts) => Partial<RunResult> | undefined) => void;
}

const writeFile = (p: string, content: string, mode = 0o644): void => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, { mode });
  chmodSync(p, mode);
};
const mkdir = (p: string, mode = 0o755): void => { mkdirSync(p, { recursive: true, mode }); chmodSync(p, mode); };

function releaseFixture(o: {
  current?: string;
  previous?: string;
  releases?: Array<{ id: string; commit: string; builtAt?: string; source?: string }>;
  unit?: string;
  prevUnit?: string;
  repoDirty?: boolean;
} = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "hw-release-"));
  roots.push(root);
  chmodSync(root, 0o755);
  const home = join(root, "home");
  mkdir(home, 0o755);
  const repo = join(root, "checkout");
  mkdir(join(repo, ".git"), 0o755);
  mkdir(join(repo, "deploy"), 0o755);
  mkdir(join(repo, "src", "server"), 0o755);
  writeFile(join(repo, "package.json"), JSON.stringify({ name: "x", scripts: { build: "vite build" } }));
  writeFile(join(repo, "package-lock.json"), LOCK_A);
  writeFile(join(repo, "deploy", "install.sh"), "#!/usr/bin/env bash\nexit 0\n", 0o755);
  writeFile(join(repo, "src", "server", "main.ts"), "// checkout main\n");
  writeFile(join(repo, "web", "dirty.txt"), "dirty checkout file\n");
  mkdir(join(repo, "node_modules", "dep"), 0o755);
  writeFile(join(repo, "node_modules", "dep", "index.js"), "export default 1;\n");
  writeFile(join(repo, "node_modules", ".package-lock.json"), HIDDEN_A);
  const configDir = join(home, ".config", "herdr-webui");
  mkdir(configDir, 0o700);
  writeFile(join(configDir, "config.json"), JSON.stringify({ port: 8787, herdrBin: join(home, ".local", "bin", "herdr") }));
  const dataDir = join(home, ".local", "share", "herdr-webui");
  if (o.releases !== undefined) {
    const releasesDir = join(dataDir, "app", "releases");
    mkdir(join(dataDir, "app"), 0o700);
    mkdir(releasesDir, 0o700);
    for (const r of o.releases) {
      const dir = join(releasesDir, r.id);
      mkdir(dir, 0o700);
      const info = { v: 1, commit: r.commit, source: r.source ?? repo, builtAt: r.builtAt ?? "2026-12-26T10:00:00.000Z" };
      writeFile(join(dir, "release.json"), JSON.stringify(info) + "\n", 0o600);
      writeFile(join(dir, "dist", "web", "index.html"), "<html><script type=\"module\" src=\"./assets/index-a.js\"></script></html>");
      writeFile(join(dir, "dist", "web", "assets", "index-a.js"), "JS");
    }
    if (o.current !== undefined) symlinkSync(`releases/${o.current}`, join(dataDir, "app", "current"));
    if (o.previous !== undefined) symlinkSync(`releases/${o.previous}`, join(dataDir, "app", "previous"));
  }
  if (o.unit !== undefined || o.prevUnit !== undefined) {
    const unitDir = join(home, ".config", "systemd", "user");
    mkdir(unitDir, 0o700);
    if (o.unit !== undefined) writeFile(join(unitDir, "herdr-webui.service"), o.unit);
    if (o.prevUnit !== undefined) writeFile(join(unitDir, "herdr-webui.service.prev"), o.prevUnit);
  }
  const calls: string[] = [];
  let custom: ((argv: readonly string[], o: RunOpts) => Partial<RunResult> | undefined) | undefined;
  const fake = fakeRunner(async (r) => {
    const argv = [...r.opts.argv];
    calls.push(argv.join(" "));
    if (custom !== undefined) {
      const hit = custom(argv, r.opts);
      if (hit !== undefined) return hit;
    }
    const base = argv[0] ?? "";
    if (base.endsWith("/git") || base === "git") {
      if (argv.includes("rev-parse")) {
        const ref = argv[argv.length - 1] ?? "";
        const sha = ref.startsWith("HEAD") ? COMMIT_A : ref.startsWith(COMMIT_A) ? COMMIT_A : ref.startsWith(COMMIT_B) ? COMMIT_B : ref.startsWith(COMMIT_C) ? COMMIT_C : ref.match(/^[0-9a-f]{40}$/)?.[0];
        if (sha !== undefined && /^[0-9a-f]{40}$/.test(sha)) return { code: 0, stdout: `${sha}\n` };
        return { code: 128, stdout: "", stderr: "unknown revision" };
      }
      if (argv.includes("archive")) {
        return { code: 0, stdout: "" };
      }
    }
    if (base.endsWith("/tar") || base === "tar") {
      const iC = argv.indexOf("-C");
      const temp = argv[iC + 1]!;
      // what `git archive <commit>` carried (committed files only; no dirty checkout file)
      writeFile(join(temp, "package-lock.json"), LOCK_A);
      writeFile(join(temp, "src", "server", "main.ts"), "// release main\n");
      writeFile(join(temp, "deploy", "install.sh"), "#!/usr/bin/env bash\nexit 0\n", 0o755);
      return { code: 0, stdout: "" };
    }
    if (base.endsWith("/npm") || base === "npm") {
      if (argv.includes("run") && argv.includes("build")) {
        const cwd = r.opts.cwd!;
        assert.match(r.opts.env?.[RELEASE_COMMIT_ENV] ?? "", /^[0-9a-f]{40}$/);
        writeFile(join(cwd, "dist", "web", "index.html"), "<html><script type=\"module\" src=\"./assets/index-new.js\"></script></html>");
        writeFile(join(cwd, "dist", "web", "assets", "index-new.js"), "NEW");
        return { code: 0, stdout: "built\n" };
      }
      if (argv.includes("prune")) return { code: 0, stdout: "" };
    }
    if (base.endsWith("/node") || base === "node" || argv[1]?.endsWith("main.ts")) {
      if (argv.includes("check")) return { code: 0, stdout: "check ok\n" };
    }
    if (argv.includes("systemctl") || base.endsWith("/systemctl") || argv[1] === "--user") {
      if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
      if (argv.includes("show")) return { code: 0, stdout: "ControlGroup=/x.scope\n" };
      return { code: 0, stdout: "" };
    }
    if (base.endsWith("/bash") || base === "bash") return { code: 0, stdout: "" };
    return { code: 0, stdout: "" };
  });
  const baseFs = realFs();
  const fs = { ...baseFs, readFile: async (p: string): Promise<string> => (p === "/sys/fs/cgroup/x.scope/cgroup.procs" ? "" : baseFs.readFile(p)) };
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: process.getuid?.() ?? 1000,
    env: { PATH: "/usr/bin:/bin", HOME: home, XDG_RUNTIME_DIR: `/run/user/${process.getuid?.() ?? 1000}` },
    fs,
    runner: fake.runner,
    prompt: { interactive: false, ask: async () => undefined },
    bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/bin/bash", git: "/usr/bin/git", tar: "/usr/bin/tar", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl" },
    now: () => Date.parse("2026-12-26T12:00:00.000Z"),
    fetch: (async () => { throw new Error("fetch not expected"); }) as typeof fetch,
    io: { out: () => {}, err: () => {}, isTty: false },
    flags: { command: "install", yes: false, features: undefined, noFeatures: false, acceptRisk: [], dryRun: false, noStart: false, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
    answers: {},
    consent: new Set(),
    state: {},
    lockHeld: true,
    dryRun: false,
  };
  return {
    root, home, repo, configDir, ctx, runner: fake, runs: fake.runs, calls,
    setRun: (fn) => { custom = fn; },
  };
}

const okVerify = (calls: string[] = [], failDirs: string[] = []) => async (ctx: Ctx): Promise<Array<{ id: string; ok: boolean; level: "block" | "warn"; text: string }>> => {
  calls.push(ctx.repo);
  if (failDirs.some((d) => ctx.repo === d)) return [{ id: "verify.served", ok: false, level: "block", text: "not active" }];
  return [{ id: "verify.ok", ok: true, level: "block", text: "ok" }];
};

test("layout + release.json strict parser + deploy success switches previous then current and verifies the release", async () => {
  const fx = releaseFixture({
    current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A, builtAt: "2026-12-26T10:00:00.000Z" }],
  });
  const layout = releaseLayout(fx.ctx);
  assert.equal(layout.appDir, join(fx.home, ".local", "share", "herdr-webui", "app"));
  assert.equal(layout.releasesDir, join(layout.appDir, "releases"));
  assert.equal(layout.currentLink, join(layout.appDir, "current"));
  assert.equal(layout.previousLink, join(layout.appDir, "previous"));
  // strict release.json: unknown field, wrong v, bad commit, non-ISO time all refused
  assert.equal(parseReleaseJson('{"v":1,"commit":"' + COMMIT_A + '","source":"/src","builtAt":"2026-12-26T10:00:00.000Z","x":1}').ok, false);
  assert.equal(parseReleaseJson('{"v":2,"commit":"' + COMMIT_A + '","source":"/src","builtAt":"2026-12-26T10:00:00.000Z"}').ok, false);
  assert.equal(parseReleaseJson('{"v":1,"commit":"abc","source":"/src","builtAt":"2026-12-26T10:00:00.000Z"}').ok, false);
  assert.equal(parseReleaseJson('{"v":1,"commit":"' + COMMIT_A + '","source":"/src","builtAt":"yesterday"}').ok, false);
  assert.equal(parseReleaseJson('{"v":1,"commit":"' + COMMIT_A + '","source":"relative","builtAt":"2026-12-26T10:00:00.000Z"}').ok, false);

  const verifyCalls: string[] = [];
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify(verifyCalls) });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_B}`);
  assert.equal(readlinkSync(layout.previousLink), `releases/${ID_A}`);
  const info = await readReleaseInfo(realFs(), join(layout.releasesDir, ID_B));
  assert.deepEqual(info, { v: 1, commit: COMMIT_B, source: fx.repo, builtAt: "2026-12-26T12:00:00.000Z" });
  assert.equal(lstatSync(join(layout.releasesDir, ID_B)).mode & 0o777, 0o700);
  assert.equal(lstatSync(join(layout.releasesDir, ID_B, "release.json")).mode & 0o777, 0o600);
  assert.deepEqual(verifyCalls, [join(layout.releasesDir, ID_B)]);
  assert.ok(fx.calls.some((c) => c.includes("git") && c.includes("archive")), "step 1 used git archive");
  assert.ok(fx.calls.some((c) => c.includes("run build")), "step 3 built inside the copy");
  const buildRun = fx.runs.find((r) => r.opts.argv.includes("build"));
  assert.equal(buildRun?.opts.env?.[RELEASE_COMMIT_ENV], COMMIT_B, "the build env carries the resolved 40-hex commit");
  assert.ok(fx.calls.some((c) => c.includes("prune") && c.includes("--offline")), "step 3 pruned offline");
  assert.ok(fx.calls.some((c) => c.includes("main.ts") && c.includes("check")), "step 4 ran main.ts check from the copy");
  assert.ok(fx.calls.some((c) => c.includes("install.sh")), "step 6 ran install.sh");
  assert.ok(fx.calls.some((c) => c.includes("restart") && c.includes("herdr-webui")), "step 6 restarted the service");
});

test("--no-restart switches links, skips install.sh and restart, and says restart pending", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout = releaseLayout(fx.ctx);
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_A, noRestart: true, verifyService: okVerify() });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.match(out.done.join("\n"), /restart pending/i);
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`);
  assert.ok(!fx.calls.some((c) => c.includes("install.sh")), "install.sh not run with --no-restart");
  assert.ok(!fx.calls.some((c) => c.includes("restart")), "no restart with --no-restart");
});

test("dirty checkout files never enter the release; different package-lock stops with 'run npm ci first'", async () => {
  // real local git repo (no network): committed tree is clean, an untracked dirty file exists
  const fx = releaseFixture();
  const git = spawnSync("git", ["init", "-q"], { cwd: fx.repo, encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"], { cwd: fx.repo });
  spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "c1"], { cwd: fx.repo });
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: fx.repo, encoding: "utf8" }).stdout.trim();
  writeFile(join(fx.repo, "web", "dirty-untracked.txt"), "UNCOMMITTED\n");
  // run real git archive + tar extraction, fake everything else
  fx.setRun((argv, o) => {
    if (argv[0] === "/usr/bin/git") {
      const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8" });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    }
    if (argv[0] === "/usr/bin/tar") {
      const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8" });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    }
    if (argv.includes("rev-parse")) return { code: 0, stdout: `${head}\n` };
    if (argv[0] === "/usr/bin/npm" && argv.includes("build")) {
      writeFile(join(o.cwd!, "dist", "web", "index.html"), "<html><script type=\"module\" src=\"./assets/index-a.js\"></script></html>");
      writeFile(join(o.cwd!, "dist", "web", "assets", "index-a.js"), "JS");
      return { code: 0, stdout: "" };
    }
    if (argv[0] === fx.ctx.bins.node && argv.includes("check")) return { code: 0, stdout: "check ok\n" };
    return { code: 0, stdout: "" };
  });
  const out = await releaseDeploy(fx.ctx, { commit: head, noRestart: true });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  const id = head.slice(0, 12);
  assert.equal(existsSync(join(releaseLayout(fx.ctx).releasesDir, id, "web", "dirty-untracked.txt")), false, "dirty checkout file is not in the release");
  assert.equal(existsSync(join(releaseLayout(fx.ctx).releasesDir, id, "web", "dirty.txt")), true, "committed file is in the release");

  // different lock file in checkout: stop before build
  const fx2 = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  writeFile(join(fx2.repo, "package-lock.json"), "LOCK-OTHER\n");
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out2.code, 1);
  assert.match(out2.failed.join("\n"), /run npm ci first/);
  assert.equal(readlinkSync(releaseLayout(fx2.ctx).currentLink), `releases/${ID_A}`, "old current untouched");
  assert.ok(!fx2.calls.some((c) => c.includes("run build")), "build never ran");
  for (const e of readdirSync(releaseLayout(fx2.ctx).releasesDir)) assert.ok(!e.startsWith(".tmp-"), "temp folder removed");
});

test("failures at steps 1-4 remove the temp folder and leave the old service alone", async () => {
  const cases: Array<{ name: string; fail: (argv: readonly string[]) => boolean; match: RegExp }> = [
    { name: "rev-parse", fail: (a) => a.includes("rev-parse"), match: /commit|rev-parse/ },
    { name: "archive", fail: (a) => a.includes("archive"), match: /archive/ },
    { name: "build", fail: (a) => a.includes("run") && a.includes("build"), match: /build failed/ },
    { name: "check", fail: (a) => a.some((x) => x.includes("main.ts")) && a.includes("check"), match: /check failed/ },
  ];
  for (const c of cases) {
    const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
    fx.setRun((argv) => (c.fail(argv) ? { code: 1, stdout: "", stderr: `${c.name} boom` } : undefined));
    const verifyCalls: string[] = [];
    const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify(verifyCalls) });
    assert.equal(out.code, 1, c.name);
    assert.match(out.failed.join("\n"), c.match, c.name);
    assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_A}`, `${c.name}: current untouched`);
    assert.ok(!fx.calls.some((a) => a.includes("restart")), `${c.name}: old service never restarted`);
    assert.deepEqual(verifyCalls, [], `${c.name}: no verification ran`);
    for (const e of readdirSync(releaseLayout(fx.ctx).releasesDir)) assert.ok(!e.startsWith(".tmp-"), `${c.name}: temp removed`);
  }
});

test("step 6 failure switches back, resets failed, restarts and verifies the old release, exit 3", async () => {
  const fx = releaseFixture({
    current: ID_A,
    previous: undefined,
    releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_C, commit: COMMIT_C, builtAt: "2026-12-26T11:00:00.000Z" }],
  });
  // make install.sh/release previous C? previous absent; deploy B -> previous A
  fx.setRun((argv) => (argv.some((x) => x.includes("main.ts")) && argv.includes("check") ? { code: 1, stdout: "", stderr: "check failed: bad module" } : undefined));
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify([]) });
  assert.equal(out.code, 1, "check failure is before step 6 -> exit 1");
  // now verify failure after restart
  const fx2 = releaseFixture({ current: ID_A, previous: ID_C, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_C, commit: COMMIT_C }, { id: ID_B, commit: COMMIT_B } ] });
  // hmm previous C and current A; deploy B sets previous A; failure should restore previous C
  // remove preexisting B release so deploy builds fresh? use different commit D id
  const COMMIT_D = "d".repeat(40);
  rmSync(join(releaseLayout(fx2.ctx).releasesDir, ID_B), { recursive: true, force: true });
  const verifyDirs: string[] = [];
  const verify = await (async () => {
    const fn = async (ctx: Ctx) => {
      verifyDirs.push(ctx.repo);
      const target = join(releaseLayout(fx2.ctx).releasesDir, COMMIT_D.slice(0, 12));
      if (ctx.repo === target) return [{ id: "verify.ok", ok: false as const, level: "block" as const, text: "new build not served" }];
      return [{ id: "verify.ok", ok: true as const, level: "block" as const, text: "old ok" }];
    };
    return fn;
  })();
  fx2.setRun((argv) => {
    if (argv[0] === "/usr/bin/git" && argv.includes("rev-parse")) return { code: 0, stdout: `${COMMIT_D}\n` };
    if (argv.some((x) => x.includes("main.ts")) && argv.includes("check")) return { code: 0, stdout: "check ok\n" };
    return undefined;
  });
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_D, verifyService: verify });
  assert.equal(out2.code, 3, renderReleaseOutcome(out2));
  assert.match(out2.failed.join("\n"), /new build not served/);
  assert.equal(readlinkSync(releaseLayout(fx2.ctx).currentLink), `releases/${ID_A}`);
  assert.equal(readlinkSync(releaseLayout(fx2.ctx).previousLink), `releases/${ID_C}`);
  assert.ok(fx2.calls.some((c) => c.includes("reset-failed")), "reset-failed ran");
  assert.ok(fx2.calls.filter((c) => c.includes("restart")).length >= 2, "restart attempted for new and rollback");
  assert.deepEqual(verifyDirs, [join(releaseLayout(fx2.ctx).releasesDir, COMMIT_D.slice(0, 12)), join(releaseLayout(fx2.ctx).releasesDir, ID_A)]);
});

test("killed between the links leaves the old current in place and touches no restart", async () => {
  const fx = releaseFixture({ current: ID_A, previous: ID_C, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_C, commit: COMMIT_C }] });
  const layout = releaseLayout(fx.ctx);
  const baseFs = fx.ctx.fs;
  const flaky: SetupFs = {
    ...baseFs,
    rename: async (a, b) => {
      if (b === layout.currentLink) throw new Error("simulated kill before current link");
      await baseFs.rename(a, b);
    },
  };
  fx.ctx.fs = flaky;
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "old current still points at A");
  assert.equal(readlinkSync(layout.previousLink), `releases/${ID_C}`, "previous restored after failed current rename");
  assert.ok(!fx.calls.some((c) => c.includes("restart")), "no restart");
});

test("first deploy: no previous; a step 6 failure removes current, restores the .prev unit and restarts the checkout", async () => {
  const fx = releaseFixture({
    unit: "OLD-UNIT-CHECKOUT\n",
    prevUnit: undefined,
    releases: [{ id: ID_A, commit: COMMIT_A }],
  });
  const layout = releaseLayout(fx.ctx);
  // remove the pre-created release/current so this is a first deploy
  rmSync(join(layout.appDir), { recursive: true, force: true });
  // a first deploy with no old unit is allowed; simulate install.sh saving .prev
  const unitPath = join(fx.home, ".config", "systemd", "user", "herdr-webui.service");
  fx.setRun((argv) => {
    if (argv[0] === "/bin/bash" && argv.some((a) => a.endsWith("install.sh"))) {
      writeFile(`${unitPath}.prev`, "OLD-UNIT-CHECKOUT\n");
      writeFile(unitPath, "NEW-UNIT-CURRENT\n");
      return { code: 0, stdout: "" };
    }
    if (argv.includes("restart") && argv.includes("herdr-webui")) {
      const n = fx.calls.filter((c) => c.includes("restart")).length;
      if (n === 1) return { code: 1, stdout: "", stderr: "start failed" };
      return { code: 0, stdout: "" };
    }
    return undefined;
  });
  const verifyDirs: string[] = [];
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify(verifyDirs) });
  assert.equal(out.code, 3, renderReleaseOutcome(out));
  assert.equal(existsSync(layout.currentLink), false, "current removed on first-deploy failure");
  assert.equal(existsSync(layout.previousLink), false, "no previous on a first deploy");
  assert.equal(readFileSync(unitPath, "utf8"), "OLD-UNIT-CHECKOUT\n", ".prev unit restored");
  assert.deepEqual(verifyDirs, [fx.repo], "verified against the checkout");
  assert.ok(fx.calls.some((c) => c.includes("daemon-reload")), "daemon-reload ran");
});

test("rollback failure stops and prints the two manual commands, no loop", async () => {
  const fx = releaseFixture({ current: ID_A, previous: ID_C, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_C, commit: COMMIT_C }] });
  fx.setRun((argv) => {
    if (argv.includes("restart")) return { code: 1, stdout: "", stderr: "restart failed" };
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 3);
  assert.ok(out.manual.includes("systemctl --user reset-failed herdr-webui"), "manual reset-failed");
  assert.ok(out.manual.includes("systemctl --user restart herdr-webui"), "manual restart");
  const restarts = fx.calls.filter((c) => c.includes("restart"));
  assert.equal(restarts.length, 2, "one new restart + one rollback restart; no loop");
});

test("back swaps the two links, restarts and verifies; refuses without previous or equal links; rolls back on failure", async () => {
  const fx = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  const layout = releaseLayout(fx.ctx);
  const dirs: string[] = [];
  const out = await releaseBack(fx.ctx, { verifyService: okVerify(dirs) });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`);
  assert.equal(readlinkSync(layout.previousLink), `releases/${ID_B}`);
  assert.deepEqual(dirs, [join(layout.releasesDir, ID_A)]);

  // refused: no previous
  const fxNo = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const r1 = await releaseBack(fxNo.ctx, { verifyService: okVerify() });
  assert.equal(r1.code, 1);
  assert.match(r1.failed.join("\n"), /no previous release/i);
  // refused: both equal
  const fxEq = releaseFixture({ current: ID_A, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const r2 = await releaseBack(fxEq.ctx, { verifyService: okVerify() });
  assert.equal(r2.code, 1);
  assert.match(r2.failed.join("\n"), /same|equal/i);
  // failure: rollback swaps back to B/A, exit 3
  const fxFail = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  const lf = releaseLayout(fxFail.ctx);
  const verify = async (c: Ctx) => [{ id: "verify", ok: c.repo !== join(lf.releasesDir, ID_A), level: "block" as const, text: "back target failed" }];
  const r3 = await releaseBack(fxFail.ctx, { verifyService: verify });
  assert.equal(r3.code, 3, renderReleaseOutcome(r3));
  assert.equal(readlinkSync(lf.currentLink), `releases/${ID_B}`);
  assert.equal(readlinkSync(lf.previousLink), `releases/${ID_A}`);
  assert.ok(fxFail.calls.some((c) => c.includes("reset-failed")));
});

test("prune keeps 3 releases and never removes current, previous or a release a running process uses", async () => {
  const rels = [1, 2, 3, 4, 5, 6].map((n) => ({
    id: `${n}`.repeat(12),
    commit: `${n}`.repeat(40),
    builtAt: `2026-12-2${n}T10:00:00.000Z`,
  }));
  const fx = releaseFixture({ current: rels[5]!.id, previous: rels[0]!.id, releases: rels });
  const layout = releaseLayout(fx.ctx);
  const removed = await pruneReleases(fx.ctx, {
    inUse: async (dir) => dir === join(layout.releasesDir, rels[1]!.id),
  });
  const left = readdirSync(layout.releasesDir).filter((e) => !e.startsWith(".tmp-")).sort();
  // newest 3 are 6,5,4; protected: current 6, previous 1, in-use 2 -> 4 kept? oldest non-protected is 3
  assert.deepEqual(left, [rels[0]!.id, rels[1]!.id, rels[3]!.id, rels[4]!.id, rels[5]!.id].sort());
  assert.deepEqual(removed.removed.sort(), [rels[2]!.id]);
  assert.equal(RELEASE_KEEP, 3);
  assert.ok(!left.includes(rels[2]!.id), "oldest unprotected release removed");
});

test("path and permission rules refuse wrong modes, group/world-writable parents and planted symlinks", async () => {
  // app folder 0755 is refused
  const fx1 = releaseFixture({ current: ID_A, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  chmodSync(releaseLayout(fx1.ctx).appDir, 0o755);
  const r1 = await releaseDeploy(fx1.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(r1.code, 1);
  assert.match(r1.failed.join("\n"), /0700|permission|mode/i);

  // group-writable data dir parent is refused
  const fx2 = releaseFixture({ current: ID_A, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  chmodSync(fx2.ctx.dataDir, 0o770);
  const r2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(r2.code, 1);
  assert.match(r2.failed.join("\n"), /writable|0700|mode/i);

  // planted symlink in releases is refused
  const fx3 = releaseFixture({ current: ID_A, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  symlinkSync("/etc", join(releaseLayout(fx3.ctx).releasesDir, "planted"));
  const r3 = await releaseDeploy(fx3.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(r3.code, 1);
  assert.match(r3.failed.join("\n"), /symlink|not a real directory/i);

  // current symlink pointing outside releases is refused
  const fx4 = releaseFixture({ current: ID_A, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const app = releaseLayout(fx4.ctx).appDir;
  rmSync(join(app, "current"));
  symlinkSync("/etc", join(app, "current"));
  const r4 = await releaseDeploy(fx4.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(r4.code, 1);
  assert.match(r4.failed.join("\n"), /current|target|outside|release/i);
});

test("prune never deletes a release a real running process names in its command line", async () => {
  const rels = [1, 2, 3, 4, 5].map((n) => ({ id: `${n}`.repeat(12), commit: `${n}`.repeat(40), builtAt: `2026-12-2${n}T10:00:00.000Z` }));
  const fx = releaseFixture({ current: rels[4]!.id, releases: rels });
  const layout = releaseLayout(fx.ctx);
  const held = join(layout.releasesDir, rels[0]!.id, "src", "server", "main.js");
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{}, 30000)", held], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 120));
    const res = await pruneReleases(fx.ctx);
    assert.ok(readdirSync(layout.releasesDir).includes(rels[0]!.id), "release named by a running process kept");
    assert.deepEqual(res.removed, [rels[1]!.id], "oldest unprotected release removed");
  } finally {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
});

test("releaseMain: usage error 2, missing lock refused 1, help 0", async () => {
  const fx = releaseFixture();
  const errs: string[] = [];
  const io = { out: () => {}, err: (s: string) => void errs.push(s), isTty: false };
  const base = { home: fx.home, repo: fx.repo, env: { HOME: fx.home, PATH: "/usr/bin:/bin" }, io, fs: realFs(), lockHeld: true, bins: fx.ctx.bins, runner: fx.runner.runner, fetch: fx.ctx.fetch, now: fx.ctx.now };
  assert.equal(await releaseMain(["nonsense"], base), 2);
  assert.equal(await releaseMain(["--help"], base), 0);
  assert.equal(await releaseMain(["deploy"], { ...base, lockHeld: false }), 1);
  assert.match(errs.join("\n"), /lock is not held/);
});

test("main.ts check loads modules/config/token/dist/web, listens on nothing and writes nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "hw-check-"));
  roots.push(root);
  const home = join(root, "home");
  mkdir(home, 0o755);
  const configDir = join(home, ".config", "herdr-webui");
  mkdir(configDir, 0o700);
  const env = { ...process.env, HOME: home, HERDR_WEBUI_CONFIG: join(configDir, "config.json") };
  // a copy with its own dist/web: a fresh clone (and the gate) has none
  const app = join(root, "app");
  cpSync(join(REPO, "src"), join(app, "src"), { recursive: true });
  cpSync(join(REPO, "package.json"), join(app, "package.json"));
  symlinkSync(join(REPO, "node_modules"), join(app, "node_modules"));
  mkdirSync(join(app, "dist", "web", "assets"), { recursive: true });
  writeFileSync(join(app, "dist", "web", "index.html"), '<script src="/assets/a.js"></script>');
  writeFileSync(join(app, "dist", "web", "assets", "a.js"), "");
  const run = (): { code: number | null; out: string; err: string } => {
    const r = spawnSync(process.execPath, [join(app, "src", "server", "main.ts"), "check"], { env, cwd: app, encoding: "utf8", timeout: 30_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  // fresh host: missing config and token are allowed
  const ok = run();
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /check ok/);
  assert.deepEqual(readdirSync(configDir), [], "check wrote nothing");
  // invalid config fails with its reason
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ bogusKey: 1 }));
  const badCfg = run();
  assert.equal(badCfg.code, 1);
  assert.match(badCfg.err, /bogusKey/);
  assert.doesNotMatch(badCfg.out, /listening/);
  // invalid token file fails
  writeFileSync(join(configDir, "config.json"), "{}");
  writeFileSync(join(configDir, "token.hash"), "{}", { mode: 0o600 });
  const badTok = run();
  assert.equal(badTok.code, 1);
  assert.match(badTok.err, /token|hash|check failed/i);
  // a build whose asset is missing fails
  rmSync(join(configDir, "token.hash"));
  rmSync(join(app, "dist", "web", "assets", "a.js"));
  const noAsset = run();
  assert.equal(noAsset.code, 1);
  assert.match(noAsset.err, /assets\/a\.js is missing/);
});

test("a failing npm prune warns and keeps the dev packages (deploy still succeeds)", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  fx.setRun((argv) => (argv.includes("prune") ? { code: 1, stdout: "", stderr: "prune offline failed" } : undefined));
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, noRestart: true });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.match(out.warnings.join("\n"), /pruning dev packages failed/i);
});

test("releaseMain deploy --no-restart runs the whole core through the CLI seam", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const out: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void out.push(`ERR:${s}`), isTty: false };
  const code = await releaseMain(["deploy", COMMIT_B, "--no-restart"], {
    home: fx.home, repo: fx.repo, uid: fx.ctx.uid,
    env: { HOME: fx.home, PATH: "/usr/bin:/bin", HERDR_WEBUI_CONFIG: join(fx.configDir, "config.json") },
    io, fs: realFs(), runner: fx.runner.runner, bins: fx.ctx.bins, now: fx.ctx.now, fetch: fx.ctx.fetch,
    verifyService: okVerify(), lockHeld: true,
  });
  assert.equal(code, 0, out.join("\n"));
  assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_B}`);
  assert.match(out.join("\n"), /restart pending/i);
});

test("[lc109 wire] no .git (tarball): copies the tree without .git/node_modules/dist, id t<n>, commit null, no commit env", async () => {
  const fx = releaseFixture();
  rmSync(join(fx.repo, ".git"), { recursive: true, force: true });
  const buildEnvs: Array<Record<string, string> | undefined> = [];
  fx.setRun((argv, o) => {
    if (argv[0] === fx.ctx.bins.npm && argv.includes("run") && argv.includes("build")) {
      buildEnvs.push(o.env);
      writeFile(join(o.cwd!, "dist", "web", "index.html"), "<html><script type=\"module\" src=\"./assets/index-a.js\"></script></html>");
      writeFile(join(o.cwd!, "dist", "web", "assets", "index-a.js"), "JS");
      return { code: 0, stdout: "built\n" };
    }
    if (argv[0] === fx.ctx.bins.node && argv.includes("check")) return { code: 0, stdout: "check ok\n" };
    if (argv[0] === fx.ctx.bins.npm && argv.includes("prune")) return { code: 0, stdout: "" };
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { noRestart: true });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  const layout = releaseLayout(fx.ctx);
  const entries = readdirSync(layout.releasesDir);
  assert.equal(entries.length, 1);
  assert.match(entries[0]!, /^t\d{8}T\d{6}Z$/, "tarball release id t<UTC time>");
  const dir = join(layout.releasesDir, entries[0]!);
  const info = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"));
  assert.equal(info.commit, null, "no commit for a tarball");
  assert.equal(info.source, fx.repo);
  assert.equal(existsSync(join(dir, ".git")), false, ".git is not copied");
  assert.equal(existsSync(join(dir, "dist", "web", "index.html")), true, "the build output is in the release");
  assert.equal(existsSync(join(dir, "node_modules", "dep", "index.js")), true, "node_modules copied for the build");
  assert.deepEqual(buildEnvs, [undefined], "the build passes no HERDR_BUILD_COMMIT for a tarball");
  assert.equal(lstatSync(dir).mode & 0o777, 0o700, "the release dir stays private");
});

test("[b4-r e2e fault 3] releaseDeploy clears group/other write bits over the whole release before the rename", async () => {
  const fx = releaseFixture();
  rmSync(join(fx.repo, ".git"), { recursive: true, force: true });
  mkdir(join(fx.repo, "team-setup"), 0o775);
  mkdir(join(fx.repo, "team-setup", "personas"), 0o775);
  writeFile(join(fx.repo, "team-setup", "personas", "backend-developer.md"), "persona\n", 0o664);
  fx.setRun((argv, o) => {
    if (argv[0] === fx.ctx.bins.npm && argv.includes("run") && argv.includes("build")) {
      writeFile(join(o.cwd!, "dist", "web", "index.html"), "<html></html>");
      writeFile(join(o.cwd!, "dist", "web", "assets", "index-a.js"), "JS");
      return { code: 0, stdout: "built\n" };
    }
    if (argv[0] === fx.ctx.bins.node && argv.includes("check")) return { code: 0, stdout: "check ok\n" };
    if (argv[0] === fx.ctx.bins.npm && argv.includes("prune")) return { code: 0, stdout: "" };
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { noRestart: true });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  const layout = releaseLayout(fx.ctx);
  const dir = join(layout.releasesDir, readdirSync(layout.releasesDir)[0]!);
  for (const rel of ["team-setup", "team-setup/personas", "team-setup/personas/backend-developer.md", "dist/web", "dist/web/index.html"]) {
    const st = lstatSync(join(dir, rel));
    assert.equal(st.mode & 0o022, 0, `${rel} has no group/other write bits (mode ${(st.mode & 0o777).toString(8)})`);
  }
  assert.equal(lstatSync(join(dir, "team-setup")).mode & 0o777, 0o755);
  assert.equal(lstatSync(join(dir, "team-setup", "personas", "backend-developer.md")).mode & 0o777, 0o644);
});

// --- round 2 review fixes ---------------------------------------------------------------

test("[r2 #1] stale temp dirs, .tmp-*.tar files and .link-* symlinks are cleaned before deploy and back", async () => {
  for (const mode of ["deploy", "back"] as const) {
    const fx = mode === "deploy"
      ? releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] })
      : releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
    const layout = releaseLayout(fx.ctx);
    mkdir(join(layout.releasesDir, ".tmp-stale-dir"), 0o700);
    writeFile(join(layout.releasesDir, ".tmp-stale-dir", "leftover"), "x");
    writeFile(join(layout.releasesDir, ".tmp-stale.tar"), "tar");
    const outside = join(fx.root, "outside-sentinel");
    writeFile(outside, "keep me");
    symlinkSync(outside, join(layout.appDir, ".link-stale"));
    const out = mode === "deploy"
      ? await releaseDeploy(fx.ctx, { commit: COMMIT_B, noRestart: true, verifyService: okVerify() })
      : await releaseBack(fx.ctx, { verifyService: okVerify() });
    assert.equal(out.code, 0, `${mode}: ${renderReleaseOutcome(out)}`);
    const rel = readdirSync(layout.releasesDir);
    assert.ok(!rel.some((e) => e.startsWith(".tmp-")), `${mode}: .tmp leftovers gone (${rel.join(",")})`);
    assert.ok(!readdirSync(layout.appDir).some((e) => e.startsWith(".link-")), `${mode}: .link leftover gone`);
    assert.equal(readFileSync(outside, "utf8"), "keep me", `${mode}: symlink target untouched`);
  }
});

test("[r2 #2] when current already is the new release, rollback goes to oldPrevious; without one it treats it as first deploy", async () => {
  // with oldPrevious
  const fx = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  const layout = releaseLayout(fx.ctx);
  const dirs: string[] = [];
  let nRestart = 0;
  fx.setRun((argv) => {
    if (!argv.includes("restart")) return undefined;
    nRestart += 1;
    return nRestart === 1 ? { code: 1, stdout: "", stderr: "restart boom" } : undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify(dirs) });
  assert.equal(out.code, 3, renderReleaseOutcome(out));
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "current rolled back to oldPrevious");
  assert.deepEqual(dirs, [join(layout.releasesDir, ID_A)], "verified oldPrevious");
  // without oldPrevious: first-deploy behaviour
  const fx2 = releaseFixture({ current: ID_B, releases: [{ id: ID_B, commit: COMMIT_B }] });
  const layout2 = releaseLayout(fx2.ctx);
  const dirs2: string[] = [];
  let nRestart2 = 0;
  fx2.setRun((argv) => {
    if (!argv.includes("restart")) return undefined;
    nRestart2 += 1;
    return nRestart2 === 1 ? { code: 1, stdout: "", stderr: "restart boom" } : undefined;
  });
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, verifyService: okVerify(dirs2) });
  assert.equal(out2.code, 3, renderReleaseOutcome(out2));
  assert.equal(existsSync(layout2.currentLink), false, "no current after first-deploy rollback");
  assert.equal(existsSync(layout2.previousLink), false, "no previous after first-deploy rollback");
  assert.deepEqual(dirs2, [fx2.repo], "verified the checkout");
});

test("[r2 #3] stale .prev unit and exact pre-install unit snapshot are restored on step 6 rollback", async () => {
  const fx = releaseFixture({
    current: ID_A,
    releases: [{ id: ID_A, commit: COMMIT_A }],
    unit: "OLD-UNIT-CONTENT\n",
    prevUnit: "STALE-PREV-UNIT\n",
  });
  const layout = releaseLayout(fx.ctx);
  const unitPath = layout.unitPath;
  chmodSync(unitPath, 0o640);
  fx.setRun((argv) => {
    if (argv[0] === "/bin/bash" && argv.some((a) => a.endsWith("install.sh"))) {
      writeFile(unitPath, "NEW-UNIT-WRITTEN-BY-INSTALL\n", 0o644);
      return { code: 1, stdout: "", stderr: "install failed" };
    }
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 3, renderReleaseOutcome(out));
  assert.equal(readFileSync(unitPath, "utf8"), "OLD-UNIT-CONTENT\n", "exact old unit restored, not the stale .prev");
  assert.equal(lstatSync(unitPath).mode & 0o777, 0o640, "old unit mode restored");
  assert.equal(readFileSync(`${unitPath}.prev`, "utf8"), "STALE-PREV-UNIT\n", "stale .prev left untouched");
});

test("[r2 #4] a verify.token ok:false warning-level block stays a warning in outcome.warnings", async () => {
  const warnVerify = async (): Promise<Array<{ id: string; ok: boolean; level: "block" | "warn"; text: string }>> => [
    { id: "verify.token", ok: false, level: "block", text: "the login token changed since the install" },
    { id: "verify.ok", ok: true, level: "block", text: "ok" },
  ];
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: warnVerify });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.match(out.warnings.join("\n"), /login token changed since the install/);
  assert.equal(out.failed.length, 0, "warning did not fail the deploy");
  const fx2 = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  const back = await releaseBack(fx2.ctx, { verifyService: warnVerify });
  assert.equal(back.code, 0, renderReleaseOutcome(back));
  assert.match(back.warnings.join("\n"), /login token changed since the install/);
});

test("[r2 #5] reset-failed runs before the first restart on deploy and back", async () => {
  for (const mode of ["deploy", "back"] as const) {
    const fx = mode === "deploy"
      ? releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] })
      : releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
    const out = mode === "deploy"
      ? await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() })
      : await releaseBack(fx.ctx, { verifyService: okVerify() });
    assert.equal(out.code, 0, renderReleaseOutcome(out));
    const reset = fx.calls.findIndex((c) => c.includes("reset-failed herdr-webui"));
    const restart = fx.calls.findIndex((c) => c.includes("restart herdr-webui"));
    assert.ok(reset >= 0 && restart >= 0, `${mode}: both ran`);
    assert.ok(reset < restart, `${mode}: reset-failed before restart (reset ${reset}, restart ${restart})`);
  }
});

test("[r2 #6] SIGINT during the link switch/step 6 is ignored until the result", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  fx.setRun((argv) => {
    if (argv.includes("restart")) {
      process.kill(process.pid, "SIGINT");
      return { code: 0, stdout: "" };
    }
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_B}`);
});

test("[r2 #7] prune protects a release used as a running process cwd, deletes nothing if /proc cannot be listed, and renames to .tmp-* before deleting", async () => {
  const rels = [1, 2, 3, 4, 5].map((n) => ({ id: `${n}`.repeat(12), commit: `${n}`.repeat(40), builtAt: `2026-12-2${n}T10:00:00.000Z` }));
  // cwd protection
  const fx = releaseFixture({ current: rels[4]!.id, releases: rels });
  const layout = releaseLayout(fx.ctx);
  const cwdDir = join(layout.releasesDir, rels[0]!.id);
  const child = spawn("sleep", ["30"], { cwd: cwdDir, stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 120));
    const res = await pruneReleases(fx.ctx);
    assert.ok(readdirSync(layout.releasesDir).includes(rels[0]!.id), "release used as cwd kept");
    assert.deepEqual(res.removed, [rels[1]!.id]);
  } finally {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
  // /proc unlistable -> nothing deleted
  const fx2 = releaseFixture({ current: rels[4]!.id, releases: rels });
  const base = realFs();
  fx2.ctx.fs = { ...base, readdir: async (p) => { if (p === "/proc") throw new Error("no proc"); return base.readdir(p); } };
  const layout2 = releaseLayout(fx2.ctx);
  const res2 = await pruneReleases(fx2.ctx);
  assert.deepEqual(res2.removed, [], "nothing deleted when /proc cannot be listed");
  assert.equal(readdirSync(layout2.releasesDir).filter((e) => /^[0-9a-f]{12}$/.test(e)).length, 5, "all releases kept");
  assert.match(res2.warnings.join("\n"), /\/proc/);
  // rename to .tmp-* before delete
  const fx3 = releaseFixture({ current: rels[4]!.id, releases: rels });
  const layout3 = releaseLayout(fx3.ctx);
  const renames: Array<{ from: string; to: string }> = [];
  const base3 = realFs();
  fx3.ctx.fs = { ...base3, rename: async (a, b) => { renames.push({ from: String(a), to: String(b) }); return base3.rename(a, b); } };
  const res3 = await pruneReleases(fx3.ctx);
  assert.deepEqual(res3.removed.sort(), [rels[0]!.id, rels[1]!.id].sort());
  assert.ok(renames.some((r) => r.from === join(layout3.releasesDir, rels[1]!.id) && r.to.startsWith(join(layout3.releasesDir, ".tmp-"))), "renamed to .tmp-* before rm");
  assert.ok(!readdirSync(layout3.releasesDir).some((e) => e.startsWith(".tmp-")), "no .tmp-* left behind");
});

test("[r2 #8] a reused release runs main.ts check again; failure leaves current untouched", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout = releaseLayout(fx.ctx);
  fx.setRun((argv) => (argv.includes("check") ? { code: 1, stdout: "", stderr: "reused check failed" } : undefined));
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_A, noRestart: true, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.match(out.failed.join("\n"), /check failed/i);
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`);
  assert.ok(fx.calls.some((c) => c.includes("check")), "check ran on the reused release");
  assert.ok(!fx.calls.some((c) => c.includes("run build")), "reuse did not rebuild");
});

test("[r2 #9] back moves current first then previous, and back twice returns to the original links", async () => {
  const fx = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  const layout = releaseLayout(fx.ctx);
  const order: string[] = [];
  const base = realFs();
  fx.ctx.fs = {
    ...base,
    readFile: async (p: string) => (p === "/sys/fs/cgroup/x.scope/cgroup.procs" ? "" : base.readFile(p)),
    rename: async (a, b) => {
      if (String(b) === layout.currentLink) order.push("current");
      if (String(b) === layout.previousLink) order.push("previous");
      return base.rename(a, b);
    },
  };
  const r1 = await releaseBack(fx.ctx, { verifyService: okVerify() });
  assert.equal(r1.code, 0, renderReleaseOutcome(r1));
  assert.deepEqual(order.slice(0, 2), ["current", "previous"], "current link moved first");
  const r2 = await releaseBack(fx.ctx, { verifyService: okVerify() });
  assert.equal(r2.code, 0, renderReleaseOutcome(r2));
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_B}`);
  assert.equal(readlinkSync(layout.previousLink), `releases/${ID_A}`);
});

test("[r2 #10] node_modules/.package-lock.json versions must match the lock file; absent optional packages are fine", async () => {
  // mismatch
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  writeFile(join(fx.repo, "node_modules", ".package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/dep": { version: "2.0.0" } } }) + "\n");
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, noRestart: true, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.match(out.failed.join("\n"), /package-lock|npm ci first/i);
  assert.ok(!fx.calls.some((c) => c.includes("run build")), "build never ran");
  // optional package missing from hidden lock is allowed
  const lockOpt = JSON.stringify({ name: "x", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.0" }, "node_modules/dep": { version: "1.0.0" }, "node_modules/opt": { version: "3.0.0", optional: true } } }) + "\n";
  const hidden = JSON.stringify({ name: "x", lockfileVersion: 3, packages: { "node_modules/dep": { version: "1.0.0" } } }) + "\n";
  const fx2 = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  writeFile(join(fx2.repo, "package-lock.json"), lockOpt);
  writeFile(join(fx2.repo, "node_modules", ".package-lock.json"), hidden);
  fx2.setRun((argv) => {
    if (argv[0] === "/usr/bin/tar") {
      const temp = argv[argv.indexOf("-C") + 1]!;
      writeFile(join(temp, "package-lock.json"), lockOpt);
      writeFile(join(temp, "src", "server", "main.ts"), "// release main\n");
      writeFile(join(temp, "deploy", "install.sh"), "#!/usr/bin/env bash\nexit 0\n", 0o755);
      return { code: 0, stdout: "" };
    }
    return undefined;
  });
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, noRestart: true, verifyService: okVerify() });
  assert.equal(out2.code, 0, renderReleaseOutcome(out2));
});

test("[r2 #11] step 6 runs install.sh from the new release folder, not the checkout", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout = releaseLayout(fx.ctx);
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  const inst = fx.runs.find((r) => r.opts.argv.some((a) => a.endsWith("install.sh")));
  assert.ok(inst !== undefined, "install.sh ran");
  assert.equal(inst!.opts.cwd, join(layout.releasesDir, ID_B), "cwd is the new release folder");
  assert.ok(inst!.opts.argv.includes(join(layout.releasesDir, ID_B, "deploy", "install.sh")), "executes the new release's install.sh");
});

test("[r2 #12] step 6 exception rolls back; first --no-restart with unit on checkout does not say restart pending", async () => {
  // exception during restart -> rollback
  const fx = releaseFixture({ current: ID_A, previous: ID_C, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_C, commit: COMMIT_C }] });
  const layout = releaseLayout(fx.ctx);
  const dirs: string[] = [];
  let restartCalls = 0;
  fx.setRun((argv) => {
    if (argv.includes("restart")) {
      restartCalls += 1;
      if (restartCalls === 1) throw new Error("spawn exploded");
    }
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify(dirs) });
  assert.equal(out.code, 3, renderReleaseOutcome(out));
  assert.match(out.failed.join("\n"), /spawn exploded|restarting/i);
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "rolled back after exception");
  assert.equal(readlinkSync(layout.previousLink), `releases/${ID_C}`);
  assert.deepEqual(dirs, [join(layout.releasesDir, ID_A)]);
  // first --no-restart while unit still points at the checkout
  const fx2 = releaseFixture();
  const unitDir = join(fx2.home, ".config", "systemd", "user");
  mkdir(unitDir, 0o700);
  writeFile(join(unitDir, "herdr-webui.service"), `[Service]\nExecStart="${process.execPath}" "${fx2.repo}/src/server/main.ts"\n`);
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, noRestart: true, verifyService: okVerify() });
  assert.equal(out2.code, 0, renderReleaseOutcome(out2));
  const msg = out2.done.join("\n");
  assert.doesNotMatch(msg, /restart pending/i, "does not claim a restart switches while the unit points at the checkout");
  assert.match(msg, /unit still points at the checkout|install\.sh/i);
});

test("[r2 missing] back twice; failed tar extraction; missing node_modules", async () => {
  // failed tar
  const fxTar = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  fxTar.setRun((argv) => (argv[0] === "/usr/bin/tar" ? { code: 1, stdout: "", stderr: "tar exploded" } : undefined));
  const outTar = await releaseDeploy(fxTar.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(outTar.code, 1);
  assert.match(outTar.failed.join("\n"), /extracting|tar exploded/i);
  assert.equal(readlinkSync(releaseLayout(fxTar.ctx).currentLink), `releases/${ID_A}`);
  assert.ok(!readdirSync(releaseLayout(fxTar.ctx).releasesDir).some((e) => e.startsWith(".tmp-")), "temp removed after failed tar");
  assert.ok(!fxTar.calls.some((c) => c.includes("restart")), "no restart after failed tar");
  // missing node_modules
  const fxNm = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  rmSync(join(fxNm.repo, "node_modules"), { recursive: true, force: true });
  const outNm = await releaseDeploy(fxNm.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(outNm.code, 1);
  assert.match(outNm.failed.join("\n"), /node_modules|npm ci/i);
  assert.ok(!fxNm.calls.some((c) => c.includes("run build")), "no build without node_modules");
});

test("[r2 #6] SIGINT before the switch removes temp files and exits 130", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const releaseUrl = new URL("./release.ts", import.meta.url).href;
  const script = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseMain } from ${JSON.stringify(releaseUrl)};
const home = process.env.T_HOME, repo = process.env.T_REPO, commit = process.env.T_COMMIT;
const ok = () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} });
const runner = {
  async probe(o) { return o.argv.includes("rev-parse") ? { ...ok(), stdout: commit + "\\n" } : ok(); },
  async apply(o) {
    const a = o.argv;
    if (a.includes("archive")) return ok();
    if (a[0].endsWith("/tar")) {
      const temp = a[a.indexOf("-C") + 1];
      writeFileSync(join(temp, "package-lock.json"), readFileSync(join(repo, "package-lock.json")));
      return ok();
    }
    if (a.includes("build")) {
      process.kill(process.pid, "SIGINT");
      await new Promise((r) => setTimeout(r, 2000));
      return ok();
    }
    return ok();
  },
};
const code = await releaseMain(["deploy", commit, "--no-restart"], {
  home, repo, configDir: join(home, ".config", "herdr-webui"),
  dataDir: join(home, ".local", "share", "herdr-webui"),
  env: { ...process.env, HOME: home, PATH: "/usr/bin:/bin" },
  io: { out: () => {}, err: () => {}, isTty: false },
  runner, lockHeld: true,
  bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/bin/bash", git: "/usr/bin/git", tar: "/usr/bin/tar", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl" },
});
process.stdout.write("FINISHED " + code + "\\n");
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, T_HOME: fx.home, T_REPO: fx.repo, T_COMMIT: COMMIT_B },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(r.status, 130, `exit 130 (stdout=${r.stdout} stderr=${r.stderr})`);
  assert.doesNotMatch(r.stdout, /FINISHED/, "deploy did not finish after the signal");
  const layout = releaseLayout(fx.ctx);
  assert.ok(!readdirSync(layout.releasesDir).some((e) => e.startsWith(".tmp-")), "temp dir and tar removed before exit");
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`);
  assert.equal(existsSync(join(layout.releasesDir, ID_B)), false);
});

// --- round 3 review fixes ---------------------------------------------------------------

test("[r3 A] reused current with no previous and unit on app/current: failed restart keeps current and verifies finalDir", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout = releaseLayout(fx.ctx);
  const unitDir = join(fx.home, ".config", "systemd", "user");
  mkdir(unitDir, 0o700);
  const unitPath = join(unitDir, "herdr-webui.service");
  writeFile(unitPath, `[Service]\nExecStart="${fx.ctx.bins.node}" "${layout.currentLink}/src/server/main.ts"\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n`);
  const dirs: string[] = [];
  let restarts = 0;
  fx.setRun((argv) => {
    if (argv.includes("restart")) {
      restarts += 1;
      if (restarts === 1) return { code: 1, stdout: "", stderr: "first start failed" };
    }
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_A, verifyService: okVerify(dirs) });
  assert.equal(out.code, 3, renderReleaseOutcome(out));
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "current stays on the reused release");
  assert.equal(existsSync(layout.previousLink), false, "no previous link invented");
  assert.equal(restarts, 2, "first failed start + rollback restart runs");
  assert.deepEqual(dirs, [join(layout.releasesDir, ID_A)], "rollback verifies the reused release folder");
  assert.match(out.done.join("\n"), /stays current/i);
  assert.match(readFileSync(unitPath, "utf8"), /\/app\/current\/src\/server\/main\.ts/, "unit snapshot unchanged");
});

test("[r3 C] a unit that exists but is not a regular file (symlink, directory) is refused before step 1", async () => {
  // symlink unit
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout = releaseLayout(fx.ctx);
  const unitDir = join(fx.home, ".config", "systemd", "user");
  mkdir(unitDir, 0o700);
  const target = join(fx.root, "external-unit");
  writeFile(target, "EXTERNAL UNIT\n");
  symlinkSync(target, layout.unitPath);
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.match(out.failed.join("\n"), /not a regular file/i);
  assert.equal(readlinkSync(layout.unitPath), target, "symlink left untouched");
  assert.equal(readFileSync(target, "utf8"), "EXTERNAL UNIT\n", "target left untouched");
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "current untouched");
  assert.ok(!fx.calls.some((c) => c.includes("archive") || c.includes("build") || c.includes("restart")), "no step ran");
  // directory unit
  const fx2 = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout2 = releaseLayout(fx2.ctx);
  mkdir(join(fx2.home, ".config", "systemd", "user"), 0o700);
  mkdir(layout2.unitPath, 0o700);
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out2.code, 1);
  assert.match(out2.failed.join("\n"), /not a regular file/i);
  assert.ok(!fx2.calls.some((c) => c.includes("archive") || c.includes("build")), "no step ran for directory unit");
});

test("[r3 B] SIGINT during check with a slow cleanup exits 130 and never switches or renames the release", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const releaseUrl = new URL("./release.ts", import.meta.url).href;
  const typesUrl = new URL("./types.ts", import.meta.url).href;
  const script = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseMain } from ${JSON.stringify(releaseUrl)};
import { realFs } from ${JSON.stringify(typesUrl)};
const home = process.env.T_HOME, repo = process.env.T_REPO, commit = process.env.T_COMMIT;
const ok = () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} });
const real = realFs();
const fs = {
  ...real,
  rm: async (p, o) => {
    if (o?.recursive === true && /\\/app\\/releases\\/\\.tmp-[^/]+$/.test(String(p))) {
      await new Promise((r) => setTimeout(r, 300));
    }
    return real.rm(p, o);
  },
};
const runner = {
  async probe(o) { return o.argv.includes("rev-parse") ? { ...ok(), stdout: commit + "\\n" } : ok(); },
  async apply(o) {
    const a = o.argv;
    if (a.includes("archive")) return ok();
    if (a[0].endsWith("/tar")) {
      const temp = a[a.indexOf("-C") + 1];
      writeFileSync(join(temp, "package-lock.json"), readFileSync(join(repo, "package-lock.json")));
      return ok();
    }
    if (a.some((x) => String(x).endsWith("main.ts")) && a.includes("check")) {
      process.kill(process.pid, "SIGINT");
      await new Promise((r) => setTimeout(r, 50));
      return { ...ok(), stdout: "check ok\\n" };
    }
    return ok();
  },
};
const code = await releaseMain(["deploy", commit, "--no-restart"], {
  home, repo, configDir: join(home, ".config", "herdr-webui"),
  dataDir: join(home, ".local", "share", "herdr-webui"),
  env: { ...process.env, HOME: home, PATH: "/usr/bin:/bin" },
  io: { out: () => {}, err: () => {}, isTty: false },
  fs, runner, lockHeld: true,
  bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/bin/bash", git: "/usr/bin/git", tar: "/usr/bin/tar", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl" },
});
process.stdout.write("FINISHED " + code + "\\n");
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, T_HOME: fx.home, T_REPO: fx.repo, T_COMMIT: COMMIT_B },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(r.status, 130, `exit 130 (stdout=${r.stdout} stderr=${r.stderr})`);
  assert.doesNotMatch(r.stdout, /FINISHED/, "deploy did not continue after the signal");
  const layout = releaseLayout(fx.ctx);
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "current link unchanged");
  assert.equal(existsSync(join(layout.releasesDir, ID_B)), false, "no release folder created");
  assert.ok(!readdirSync(layout.releasesDir).some((e) => e.startsWith(".tmp-")), "temp dir removed before exit 130");
});

// --- round 4 security fixes -------------------------------------------------------------

test("[r4 B1] a symlinked releases dir (or app/dataDir) is refused and cleanup deletes nothing in its target", async () => {
  const fx = releaseFixture();
  const layout = releaseLayout(fx.ctx);
  mkdir(layout.dataDir, 0o700);
  mkdir(layout.appDir, 0o700);
  const target = join(fx.root, "target-releases");
  mkdir(target, 0o700);
  writeFile(join(target, ".tmp-x", "keep"), "KEEP\n");
  symlinkSync(target, layout.releasesDir);
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.match(out.failed.join("\n"), /releases|real directory|symlink/i);
  assert.equal(readFileSync(join(target, ".tmp-x", "keep"), "utf8"), "KEEP\n", "tmp dir in the symlink target is untouched");
  assert.ok(!fx.calls.some((c) => c.includes("archive") || c.includes("build") || c.includes("restart")), "no step ran");
});

test("[r4 B2] git archive ignores refs/replace; a .git/info/attributes file is refused", async () => {
  // real replace ref: c1 replaced by c2 must NOT leak c2's content into the release
  const fx = releaseFixture();
  const g = (...args: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: fx.repo, encoding: "utf8" });
  assert.equal(g("init", "-q").status, 0);
  writeFile(join(fx.repo, "src", "server", "main.ts"), "// ORIGINAL\n");
  assert.equal(g("add", "package.json", "package-lock.json", "deploy/install.sh", "src/server/main.ts").status, 0);
  assert.equal(g("commit", "-q", "-m", "c1").status, 0);
  const c1 = spawnSync("git", ["rev-parse", "HEAD"], { cwd: fx.repo, encoding: "utf8" }).stdout.trim();
  writeFile(join(fx.repo, "src", "server", "main.ts"), "// REPLACED\n");
  writeFile(join(fx.repo, "replaced.txt"), "SHOULD NOT BE ARCHIVED\n");
  assert.equal(g("add", "src/server/main.ts", "replaced.txt").status, 0);
  assert.equal(g("commit", "-q", "-m", "c2").status, 0);
  const c2 = spawnSync("git", ["rev-parse", "HEAD"], { cwd: fx.repo, encoding: "utf8" }).stdout.trim();
  assert.equal(g("replace", c1, c2).status, 0, "real replace ref created");
  const seen: string[][] = [];
  fx.setRun((argv) => {
    seen.push([...argv]);
    if (argv[0] === "/usr/bin/git") {
      const r = spawnSync(argv[0], argv.slice(1), { cwd: fx.repo, encoding: "utf8" });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    }
    if (argv[0] === "/usr/bin/tar") {
      const r = spawnSync(argv[0], argv.slice(1), { cwd: fx.repo, encoding: "utf8" });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    }
    if (argv[0] === "/usr/bin/npm") {
      if (argv.includes("run") && argv.includes("build")) {
        const cwd = fx.runs.at(-1)?.opts.cwd!;
        writeFile(join(cwd, "dist", "web", "index.html"), "<html><script type=\"module\" src=\"./assets/index-new.js\"></script></html>");
        writeFile(join(cwd, "dist", "web", "assets", "index-new.js"), "NEW");
      }
      return { code: 0, stdout: "" };
    }
    if (argv.some((a) => a.endsWith("main.ts")) && argv.includes("check")) return { code: 0, stdout: "check ok\n" };
    return undefined;
  });
  const out = await releaseDeploy(fx.ctx, { commit: c1, noRestart: true, verifyService: okVerify() });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.ok(seen.some((a) => a.includes("archive") && a.includes("--no-replace-objects") && a.includes("core.attributesFile=/dev/null")), "archive got --no-replace-objects and attributesFile=/dev/null");
  const dir = join(releaseLayout(fx.ctx).releasesDir, c1.slice(0, 12));
  assert.equal(readFileSync(join(dir, "src", "server", "main.ts"), "utf8"), "// ORIGINAL\n", "the real commit, not the replaced object");
  assert.equal(existsSync(join(dir, "replaced.txt")), false, "replaced tree content absent");

  // .git/info/attributes refuses before step 1
  const fx2 = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  writeFile(join(fx2.repo, ".git", "info", "attributes"), "*.txt filter=x\n");
  const out2 = await releaseDeploy(fx2.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out2.code, 1);
  assert.match(out2.failed.join("\n"), /info\/attributes|attributes/i);
  assert.ok(!fx2.calls.some((c) => c.includes("archive") || c.includes("build")), "no archive/build with attributes file");
  assert.equal(readlinkSync(releaseLayout(fx2.ctx).currentLink), `releases/${ID_A}`);
});

test("[r4 B3] missing node_modules/.package-lock.json stops with 'run npm ci first'", async () => {
  const fx = releaseFixture();
  rmSync(join(fx.repo, "node_modules", ".package-lock.json"));
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.match(out.failed.join("\n"), /npm ci first/i);
  assert.ok(!fx.calls.some((c) => c.includes("run build")), "no build without the hidden lock");
  assert.ok(!readdirSync(releaseLayout(fx.ctx).releasesDir).some((e) => e.startsWith(".tmp-")), "temp cleaned");
});

test("[r4 B4] deploy <commit> without .git fails clearly instead of using a tarball id", async () => {
  const fx = releaseFixture();
  rmSync(join(fx.repo, ".git"), { recursive: true, force: true });
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1);
  assert.match(out.failed.join("\n"), /no \.git: a commit cannot be chosen/);
  assert.ok(!fx.calls.some((c) => c.includes("archive") || c.includes("build") || c.includes("restart")), "no step ran");
});


// --- lc109-last: host-team start check before a release restart --------------------------

const withCgroup = (fx: Fixture, procs: string, cmdline?: string): Ctx => ({
  ...fx.ctx,
  fs: {
    ...fx.ctx.fs,
    readFile: async (p: string): Promise<string> => {
      if (p === "/sys/fs/cgroup/x.scope/cgroup.procs") return procs;
      if (p === "/proc/4242/cmdline") return cmdline ?? "/bin/bash\0/x/herdr-team-full.sh\0up\0";
      return fx.ctx.fs.readFile(p);
    },
  },
});

test("[lc109-last 1] deploy with restart refuses (exit 1, nothing changed) while a host team start runs", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const layout = releaseLayout(fx.ctx);
  mkdir(join(layout.releasesDir, ".tmp-stale"), 0o700);
  const ctx = withCgroup(fx, "4242\n");
  const out = await releaseDeploy(ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1, renderReleaseOutcome(out));
  assert.match(out.failed.join("\n"), /host team start/i);
  assert.match(out.failed.join("\n"), /nothing was changed/i);
  assert.ok(!fx.calls.some((c) => c.includes("archive") || c.includes("build") || c.includes("restart")), "no build/switch/restart");
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, "current unchanged");
  assert.ok(existsSync(join(layout.releasesDir, ".tmp-stale")), "cleanup did not run before the refusal");
});

test("[lc109-last 1] deploy with restart refuses (exit 1, nothing changed) when the check cannot be made", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  fx.setRun((argv) => (argv.includes("show") && argv.includes("ControlGroup") ? { code: 0, stdout: "" } : undefined));
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1, renderReleaseOutcome(out));
  assert.match(out.failed.join("\n"), /could not be read/i);
  assert.match(out.failed.join("\n"), /nothing was changed/i);
  assert.ok(!fx.calls.some((c) => c.includes("archive") || c.includes("build") || c.includes("restart")), "no step ran");
  assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_A}`);
});

test("[lc109-last 1] deploy --no-restart skips the host-team start check and succeeds", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  const ctx = withCgroup(fx, "4242\n");
  const out = await releaseDeploy(ctx, { commit: COMMIT_B, noRestart: true, verifyService: okVerify() });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.ok(!fx.calls.some((c) => c.includes("ControlGroup")), "no host-team probe with --no-restart");
  assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_B}`);
});

test("[lc109-last 1] back refuses (exit 1, nothing changed) while a host team start runs or the check cannot be made", async () => {
  const fx = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  const layout = releaseLayout(fx.ctx);
  const ctx = withCgroup(fx, "4242\n");
  const out = await releaseBack(ctx, { verifyService: okVerify() });
  assert.equal(out.code, 1, renderReleaseOutcome(out));
  assert.match(out.failed.join("\n"), /host team start/i);
  assert.match(out.failed.join("\n"), /nothing was changed/i);
  assert.equal(readlinkSync(layout.currentLink), `releases/${ID_B}`, "current unchanged");
  assert.equal(readlinkSync(layout.previousLink), `releases/${ID_A}`, "previous unchanged");
  assert.ok(!fx.calls.some((c) => c.includes("restart") || c.includes("reset-failed")), "no restart");
  // unreadable check
  const fx2 = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  fx2.setRun((argv) => (argv.includes("show") && argv.includes("ControlGroup") ? { code: 1, stdout: "" } : undefined));
  const out2 = await releaseBack(fx2.ctx, { verifyService: okVerify() });
  assert.equal(out2.code, 1, renderReleaseOutcome(out2));
  assert.match(out2.failed.join("\n"), /could not be read/i);
  assert.equal(readlinkSync(releaseLayout(fx2.ctx).currentLink), `releases/${ID_B}`);
});


test("[lc109-last 2 P0] an empty ControlGroup line (stopped/crashed service) is no block: deploy and back go through", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  fx.setRun((argv) => (argv.includes("show") && argv.includes("ControlGroup") ? { code: 0, stdout: "ControlGroup=\n" } : undefined));
  const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 0, renderReleaseOutcome(out));
  assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_B}`);
  const fx2 = releaseFixture({ current: ID_B, previous: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }, { id: ID_B, commit: COMMIT_B }] });
  fx2.setRun((argv) => (argv.includes("show") && argv.includes("ControlGroup") ? { code: 0, stdout: "ControlGroup=\n" } : undefined));
  const back = await releaseBack(fx2.ctx, { verifyService: okVerify() });
  assert.equal(back.code, 0, renderReleaseOutcome(back));
  assert.equal(readlinkSync(releaseLayout(fx2.ctx).currentLink), `releases/${ID_A}`);
});

test("[lc109-last 2 P2] a host team start found by the repeated check after checkReleaseFolder refuses before release.json", async () => {
  const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
  let reads = 0;
  const ctx: Ctx = {
    ...fx.ctx,
    fs: {
      ...fx.ctx.fs,
      readFile: async (p: string): Promise<string> => {
        if (p === "/sys/fs/cgroup/x.scope/cgroup.procs") return ++reads === 1 ? "" : "4242\n";
        if (p === "/proc/4242/cmdline") return "/bin/bash\0/x/herdr-team-full.sh\0up\0";
        return fx.ctx.fs.readFile(p);
      },
    },
  };
  const out = await releaseDeploy(ctx, { commit: COMMIT_B, verifyService: okVerify() });
  assert.equal(out.code, 1, renderReleaseOutcome(out));
  assert.match(out.failed.join("\n"), /host team start/i);
  assert.equal(reads, 2, "the check ran twice");
  assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_A}`, "current unchanged");
  assert.ok(!fx.calls.some((c) => c.includes("restart")), "no restart");
  const rel = releaseLayout(fx.ctx);
  const tmps = readdirSync(rel.releasesDir).filter((n) => n.startsWith(".tmp-"));
  assert.deepEqual(tmps, [], "no temp folder left behind");
  assert.ok(!existsSync(join(rel.releasesDir, ID_B)), "no release folder created");
});


test("[af2-host-r signals] SIGINT, SIGTERM and SIGHUP during the switch are ignored until the result", async () => {
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
    fx.setRun((argv) => {
      if (argv.includes("restart")) {
        process.kill(process.pid, sig);
        return { code: 0, stdout: "" };
      }
      return undefined;
    });
    const out = await releaseDeploy(fx.ctx, { commit: COMMIT_B, verifyService: okVerify() });
    assert.equal(out.code, 0, `${sig}: ${renderReleaseOutcome(out)}`);
    assert.equal(readlinkSync(releaseLayout(fx.ctx).currentLink), `releases/${ID_B}`, `${sig}: switched`);
  }
});

test("[af2-host-r signals] SIGTERM and SIGHUP before the switch remove temp files and exit 130", async () => {
  for (const sig of ["SIGTERM", "SIGHUP"] as const) {
    const fx = releaseFixture({ current: ID_A, releases: [{ id: ID_A, commit: COMMIT_A }] });
    const releaseUrl = new URL("./release.ts", import.meta.url).href;
    const script = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseMain } from ${JSON.stringify(releaseUrl)};
const home = process.env.T_HOME, repo = process.env.T_REPO, commit = process.env.T_COMMIT, sig = process.env.T_SIG;
const ok = () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} });
const runner = {
  async probe(o) { return o.argv.includes("rev-parse") ? { ...ok(), stdout: commit + "\\n" } : ok(); },
  async apply(o) {
    const a = o.argv;
    if (a.includes("archive")) return ok();
    if (a[0].endsWith("/tar")) {
      const temp = a[a.indexOf("-C") + 1];
      writeFileSync(join(temp, "package-lock.json"), readFileSync(join(repo, "package-lock.json")));
      return ok();
    }
    if (a.includes("build")) {
      process.kill(process.pid, sig);
      await new Promise((r) => setTimeout(r, 2000));
      return ok();
    }
    return ok();
  },
};
const code = await releaseMain(["deploy", commit, "--no-restart"], {
  home, repo, configDir: join(home, ".config", "herdr-webui"),
  dataDir: join(home, ".local", "share", "herdr-webui"),
  env: { ...process.env, HOME: home, PATH: "/usr/bin:/bin" },
  io: { out: () => {}, err: () => {}, isTty: false },
  runner, lockHeld: true,
  bins: { node: process.execPath, npm: "/usr/bin/npm", bash: "/bin/bash", git: "/usr/bin/git", tar: "/usr/bin/tar", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl" },
});
process.stdout.write("FINISHED " + code + "\\n");
`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, T_HOME: fx.home, T_REPO: fx.repo, T_COMMIT: COMMIT_B, T_SIG: sig },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(r.status, 130, `${sig}: exit 130 (stdout=${r.stdout} stderr=${r.stderr})`);
    assert.doesNotMatch(r.stdout, /FINISHED/, `${sig}: deploy did not finish after the signal`);
    const layout = releaseLayout(fx.ctx);
    assert.ok(!readdirSync(layout.releasesDir).some((e) => e.startsWith(".tmp-")), `${sig}: temp dir and tar removed before exit`);
    assert.equal(readlinkSync(layout.currentLink), `releases/${ID_A}`, `${sig}: current unchanged`);
    assert.equal(existsSync(join(layout.releasesDir, ID_B)), false, `${sig}: no release folder`);
  }
});
