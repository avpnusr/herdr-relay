// The contract between the web UI and the bundled team scripts: the REAL roles --json answer
// must pass the server's strict parser, for both variants (no herdr, no pi, no jq needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRolesJson } from "./team.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "team-setup");

for (const [script, min] of [["herdr-team-full.sh", 9], ["herdr-team-small.sh", 4]] as const) {
  test(`${script} roles --json passes parseRolesJson`, () => {
    const out = execFileSync("/usr/bin/bash", [join(root, script), "roles", "--json"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent" } });
    const roles = parseRolesJson(out);
    assert.ok(roles !== undefined, "the script's catalogue was rejected by the strict parser");
    assert.ok(roles.roles.length >= min);
    assert.ok(roles.roles.every((r) => r.access === "read" || r.access === "write"), "every role carries access read/write");
  });
}
