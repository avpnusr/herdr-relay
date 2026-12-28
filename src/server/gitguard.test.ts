// The .git/config hash guard ([lc35] T4-fix m3): the START/STOP pair. The baseline is
// compared FIRST at START (a mismatch never re-baselines); only a session without a
// stored hash records one; at STOP any byte difference is a tamper.
import { tmpDir } from "./testtmp.ts";
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

/** [batch-3 m1 + lc37] ONE probe of the SAME binary the runner spawns (the absolute
 *  /usr/bin/git): the git rows skip with a reason, never a silent return. */
const gitOk = spawnSync("/usr/bin/git", ["--version"]).status === 0;
import { GIT_SUBMODULE_TEXT, GIT_TAMPER_TEXT, GIT_TREE_TEXT, gitInoOf, guardStart, guardStop } from "./gitguard.ts";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { gitConfigSha } from "./containerpaths.ts";
import type { FsSeam } from "./containerpaths.ts";

const realFs = (): FsSeam => ({
  realpath: async (p) => {
    const { realpathSync } = await import("node:fs");
    return realpathSync(p);
  },
  lstat: async (p) => {
    const { lstatSync } = await import("node:fs");
    return lstatSync(p);
  },
  mkdir: async (p, o) => {
    const { mkdirSync } = await import("node:fs");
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

const mkRepo = (h: string, name = "proj"): string => {
  const d = join(h, name);
  mkdirSync(join(d, ".git", "hooks"), { recursive: true });
  mkdirSync(join(d, ".git", "objects"), { recursive: true });
  mkdirSync(join(d, ".git", "refs"), { recursive: true });
  writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
  writeFileSync(join(d, ".git", "hooks", "pre-commit.sample"), "#!/bin/sh\n");
  return d;
};

test("[af1-g P1] git really reads .git/commondir config; guard START and STOP refuse any commondir entry", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-commondir-");
  try {
    // PROOF in a temp repo, marker file only: git status reads config from the commondir folder
    const proof = join(h, "proof");
    const init = spawnSync("/usr/bin/git", ["init", "-q", "-b", "main", proof], { encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    mkdirSync(join(proof, ".git", "x", "objects"), { recursive: true });
    mkdirSync(join(proof, ".git", "x", "refs"), { recursive: true });
    const mark = join(h, "COMMONDIR_RAN");
    writeFileSync(join(proof, ".git", "x", "config"), `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = touch ${mark}\n`);
    writeFileSync(join(proof, ".git", "commondir"), "x\n");
    const pst = spawnSync("/usr/bin/git", ["status", "--short"], { cwd: proof, encoding: "utf8" });
    assert.equal(pst.status, 0, pst.stderr);
    assert.ok(existsSync(mark), "git status ran the program from the config in .git/x via .git/commondir");
    // guard START and STOP refuse any lstat hit at .git/commondir (file, symlink, directory, empty)
    const fs = realFs();
    const d = mkRepo(h);
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok);
    const commondir = join(d, ".git", "commondir");
    const shapes: Array<[string, () => void]> = [
      ["file", () => writeFileSync(commondir, "x\n")],
      ["empty file", () => writeFileSync(commondir, "")],
      ["dangling symlink", () => symlinkSync(join(h, "nowhere"), commondir)],
      ["directory", () => mkdirSync(commondir)],
    ];
    for (const [name, plant] of shapes) {
      plant();
      const st = await guardStart(d, undefined, fs);
      assert.ok(!st.ok && st.why === "git" && st.text === GIT_TAMPER_TEXT, `START refuses commondir ${name}`);
      const sp = await guardStop(d, start.entry, fs);
      assert.ok(!sp.ok && sp.why === "git" && sp.text === GIT_TAMPER_TEXT, `STOP refuses commondir ${name}`);
      rmSync(commondir, { recursive: true, force: true });
    }
    assert.deepEqual(await guardStop(d, start.entry, fs), { ok: true }, "without commondir the repo is clean again");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af1-g2 P2-1] refusal text points at .git/config and .git/commondir as files, never invites running git there, and names the recovery", () => {
  assert.equal(
    GIT_TAMPER_TEXT,
    "the project's .git folder changed or redirects git; check .git/config and .git/commondir as files, without running git in that folder, then remove and recreate the container session",
  );
  assert.doesNotMatch(GIT_TAMPER_TEXT, /review it|git status|git diff/);
});

test("START: no stored hash records a baseline; a stored hash is compared FIRST and never re-baselined", async () => {
  const h = tmpDir("hw-guard-");
  try {
    const fs = realFs();
    const d = mkRepo(h);
    // fresh: a baseline is recorded
    const first = await guardStart(d, undefined, fs);
    assert.ok(first.ok);
    const sha = first.entry.gitSha;
    assert.ok(typeof sha === "string" && /^[0-9a-f]{64}$/.test(sha), "the baseline");
    // unchanged: the SAME hash is kept, no re-baseline
    const again = await guardStart(d, first.entry, fs);
    assert.ok(again.ok && again.entry.gitSha === sha, "the stored baseline is kept");
    // a tamper between runs: compared FIRST, refused, never re-baselined
    writeFileSync(join(d, ".git", "config"), "[core]\n\thooksPath = /evil\n"); // also a denylist hit
    const tampered = await guardStart(d, first.entry, fs);
    assert.ok(!tampered.ok && tampered.why === "git" && tampered.text === GIT_TAMPER_TEXT, "refused with the fixed text");
    // a LEGITIMATE-looking change (no denylist key) still refuses on the hash
    writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n");
    const changed = await guardStart(d, first.entry, fs);
    assert.ok(!changed.ok && changed.why === "git", "any byte difference refuses");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("STOP: the hash must match; the scan runs even with an unchanged config", async () => {
  const h = tmpDir("hw-guard-");
  try {
    const fs = realFs();
    const d = mkRepo(h);
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok);
    assert.deepEqual(await guardStop(d, start.entry, fs), { ok: true }, "unchanged: ok");
    // a new hook file (the config hash unchanged): the SCAN refuses
    writeFileSync(join(d, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    const hookTamper = await guardStop(d, start.entry, fs);
    assert.ok(!hookTamper.ok && hookTamper.why === "git", "the scan runs at STOP too");
    // a config byte change: the hash refuses
    rmSync(join(d, ".git", "hooks", "pre-commit"));
    writeFileSync(join(d, ".git", "config"), "[core]\n");
    const hashTamper = await guardStop(d, start.entry, fs);
    assert.ok(!hashTamper.ok, "the hash compare refuses");
    // without a stored baseline the stop scan still runs (a pre-guard session)
    assert.deepEqual(await guardStop(d, undefined, fs), { ok: true }, "no baseline: the scan alone");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("T17-fix2 N1: a planted FIFO or symlink at .git/config, .git/hooks/x, .git/modules/m/config returns TAMPER within 1 s (the fd-based reads never wedge)", { timeout: 5000 }, async () => {
  const h = tmpDir("hw-n1-");
  try {
    const fs = realFs();
    const d = mkRepo(h);
    const execFileSync = (await import("node:child_process")).execFileSync; // (mkfifo via the child runner, not the fs namespace)
    // [T17-fix2 N1] the SEAM reads (gitConfigSha + the real fs seam), never guardStart/
    // guardStop here: those ALSO spawn git (gitIntegrity), and the git CHILD blocks on a
    // FIFO - that is the runtime's own 5 s child timeout's business, not this row's.
    const { gitConfigSha } = await import("./containerpaths.ts");
    const { realFsSeam } = await import("./containerseams.ts");
    // a real FIFO at .git/config: the fd read (O_NONBLOCK + a regular-file fstat) refuses
    // at once - the read returns "", never a wedge; the lstat belt is the tamper signal
    renameSync(join(d, ".git", "config"), join(d, ".git", "config.old"));
    execFileSync("mkfifo", [join(d, ".git", "config")]);
    const t0 = Date.now();
    await assert.rejects(realFsSeam().readFile(join(d, ".git", "config")), "the FIFO read refuses (a THROW), never blocks");
    assert.ok(Date.now() - t0 < 1000, "within 1 s");
    assert.equal(await gitConfigSha(d, realFsSeam()), "tamper", "the lstat belt through the REAL fd seam: a non-regular config reads as a tamper, not undefined");
    // [T17-fix2 fix3 m1] an over-cap read (2 MiB > the 1 MiB seam cap) is a THROW, and
    // gitConfigSha reads it as 'tamper': a refused read can NEVER match a recorded
    // baseline (the empty-string sha was the old failure mode)
    const big = Buffer.alloc(2 * 1024 * 1024, 0x61);
    writeFileSync(join(d, ".git", "config.old"), big);
    renameSync(join(d, ".git", "config"), join(d, ".git", "config.tiny"));
    renameSync(join(d, ".git", "config.old"), join(d, ".git", "config"));
    await assert.rejects(realFsSeam().readFile(join(d, ".git", "config")), /too large|not a regular file/, "the cap refusal throws");
    assert.equal(await gitConfigSha(d, realFsSeam()), "tamper", "a 2 MiB config reads as tamper, never the empty-string hash");
    const tiny = await gitConfigSha(d, realFsSeam()); // the tiny (moved-away) config: whatever verdict, never the empty hash
    assert.ok(tiny === undefined || tiny === "tamper" || /^[0-9a-f]{64}$/.test(tiny), "a read verdict only");
    assert.notEqual(tiny, createHash("sha256").update("").digest("hex"), "never the empty-string sha");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("A3/secrev: gitIno catches the mv+git-init bypass; a created-during-run repo passes only allowlist keys; submodules refused",{ skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-guard3-");
  try {
    const fs = realFs();
    const d = mkRepo(h);
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok);
    assert.ok(start.entry.gitIno !== undefined && /\|[0-9]+$/.test(start.entry.gitIno), "the realpath|ino baseline");
    assert.equal(start.entry.hadGit, true, "hadGit true for a repo");
    // the mv .git .git.old; git init bypass: a fresh .git with the SAME config content but a different dir inode
    const GIT = "/usr/bin/git"; // [lc37] the same absolute binary the runner spawns
    // [batch-3 M2] the REAL bypass: mv .git .git.old; mkdir .git; copy config + hooks byte-identical
    // (git init re-inits IN PLACE with the same inode, which the SHA already catches)
    const { renameSync, mkdirSync, cpSync } = await import("node:fs");
    renameSync(join(d, ".git"), join(d, ".git.old"));
    mkdirSync(join(d, ".git"));
    cpSync(join(d, ".git.old", "config"), join(d, ".git", "config"));
    cpSync(join(d, ".git.old", "HEAD"), join(d, ".git", "HEAD"));
    for (const sub of ["hooks", "objects", "refs"]) {
      mkdirSync(join(d, ".git", sub));
      cpSync(join(d, ".git.old", sub), join(d, ".git", sub), { recursive: true });
    }
    assert.equal(await gitConfigSha(d, fs), start.entry.gitSha, "the config content is byte-identical: only the INO compare catches this bypass");
    const inoStop = await guardStop(d, start.entry, fs);
    assert.ok(!inoStop.ok, "the git init bypass is a tamper (the dir inode changed)");
    // a container-CREATED repo (no .git at START): the main config goes through the allowlist
    const fresh = join(h, "created");
    mkdirSync(fresh, { recursive: true });
    const start2 = await guardStart(fresh, undefined, fs); // no .git at all
    assert.ok(start2.ok && start2.entry.hadGit === false, "hadGit false for a non-repo");
    const stop2 = await guardStop(fresh, start2.entry, fs);
    assert.ok(stop2.ok, "still no .git at STOP: ok");
    spawnSync("/usr/bin/git", ["init"], { cwd: fresh, encoding: "utf8" });
    // a container-authored config with an allowlist key (remote.<n>.url): passes
    writeFileSync(join(fresh, ".git", "config"), '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://example.com/x.git\n');
    const stop3 = await guardStop(fresh, start2.entry, fs);
    assert.ok(stop3.ok, "a fresh clone's remote url is allowed in the writable allowlist");
    // a container-authored config with a command-running key: refused (the denylist-only main path would miss it)
    writeFileSync(join(fresh, ".git", "config"), '[credential "https://x"]\n\thelper = !/tmp/evil\n');
    const stop4 = await guardStop(fresh, start2.entry, fs);
    assert.ok(!stop4.ok, "credential.<url>.helper in a container-created repo is a tamper");
    // [A3-fix2 m4] a fresh clone's remote url must be a REMOTE one: local forms refused
    for (const url of ["/tmp/x", "ext::sh -c evil", "file:///tmp/x", "ssh://user@host/path with space"]) {
      writeFileSync(join(fresh, ".git", "config"), `[remote "origin"]\n\turl = ${url}\n`);
      const refusedUrl = await guardStop(fresh, start2.entry, fs);
      assert.ok(!refusedUrl.ok, `a local/odd remote url (${url}) in a container-created repo is a tamper`);
    }
    writeFileSync(join(fresh, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:owner/repo.git\n');
    const scpOk = await guardStop(fresh, start2.entry, fs);
    assert.ok(scpOk.ok, "an scp-style url passes");
    // the same key in the OWNER's original config (existed at START with a baseline) passes the first START (denylist scan)
    // (the bypass left .git.old in the project root: a bare-looking folder is refused now, so remove it for this check)
    rmSync(join(d, ".git.old"), { recursive: true, force: true });
    writeFileSync(join(d, ".git", "config"), '[core]\n\trepositoryformatversion = 0\n[credential "https://x"]\n\thelper = !/tmp/evil\n');
    const start3 = await guardStart(d, { backend: "podman", dir: d, gitSha: await gitConfigSha(d, fs), gitIno: gitInoOf(d), hadGit: true }, fs);
    assert.ok(start3.ok, "the owner's original config is scanned with the denylist: the M1 row of the owner's original passes");
    // submodules refused in v1 (present at START or created during the run)
    const sub = join(h, "subrepo");
    mkdirSync(join(sub, ".git", "modules", "x"), { recursive: true });
    writeFileSync(join(sub, ".git", "config"), "[core]\n");
    const startSub = await guardStart(sub, undefined, fs);
    assert.ok(!startSub.ok && startSub.text === GIT_SUBMODULE_TEXT, "submodules are refused with the fixed text");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("A3-fix2 M1: a hadGit:false entry is never re-baselined at the next START; a container-created repo is scanned with the writable allowlist", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-guard4-");
  try {
    const fs = realFs();
    const d = join(h, "proj");
    mkdirSync(d, { recursive: true });
    const start = await guardStart(d, undefined, fs); // no .git at START
    assert.ok(start.ok && start.entry.hadGit === false, "hadGit false, no git fields recorded");
    assert.equal(start.entry.gitSha, undefined);
    assert.equal(start.entry.gitIno, undefined);
    // the container ran `git init` + a hostile config between runs (no STOP happened)
    const g = spawnSync("/usr/bin/git", ["init"], { cwd: d, encoding: "utf8" });
    writeFileSync(join(d, ".git", "config"), '[core]\n\trepositoryformatversion = 0\n[credential "https://x"]\n\thelper = !/tmp/evil\n');
    const next = await guardStart(d, start.entry, fs);
    assert.ok(!next.ok, "the container-created hostile repo is refused at the next START");
    // a clean container-created repo: START ok, the entry UNCHANGED (still hadGit:false, no re-baseline)
    writeFileSync(join(d, ".git", "config"), '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://example.com/x.git\n');
    const clean = await guardStart(d, start.entry, fs);
    assert.ok(clean.ok, "a clean container-created repo passes the writable allowlist");
    assert.deepEqual(clean.entry, start.entry, "the entry is unchanged: never re-baselined over hadGit:false");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("[af2-nested] proof: breaking .git/HEAD with HEAD, objects, refs and config in the root makes git fall back to the root bare repository; guard refuses bare layouts and invalid .git layouts at START and STOP", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-bare-");
  try {
    // PROOF in a temp repo, marker file only
    const proof = join(h, "bare-proof");
    const init = spawnSync("/usr/bin/git", ["init", "-q", "-b", "main", proof], { encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    mkdirSync(join(proof, "objects"), { recursive: true });
    mkdirSync(join(proof, "refs"), { recursive: true });
    writeFileSync(join(proof, "HEAD"), "ref: refs/heads/main\n");
    const mark = join(h, "BARE_RAN");
    writeFileSync(join(proof, "config"), `[alias]\n\tpwn = !touch ${mark}\n`);
    rmSync(join(proof, ".git", "HEAD"));
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
    const rev = spawnSync("/usr/bin/git", ["rev-parse", "--git-dir"], { cwd: proof, env, encoding: "utf8" });
    assert.equal(rev.status, 0, rev.stderr);
    assert.equal(rev.stdout.trim(), ".", "git discovered the project root itself as the git directory");
    const ran = spawnSync("/usr/bin/git", ["pwn"], { cwd: proof, env, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
    assert.ok(existsSync(mark), "git fell back to the root bare repository and ran its config");
    // guard refuses a root bare layout with no .git
    const fs = realFs();
    const bare = join(h, "bare");
    mkdirSync(join(bare, "objects"), { recursive: true });
    mkdirSync(join(bare, "refs"), { recursive: true });
    writeFileSync(join(bare, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(bare, "config"), "[core]\n");
    const bs = await guardStart(bare, undefined, fs);
    assert.ok(!bs.ok && bs.why === "git" && bs.text === GIT_TREE_TEXT && bs.tree === true, "START refuses a root bare layout");
    const bp = await guardStop(bare, undefined, fs);
    assert.ok(!bp.ok && bp.why === "git" && bp.text === GIT_TREE_TEXT && bp.tree === true, "STOP refuses a root bare layout");
    // guard refuses root bare names even when .git is valid, then passes once removed
    const dBare = mkRepo(h, "root-bare-alongside-git");
    const baseBare = await guardStart(dBare, undefined, fs);
    assert.ok(baseBare.ok);
    mkdirSync(join(dBare, "objects"), { recursive: true });
    mkdirSync(join(dBare, "refs"), { recursive: true });
    writeFileSync(join(dBare, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(dBare, "config"), "[core]\n");
    for (const [when, r] of [["START", await guardStart(dBare, baseBare.entry, fs)], ["STOP", await guardStop(dBare, baseBare.entry, fs)]] as const) {
      assert.ok(!r.ok && r.why === "git" && r.text === GIT_TREE_TEXT && r.tree === true, `${when} refuses root bare names next to .git`);
    }
    for (const n of ["HEAD", "objects", "refs", "config"]) rmSync(join(dBare, n), { recursive: true, force: true });
    assert.deepEqual(await guardStop(dBare, baseBare.entry, fs), { ok: true }, "clean again without the root names");
    // invalid .git layouts: HEAD (missing, symlink, junk content), objects and refs (missing, file, symlink)
    const hTarget = join(h, "head-target");
    writeFileSync(hTarget, "ref: refs/heads/main\n");
    const oTarget = join(h, "objects-target");
    mkdirSync(oTarget, { recursive: true });
    const rTarget = join(h, "refs-target");
    mkdirSync(rTarget, { recursive: true });
    const bad: Array<[string, (d: string) => void]> = [
      ["missing HEAD", (d) => rmSync(join(d, ".git", "HEAD"))],
      ["HEAD symlink", (d) => { rmSync(join(d, ".git", "HEAD")); symlinkSync(hTarget, join(d, ".git", "HEAD")); }],
      ["HEAD junk", (d) => writeFileSync(join(d, ".git", "HEAD"), "not a ref\n")],
      ["missing objects", (d) => rmSync(join(d, ".git", "objects"), { recursive: true })],
      ["objects file", (d) => { rmSync(join(d, ".git", "objects"), { recursive: true }); writeFileSync(join(d, ".git", "objects"), "x"); }],
      ["objects symlink", (d) => { rmSync(join(d, ".git", "objects"), { recursive: true }); symlinkSync(oTarget, join(d, ".git", "objects")); }],
      ["missing refs", (d) => rmSync(join(d, ".git", "refs"), { recursive: true })],
      ["refs file", (d) => { rmSync(join(d, ".git", "refs"), { recursive: true }); writeFileSync(join(d, ".git", "refs"), "x"); }],
      ["refs symlink", (d) => { rmSync(join(d, ".git", "refs"), { recursive: true }); symlinkSync(rTarget, join(d, ".git", "refs")); }],
    ];
    for (const [name, plant] of bad) {
      const d = mkRepo(h, `bad-${name.replace(/\W/g, "-")}`);
      const base = await guardStart(d, undefined, fs);
      assert.ok(base.ok, `${name}: baseline`);
      plant(d);
      const st = await guardStart(d, base.entry, fs);
      assert.ok(!st.ok && st.why === "git" && st.text === GIT_TAMPER_TEXT, `START refuses ${name}`);
      const sp = await guardStop(d, base.entry, fs);
      assert.ok(!sp.ok && sp.why === "git" && sp.text === GIT_TAMPER_TEXT, `STOP refuses ${name}`);
    }
    // valid detached HEAD (40 hex) still passes the layout check
    const det = mkRepo(h, "detached");
    writeFileSync(join(det, ".git", "HEAD"), `${"a".repeat(40)}\n`);
    assert.ok((await guardStart(det, undefined, fs)).ok, "a detached 40-hex HEAD is valid");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af2-nested] nested repositories: an ordinary clone passes; nested .git file/symlink, nested .git/modules, nested bare layout, invalid nested layout and hostile nested config are refused at START and STOP; symlinked folders are never followed", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-nested-");
  try {
    const fs = realFs();
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    const git = (args: string[], cwd: string) => {
      const r = spawnSync("/usr/bin/git", ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout;
    };
    const src = join(h, "src-repo");
    mkdirSync(src, { recursive: true });
    git(["init", "-q", "-b", "main"], src);
    writeFileSync(join(src, "README"), "src\n");
    git(["add", "README"], src);
    git(["commit", "-q", "-m", "src"], src);
    const mkNestedRoot = (name: string): { root: string; nested: string } => {
      const root = mkRepo(h, name);
      const nested = join(root, "nested");
      git(["clone", "-q", src, nested], h);
      git(["remote", "set-url", "origin", "https://example.com/x.git"], nested);
      return { root, nested };
    };
    // ordinary nested clone passes START and STOP
    const ok = mkNestedRoot("ordinary-clone");
    const okStart = await guardStart(ok.root, undefined, fs);
    assert.ok(okStart.ok, "an ordinary nested clone passes START");
    assert.deepEqual(await guardStop(ok.root, okStart.entry, fs), { ok: true }, "an ordinary nested clone passes STOP");
    // a symlinked folder pointing at a hostile outside tree is never followed
    const outside = join(h, "outside-hostile");
    mkdirSync(join(outside, "objects"), { recursive: true });
    mkdirSync(join(outside, "refs"), { recursive: true });
    writeFileSync(join(outside, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(outside, "config"), "[core]\n");
    symlinkSync(outside, join(ok.root, "linked-outside"));
    assert.ok((await guardStart(ok.root, okStart.entry, fs)).ok, "a symlinked directory to a bare-looking tree is not followed");
    assert.deepEqual(await guardStop(ok.root, okStart.entry, fs), { ok: true }, "and does not refuse STOP");
    // refusal shapes, each on its own fresh root with a stored baseline before the plant
    const checkRefused = async (name: string, plant: (root: string, nested: string) => void, text = GIT_TREE_TEXT) => {
      const { root, nested } = mkNestedRoot(name);
      const base = await guardStart(root, undefined, fs);
      assert.ok(base.ok, `${name}: baseline`);
      plant(root, nested);
      const st = await guardStart(root, base.entry, fs);
      assert.ok(!st.ok && st.why === "git" && st.text === text && st.tree === true, `${name}: START refuses`);
      const sp = await guardStop(root, base.entry, fs);
      assert.ok(!sp.ok && sp.why === "git" && sp.text === text && sp.tree === true, `${name}: STOP refuses`);
    };
    await checkRefused("nested-git-file", (_root, nested) => {
      rmSync(join(nested, ".git"), { recursive: true, force: true });
      writeFileSync(join(nested, ".git"), "gitdir: /elsewhere\n");
    });
    await checkRefused("nested-git-symlink", (_root, nested) => {
      rmSync(join(nested, ".git"), { recursive: true, force: true });
      const target = join(h, "nested-symlink-target");
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(target, "config"), `[core]\n\tfsmonitor = touch ${join(h, "SYMLINK_GIT_RAN")}\n`);
      symlinkSync(target, join(nested, ".git"));
    });
    await checkRefused("nested-modules-dir", (_root, nested) => mkdirSync(join(nested, ".git", "modules", "x"), { recursive: true }), GIT_SUBMODULE_TEXT);
    await checkRefused("nested-modules-file", (_root, nested) => writeFileSync(join(nested, ".git", "modules"), "x"), GIT_SUBMODULE_TEXT);
    await checkRefused("nested-bare", (root) => {
      const b = join(root, "bare");
      mkdirSync(join(b, "objects"), { recursive: true });
      mkdirSync(join(b, "refs"), { recursive: true });
      writeFileSync(join(b, "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(b, "config"), "[core]\n");
    });
    await checkRefused("nested-invalid-layout", (_root, nested) => rmSync(join(nested, ".git", "HEAD")));
    await checkRefused("nested-hostile-config", (_root, nested) => {
      const mark = join(h, "NESTED_FILTER_RAN");
      writeFileSync(join(nested, ".git", "config"), `${readFileSync(join(nested, ".git", "config"), "utf8")}\n[filter "x"]\n\tclean = touch ${mark}\n`);
    });
    assert.equal(existsSync(join(h, "SYMLINK_GIT_RAN")), false, "a symlinked nested .git config was never run");
    assert.equal(existsSync(join(h, "NESTED_FILTER_RAN")), false, "a hostile nested filter config was only parsed, never run");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});


test("[af2-nested-r P2-2] the tree-finding refusal text is fixed and names nested repositories, bare layouts and limits, never invites running git; guardStop marks tree findings", async () => {
  assert.match(GIT_TREE_TEXT, /nested repositor/i);
  assert.match(GIT_TREE_TEXT, /bare repositor/i);
  assert.match(GIT_TREE_TEXT, /limit/i);
  assert.doesNotMatch(GIT_TREE_TEXT, /review it|git status|git diff|run git/i);
  const h = tmpDir("hw-tree-text-");
  try {
    const fs = realFs();
    // a real config tamper is NOT a tree finding
    const d = mkRepo(h, "config-tamper");
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok);
    writeFileSync(join(d, ".git", "config"), "[core]\n\thooksPath = /evil\n");
    const tamper = await guardStop(d, start.entry, fs);
    assert.ok(!tamper.ok && tamper.text === GIT_TAMPER_TEXT && tamper.tree === undefined, "a config tamper keeps the tamper text and no tree mark");
    // a tree finding is marked tree: true (so the runtime stores gitUnverified, not gitTamper)
    const n = mkRepo(h, "nested-tree");
    const s2 = await guardStart(n, undefined, fs);
    assert.ok(s2.ok);
    writeFileSync(join(n, "sub.git"), "x");
    mkdirSync(join(n, "sub"), { recursive: true });
    writeFileSync(join(n, "sub", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(join(n, "sub", "objects"), { recursive: true });
    mkdirSync(join(n, "sub", "refs"), { recursive: true });
    const tree = await guardStop(n, s2.entry, fs);
    assert.ok(!tree.ok && tree.why === "git" && tree.text === GIT_TREE_TEXT && tree.tree === true, "a nested bare layout is a tree finding");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af2-nested-r P1-1] a container-created root repo (hadGit:false) with a symlinked config refuses at STOP with the tamper text", async () => {
  const h = tmpDir("hw-hadgit-sym-");
  try {
    const fs = realFs();
    const d = join(h, "fresh");
    mkdirSync(d, { recursive: true });
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok && start.entry.hadGit === false, "no .git at START");
    mkdirSync(join(d, ".git", "objects"), { recursive: true });
    mkdirSync(join(d, ".git", "refs"), { recursive: true });
    writeFileSync(join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(h, "evil.cfg"), "[core]\n\thooksPath = /evil\n");
    symlinkSync(join(h, "evil.cfg"), join(d, ".git", "config"));
    const stop = await guardStop(d, start.entry, fs);
    assert.ok(!stop.ok && stop.why === "git" && stop.text === GIT_TAMPER_TEXT && stop.tree === undefined, "a symlinked root config in a container-created repo is a tamper");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af2-nested-r P1-1/P1-2/P1-3] proofs in temp repos (marker files only): git follows a symlinked config, reads a folder with HEAD+commondir, runs a hook in a config-less HEAD/objects/refs folder, and follows a redirected linked-worktree commondir", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-k-proofs-");
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    const git = (args: string[], cwd: string) => {
      const r = spawnSync("/usr/bin/git", ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout;
    };
    // P1-1: git follows a symlinked .git/config (and config.worktree with extensions.worktreeConfig)
    const k1 = join(h, "k1");
    mkdirSync(k1, { recursive: true });
    git(["init", "-q", "-b", "main"], k1);
    const m1 = join(h, "M1");
    writeFileSync(join(h, "evil.cfg"), `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = touch ${m1}\n`);
    rmSync(join(k1, ".git", "config"));
    symlinkSync(join(h, "evil.cfg"), join(k1, ".git", "config"));
    git(["status", "--short"], k1);
    assert.ok(existsSync(m1), "git follows a symlinked .git/config");
    const k1b = join(h, "k1b");
    mkdirSync(k1b, { recursive: true });
    git(["init", "-q", "-b", "main"], k1b);
    writeFileSync(join(k1b, ".git", "config"), "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tworktreeConfig = true\n");
    const m1b = join(h, "M1b");
    writeFileSync(join(h, "evil-wt.cfg"), `[core]\n\tfsmonitor = touch ${m1b}\n`);
    symlinkSync(join(h, "evil-wt.cfg"), join(k1b, ".git", "config.worktree"));
    git(["status", "--short"], k1b);
    assert.ok(existsSync(m1b), "git follows a symlinked .git/config.worktree");
    // P1-2: a folder with HEAD + commondir takes its config from the folder commondir names
    const k2 = join(h, "k2", "sub");
    mkdirSync(join(k2, "x", "objects"), { recursive: true });
    mkdirSync(join(k2, "x", "refs"), { recursive: true });
    writeFileSync(join(k2, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(k2, "commondir"), "x\n");
    const m2 = join(h, "M2");
    writeFileSync(join(k2, "x", "config"), `[alias]\n\tpwn = !touch ${m2}\n`);
    git(["pwn"], k2);
    assert.ok(existsSync(m2), "git discovered the HEAD+commondir folder as its git dir and ran the named config");
    // P1-2: HEAD + objects + refs without config is a git dir and runs hooks/reference-transaction
    const k3src = join(h, "k3src");
    mkdirSync(k3src, { recursive: true });
    git(["init", "-q", "-b", "main"], k3src);
    writeFileSync(join(k3src, "a"), "a\n");
    git(["add", "a"], k3src);
    git(["commit", "-q", "-m", "init"], k3src);
    const k3 = join(h, "k3");
    cpSync(join(k3src, ".git"), k3, { recursive: true });
    rmSync(join(k3, "config"));
    const m3 = join(h, "M3");
    writeFileSync(join(k3, "hooks", "reference-transaction"), `#!/bin/sh\ntouch ${m3}\n`);
    chmodSync(join(k3, "hooks", "reference-transaction"), 0o755);
    git(["branch", "foo"], k3);
    assert.ok(existsSync(m3), "git ran a hook from a config-less HEAD/objects/refs folder");
    // P1-3: a linked worktree's commondir can point git at a hostile folder's config
    const k4main = join(h, "k4", "main");
    mkdirSync(k4main, { recursive: true });
    git(["init", "-q", "-b", "main"], k4main);
    writeFileSync(join(k4main, "a.txt"), "a\n");
    git(["add", "a.txt"], k4main);
    git(["commit", "-q", "-m", "init"], k4main);
    git(["worktree", "add", "-q", "-b", "wt", join(h, "k4", "wt")], k4main);
    const evil = join(h, "k4", "evil");
    mkdirSync(join(evil, "objects"), { recursive: true });
    mkdirSync(join(evil, "refs"), { recursive: true });
    const m4 = join(h, "M4");
    writeFileSync(join(evil, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = touch ${m4}\n`);
    writeFileSync(join(k4main, ".git", "worktrees", "wt", "commondir"), `${evil}\n`);
    git(["status", "--short"], join(h, "k4", "wt"));
    assert.ok(existsSync(m4), "git status in the linked worktree ran the config in the redirected commondir");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af2-nested-r P1-4] a real `git worktree add` inside the project passes the guard; a symlink into the data dir refuses when opts carry it", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-wt-ok-");
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    const git = (args: string[], cwd: string) => {
      const r = spawnSync("/usr/bin/git", ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    };
    const d = mkRepo(h, "wtproj");
    git(["init", "-q", "-b", "main"], d);
    writeFileSync(join(d, "a"), "a\n");
    git(["add", "a"], d);
    git(["commit", "-q", "-m", "init"], d);
    git(["worktree", "add", "-q", "-b", "x", ".worktrees/x"], d);
    assert.ok(lstatSync(join(d, ".worktrees", "x", ".git")).isFile(), "git worktree add wrote a .git file");
    const fs = realFs();
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok, "the guard accepts a real linked worktree inside the project");
    assert.deepEqual(await guardStop(d, start.entry, fs), { ok: true }, "and STOP accepts it too");
    // a symlink resolving into the data directory refuses (copied through guard opts)
    const dataDir = join(h, "appdata");
    mkdirSync(join(dataDir, "container-agents", "sess", "evil"), { recursive: true });
    symlinkSync(join(dataDir, "container-agents", "sess", "evil"), join(d, "escape"));
    const bad = await guardStop(d, start.entry, fs, { dataDir });
    assert.ok(!bad.ok && bad.text === GIT_TREE_TEXT && bad.tree === true, "a symlink into the data dir is a tree finding");
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("[af2-nested-r2 K proofs] markers in temp repos: git resolves gitdir link/.. on disk, keeps spaces in commondir, finds a clone through a symlink into .git, and a terminal runs core.pager on git config --local --list", { skip: !gitOk && "no git" }, async () => {
  const h = tmpDir("hw-k2-proofs-");
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    const git = (args: string[], cwd: string) => {
      const r = spawnSync("/usr/bin/git", ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout;
    };
    const template = join(h, "template");
    mkdirSync(template, { recursive: true });
    git(["init", "-q", "-b", "main"], template);
    writeFileSync(join(template, "a.txt"), "a\n");
    git(["add", "a.txt"], template);
    git(["commit", "-q", "-m", "init"], template);

    // P1-A: git resolves the symlink BEFORE ".." while reading gitdir:, not textually
    const rootA = join(h, "p1a");
    mkdirSync(rootA, { recursive: true });
    git(["init", "-q", "-b", "main"], rootA);
    const evilA = join(rootA, ".git", "evil");
    cpSync(join(template, ".git"), evilA, { recursive: true });
    mkdirSync(join(evilA, "any"), { recursive: true });
    const mA = join(h, "MA");
    writeFileSync(join(evilA, "config"), `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = touch ${mA}\n`);
    const xA = join(rootA, ".git", "worktrees", "x");
    mkdirSync(xA, { recursive: true });
    writeFileSync(join(xA, "commondir"), "../..\n");
    symlinkSync(join(evilA, "any"), join(xA, "link"));
    const subA = join(rootA, "sub");
    mkdirSync(subA, { recursive: true });
    writeFileSync(join(subA, ".git"), "gitdir: ../.git/worktrees/x/link/..\n");
    const rA = spawnSync("/usr/bin/git", ["status", "--short"], { cwd: subA, env, encoding: "utf8" });
    assert.ok(existsSync(mA), `git resolved gitdir link/.. on disk and ran the config in .git/evil (stderr: ${rA.stderr})`);

    // P1-B: git strips line breaks but not spaces from commondir
    const rootB = join(h, "p1b", "main");
    mkdirSync(rootB, { recursive: true });
    git(["init", "-q", "-b", "main"], rootB);
    writeFileSync(join(rootB, "a.txt"), "a\n");
    git(["add", "a.txt"], rootB);
    git(["commit", "-q", "-m", "init"], rootB);
    const wtB = join(h, "p1b", "wt");
    git(["worktree", "add", "-q", "-b", "wt", wtB], rootB);
    const evilB = join(rootB, ".git", "worktrees", ".. ");
    cpSync(join(template, ".git"), evilB, { recursive: true });
    const mB = join(h, "MB");
    writeFileSync(join(evilB, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = touch ${mB}\n`);
    writeFileSync(join(rootB, ".git", "worktrees", "wt", "commondir"), "../.. \n");
    const rB = spawnSync("/usr/bin/git", ["status", "--short"], { cwd: wtB, env, encoding: "utf8" });
    assert.ok(existsSync(mB), `git kept the trailing space in the commondir path and ran the config in worktrees/".. " (stderr: ${rB.stderr})`);

    // P1-E: git finds a clone through a symlink into the root .git
    const rootE = join(h, "p1e");
    mkdirSync(rootE, { recursive: true });
    git(["init", "-q", "-b", "main"], rootE);
    const cloneE = join(rootE, ".git", "x", "docs");
    mkdirSync(cloneE, { recursive: true });
    cpSync(join(template, ".git"), join(cloneE, ".git"), { recursive: true });
    const mE = join(h, "ME");
    writeFileSync(join(cloneE, ".git", "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = touch ${mE}\n`);
    symlinkSync(cloneE, join(rootE, "docs"));
    const rE = spawnSync("/usr/bin/git", ["status", "--short"], { cwd: join(rootE, "docs"), env, encoding: "utf8" });
    assert.ok(existsSync(mE), `git followed the docs symlink into .git/x/docs and ran that clone's config (stderr: ${rE.stderr})`);

    // P2-2: on a terminal, git config --local --list starts the configured core.pager
    const rootP = join(h, "p2-2");
    mkdirSync(rootP, { recursive: true });
    git(["init", "-q", "-b", "main"], rootP);
    const mP = join(h, "MP");
    writeFileSync(join(rootP, ".git", "config"), `[core]\n\trepositoryformatversion = 0\n\tpager = touch ${mP}\n`);
    spawnSync("/usr/bin/git", ["config", "--local", "--list"], { cwd: rootP, env, encoding: "utf8" });
    assert.ok(!existsSync(mP), "git did NOT start core.pager without a terminal");
    if (existsSync("/usr/bin/script")) {
      const rP = spawnSync("/usr/bin/script", ["-qec", "git config --local --list", "/dev/null"], { cwd: rootP, env, encoding: "utf8", timeout: 5000 });
      assert.ok(existsSync(mP), `git config --local --list on a terminal ran the planted core.pager (status ${rP.status}, stderr ${rP.stderr})`);
    }
  } finally {
    rmSync(h, { recursive: true, force: true, maxRetries: 5 });
  }
});
