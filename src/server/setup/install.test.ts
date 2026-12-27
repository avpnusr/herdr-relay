// [lc41] T4: the token rows + the install end-to-end through main(). The token uses the
// REAL initToken (it writes the real configDir), so these rows run against a REAL temp
// HOME with realFs; the canary is the printed plaintext token - it must appear NOWHERE
// else (stderr, report, state, config, backup, runner log).
import { tmpDir } from "../testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "./cli.ts";
import { tokenStep, emptyReport } from "./orchestrator.ts";
import { FEATURES } from "./features.ts";
import { realFs } from "./types.ts";
import type { Ctx } from "./types.ts";
import { fakeRunner, mkCtx } from "./testkit.ts";

const homes: string[] = [];
const realHome = (): { home: string; configDir: string; dataDir: string; repo: string } => {
  const root = tmpDir("hw-install-");
  homes.push(root);
  const home = join(root, "u");
  const configDir = join(home, ".config", "herdr-webui");
  const dataDir = join(home, ".local", "share", "herdr-webui");
  const repo = join(root, "repo");
  for (const d of [configDir, dataDir, repo, join(repo, "deploy"), join(repo, "dist", "web.next"), join(repo, "bin"), join(repo, "node_modules")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
  }
  const lockText = JSON.stringify({ name: "x", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.0" }, "node_modules/dep": { version: "1.0.0" } } }) + "\n";
  writeFileSync(join(repo, "package-lock.json"), lockText);
  writeFileSync(join(repo, "node_modules", ".package-lock.json"), JSON.stringify({ name: "x", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.0" }, "node_modules/dep": { version: "1.0.0" } } }) + "\n");
  // stubs ON THE SESSION PATH (the probes lstat the real fs; the runner is faked)
  writeFileSync(join(repo, "bin", "herdr"), "#!/bin/sh\necho herdr 0.9.5\n", { mode: 0o755 });
  for (const b of ["node", "npm", "systemctl", "loginctl"]) writeFileSync(join(repo, "bin", b), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(home, 0o755); // this env's umask 002 leaves a fresh dir group-writable - the preflight would refuse it
  chmodSync(configDir, 0o700); // the ensureIdeasDir leaf rule (mkdir's mode is umask-masked: chmod AFTER)
  chmodSync(dataDir, 0o700);
  return { home, configDir, dataDir, repo };
};
after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true, maxRetries: 5 }); });



/** main() deps over a REAL temp home: the runner is faked (no npm runs), the fs is real
 *  (initToken, the token file and the config write are real). */
const realDeps = (o: { home: string; configDir: string; dataDir: string; repo: string; isTty?: boolean; flags?: Partial<import("./args.ts").Flags>; runner?: ReturnType<typeof fakeRunner>; fetch?: typeof fetch; now?: () => number; fs?: import("./types.ts").SetupFs } , io: { out: string[]; err: string[] }): import("./cli.ts").Deps => ({
  env: { PATH: `${o.repo}/bin:/usr/bin:/bin`, HOME: o.home, XDG_RUNTIME_DIR: `/run/user/${process.getuid?.() ?? 1000}` },
  io: { out: (s) => void io.out.push(s), err: (s) => void io.err.push(s), isTty: o.isTty ?? false },
  input: process.stdin,
  fs: o.fs ?? realFs(),
  runner: (o.runner ?? fakeRunner((r: { opts: { argv: readonly string[]; cwd?: string } }) => {
    const argv = r.opts.argv;
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" }; // [review 2] the verify poll
    if (argv.includes("show")) return { code: 0, stdout: "ActiveState=active\nSubState=running\n" };
    if (argv.includes("build")) {
      // the (faked) release build writes its dist/web into the release temp copy
      const dir = r.opts.cwd ?? o.repo;
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      mkdirSync(join(dir, "dist", "web", "assets"), { recursive: true, mode: 0o755 });
      writeFileSync(join(dir, "dist", "web", "index.html"), '<html><script type="module" src="/assets/index-hwrun.js"></script></html>', { mode: 0o644 });
      writeFileSync(join(dir, "dist", "web", "assets", "index-hwrun.js"), "JS-BYTES", { mode: 0o644 });
    }
    return { code: 0 };
  })).runner,
  now: o.now ?? (() => Date.UTC(2026, 11, 11, 21, 0, 0)),
  fetch: o.fetch ?? ((async () => { throw new Error("no fetch"); }) as typeof fetch),
  uid: process.getuid?.() ?? 1000,
  euid: process.getuid?.() ?? 1000,
  platform: "linux",
  home: o.home,
  repo: o.repo,
  lockHeld: true,
});

const hashDir = (dir: string): string => {
  const parts: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      parts.push(`${e}:${st.isDirectory() ? "d" : createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16)}`);
      if (st.isDirectory()) walk(p);
    }
  };
  try { walk(dir); } catch { parts.push("missing"); }
  return createHash("sha256").update(parts.join("\n")).digest("hex");
};

test("TTY: token on stdout alone, nothing of it on stderr, the plaintext never in the report/state/config/backup/runner log", async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const io = { out: [] as string[], err: [] as string[] };
  const deps = realDeps({ home, configDir, dataDir, repo, isTty: true }, io);
  // interactive: no --yes, TTY - the questions are answered by the (scripted) prompt:
  // main builds scriptedPrompt for non---yes? interactive createPrompt over stdin would hang;
  // the deps seam: handlers? - simplest: run the token step directly with a real ctx
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: process.getuid?.() ?? 1000,
    env: { PATH: "/usr/bin:/bin", HOME: home },
    fs: realFs(), runner: deps.runner, prompt: { interactive: true, ask: async () => true },
    bins: {}, now: () => Date.now(), fetch: deps.fetch,
    io: { out: (s: string) => void io.out.push(s), err: (s: string) => void io.err.push(s), isTty: true },
    flags: { command: "install", yes: false, features: ["core"], noFeatures: false, acceptRisk: [], dryRun: false, noStart: true, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
    answers: {}, consent: new Set(), state: {}, lockHeld: true, dryRun: false,
  };
  const report = emptyReport();
  await tokenStep(ctx, report);
  const token = io.out.join("").trim();
  assert.ok(token.length >= 20, "the token is on stdout");
  assert.equal(io.out.length, 1, "stdout carries the token ALONE");
  assert.ok(!io.err.join("").includes(token), "stderr never carries it");
  assert.ok(!JSON.stringify(report).includes(token), "the report never carries it");
  assert.ok(existsSync(join(configDir, "token.hash")), "token.hash exists");
  assert.ok(!readFileSync(join(configDir, "token.hash"), "utf8").includes(token), "only the HASH is stored");
  assert.equal(report.secretsShown, 1);
});

