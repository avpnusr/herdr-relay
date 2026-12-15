// The deploy script installs the senior persona into the user's pi agents dir: 0644, only when absent (a user's edits survive), nothing else there is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dirname, "deploy-team-setup.sh");
const deploy = (home: string, dest: string): void => {
  execFileSync("bash", [script, dest], { env: { PATH: process.env.PATH ?? "", HOME: home }, stdio: "pipe" });
};

test("deploy installs senior-developer.md 0644 when absent, keeps an edited one, leaves other personas alone", () => {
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
    assert.equal(readFileSync(join(agents, "architect.md"), "utf8"), "mine\n", "other personas untouched");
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
    assert.ok(existsSync(join(home, ".pi", "agent", "agents", "senior-developer.md")));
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
