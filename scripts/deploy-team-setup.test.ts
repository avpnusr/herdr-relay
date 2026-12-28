// The deploy script installs the bundled personas (the ten roles of the full team) into the user's pi agents dir: 0644, each only when absent (a user's edits survive), nothing else there is touched.
import { tmpDir } from "../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, lstatSync, symlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSpecialists } from "../src/server/specialists.ts";
import { TEAM_DIR_ENTRIES, teamDirShapeOk } from "../src/server/containerteamcap.ts";

const script = join(import.meta.dirname, "deploy-team-setup.sh");
const BUNDLED = readdirSync(join(import.meta.dirname, "..", "team-setup", "personas")).filter((f) => f.endsWith(".md"));
const deploy = (home: string, dest: string): void => {
  execFileSync("bash", [script, dest], { env: { PATH: process.env.PATH ?? "", HOME: home }, stdio: "pipe" });
};

test("the bundle holds every persona the full team names (a missing one makes `up` refuse)", () => {
  for (const p of ["architect", "planner", "explorer", "backend-developer", "frontend-developer", "test-engineer", "senior-developer", "code-reviewer", "security-reviewer", "debugger"]) {
    assert.ok(BUNDLED.includes(`${p}.md`), `${p}.md is bundled`);
  }
  for (const f of BUNDLED) assert.doesNotMatch(readFileSync(join(import.meta.dirname, "..", "team-setup", "personas", f), "utf8"), /\.pi\/agent|ROUTING|\/home\/[a-z]/, `${f} has no machine-specific text`);
});

