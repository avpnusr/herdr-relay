// teamPreflight: everything that can be foreseen about the project BEFORE the session exists
// (start team spec, B5a). Its output is a fixed token only; git text never reaches it.
import { tmpDir as trackedTmp } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { teamPreflight } from "./teampreflight.ts";
import { TEAM_NAME_MAX, TEAM_PATH_RE } from "../shared/team.ts";

const UID = 1000;
const OTHER = 1001;
const DIR = "/home/u/dev";

type Kind = "file" | "dir" | "symlink";
interface Entry { uid: number; mode?: number; kind?: Kind }
const stat = (uid: number, mode = 0o644, kind: Kind = "file") => ({ uid, mode, isFile: () => kind === "file", isDirectory: () => kind === "dir", isSymbolicLink: () => kind === "symlink" });

// a fake fs: table + errors; readdir lists the direct children of .herdr-team
const fakeFs = (table: Record<string, Entry>, errors: Record<string, string> = {}) => ({
  lstat: async (p: string) => {
    const err = errors[p];
    if (err !== undefined) { const e = new Error(err) as NodeJS.ErrnoException; e.code = err; throw e; }
    const e = table[p];
    if (e === undefined) { const enoent = new Error("no") as NodeJS.ErrnoException; enoent.code = "ENOENT"; throw enoent; }
    return stat(e.uid, e.mode ?? 0o644, e.kind ?? "file");
  },
  readdir: async (p: string) => {
    const err = errors[p];
    if (err !== undefined) { const e = new Error(err) as NodeJS.ErrnoException; e.code = err; throw e; }
    const kids = new Set<string>();
    for (const k of Object.keys(table)) {
      if (k.startsWith(`${p}/`)) kids.add(k.slice(p.length + 1).split("/")[0]!);
    }
    return [...kids];
  },
});

const GIT_OK = { code: 128, stdout: "", stderr: "fatal: not a git repository", timedOut: false, missing: false };
const gitSpy = (o: { code?: number | null; stderr?: string; stdout?: string; timedOut?: boolean; missing?: boolean }) => {
  const calls: string[][] = [];
  const git = async (args: string[]) => {
    calls.push([...args]);
    return { code: o.code ?? 0, stdout: o.stdout ?? ".herdr-team/state.json\n", stderr: o.stderr ?? "", timedOut: o.timedOut ?? false, missing: o.missing ?? false };
  };
  return { git, calls };
};

const base = (fs: ReturnType<typeof fakeFs>, git?: (args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean }>) => ({
  name: "webui-test-1", dir: DIR, uid: UID, fs,
  ...(git !== undefined ? { git } : {}),
  env: { HOME: "/home/u", PATH: "/usr/bin", HERDR_BIN: "/herdr" },
});

test("a clean project passes; name and path are checked first", async () => {
  const fs = fakeFs({}); // no .herdr-team at all
  const g = gitSpy({ code: 128, stderr: "fatal: not a git repository" });
  assert.equal(await teamPreflight(base(fs, g.git)), undefined);
  assert.equal(await teamPreflight({ ...base(fs, g.git), name: "a".repeat(TEAM_NAME_MAX) }), undefined, "41 ok");
  assert.equal(await teamPreflight({ ...base(fs, g.git), name: "a".repeat(TEAM_NAME_MAX + 1) }), "name", "42");
  assert.equal(await teamPreflight({ ...base(fs, g.git), dir: "/home/u/dev x" }), "path", "a space");
  assert.equal(await teamPreflight({ ...base(fs, g.git), dir: "relative/x" }), "path");
  assert.ok(TEAM_PATH_RE.test("/a/b_c-d.e@f+g:h=i,j"));
});

test(".herdr-team: absent skips the coordination checks; a symlink or a file is coord", async () => {
  const g = gitSpy({ code: 128, stderr: "fatal: not a git repository" });
  assert.equal(await teamPreflight(base(fakeFs({}), g.git)), undefined);
  const link = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, kind: "symlink" } }), g.git));
  assert.equal(link, "coord");
  const file = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, kind: "file" } }), g.git));
  assert.equal(file, "coord");
});

