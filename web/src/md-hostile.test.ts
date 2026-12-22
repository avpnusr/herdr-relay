// [lc65 M1] Hostile input for the markdown parser: linear time on the classic worst cases, never throws, loses no text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mdPlain, parseMd, type MdBlock, type MdInline } from "./md.ts";

const BOUND_MS = 200;
function timed(name: string, input: string): MdBlock[] {
  const t0 = performance.now();
  const blocks = parseMd(input);
  if (input.length < 1_000_000) mdPlain(input); // the 4 MB indent case times the parser alone
  const ms = performance.now() - t0;
  assert.ok(ms < BOUND_MS, `${name}: ${ms.toFixed(1)} ms`);
  return blocks;
}

const nested = (n: number, mk: (i: number) => string): string => Array.from({ length: n }, (_, i) => mk(i)).join("\n");

test("time: the classic worst cases are linear (each < 200 ms)", () => {
  timed("10000 *", "*".repeat(10_000));
  timed("10000 [", "[".repeat(10_000));
  timed("10000 `", "`".repeat(10_000));
  timed("10000 _", "_".repeat(10_000));
  timed("10000 ~", "~".repeat(10_000));
  timed("5000 nested quotes on one line", "> ".repeat(5000));
  timed("5000 nested quote lines", nested(5000, (i) => `${"> ".repeat(i % 50)}x`));
  timed("2000 nested list indents", nested(2000, (i) => `${" ".repeat(i * 2)}- x`));
  timed("5000 list items", nested(5000, (i) => `- i${i}`));
  timed("one line of dashes", "- ".repeat(5000));
});
test("time: openers that never close (the quadratic traps)", () => {
  timed("*a  x3000", "*a ".repeat(3000));
  timed("**a  x3000", "**a ".repeat(3000));
  timed("_a  x3000", "_a ".repeat(3000));
  timed("~~a  x3000", "~~a ".repeat(3000));
  timed("[a]( x3000", "[a](".repeat(3000));
  timed("[a] x3000", "[a] ".repeat(3000));
  timed("[ x3000 ]", `${"[".repeat(3000)}]`);
  timed("[a](x\\n x3000 )", `${"[a](x\n".repeat(3000)})`);
  timed("growing backtick runs", Array.from({ length: 140 }, (_, i) => `${"`".repeat(i + 1)}a`).join(" "));
  timed("`a  x3000", "`a ".repeat(3000));
  timed("**a *b  x2000", "**a *b ".repeat(2000));
  timed("backslashes", "\\".repeat(10_000));
  timed("4000 chars of mixed marks", "*_`~[]()\\#>-+. ab\n".repeat(220).slice(0, 4000));
});

test("time: the mark cases at 24,000 characters, a long report (each < 200 ms)", () => {
  const fill = (unit: string): string => unit.repeat(Math.ceil(24_000 / unit.length)).slice(0, 24_000);
  for (const unit of ["*", "[", "`", "_", "~", "*a ", "**a ", "_a ", "~~a ", "[a](", "[a] ", "[a](x\n", "`a ", "**a *b ", "\\", "**a** ", "*_`~[]()\\#>-+. ab\n", "> ", "- "]) timed(JSON.stringify(unit), fill(unit));
  timed("[ x24000 ]", `${"[".repeat(23_999)}]`);
  timed("[a](x\\n ... )", `${fill("[a](x\n")})`);
  timed("growing backtick runs", fill(Array.from({ length: 220 }, (_, i) => `${"`".repeat(i + 1)}a`).join(" ")));
  timed("[ x12000 ]( spaces )", `${"[".repeat(12_000)}](${" ".repeat(11_900)})`);
  timed("24k https://", fill("https://"));
  timed("24k [", fill("["));
  timed("24k https://a.b/(", fill("https://a.b/("));
});

test("time: the output of a mark-heavy 4000-char entry stays small", () => {
  const blocks = timed("x", "**a** ".repeat(700));
  assert.equal(blocks.length, 1);
});

test("HTML and script text stays text in every block kind", () => {
  const bad = ["<script>alert(1)</script>", "<img src=x onerror=1>", "<a href=\"javascript:alert(1)\">x</a>"];
  for (const b of bad) {
    for (const wrap of [(s: string) => s, (s: string) => `# ${s}`, (s: string) => `- ${s}`, (s: string) => `> ${s}`, (s: string) => `**${s}**`, (s: string) => `\`\`\`\n${s}\n\`\`\``, (s: string) => `[${s}](u)`, (s: string) => `| h |\n| --- |\n| ${s} |`]) {
      const all = textOf(parseMd(wrap(b)));
      assert.ok(all.includes(b.replace(/\s+/g, "")), `${b} kept as text in ${wrap("X")}`);
    }
  }
});
test("a javascript: link never becomes a link: only text is produced", () => {
  const json = JSON.stringify(parseMd("[click](javascript:alert(1))"));
  assert.doesNotMatch(json, /"t":"(a|link|href)"/);
  assert.match(json, /click \(javascript:alert\(1\)\)/);
});
test("mdPlain never throws on links and keeps them as text", () => {
  assert.doesNotThrow(() => mdPlain("[click](javascript:alert(1)) [x](https://a.example/x) https://b.example/y"));
  assert.equal(mdPlain("see [docs](https://a.example/x)"), "see docs (https://a.example/x)");
});

// ---- the property test: no letter is lost, nothing throws ----
function textOfInline(c: readonly MdInline[]): string {
  return c.map((n) => (n.t === "text" || n.t === "code" ? n.v : n.t === "link" ? n.href : textOfInline(n.c))).join("");
}
function textOf(bs: readonly MdBlock[]): string {
  return bs.map((b) => {
    switch (b.t) {
      case "p": case "h": return textOfInline(b.c);
      case "code": return b.v;
      case "ul": case "ol": return b.items.map((it) => textOf(it)).join("");
      case "quote": return textOf(b.c);
      case "table": return [...b.head, ...b.rows.flat()].map(textOfInline).join("");
      default: return "";
    }
  }).join("").replace(/\s+/g, "");
}
const letters = (s: string): string => s.replace(/[^A-Za-z]/g, "");

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const TOKENS = ["*", "**", "***", "_", "__", "`", "``", "~~", "~", "[", "](", "]", ")", "(", "\\", "#", "## ", "> ", "- ", "+ ", "1. ", "2. ", "a", "b", "xy", " ", "  ", "\n", "\n\n", "\n  ", "```\n", "~~~\n", "---\n", "<b>", "&", "\t"];

test("FUZZ: 500 strings made of marker characters never throw and keep every letter", () => {
  const next = rng(20261220);
  let skipped = 0;
  for (let n = 0; n < 500; n++) {
    const len = 1 + Math.floor(next() * 40);
    let s = "";
    for (let i = 0; i < len; i++) s += TOKENS[Math.floor(next() * TOKENS.length)]!;
    let blocks: MdBlock[] = [];
    assert.doesNotThrow(() => { blocks = parseMd(s); mdPlain(s); }, JSON.stringify(s));
    // the info word of a fence is dropped by design (also after a list or quote marker): a line with a fence run and a letter after it is not compared
    if (/(`{3,}|~{3,})[^\n]*[A-Za-z]/.test(s)) { skipped++; continue; }
    assert.equal(letters(textOf(blocks)), letters(s), JSON.stringify(s));
  }
  assert.ok(skipped < 250, `too many skipped cases: ${skipped}`);
});
test("FUZZ: random text over a wide alphabet never throws", () => {
  const next = rng(7);
  const alphabet = "ab*_`~[]()\\#>-+.!<>& \n\t‮́\u{1F600}\ud800";
  for (let n = 0; n < 300; n++) {
    let s = "";
    for (let i = 0, l = Math.floor(next() * 200); i < l; i++) s += alphabet[Math.floor(next() * alphabet.length)]!;
    assert.doesNotThrow(() => { parseMd(s); mdPlain(s); });
  }
});
test("combining marks and emoji are passed through", () => {
  const s = `**a${"̵".repeat(500)}** \u{1F600}`;
  assert.equal(textOf(parseMd(s)).includes("\u{1F600}"), true);
});
test("time: hostile tables stay linear (100k pipes, 10k rows)", () => {
  timed("100k pipe line", "|".repeat(100_000));
  timed("100k pipe header with delimiter", `${"|".repeat(100_000)}\n| --- |`);
  const many = `| a | b |\n| --- | --- |\n${"| 1 | 2 |\n".repeat(10_000)}`;
  const blocks = timed("10k table rows", many);
  const table = blocks[0] as Extract<MdBlock, { t: "table" }>;
  assert.equal(table.t, "table");
  assert.equal(table.rows.length, 200);
  assert.equal(blocks[1]!.t, "p");
});
