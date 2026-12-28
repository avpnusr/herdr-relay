// [lc41] T5: the team feature. Needs a git checkout, jq and pi on the EFFECTIVE
// sessionPath (each missing = skipped with the exact tool); the persona dir note; the
// plan = deploy-team-setup.sh + the teamSetupDir patch; the fingerprint over SOURCES.team.
import { tmpDir } from "../../testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { feature } from "./team.ts";
import { SOURCES } from "../sources.ts";
import { mkCtx } from "../testkit.ts";
import { realFs } from "../types.ts";
import type { FakeEntry } from "../testkit.ts";

const withTools = (extra: Record<string, FakeEntry> = {}): Record<string, FakeEntry> => ({
  "/home/u/dev/herdr-webui/.git": { kind: "dir", mode: 0o755, uid: 1000 },
  "/usr/bin/git": { kind: "file", mode: 0o755, uid: 1000 },
  "/usr/bin/jq": { kind: "file", mode: 0o755, uid: 1000 },
  "/usr/bin/pi": { kind: "file", mode: 0o755, uid: 1000 },
  ...extra,
});

test("needs a git checkout, jq and pi on the effective sessionPath (each missing = skipped with the exact tool)", async () => {
  // everything present: no blocking checks
  const ok = await feature.check(mkCtx({ entries: withTools() }).ctx);
  assert.deepEqual(ok.filter((c) => !c.ok), [], "all present: nothing blocks");
  // each missing tool is named exactly
  for (const tool of ["git", "jq", "pi"]) {
    const entries = withTools();
    delete (entries as Record<string, unknown>)[`/usr/bin/${tool}`];
    const checks = await feature.check(mkCtx({ entries }).ctx);
    const c = checks.find((x) => x.id === `team.${tool}`)!;
    assert.equal(c.ok, false, `${tool} missing is named`);
    assert.ok(c.text.includes(tool), `the text names ${tool}`);
    assert.equal(c.level, "block");
  }
  // a non-git checkout
  const checks = await feature.check(mkCtx({ entries: withTools({}) }).ctx);
  void checks;
  const noGitEntries = (() => { const e = withTools(); delete (e as Record<string, unknown>)["/home/u/dev/herdr-webui/.git"]; return e; })();
  const noGit = await feature.check(mkCtx({ entries: noGitEntries }).ctx);
  const g = noGit.find((x) => x.id === "team.git-checkout")!;
  assert.equal(g.ok, false, "no .git and no release: the checkout check blocks");
  assert.ok(/git ls-files/.test(g.text), "the text explains why");
  // [S10/P6] a release without .git is accepted only with a valid release.json 40-hex commit
  const releaseEntry = (commit: unknown) => ({
    ...noGitEntries,
    "/home/u/dev/herdr-webui/release.json": { kind: "file" as const, mode: 0o600, uid: 1000, content: JSON.stringify({ v: 1, commit, source: "/home/u/dev/herdr-webui", builtAt: "2026-12-26T10:00:00.000Z" }) + "\n" },
  });
  const sha = "a".repeat(40);
  const relOk = await feature.check(mkCtx({ entries: releaseEntry(sha) }).ctx);
  const rg = relOk.find((x) => x.id === "team.git-checkout")!;
  assert.equal(rg.ok, true, "release with a 40-hex commit");
  assert.match(rg.text, /release of commit aaaaaaa/);
  const relNull = await feature.check(mkCtx({ entries: releaseEntry(null) }).ctx);
  assert.equal(relNull.find((x) => x.id === "team.git-checkout")!.ok, false, "null commit is refused");
  const relBad = await feature.check(mkCtx({ entries: { ...noGitEntries, "/home/u/dev/herdr-webui/release.json": { kind: "file", mode: 0o600, uid: 1000, content: "not json" } } }).ctx);
  assert.equal(relBad.find((x) => x.id === "team.git-checkout")!.ok, false);
});

