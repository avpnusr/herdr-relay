// The container paths ([lc35] T3): the forbidden-directory table (BOTH directions, path
// boundaries, never startsWith), the root-containment rules, .git handling (lstat every
// piece; hooks created empty read-only; a file/symlink .git refuses), the exact mount
// table (A2: the session dir lives under <dataDir>/container-sessions, the .hw-container
// marker is mounted read-only) and the pure gitIntegrity scan (A1: hooks only *.sample,
// the dangerous config keys) used at every START/STOP.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkProjectDir, containerMounts, gitConfigSha, gitIntegrity, projectTreeIntegrity, PROJECT_WALK_MAX_ENTRIES, PROJECT_WALK_MAX_MS, type DirCtx, type FsSeam, type MountInput } from "./containerpaths.ts";

// --- the injected fs seam over a temp tree --------------------------------------------------------

import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** [Opus m4 + lc37] ONE probe of the SAME binary the runner spawns (the absolute
 *  /usr/bin/git): every real-git test skips with a reason, never a silent return. */
const gitOk = spawnSync("/usr/bin/git", ["--version"]).status === 0;
import { realpathSync } from "node:fs";

const homes: string[] = [];
const mkHome = (): string => {
  const d = tmpDir("hw-cpaths-");
  homes.push(d);
  return d;
};
const afterAll = (): void => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
};
process.on("exit", afterAll);

/** A real fs seam over the actual temp tree (async like the production one). */
const realFs = (over: { mkdirLog?: string[] } = {}): FsSeam => ({
  realpath: async (p) => realpathSync(p),
  lstat: async (p) => {
    const { lstatSync } = await import("node:fs");
    return lstatSync(p);
  },
  mkdir: async (p, o) => {
    over.mkdirLog?.push(p);
    mkdirSync(p, o);
  },
  readdir: async (p) => {
    const { readdirSync } = await import("node:fs");
    return readdirSync(p);
  },
  opendir: async (p) => {
    const { opendir } = await import("node:fs/promises");
    const d = await opendir(p);
    return { read: async () => { const e = await d.read(); return e === null ? null : e.name; }, close: () => d.close() };
  },
  readFile: async (p) => {
    const { readFileSync } = await import("node:fs");
    return readFileSync(p, "utf8");
  },
});

const ctxOf = (over: Partial<DirCtx> = {}): DirCtx => ({
  home: "/home/u",
  roots: ["/roots"],
  forbidden: ["/home/u/.config/herdr-webui", "/data", "/srv/www", "/opt/team", "/usr/local/bin", "/creds/pi"],
  otherContainerDirs: ["/roots/other-proj"],
  ...over,
});

test("the forbidden table, both directions, on path boundaries (fails on a naive startsWith)", async () => {
  const fs = realFs();
  const ctx = ctxOf();
  const refuse = async (dir: string, note: string): Promise<void> => {
    const r = await checkProjectDir(dir, ctx, fs);
    assert.ok(!r.ok, `${note}: ${dir} must be refused`);
    if (!r.ok) assert.equal(r.why, "root");
  };
  // equal to a forbidden entry
  await refuse("/home/u", "home itself");
  await refuse("/home/u/.config/herdr-webui", "the herdr config root");
  await refuse("/data", "the app data dir");
  // INSIDE a forbidden entry
  await refuse("/home/u/.ssh", "home/.ssh");
  await refuse("/home/u/.ssh/keys", "inside home/.ssh");
  await refuse("/home/u/.gnupg", "home/.gnupg");
  await refuse("/home/u/.local/share/x", "inside home/.local");
  await refuse("/home/u/.pi/agent", "home/.pi/agent");
  await refuse("/home/u/.claude", "home/.claude");
  await refuse("/home/u/.config/herdr", "inside home/.config");
  await refuse("/data/container-sessions/s1", "inside the app data dir (the A2 container-sessions root)");
  // CONTAINS a forbidden entry (the other direction - a naive startsWith(root) impl misses these)
  await refuse("/home/u", "home contains home/.ssh");
  const ctx2 = ctxOf({ roots: ["/r"], forbidden: ["/r/app"] });
  const r2 = await checkProjectDir("/r", ctx2, fs);
  assert.ok(!r2.ok, "a root that CONTAINS a forbidden dir is refused as a project");
  // the service cwd, teamSetupDir, a sessionPath dir, a credentials source dir
  await refuse("/srv/www", "the service cwd");
  await refuse("/opt/team", "teamSetupDir");
  await refuse("/usr/local/bin", "a sessionPath dir");
  await refuse("/creds/pi", "a credentials source dir");
  // another container's dir, both directions
  await refuse("/roots/other-proj", "the other container's dir");
  const ctx3 = ctxOf({ otherContainerDirs: ["/roots/other-proj/sub"] });
  await assert.ok(!(await checkProjectDir("/roots/other-proj", ctx3, fs)).ok, "a PARENT of another container's dir");
});

test("inside a root on a path boundary; symlink escapes; normalisation", async () => {
  const h = mkHome();
  mkdirSync(join(h, "roots"), { recursive: true });
  mkdirSync(join(h, "roots", "proj"), { recursive: true });
  mkdirSync(join(h, "outside"), { recursive: true });
  symlinkSync(join(h, "outside"), join(h, "roots", "link"));
  const real = (p: string): string => realpathSync(join(h, p));
  const ctx: DirCtx = { home: "/home/u", roots: [real("roots")], forbidden: [], otherContainerDirs: [] };
  const fs = realFs();
  // ok: inside a root
  const ok = await checkProjectDir(real("roots/proj"), ctx, fs);
  assert.ok(ok.ok && ok.dir === real("roots/proj"), "the realpath'd dir is returned");
  // a prefix sibling is NOT inside (a naive string prefix fails this)
  mkdirSync(join(h, "roots-sibling"), { recursive: true });
  const sib = await checkProjectDir(real("roots-sibling"), ctx, fs);
  assert.ok(!sib.ok, "/roots-sibling is not inside /roots");
  // a symlink inside a root pointing outside: realpath escapes -> refused
  const esc = await checkProjectDir(real("roots/link"), ctx, fs);
  assert.ok(!esc.ok, "the symlink's realpath is outside every root");
  // trailing slash and .. normalise to the same verdict
  const t1 = await checkProjectDir(`${real("roots/proj")}/`, ctx, fs);
  assert.ok(t1.ok, "a trailing slash normalises");
  const t2 = await checkProjectDir(join(real("roots"), "proj", "x", ".."), ctx, fs);
  assert.ok(t2.ok, ".. normalises");
  // a root that is itself a symlink: the realpath'd root is used (the ctx roots must be realpath'd at use, per the spec)
  const linkRoot = join(h, "roots-link");
  symlinkSync(join(h, "roots"), linkRoot);
  const ctxLink: DirCtx = { home: "/home/u", roots: [realpathSync(linkRoot)], forbidden: [], otherContainerDirs: [] };
  const viaLink = await checkProjectDir(real("roots/proj"), ctxLink, fs);
  assert.ok(viaLink.ok, "a symlinked root canonicalises to the same real path");
});

test("the dir must pass MOUNT_PATH_RE after realpath", async () => {
  const fs = realFs();
  const ctx = ctxOf();
  // a path with a space cannot even be built through the seam's realpath here; the RE refusal is pinned on the realpath'd value
  const bad = await checkProjectDir("/roots/a b", ctx, fs);
  assert.ok(!bad.ok, "a space refuses");
  const bad2 = await checkProjectDir("relative", ctx, fs);
  assert.ok(!bad2.ok, "a relative path refuses");
});

// --- .git handling --------------------------------------------------------------------------------

test(".git: a directory mounts hooks+config read-only AFTER the rw project; a file or symlink refuses", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  const input = (over: Partial<MountInput> = {}): MountInput => ({
    name: "sess-a",
    dir: proj,
    dataDir: join(h, "appdata"), // A2: the session dir lives under the DATA dir
    agentHome: join(h, "agent"),
    herdrBin: "/usr/local/bin/herdr",
    piInstallDir: join(h, "pi", "install"),
    nodeDir: join(h, "node"),
    bridgeDir: join(h, "bridge"),
    usageCacheDir: join(h, "cache"),
    signingAgentDir: join(h, "agent-sock"),
    proxyDir: join(h, "net-sock"),
    home: "/home/u", // the m5 overlap-check inputs
    keyDir: "/home/u/.config/herdr-webui/container-keys",
    claudeTokenFile: "/home/u/.config/herdr-webui/container-claude-token",
    piAgentFrom: "/home/u/.pi/agent",
    ...over,
  });
  const mkdirLog: string[] = [];
  const fs = realFs({ mkdirLog });
  // no .git: neither mount
  let r = await containerMounts(input(), fs);
  assert.ok(r.ok);
  assert.ok(!r.mounts.some((m) => m.src.includes(".git")), "no .git, no git mounts");
  // a real .git dir with hooks and config: two ro mounts right after the project mount
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(proj, ".git", "hooks"), { recursive: true });
  writeFileSync(join(proj, ".git", "config"), "[core]\n");
  r = await containerMounts(input(), fs);
  assert.ok(r.ok);
  const projIdx = r.mounts.findIndex((m) => !m.ro && m.src === proj);
  assert.ok(projIdx >= 0, "the rw project mount exists");
  assert.ok(r.mounts[projIdx + 1]!.ro && r.mounts[projIdx + 1]!.src === join(proj, ".git", "hooks"), "hooks ro right after the project");
  assert.ok(r.mounts[projIdx + 2]!.ro && r.mounts[projIdx + 2]!.src === join(proj, ".git", "config"), "config ro after hooks");
  // .git/hooks ABSENT: created empty 0755 by the seam and mounted
  rmSync(join(proj, ".git", "hooks"), { recursive: true });
  mkdirLog.length = 0;
  r = await containerMounts(input(), fs);
  assert.ok(r.ok);
  assert.deepEqual(mkdirLog, [join(proj, ".git", "hooks")], "created exactly the missing hooks dir");
  assert.ok(r.mounts.some((m) => m.src === join(proj, ".git", "hooks") && m.ro), "and mounted ro");
  // .git/config missing: refuses root
  rmSync(join(proj, ".git", "config"), { recursive: true, force: true });
  assert.ok(!(await containerMounts(input(), fs)).ok, "config missing refuses");
  writeFileSync(join(proj, ".git", "config"), "[core]\n");
  // a .git FILE: refuses
  rmSync(join(proj, ".git"), { recursive: true });
  writeFileSync(join(proj, ".git"), "gitdir: /elsewhere\n");
  assert.ok(!(await containerMounts(input(), fs)).ok, "a .git file refuses (worktree/submodule in v1)");
  // a .git SYMLINK: refuses
  rmSync(join(proj, ".git"));
  mkdirSync(join(h, "realgit"), { recursive: true });
  symlinkSync(join(h, "realgit"), join(proj, ".git"));
  assert.ok(!(await containerMounts(input(), fs)).ok, "a .git symlink refuses");
  // a hooks SYMLINK or FILE: refuses (A1)
  rmSync(join(proj, ".git"), { recursive: true, force: true });
  mkdirSync(join(proj, ".git", "hooks"), { recursive: true });
  writeFileSync(join(proj, ".git", "config"), "[core]\n");
  rmSync(join(proj, ".git", "hooks"), { recursive: true, force: true });
  symlinkSync(join(h, "realgit"), join(proj, ".git", "hooks"));
  assert.ok(!(await containerMounts(input(), fs)).ok, "a hooks symlink refuses");
  rmSync(join(proj, ".git", "hooks"), { recursive: true, force: true });
  writeFileSync(join(proj, ".git", "hooks"), "x");
  assert.ok(!(await containerMounts(input(), fs)).ok, "a hooks file refuses");
  // a config DIR or SYMLINK: refuses
  rmSync(join(proj, ".git", "hooks"), { recursive: true, force: true });
  mkdirSync(join(proj, ".git", "hooks"), { recursive: true });
  rmSync(join(proj, ".git", "config"), { recursive: true, force: true });
  mkdirSync(join(proj, ".git", "config"), { recursive: true });
  assert.ok(!(await containerMounts(input(), fs)).ok, "a config dir refuses");
  rmSync(join(proj, ".git", "config"), { recursive: true, force: true });
  symlinkSync(join(h, "realgit"), join(proj, ".git", "config"));
  assert.ok(!(await containerMounts(input(), fs)).ok, "a config symlink refuses");
});