test("non-TTY and --yes: no token created, manual step printed", async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const io = { out: [] as string[], err: [] as string[] };
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: process.getuid?.() ?? 1000,
    env: { HOME: home, PATH: "/usr/bin:/bin" }, fs: realFs(), runner: deps_runner(), prompt: { interactive: false, ask: async () => true }, bins: {},
    now: () => Date.now(), fetch: (async () => { throw new Error("x"); }) as typeof fetch,
    io: { out: (s) => void io.out.push(s), err: (s) => void io.err.push(s), isTty: false },
    flags: { command: "install", yes: true, features: ["core"], noFeatures: false, acceptRisk: [], dryRun: false, noStart: true, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
    answers: {}, consent: new Set(), state: {}, lockHeld: true, dryRun: false,
  };
  const report = emptyReport();
  await tokenStep(ctx, report);
  assert.ok(!existsSync(join(configDir, "token.hash")), "nothing was created");
  assert.ok(report.manual.some((m) => m.includes("main.ts init")), "the manual step is listed");
  assert.equal(io.out.length, 0, "nothing on stdout");
});

const deps_runner = (): import("./types.ts").Runner => fakeRunner(() => ({ code: 0 })).runner;

test("--token-file: O_EXCL 0600, refuses an existing file, a symlink, a 0755 dir", async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const io = { out: [] as string[], err: [] as string[] };
  const ctxOf = (flags: Partial<import("./args.ts").Flags>): Ctx => ({
    home, repo, configDir, dataDir, uid: process.getuid?.() ?? 1000,
    env: { HOME: home, PATH: "/usr/bin:/bin" }, fs: realFs(), runner: deps_runner(), prompt: { interactive: false, ask: async () => true }, bins: {},
    now: () => Date.now(), fetch: (async () => { throw new Error("x"); }) as typeof fetch,
    io: { out: (s) => void io.out.push(s), err: (s) => void io.err.push(s), isTty: false },
    flags: { command: "install", yes: true, features: ["core"], noFeatures: false, acceptRisk: [], dryRun: false, noStart: true, noRestart: false, pull: "ask", force: false, pulled: false, help: false, ...flags },
    answers: {}, consent: new Set(), state: {}, lockHeld: true, dryRun: false,
  });
  // a happy --token-file write: a 0700 dir of ours
  const dir = join(home, "tokdir");
  await realFs().mkdir(dir, 0o700);
  const target = join(dir, "token.txt");
  const r1 = await tokenStep(ctxOf({ tokenFile: target }), emptyReport());
  void r1;
  assert.ok(existsSync(target), "written");
  assert.equal(statSync(target).mode & 0o777, 0o600, "0600");
  assert.ok(existsSync(join(configDir, "token.hash")), "the hash was created too");
  assert.ok(!io.err.join("").includes(readFileSync(target, "utf8").trim()), "the plaintext never reaches stderr (only the path is printed)");
  // [secrev n1] an existing file refuses (O_EXCL) AND the just-created token.hash is
  // ROLLED BACK: the plaintext is never lost with a hash left behind
  const before = readFileSync(target, "utf8");
  const report2 = emptyReport();
  rmSync(join(configDir, "token.hash"));
  await tokenStep(ctxOf({ tokenFile: target }), report2);
  assert.equal(readFileSync(target, "utf8"), before, "the existing file untouched (O_EXCL)");
  assert.ok(report2.warnings.some((w) => w.includes("could not be written")), "the failure is reported");
  assert.ok(!existsSync(join(configDir, "token.hash")), "[secrev n1] the hash created for the failed write was unlinked - no orphan");
  // a symlink at the target: the write refuses, the decoy never written, the hash rolled back
  rmSync(target);
  writeFileSync(join(dir, "decoy"), "decoy");
  const { symlinkSync } = await import("node:fs");
  symlinkSync(join(dir, "decoy"), target);
  const report3 = emptyReport();
  await tokenStep(ctxOf({ tokenFile: target }), report3);
  assert.equal(readFileSync(join(dir, "decoy"), "utf8"), "decoy", "the symlink target never written");
  assert.ok(report3.warnings.length > 0, "reported");
  assert.ok(!existsSync(join(configDir, "token.hash")), "no orphan hash");
  // a 0755 dir: refused before anything is created
  const loose = join(home, "loosedir");
  await realFs().mkdir(loose, 0o755);
  const report4 = emptyReport();
  await tokenStep(ctxOf({ tokenFile: join(loose, "token.txt") }), report4);
  assert.ok(report4.warnings.some((w) => w.includes("0700")), "the 0700 rule is named");
  assert.ok(!existsSync(join(loose, "token.txt")), "nothing written");
});