test("persona dir missing/empty explained", async () => {
  const missing = await feature.check(mkCtx({ entries: withTools() }).ctx);
  const m = missing.find((c) => c.id === "team.personas")!;
  assert.ok(/missing/.test(m.text), "a missing persona dir is explained");
  const empty = await feature.check(mkCtx({ entries: withTools({ "/home/u/.pi/agent/agents": { kind: "dir", mode: 0o755, uid: 1000 } }) }).ctx);
  const e = empty.find((c) => c.id === "team.personas")!;
  assert.ok(/empty/.test(e.text), "an empty persona dir is explained");
  const full = await feature.check(mkCtx({ entries: withTools({ "/home/u/.pi/agent/agents": { kind: "dir", mode: 0o755, uid: 1000 }, "/home/u/.pi/agent/agents/x.md": { kind: "file", mode: 0o600, uid: 1000, content: "p" } }) }).ctx);
  const f = full.find((c) => c.id === "team.personas")!;
  assert.ok(/1 persona/.test(f.text), "a populated dir counts its files");
});

test("plan = pi extensions dir + deploy-team-setup.sh + herdr integration install pi + teamSetupDir patch", async () => {
  const { ctx } = mkCtx({ entries: withTools() });
  const steps = await feature.plan({}, ctx);
  assert.equal(steps.length, 4);
  const ext = steps[0] as Extract<import("../types.ts").Step, { kind: "dir" }>;
  assert.equal(ext.kind, "dir");
  assert.equal(ext.phase, "dirs");
  assert.equal(ext.path, "/home/u/.pi/agent/extensions", "herdr refuses to install its pi integration without this folder");
  assert.equal(ext.mode, 0o700);
  const run = steps[1] as Extract<import("../types.ts").Step, { kind: "run" }>;
  assert.deepEqual(run.argv, ["/bin/bash", "/home/u/dev/herdr-webui/scripts/deploy-team-setup.sh"]);
  assert.equal(run.phase, "features");
  const herdr = steps[2] as Extract<import("../types.ts").Step, { kind: "run" }>;
  assert.deepEqual(herdr.argv, ["/usr/bin/herdr", "integration", "install", "pi"], "P1: the team feature installs herdr's pi integration");
  assert.equal(herdr.phase, "features");
  const cfg = steps[3] as Extract<import("../types.ts").Step, { kind: "config" }>;
  assert.deepEqual(cfg.patch.set, { teamSetupDir: "/home/u/.local/share/herdr-team-setup" });
  // without a resolved herdr the plan is refused (dropped by buildPlan with a reason)
  const noHerdr = mkCtx({ entries: withTools() });
  delete (noHerdr.ctx.bins as Record<string, string>).herdr;
  await assert.rejects(() => feature.plan({}, noHerdr.ctx), /herdr was not found/);
});

test("the fingerprint hashes SOURCES.team from team-setup/ (a real temp checkout)", async () => {
  const tmp = tmpDir("hw-team-fp-");
  try {
    mkdirSync(join(tmp, "team-setup"), { recursive: true });
    for (const rel of SOURCES.team) {
      mkdirSync(join(tmp, "team-setup", rel, ".."), { recursive: true });
      execFileSync("touch", [join(tmp, "team-setup", rel)]);
    }
    const { ctx } = mkCtx({ entries: withTools(), repo: tmp });
    ctx.fs = realFs(); // the fingerprint reads the REAL temp checkout through the seam
    const fp = await feature.fingerprint(ctx);
    assert.ok(/^[0-9a-f]{64}$/.test(fp.sources ?? ""), "a sha256");
    // one byte changes it
    execFileSync("sh", ["-c", `echo x >> "${join(tmp, "team-setup", SOURCES.team[0])}"`]);
    const fp2 = await feature.fingerprint(ctx);
    assert.notEqual(fp.sources, fp2.sources, "a changed source byte changes the fingerprint");
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
});


const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const SCRIPT = join(REPO, "scripts", "deploy-team-setup.sh");

/** A minimal release tree (no .git) with the fixed team-setup paths copied from the repo. */
function mkRelease(commit = "b".repeat(40)): { root: string; home: string; script: string; dest: string; cleanup(): void } {
  const root = tmpDir("hw-team-rel-");
  const home = join(root, "home");
  mkdirSync(home, { recursive: true, mode: 0o755 });
  mkdirSync(join(root, "scripts"), { recursive: true });
  cpSync(SCRIPT, join(root, "scripts", "deploy-team-setup.sh"));
  cpSync(join(REPO, "team-setup"), join(root, "team-setup"), { recursive: true, filter: (src) => !src.includes("/node_modules") && !src.endsWith("/.git") });
  writeFileSync(join(root, "release.json"), JSON.stringify({ v: 1, commit, source: root, builtAt: "2026-12-26T10:00:00.000Z" }) + "\n", { mode: 0o600 });
  return { root, home, script: join(root, "scripts", "deploy-team-setup.sh"), dest: join(root, "deployed"), cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }) };
}

