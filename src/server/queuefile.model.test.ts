// lc76-progress: readTeam passes roles.<role>.model through only when it matches TEAM_MODEL_RE.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTeam } from "./queuefile.ts";

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const teamDir = (model?: unknown): string => {
  const root = realpathSync(tmpDir("qfm-"));
  roots.push(root);
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  const roles: Record<string, unknown> = { backend: { pane: "w1:p5", terminal: "term_b", started: 123 } };
  if (model !== undefined) (roles.backend as Record<string, unknown>).model = model;
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles,
  }), { mode: 0o600 });
  return proj;
};

test("readTeam: valid model (including a custom non-allowlisted id) is returned", () => {
  const t = readTeam(teamDir("ollama-cloud/deepseek-v4.1-flash:1214"), "s1");
  assert.equal(t.ok, true);
  if (t.ok) assert.deepEqual(t.roles.backend, { pane: "w1:p5", terminal: "term_b", started: 123, model: "ollama-cloud/deepseek-v4.1-flash:1214" });
  const custom = readTeam(teamDir("custom.provider/model@v2+1"), "s1");
  assert.equal(custom.ok, true);
  if (custom.ok) assert.equal(custom.roles.backend!.model, "custom.provider/model@v2+1");
});

test("readTeam: a bad model value drops ONLY the model field, never the read", () => {
  for (const bad of ["", "a b", "a\nb", "<x>", "/lead", "a".repeat(102), 5, null, true, ["x"]]) {
    const t = readTeam(teamDir(bad), "s1");
    assert.equal(t.ok, true, JSON.stringify(bad));
    if (!t.ok) continue;
    assert.deepEqual(t.roles.backend, { pane: "w1:p5", terminal: "term_b", started: 123 }, `bad model ${JSON.stringify(bad)}`);
    assert.equal("model" in t.roles.backend!, false, `no model key for ${JSON.stringify(bad)}`);
  }
});

test("readTeam: no model key stays absent", () => {
  const t = readTeam(teamDir(), "s1");
  assert.equal(t.ok, true);
  if (t.ok) assert.equal("model" in t.roles.backend!, false);
});