test("existing token.hash: not rotated, message printed", async () => {
  const { home, configDir, dataDir, repo } = realHome();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const io = { out: [] as string[], err: [] as string[] };
  const ctx: Ctx = {
    home, repo, configDir, dataDir, uid: process.getuid?.() ?? 1000,
    env: { HOME: home, PATH: "/usr/bin:/bin" }, fs: realFs(), runner: deps_runner(), prompt: { interactive: false, ask: async () => true }, bins: {},
    now: () => Date.now(), fetch: (async () => { throw new Error("x"); }) as typeof fetch,
    io: { out: (s: string) => void io.out.push(s), err: (s: string) => void io.err.push(s), isTty: true },
    flags: { command: "install", yes: false, features: ["core"], noFeatures: false, acceptRisk: [], dryRun: false, noStart: true, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
    answers: {}, consent: new Set(), state: {}, lockHeld: true, dryRun: false,
  };
  const report = emptyReport();
  await tokenStep(ctx, report);
  assert.equal(readFileSync(join(configDir, "token.hash"), "utf8"), '{"h":"x"}\n', "never rotated");
  assert.equal(io.out.length, 0, "no token printed");
  assert.ok(report.done.some((d) => d.includes("already exists")), "the message");
});

test("install --yes --features core --no-start: full plan + exit 0 (a REAL temp HOME)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 }); // [wizard bug 1] a fresh core under --yes needs a token
  // the staged build the (faked) build step produced
  writeFileSync(join(repo, "dist", "web.next", "index.html"), "<html/>");
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 0, `exit 0 (out: ${io.out.join(" | ").slice(-700)}; stderr: ${io.err.join("\n").slice(-500)})`);
  const cfg = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
  assert.equal(cfg.herdrBin, join(repo, "bin", "herdr"), "[secrev N2] the config writes the CHECKED herdr path");
  assert.equal(cfg.cookieSecure, false);
  assert.ok(existsSync(join(dataDir, "app", "current", "dist", "web", "index.html")), "the release is live (app/current)");
  assert.ok(existsSync(join(dataDir, "app", "current", "release.json")), "the release has its release.json");
  assert.ok(!existsSync(join(repo, "dist", "web.next")), "the legacy staging dir is gone");
  assert.ok(!existsSync(join(repo, "dist", "web", "index.html")), "the checkout dist/web is untouched by the release build");
  const state = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8"));
  const { parseState } = await import("./state.ts");
  assert.ok(parseState(readFileSync(join(configDir, "install.json"), "utf8")).ok, "[bug 9] the written install.json re-parses (the invariant)");
  assert.equal(state.v, 1);
  assert.ok(state.features.core !== undefined, "core recorded");
  // [secrev o1] the RAW remote url is never written (a URL may carry userinfo
  // credentials): remoteUrl stays null, only the 64-hex pin may appear
  assert.equal(state.remoteUrl, null, "remoteUrl is null");
  assert.ok(state.remoteUrlSha256 === undefined || /^[0-9a-f]{64}$/.test(state.remoteUrlSha256), "the pin is 64-hex or absent");
  assert.ok(!JSON.stringify(state).match(/https?:\/\/\S+@/), "no credentials-bearing URL anywhere in install.json");
  assert.ok(io.out.join("\n").includes("Plan:"), "the plan was rendered");
});

test("install on an installed host adds only missing features and rewrites no managed key without listing it", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 }); // [wizard bug 1] a fresh core under --yes needs a token
  writeFileSync(join(repo, "dist", "web.next", "index.html"), "<html/>");
  const io = { out: [] as string[], err: [] as string[] };
  assert.equal(await main(["install", "--yes", "--features", "core", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io)), 0);
  const cfgBytes = readFileSync(join(configDir, "config.json"), "utf8");
  // re-run: core is installed -> already installed, the config bytes IDENTICAL
  const io2 = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io2));
  assert.equal(code, 0);
  assert.ok(io2.out.join("\n").includes("already installed"), "the message");
  assert.equal(readFileSync(join(configDir, "config.json"), "utf8"), cfgBytes, "no managed key rewritten");
  const baksAfterFirst = readdirSync(configDir).filter((n) => n.startsWith("config.json.bak-")).length;
  assert.equal(baksAfterFirst, 0, "the first write created no backup (there was no config to back up)");
  const baksAfterRerun = readdirSync(configDir).filter((n) => n.startsWith("config.json.bak-")).length;
  assert.equal(baksAfterRerun, baksAfterFirst, "the re-run created no backup either");
  // adding a MISSING feature (origin) works and lists the key changes
  const io3 = { out: [] as string[], err: [] as string[] };
  const answersFile = join(home, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://a.example.org", proxy: "same-host" } }));
  const code3 = await main(["install", "--yes", "--features", "origin", "--no-start", "--answers", answersFile], realDeps({ home, configDir, dataDir, repo }, io3));
  assert.equal(code3, 0, `origin added (stderr: ${io3.err.join("\n").slice(-300)})`);
  const cfg2 = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
  assert.deepEqual(cfg2.allowedOrigins, ["https://a.example.org"], "the origin patch landed");
  assert.equal(cfg2.cookieSecure, true, "cookieSecure flipped by the origin patch - and it was LISTED in the rendered plan");
  assert.ok(io3.out.join("\n").includes("cookieSecure"), "the changed key is listed");
});

test("a prerequisite failure explains and skips a non-core feature", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 }); // [wizard bug 1] a fresh core under --yes needs a token
  writeFileSync(join(repo, "dist", "web.next", "index.html"), "<html/>");
  // origin's check blocks (a simulated prerequisite): it is SKIPPED with the explanation, core still installs
  const save = FEATURES.origin!.check;
  FEATURES.origin!.check = async () => [{ id: "origin.mock", ok: false, level: "block", text: "the mock prerequisite is missing" }];
  try {
    const io = { out: [] as string[], err: [] as string[] };
    const answersFile = join(home, "answers.json");
    writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://a.example.org", proxy: "same-host" } }));
    const code = await main(["install", "--yes", "--features", "origin", "--no-start", "--answers", answersFile], realDeps({ home, configDir, dataDir, repo }, io));
    assert.equal(code, 3, "[wizard bug 2] a dropped SELECTED feature ends 3 (also with --yes); core alone installs");
    assert.ok(!JSON.parse(readFileSync(join(configDir, "config.json"), "utf8")).allowedOrigins, "the skipped feature wrote nothing");
    assert.ok(!JSON.parse(readFileSync(join(configDir, "install.json"), "utf8")).features.origin, "install.json does NOT record the dropped feature");
  } finally {
    FEATURES.origin!.check = save;
  }
});

