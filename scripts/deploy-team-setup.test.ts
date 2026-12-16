// The deploy script installs the bundled personas (the ten roles of the full team) into the user's pi agents dir: 0644, each only when absent (a user's edits survive), nothing else there is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, symlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  const home = mkdtempSync(join(tmpdir(), "deploy-home-"));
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
  const home = mkdtempSync(join(tmpdir(), "deploy-home-"));
  try {
    execFileSync("bash", ["-c", `umask 0002; exec bash "${script}" "${join(home, "dest")}"`], { env: { PATH: process.env.PATH ?? "", HOME: home }, stdio: "pipe" });
    for (const f of BUNDLED) assert.ok(existsSync(join(home, ".pi", "agent", "agents", f)), `${f} installed`);
    for (const d of [".pi", ".pi/agent", ".pi/agent/agents"]) assert.equal(statSync(join(home, d)).mode & 0o022, 0, `${d} is not group/world writable`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("deploy leaves a (dangling) symlink at the persona path alone", () => {
  const home = mkdtempSync(join(tmpdir(), "deploy-home-"));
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
