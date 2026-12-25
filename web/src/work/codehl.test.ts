// lc98-f0: the small highlighter and the diff line classifier. Their input is agent-made and hostile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODE_MAX_CHARS, CODE_MAX_LINES, diffLines, highlight, langOf, TOKEN_MAX, type Token } from "./codehl.ts";

const kinds = (src: string, lang: string): string[] => highlight(src, lang).lines.flat().filter((t) => t.kind !== "plain").map((t) => `${t.kind}:${t.text}`);
const textOf = (lines: Token[][]): string => lines.map((l) => l.map((t) => t.text).join("")).join("\n");

test("langOf: by extension, unknown and prototype names are plain", () => {
  for (const [f, l] of [["a.ts", "ts"], ["a.TSX", "ts"], ["x/y.mjs", "js"], ["a.json", "json"], ["a.py", "py"], ["a.sh", "sh"], ["a.css", "css"], ["a.html", "html"], ["a.yml", "yaml"], ["a.go", "go"], ["a.rs", "rust"], ["a.sql", "sql"]] as const) assert.equal(langOf(f), l, f);
  for (const f of ["a", "a.md", "a.constructor", "a.__proto__", "constructor", ".ts.", ""]) assert.equal(langOf(f), undefined, f);
});

test("every language: comments, strings, numbers, keywords", () => {
  assert.deepEqual(kinds('const a = "x\\"y"; // if 1', "ts"), ["keyword:const", 'string:"x\\"y"', "comment:// if 1"]);
  assert.deepEqual(kinds("return 0x1F + 10.5e3; /* a\nb */", "js"), ["keyword:return", "number:0x1F", "number:10.5e3", "comment:/* a", "comment:b */"]);
  assert.deepEqual(kinds('{"a": true, "n": 12}', "json"), ['string:"a"', "keyword:true", 'string:"n"', "number:12"]);
  assert.deepEqual(kinds('def f():  # no\n  s = """a\nb"""', "py"), ["keyword:def", "comment:# no", 'string:"""a', 'string:b"""']);
  assert.deepEqual(kinds('if [ "${#x}" ]; then echo a#b; fi # c', "sh"), ["keyword:if", 'string:"${#x}"', "keyword:then", "keyword:fi", "comment:# c"]);
  assert.deepEqual(kinds("@media x { a { color: #fff; margin: 2px } } /* c */", "css"), ["keyword:@media", "number:#fff", "number:2", "comment:/* c */"]);
  assert.deepEqual(kinds(`<!-- c --><a href="u" x='1'>don't</a>`, "html"), ["comment:<!-- c -->", "keyword:<a", 'string:"u"', "string:'1'", "keyword:</a"]);
  assert.deepEqual(kinds("on: true # c\nk: 'v'", "yaml"), ["keyword:on", "keyword:true", "comment:# c", "string:'v'"]);
  assert.deepEqual(kinds('func main() { s := `a` } // c', "go"), ["keyword:func", "string:`a`", "comment:// c"]);
  assert.deepEqual(kinds("fn f<'a>(x: &'a str) { let c = 'z'; }", "rust"), ["keyword:fn", "keyword:let", "string:'z'"]);
  assert.deepEqual(kinds("SELECT 'it''s' from t -- c", "sql"), ["keyword:SELECT", "string:'it''s'", "keyword:from", "comment:-- c"]);
});

test("unknown language is plain, the text is never changed, hostile markup stays text", () => {
  const src = '<script>alert("x")</script>\r\n‮\u0000 `open\n/* never closed';
  for (const lang of [undefined, "brainfuck", "constructor", "__proto__", "ts", "html", "py"]) {
    const out = highlight(src, lang);
    assert.equal(textOf(out.lines), src.replace(/\r\n/g, "\n"), String(lang));
    assert.equal(out.truncated, false);
  }
  assert.ok(highlight(src, "constructor").lines.flat().every((t) => t.kind === "plain"));
});

test("bounds: lines, characters and coloured tokens are capped and the cut is said", () => {
  const many = highlight("x\n".repeat(CODE_MAX_LINES + 50), "ts");
  assert.equal(many.lines.length, CODE_MAX_LINES);
  assert.equal(many.truncated, true);
  const long = highlight("a".repeat(CODE_MAX_CHARS + 1), "ts");
  assert.equal(textOf(long.lines).length, CODE_MAX_CHARS);
  assert.equal(long.truncated, true);
  const dense = "1 ".repeat(TOKEN_MAX + 500);
  const out = highlight(dense, "ts");
  assert.equal(out.lines.flat().filter((t) => t.kind !== "plain").length, TOKEN_MAX);
  assert.equal(textOf(out.lines), dense, "past the cap the rest is plain, not lost");
  assert.equal(highlight("a\nb\n", "ts").truncated, false);
  assert.equal(highlight("a\nb\n", "ts").lines.length, 2, "a final newline adds no empty line");
});

test("time bound: pathological input stays linear", () => {
  const n = CODE_MAX_CHARS;
  const nasty: [string, string][] = [['"'.repeat(n), "ts"], ["\\".repeat(n), "sql"], ['"' + "\\a".repeat(n / 2), "sh"], ["/*".repeat(n / 2), "py"], ["'".repeat(n), "rust"], ["`\\".repeat(n / 2), "css"],
    [" ".repeat(n) + "#", "yaml"], ["<a ".repeat(n / 3), "html"], ['<a "' + "x".repeat(n), "html"], ["<!--".repeat(n / 4), "html"], ["=".repeat(n), "go"], ["a".repeat(n), "json"], ['"""'.repeat(n / 3), "py"], ["1.".repeat(n / 2), "js"]];
  for (const [src, lang] of nasty) {
    const t0 = Date.now();
    highlight(src, lang);
    assert.ok(Date.now() - t0 < 5_000, `${lang} ${src.slice(0, 8)}: ${Date.now() - t0} ms`); // a quadratic pattern takes minutes at this size
  }
  const t0 = Date.now();
  diffLines("@@ -1,999999999 +1,999999999 @@\n" + "+\n".repeat(CODE_MAX_LINES * 2));
  assert.ok(Date.now() - t0 < 5_000);
});

test("diffLines: +, -, @@ and context; file headers are not changes; a removed '-- x' inside a hunk is", () => {
  const d = diffLines("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n--- sql comment\n+++i\n b\n\\ No newline at end of file\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-o\n+n\n");
  assert.deepEqual(d.lines.map((l) => l.kind), ["context", "context", "context", "hunk", "context", "del", "add", "context", "context", "context", "context", "hunk", "del", "add"]);
  assert.equal(d.lines[5]!.text, "--- sql comment");
  assert.equal(d.truncated, false);
  assert.deepEqual(diffLines("+a\n-b").lines.map((l) => l.kind), ["add", "del"], "a bare excerpt without a hunk header");
  assert.equal(diffLines("+x\n".repeat(CODE_MAX_LINES + 1)).truncated, true);
});
