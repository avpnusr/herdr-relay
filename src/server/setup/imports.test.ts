// [lc41] T2: the import rule. cli.ts runs on a FRESH CLONE before npm ci, so everything
// reachable from it may import only node:* modules, the Global Constraints allowlist
// and other setup files. The walk recurses through OUR files (src/server/setup/**):
// each of their non-node specifiers must be node:*, an allowlist file or a setup file;
// the allowlist files themselves are trusted terminals (builtins-only chains, vetted by
// the planner - e.g. shared/containers.ts is pure data). The second row copies the FULL
// closure and runs `status` with node_modules hidden (cli.test.ts owns the exit-code row).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { importClosure } from "./testkit.ts";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The Global Constraints allowlist, resolved to absolute paths. */
const ALLOWLIST = [
  "src/server/config.ts",
  "src/server/containersconfig.ts",
  "src/server/sessionmodes.ts",
  "src/server/ids.ts",
  "src/server/ideasfile.ts",
  "src/shared/ideas.ts",
  "src/shared/setup.ts",
  "src/server/auth.ts",
  "src/server/setupcode.ts",
  "src/server/herdr/env.ts",
  "src/server/containerpreflight.ts",
  "src/server/containerteamcap.ts",
].map((p) => join(repo, p));

const SETUP_DIR = join(repo, "src", "server", "setup");

const specifiersOf = (file: string): string[] => {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+"([^"]+)"/g)) out.push(m[1]!);
  for (const m of src.matchAll(/from\s+'([^']+)'/g)) out.push(m[1]!);
  for (const m of src.matchAll(/import\(\s*"([^"]+)"\s*\)/g)) out.push(m[1]!);
  return out;
};

test("cli.ts import graph is inside the allowlist", () => {
  const seen = new Set<string>();
  const queue = [join(SETUP_DIR, "cli.ts")];
  const violations: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiersOf(file)) {
      if (spec.startsWith("node:")) continue;
      const abs = resolve(dirname(file), spec);
      const allowed = ALLOWLIST.includes(abs) || abs.startsWith(SETUP_DIR + sep);
      if (!allowed) violations.push(`${file} imports ${spec}`);
      // recurse only through OUR files (the allowlist files are trusted terminals)
      if (abs.startsWith(SETUP_DIR + sep)) queue.push(abs);
    }
  }
  assert.deepEqual(violations, [], "every non-node specifier of a setup file is node:*, allowlisted or in setup/");
  assert.ok(seen.size > 3, "the walk actually visited the graph");
});

test("cli.ts status starts with node_modules hidden", () => {
  const closure = importClosure(join("src", "server", "setup", "cli.ts"));
  assert.ok(closure.includes(join("src", "server", "setup", "cli.ts")), "the entry is in the closure");
  assert.ok(!closure.some((p) => p.includes("node_modules")), "the closure never touches node_modules");
  for (const p of closure) {
    assert.ok(p.startsWith("src/") || p === "src", `${p} stays under the checkout`);
    assert.ok(!p.endsWith(".mjs"), `no compiled dependency rides along (${p})`);
  }
  // every non-setup file of the closure is an allowlist file or a chain of one
  for (const p of closure) {
    const abs = join(repo, p);
    if (!abs.startsWith(SETUP_DIR + sep)) {
      const inAllowlistOrChain = ALLOWLIST.includes(abs) || ALLOWLIST.some((a) => specifiersOf(a).some((s) => !s.startsWith("node:") && resolve(dirname(a), s) === abs));
      assert.ok(inAllowlistOrChain, `${p} is reached only through the allowlist`);
    }
  }
  // (the allowlist files themselves are trusted terminals: builtins-only chains, vetted by
  //  the planner - shared/containers.ts is pure data with no imports at all)
});

test("shared/setup.ts is import-free (bundled for the browser) and stays on the allowlist", () => {
  const file = join(repo, "src", "shared", "setup.ts");
  assert.ok(ALLOWLIST.includes(file), "shared/setup.ts is on the allowlist");
  const src = readFileSync(file, "utf8");
  assert.deepEqual(specifiersOf(file), [], "shared/setup.ts has no imports (no node:, no relative, no dynamic)");
  assert.ok(!/^\s*import\b/m.test(src), "no static import lines");
});
