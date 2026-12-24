// [lc41] T5: the sources contract (decision 7). SOURCES.quota equals the bash
// `sources=(...)` array of deploy/quota-guard/install.sh; SOURCES.ideas equals the
// array of deploy/ideas/install.sh; SOURCES.team equals what scripts/deploy-team-setup.sh
// installs (its `git ls-files -- herdr-team-full.sh herdr-team-small.sh lib templates specialists.json personas`
// pathspec, resolved against the tracked files of team-setup/).
import { tmpDir } from "../testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { bakedFor, SOURCES } from "./sources.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Parses one bash `sources=(...)` array (single-quoted, double-quoted or bare words). */
const bashArray = (file: string, name: string): string[] => {
  const src = readFileSync(join(repo, file), "utf8");
  const m = new RegExp(`${name}=\\(([^)]*)\\)`).exec(src);
  assert.ok(m !== null, `${file}: the ${name} array exists`);
  return (m[1]!.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ""));
};

test("SOURCES.quota equals the sources array of deploy/quota-guard/install.sh", () => {
  assert.deepEqual(SOURCES.quota, bashArray("deploy/quota-guard/install.sh", "sources"));
  assert.ok(SOURCES.quota.includes("deploy/pi-extension/usage-export.ts"), "the exporter rides along");
});

test("[lc42] bakedFor('quota') equals what install.sh bakes (default and a custom claudeUsageFile)", () => {
  // run the REAL installer against a temp HOME (nothing real is touched) and read its baked paths.ts;
  // the wizard's ctx: configDir %h/.config/herdr-webui, the node install.sh resolves on PATH
  const runInstall = (home: string, cfg?: string): Record<string, string> => {
    const r = spawnSync("bash", [join(repo, "deploy", "quota-guard", "install.sh")], {
      env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...(cfg !== undefined ? { HERDR_WEBUI_CONFIG: cfg } : {}) },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, String(r.stderr));
    const src = readFileSync(join(home, ".pi", "agent", "extensions", "quota-guard", "deploy", "quota-guard", "paths.ts"), "utf8");
    const baked: Record<string, string> = {};
    for (const m of src.matchAll(/([a-z]+): "([^"]*)"/g)) baked[m[1]!] = m[2]!;
    assert.deepEqual(Object.keys(baked), ["claude", "ollama", "radius", "settings"], "the four baked paths");
    return baked;
  };
  const ctxOf = (home: string) => ({ home, configDir: join(home, ".config", "herdr-webui"), bins: { node: process.execPath } });
  const QUOTA_KEYS = ["claude", "ollama", "radius", "settings"] as const;
  const pick = (want: Record<string, string>): Record<string, string> =>
    Object.fromEntries(QUOTA_KEYS.map((k) => [k, want[k]!]));

  const home = tmpDir("hw-src-contract-");
  try {
    const baked = runInstall(home);
    const want = bakedFor("quota", ctxOf(home));
    assert.deepEqual(pick(want), baked, "the default paths agree with the installer");
    assert.equal(want.config, join(home, ".config", "herdr-webui", "config.json"), "the config path agrees too");
  } finally { rmSync(home, { recursive: true, force: true }); }

  const home2 = tmpDir("hw-src-contract-");
  try {
    const claudeUsageFile = join(home2, "elsewhere", "my-claude.json");
    mkdirSync(dirname(claudeUsageFile), { recursive: true });
    const cfg = join(home2, ".config", "herdr-webui", "config.json");
    mkdirSync(dirname(cfg), { recursive: true });
    writeFileSync(cfg, `${JSON.stringify({ claudeUsageFile })}\n`);
    const baked = runInstall(home2, cfg);
    const want = bakedFor("quota", { ...ctxOf(home2), claudeUsageFile });
    assert.deepEqual(pick(want), baked, "the custom paths agree with the installer");
    assert.equal(baked.ollama, join(home2, "elsewhere", "ollama-usage.json"), "ollama derives from the claude file's dir");
    assert.equal(baked.radius, join(home2, "elsewhere", "radius-usage.json"), "radius derives from the claude file's dir");
  } finally { rmSync(home2, { recursive: true, force: true }); }
});

test("SOURCES.ideas equals the sources array of deploy/ideas/install.sh", () => {
  assert.deepEqual(SOURCES.ideas, bashArray("deploy/ideas/install.sh", "sources"), "the ideas files plus the queue step's files, incl. SKILL.md");
});

test("bakedFor('ideas') bakes the node, the ideas data dir AND the queue data dir", () => {
  const home = tmpDir("hw-src-contract-");
  try {
    const baked = bakedFor("ideas", { home, configDir: join(home, ".config", "herdr-webui"), bins: { node: process.execPath } });
    assert.deepEqual(Object.keys(baked).sort(), ["data", "node", "queueData"]);
    assert.equal(baked.queueData, join(home, ".local", "share", "herdr-webui", "queue"));
    assert.equal(baked.data, join(home, ".local", "share", "herdr-webui", "ideas"));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SOURCES.team equals what scripts/deploy-team-setup.sh installs (the git ls-files pathspec)", () => {
  // the pathspec of the deploy script: herdr-team-full.sh herdr-team-small.sh lib templates specialists.json personas
  const spec = readFileSync(join(repo, "scripts", "deploy-team-setup.sh"), "utf8");
  const m = /git (?:-c [^ ]+ )*?-C "\$src" ls-files -- ([^|]+)\|/.exec(spec);
  assert.ok(m !== null, "the ls-files pathspec is found in the script");
  const pathspec = m[1]!.trim().split(/\s+/);
  // resolve it with the REAL git against the tracked files (no shell: argv only, the
  // wizard's git flags pinned)
  const out = execFileSync("git", ["-C", join(repo, "team-setup"), ...["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"], "ls-files", "--", ...pathspec], { encoding: "utf8" });
  const files = out.split("\n").filter((l) => l !== "").sort();
  assert.deepEqual([...SOURCES.team].sort(), files, "the table is the exact installed set (tests/ and docs/ are NOT installed)");
  assert.ok(!SOURCES.team.some((f) => f.startsWith("tests/") || f.startsWith("docs/")), "no test/doc files");
});