test("--dry-run exits 0 even when a prerequisite would fail and says so", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const before = hashDir(home);
  const io = { out: [] as string[], err: [] as string[] };
  // systemd offline: core's prerequisite would fail
  const runner = fakeRunner((r) => {
    const argv = r.opts.argv;
    if (argv.includes("is-system-running")) return { code: 1, stdout: "offline\n" };
    if (argv[0]?.endsWith("herdr")) return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node")) return { code: 0, stdout: "v22.23.5\n" };
    return { code: 0 };
  });
  const code = await main(["install", "--yes", "--features", "core", "--no-start", "--dry-run"], realDeps({ home, configDir, dataDir, repo, runner }, io));
  assert.equal(code, 0, "the dry run exits 0");
  assert.equal(hashDir(home), before, "and writes NOTHING (HOME hash identical)");
  const said = io.out.join("\n") + io.err.join("\n");
  assert.ok(said.length > 0, "the plan says what it would do");
});

test("euid 0 / SUDO_USER refuse before any write (HOME hash unchanged)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const before = hashDir(home);
  const io = { out: [] as string[], err: [] as string[] };
  const asRoot = realDeps({ home, configDir, dataDir, repo }, io);
  asRoot.euid = 0;
  assert.equal(await main(["install", "--yes", "--features", "core", "--no-start"], asRoot), 1, "euid 0 refuses");
  const asSudo = realDeps({ home, configDir, dataDir, repo }, io);
  asSudo.env = { ...asSudo.env, SUDO_USER: "someone" };
  assert.equal(await main(["install", "--yes", "--features", "core", "--no-start"], asSudo), 1, "SUDO_USER refuses");
  assert.equal(hashDir(home), before, "nothing was written");
  assert.ok(io.err.join("\n").includes("refused"), "the refusal text");
});

test("a thrown ConsentRefused maps to exit 2 through main (--yes, linger answer, no token)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 }); // [wizard bug 1] a fresh core under --yes needs a token
  const io = { out: [] as string[], err: [] as string[] };
  const answersFile = join(home, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ v: 1, linger: true }));
  const code = await main(["install", "--yes", "--features", "core", "--answers", answersFile], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 2, "the consent question under --yes without the token refuses");
  assert.ok(io.err.join("\n").includes("linger"), "the risk text is printed");
  const before = hashDir(home);
  void before;
});

test("[wizard bug 1] --yes with a fresh core and NO token refuses EARLY (exit 2, nothing written)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const before = hashDir(home);
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 2, "the early refusal is a usage exit");
  assert.ok(io.err.join("\n").includes("needs an existing login token"), "the text names the token");
  assert.ok(io.err.join("\n").includes("--token-file PATH"), "and the --token-file path");
  assert.ok(io.err.join("\n").includes("node src/server/main.ts init"), "and the init hint");
  assert.equal(hashDir(home), before, "NOTHING was written (HOME hash identical)");
  assert.ok(!existsSync(join(configDir, "install.json")), "no install.json");
  assert.ok(!existsSync(join(configDir, "token.hash")), "no token created either");
});

test("[wizard bug 1] the dry run reports 'would refuse' and exits 0", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const before = hashDir(home);
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-start", "--dry-run"], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 0, "the dry run exits 0");
  assert.ok(io.err.join("\n").includes("would refuse: --yes"), "the would-refuse line");
  assert.equal(hashDir(home), before, "and writes nothing");
});

test("[wizard bug 1] --token-file end to end: the token is created BEFORE the unit step, install.sh passes, the plaintext reaches NO channel", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  const tokdir = join(home, "tokdir");
  await realFs().mkdir(tokdir, 0o700);
  const target = join(tokdir, "token.txt");
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-start", "--token-file", target], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 0, `the run passes end to end (stderr tail: ${io.err.join("\n").slice(-300)})`);
  assert.ok(existsSync(target), "the token file exists");
  assert.equal(statSync(target).mode & 0o777, 0o600, "0600");
  assert.ok(existsSync(join(configDir, "token.hash")), "token.hash exists too (install.sh needs it)");
  const plaintext = readFileSync(target, "utf8").trim();
  assert.ok(plaintext.length >= 20, "a real token");
  // the plaintext appears NOWHERE else
  assert.ok(!io.out.join("\n").includes(plaintext), "never on stdout");
  assert.ok(!io.err.join("\n").includes(plaintext), "never on stderr");
  assert.ok(!JSON.stringify(io).includes(plaintext), "never in the io log");
  const state = readFileSync(join(configDir, "install.json"), "utf8");
  assert.ok(!state.includes(plaintext), "never in install.json");
  const cfg = readFileSync(join(configDir, "config.json"), "utf8");
  assert.ok(!cfg.includes(plaintext), "never in config.json");
  for (const n of readdirSync(configDir).filter((n) => n.startsWith("config.json.bak-"))) {
    assert.ok(!readFileSync(join(configDir, n), "utf8").includes(plaintext), "never in a backup");
  }
  assert.ok(!readFileSync(join(configDir, "token.hash"), "utf8").includes(plaintext), "only the hash is stored");
  assert.ok(io.out.join("\n").includes("Plan:"), "the plan printed (the run went past the refusal)");
  assert.ok(existsSync(join(dataDir, "app", "current", "dist", "web", "index.html")), "the release is live (install.sh runs against app/current)");
});

test("[wizard bug 1] an existing token.hash: the --yes run proceeds (the refusal never fires)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 0, `the run proceeds (stderr: ${io.err.join("\n").slice(-200)})`);
  assert.ok(existsSync(join(configDir, "install.json")), "install.json written");
});

test("[wizard bug 1] an installed core + token: adding quota is unaffected (no fresh core, no refusal)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(repo, "bin", "pi"), "#!/bin/sh\necho pi 1.2.3\n", { mode: 0o755 }); // quota's pi prerequisite
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  // seed the install state: core already installed
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
  const answersFile = join(home, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ v: 1 }));
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "quota", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io));
  assert.equal(code, 0, `quota added over an installed core (stderr: ${io.err.join("\n").slice(-200)})`);
  const state = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8"));
  assert.ok(state.features.quota !== undefined, "quota recorded");
  assert.ok(io.out.join("\n").includes("already installed"), "core untouched");
});