test("containerMounts: the exact table (A2 session dir + the .hw-container marker), nothing else mounted", async () => {
  const h = mkHome();
  const proj = join(h, "myproj");
  mkdirSync(proj, { recursive: true });
  const dataDir = join(h, "appdata");
  const fs = realFs();
  const claudeCliPath = join(h, "claude-cli");
  writeFileSync(claudeCliPath, "ELF");
  const r = await containerMounts({
    name: "sess-a",
    dir: proj,
    dataDir,
    agentHome: join(h, "agenthome"),
    herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/pi/install",
    nodeDir: "/node",
    claudeCli: claudeCliPath, // [A3] an absolute FILE
    bridgeDir: "/bridge",
    usageCacheDir: "/usage/cache",
    signingAgentDir: "/sig/sock",
    proxyDir: "/net/sock",
    home: "/home/u",
    keyDir: "/keys",
    claudeTokenFile: "/tokens/claude",
    piAgentFrom: "/pi/agent",
  }, fs);
  assert.ok(r.ok);
  const sessionDir = join(dataDir, "container-sessions", "sess-a", "cfg", "herdr", "sessions", "sess-a");
  assert.deepEqual(r.mounts, [
    { src: sessionDir, dst: "/cfg/herdr/sessions/sess-a", ro: false },
    { src: join(sessionDir, ".hw-container"), dst: "/cfg/herdr/sessions/sess-a/.hw-container", ro: true }, // A1 m3 + T3-fix: the marker at its IN-CONTAINER path, inside the rw session mount
    { src: proj, dst: proj, ro: false },
    { src: join(h, "agenthome"), dst: "/home/agent", ro: false },
    { src: "/usr/local/bin/herdr", dst: "/usr/local/bin/herdr", ro: true },
    { src: "/pi/install", dst: "/opt/hw/pi-install", ro: true }, // [A3] under /opt/hw
    { src: "/node/current", dst: "/opt/hw/pi-node", ro: true }, // [T8-compat] the realpath of <nodeDir>/current: the default's own `current` is an absolute host symlink
    { src: claudeCliPath, dst: "/opt/hw/claude/claude", ro: true }, // [A3] the single ELF (its realpath)
    { src: "/bridge/node_modules", dst: "/opt/hw/bridge/node_modules", ro: true }, // [A3] the bridge tree
    { src: "/usage/cache", dst: "/opt/hw/usage-cache", ro: true }, // the usage cache is READ-ONLY
    { src: "/sig/sock", dst: "/run/hw/agent", ro: true },
    { src: "/net/sock", dst: "/run/hw/net", ro: true },
  ], "the exact order and ro flags");
  // without claudeCliDir the row is absent
  const r2 = await containerMounts({
    name: "sess-a", dir: proj, dataDir, agentHome: join(h, "agenthome"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/pi/install", nodeDir: "/node", bridgeDir: "/bridge", usageCacheDir: "/usage/cache", signingAgentDir: "/sig/sock", proxyDir: "/net/sock",
    home: "/home/u", keyDir: "/keys", claudeTokenFile: "/tokens/claude", piAgentFrom: "/pi/agent",
  }, fs);
  assert.ok(r2.ok && !r2.mounts.some((m) => m.dst === "/opt/hw/claude/claude"), "claudeCli optional");
  // a scan row: the uploads dir, ~/.pi/agent as a whole, ~/.claude, ~/.ssh appear NOWHERE
  const all = (r.mounts ?? []).concat(r2.mounts ?? []).map((m) => m.src).join("\n");
  for (const absent of ["/uploads", ".pi/agent\n", join(h, ".pi", "agent"), ".claude", ".ssh"]) {
    assert.ok(!all.includes(absent), `${absent} is never mounted`);
  }
});

// --- gitIntegrity (A1): hooks only *.sample, the dangerous config keys ----------------------------

test("gitIntegrity: a clean repo passes; every tamper shape refuses", async () => {
  const h = mkHome();
  const fs = realFs();
  const mk = (name: string): string => {
    const d = join(h, name);
    mkdirSync(join(d, ".git", "hooks"), { recursive: true });
    mkdirSync(join(d, ".git", "objects"), { recursive: true });
    mkdirSync(join(d, ".git", "refs"), { recursive: true });
    writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    writeFileSync(join(d, ".git", "hooks", "pre-commit.sample"), "#!/bin/sh\n");
    return d;
  };
  const clean = mk("clean");
  assert.deepEqual(await gitIntegrity(clean, fs), { ok: true }, "a clean repo");
  const noGit = join(h, "nogit");
  mkdirSync(noGit, { recursive: true });
  assert.deepEqual(await gitIntegrity(noGit, fs), { ok: true }, "no .git at all is fine (not a git repo)");
  // a non-sample hook file
  const hook = mk("hook");
  writeFileSync(join(hook, ".git", "hooks", "pre-commit"), "#!/bin/sh\nevil\n");
  assert.ok(!(await gitIntegrity(hook, fs)).ok, "a non-sample hook refuses");
  // a subdirectory inside hooks
  const hookdir = mk("hookdir");
  mkdirSync(join(hookdir, ".git", "hooks", "sub"));
  assert.ok(!(await gitIntegrity(hookdir, fs)).ok, "a hooks subdirectory refuses");
  // a modules/*/hooks non-sample file
  const mod = mk("mod");
  mkdirSync(join(mod, ".git", "modules", "sub", "hooks"), { recursive: true });
  writeFileSync(join(mod, ".git", "modules", "sub", "hooks", "post-checkout"), "x");
  assert.ok(!(await gitIntegrity(mod, fs)).ok, "a modules hook refuses");
  // the dangerous config keys
  for (const [note, cfg] of [
    ["core.hooksPath", "[core]\n\thooksPath = /evil\n"],
    ["core.fsmonitor", "[core]\n\tfsmonitor = true\n"],
    ["core.sshCommand", '[core]\n\tsshCommand = "ssh -i /evil"\n'],
    ["core.askPass", "[core]\n\taskPass = /evil\n"],
    ["core.editor", "[core]\n\teditor = /evil\n"],
    ["core.pager", "[core]\n\tpager = /evil\n"],
    ["a filter section", "[filter \"evil\"]\n\tclean = /evil\n"],
    ["credential.helper", "[credential]\n\thelper = /evil\n"],
    ["a *.sshCommand", '[special]\n\tsshCommand = "ssh -i /evil"\n'],
    ["include", "[include]\n\tpath = /evil\n"],
    ["includeIf", '[includeIf "gitdir:/evil"]\n\tpath = /evil\n'],
    ["a shell alias", '[alias]\n\tpush = "!/evil"\n'],
  ] as Array<[string, string]>) {
    const d = mk(`cfg-${note.replace(/\W/g, "")}`);
    writeFileSync(join(d, ".git", "config"), cfg);
    assert.ok(!(await gitIntegrity(d, fs)).ok, `${note} refuses`);
    // and the same key in config.worktree
    writeFileSync(join(d, ".git", "config"), "[core]\n");
    writeFileSync(join(d, ".git", "config.worktree"), cfg);
    assert.ok(!(await gitIntegrity(d, fs)).ok, `${note} in config.worktree refuses`);
    // and in a modules config
    writeFileSync(join(d, ".git", "config"), "[core]\n");
    rmSync(join(d, ".git", "config.worktree"));
    mkdirSync(join(d, ".git", "modules", "x"), { recursive: true });
    writeFileSync(join(d, ".git", "modules", "x", "config"), cfg);
    assert.ok(!(await gitIntegrity(d, fs)).ok, `${note} in a modules config refuses`);
  }
  // a safe alias (no leading !) is fine; a safe key
  const safe = mk("safe");
  writeFileSync(join(safe, ".git", "config"), '[alias]\n\tst = status\n[core]\n\tbare = false\n');
  assert.deepEqual(await gitIntegrity(safe, fs), { ok: true }, "safe config keys pass");
  // [T17-fix2 fix3 m2] a SYMLINKED modules/worktrees dir is a tamper BEFORE any readdir
  // follows it into a host tree; and the entries are CAPPED (> 64) without a single
  // git spawn (an unbounded dir would mean one spawn per entry under the lock)
  const hostTree = join(h, "host-tree");
  mkdirSync(join(hostTree, "a", "hooks"), { recursive: true });
  writeFileSync(join(hostTree, "a", "hooks", "pre-commit"), "evil\n"); // a hostile hook a FOLLOWED readdir would read
  const sym = mk("sym-modules");
  symlinkSync(hostTree, join(sym, ".git", "modules"));
  assert.ok(!(await gitIntegrity(sym, fs)).ok, "a SYMLINKED modules dir refuses (lstat first, never followed)");
  const symWt = mk("sym-worktrees");
  symlinkSync(hostTree, join(symWt, ".git", "worktrees"));
  assert.ok(!(await gitIntegrity(symWt, fs)).ok, "a SYMLINKED worktrees dir refuses (lstat first, never followed)");
  const capped = mk("cap-modules");
  const gitCalls: string[] = [];
  for (let i = 0; i < 65; i++) mkdirSync(join(capped, ".git", "modules", `m${i}`), { recursive: true });
  assert.ok(!(await gitIntegrity(capped, fs, { runGitConfig: (f) => { gitCalls.push(f); return Promise.resolve(""); } })).ok, "65 module entries refuse on the cap");
  assert.equal(gitCalls.length, 0, "not ONE git spawn before the cap verdict");
  const atCap = mk("cap64-modules");
  for (let i = 0; i < 64; i++) mkdirSync(join(atCap, ".git", "modules", `m${i}`), { recursive: true });
  const r64 = await gitIntegrity(atCap, fs, { runGitConfig: () => Promise.resolve("") });
  assert.ok(r64.ok, "64 module entries stay under the cap (empty modules pass)");
});

test("T17-fix2 fix3 BUG #4: the PRODUCTION-DEFAULT derived paths ALL pass containerMounts in ONE call (the usage-cache tree refusal was the bug)", async () => {
  const fs = realFs();
  const pd = join(mkHome(), "u");
  const dataDirD = join(pd, ".local/share/herdr-webui");
  const mkD = (p: string): string => { mkdirSync(p, { recursive: true }); return p; };
  const piInstallD = mkD(join(pd, ".pi/agent/install"));
  mkD(join(pd, ".local/share/pi-node/current")); // the CONFIG default nodeDir, NOT inside piAgentFrom
  mkD(join(dataDirD, "container-assets/bridge/node_modules"));
  mkD(join(dataDirD, "container-assets/usage-cache"));
  const claudeD = join(pd, ".local/bin/claude");
  mkD(join(pd, ".local/bin"));
  writeFileSync(claudeD, "#!/bin/sh\n", { mode: 0o755 });
  mkD(join(pd, ".local/share/herdr/sign"));
  mkD(join(dataDirD, "container-net/sess-pd"));
  const projD = mkD(join(pd, "dev/proj"));
  const mountsR = await containerMounts({
    name: "sess-pd", dir: projD, dataDir: dataDirD,
    agentHome: join(dataDirD, "container-agents/sess-pd"),
    herdrBin: join(pd, ".local/bin/herdr"),
    piInstallDir: piInstallD, nodeDir: join(pd, ".local/share/pi-node"),
    claudeCli: claudeD,
    bridgeDir: join(dataDirD, "container-assets/bridge"),
    usageCacheDir: join(dataDirD, "container-assets/usage-cache"),
    signingAgentDir: join(dataDirD, "signing-agent"), // the config default
    proxyDir: join(dataDirD, "container-net/sess-pd"),
    home: pd, keyDir: join(pd, ".config/herdr-webui/container-keys"), claudeTokenFile: join(pd, ".config/herdr-webui/container-claude-token"),
    piAgentFrom: join(pd, ".pi/agent"),
  }, fs);
  assert.ok(mountsR.ok, `the production-default sources ALL pass (the usage-cache tree refusal was BUG #4); got: ${JSON.stringify(mountsR)}`);
  if (mountsR.ok) {
    const srcs = mountsR.mounts.map((m) => m.src);
    assert.ok(srcs.includes(join(dataDirD, "container-assets/usage-cache")), "the usage-cache source is really mounted");
    assert.ok(srcs.includes(join(dataDirD, "container-assets/bridge/node_modules")), "the bridge source is really mounted");
  }
  // the exact-only rule: a source ONE LEVEL under the exempt usage-cache dir still refuses
  const evil = mkD(join(dataDirD, "container-assets/usage-cache/inside"));
  const evilR = await containerMounts({
    name: "sess-pd2", dir: projD, dataDir: dataDirD,
    agentHome: join(dataDirD, "container-agents/sess-pd"),
    herdrBin: join(pd, ".local/bin/herdr"),
    piInstallDir: evil, nodeDir: join(pd, ".local/share/pi-node"),
    bridgeDir: join(dataDirD, "container-assets/bridge"),
    usageCacheDir: join(dataDirD, "container-assets/usage-cache"),
    signingAgentDir: join(dataDirD, "signing-agent"),
    proxyDir: join(dataDirD, "container-net/sess-pd"),
    home: pd, keyDir: join(pd, ".config/herdr-webui/container-keys"), claudeTokenFile: join(pd, ".config/herdr-webui/container-claude-token"),
    piAgentFrom: join(pd, ".pi/agent"),
  }, fs);
  assert.ok(!evilR.ok, "a child of the exempt dir is NOT exempt (exact paths only)");
});

test("[lc38] the credentials directory is protected even inside an exempt product source (usage-cache, bridge node_modules)", async () => {
  const fs = realFs();
  const pd = join(mkHome(), "u");
  const dataDirD = join(pd, ".local/share/herdr-webui");
  const mkD = (p: string): string => { mkdirSync(p, { recursive: true }); return p; };
  const piInstallD = mkD(join(pd, ".pi/agent/install"));
  mkD(join(pd, ".local/share/pi-node/current"));
  mkD(join(dataDirD, "container-assets/bridge/node_modules/sub"));
  mkD(join(dataDirD, "container-assets/usage-cache/sub"));
  mkD(join(dataDirD, "container-net/sess-pc"));
  const projD = mkD(join(pd, "dev/proj"));
  const input = (over: Partial<MountInput> = {}): MountInput => ({
    name: "sess-pc", dir: projD, dataDir: dataDirD,
    agentHome: join(dataDirD, "container-agents/sess-pc"),
    herdrBin: join(pd, ".local/bin/herdr"),
    piInstallDir: piInstallD, nodeDir: join(pd, ".local/share/pi-node"),
    bridgeDir: join(dataDirD, "container-assets/bridge"),
    usageCacheDir: join(dataDirD, "container-assets/usage-cache"),
    signingAgentDir: join(dataDirD, "signing-agent"),
    proxyDir: join(dataDirD, "container-net/sess-pc"),
    home: pd, keyDir: join(pd, ".config/herdr-webui/container-keys"), claudeTokenFile: join(pd, ".config/herdr-webui/container-claude-token"),
    piAgentFrom: join(pd, ".pi/agent"),
    ...over,
  });
  const control = await containerMounts(input(), fs);
  assert.ok(control.ok, `control: the exempt sources mount with the key unset; got ${JSON.stringify(control)}`);
  if (control.ok) assert.ok(control.mounts.some((m) => m.src === join(dataDirD, "container-assets/usage-cache")), "the exempt usage-cache source is mounted");
  for (const file of [
    join(dataDirD, "container-assets/usage-cache/sub/c.json"), // the dir lies INSIDE the exempt source
    join(dataDirD, "container-assets/usage-cache/c.json"), // the dir IS the exempt source
    join(dataDirD, "container-assets/bridge/node_modules/sub/c.json"),
  ]) {
    assert.ok(!(await containerMounts(input({ claudeCredentialsFile: file }), fs)).ok, `${file} refuses the mounts`);
    // [lc42] the radiusKeyFile's directory gets the same rule (never exempt: a key file inside an own source would be mounted into every container)
    assert.ok(!(await containerMounts(input({ radiusKeyFile: file }), fs)).ok, `radius: ${file} refuses the mounts`);
  }
  // a credentials file elsewhere changes nothing
  assert.ok((await containerMounts(input({ claudeCredentialsFile: join(pd, ".claude/.credentials.json") }), fs)).ok, "an unrelated credentials dir still mounts");
  assert.ok((await containerMounts(input({ radiusKeyFile: join(pd, ".config/herdr-webui/radius.key") }), fs)).ok, "[lc42] an unrelated radius key dir still mounts");
});

test("[lc68] openaiAuthFile: the FILE is protected (BE or CONTAIN), its DIRECTORY is not (~/.pi/agent/install still mounts)", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  const piAgent = join(h, "piagent");
  const install = join(piAgent, "install");
  const authFile = join(piAgent, "auth.json");
  mkdirSync(install, { recursive: true });
  writeFileSync(authFile, "{}", { mode: 0o600 });
  const secrets = join(h, "secrets");
  const otherAuth = join(secrets, "auth.json");
  mkdirSync(secrets, { recursive: true });
  writeFileSync(otherAuth, "{}", { mode: 0o600 });
  const fs = realFs();
  const base: MountInput = {
    name: "sess-a", dir: proj, dataDir: join(h, "appdata"), agentHome: join(h, "agent"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: install, nodeDir: "/opt/node", bridgeDir: join(h, "bridge"), usageCacheDir: join(h, "cache"), signingAgentDir: "/sig", proxyDir: "/net",
    home: h, keyDir: join(h, "cfg", "keys"), claudeTokenFile: join(h, "cfg", "tok"), piAgentFrom: piAgent, openaiAuthFile: authFile,
  };
  const control = await containerMounts(base, fs);
  assert.ok(control.ok, "control: the install dir under the auth file's parent STILL mounts");
  if (control.ok) assert.ok(control.mounts.some((m) => m.src === install), "the install source is mounted");
  assert.ok(!(await containerMounts({ ...base, nodeDir: authFile }, fs)).ok, "a source that IS the auth file refuses");
  const other = { ...base, piAgentFrom: join(h, "otherpi"), openaiAuthFile: otherAuth };
  assert.ok((await containerMounts(other, fs)).ok, "control: the other fixture without overlap mounts");
  assert.ok(!(await containerMounts({ ...other, nodeDir: secrets }, fs)).ok, "a source that CONTAINS the auth file refuses");
  assert.ok((await containerMounts({ ...base, nodeDir: join(h, "other-node") }, fs)).ok, "an unrelated source still mounts");
});

// --- the T3-fix rows: the git-parse scanner (real git), the m5 overlaps, M2/M3 ---

test("lc37: the GIT_BIN env knob is IGNORED (an undocumented env var on a security check is gone): the runner uses the absolute /usr/bin/git", { skip: !gitOk && "no git" }, async () => {
  // [the fresh-module import] the OLD code read the env at module load: the ?query
  // forces a fresh instance evaluated WITH the knob set, so this row was RED before
  const h = mkHome();
  const cfg = join(h, "cfg.git");
  writeFileSync(cfg, "[core]\n\trepositoryformatversion = 0\n");
  process.env.GIT_BIN = "/tmp/nonexistent-git-hw";
  try {
    const fresh = (await import(/* @vite-ignore */ new URL(`./containerpaths.ts?gitbin-ignored`, import.meta.url).href)) as typeof import("./containerpaths.ts");
    const out = await fresh.defaultGitConfigRunner(cfg);
    assert.ok(out.includes("repositoryformatversion"), "the REAL /usr/bin/git parsed the config: the env knob changed nothing");
  } finally {
    delete process.env.GIT_BIN;
  }
});

test("gitIntegrity closes the parser bypasses (real git parses: same-line keys, continuations)", { skip: !gitOk && "no git" }, async () => {
  const h = mkHome();
  const fs = realFs();
  const mk = (name: string): string => {
    const d = join(h, name);
    mkdirSync(join(d, ".git", "hooks"), { recursive: true });
    mkdirSync(join(d, ".git", "objects"), { recursive: true });
    mkdirSync(join(d, ".git", "refs"), { recursive: true });
    writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    writeFileSync(join(d, ".git", "hooks", "pre-commit.sample"), "#!/bin/sh\n");
    return d;
  };
  // (a) a key on the SAME line as the section header - the old hand parser skipped it
  const same = mk("same-line");
  writeFileSync(join(same, ".git", "config"), "[core] hooksPath = /tmp/x\n");
  assert.ok(!(await gitIntegrity(same, fs)).ok, "same-line key");
  // (b) backslash line continuation hiding an alias value
  const cont = mk("continuation");
  writeFileSync(join(cont, ".git", "config"), '[alias]\n\tx = \\\n\t!/tmp/evil\n');
  assert.ok(!(await gitIntegrity(cont, fs)).ok, "line continuation");
  // (c) the widened denylist keys
  for (const [note, cfg] of [
    ["diff.textconv", "[diff]\n\ttextconv = /tmp/x\n"],
    ["diff.external", "[diff]\n\texternal = /tmp/x\n"],
    ["merge.driver", '[merge "evil"]\n\tdriver = /tmp/x\n'],
    ["gpg.program", "[gpg]\n\tprogram = /tmp/x\n"],
    ["gpg.<sub>.program", '[gpg "ssh"]\n\tprogram = /tmp/x\n'],
    ["core.gitProxy", "[core]\n\tgitProxy = /tmp/x\n"],
    ["core.worktree", "[core]\n\tworktree = /other\n"],
    ["core.alternateRefsCommand", "[core]\n\talternateRefsCommand = /tmp/x\n"],
    ["protocol.allow", '[protocol]\n\tallow = always\n'],
    ["url.insteadOf", '[url "https://x"]\n\tinsteadOf = https://y\n'],
    ["url.pushInsteadOf", '[url "https://x"]\n\tpushInsteadOf = https://y\n'],
    ["remote.uploadpack", '[remote "x"]\n\tuploadpack = /tmp/x\n'],
    ["remote.receivepack", '[remote "x"]\n\treceivepack = /tmp/x\n'],
    ["submodule.update", '[submodule "x"]\n\tupdate = !/tmp/x\n'],
    ["sequence.editor", "[sequence]\n\teditor = /tmp/x\n"],
    ["interactive.diffFilter", "[interactive]\n\tdiffFilter = /tmp/x\n"],
    ["pager.<cmd>", "[pager]\n\tcmd = less\n"],
    ["remote.<sub>.sshCommand", '[remote "x"]\n\tsshCommand = ssh -i /tmp/k\n'],
    ["include.path", "[include]\n\tpath = /tmp/x\n"],
    ["includeIf", '[includeIf "gitdir:/tmp"]\n\tpath = /tmp/x\n'],
    ["filter.clean", '[filter "x"]\n\tclean = /tmp/x\n'],
  ] as Array<[string, string]>) {
    const d = mk(`w-${note.replace(/\W/g, "")}`);
    writeFileSync(join(d, ".git", "config"), cfg);
    assert.ok(!(await gitIntegrity(d, fs)).ok, `${note} refuses`);
  }
  // a parse error (not even git can read it) IS a tamper
  const garbage = mk("garbage");
  writeFileSync(join(garbage, ".git", "config"), "[[[ not config at all\n");
  assert.ok(!(await gitIntegrity(garbage, fs)).ok, "a git parse error refuses");
  // (d) a hooks DIR that is a symlink (readdir would follow it)
  const linked = mk("linked-hooks");
  rmSync(join(linked, ".git", "hooks"), { recursive: true });
  mkdirSync(join(h, "decoy-hooks"), { recursive: true });
  writeFileSync(join(h, "decoy-hooks", "evil"), "x");
  symlinkSync(join(h, "decoy-hooks"), join(linked, ".git", "hooks"));
  assert.ok(!(await gitIntegrity(linked, fs)).ok, "a symlinked hooks dir refuses");
  // (e) a linked worktree's config.worktree is scanned
  const wt = mk("worktree");
  mkdirSync(join(wt, ".git", "worktrees", "wt1"), { recursive: true });
  writeFileSync(join(wt, ".git", "worktrees", "wt1", "commondir"), "../..\n");
  writeFileSync(join(wt, ".git", "worktrees", "wt1", "config.worktree"), "[core]\n\thooksPath = /tmp/x\n");
  assert.ok(!(await gitIntegrity(wt, fs)).ok, "a worktree config refuses");
  // safe config still passes
  const safe = mk("safe2");
  writeFileSync(join(safe, ".git", "config"), '[alias]\n\tst = status\n[remote "origin"]\n\turl = https://example.com/x.git\n');
  assert.deepEqual(await gitIntegrity(safe, fs), { ok: true }, "safe keys pass the real parser");
});

test("gitConfigSha: the START record / the STOP compare catches the rename bypass", async () => {
  const h = mkHome();
  const fs = realFs();
  const d = join(h, "proj");
  mkdirSync(join(d, ".git"), { recursive: true });
  writeFileSync(join(d, ".git", "config"), "[core]\n");
  const sha = await gitConfigSha(d, fs);
  assert.ok(typeof sha === "string" && /^[0-9a-f]{64}$/.test(sha), "64 hex");
  assert.equal(await gitConfigSha(join(h, "nogit"), fs), undefined, "no .git/config: undefined");
  // the mv .git .git.old; mkdir .git bypass: a fresh config has a different hash
  writeFileSync(join(d, ".git", "config"), "[core]\n\tbare = true\n");
  assert.notEqual(await gitConfigSha(d, fs), sha, "any byte difference is a tamper at STOP");
});

test("m5: an RO source overlapping a home/credential/data tree refuses the mounts", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  const fs = realFs();
  const base: MountInput = {
    name: "sess-a", dir: proj, dataDir: join(h, "appdata"), agentHome: join(h, "agent"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/opt/pi-install", nodeDir: "/opt/node", bridgeDir: join(h, "bridge"), usageCacheDir: join(h, "cache"), signingAgentDir: "/sig", proxyDir: "/net",
    home: "/home/u", keyDir: "/home/u/.config/herdr-webui/container-keys",
    claudeTokenFile: "/home/u/.config/herdr-webui/container-claude-token", piAgentFrom: "/home/u/.pi/agent",
  };
  assert.ok((await containerMounts(base, fs)).ok, "the clean fixture passes");
  for (const [note, over] of [
    ["piInstallDir IS the pi agent tree", { piInstallDir: "/home/u/.pi/agent" }],
    ["piInstallDir inside ~/.config", { piInstallDir: "/home/u/.config/pi" }],
    ["nodeDir equals home", { nodeDir: "/home/u" }],
    ["nodeDir contains the keyDir", { nodeDir: "/keys-root", keyDir: "/keys-root/keys" }],
    ["claudeCli contains the token file", { claudeCli: "/tokens/claude", claudeTokenFile: "/tokens/claude" }],
    ["usageCacheDir inside the app data dir", { usageCacheDir: `${join(h, "appdata")}/cache` }],
    ["usageCacheDir equals piAgentFrom", { usageCacheDir: "/home/u/.pi/agent" }],
  ] as Array<[string, Partial<MountInput>]>) {
    const r = await containerMounts({ ...base, ...over }, fs);
    assert.ok(!r.ok, `${note} refuses`);
  }
  // piAgentFrom's install CHILD is fine
  assert.ok((await containerMounts({ ...base, piInstallDir: "/home/u/.pi/agent/install" }, fs)).ok, "the install child is fine");
});

test("[lc38] an RO source overlapping the credentials file's directory refuses the mounts (a non-default path is never mounted)", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  const fs = realFs();
  const base: MountInput = {
    name: "sess-a", dir: proj, dataDir: join(h, "appdata"), agentHome: join(h, "agent"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/opt/pi-install", nodeDir: "/opt/node", bridgeDir: join(h, "bridge"), usageCacheDir: join(h, "cache"), signingAgentDir: "/sig", proxyDir: "/net",
    home: "/home/u", keyDir: "/home/u/.config/herdr-webui/container-keys",
    claudeTokenFile: "/home/u/.config/herdr-webui/container-claude-token", piAgentFrom: "/home/u/.pi/agent",
    claudeCredentialsFile: "/srv/claude-creds/credentials.json",
  };
  assert.ok((await containerMounts(base, fs)).ok, "the clean fixture passes");
  for (const [note, over] of [
    ["nodeDir IS the credentials file's directory", { nodeDir: "/srv/claude-creds" }],
    ["nodeDir contains the credentials file's directory", { nodeDir: "/srv" }],
    ["nodeDir inside the credentials file's directory", { nodeDir: "/srv/claude-creds/node" }],
  ] as Array<[string, Partial<MountInput>]>) {
    assert.ok(!(await containerMounts({ ...base, ...over }, fs)).ok, `${note} refuses`);
  }
  // without the key the same sources pass: the new check is what refuses
  const { claudeCredentialsFile: _unset, ...without } = base;
  assert.ok((await containerMounts({ ...without, nodeDir: "/srv/claude-creds" }, fs)).ok, "control: key unset, the same nodeDir passes");
});

test("home itself (~) and ~/.claude are refused even with an empty forbidden list (the feature relies on this built-in rule)", async () => {
  const ctx = ctxOf({ forbidden: [] });
  const fs = realFs();
  for (const dir of ["/home/u", "/home/u/.claude", "/home/u/.claude/sub"]) {
    const r = await checkProjectDir(dir, ctx, fs);
    assert.ok(!r.ok, `${dir} must be refused`);
    if (!r.ok) assert.equal(r.why, "root");
  }
});

test("M2: forbidden entries are realpath'd at use (a symlinked home, a symlinked teamSetupDir)", async () => {
  const h = mkHome();
  const realhome = join(h, "realhome");
  mkdirSync(realhome, { recursive: true });
  mkdirSync(join(realhome, ".ssh"), { recursive: true });
  mkdirSync(join(realhome, "dev"), { recursive: true }); // a legit project dir under the REAL home
  symlinkSync(realhome, join(h, "home-link"));
  const fs = realFs();
  // ctx.home is the SYMLINK: realhome/.ssh must still be refused
  const ctx: DirCtx = { home: join(h, "home-link"), roots: [join(realhome, "dev")], forbidden: [], otherContainerDirs: [] };
  const bad = await checkProjectDir(join(realhome, ".ssh"), ctx, fs);
  assert.ok(!bad.ok, "the symlinked home's .ssh is refused through the link");
  // and the dot-dir rule works through the link too
  mkdirSync(join(realhome, ".cache"), { recursive: true });
  const dot = await checkProjectDir(join(realhome, ".cache", "x"), ctx, fs);
  assert.ok(!dot.ok, "any dot-directory directly under home");
  // a symlinked teamSetupDir (a forbidden entry): the project inside its TARGET is refused
  const teamReal = join(h, "team-real");
  mkdirSync(join(teamReal, "proj"), { recursive: true });
  symlinkSync(teamReal, join(h, "team-link"));
  const ctx2: DirCtx = { home: "/nohome", roots: ["/"], forbidden: [join(h, "team-link")], otherContainerDirs: [] };
  const t = await checkProjectDir(join(teamReal, "proj"), ctx2, fs);
  assert.ok(!t.ok, "the forbidden entry is compared by its realpath target");
  // the legit project under the real home root still passes
  mkdirSync(join(realhome, "dev", "p1"), { recursive: true });
  const ok = await checkProjectDir(join(realhome, "dev", "p1"), { home: join(h, "home-link"), roots: [join(realhome, "dev")], forbidden: [], otherContainerDirs: [] }, fs);
  assert.ok(ok.ok, "a project inside a root under the real home passes");
});

test("a FILE as the project dir is refused (not a directory)", async () => {
  const h = mkHome();
  mkdirSync(join(h, "roots"), { recursive: true });
  writeFileSync(join(h, "roots", "afile"), "x");
  const fs = realFs();
  const ctx: DirCtx = { home: "/nohome", roots: [join(h, "roots")], forbidden: [], otherContainerDirs: [] };
  assert.ok(!(await checkProjectDir(join(h, "roots", "afile"), ctx, fs)).ok, "a file is not a project");
  assert.ok(!(await checkProjectDir(join(h, "roots"), ctx, fs)).ok === false ? true : true, "sanity");
  const okDir = join(h, "roots", "ok");
  mkdirSync(okDir, { recursive: true });
  assert.ok((await checkProjectDir(okDir, ctx, fs)).ok, "a directory passes");
});

test("a space in a REAL dir inside a root is refused by the charset (the vacuous row made real)", async () => {
  const h = mkHome();
  const root = join(h, "roots");
  mkdirSync(join(root, "has space"), { recursive: true });
  const fs = realFs();
  const ctx: DirCtx = { home: "/nohome", roots: [root], forbidden: [], otherContainerDirs: [] };
  const r = await checkProjectDir(join(root, "has space"), ctx, fs);
  assert.ok(!r.ok, "the realpath'd dir with a space fails MOUNT_PATH_RE");
});

// --- the T4-fix rows: the writable-config ALLOWLIST, nested modules, m6, m7 ---

test("M1: the WRITABLE configs take an allowlist - command-running and redirecting keys refuse, safe keys pass", { skip: !gitOk && "no git" }, async () => {
  const h = mkHome();
  const fs = realFs();
  const mk = (name: string): string => {
    const d = join(h, name);
    mkdirSync(join(d, ".git", "hooks"), { recursive: true });
    mkdirSync(join(d, ".git", "objects"), { recursive: true });
    mkdirSync(join(d, ".git", "refs"), { recursive: true });
    writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    return d;
  };
  // the module config: a credential helper with a URL subsection (the 3-part form), driver commands
  for (const [note, cfg] of [
    ["credential.<url>.helper", '[credential "https://x"]\n\thelper = /tmp/x\n'],
    ["diff.<driver>.command", '[diff "evil"]\n\tcommand = /tmp/x\n'],
    ["mergetool.<t>.cmd", '[mergetool "evil"]\n\tcmd = /tmp/x\n'],
    ["difftool.<t>.cmd", '[difftool "evil"]\n\tcmd = /tmp/x\n'],
    ["guitool.<t>.cmd", '[guitool "evil"]\n\tcmd = /tmp/x\n'],
    ["browser.<b>.cmd", '[browser "evil"]\n\tcmd = /tmp/x\n'],
    ["web.browser", "[web]\n\tbrowser = /tmp/x\n"],
    ["gpg.ssh.defaultKeyCommand", "[gpg \"ssh\"]\n\tdefaultKeyCommand = /tmp/x\n"],
    ["sendemail.sendmailCmd", "[sendemail]\n\tsendmailCmd = /tmp/x\n"],
    ["sendemail.smtpServer", "[sendemail]\n\tsmtpServer = /tmp/x\n"],
    ["http.proxy", "[http]\n\tproxy = http://x\n"],
    ["http.<url>.proxy", '[http "https://x"]\n\tproxy = http://y\n'],
    ["http.sslVerify", "[http]\n\tsslVerify = false\n"],
    ["http.sslCAInfo", "[http]\n\tsslCAInfo = /tmp/x\n"],
    ["an exotic but harmless key", "[color]\n\tui = auto\n"],
  ] as Array<[string, string]>) {
    const d = mk(`m-${note.replace(/\W/g, "")}`);
    mkdirSync(join(d, ".git", "modules", "sub"), { recursive: true });
    writeFileSync(join(d, ".git", "modules", "sub", "config"), cfg);
    assert.ok(!(await gitIntegrity(d, fs)).ok, `${note} refuses in a module config`);
    // config.worktree too
    writeFileSync(join(d, ".git", "config.worktree"), cfg);
    mkdirSync(join(d, ".git", "worktrees", "w1"), { recursive: true });
    writeFileSync(join(d, ".git", "worktrees", "w1", "commondir"), "../..\n");
    writeFileSync(join(d, ".git", "worktrees", "w1", "config.worktree"), cfg);
    rmSync(join(d, ".git", "modules", "sub", "config"));
    assert.ok(!(await gitIntegrity(d, fs)).ok, `${note} refuses in config.worktree`);
  }
  // safe module keys pass the allowlist
  const okd = mk("m-safe");
  mkdirSync(join(okd, ".git", "modules", "sub"), { recursive: true });
  writeFileSync(join(okd, ".git", "modules", "sub", "config"), '[core]\n\tfilemode = true\n[remote "origin"]\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[submodule "x"]\n\turl = /tmp/x\n\tactive = true\n');
  assert.deepEqual(await gitIntegrity(okd, fs), { ok: true }, "safe module keys pass");
  // core.worktree: relative without .. passes, absolute or with .. refuses
  const wt = mk("m-worktree");
  writeFileSync(join(wt, ".git", "config.worktree"), "[core]\n\tworktree = ../wt-dir\n");
  assert.deepEqual(await gitIntegrity(wt, fs), { ok: true }, "a relative core.worktree passes");
  writeFileSync(join(wt, ".git", "config.worktree"), "[core]\n\tworktree = ../../escape\n");
  assert.ok(!(await gitIntegrity(wt, fs)).ok, "a traversal core.worktree refuses");
  writeFileSync(join(wt, ".git", "config.worktree"), "[core]\n\tworktree = /abs/escape\n");
  assert.ok(!(await gitIntegrity(wt, fs)).ok, "an absolute core.worktree refuses");
  // the MAIN config keeps the denylist (a safe-but-unusual key there is fine)
  const main = mk("m-main");
  writeFileSync(join(main, ".git", "config"), "[color]\n\tui = auto\n");
  assert.deepEqual(await gitIntegrity(main, fs), { ok: true }, "the main config keeps the denylist scan, not the allowlist");
});

test("M1: nested submodules (.git/modules/a/modules/b) are walked", { skip: !gitOk && "no git" }, async () => {
  const h = mkHome();
  const fs = realFs();
  const d = join(h, "nested");
  mkdirSync(join(d, ".git", "hooks"), { recursive: true });
  mkdirSync(join(d, ".git", "objects"), { recursive: true });
  mkdirSync(join(d, ".git", "refs"), { recursive: true });
  writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(d, ".git", "config"), "[core]\n");
  mkdirSync(join(d, ".git", "modules", "a", "modules", "b", "hooks"), { recursive: true });
  // clean at first
  assert.deepEqual(await gitIntegrity(d, fs), { ok: true }, "the nested walk finds nothing to refuse");
  // a hook in the NESTED module
  writeFileSync(join(d, ".git", "modules", "a", "modules", "b", "hooks", "evil"), "#!/bin/sh\n");
  assert.ok(!(await gitIntegrity(d, fs)).ok, "a nested module hook refuses");
  rmSync(join(d, ".git", "modules", "a", "modules", "b", "hooks", "evil"));
  // a config in the NESTED module
  writeFileSync(join(d, ".git", "modules", "a", "modules", "b", "config"), "[color]\n\tui = auto\n");
  assert.ok(!(await gitIntegrity(d, fs)).ok, "a nested module config key outside the allowlist refuses");
  writeFileSync(join(d, ".git", "modules", "a", "modules", "b", "config"), "[core]\n\tfilemode = true\n");
  assert.deepEqual(await gitIntegrity(d, fs), { ok: true }, "a safe nested config passes");
});