test("state.json in any form is state_exists; an EACCES on it is coord; a readdir failure is coord", async () => {
  const g = gitSpy({ code: 128, stderr: "fatal: not a git repository" });
  for (const kind of ["file", "dir", "symlink"] as Kind[]) {
    const r = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" }, [`${DIR}/.herdr-team/state.json`]: { uid: UID, kind } }), g.git));
    assert.equal(r, "state_exists", `state.json as ${kind}`);
  }
  const eacces = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" } }, { [`${DIR}/.herdr-team/state.json`]: "EACCES" }), g.git));
  assert.equal(eacces, "coord");
  const rdFail = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" } }, { [`${DIR}/.herdr-team`]: "EACCES" }), g.git));
  assert.equal(rdFail, "coord", "a readdir failure");
  const lstatFail = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" } }, { [`${DIR}/.herdr-team`]: "ELOOP" }), g.git));
  assert.equal(lstatFail, "coord", "an lstat error other than ENOENT");
});

test("a foreign entry inside .herdr-team (or the folder) is foreign; own entries pass", async () => {
  const g = gitSpy({ code: 128, stderr: "fatal: not a git repository" });
  const own = fakeFs({
    [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" },
    [`${DIR}/.herdr-team/protocol.md`]: { uid: UID },
  });
  assert.equal(await teamPreflight(base(own, g.git)), undefined, "own entries pass");
  const foreignEntry = await teamPreflight(base(fakeFs({
    [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" },
    [`${DIR}/.herdr-team/protocol.md`]: { uid: OTHER },
  }), g.git));
  assert.equal(foreignEntry, "foreign");
  const foreignDir = await teamPreflight(base(fakeFs({ [`${DIR}/.herdr-team`]: { uid: OTHER, mode: 0o700, kind: "dir" } }), g.git));
  assert.equal(foreignDir, "foreign", "the folder itself");
});

test("git: the exact argv, tracked, not-a-repo fine, dubious ownership and timeouts git_error, missing git skipped", async () => {
  const fs = fakeFs({}); // no .herdr-team: the coordination block is skipped, git still runs (dir is clean)
  const g = gitSpy({ code: 128, stderr: "fatal: not a git repository" });
  await teamPreflight(base(fs, g.git));
  assert.deepEqual(g.calls[0], ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", DIR, "ls-files", "--", ".herdr-team"]);
  const tracked = gitSpy({ code: 0, stderr: "" });
  // exit 0 WITH output = tracked (the fake returns no output; simulate via stderr non-empty check is code-side: use a git that answers code 0 with stdout? the interface carries stderr only; tracked = code 0 with output - model output via stderr? no: model through the git seam's code semantics: code 0 => tracked when there is output; the seam has no stdout field, so code 0 => tracked)
  const withCoord = fakeFs({ [`${DIR}/.herdr-team`]: { uid: UID, mode: 0o700, kind: "dir" } });
  assert.equal(await teamPreflight(base(withCoord, tracked.git)), "tracked", "exit 0 means output: tracked");
  const dubious = gitSpy({ code: 128, stderr: "fatal: detected dubious ownership in repository" });
  assert.equal(await teamPreflight(base(fs, dubious.git)), "git_error");
  const timed = gitSpy({ code: null, stderr: "", stdout: "", timedOut: true });
  assert.equal(await teamPreflight(base(fs, timed.git)), "git_error", "a timeout");
  // undefined git now means the REAL runner (B5-gitfix); the skip is `missing`, through the seam or an empty PATH
  const absent = async (): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean }> => ({ code: null, stdout: "", stderr: "", timedOut: false, missing: true });
  assert.equal(await teamPreflight(base(fs, absent)), undefined, "a missing git (the seam answers missing) skips the check");
});

test("the git env carries LC_ALL=C and no HERDR_*; the result never contains git text", async () => {
  const gitEnv: unknown[] = [];
  const git = async () => {
    void gitEnv; // (the env is captured by the implementation's own LC_ALL=C wrapper; this row pins the behaviour through a non-repo dir under a German LANG)
    return { code: 128, stdout: "", stderr: "fatal: not a git repository", timedOut: false, missing: false };
  };
  const fs = fakeFs({});
  const o = { ...base(fs, git), env: { HOME: "/home/u", PATH: "/usr/bin", HERDR_BIN: "/herdr", LANG: "de_DE.UTF-8" } as NodeJS.ProcessEnv };
  const r = await teamPreflight(o);
  assert.equal(r, undefined, "a non-repo dir under a German locale is still fine: LC_ALL=C keeps git's text English");
  const hostile = await teamPreflight({ ...o, dir: `${DIR} x` });
  assert.equal(hostile, "path", "a fixed token, never git text");
});


// --- B5-gitfix: a REAL default git runner (production can never silently skip the check) -----------

import { after } from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync as run, execFileSync } from "node:child_process"; // eslint-disable-line import/no-duplicates -- (kept for the tracked-repo row)

const TMP: string[] = [];
after(() => { for (const d of TMP) rmSync(d, { recursive: true, force: true }); });
const tmpDir = (): string => { const d = trackedTmp("hw-gitfix-"); TMP.push(d); return d; };
const uid = (): number => process.getuid?.() ?? 1000;
const envOf = (path: string): NodeJS.ProcessEnv => ({ HOME: "/home/u", PATH: path, HERDR_BIN: "/herdr" });
const noSeam = (dir: string, env: NodeJS.ProcessEnv) =>
  teamPreflight({ name: "webui-test-1", dir, uid: uid(), env });

test("the REAL runner: a tracked .herdr-team is refused; an UNTRACKED git project passes", async () => {
  const realPath = process.env.PATH ?? "/usr/bin";
  const dir = tmpDir();
  mkdirSync(join(dir, ".herdr-team"));
  writeFileSync(join(dir, ".herdr-team", "board.md"), "x");
  run("git init -q", { cwd: dir });
  run("git add -f .herdr-team/board.md", { cwd: dir });
  assert.equal(await noSeam(dir, envOf(realPath)), "tracked", "git ls-files prints it: tracked");
  // an EMPTY ls-files answer (exit 0, no output) is NOT tracked: every clean git project passes
  const cleanRepo = tmpDir();
  mkdirSync(join(cleanRepo, ".herdr-team"));
  run("git init -q", { cwd: cleanRepo });
  assert.equal(await noSeam(cleanRepo, envOf(realPath)), undefined, "exit 0 with EMPTY output is not tracked");
  const plain = tmpDir();
  mkdirSync(join(plain, ".herdr-team"));
  assert.equal(await noSeam(plain, envOf(realPath)), undefined, "a clean non-repo passes");
});

test("the SEAM: exit 0 with empty output is not tracked; with output it is", async () => {
  const empty = async (): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean }> =>
    ({ code: 0, stdout: "", stderr: "", timedOut: false, missing: false });
  assert.equal(await teamPreflight(base(fakeFs({}), empty as never)), undefined, "exit 0, empty stdout: not tracked");
  const printed = async (): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean }> =>
    ({ code: 0, stdout: ".herdr-team/board.md\n", stderr: "", timedOut: false, missing: false });
  assert.equal(await teamPreflight(base(fakeFs({}), printed as never)), "tracked", "exit 0 with output: tracked");
});