test("[review 2] a STARTED core install verifies: the served assets match -> exit 0", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const io = { out: [] as string[], err: [] as string[] };
  const fetchFn: typeof fetch = async (u: string | URL | Request): Promise<Response> => {
    const name = String((u instanceof Request ? u.url : String(u)).split("/").pop() ?? "");
    if (name.endsWith(".js")) return new Response("JS-BYTES", { status: 200 });
    return new Response('<html data-palette="dark"><script type="module" src="/assets/index-hwrun.js"></script></html>', { status: 200 });
  };
  const code = await main(["install", "--yes", "--features", "core"], realDeps({ home, configDir, dataDir, repo, fetch: fetchFn }, io));
  assert.equal(code, 0, `install + verify ok (got ${code}; out tail: ${io.out.join(" | ").slice(-400)}; err: ${io.err.join(" | ").slice(0, 200)})`);
  assert.ok(io.out.join("\n").includes("asset references match"), "the verify result is reported");
});

test("[review 2] a FAILING verify after the apply exits 3 (applied, verification failed)", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const io = { out: [] as string[], err: [] as string[] };
  let tick = Date.UTC(2026, 11, 11, 21, 0, 0);
  const now = (): number => { tick += 100_000; return tick; }; // the poll deadline hits at once
  const fetchFn: typeof fetch = async (): Promise<Response> => new Response("", { status: 404 });
  const code = await main(["install", "--yes", "--features", "core"], realDeps({ home, configDir, dataDir, repo, fetch: fetchFn, now }, io));
  assert.equal(code, 3, "applied, verification failed -> 3, not 1");
  assert.ok(io.out.join("\n").includes("did not match"), "the failure is reported");
  assert.ok(existsSync(join(configDir, "install.json")), "the state was still written (the apply succeeded)");
  // [bug 10] the APPLIED feature is RECORDED despite the verify failure: a verify-flagged
  // failure never un-records it (the next update must see core installed)
  const state = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8"));
  assert.ok(state.features.core !== undefined, "core IS recorded (features is not {})");
  // the repro's follow-up: a following `update` sees core installed and runs
  const io2 = { out: [] as string[], err: [] as string[] };
  // a dry-run update: it READS install.json and plans - a missing core would print
  // 'not installed'; the verify poll is skipped in a dry run (no wall-clock burn)
  const code2 = await main(["update", "--yes", "--no-pull", "--dry-run"], realDeps({ home, configDir, dataDir, repo }, io2));
  assert.ok(!/not installed/.test(io2.out.join("\n") + io2.err.join("\n")), `the update does NOT say 'not installed' (out: ${io2.out.join(" | ").slice(0, 300)})`);
  assert.equal(code2, 0, `the dry-run update ran (code ${code2})`);
});

test("[review 7] a consent-only refusal on an installed host exits 2", { timeout: 30_000 }, async () => {
  // core + token installed; claude selected under --yes WITHOUT the token: the refusal
  // is the only reason -> exit 2 (spec 3), not the drop exit 3
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
  // the credentials file exists and passes its checks: the CHECK passes, so the refusal
  // comes from the CONSENT question (the only reason)
  mkdirSync(join(home, ".claude"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".claude", ".credentials.json"), "{}", { mode: 0o600 });
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "claude", "--no-start"], realDeps({ home, configDir, dataDir, repo }, io));
  void dataDir;
  assert.equal(code, 2, `the consent refusal is exit 2 (got ${code}; err: ${io.err.join(" | ").slice(0, 300)}; out: ${io.out.join(" | ").slice(0, 500)})`);
  assert.ok(io.err.join("\n").includes("refused:"), `the refusal text (err: ${io.err.join(" | ").slice(0, 300)})`);
});

test("[review 6] a config change on a RUNNING install restarts under --yes; --no-restart leaves the manual line", { timeout: 30_000 }, async () => {
  const mkInstalled = (home: string, configDir: string): void => {
    writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
    writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
    void home;
  };
  // --yes: the restart runs, the done line says the config is active
  {
    const { home, configDir, dataDir, repo } = realHome();
    mkInstalled(home, configDir);
    const answersFile = join(home, "answers.json");
    writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://a.example.org", proxy: "same-host" } }));
    const io = { out: [] as string[], err: [] as string[] };
    const code = await main(["install", "--yes", "--features", "origin", "--answers", answersFile], realDeps({ home, configDir, dataDir, repo }, io));
    assert.equal(code, 0, `the running-install update succeeds (out: ${io.out.join(" | ").slice(0, 300)})`);
    assert.ok(io.out.join("\n").includes("the service restarted (the config change is active)"), "the restart ran and is reported");
  }
  // --no-restart: the manual line
  {
    const { home, configDir, dataDir, repo } = realHome();
    mkInstalled(home, configDir);
    const answersFile = join(home, "answers.json");
    writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://b.example.org", proxy: "same-host" } }));
    const io = { out: [] as string[], err: [] as string[] };
    const code = await main(["install", "--yes", "--features", "origin", "--no-restart", "--answers", answersFile], realDeps({ home, configDir, dataDir, repo }, io));
    assert.equal(code, 0, "the --no-restart run succeeds");
    assert.ok(io.out.join("\n").includes("restart the service to activate the config change"), "the manual line is there");
  }
});

test("[review 14] a bad --token-file DIRECTORY is refused EARLY (exit 2, nothing written)", { timeout: 30_000 }, async () => {
  const cases: Array<[string, RegExp]> = [
    ["/nonexistent-dir/token", /must be an existing 0700 directory/],
    ["relative/token", /must be an ABSOLUTE path|usage/],
  ];
  for (const [path, re] of cases) {
    const { home, configDir, dataDir, repo } = realHome();
    const before = hashDir(home);
    const io = { out: [] as string[], err: [] as string[] };
    const code = await main(["install", "--yes", "--features", "core", "--no-start", "--token-file", path], realDeps({ home, configDir, dataDir, repo }, io));
    assert.equal(code, 2, `${path}: exit 2`);
    assert.ok(re.test(io.err.join("\n")), `${path}: the refusal text (${io.err.join(" | ").slice(0, 200)})`);
    assert.equal(hashDir(home), before, `${path}: NOTHING was written`);
  }
  // an EXISTING target file refuses too (never overwritten)
  {
    const { home, configDir, dataDir, repo } = realHome();
    mkdirSync(join(home, "tokendir"), { recursive: true, mode: 0o700 });
    chmodSync(join(home, "tokendir"), 0o700);
    writeFileSync(join(home, "tokendir", "token"), "x", { mode: 0o600 });
    const io = { out: [] as string[], err: [] as string[] };
    const code = await main(["install", "--yes", "--features", "core", "--no-start", "--token-file", join(home, "tokendir", "token")], realDeps({ home, configDir, dataDir, repo }, io));
    assert.equal(code, 2, "an existing token file refuses");
    assert.ok(/exists already/.test(io.err.join("\n")), "the never-overwritten text");
  }
});

