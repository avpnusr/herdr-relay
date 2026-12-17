// tests create directories with the default mode: pin a restrictive umask so the
// walk checks (mode & 0o022) see plain 0755 directories regardless of the environment
process.umask(0o022);
import { tmpDir } from "../testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { componentProblem } from "./pathwalk.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-pathwalk-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test("a symlinked intermediate directory is a problem", () => {
  const home = tmp();
  mkdirSync(join(home, "real", "deep"), { recursive: true });
  symlinkSync(join(home, "real"), join(home, "link"));
  assert.equal(componentProblem(join(home, "link", "deep", "key"), home), "symlink in path; copy it by hand");
});

test("a directory owned by another uid is a problem", () => {
  const home = tmp();
  mkdirSync(join(home, "keys"), { recursive: true });
  // our own directory, but the caller demands a different (fake) owner
  assert.equal(componentProblem(join(home, "keys", "k"), home, { uid: 12345 }), "foreign owner in path; copy it by hand");
});

test("a file where a directory is expected is a problem", () => {
  const home = tmp();
  writeFileSync(join(home, "blocker"), "x");
  assert.equal(componentProblem(join(home, "blocker", "k"), home), "not a directory in path; copy it by hand");
});

test("a missing component stops the walk and is fine (the later read reports absent)", () => {
  const home = tmp();
  assert.equal(componentProblem(join(home, "nope", "deep", "k"), home), undefined);
});

test("the allowSymlink component is exempt, otherwise a symlink is refused", () => {
  const home = tmp();
  const realDir = tmp();
  symlinkSync(realDir, join(home, "cfg"));
  mkdirSync(join(realDir, "sub"), { recursive: true });
  assert.equal(componentProblem(join(home, "cfg", "sub", "k"), home, { allowSymlink: join(home, "cfg") }), undefined);
  assert.equal(componentProblem(join(home, "cfg", "sub", "k"), home), "symlink in path; copy it by hand");
});

test("a fine path is undefined", () => {
  const home = tmp();
  mkdirSync(join(home, "a", "b"), { recursive: true });
  assert.equal(componentProblem(join(home, "a", "b", "k"), home), undefined);
});

test("a directory NAMED like ..x is still walked (dot-dot prefix is not dot-dot)", () => {
  const home = tmp();
  const elsewhere = tmp();
  symlinkSync(elsewhere, join(home, "..x"));
  assert.equal(componentProblem(join(home, "..x", "deep", "key"), home), "symlink in path; copy it by hand");
});

test("a group/other-writable directory without the sticky bit is a problem; with sticky or 0755 it is fine", () => {
  const home = tmp();
  const d = join(home, "d");
  mkdirSync(d, { recursive: true });
  chmodSync(d, 0o777);
  assert.equal(componentProblem(join(d, "k"), home), "writable by others in path; copy it by hand");
  chmodSync(d, 0o1777);
  assert.equal(componentProblem(join(d, "k"), home), undefined, "sticky bit makes it fine");
  chmodSync(d, 0o755);
  assert.equal(componentProblem(join(d, "k"), home), undefined);
  chmodSync(d, 0o775); // group-writable: fine only in the user-private-group convention (gid == uid)
  if (process.getgid?.() === process.getuid?.()) {
    assert.equal(componentProblem(join(d, "k"), home), undefined, "own-group write bit is fine");
  } else {
    assert.equal(componentProblem(join(d, "k"), home), "writable by others in path; copy it by hand", "a shared primary group is treated as others");
  }
  chmodSync(d, 0o757);
  assert.equal(componentProblem(join(d, "k"), home), "writable by others in path; copy it by hand", "world-writable is not");
});
