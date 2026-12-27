// [lc49 T2] the hardened commit readers: a hostile or odd .git never blocks (FIFO),
// escapes (.. in a ref), follows symlinks or leaks; every refusal has its positive
// control (the same fixture minus the hostile part resolves). Temp dirs only.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCheckoutCommit, readBuildCommit, readReleaseCommit, readReleaseSource } from "./gitcommit.ts";

const dirs: string[] = [];
const root = (): string => {
  const d = tmpDir("hw-gitc-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const SHA = "1234567890abcdef1234567890abcdef12345678";
const SHORT = SHA.slice(0, 7);
const SHA2 = "abcdef0123456789abcdef0123456789abcdef01";

/** The working baseline: .git dir, HEAD -> refs/heads/main, loose ref with a 40-hex sha. */
const plainRepo = (): string => {
  const r = root();
  mkdirSync(join(r, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(r, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(r, ".git", "refs", "heads", "main"), SHA + "\n");
  return r;
};

test("plain repo: HEAD ref + loose ref file resolves to the first 7 hex", () => {
  assert.equal(readCheckoutCommit(plainRepo()), SHORT);
});

test("packed-refs only resolves (a '#', a '^' and unrelated lines are skipped)", () => {
  const r = root();
  mkdirSync(join(r, ".git"));
  writeFileSync(join(r, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(r, ".git", "packed-refs"), [
    "# pack-refs with: peeled fully-peeled sorted ",
    `${SHA2} refs/heads/other`,
    `^${SHA}`,
    `${SHA} refs/heads/main`,
  ].join("\n") + "\n");
  assert.equal(readCheckoutCommit(r), SHORT);
});

test("detached HEAD: 40 hex on the HEAD line itself", () => {
  const r = root();
  mkdirSync(join(r, ".git"));
  writeFileSync(join(r, ".git", "HEAD"), SHA + "\n");
  assert.equal(readCheckoutCommit(r), SHORT);
});

test(".git as a FILE: a relative gitdir is followed one level (no commondir -> the gitdir itself)", () => {
  const r = root();
  mkdirSync(join(r, "git-here", "refs", "heads"), { recursive: true });
  writeFileSync(join(r, ".git"), "gitdir: git-here\n");
  writeFileSync(join(r, "git-here", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(r, "git-here", "refs", "heads", "main"), SHA + "\n");
  assert.equal(readCheckoutCommit(r), SHORT);
});

test(".git as a FILE: commondir is honoured (the worktree shape)", () => {
  const wtTree = root(); // the worktree's checkout: a .git FILE pointing at the main repo's worktree entry
  const main = root(); // the main repo's .git
  const wt = join(main, ".git", "worktrees", "wt");
  mkdirSync(join(wt), { recursive: true });
  mkdirSync(join(main, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(wtTree, ".git"), `gitdir: ${wt}\n`);
  writeFileSync(join(wt, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(wt, "commondir"), "../..");
  writeFileSync(join(main, ".git", "refs", "heads", "main"), SHA + "\n");
  assert.equal(readCheckoutCommit(wtTree), SHORT);
});

test("refusals, each with its positive control", { timeout: 8000 }, () => {
  // a ref with .. never escapes
  const esc = plainRepo();
  writeFileSync(join(esc, ".git", "HEAD"), "ref: refs/heads/../../../etc\n");
  assert.equal(readCheckoutCommit(esc), undefined, "a ref with .. is refused");
  // a ref outside the regex is refused EVEN WHEN the file exists (the mutation target)
  const odd = plainRepo();
  writeFileSync(join(odd, ".git", "HEAD"), "ref: heads/main\n");
  mkdirSync(join(odd, ".git", "heads"), { recursive: true });
  writeFileSync(join(odd, ".git", "heads", "main"), SHA + "\n");
  assert.equal(readCheckoutCommit(odd), undefined, "a ref without the refs/ prefix is refused");
  // a symlinked loose ref file is refused (control: the same fixture with a real file)
  const sym = plainRepo();
  const target = join(sym, "target-sha");
  writeFileSync(target, SHA + "\n");
  rmSync(join(sym, ".git", "refs", "heads", "main"));
  symlinkSync(target, join(sym, ".git", "refs", "heads", "main"));
  assert.equal(readCheckoutCommit(sym), undefined, "a symlinked ref file is refused");
  // a FIFO as the ref file must return at once
  const fifo = plainRepo();
  rmSync(join(fifo, ".git", "refs", "heads", "main"));
  assert.equal(spawnSync("mkfifo", [join(fifo, ".git", "refs", "heads", "main")]).status, 0);
  const t0 = Date.now();
  assert.equal(readCheckoutCommit(fifo), undefined, "a FIFO ref returns without blocking");
  assert.ok(Date.now() - t0 < 2000, `returned at once (${Date.now() - t0} ms)`);
  // an oversized loose ref file is refused
  const big = plainRepo();
  writeFileSync(join(big, ".git", "refs", "heads", "main"), SHA + "\n" + "x".repeat(4100) + "\n");
  assert.equal(readCheckoutCommit(big), undefined, "a ref file over 4 KiB is refused");
  // an oversized packed-refs is refused even with the ref present inside
  const big2 = root();
  mkdirSync(join(big2, ".git"));
  writeFileSync(join(big2, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(big2, ".git", "packed-refs"), `# ${"y".repeat(1024 * 1024)}\n${SHA} refs/heads/main\n`);
  assert.equal(readCheckoutCommit(big2), undefined, "packed-refs over 1 MiB is refused");
  // ref values that are not 40 hex are refused (loose and packed)
  const badval = plainRepo();
  writeFileSync(join(badval, ".git", "refs", "heads", "main"), "deadbeef\n");
  assert.equal(readCheckoutCommit(badval), undefined, "a loose value that is not 40 hex");
  const badpacked = root();
  mkdirSync(join(badpacked, ".git"));
  writeFileSync(join(badpacked, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(badpacked, ".git", "packed-refs"), `deadbeef refs/heads/main\n`);
  assert.equal(readCheckoutCommit(badpacked), undefined, "a packed value that is not 40 hex");
  // a missing .git
  assert.equal(readCheckoutCommit(root()), undefined, "no .git at all");
  // the positive control for every refusal above: the untouched baseline resolves
  assert.equal(readCheckoutCommit(plainRepo()), SHORT, "the same fixture without the hostile part resolves");
});

test("readBuildCommit: good file, and every refusal", () => {
  const r = root();
  const file = join(r, "build.json");
  writeFileSync(file, JSON.stringify({ commit: SHORT }));
  assert.equal(readBuildCommit(file), SHORT, "the good file");
  // the refusals
  writeFileSync(file, "{not json");
  assert.equal(readBuildCommit(file), undefined, "bad JSON");
  writeFileSync(file, JSON.stringify({ commit: "abc12345" }));
  assert.equal(readBuildCommit(file), undefined, "8 hex is not the 7-hex shape");
  writeFileSync(file, JSON.stringify({ commit: "ABC1234" }));
  assert.equal(readBuildCommit(file), undefined, "uppercase refused");
  writeFileSync(file, JSON.stringify({ commit: 7 }));
  assert.equal(readBuildCommit(file), undefined, "a number refused");
  writeFileSync(file, JSON.stringify({}));
  assert.equal(readBuildCommit(file), undefined, "no commit key");
  writeFileSync(file, JSON.stringify({ commit: SHORT, pad: "a".repeat(2000) }));
  assert.equal(readBuildCommit(file), undefined, "a file over 1 KiB is refused even with a valid commit");
  rmSync(file);
  assert.equal(readBuildCommit(file), undefined, "a missing file");
  assert.equal(readBuildCommit(join(r, "no-such-dir", "build.json")), undefined, "a missing dir");
});

test("[lc109 wire] readReleaseCommit/readReleaseSource: a valid release.json yields 7 hex and the source; commit null (tarball) or invalid is undefined", () => {
  const r = root();
  const ok = join(r, "release.json");
  writeFileSync(ok, JSON.stringify({ v: 1, commit: SHA, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }) + "\n");
  assert.equal(readReleaseCommit(ok), SHORT);
  assert.equal(readReleaseSource(ok), "/home/u/dev/herdr-webui");
  const tar = join(r, "tarball.json");
  writeFileSync(tar, JSON.stringify({ v: 1, commit: null, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }) + "\n");
  assert.equal(readReleaseCommit(tar), undefined, "a tarball release reports unreadable");
  assert.equal(readReleaseSource(tar), "/home/u/dev/herdr-webui", "its source still parses");
  const bad = join(r, "bad.json");
  writeFileSync(bad, JSON.stringify({ v: 1, commit: "abc", source: "relative", builtAt: "x" }));
  assert.equal(readReleaseCommit(bad), undefined);
  assert.equal(readReleaseSource(bad), undefined);
  assert.equal(readReleaseCommit(join(r, "missing.json")), undefined);
});