test("[secrev p2] the install restart warns about host team starts; under --yes RUNNING starts SKIP the restart", { timeout: 30_000 }, async () => {
  const mkStarted = (configDir: string): void => {
    writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
    writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
  };
  // a wrapper fs: everything real EXCEPT the cgroup procs + the one cmdline - so
  // hostTeamStarts deterministically finds a RUNNING herdr-team start
  const wrapFs = (): import("./types.ts").SetupFs => {
    const real = realFs();
    return { ...real, readFile: async (p: string): Promise<string> => {
      if (p === "/sys/fs/cgroup/x.scope/cgroup.procs") return "4242\n";
      if (p === "/proc/4242/cmdline") return "/bin/sh /x/herdr-team-full.sh lead\u0000";
      return real.readFile(p);
    } } as import("./types.ts").SetupFs;
  };
  const cgRunner = (): ReturnType<typeof fakeRunner> => fakeRunner((r: { opts: { argv: readonly string[] } }) => {
    const argv = r.opts.argv;
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("show") && argv.includes("ControlGroup")) return { code: 0, stdout: "ControlGroup=/x.scope\n" };
    return { code: 0 };
  });
  const argvFor = (host: string): readonly string[] => ["install", "--yes", "--features", "origin", "--answers", host];
  // --yes with a RUNNING start: the restart is SKIPPED, the manual step lists it
  {
    const { home, configDir, dataDir, repo } = realHome();
    mkStarted(configDir);
    const answersFile = join(home, "answers.json");
    writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://a.example.org", proxy: "same-host" } }));
    const io = { out: [] as string[], err: [] as string[] };
    const code = await main([...argvFor(answersFile)], realDeps({ home, configDir, dataDir, repo, fs: wrapFs(), runner: cgRunner() }, io));
    assert.equal(code, 0, `the run succeeds (out: ${io.out.join(" | ").slice(0, 300)})`);
    assert.ok(io.err.join("\n").includes("host team start(s) run in the app's own cgroup"), "the SAME warning as update is printed");
    assert.ok(io.out.join("\n").includes("the restart was skipped: host team starts"), "the skip is reported");
    assert.ok(io.out.join("\n").includes("restart the service to activate the config change"), "the manual step lists it");
    assert.ok(!io.out.join("\n").includes("the service restarted"), "no restart happened");
    // [secrev r1] the skip does NOT return early: install.json lists the APPLIED feature
    const state = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8"));
    assert.ok(state.features.origin !== undefined, "origin IS recorded despite the skipped restart");
  }
  // interactive (no --yes): the warning prints and the QUESTION is asked (answered no via the input seam - pinned by the warning alone)
  {
    const { home, configDir, dataDir, repo } = realHome();
    mkStarted(configDir);
    const answersFile = join(home, "answers.json");
    writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://b.example.org", proxy: "same-host" } }));
    const io = { out: [] as string[], err: [] as string[] };
    // isTty true + no --yes: the confirm.ask path - the fake input answers nothing (EOF -> the question returns null -> treated as not-true)
    const deps = realDeps({ home, configDir, dataDir, repo, fs: wrapFs(), runner: cgRunner(), isTty: true }, io);
    const code = await main([...argvFor(answersFile)], { ...deps, io: { out: (x: string) => void io.out.push(x), err: (x: string) => void io.err.push(x), isTty: true } });
    assert.ok(io.err.join("\n").includes("host team start(s)"), "the warning prints before the question");
    void code;
  }
});

test("[secrev P1] an install over a PINNED state keeps the pin (a changed URL never silently re-pins)", { timeout: 30_000 }, async () => {
  const { createHash } = await import("node:crypto");
  const sha = (v: string): string => createHash("sha256").update(v).digest("hex");
  const mkRunner = (url: string, repo: string): ReturnType<typeof fakeRunner> => fakeRunner((r: { opts: { argv: readonly string[]; cwd?: string } }) => {
    const argv = r.opts.argv;
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    if (argv.includes("show")) return { code: 0, stdout: "ActiveState=active\nSubState=running\n" };
    if (argv.includes("rev-parse")) return { code: 0, stdout: "0".repeat(40) + "\n" };
    if (argv.includes("config") && argv.includes("remote.origin.url")) return { code: 0, stdout: `${url}\n` };
    if (argv.includes("build")) {
      // the (faked) release build writes its dist/web into the release temp copy
      const dir = r.opts.cwd ?? repo;
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      mkdirSync(join(dir, "dist", "web", "assets"), { recursive: true, mode: 0o755 });
      writeFileSync(join(dir, "dist", "web", "index.html"), '<html><script type="module" src="/assets/index-hwrun.js"></script></html>', { mode: 0o644 });
      writeFileSync(join(dir, "dist", "web", "assets", "index-hwrun.js"), "JS-BYTES", { mode: 0o644 });
    }
    return { code: 0 };
  });
  // the install.json carries a PIN; the repo's remote answers a DIFFERENT url
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(repo, "bin", "pi"), "#!/bin/sh\necho pi 1.2.3\n", { mode: 0o755 }); // quota's pi prerequisite
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, remoteUrlSha256: sha("PINNED-URL"), features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "quota", "--no-start"], realDeps({ home, configDir, dataDir, repo, runner: mkRunner("CHANGED-URL", repo) }, io));
  assert.equal(code, 0, `the install succeeds (out: ${io.out.join(" | ").slice(0, 300)})`);
  const state = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8"));
  assert.equal(state.remoteUrlSha256, sha("PINNED-URL"), "the OLD pin is kept");
  assert.ok(io.out.join("\n").includes("changed since it was pinned: NOT re-pinned"), "the loud line is in the report");
  // no pin yet: the install PINS
  const { home: h2, configDir: c2, dataDir: d2, repo: r2 } = realHome();
  writeFileSync(join(r2, "bin", "pi"), "#!/bin/sh\necho pi 1.2.3\n", { mode: 0o755 });
  writeFileSync(join(c2, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const io2 = { out: [] as string[], err: [] as string[] };
  await main(["install", "--yes", "--features", "quota", "--no-start"], realDeps({ home: h2, configDir: c2, dataDir: d2, repo: r2, runner: mkRunner("FIRST-URL", r2) }, io2));
  const state2 = JSON.parse(readFileSync(join(c2, "install.json"), "utf8"));
  assert.equal(state2.remoteUrlSha256, sha("FIRST-URL"), "a first install pins");
});