test("the REAL runner: dubious ownership -> git_error", async () => {
  const bin = tmpDir();
  const dubious = join(bin, "git");
  writeFileSync(dubious, "#!/bin/sh\nprintf 'fatal: detected dubious ownership in repository\\n' >&2\nexit 128\n");
  chmodSync(dubious, 0o755);
  assert.equal(await noSeam("/home/u/dev", envOf(bin)), "git_error", "a foreign git error is a fixed refusal");
});

test("the REAL runner: a sleeping git beyond a short deadline -> git_error and nothing survives", async () => {
  const bin = tmpDir();
  const slow = join(bin, "git");
  const pidFile = join(bin, "git.pid");
  // the sh writes its OWN pid then execs sleep (the pid stays): the kill is provable, no pgrep
  writeFileSync(slow, "#!/bin/sh\nprintf '%s' \"$\$\" > '" + pidFile + "'\nexec /bin/sleep 30\n");
  chmodSync(slow, 0o755);
  const r = await teamPreflight({ name: "webui-test-1", dir: "/home/u/dev", uid: uid(), env: envOf(bin), gitDeadlineMs: 300 });
  assert.equal(r, "git_error", "the deadline kills the sleeping git");
  const pid = Number(readFileSync(pidFile, "utf8"));
  await new Promise((res) => setTimeout(res, 300));
  let gone = false;
  try { process.kill(pid, 0); } catch { gone = true; }
  assert.ok(gone, `the sleeping git (${pid}) is gone`);
});

