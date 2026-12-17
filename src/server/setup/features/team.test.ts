// [lc41] T5: the team feature. Needs a git checkout, jq and pi on the EFFECTIVE
// sessionPath (each missing = skipped with the exact tool); the persona dir note; the
// plan = deploy-team-setup.sh + the teamSetupDir patch; the fingerprint over SOURCES.team.
import { tmpDir } from "../../testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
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
  const noGit = await feature.check(mkCtx({ entries: (() => { const e = withTools(); delete (e as Record<string, unknown>)["/home/u/dev/herdr-webui/.git"]; return e; })() }).ctx);
  const g = noGit.find((x) => x.id === "team.git-checkout")!;
  assert.equal(g.ok, false, "no .git: the checkout check blocks");
  assert.ok(/git ls-files/.test(g.text), "the text explains why");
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

test("plan = deploy-team-setup.sh + teamSetupDir patch", async () => {
  const { ctx } = mkCtx({ entries: withTools() });
  const steps = await feature.plan({}, ctx);
  assert.equal(steps.length, 2);
  const run = steps[0] as Extract<import("../types.ts").Step, { kind: "run" }>;
  assert.deepEqual(run.argv, ["/bin/bash", "/home/u/dev/herdr-webui/scripts/deploy-team-setup.sh"]);
  assert.equal(run.phase, "features");
  const cfg = steps[1] as Extract<import("../types.ts").Step, { kind: "config" }>;
  assert.deepEqual(cfg.patch.set, { teamSetupDir: "/home/u/.local/share/herdr-team-setup" });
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