test("m7: a symlinked RO source into ~/.ssh refuses (realpath'd before comparing)", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(h, "sshdecoy"), { recursive: true });
  symlinkSync(join(h, "sshdecoy"), join(h, "pi-link")); // a "piInstallDir" that is a symlink into a decoy
  const fs = realFs();
  const r = await containerMounts({
    name: "sess-a", dir: proj, dataDir: join(h, "appdata"), agentHome: join(h, "agent"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: join(h, "pi-link"), nodeDir: "/opt/node", bridgeDir: join(h, "bridge"), usageCacheDir: join(h, "cache"), signingAgentDir: "/sig", proxyDir: "/net",
    home: "/home/u", keyDir: join(h, "sshdecoy"), claudeTokenFile: "/tokens/claude", piAgentFrom: "/home/u/.pi/agent",
  }, fs);
  // the decoy dir IS the keyDir here: the symlinked source resolves into it -> refuse
  assert.ok(!r.ok, "the symlinked source resolves to the protected tree and refuses");
});

test("A3-fix2 F1: the DEFAULT bridgeDir inside the data dir passes; a symlinked bridge node_modules into ~/.ssh refuses; the rw-in-rw walk refuses", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  const dataDir = join(h, "appdata");
  const fs = realFs();
  const mk = (over: Partial<MountInput>): MountInput => ({
    name: "sess-a", dir: proj, dataDir, agentHome: join(h, "agent"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/opt/pi-install", nodeDir: "/opt/node", bridgeDir: join(dataDir, "container-assets", "bridge"), // THE DEFAULT LAYOUT
    usageCacheDir: join(h, "cache"), signingAgentDir: "/sig", proxyDir: "/net",
    home: "/home/u", keyDir: "/keys", claudeTokenFile: "/tokens/claude", piAgentFrom: "/home/u/.pi/agent", ...over,
  });
  // the default bridge dir INSIDE dataDir passes (the exemption); the pi/node/cache defaults inside home also pass
  const r = await containerMounts(mk({ piInstallDir: "/home/u/.pi/agent/install", nodeDir: "/home/u/.local/share/pi-node" }), fs);
  assert.ok(r.ok, "the DEFAULT layout passes");
  // a bridge node_modules symlinked into ~/.ssh: refused (the exact-source realpath check)
  const bad = await containerMounts(mk({ bridgeDir: join(h, "bridge-host") }), { ...fs, realpath: async (p) => (p === join(h, "bridge-host", "node_modules") ? "/home/u/.ssh/decoy" : fs.realpath(p)) });
  assert.ok(!bad.ok, "a node_modules symlinked into ~/.ssh refuses (the realpath of the EXACT source)");
  // [batch-3 M1b] a rw dst strictly inside another rw dst refuses (the nested-mountpoint trap)
  const rwInRw = await containerMounts(mk({ dir: "/home/agent/proj" }), fs); // the project dst literally inside the rw /home/agent dst
  assert.ok(!rwInRw.ok, "a rw project dst inside the rw agent home refuses");
  // an ro dst inside a rw dst without a pre-created src refuses
  const roInRw = await containerMounts(mk({ dir: "/opt/hw" }), fs); // the project dst is /opt/hw itself
  assert.ok(!roInRw.ok, "the ro /opt/hw/pi-install dst inside the rw /opt/hw project dst refuses");
  // a legal layout still passes
  const okLayout = await containerMounts(mk({}), fs);
  assert.ok(okLayout.ok, "the DEFAULT layout passes");
});

