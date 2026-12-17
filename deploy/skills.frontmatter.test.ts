// Every pi skill this repo ships (deploy/*/SKILL.md) must have front matter that pi can parse. pi skips a malformed
// SKILL.md without any warning (v0.1.3 shipped herdr-queue with `(worker): ` in a plain description: invalid YAML, the
// skill was never loaded). No YAML package is a dependency, so this checks the safe subset of YAML the skills use.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DEPLOY = dirname(fileURLToPath(import.meta.url));
const SKILLS = readdirSync(DEPLOY, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(DEPLOY, d.name, "SKILL.md")))
  .map((d) => d.name);

/** The front-matter lines of a SKILL.md, or an error string. A plain scalar must not hold `: ` or ` #` (YAML reads a nested mapping / a comment). */
function frontMatter(text: string): Record<string, string> | string {
  const lines = text.split("\n");
  if (lines[0] !== "---") return "no opening ---";
  const end = lines.indexOf("---", 1);
  if (end < 0) return "no closing ---";
  const out: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([a-z][a-z-]*): (.+)$/.exec(line);
    if (!m) return `not a "key: value" line: ${line.slice(0, 60)}`;
    const v = m[2]!;
    if (v.startsWith('"')) {
      if (!/^"([^"\\]|\\.)*"$/.test(v)) return `bad double-quoted value for ${m[1]}`;
      out[m[1]!] = v.slice(1, -1);
    } else {
      if (/^[\[\]{}&*!|>%@`'#?-]/.test(v)) return `plain value of ${m[1]} starts with a YAML indicator`;
      if (v.includes(": ") || v.includes(" #") || v.endsWith(":")) return `plain value of ${m[1]} holds ": " or " #": quote it`;
      out[m[1]!] = v;
    }
  }
  return out;
}

test("frontMatter: the checker itself (the v0.1.3 bug, quoting, indicators)", () => {
  const bad = "---\nname: x\ndescription: a brief (worker): the command.\n---\n";
  assert.match(String(frontMatter(bad)), /quote it/);
  assert.deepEqual(frontMatter('---\nname: x\ndescription: "a brief (worker): the command."\n---\n'), { name: "x", description: "a brief (worker): the command." });
  assert.deepEqual(frontMatter("---\nname: x\ndescription: plain text (a, b).\n---\n"), { name: "x", description: "plain text (a, b)." });
  assert.match(String(frontMatter("---\nname: x\ndescription: text # note\n---\n")), /quote it/);
  assert.match(String(frontMatter("---\nname: x\ndescription: [a]\n---\n")), /indicator/);
  assert.match(String(frontMatter('---\nname: x\ndescription: "open\n---\n')), /double-quoted/);
  assert.match(String(frontMatter("name: x\n")), /opening/);
  assert.match(String(frontMatter("---\nname: x\n")), /closing/);
});

test("the repo ships at least the ideas and the queue skill", () => {
  assert.ok(SKILLS.includes("ideas") && SKILLS.includes("queue"), `found ${SKILLS.join(",")}`);
});

for (const dir of SKILLS) {
  test(`deploy/${dir}/SKILL.md has front matter pi can parse`, () => {
    const fm = frontMatter(readFileSync(join(DEPLOY, dir, "SKILL.md"), "utf8"));
    assert.equal(typeof fm, "object", String(fm));
    const f = fm as Record<string, string>;
    assert.match(f.name ?? "", /^herdr-[a-z]+$/, "name");
    assert.equal(f.name, `herdr-${dir}`, "the name matches the installed folder herdr-<dir>");
    assert.ok((f.description ?? "").length > 20 && f.description!.length <= 1024, "description present and at most 1024 characters");
  });
}