const runDeploy = (fx: { root: string; home: string; script: string; dest: string }, extraEnv: Record<string, string> = {}) =>
  spawnSync("bash", [fx.script, fx.dest], { env: { ...process.env, HOME: fx.home, ...extraEnv }, encoding: "utf8" });

test("REAL deploy script: a release without .git installs from release.json even when HOME is a git repo; checkout path unchanged", () => {
  // release: a fake git that would fail proves the release path never asks git; HOME has .git (P6 trap)
  const rel = mkRelease();
  try {
    const bin = join(rel.root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    mkdirSync(join(rel.home, ".git"));
    const r = runDeploy(rel, { PATH: `${bin}:${process.env.PATH ?? ""}` });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(rel.dest, "herdr-team-full.sh"), "utf8"), readFileSync(join(REPO, "team-setup", "herdr-team-full.sh"), "utf8"));
    assert.ok(existsSync(join(rel.dest, "lib", "herdr-team-lib.sh")));
    assert.ok(existsSync(join(rel.dest, "personas", "architect.md")));
    assert.equal(readFileSync(join(rel.dest, "DEPLOYED_FROM"), "utf8"), `from ${"b".repeat(40)}\n`);
    assert.ok(existsSync(join(rel.home, ".pi", "agent", "agents", "architect.md")));
  } finally { rel.cleanup(); }

  // checkout: existing behaviour (short HEAD in DEPLOYED_FROM)
  const root = tmpDir("hw-team-chk-");
  try {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true, mode: 0o755 });
    mkdirSync(join(root, "scripts"), { recursive: true });
    cpSync(SCRIPT, join(root, "scripts", "deploy-team-setup.sh"));
    cpSync(join(REPO, "team-setup"), join(root, "team-setup"), { recursive: true });
    for (const c of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"]]) {
      const g = spawnSync("git", ["-C", root, ...c], { encoding: "utf8" });
      assert.equal(g.status, 0, g.stderr);
    }
    const dest = join(root, "deployed");
    const r = spawnSync("bash", [join(root, "scripts", "deploy-team-setup.sh"), dest], { env: { ...process.env, HOME: home }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dest, "DEPLOYED_FROM"), "utf8").trim(), /^from [0-9a-f]{7,}$/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test("REAL deploy script: release refuses symlinks in the copied list, missing files and a null/invalid commit", () => {
  for (const kind of ["symlink", "nested-symlink", "missing", "null-commit", "bad-json"] as const) {
    const fx = mkRelease();
    try {
      if (kind === "symlink") {
        rmSync(join(fx.root, "team-setup", "specialists.json"));
        symlinkSync(join(REPO, "team-setup", "specialists.json"), join(fx.root, "team-setup", "specialists.json"));
      } else if (kind === "nested-symlink") {
        const target = join(fx.root, "team-setup", "personas", "architect.md");
        rmSync(target);
        symlinkSync(join(REPO, "team-setup", "personas", "architect.md"), target);
      } else if (kind === "missing") {
        rmSync(join(fx.root, "team-setup", "specialists.json"));
      } else if (kind === "null-commit") {
        writeFileSync(join(fx.root, "release.json"), JSON.stringify({ v: 1, commit: null, source: fx.root, builtAt: "2026-12-26T10:00:00.000Z" }) + "\n", { mode: 0o600 });
      } else {
        writeFileSync(join(fx.root, "release.json"), "{not json", { mode: 0o600 });
      }
      const r = runDeploy(fx);
      assert.notEqual(r.status, 0, `${kind} must fail`);
      assert.ok(!existsSync(fx.dest), `${kind}: nothing deployed`);
      assert.deepEqual(readdirSync(fx.root).filter((n) => n.includes(".new.")), [], `${kind}: temp dir cleaned`);
      assert.match(r.stderr, /symlink|missing|commit|release\.json/);
    } finally { fx.cleanup(); }
  }
});