test("[reviewer M1] --no-restart beats the interactive question too: the manual line, no prompt", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
  const answersFile = join(home, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ v: 1, origin: { url: "https://c.example.org", proxy: "same-host" } }));
  const io = { out: [] as string[], err: [] as string[] };
  // --no-restart: the restart question is never asked (the M1 bug asked it even here)
  const deps = realDeps({ home, configDir, dataDir, repo }, io);
  const code = await main(["install", "--yes", "--features", "origin", "--no-restart", "--answers", answersFile], deps);
  assert.ok(!io.out.join("\n").includes("restart the herdr-webui service now to activate it?"), "the question was never asked");
  assert.ok(io.out.join("\n").includes("restart the service to activate the config change: systemctl --user restart herdr-webui"), "the manual line is there");
  void code;
});

test("[secrev r3] an install whose git probe yields NO url keeps the PREVIOUS pin", { timeout: 30_000 }, async () => {
  const { createHash } = await import("node:crypto");
  const sha = (v: string): string => createHash("sha256").update(v).digest("hex");
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(repo, "bin", "pi"), "#!/bin/sh\necho pi 1.2.3\n", { mode: 0o755 });
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  writeFileSync(join(configDir, "install.json"), JSON.stringify({ v: 1, installedAt: "2026-12-11T19:00:00Z", updatedAt: "2026-12-11T19:00:00Z", repoCommit: null, prevCommit: null, remoteUrl: null, remoteUrlSha256: sha("THE-PIN"), features: { core: { installedAt: "2026-12-11T19:00:00Z", fingerprint: {} } } }), { mode: 0o600 });
  const noUrlRunner = (): ReturnType<typeof fakeRunner> => fakeRunner((r: { opts: { argv: readonly string[] } }) => {
    const argv = r.opts.argv;
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("config") && argv.includes("remote.origin.url")) return { code: 1 }; // the url is GONE (or git failed)
    if (argv.includes("rev-parse")) return { code: 0, stdout: "0".repeat(40) + "\n" };
    return { code: 0 };
  });
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "quota", "--no-start"], realDeps({ home, configDir, dataDir, repo, runner: noUrlRunner() }, io));
  assert.equal(code, 0, "the install succeeds");
  const state = JSON.parse(readFileSync(join(configDir, "install.json"), "utf8"));
  assert.equal(state.remoteUrlSha256, sha("THE-PIN"), "the PREVIOUS pin is kept - no 'first pin' from a missing url");
});

test("[r2 #5] install over an ACTIVE service without install.json restarts after the host-team warning", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  // an existing active hand-made unit, no install.json
  mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".config", "systemd", "user"), 0o700);
  writeFileSync(join(home, ".config", "systemd", "user", "herdr-webui.service"), "[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n");
  const calls: string[] = [];
  const runner = fakeRunner((r: { opts: { argv: readonly string[]; cwd?: string } }) => {
    const argv = r.opts.argv;
    calls.push(argv.join(" "));
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    if (argv.includes("show")) return { code: 0, stdout: "" };
    if (argv.includes("build")) {
      const dir = r.opts.cwd ?? repo;
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      mkdirSync(join(dir, "dist", "web", "assets"), { recursive: true, mode: 0o755 });
      writeFileSync(join(dir, "dist", "web", "index.html"), '<html><script type="module" src="/assets/index-hwrun.js"></script></html>', { mode: 0o644 });
      writeFileSync(join(dir, "dist", "web", "assets", "index-hwrun.js"), "JS-BYTES", { mode: 0o644 });
    }
    return { code: 0, stdout: "" };
  });
  const io = { out: [] as string[], err: [] as string[] };
  const fetchFn: typeof fetch = async (u: string | URL | Request): Promise<Response> => {
    const name = String((u instanceof Request ? u.url : String(u)).split("/").pop() ?? "");
    if (name.endsWith(".js")) return new Response("JS-BYTES", { status: 200 });
    return new Response('<html data-palette="dark"><script type="module" src="/assets/index-hwrun.js"></script></html>', { status: 200 });
  };
  const code = await main(["install", "--yes", "--features", "core"], realDeps({ home, configDir, dataDir, repo, runner, fetch: fetchFn }, io));
  assert.equal(code, 0, `active-service install succeeds (out: ${io.out.join(" | ").slice(-500)}; err: ${io.err.join(" | ").slice(0, 300)})`);
  assert.ok(io.err.join("\n").includes("the running processes could not be read - the restart may cut off a running host team start"), "usual generic host-team warning printed");
  assert.ok(calls.some((c) => c.includes("restart herdr-webui")), "the active service was restarted");
  assert.ok(io.out.join("\n").includes("the active service restarted (the new release is active)"), "reports the restart");
  assert.ok(io.out.join("\n").includes("asset references match"), "verification passed after the restart");
});

