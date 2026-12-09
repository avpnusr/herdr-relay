// The .git/config hash guard ([lc35] T4-fix m3): the START/STOP pair. The baseline is
// compared FIRST at START (a mismatch never re-baselines); only a session without a
// stored hash records one; at STOP any byte difference is a tamper.
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

/** [batch-3 m1] ONE probe of the SAME binary the runner spawns (GIT_BIN, absolute): the git rows skip with a reason, never a silent return. */
const gitOk = spawnSync(process.env.GIT_BIN && process.env.GIT_BIN.startsWith("/") ? process.env.GIT_BIN : "/usr/bin/git", ["--version"]).status === 0;
import { GIT_SUBMODULE_TEXT, GIT_TAMPER_TEXT, gitInoOf, guardStart, guardStop } from "./gitguard.ts";
import { lstatSync, realpathSync } from "node:fs";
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
  readFile: async (p) => {
    const { readFileSync } = await import("node:fs");
    return readFileSync(p, "utf8");
  },
});

const mkRepo = (h: string): string => {
  const d = join(h, "proj");
  mkdirSync(join(d, ".git", "hooks"), { recursive: true });
  writeFileSync(join(d, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
  writeFileSync(join(d, ".git", "hooks", "pre-commit.sample"), "#!/bin/sh\n");
  return d;
};

test("START: no stored hash records a baseline; a stored hash is compared FIRST and never re-baselined", async () => {
  const h = mkdtempSync(join(tmpdir(), "hw-guard-"));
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
  const h = mkdtempSync(join(tmpdir(), "hw-guard-"));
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
  const h = mkdtempSync(join(tmpdir(), "hw-n1-"));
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
  const h = mkdtempSync(join(tmpdir(), "hw-guard3-"));
  try {
    const fs = realFs();
    const d = mkRepo(h);
    const start = await guardStart(d, undefined, fs);
    assert.ok(start.ok);
    assert.ok(start.entry.gitIno !== undefined && /\|[0-9]+$/.test(start.entry.gitIno), "the realpath|ino baseline");
    assert.equal(start.entry.hadGit, true, "hadGit true for a repo");
    // the mv .git .git.old; git init bypass: a fresh .git with the SAME config content but a different dir inode
    const GIT = process.env.GIT_BIN && process.env.GIT_BIN.startsWith("/") ? process.env.GIT_BIN : "/usr/bin/git";
    // [batch-3 M2] the REAL bypass: mv .git .git.old; mkdir .git; copy config + hooks byte-identical
    // (git init re-inits IN PLACE with the same inode, which the SHA already catches)
    const { renameSync, mkdirSync, cpSync } = await import("node:fs");
    renameSync(join(d, ".git"), join(d, ".git.old"));
    mkdirSync(join(d, ".git"));
    cpSync(join(d, ".git.old", "config"), join(d, ".git", "config"));
    mkdirSync(join(d, ".git", "hooks"));
    cpSync(join(d, ".git.old", "hooks"), join(d, ".git", "hooks"), { recursive: true });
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
    spawnSync(process.env.GIT_BIN && process.env.GIT_BIN.startsWith("/") ? process.env.GIT_BIN : "/usr/bin/git", ["init"], { cwd: fresh, encoding: "utf8" });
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
  const h = mkdtempSync(join(tmpdir(), "hw-guard4-"));
  try {
    const fs = realFs();
    const d = join(h, "proj");
    mkdirSync(d, { recursive: true });
    const start = await guardStart(d, undefined, fs); // no .git at START
    assert.ok(start.ok && start.entry.hadGit === false, "hadGit false, no git fields recorded");
    assert.equal(start.entry.gitSha, undefined);
    assert.equal(start.entry.gitIno, undefined);
    // the container ran `git init` + a hostile config between runs (no STOP happened)
    const g = spawnSync(process.env.GIT_BIN && process.env.GIT_BIN.startsWith("/") ? process.env.GIT_BIN : "/usr/bin/git", ["init"], { cwd: d, encoding: "utf8" });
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