test("deploy installs every bundled persona 0644 when absent, keeps an edited one, never overwrites", () => {
  const home = tmpDir("deploy-home-");
  try {
    const agents = join(home, ".pi", "agent", "agents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "architect.md"), "mine\n");
    deploy(home, join(home, "dest"));
    const file = join(agents, "senior-developer.md");
    assert.ok(existsSync(file), "installed when absent");
    assert.equal(statSync(file).mode & 0o777, 0o644);
    assert.match(readFileSync(file, "utf8"), /^---\nname: senior-developer\n/);
    assert.equal(readFileSync(join(agents, "architect.md"), "utf8"), "mine\n", "an existing persona is untouched");
    for (const f of BUNDLED.filter((x) => x !== "architect.md")) {
      assert.ok(existsSync(join(agents, f)), `${f} installed when absent`);
      assert.equal(statSync(join(agents, f)).mode & 0o777, 0o644, `${f} is 0644`);
    }
    // second deploy over an edited persona: never overwritten
    writeFileSync(file, "edited by the user\n");
    chmodSync(file, 0o600);
    deploy(home, join(home, "dest"));
    assert.equal(readFileSync(file, "utf8"), "edited by the user\n");
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("deploy creates the agents dir when it does not exist yet, never group-writable (the persona trust walk refuses those), even under umask 0002", () => {
  const home = tmpDir("deploy-home-");
  try {
    execFileSync("bash", ["-c", `umask 0002; exec bash "${script}" "${join(home, "dest")}"`], { env: { PATH: process.env.PATH ?? "", HOME: home }, stdio: "pipe" });
    for (const f of BUNDLED) assert.ok(existsSync(join(home, ".pi", "agent", "agents", f)), `${f} installed`);
    for (const d of [".pi", ".pi/agent", ".pi/agent/agents"]) assert.equal(statSync(join(home, d)).mode & 0o022, 0, `${d} is not group/world writable`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("deploy leaves a (dangling) symlink at the persona path alone", () => {
  const home = tmpDir("deploy-home-");
  try {
    const agents = join(home, ".pi", "agent", "agents");
    mkdirSync(agents, { recursive: true });
    symlinkSync(join(home, "nowhere"), join(agents, "senior-developer.md"));
    deploy(home, join(home, "dest"));
    assert.ok(!existsSync(join(home, "nowhere")), "nothing was written through the link");
    assert.ok(lstatSync(join(agents, "senior-developer.md")).isSymbolicLink(), "the link itself was not replaced");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});


test("B20: deploy copies tracked specialists.json and personas/ with safe modes; shape and readSpecialists accept the result", () => {
  const home = tmpDir("deploy-home-");
  try {
    const dest = join(home, "dest");
    deploy(home, dest);
    const top = readdirSync(dest).sort();
    assert.deepEqual(top, [...TEAM_DIR_ENTRIES].sort(), "deployed shape equals TEAM_DIR_ENTRIES");
    assert.equal(teamDirShapeOk(top), true, "teamDirShapeOk accepts the deployed dir");
    const spec = join(dest, "specialists.json");
    assert.ok(existsSync(spec), "specialists.json landed");
    assert.equal(lstatSync(spec).isFile(), true);
    assert.equal(statSync(spec).mode & 0o777, 0o644, "specialists.json 0644");
    assert.equal(statSync(spec).mode & 0o022, 0, "specialists.json go-w cleared");
    assert.deepEqual(JSON.parse(readFileSync(spec, "utf8")), JSON.parse(readFileSync(join(import.meta.dirname, "..", "team-setup", "specialists.json"), "utf8")));
    const personas = join(dest, "personas");
    assert.ok(lstatSync(personas).isDirectory(), "personas/ dir landed");
    assert.equal(statSync(personas).mode & 0o022, 0, "personas dir go-w cleared");
    const want = readdirSync(join(import.meta.dirname, "..", "team-setup", "personas")).filter((f) => f.endsWith(".md")).sort();
    assert.deepEqual(readdirSync(personas).sort(), want, "every tracked persona landed under personas/");
    for (const f of want) {
      const p = join(personas, f);
      assert.equal(lstatSync(p).isFile(), true, `${f} is a regular file`);
      assert.equal(statSync(p).mode & 0o777, 0o644, `${f} 0644`);
      assert.equal(statSync(p).mode & 0o022, 0, `${f} go-w cleared`);
    }
    const uid = process.getuid?.() ?? 0;
    const got = readSpecialists({ dir: dest, uid, models: {} });
    assert.equal(got.length, 15, "readSpecialists reads all 15 entries from the deployed dir");
    assert.deepEqual(got.map((x) => x.id), ["frontend", "backend", "fullstack", "architect", "tester", "reviewer", "secrev", "debugger", "planner", "explorer", "senior", "devops", "uiux", "docs", "researcher"]);
    assert.ok(got[0]!.text.startsWith("# "), "deployed persona body is usable");
    // the existing install into ~/.pi/agent/agents still happens beside the deploy dir
    for (const f of want) assert.ok(existsSync(join(home, ".pi", "agent", "agents", f)), `${f} installed into pi agents`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("[af2-host A4-4] an uncommitted edit under team-setup refuses to deploy; a clean tree deploys", () => {
  const root = tmpDir("deploy-dirty-");
  const home = tmpDir("deploy-dirty-home-");
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, "team-setup", "lib"), { recursive: true });
    mkdirSync(join(root, "team-setup", "templates"), { recursive: true });
    mkdirSync(join(root, "team-setup", "personas"), { recursive: true });
    copyFileSync(script, join(root, "scripts", "deploy-team-setup.sh"));
    chmodSync(join(root, "scripts", "deploy-team-setup.sh"), 0o755);
    writeFileSync(join(root, "team-setup", "herdr-team-full.sh"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(root, "team-setup", "herdr-team-small.sh"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(root, "team-setup", "lib", "herdr-team-lib.sh"), "# lib\n");
    writeFileSync(join(root, "team-setup", "templates", "team.md"), "team\n");
    writeFileSync(join(root, "team-setup", "specialists.json"), "[]\n");
    writeFileSync(join(root, "team-setup", "personas", "backend-developer.md"), "persona\n");
    const git = (args: string[]): string => execFileSync("git", ["-C", root, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" }, encoding: "utf8" });
    git(["init", "-q", "-b", "main"]);
    git(["-c", "commit.gpgsign=false", "add", "."]);
    git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]);
    writeFileSync(join(root, "team-setup", "lib", "herdr-team-lib.sh"), "# dirty working tree edit\n");
    const dest = join(home, "dest");
    const bad = spawnSync("bash", [join(root, "scripts", "deploy-team-setup.sh"), dest], { env: { PATH: process.env.PATH ?? "", HOME: home }, encoding: "utf8" });
    assert.notEqual(bad.status, 0, "a dirty team-setup is refused");
    assert.match(String(bad.stderr), /team-setup has uncommitted changes/);
    assert.ok(!existsSync(dest), "nothing was deployed");
    git(["checkout", "--", "."]);
    const ok = spawnSync("bash", [join(root, "scripts", "deploy-team-setup.sh"), dest], { env: { PATH: process.env.PATH ?? "", HOME: home }, encoding: "utf8" });
    assert.equal(ok.status, 0, String(ok.stderr));
    assert.ok(existsSync(join(dest, "DEPLOYED_FROM")), "the clean tree deploys");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
