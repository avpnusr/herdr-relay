// The drift test for INSTALL-WITH-AN-AGENT.md: the runbook's tables and commands must stay
// in lockstep with the wizard's own vocabulary (FEATURE_IDS, CONSENT_TOKENS, the risk texts,
// --help). The md is data here; nothing in it is edited by this test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { userInfo, hostname } from "node:os";
import { CONSENT_TOKENS, parseAnswers } from "../src/server/setup/args.ts";
import { FEATURE_IDS } from "../src/server/setup/types.ts";
import { LINGER_RISK } from "../src/server/setup/features/core.ts";
import { CLAUDE_RISK } from "../src/server/setup/features/claude.ts";
import { CONTAINERS_RISK, SIGNING_KEY_RISK } from "../src/server/setup/features/containers.ts";
import { LAN_BIND_RISK } from "../src/server/setup/features/origin.ts";
import { OLLAMA_RISK } from "../src/server/setup/features/ollama.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MD = readFileSync(join(ROOT, "INSTALL-WITH-AN-AGENT.md"), "utf8");

/** The fenced code blocks (``` fenced, any language tag), prose excluded. */
const codeBlocks = (): string[] => [...MD.matchAll(/^```[a-z]*\n([\s\S]*?)^```$/gm)].map((m) => m[1]!);
const tableRows = (section: string): string[] => {
  const start = MD.search(new RegExp(`^## ${section}$`, "m")); // a ### heading must not match
  const next = MD.indexOf("\n## ", start + 1); // the section ends at the next heading
  return MD.slice(start, next === -1 ? undefined : next).split("\n").filter((l) => l.startsWith("| `"));
};

test("a: the Features table ids equal FEATURE_IDS (same set, same count, no duplicate)", () => {
  const rows = tableRows("Features").map((l) => l.split("|")[1]!.trim().replaceAll("`", ""));
  assert.deepEqual([...rows].sort(), [...FEATURE_IDS].sort());
  assert.equal(new Set(rows).size, FEATURE_IDS.length, "no duplicate feature rows");
});

test("b: the consent tokens table equals CONSENT_TOKENS and every risk text matches the wizard constant word for word", () => {
  const RISK = { containers: CONTAINERS_RISK, "signing-key": SIGNING_KEY_RISK, claude: CLAUDE_RISK, linger: LINGER_RISK, "lan-bind": LAN_BIND_RISK, "ollama-create": OLLAMA_RISK } as Record<string, string>;
  for (const t of CONSENT_TOKENS) assert.ok(t in RISK, `the literal map has an entry for ${t}`);
  const rows = tableRows("Consent tokens").map((l) => {
    const cells = l.split("|").map((c) => c.trim());
    return { token: cells[1]!.replaceAll("`", ""), text: cells[2]! };
  });
  assert.deepEqual(rows.map((r) => r.token).sort(), [...CONSENT_TOKENS].sort());
  for (const r of rows) assert.equal(r.text, RISK[r.token], `risk text of ${r.token} matches the constant`);
});

test("c: every consent token named in the Features table is a known CONSENT_TOKEN", () => {
  const tokens = tableRows("Features").flatMap((l) => (l.split("|").at(-2) ?? "").match(/`([a-z-]+)`/g) ?? [])
    .map((t) => t.replaceAll("`", ""))
    .filter((t) => t !== "none");
  assert.deepEqual([...new Set(tokens)].sort(), [...CONSENT_TOKENS].sort(), "the Features table names exactly the wizard's tokens");
});

test("d: every --flag in a code block is accepted by setup.sh --help (positive control: the important flags are present)", () => {
  const help = spawnSync("bash", ["deploy/setup.sh", "--help"], { cwd: ROOT, encoding: "utf8" });
  const helpText = `${help.stdout}${help.stderr}`;
  // only the wizard's own command lines: other tools (git, systemctl, node) keep their own flags
  const flags = [...new Set(codeBlocks().flatMap((b) => b.split("\n"))
    .filter((l) => l.startsWith("deploy/setup.sh") || l.startsWith("bash deploy/setup.sh"))
    .flatMap((l) => l.match(/--[a-z-]+/g) ?? []))];
  assert.ok(flags.length > 0, "the positive control: code blocks name flags");
  for (const f of ["--answers", "--token-file", "--accept-risk", "--yes", "--dry-run"]) assert.ok(flags.includes(f), `${f} appears in the runbook`);
  for (const f of flags) assert.ok(helpText.includes(f), `${f} is a real flag of setup.sh`);
});

test("e: exactly two install lines; the dry run is the apply line plus --dry-run; both carry the required flags", () => {
  const lines = codeBlocks().flatMap((b) => b.split("\n")).filter((l) => l.startsWith("deploy/setup.sh install"));
  assert.equal(lines.length, 2, "one dry run, one apply");
  const [dry, apply] = lines as [string, string];
  assert.ok(dry.includes(" --dry-run"), "the first is the dry run");
  assert.ok(!apply.includes("--dry-run"), "the second never dry runs");
  assert.equal(dry.replace(" --dry-run", ""), apply, "they are otherwise IDENTICAL");
  for (const l of lines) for (const f of ["--yes", "--features", "--answers", "--token-file"]) assert.ok(l.includes(f), `${f} on both lines`);
});

test("f: no code block contains a forbidden command or flag (prose may talk about them)", () => {
  const joined = codeBlocks().join("\n");
  for (const bad of ["curl", "wget", "| sh", "| bash", "main.ts init", "main.ts rotate", "sudo", "--force", "--repin-remote", "--accept-token-change"]) {
    assert.ok(!joined.includes(bad), `${bad} never appears in a code block`);
  }
});

test("g: no absolute home path other than /home/USER and no machine name", () => {
  assert.equal(MD.match(/\/home\/(?!USER\b)[A-Za-z0-9._-]+/g), null, "only /home/USER");
  assert.ok(!MD.includes(userInfo().username) && !MD.includes(hostname()), "no login or machine name");
});

test("h: the install docs link the runbook (README, Install, Setup-wizard)", () => {
  for (const f of ["README.md", "docs/wiki/Install.md", "docs/wiki/Setup-wizard.md"]) {
    assert.ok(readFileSync(join(ROOT, f), "utf8").includes("INSTALL-WITH-AN-AGENT.md"), `${f} links INSTALL-WITH-AN-AGENT.md`);
  }
});

test("i: the integrity and update rules stay in the runbook (hash and tag check, tag-safe update, user-only consent)", () => {
  for (const must of ["git rev-parse HEAD", "git describe --exact-match --tags HEAD", "update --yes --no-pull", "never use a branch", "One token per yes", "Never pass a token the user has not confirmed", "130"]) {
    assert.ok(MD.includes(must), `the runbook still says: ${must}`);
  }
  assert.ok(!codeBlocks().join("\n").includes("--pull"), "a tag clone is never updated with --pull");
});

test("j: the example answers file in the runbook is accepted by the wizard's own parser", () => {
  const json = [...MD.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1]!);
  assert.equal(json.length, 1, "exactly one answers example");
  const r = parseAnswers(json[0]!);
  assert.ok(r.ok, r.ok ? "" : r.why);
});
