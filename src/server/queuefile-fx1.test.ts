// lc67 fx1 S1: readTeam drops a started outside the shared TIME_MAX range, keeps the role.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTeam } from "./queuefile.ts";

const TIME_MAX = 8_640_000_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;
const mk = (started: unknown): string => {
  const root = realpathSync(tmpDir("fx1-"));
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  const roles: Record<string, unknown> = { backend: { pane: "w1:p5", terminal: "term_b", ...(started !== undefined ? { started } : {}) } };
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({ session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  return proj;
};

test("readTeam started range: 9e15 dropped (role kept); TIME_MAX kept; TIME_MAX+1 dropped", () => {
  for (const bad of [9_000_000_000_000_000, TIME_MAX + 1]) {
    const t = readTeam(mk(bad), "s1", { uid: uid() });
    assert.ok(t.ok);
    if (!t.ok) return;
    assert.ok(Object.hasOwn(t.roles, "backend"), "role stays");
    assert.equal(t.roles.backend!.pane, "w1:p5");
    assert.equal(t.roles.backend!.started, undefined);
    assert.equal(Object.hasOwn(t.roles.backend!, "started"), false, "bad started dropped");
  }
  const ok = readTeam(mk(TIME_MAX), "s1", { uid: uid() });
  assert.ok(ok.ok);
  if (ok.ok) assert.equal(ok.roles.backend!.started, TIME_MAX);
});