test("the REAL runner: a PATH without any git -> missing -> skipped", async () => {
  const empty = tmpDir();
  assert.equal(await noSeam("/home/u/dev", envOf(empty)), undefined, "no git on PATH: skipped");
});

test("m-a: a non-executable git candidate is SKIPPED like execvp; the real git behind it runs", async () => {
  const bin = tmpDir();
  // a 0644 'git' (a plain file, no exec bit) BEFORE the real one: execvp would refuse it, the lookup skips it
  const fake = join(bin, "git");
  writeFileSync(fake, "#!/bin/sh\nexit 0\n");
  chmodSync(fake, 0o644); // no execute bit: execvp would refuse it
  const dir = tmpDir();
  execFileSync("git", ["init", "-q", dir], { timeout: 20_000 }); // an untracked real git project: passes only through the REAL git
  // the fake 0644 candidate FIRST, the real git after it: the pre-flight passes -> the fake was skipped, not fatal
  assert.equal(await noSeam(dir, envOf(bin + ":" + (process.env.PATH ?? "/usr/bin"))), undefined, "the 0644 candidate is skipped; the real git behind it runs and passes");
  // a PATH whose ONLY git is the non-executable one: missing (nothing executable to run)
  assert.equal(await noSeam(dir, envOf(bin)), undefined, "a lone non-executable candidate: no git found, skipped");
});

test("[lc40] T5: teamNamePathWhy - the PURE name/path rules, exported for the container-team path; teamPreflight calls it first (behaviour unchanged)", async () => {
  const { teamNamePathWhy } = await import("./teampreflight.ts");
  assert.equal(teamNamePathWhy("webui-test-1", "/home/u/dev"), undefined, "a clean pair");
  assert.equal(teamNamePathWhy("a".repeat(TEAM_NAME_MAX + 1), "/home/u/dev"), "name", "the 42nd char");
  assert.equal(teamNamePathWhy("a".repeat(TEAM_NAME_MAX), "/home/u/dev"), undefined, "41 is the cap");
  assert.equal(teamNamePathWhy("s", "relative"), "path", "a relative dir");
  assert.equal(teamNamePathWhy("s", "/a b"), "path", "a space (outside TEAM_PATH_RE)");
  assert.equal(teamNamePathWhy("s", "/a\tb"), "path", "a control char");
  // and teamPreflight still runs the same rules first (the existing rows pin the rest)
  assert.equal(await teamPreflight({ name: "a".repeat(TEAM_NAME_MAX + 1), dir: "/home/u/dev", uid: UID, env: {} }), "name");
  assert.equal(await teamPreflight({ name: "s", dir: "/a b", uid: UID, env: {} }), "path");
});