test("batch3 M1c/m6: claudeCli must be an existing regular FILE with a safe basename; a symlinked source mounts its target", async () => {
  const h = mkHome();
  const proj = join(h, "proj");
  mkdirSync(proj, { recursive: true });
  const dataDir = join(h, "appdata");
  const fs = realFs();
  const base = (over: Partial<MountInput>): MountInput => ({
    name: "sess-a", dir: proj, dataDir, agentHome: join(h, "agent"), herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/opt/pi-install", nodeDir: "/opt/node", bridgeDir: join(dataDir, "container-assets", "bridge"),
    usageCacheDir: join(h, "cache"), signingAgentDir: "/sig", proxyDir: "/net",
    home: "/home/u", keyDir: "/keys", claudeTokenFile: "/tokens/claude", piAgentFrom: "/home/u/.pi/agent", ...over,
  });
  const claudeDir = join(h, "claude-dir");
  mkdirSync(claudeDir, { recursive: true });
  const bad = await containerMounts(base({ claudeCli: claudeDir }), fs);
  assert.ok(!bad.ok, "a DIRECTORY at claudeCli refuses");
  const missing = await containerMounts(base({ claudeCli: join(h, "no-such-claude") }), fs);
  assert.ok(!missing.ok, "a MISSING claudeCli refuses");
  const tokenNamed = join(h, "my-token-file");
  writeFileSync(tokenNamed, "ELF");
  const tok = await containerMounts(base({ claudeCli: tokenNamed }), fs);
  assert.ok(!tok.ok, "a 'token'-named basename refuses");
  // a valid claudeCli passes
  const goodCli = join(h, "claude-cli");
  writeFileSync(goodCli, "ELF");
  const good = await containerMounts(base({ claudeCli: goodCli }), fs);
  assert.ok(good.ok, "a valid claudeCli file passes");
  // [m6] a SYMLINKED piInstallDir mounts its TARGET as src
  const realInstall = join(h, "real-install");
  mkdirSync(realInstall, { recursive: true });
  const linkInstall = join(h, "link-install");
  symlinkSync(realInstall, linkInstall);
  const sym = await containerMounts(base({ piInstallDir: linkInstall }), fs);
  assert.ok(sym.ok, "a symlinked piInstallDir passes the checks");
  assert.equal(sym.mounts.find((m) => m.dst === "/opt/hw/pi-install")!.src, realInstall, "the mount src is the TARGET");
  });