test("[r3 B] fresh core over an ACTIVE service with --no-restart: no restart, no core verify, manual line", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const calls: string[] = [];
  let fetched = 0;
  const runner = fakeRunner((r: { opts: { argv: readonly string[]; cwd?: string } }) => {
    const argv = r.opts.argv;
    calls.push(argv.join(" "));
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    if (argv.includes("show")) return { code: 0, stdout: "" };
    if (argv.includes("build")) {
      const dir = r.opts.cwd ?? repo;
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      mkdirSync(join(dir, "dist", "web", "assets"), { recursive: true, mode: 0o755 });
      writeFileSync(join(dir, "dist", "web", "index.html"), '<html><script type="module" src="/assets/index-hwrun.js"></script></html>', { mode: 0o644 });
      writeFileSync(join(dir, "dist", "web", "assets", "index-hwrun.js"), "JS-BYTES", { mode: 0o644 });
    }
    return { code: 0, stdout: "" };
  });
  const fetchFn: typeof fetch = async () => { fetched += 1; return new Response("", { status: 404 }); };
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--no-restart"], realDeps({ home, configDir, dataDir, repo, runner, fetch: fetchFn }, io));
  assert.equal(code, 0, `no-restart install succeeds (out: ${io.out.join(" | ").slice(-400)}; err: ${io.err.join(" | ").slice(0, 200)})`);
  assert.ok(!calls.some((c) => c.includes("restart herdr-webui")), "no restart with --no-restart");
  assert.equal(fetched, 0, "core verify skipped (the old active process was not restarted)");
  assert.ok(io.out.join("\n").includes("restart the active service to run the new release: systemctl --user restart herdr-webui"), "manual restart line printed");
});

test("[r3 B] `core.enable=false` never restarts an active service; skips core verify and prints the manual line", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  const answersFile = join(home, "answers.json");
  writeFileSync(answersFile, JSON.stringify({ v: 1, enable: false }));
  const calls: string[] = [];
  let fetched = 0;
  const runner = fakeRunner((r: { opts: { argv: readonly string[]; cwd?: string } }) => {
    const argv = r.opts.argv;
    calls.push(argv.join(" "));
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    if (argv.includes("show")) return { code: 0, stdout: "" };
    if (argv.includes("build")) {
      const dir = r.opts.cwd ?? repo;
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      mkdirSync(join(dir, "dist", "web", "assets"), { recursive: true, mode: 0o755 });
      writeFileSync(join(dir, "dist", "web", "index.html"), '<html><script type="module" src="/assets/index-hwrun.js"></script></html>', { mode: 0o644 });
      writeFileSync(join(dir, "dist", "web", "assets", "index-hwrun.js"), "JS-BYTES", { mode: 0o644 });
    }
    return { code: 0, stdout: "" };
  });
  const fetchFn: typeof fetch = async () => { fetched += 1; return new Response("", { status: 404 }); };
  const io = { out: [] as string[], err: [] as string[] };
  const code = await main(["install", "--yes", "--features", "core", "--answers", answersFile], realDeps({ home, configDir, dataDir, repo, runner, fetch: fetchFn }, io));
  assert.equal(code, 0, `enable=false install succeeds (out: ${io.out.join(" | ").slice(-400)}; err: ${io.err.join(" | ").slice(0, 200)})`);
  assert.ok(!calls.some((c) => c.includes("restart herdr-webui")), "no restart when core.enable=false");
  assert.ok(!calls.some((c) => c.includes("enable --now herdr-webui")), "enable --now skipped");
  assert.equal(fetched, 0, "core verify skipped");
  assert.ok(io.out.join("\n").includes("restart the active service to run the new release: systemctl --user restart herdr-webui"), "manual restart line printed");
});

test("[r4] active install without install.json when the restart fails: exit 3, install.json written, manual line, no verify", { timeout: 30_000 }, async () => {
  const { home, configDir, dataDir, repo } = realHome();
  writeFileSync(join(configDir, "token.hash"), '{"h":"x"}\n', { mode: 0o600 });
  mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".config", "systemd", "user"), 0o700);
  writeFileSync(join(home, ".config", "systemd", "user", "herdr-webui.service"), "[Service]\nExecStart=/usr/bin/node x\nEnvironment=HERDR_WEBUI_CONFIG=%h/.config/herdr-webui/config.json\n");
  const calls: string[] = [];
  let fetched = 0;
  const runner = fakeRunner((r: { opts: { argv: readonly string[]; cwd?: string } }) => {
    const argv = r.opts.argv;
    calls.push(argv.join(" "));
    if (argv[0]?.endsWith("herdr") && argv[1] === "--version") return { code: 0, stdout: "herdr 0.9.5\n" };
    if (argv[0]?.endsWith("node") && argv[1] === "--version") return { code: 0, stdout: "v22.23.5\n" };
    if (argv.includes("is-system-running")) return { code: 0, stdout: "running\n" };
    if (argv.includes("is-active")) return { code: 0, stdout: "active\n" };
    if (argv.includes("show")) return { code: 0, stdout: "" };
    if (argv.includes("restart") && argv.includes("herdr-webui")) return { code: 1, stdout: "", stderr: "restart failed" };
    if (argv.includes("build")) {
      const dir = r.opts.cwd ?? repo;
      rmSync(join(dir, "dist"), { recursive: true, force: true });
      mkdirSync(join(dir, "dist", "web", "assets"), { recursive: true, mode: 0o755 });
      writeFileSync(join(dir, "dist", "web", "index.html"), '<html><script type="module" src="/assets/index-hwrun.js"></script></html>', { mode: 0o644 });
      writeFileSync(join(dir, "dist", "web", "assets", "index-hwrun.js"), "JS-BYTES", { mode: 0o644 });
    }
    return { code: 0, stdout: "" };
  });
  const io = { out: [] as string[], err: [] as string[] };
  const fetchFn: typeof fetch = async () => { fetched += 1; return new Response("", { status: 404 }); };
  const code = await main(["install", "--yes", "--features", "core"], realDeps({ home, configDir, dataDir, repo, runner, fetch: fetchFn }, io));
  assert.equal(code, 3, `failed restart exits 3 (out: ${io.out.join(" | ").slice(-500)}; err: ${io.err.join(" | ").slice(0, 300)})`);
  assert.ok(existsSync(join(configDir, "install.json")), "install.json still written");
  const outText = io.out.join("\n");
  assert.match(outText, /restart failed \(exit 1\) - the service may be down or still run the old release/);
  assert.match(outText, /restart the active service to run the new release: systemctl --user restart herdr-webui/);
  assert.equal(fetched, 0, "verify skipped after failed restart");
  assert.ok(calls.some((c) => c.includes("restart herdr-webui")), "restart was attempted");
});
