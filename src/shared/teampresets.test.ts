import { test } from "node:test";
import assert from "node:assert/strict";
import { TEAM_PRESETS_MAX, validTeamPresets } from "./teampresets.ts";
import { TEAM_MAX_ROLES } from "./team.ts";

const p = (over: Record<string, unknown> = {}) => ({ name: "Everyday development", roles: ["frontend", "backend"], ...over });
const st = (v: unknown) => validTeamPresets(v);

test("lc85-e2 validTeamPresets accepts the wire shape; old empty default; frozen fresh copies", () => {
  assert.equal(TEAM_PRESETS_MAX, 12);
  assert.deepEqual(st([]), []);
  assert.deepEqual(st([p()]), [{ name: "Everyday development", roles: ["frontend", "backend"] }]);
  const withModels = p({ models: { lead: "claude-bridge/claude-sonnet-5-6", backend: "ollama-cloud/deepseek-v4.1-flash" } });
  assert.deepEqual(st([withModels]), [{ name: "Everyday development", roles: ["frontend", "backend"], models: { lead: "claude-bridge/claude-sonnet-5-6", backend: "ollama-cloud/deepseek-v4.1-flash" } }]);
  const twelve = Array.from({ length: 12 }, (_, i) => p({ name: `Team ${i}` }));
  assert.equal(st(twelve)!.length, 12);
  const many = Array.from({ length: TEAM_MAX_ROLES }, (_, i) => `role${i}`);
  assert.equal(st([p({ roles: many })])!.length, 1, "16 roles + lead model fits");
  const ok = st([p(), p({ name: "Release verification", roles: ["tests"] })])!;
  assert.throws(() => (ok as unknown as unknown[]).push({}), "array frozen");
  assert.throws(() => (ok[0]!.roles as unknown as string[]).push("x"), "roles frozen");
  const m = st([p({ models: { lead: "radius/kimi-k3.1-pro" } })])![0]!.models!;
  assert.throws(() => (m as Record<string, string>).lead = "x", "models frozen");
  // canonical copy: JSON round trip is identical
  assert.deepEqual(JSON.parse(JSON.stringify(ok)), ok);
});

test("lc85-e2 validTeamPresets refuses whole: max 12, unique names, plain 1-40 names, unknown keys", () => {
  const bad: Array<[string, unknown]> = [
    ["not array", "x"], ["null", null], ["object", {}], ["13 entries", Array.from({ length: 13 }, (_, i) => p({ name: `T${i}` }))],
    ["dup exact", [p(), p({ roles: ["tests"] })]],
    ["name empty", [p({ name: "" })]], ["name long", [p({ name: "a".repeat(41) })]],
    ["name spaces", [p({ name: " x" })]], ["name trailing", [p({ name: "x " })]],
    ["name bidi", [p({ name: "a\u202Eb" })]], ["name newline", [p({ name: "a\nb" })]],
    ["name two spaces", [p({ name: "a  b" })]],
    ["name no alnum", [p({ name: "!!!" })]], ["name number", [p({ name: 5 })]],
    ["not object", [5]], ["null entry", [null]], ["array entry", [[]]],
    ["extra key", [p({ icon: "x" })]], ["unknown only key", [{ name: "A", roles: ["a"], size: 3 }]],
    ["missing name", [{ roles: ["a"] }]], ["missing roles", [{ name: "A" }]],
    ["roles not array", [p({ roles: "backend" })]], ["roles empty", [p({ roles: [] })]],
    ["roles lead", [p({ roles: ["lead"] })]], ["roles bad key", [p({ roles: ["Backend"] })]],
    ["roles dup", [p({ roles: ["backend", "backend"] })]], ["roles 17", [p({ roles: Array.from({ length: 17 }, (_, i) => `r${i}`) })]],
    ["roles non-string", [p({ roles: [5] })]],
    ["models empty", [p({ models: {} })]], ["models not object", [p({ models: [] })]],
    ["models unknown role", [p({ models: { tests: "radius/glm-5.3" } })]],
    ["models bad id", [p({ models: { lead: "bad model" } })]], ["models non-string", [p({ models: { lead: 5 } })]],
    ["models too long", [p({ models: { lead: "a".repeat(102) } })]],
  ];
  for (const [name, v] of bad) assert.equal(st(v), undefined, name);
  assert.deepEqual(st([p({ name: "Team", roles: ["tests"], models: { lead: "radius/kimi-k3.1-pro", tests: "radius/glm-5.3" } })]), [{ name: "Team", roles: ["tests"], models: { lead: "radius/kimi-k3.1-pro", tests: "radius/glm-5.3" } }], "lead and declared roles are valid model keys");
});