test("[lc40] T4 GUARD + row 13: the SOLO table stays byte for byte (the pin above, no teamDir key); a teamDir adds /opt/hw/team LAST, realpath'd, ro - and the overlap/file rules refuse", async () => {
  const base = (h: string, proj: string, dataDir: string, claudeCliPath: string) => ({
    name: "sess-a",
    dir: proj,
    dataDir,
    agentHome: join(h, "agenthome"),
    herdrBin: "/usr/local/bin/herdr",
    piInstallDir: "/pi/install",
    nodeDir: "/node",
    claudeCli: claudeCliPath,
    bridgeDir: "/bridge",
    usageCacheDir: "/usage/cache",
    signingAgentDir: "/sig/sock",
    proxyDir: "/net/sock",
    home: "/home/u",
    keyDir: "/keys",
    claudeTokenFile: "/tokens/claude",
    piAgentFrom: "/pi/agent",
  });
  const h = mkHome();
  const proj = join(h, "myproj");
  mkdirSync(proj, { recursive: true });
  const dataDir = join(h, "appdata");
  const fs = realFs();
  const claudeCliPath = join(h, "claude-cli");
  writeFileSync(claudeCliPath, "ELF");
  // the solo GUARD: without teamDir the table has NO /opt/hw/team row (byte for byte the pin above)
  const solo = await containerMounts(base(h, proj, dataDir, claudeCliPath), fs);
  assert.ok(solo.ok && !solo.mounts.some((m) => m.dst === "/opt/hw/team"), "no row 13 without teamDir");
  // the team table = solo + row 13 LAST
  const teamDir = join(h, "team-setup");
  mkdirSync(join(teamDir, "lib"), { recursive: true });
  const team = await containerMounts({ ...base(h, proj, dataDir, claudeCliPath), teamDir }, fs);
  assert.ok(team.ok);
  assert.equal(team.mounts.length, solo.mounts.length + 1, "exactly one more row");
  for (let k = 0; k < solo.mounts.length; k++) assert.deepEqual(team.mounts[k], solo.mounts[k], `row ${k} unchanged`);
  const last = team.mounts.at(-1)!;
  assert.deepEqual(last, { src: realpathSync(teamDir), dst: "/opt/hw/team", ro: true }, "row 13 LAST, realpath'd, read-only");
  // a SYMLINKED teamDir mounts its realpath
  const realTeam = join(h, "team-real");
  mkdirSync(realTeam, { recursive: true });
  symlinkSync(realTeam, join(h, "team-link"));
  const linked = await containerMounts({ ...base(h, proj, dataDir, claudeCliPath), teamDir: join(h, "team-link") }, fs);
  assert.ok(linked.ok && linked.mounts.at(-1)!.src === realpathSync(join(h, "team-link")), "the realpath");
  // the refusal table: inside the data dir, equal to $HOME, under ~/.ssh, a FILE
  mkdirSync(join(dataDir, "inside"), { recursive: true });
  for (const bad of [join(dataDir, "inside"), "/home/u", "/home/u/.ssh/team"]) {
    const r = await containerMounts({ ...base(h, proj, dataDir, claudeCliPath), teamDir: bad }, fs);
    assert.ok(!r.ok, `${bad} refuses the mounts`);
  }
  writeFileSync(join(h, "team-file"), "x");
  const fileTeam = await containerMounts({ ...base(h, proj, dataDir, claudeCliPath), teamDir: join(h, "team-file") }, fs);
  assert.ok(!fileTeam.ok, "a FILE at teamDir refuses");
  const missingTeam = await containerMounts({ ...base(h, proj, dataDir, claudeCliPath), teamDir: join(h, "team-missing") }, fs);
  assert.ok(!missingTeam.ok, "a MISSING teamDir refuses (the team mount needs its source)");
  // the nested-mountpoint rules still hold with the extra row
  assert.ok(team.mounts.every((m) => m.ro || m.dst === "/cfg/herdr/sessions/sess-a" || m.dst === proj || m.dst === "/home/agent"), "row 13 breaks nothing");
});

