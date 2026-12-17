// The cleanup of scripts/live-quota-guard.sh, checked WITHOUT a live run: QG_CLEANUP_ONLY=<temp dir> runs only the
// cleanup against a fake HOME. Only the project dir whose WHOLE name is the encoded temp cwd may go.
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "scripts", "live-quota-guard.sh");

test("live script cleanup removes the temp dir and exactly one Claude Code project dir (the whole encoded cwd name)", () => {
  const root = tmpDir("hw-live-clean-");
  const token = `T${Math.random().toString(36).slice(2, 7)}`;
  const w = join("/tmp", `qg-live.${token}`); // the script encodes a /tmp cwd
  try {
    mkdirSync(join(w, "cwd"), { recursive: true });
    const home = join(root, "home");
    const proj = join(home, ".claude", "projects");
    const mine = `-tmp-qg-live-${token}-cwd`;
    const others = [`${mine}-other`, `x${mine}`, `${mine}x`, `-tmp-qg-live-${token}-`, "-tmp-qg-live-ZZZZZZ-cwd", "-home-someone-project"];
    for (const n of [mine, ...others]) { mkdirSync(join(proj, n), { recursive: true }); writeFileSync(join(proj, n, "s.jsonl"), "{}"); }
    const r = spawnSync("bash", [SCRIPT], { env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", QG_CLEANUP_ONLY: w }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(w), false, "the temp dir is gone");
    assert.deepEqual(readdirSync(proj).sort(), [...others].sort(), "only the exact project dir was removed");
    assert.match(r.stdout, /removed 1 Claude Code project dir/);
    // nothing to remove: no error, no output about a removal
    const again = spawnSync("bash", [SCRIPT], { env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", QG_CLEANUP_ONLY: w }, encoding: "utf8" });
    assert.equal(again.status, 0);
    assert.doesNotMatch(again.stdout, /removed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(w, { recursive: true, force: true });
  }
});

test("live script: the cleanup compares the whole name, never a substring", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(src, /proj="-tmp-qg-live-\$TOKEN-cwd"/);
  assert.ok(!/grep -F/.test(src), "no substring match");
});