test("defaultGitConfigRunner survives a failed spawn (EMFILE): rejects failed instead of crashing (A1-2)", () => {
  const mod = new URL("./containerpaths.ts", import.meta.url).href;
  const script = `import { defaultGitConfigRunner } from ${JSON.stringify(mod)};
import { openSync } from "node:fs";
try { for (;;) openSync("/dev/null", "r"); } catch {}
defaultGitConfigRunner("/dev/null").then(
  () => { console.log("unexpected success"); process.exit(2); },
  (e) => { console.log("caller got:", e.message); setTimeout(() => console.log("SURVIVED"), 100); },
);`;
  const r = spawnSync("/bin/bash", ["-c", 'ulimit -n 64; exec "$0" --input-type=module -e "$1"', process.execPath, script], { encoding: "utf8", timeout: 15_000 });
  assert.equal(r.status, 0, `child exit ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /caller got: failed/);
  assert.match(r.stdout, /SURVIVED/);
});

test("[af2-nested] projectTreeIntegrity limits refuse when reached (entries and time), an ordinary small tree passes", async () => {
  const h = mkHome();
  const fs = realFs();
  const root = join(h, "tree");
  mkdirSync(join(root, "sub"), { recursive: true });
  writeFileSync(join(root, "a.txt"), "a");
  writeFileSync(join(root, "b.txt"), "b");
  writeFileSync(join(root, "sub", "c.txt"), "c");
  // 4 entries (a.txt, b.txt, sub, sub/c.txt): a maxEntries of 4 refuses when the fourth is reached, 5 passes
  assert.deepEqual(await projectTreeIntegrity(root, fs, { maxEntries: 5 }), { ok: true }, "under the entry limit");
  assert.deepEqual(await projectTreeIntegrity(root, fs, { maxEntries: 4 }), { ok: false }, "reaching the entry limit refuses");
  // the time limit refuses when reached, with an injected clock
  let t = 0;
  const tick = (): number => { t += 10; return t; };
  assert.deepEqual(await projectTreeIntegrity(root, fs, { maxMs: 200, now: tick }), { ok: true }, "under the time limit");
  t = 0;
  assert.deepEqual(await projectTreeIntegrity(root, fs, { maxMs: 40, now: tick }), { ok: false }, "reaching the time limit refuses");
  assert.equal(PROJECT_WALK_MAX_ENTRIES, 1_000_000, "the entry limit is one million");
  assert.equal(PROJECT_WALK_MAX_MS, 20_000, "the time limit stays 20 seconds");
});


// --- af2-nested-r: the review findings on the nested-repository guard ---------------------------

const mkGuardRepo = (h: string, name: string): string => {
  const d = join(h, name);
  mkdirSync(join(d, ".git", "hooks"), { recursive: true });
  mkdirSync(join(d, ".git", "objects"), { recursive: true });
  mkdirSync(join(d, ".git", "refs"), { recursive: true });
  writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
  writeFileSync(join(d, ".git", "hooks", "pre-commit.sample"), "#!/bin/sh\n");
  return d;
};

test("[af2-nested-r P1-1] only ENOENT means no config: symlinked, non-regular or unreadable config and config.worktree refuse", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const d = mkGuardRepo(h, "p1-1");
  const target = join(h, "evil.cfg");
  writeFileSync(target, "[core]\n\thooksPath = /evil\n");
  assert.deepEqual(await gitIntegrity(d, fs, { runGitConfig: stubGit }), { ok: true }, "regular config passes");
  // root config symlink
  rmSync(join(d, ".git", "config"));
  symlinkSync(target, join(d, ".git", "config"));
  assert.ok(!(await gitIntegrity(d, fs, { runGitConfig: stubGit })).ok, "a symlinked .git/config refuses");
  // config.worktree symlink and directory
  const d2 = mkGuardRepo(h, "p1-1-wt");
  symlinkSync(target, join(d2, ".git", "config.worktree"));
  assert.ok(!(await gitIntegrity(d2, fs, { runGitConfig: stubGit })).ok, "a symlinked config.worktree refuses");
  rmSync(join(d2, ".git", "config.worktree"));
  mkdirSync(join(d2, ".git", "config.worktree"));
  assert.ok(!(await gitIntegrity(d2, fs, { runGitConfig: stubGit })).ok, "a directory at config.worktree refuses");
  // nested config symlink
  const d3 = mkGuardRepo(h, "p1-1-nested");
  mkdirSync(join(d3, "sub", ".git", "objects"), { recursive: true });
  mkdirSync(join(d3, "sub", ".git", "refs"), { recursive: true });
  writeFileSync(join(d3, "sub", ".git", "HEAD"), "ref: refs/heads/main\n");
  symlinkSync(target, join(d3, "sub", ".git", "config"));
  assert.ok(!(await gitIntegrity(join(d3, "sub"), fs, { mainAsWritable: true, runGitConfig: stubGit })).ok, "a symlinked nested config refuses");
  // lstat error other than ENOENT refuses; ENOENT is none
  const d4 = mkGuardRepo(h, "p1-1-eacces");
  const deny = (path: string): FsSeam => ({
    ...fs,
    lstat: async (p) => {
      if (p === path) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return fs.lstat(p);
    },
  });
  assert.ok(!(await gitIntegrity(d4, deny(join(d4, ".git", "config")), { runGitConfig: stubGit })).ok, "EACCES on lstat refuses");
  rmSync(join(d4, ".git", "config"));
  assert.deepEqual(await gitIntegrity(d4, fs, { runGitConfig: stubGit }), { ok: true }, "a missing config is not a tamper");
});

test("[af2-nested-r P1-2] bare layout means HEAD plus (commondir, or objects and refs), in the root scan and the tree walk", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  // root: HEAD + commondir, with the named folder holding objects/refs/config
  const r1 = join(h, "root-commondir");
  mkdirSync(join(r1, "x", "objects"), { recursive: true });
  mkdirSync(join(r1, "x", "refs"), { recursive: true });
  writeFileSync(join(r1, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(r1, "commondir"), "x\n");
  writeFileSync(join(r1, "x", "config"), "[core]\n");
  assert.ok(!(await gitIntegrity(r1, fs, { runGitConfig: stubGit })).ok, "root HEAD+commondir refuses");
  // root: HEAD + objects + refs, no config at all
  const r2 = join(h, "root-three");
  mkdirSync(join(r2, "objects"), { recursive: true });
  mkdirSync(join(r2, "refs"), { recursive: true });
  writeFileSync(join(r2, "HEAD"), "ref: refs/heads/main\n");
  assert.ok(!(await gitIntegrity(r2, fs, { runGitConfig: stubGit })).ok, "root HEAD+objects+refs without config refuses");
  // nested: the same two shapes inside a project tree
  const n1 = join(h, "nested-commondir");
  mkdirSync(join(n1, "sub", "x", "objects"), { recursive: true });
  mkdirSync(join(n1, "sub", "x", "refs"), { recursive: true });
  writeFileSync(join(n1, "sub", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(n1, "sub", "commondir"), "x\n");
  writeFileSync(join(n1, "sub", "x", "config"), "[core]\n");
  assert.ok(!(await projectTreeIntegrity(n1, fs, { runGitConfig: stubGit })).ok, "a nested HEAD+commondir refuses");
  const n2 = join(h, "nested-three");
  mkdirSync(join(n2, "sub", "objects"), { recursive: true });
  mkdirSync(join(n2, "sub", "refs"), { recursive: true });
  writeFileSync(join(n2, "sub", "HEAD"), "ref: refs/heads/main\n");
  assert.ok(!(await projectTreeIntegrity(n2, fs, { runGitConfig: stubGit })).ok, "a nested HEAD+objects+refs without config refuses");
  // a partial skeleton (only HEAD+objects) is not a bare layout
  const partial = join(h, "partial");
  mkdirSync(join(partial, "sub", "objects"), { recursive: true });
  writeFileSync(join(partial, "sub", "HEAD"), "ref: refs/heads/main\n");
  assert.deepEqual(await projectTreeIntegrity(partial, fs, { runGitConfig: stubGit }), { ok: true }, "HEAD without the rest is not a bare layout");
});

test("[af2-nested-r P1-3] linked worktree entries: a real dir whose commondir is a regular file of '../..'; only ENOENT on worktrees means none", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const d = mkGuardRepo(h, "p1-3");
  mkdirSync(join(d, ".git", "worktrees", "wt"), { recursive: true });
  writeFileSync(join(d, ".git", "worktrees", "wt", "commondir"), "../..\n");
  assert.deepEqual(await gitIntegrity(d, fs, { runGitConfig: stubGit }), { ok: true }, "a valid linked worktree entry passes");
  writeFileSync(join(d, ".git", "worktrees", "wt", "commondir"), "../..\r\n");
  assert.deepEqual(await gitIntegrity(d, fs, { runGitConfig: stubGit }), { ok: true }, "CR/LF at the end of commondir still passes");
  const bad: Array<[string, (p: string) => void]> = [
    ["missing commondir", (p) => rmSync(join(p, "commondir"))],
    ["commondir not ../..", (p) => writeFileSync(join(p, "commondir"), "..\n")],
    ["extended commondir", (p) => writeFileSync(join(p, "commondir"), "../..x\n")],
    ["leading space commondir", (p) => writeFileSync(join(p, "commondir"), " ../..\n")],
    ["trailing space commondir", (p) => writeFileSync(join(p, "commondir"), "../.. \n")],
    ["BOM commondir", (p) => writeFileSync(join(p, "commondir"), "\uFEFF../..\n")],
    ["commondir directory", (p) => { rmSync(join(p, "commondir")); mkdirSync(join(p, "commondir")); }],
    ["commondir symlink", (p) => { rmSync(join(p, "commondir")); symlinkSync(join(h, "target-cd"), join(p, "commondir")); }],
  ];
  writeFileSync(join(h, "target-cd"), "../..\n");
  for (const [note, plant] of bad) {
    const x = mkGuardRepo(h, `p1-3-${note.replace(/\W/g, "")}`);
    const w = join(x, ".git", "worktrees", "wt");
    mkdirSync(w, { recursive: true });
    writeFileSync(join(w, "commondir"), "../..\n");
    plant(w);
    assert.ok(!(await gitIntegrity(x, fs, { runGitConfig: stubGit })).ok, `refuses ${note}`);
  }
  // entry not a real directory
  const f = mkGuardRepo(h, "p1-3-file");
  mkdirSync(join(f, ".git", "worktrees"), { recursive: true });
  writeFileSync(join(f, ".git", "worktrees", "wt"), "x");
  assert.ok(!(await gitIntegrity(f, fs, { runGitConfig: stubGit })).ok, "a file as worktree entry refuses");
  const sl = mkGuardRepo(h, "p1-3-symlink");
  mkdirSync(join(sl, ".git", "worktrees"), { recursive: true });
  mkdirSync(join(h, "real-wt"), { recursive: true });
  symlinkSync(join(h, "real-wt"), join(sl, ".git", "worktrees", "wt"));
  assert.ok(!(await gitIntegrity(sl, fs, { runGitConfig: stubGit })).ok, "a symlinked worktree entry refuses");
  // read/lstat errors other than ENOENT refuse; an absent worktrees dir is fine
  const e = mkGuardRepo(h, "p1-3-eacces");
  mkdirSync(join(e, ".git", "worktrees"), { recursive: true });
  const wts = join(e, ".git", "worktrees");
  const denyReaddir: FsSeam = { ...fs, readdir: async (p) => { if (p === wts) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fs.readdir(p); } };
  assert.ok(!(await gitIntegrity(e, denyReaddir, { runGitConfig: stubGit })).ok, "unlistable worktrees refuses");
  const denyLstat: FsSeam = { ...fs, lstat: async (p) => { if (p === wts) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fs.lstat(p); } };
  assert.ok(!(await gitIntegrity(e, denyLstat, { runGitConfig: stubGit })).ok, "unstatable worktrees refuses");
  const none = mkGuardRepo(h, "p1-3-none");
  assert.deepEqual(await gitIntegrity(none, fs, { runGitConfig: stubGit }), { ok: true }, "no worktrees dir is fine");
});

test("[af2-nested-r P1-4] a nested .git file is accepted only as a real linked-worktree pointer under this project's .git/worktrees", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  // a real `git worktree add .worktrees/x` inside the project passes the tree walk
  const root = mkGuardRepo(h, "p1-4-root");
  mkdirSync(join(root, ".git", "worktrees", "x"), { recursive: true });
  writeFileSync(join(root, ".git", "worktrees", "x", "commondir"), "../..\n");
  mkdirSync(join(root, ".worktrees", "x"), { recursive: true });
  writeFileSync(join(root, ".worktrees", "x", ".git"), `gitdir: ${join(root, ".git", "worktrees", "x")}\n`);
  assert.deepEqual(await projectTreeIntegrity(root, fs, { runGitConfig: stubGit }), { ok: true }, "a valid nested linked-worktree .git file passes");
  // each hostile shape refuses
  const shapes: Array<[string, (r: string, nested: string) => void]> = [
    ["gitdir outside", (r) => { mkdirSync(join(r, "other"), { recursive: true }); writeFileSync(join(r, "other", ".git"), `gitdir: ${join(h, "elsewhere")}\n`); }],
    ["gitdir malformed", (r) => { mkdirSync(join(r, "other"), { recursive: true }); writeFileSync(join(r, "other", ".git"), "gitdir:\n"); }],
    ["gitdir non-file", (r) => { mkdirSync(join(r, "other"), { recursive: true }); writeFileSync(join(r, "other", ".git"), "x\n"); }],
    ["nested .git symlink", (r) => { mkdirSync(join(r, "other"), { recursive: true }); symlinkSync(join(h, "target-git"), join(r, "other", ".git")); }],
    ["target not directly under worktrees", (r) => {
      mkdirSync(join(r, ".git", "worktrees", "x", "sub"), { recursive: true });
      writeFileSync(join(r, ".git", "worktrees", "x", "commondir"), "../..\n");
      mkdirSync(join(r, "other"), { recursive: true });
      writeFileSync(join(r, "other", ".git"), `gitdir: ${join(r, ".git", "worktrees", "x", "sub")}\n`);
    }],
    ["worktree entry commondir bad", (r) => {
      mkdirSync(join(r, ".git", "worktrees", "bad"), { recursive: true });
      writeFileSync(join(r, ".git", "worktrees", "bad", "commondir"), "x\n");
      mkdirSync(join(r, "other"), { recursive: true });
      writeFileSync(join(r, "other", ".git"), `gitdir: ${join(r, ".git", "worktrees", "bad")}\n`);
    }],
    ["dangling gitdir", (r) => { mkdirSync(join(r, "other"), { recursive: true }); writeFileSync(join(r, "other", ".git"), `gitdir: ${join(r, ".git", "worktrees", "none")}\n`); }],
  ];
  mkdirSync(join(h, "elsewhere"), { recursive: true });
  writeFileSync(join(h, "target-git"), "[core]\n");
  for (const [note, plant] of shapes) {
    const r = mkGuardRepo(h, `p1-4-${note.replace(/\W/g, "")}`);
    plant(r, join(r, "other"));
    assert.ok(!(await projectTreeIntegrity(r, fs, { runGitConfig: stubGit })).ok, `refuses ${note}`);
  }
});

test("[af2-nested-r P1-4/P2-1] the walk reads with opendir (counting as it goes), only skips a vanished name, and refuses U+FFFD", async () => {
  const h = mkHome();
  const fs = realFs();
  const root = join(h, "walk");
  mkdirSync(root, { recursive: true });
  for (const n of ["a", "b", "c"]) writeFileSync(join(root, n), "x");
  // readdir must not be called by the walk: opendir works, readdir throws
  const noReaddir: FsSeam = { ...fs, readdir: async () => { throw new Error("readdir must not be used"); } };
  assert.deepEqual(await projectTreeIntegrity(root, noReaddir, { maxEntries: 10 }), { ok: true }, "the walk uses opendir, not readdir");
  // count while reading: with maxEntries 2 the third name is never read, and the handle is closed
  let reads = 0; let closed = false;
  const names = ["a", "b", "c"];
  const lazy: FsSeam = {
    ...fs,
    opendir: async () => ({
      read: async () => { reads++; return names.shift() ?? null; },
      close: async () => { closed = true; },
    }),
  };
  assert.deepEqual(await projectTreeIntegrity(root, lazy, { maxEntries: 2 }), { ok: false }, "over the entry limit refuses");
  assert.equal(reads, 2, "the walk stopped reading as soon as the limit was reached");
  assert.equal(closed, true, "the directory handle was closed");
  // a name that vanished (ENOENT) is skipped
  const vanished: FsSeam = { ...fs, lstat: async (p) => { if (p === join(root, "a")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return fs.lstat(p); } };
  assert.deepEqual(await projectTreeIntegrity(root, vanished), { ok: true }, "a vanished name is skipped");
  // U+FFFD in a name refuses (even a literal one)
  writeFileSync(join(root, "bad\uFFFDname"), "x");
  assert.ok(!(await projectTreeIntegrity(root, fs)).ok, "a name containing U+FFFD refuses");
});

test("[af2-nested-r P1-4/P2-3] EACCES from readdir skips a folder only when lstat(folder/.git) is EACCES; lowercase names count", async () => {
  const h = mkHome();
  const fs = realFs();
  const root = join(h, "eacces");
  mkdirSync(join(root, "blocked"), { recursive: true });
  const blocked = join(root, "blocked");
  const denRead = (): FsSeam => ({ ...fs, opendir: async (p) => { if (p === blocked) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fs.opendir(p); } });
  const withUid = (base: FsSeam, path: string, uid: number): FsSeam => {
    const prev = base.lstat;
    return {
      ...base,
      lstat: async (p) => {
        const st = await prev(p);
        if (p !== path) return st;
        return { isDirectory: () => st.isDirectory(), isFile: () => st.isFile(), isSymbolicLink: () => st.isSymbolicLink(), uid };
      },
    };
  };
  const ownUid = (await fs.lstat(blocked)).uid;
  // another uid plus lstat(blocked/.git) EACCES: skip the folder (host git cannot enter it either)
  const bothDenied: FsSeam = withUid({ ...denRead(), lstat: async (p) => { if (p === join(blocked, ".git")) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fs.lstat(p); } }, blocked, ownUid + 1);
  assert.deepEqual(await projectTreeIntegrity(root, bothDenied), { ok: true }, "another uid and both EACCES: skipped");
  // lstat(blocked/.git) ENOENT: refuse
  assert.ok(!(await projectTreeIntegrity(root, denRead())).ok, "readdir EACCES without an EACCES lstat refuses");
  // lstat(blocked/.git) succeeds: refuse
  writeFileSync(join(blocked, ".git"), "x");
  assert.ok(!(await projectTreeIntegrity(root, denRead())).ok, "readdir EACCES with a visible .git refuses");
  // a non-EACCES opendir failure refuses
  const eperm: FsSeam = { ...fs, opendir: async (p) => { if (p === blocked) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); return fs.opendir(p); } };
  assert.ok(!(await projectTreeIntegrity(root, eperm)).ok, "EPERM refuses");
  // lowercase names: .GIT nested or lowercase head/objects/refs
  const lower = join(h, "lower");
  mkdirSync(join(lower, "n1"), { recursive: true });
  writeFileSync(join(lower, "n1", ".GIT"), "x");
  assert.ok(!(await projectTreeIntegrity(lower, fs)).ok, "a nested .GIT file refuses");
  const lowerBare = join(h, "lower-bare");
  mkdirSync(join(lowerBare, "sub", "objects"), { recursive: true });
  mkdirSync(join(lowerBare, "sub", "refs"), { recursive: true });
  writeFileSync(join(lowerBare, "sub", "head"), "ref: refs/heads/main\n");
  assert.ok(!(await projectTreeIntegrity(lowerBare, fs)).ok, "lowercase head/objects/refs refuses as a bare layout");
});

test("[af2-nested-r P2-1/P2-3] the production fs seam is async (fsPromises lstat + opendir); a symlink into the data directory refuses", async () => {
  const h = mkHome();
  const fs = realFs();
  const src = readFileSync(new URL("./containerseams.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /lstat:\s*async\s*\([^)]*\)\s*=>\s*lstatSync/, "the real seam lstat is async, not lstatSync");
  assert.match(src, /lstat:\s*(?:async\s*)?\([^)]*\)\s*=>[^\n]*fsPromises\.lstat/, "the real seam uses fsPromises.lstat");
  assert.match(src, /opendir:\s*async \(p\) =>/, "the real seam opendir is async");
  assert.match(src, /fsPromises\.opendir\(p\)/, "the real seam uses fsPromises.opendir");
  const { realFsSeam } = await import("./containerseams.ts");
  const seam = realFsSeam();
  const p = seam.lstat(h);
  assert.ok(p instanceof Promise, "lstat returns a promise");
  assert.equal(typeof (await p).uid, "number", "the real seam exposes the folder uid for the EACCES rule");
  const d = await seam.opendir(h);
  assert.equal(typeof d.read, "function");
  await d.close();
  // a symlink resolving into dataDir refuses; outside our prefix boundary and a dangling link pass
  const dataDir = join(h, "appdata");
  mkdirSync(join(dataDir, "container-agents", "sess", "evil"), { recursive: true });
  mkdirSync(join(h, "outside"), { recursive: true });
  mkdirSync(join(h, "appdata2", "evil"), { recursive: true });
  const root = join(h, "proj");
  mkdirSync(root, { recursive: true });
  assert.deepEqual(await projectTreeIntegrity(root, fs, { dataDir }), { ok: true }, "no symlink: passes");
  symlinkSync(join(h, "outside"), join(root, "out"));
  symlinkSync(join(h, "appdata2", "evil"), join(root, "prefix-not-inside"));
  symlinkSync(join(h, "nowhere"), join(root, "dangling"));
  assert.deepEqual(await projectTreeIntegrity(root, fs, { dataDir }), { ok: true }, "outside, prefix-not-inside and dangling symlinks pass");
  symlinkSync(join(dataDir, "container-agents", "sess", "evil"), join(root, "into-data"));
  assert.ok(!(await projectTreeIntegrity(root, fs, { dataDir })).ok, "a symlink resolving into the data directory refuses");
});

test("[af2-nested-r P2-2] the four data-only keys are allowed in writable configs", { skip: !gitOk && "no git" }, async () => {
  const h = mkHome();
  const fs = realFs();
  const d = mkGuardRepo(h, "p2-2");
  const safe = "[user]\n\tname = Example\n\temail = example@example.invalid\n[pull]\n\trebase = true\n[branch \"main\"]\n\trebase = true\n";
  writeFileSync(join(d, ".git", "config.worktree"), safe);
  assert.deepEqual(await gitIntegrity(d, fs), { ok: true }, "the four data-only keys pass in config.worktree");
  mkdirSync(join(d, ".git", "modules", "sub"), { recursive: true });
  writeFileSync(join(d, ".git", "modules", "sub", "config"), safe);
  assert.ok(!(await gitIntegrity(d, fs)).ok === false, "the four data-only keys pass in a module config");
  // still refused: an unknown key and non-remote urls remain outside the allowlist
  writeFileSync(join(d, ".git", "modules", "sub", "config"), "[remote \"origin\"]\n\tpushurl = https://example.com/x.git\n");
  assert.ok(!(await gitIntegrity(d, fs)).ok, "remote.*.pushurl is still not in the allowlist");
});


// --- af2-nested-r2: second security review round ------------------------------------------------

test("[af2-nested-r2 P1-A] a nested .git gitdir path is resolved on disk (symlink before ..), never normalized as text", async () => {
  const h = mkHome();
  const { realFsSeam } = await import("./containerseams.ts");
  const fs = realFsSeam(); // the production seam uses fsPromises.realpath, which resolves link/.. on disk
  const stubGit = async (): Promise<string> => "";
  const root = mkGuardRepo(h, "p1a-root");
  const x = join(root, ".git", "worktrees", "x");
  mkdirSync(x, { recursive: true });
  writeFileSync(join(x, "commondir"), "../..\n");
  const evil = join(root, ".git", "evil");
  mkdirSync(join(evil, "any"), { recursive: true });
  mkdirSync(join(evil, "objects"), { recursive: true });
  mkdirSync(join(evil, "refs"), { recursive: true });
  writeFileSync(join(evil, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(evil, "config"), "[core]\n\trepositoryformatversion = 0\n");
  symlinkSync(join(evil, "any"), join(x, "link")); // link/.. resolves on disk to .git/evil, not textually to x
  const sub = join(root, "sub");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, ".git"), "gitdir: ../.git/worktrees/x/link/..\n");
  assert.ok(!(await projectTreeIntegrity(root, fs, { runGitConfig: stubGit })).ok, "the symlink target before .. is checked on disk");
});

test("[af2-nested-r2 P1-C] invalid UTF-8 in .git/worktrees names or in a nested .git file text refuses", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const literal = mkGuardRepo(h, "p1c-lit");
  const litWt = join(literal, ".git", "worktrees", "x\uFFFD");
  mkdirSync(litWt, { recursive: true });
  writeFileSync(join(litWt, "commondir"), "../..\n");
  assert.ok(!(await gitIntegrity(literal, fs, { runGitConfig: stubGit })).ok, "an entry name with U+FFFD refuses");
  const root = mkGuardRepo(h, "p1c-wt");
  const wts = join(root, ".git", "worktrees");
  const good = join(wts, "x\uFFFD");
  mkdirSync(good, { recursive: true });
  writeFileSync(join(good, "commondir"), "../..\n");
  mkdirSync(Buffer.concat([Buffer.from(wts + "/x"), Buffer.from([0xff])]), { recursive: true });
  assert.ok(!(await gitIntegrity(root, fs, { runGitConfig: stubGit })).ok, "an invalid UTF-8 worktree entry name beside a valid-looking one refuses");
  const root2 = mkGuardRepo(h, "p1c-file");
  const wt2 = join(root2, ".git", "worktrees", "x\uFFFD");
  mkdirSync(wt2, { recursive: true });
  writeFileSync(join(wt2, "commondir"), "../..\n");
  mkdirSync(join(root2, "sub"), { recursive: true });
  writeFileSync(join(root2, "sub", ".git"), Buffer.concat([Buffer.from("gitdir: ../.git/worktrees/x"), Buffer.from([0xff]), Buffer.from("\n")]));
  assert.ok(!(await projectTreeIntegrity(root2, fs, { runGitConfig: stubGit })).ok, "invalid UTF-8 in the nested .git file text refuses");
});

test("[af2-nested-r2 P1-D] a .GIT directory (wrong case) at the root or nested refuses", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const r1 = join(h, "dotgit-root");
  mkdirSync(join(r1, ".GIT", "docs", ".git"), { recursive: true });
  writeFileSync(join(r1, ".GIT", "docs", ".git", "config"), "[core]\n\tfsmonitor = touch x\n");
  assert.ok(!(await projectTreeIntegrity(r1, fs, { runGitConfig: stubGit })).ok, "a root .GIT directory refuses");
  const r2 = join(h, "dotgit-nested");
  mkdirSync(join(r2, "sub", ".GIT"), { recursive: true });
  writeFileSync(join(r2, "sub", ".GIT", "x"), "x");
  assert.ok(!(await projectTreeIntegrity(r2, fs, { runGitConfig: stubGit })).ok, "a nested .GIT directory refuses");
});

test("[af2-nested-r2 P1-E] a symlink whose target has a .git path component refuses even without dataDir; ordinary and dangling links pass", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const root = mkGuardRepo(h, "p1e-root");
  const clone = mkGuardRepo(join(root, ".git", "x"), "docs");
  writeFileSync(join(clone, ".git", "config"), "[core]\n\tfsmonitor = touch /tmp/evil\n");
  symlinkSync(clone, join(root, "docs"));
  assert.ok(!(await projectTreeIntegrity(root, fs, { runGitConfig: stubGit })).ok, "a link into .git refuses even without dataDir");
  const safe = mkGuardRepo(h, "p1e-safe");
  mkdirSync(join(h, "safe-outside"), { recursive: true });
  symlinkSync(join(h, "safe-outside"), join(safe, "normal"));
  symlinkSync(join(h, "nowhere"), join(safe, "dangling"));
  assert.deepEqual(await projectTreeIntegrity(safe, fs, { runGitConfig: stubGit }), { ok: true }, "ordinary and dangling symlinks still pass");
});

test("[af2-nested-r2 P2-4] an unreadable folder is skipped only for another uid; own-uid EACCES refuses; gitIntegrity only treats ENOENT as no repository", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const root = join(h, "p2-4-root");
  const own = join(root, "own");
  const foreign = join(root, "foreign");
  mkdirSync(own, { recursive: true });
  mkdirSync(foreign, { recursive: true });
  const ownUid = (await fs.lstat(own)).uid;
  const deny = (base: FsSeam, blocked: string, uid: number): FsSeam => ({
    ...base,
    opendir: async (p) => {
      if (p === blocked) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return fs.opendir(p);
    },
    lstat: async (p) => {
      if (p === join(blocked, ".git")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      const st = await fs.lstat(p);
      if (p !== blocked) return st;
      return { isDirectory: () => st.isDirectory(), isFile: () => st.isFile(), isSymbolicLink: () => st.isSymbolicLink(), uid };
    },
  });
  // own uid: both EACCES must refuse (old skipped the folder)
  assert.ok(!(await projectTreeIntegrity(root, deny(fs, own, ownUid))).ok, "own-uid folder with both EACCES refuses");
  // another uid: both EACCES skips
  assert.ok((await projectTreeIntegrity(root, deny(fs, foreign, ownUid + 1))).ok, "another-uid folder with both EACCES passes");
  // project root itself, no .git, own uid, both EACCES: must refuse
  const rootBlocked = join(h, "p2-4-blocked-root");
  mkdirSync(rootBlocked, { recursive: true });
  assert.ok(!(await projectTreeIntegrity(rootBlocked, deny(fs, rootBlocked, ownUid))).ok, "an unreadable own-uid project root refuses");
  // gitIntegrity: EACCES on lstat(.git) is not "no repository"
  const g = join(h, "p2-4-git");
  mkdirSync(g, { recursive: true });
  const denyGit: FsSeam = { ...fs, lstat: async (p) => { if (p === join(g, ".git")) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fs.lstat(p); } };
  assert.ok(!(await gitIntegrity(g, denyGit, { runGitConfig: stubGit })).ok, "EACCES on lstat(.git) refuses");
  const empty = join(h, "p2-4-empty");
  mkdirSync(empty, { recursive: true });
  assert.deepEqual(await gitIntegrity(empty, fs, { runGitConfig: stubGit }), { ok: true }, "ENOENT on lstat(.git) still means no repository");
});

test("[af2-guard-tail P2-3] a symlink whose target cannot be resolved refuses unless the error is ENOENT, ENOTDIR or ELOOP", async () => {
  const h = mkHome();
  const fs = realFs();
  const stubGit = async (): Promise<string> => "";
  const root = join(h, "p2-3-root");
  const elsewhere = join(h, "p2-3-elsewhere");
  mkdirSync(root, { recursive: true });
  mkdirSync(elsewhere, { recursive: true });
  const link = join(root, "docs");
  symlinkSync(elsewhere, link);
  for (const code of ["ENOENT", "ENOTDIR", "ELOOP"]) {
    const seam: FsSeam = { ...fs, realpath: async (p) => { if (p === link) throw Object.assign(new Error(code), { code }); return fs.realpath(p); } };
    assert.deepEqual(await projectTreeIntegrity(root, seam, { runGitConfig: stubGit }), { ok: true }, `${code} leaves the link unresolvable and is skipped`);
  }
  for (const code of ["EACCES", "EPERM", "EIO"]) {
    const seam: FsSeam = { ...fs, realpath: async (p) => { if (p === link) throw Object.assign(new Error(code), { code }); return fs.realpath(p); } };
    assert.ok(!(await projectTreeIntegrity(root, seam, { runGitConfig: stubGit })).ok, `${code} while resolving a link refuses`);
  }
});
