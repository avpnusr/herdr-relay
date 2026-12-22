// [lc65 M1] The block half of the markdown parser and mdPlain: every construct, the bounds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ComponentChild, VNode } from "preact";
import { colorLiterals, stripComments } from "./colortest.ts";
import { blockPlain, mdPlain, parseMd, type MdBlock, type MdInline } from "./md.ts";
import { renderMd } from "./mdrender.ts";

const T = (v: string): MdInline => ({ t: "text", v });
const P = (...c: MdInline[]): MdBlock => ({ t: "p", c });
const Pt = (v: string): MdBlock => P(T(v));
const H = (level: 1 | 2 | 3 | 4, ...c: MdInline[]): MdBlock => ({ t: "h", level, c });
const Code = (v: string): MdBlock => ({ t: "code", v });
const UL = (...items: MdBlock[][]): MdBlock => ({ t: "ul", items });
const OL = (...items: MdBlock[][]): MdBlock => ({ t: "ol", items });
const Q = (...c: MdBlock[]): MdBlock => ({ t: "quote", c });
const Tbl = (head: MdInline[][], rows: MdInline[][][]): MdBlock => ({ t: "table", head, rows });

test("empty and blank-only input: no blocks", () => {
  assert.deepEqual(parseMd(""), []);
  assert.deepEqual(parseMd("\n \n\t\n"), []);
});
test("paragraphs split on blank lines; a soft break stays a `\\n` node; CRLF is a line break", () => {
  assert.deepEqual(parseMd("one\ntwo\n\nthree"), [P(T("one"), T("\n"), T("two")), Pt("three")]);
  assert.deepEqual(parseMd("a\r\nb"), [P(T("a"), T("\n"), T("b"))]);
});
test("headings # to ####; 5 or more # and a # without a space are paragraphs", () => {
  assert.deepEqual(parseMd("# a\n## b\n### c\n#### d"), [H(1, T("a")), H(2, T("b")), H(3, T("c")), H(4, T("d"))]);
  assert.deepEqual(parseMd("##### e"), [Pt("##### e")]);
  assert.deepEqual(parseMd("#nospace"), [Pt("#nospace")]);
  assert.deepEqual(parseMd("# a **b**"), [H(1, T("a "), { t: "strong", c: [T("b")] })]);
  assert.deepEqual(parseMd("text\n# h"), [Pt("text"), H(1, T("h"))], "a heading interrupts a paragraph");
});
test("fenced code: ``` and ~~~, the info word is ignored, the content is literal", () => {
  assert.deepEqual(parseMd("```js\nconst a = **b**;\n```"), [Code("const a = **b**;")]);
  assert.deepEqual(parseMd("~~~\nx\n  y\n~~~"), [Code("x\n  y")]);
  assert.deepEqual(parseMd("```\n\n```"), [Code("")]);
  assert.deepEqual(parseMd("````\n```\n````"), [Code("```")], "a longer fence holds a shorter one");
  assert.deepEqual(parseMd("```\na\n~~~\nb\n```"), [Code("a\n~~~\nb")], "the other fence character does not close");
  assert.deepEqual(parseMd("before\n```\nc\n```\nafter"), [Pt("before"), Code("c"), Pt("after")]);
});
test("an unclosed fence runs to the end", () => {
  assert.deepEqual(parseMd("```\na\n\nb"), [Code("a\n\nb")]);
  assert.deepEqual(parseMd("```"), [Code("")]);
});
test("```x``` on one line is inline code, not a fence", () => {
  assert.deepEqual(parseMd("```x```"), [P({ t: "code", v: "x" })]);
});
test("unordered lists with - * +; ordered lists with 1.", () => {
  assert.deepEqual(parseMd("- a\n- b"), [UL([Pt("a")], [Pt("b")])]);
  assert.deepEqual(parseMd("* a\n* b"), [UL([Pt("a")], [Pt("b")])]);
  assert.deepEqual(parseMd("+ a\n+ b"), [UL([Pt("a")], [Pt("b")])]);
  assert.deepEqual(parseMd("1. a\n2. b"), [OL([Pt("a")], [Pt("b")])]);
  assert.deepEqual(parseMd("- a **b**"), [UL([P(T("a "), { t: "strong", c: [T("b")] })])]);
});
test("a different marker type starts a new list; a blank line between items keeps one list", () => {
  assert.deepEqual(parseMd("- a\n1. b"), [UL([Pt("a")]), OL([Pt("b")])]);
  assert.deepEqual(parseMd("- a\n\n- b"), [UL([Pt("a")], [Pt("b")])]);
  assert.deepEqual(parseMd("- a\n\npara"), [UL([Pt("a")]), Pt("para")]);
});
test("*italic* and -x and a bare - are not list items", () => {
  assert.deepEqual(parseMd("*it* x"), [P({ t: "em", c: [T("it")] }, T(" x"))]);
  assert.deepEqual(parseMd("-x"), [Pt("-x")]);
  assert.deepEqual(parseMd("\\- a"), [Pt("- a")]);
  assert.deepEqual(parseMd("text\n-\nmore"), [P(T("text"), T("\n"), T("-"), T("\n"), T("more"))], "an empty item does not interrupt a paragraph");
});
test("a list interrupts a paragraph; ordered only with 1.", () => {
  assert.deepEqual(parseMd("intro\n- a"), [Pt("intro"), UL([Pt("a")])]);
  assert.deepEqual(parseMd("intro\n1. a"), [Pt("intro"), OL([Pt("a")])]);
  assert.deepEqual(parseMd("in\n2. a"), [P(T("in"), T("\n"), T("2. a"))]);
});
test("nesting by 2+ spaces; depth 3, deeper lines are plain text", () => {
  assert.deepEqual(parseMd("- a\n  - b\n    - c\n      - d"), [
    UL([Pt("a"), UL([Pt("b"), UL([P(T("c"), T("\n"), T("- d"))])])]),
  ]);
  assert.deepEqual(parseMd("1. a\n   - b"), [OL([Pt("a"), UL([Pt("b")])])]);
});
test("a lazy continuation line joins its item; a block start ends the list", () => {
  assert.deepEqual(parseMd("- a\nb"), [UL([P(T("a"), T("\n"), T("b"))])]);
  assert.deepEqual(parseMd("- a\n---"), [UL([Pt("a")]), { t: "hr" }]);
  assert.deepEqual(parseMd("- a\n# h"), [UL([Pt("a")]), H(1, T("h"))]);
});
test("a list item holds a fenced block", () => {
  assert.deepEqual(parseMd("- a\n  ```\n  x\n  ```"), [UL([Pt("a"), Code("x")])]);
});
test("blockquote: lines with >, nested quotes, the quote holds blocks", () => {
  assert.deepEqual(parseMd("> a\n> b"), [Q(P(T("a"), T("\n"), T("b")))]);
  assert.deepEqual(parseMd("> > a"), [Q(Q(Pt("a")))]);
  assert.deepEqual(parseMd(">a"), [Q(Pt("a"))]);
  assert.deepEqual(parseMd("> - a\n> - b"), [Q(UL([Pt("a")], [Pt("b")]))]);
  assert.deepEqual(parseMd("> a\n\nb"), [Q(Pt("a")), Pt("b")]);
  assert.deepEqual(parseMd("\\> a"), [Pt("> a")]);
});
test("nesting depth is shared by lists and quotes: the 4th level is plain text", () => {
  assert.deepEqual(parseMd("> > > > a"), [Q(Q(Q(Pt("> a"))))]);
  assert.deepEqual(parseMd("> - > - a"), [Q(UL([Q(Pt("- a"))]))]);
  assert.deepEqual(parseMd("> - > > a"), [Q(UL([Q(Pt("> a"))]))]);
});
test("thematic break: --- and ***; not inside text", () => {
  assert.deepEqual(parseMd("a\n\n---\n\nb"), [Pt("a"), { t: "hr" }, Pt("b")]);
  assert.deepEqual(parseMd("***"), [{ t: "hr" }]);
  assert.deepEqual(parseMd("a\n---"), [Pt("a"), { t: "hr" }]);
  assert.deepEqual(parseMd("--"), [Pt("--")]);
  assert.deepEqual(parseMd("---x"), [Pt("---x")]);
});
test("an indented line (4+ spaces) does not start a heading, quote or fence", () => {
  assert.deepEqual(parseMd("    # h"), [Pt("# h")]);
  assert.deepEqual(parseMd("    > q"), [Pt("> q")]);
});
test("BLOCK CAP: after 1199 blocks the rest is ONE final plain paragraph (1200 blocks in all)", () => {
  const text = Array.from({ length: 1300 }, (_, i) => `p${i}`).join("\n\n");
  const blocks = parseMd(text);
  assert.equal(blocks.length, 1200);
  assert.deepEqual(blocks[0], Pt("p0"));
  assert.deepEqual(blocks[1198], Pt("p1198"));
  const last = blocks[1199] as Extract<MdBlock, { t: "p" }>;
  assert.equal(last.t, "p");
  const flat = last.c.map((n) => (n.t === "text" ? n.v : "?")).join("");
  assert.ok(flat.startsWith("p1199") && flat.endsWith("p1299"), flat.slice(0, 20));
  assert.ok(last.c.every((n) => n.t === "text"), "the rest is plain: no marks");
});
test("BLOCK CAP: marks in the rest stay literal", () => {
  const text = `${Array.from({ length: 1250 }, () => "x").join("\n\n")}\n\n**bold**`;
  const last = parseMd(text).at(-1) as Extract<MdBlock, { t: "p" }>;
  assert.ok(last.c.some((n) => n.t === "text" && n.v === "**bold**"));
});
test("BLOCK CAP: the cap counts nested blocks too (a long list cannot go past it)", () => {
  const blocks = parseMd(Array.from({ length: 3000 }, (_, i) => `- i${i}`).join("\n"));
  const count = (bs: MdBlock[]): number => bs.reduce((n, b) => n + 1 + (b.t === "ul" || b.t === "ol" ? b.items.reduce((m, it) => m + count(it), 0) : b.t === "quote" ? count(b.c) : 0), 0);
  assert.ok(count(blocks) <= 1205, String(count(blocks)));
});
test("a 4000-character single line is one paragraph", () => {
  const line = "word ".repeat(800);
  const blocks = parseMd(line);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.t, "p");
});

// ---- mdPlain: marks removed, blocks joined by ONE SPACE, runs of whitespace collapsed (one-line previews) ----
test("mdPlain: inline marks removed", () => {
  assert.equal(mdPlain("**a** _b_ `c` ~~d~~ ***e***"), "a b c d e");
});
test("mdPlain: headings, paragraphs and soft breaks join with single spaces", () => {
  assert.equal(mdPlain("# T\n\npara\nline2"), "T para line2");
});
test("mdPlain: lists, quotes, code and rules", () => {
  assert.equal(mdPlain("- a\n- b\n\n1. c"), "a b c");
  assert.equal(mdPlain("> q\n\n---\n\n```js\ncode  here\n```"), "q code here");
  assert.equal(mdPlain("- a\n  - b"), "a b");
});
test("mdPlain: links as `text (url)`, escapes resolved, whitespace collapsed, never a newline", () => {
  assert.equal(mdPlain("[t](u)"), "t (u)");
  assert.equal(mdPlain("\\*x\\*"), "*x*");
  assert.equal(mdPlain("a   \n\n  b\t c"), "a b c");
  assert.equal(mdPlain(""), "");
  assert.equal(mdPlain("---"), "");
  assert.doesNotMatch(mdPlain("a\nb\n\nc\n```\nd\ne\n```"), /\n/);
});
test("mdPlain: unclosed markers stay as written", () => {
  assert.equal(mdPlain("**a and `b"), "**a and `b");
});

// ---- MARKDOWN TABLES [lc74 fx9] ----
test("tables: a header and delimiter row followed by body rows make a table block with inline cells", () => {
  assert.deepEqual(parseMd("| a | b |\n| --- | --- |\n| 1 | 2 |"), [Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]])]);
  assert.deepEqual(parseMd("| **a** | `b` |\n|---|---|\n| *c* | ~~d~~ |"), [
    Tbl([[{ t: "strong", c: [T("a")] }], [{ t: "code", v: "b" }]], [[[{ t: "em", c: [T("c")] }], [{ t: "del", c: [T("d")] }]]]),
  ]);
});
test("tables: outer pipes are optional, alignment colons are accepted and ignored, single-column tables work", () => {
  assert.deepEqual(parseMd("a | b\n--- | ---\n1 | 2"), [Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]])]);
  assert.deepEqual(parseMd("| a | b\n:--- | ---:\n1 | 2 |"), [Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]])]);
  assert.deepEqual(parseMd("| a |\n| :-: |\n| 1 |"), [Tbl([[T("a")]], [[[T("1")]]])]);
  assert.deepEqual(parseMd("a | b\n:---: | -\n1 | 2"), [Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]])]);
});
test("tables: the delimiter row needs the same cell count, dashes in every cell, and a pipe; a bare --- stays a rule", () => {
  for (const s of ["a | b\n---\n1 | 2", "a | b\n--- | --- | ---\n1 | 2 | 3", "a | b\n:-: | --x\n1 | 2", "a | b\n: | :\n1 | 2", "| a |\n---"]) {
    assert.ok(!parseMd(s).some((b) => b.t === "table"), JSON.stringify(s));
  }
  assert.deepEqual(parseMd("| a |\n---"), [Pt("| a |"), { t: "hr" }]);
});
test("tables: body rows continue on lines with a pipe and stop at a blank line or a line without one; missing cells stay absent, extra cells join the last cell", () => {
  assert.deepEqual(parseMd("| a | b |\n| --- | --- |\n| 1 |\n| 2 | 3 | 4 |\n\n| x | y |"), [
    Tbl([[T("a")], [T("b")]], [[[T("1")]], [[T("2")], [T("3 | 4")]]]),
    Pt("| x | y |"),
  ]);
  assert.deepEqual(parseMd("| a | b |\n|---|---|\n| 1 | 2 | **3** |"), [
    Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2 | "), { t: "strong", c: [T("3")] }]]]),
  ]);
  assert.deepEqual(parseMd("| a | b |\n|---|---|\n| 1 | 2 |\nplain\nmore"), [
    Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]]),
    P(T("plain"), T("\n"), T("more")),
  ]);
});
test("tables: a table ends at another block start (list item, heading, quote) even when that line has a pipe", () => {
  assert.deepEqual(parseMd("| a | b |\n|---|---|\n| 1 | 2 |\n- item | x\n# head | y\n> quote | z"), [
    Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]]),
    UL([Pt("item | x")]),
    H(1, T("head | y")),
    Q(Pt("quote | z")),
  ]);
});
test("tables: a row has only the cells it has; 1000 '|' rows under a 12-column header make at most 200 rows of at most 1 cell", () => {
  const cols = (w: string): string => Array.from({ length: 12 }, (_, i) => `${w}${i}`).join(" | ");
  const delim = `| ${Array.from({ length: 12 }, () => "---").join(" | ")} |`;
  const blocks = parseMd(`| ${cols("c")} |\n${delim}\n${"|\n".repeat(1000)}`);
  assert.equal(blocks[0]!.t, "table");
  const table = blocks[0] as Extract<MdBlock, { t: "table" }>;
  assert.equal(table.head.length, 12);
  assert.equal(table.rows.length, 200);
  assert.ok(table.rows.every((r) => r.length <= 1));
  assert.equal(table.rows[0]!.length, 1);
});
test("tables: a backslash-escaped pipe is literal in header and body cells", () => {
  assert.deepEqual(parseMd("| a \\| b | c |\n|---|---|\n| x \\| y | z |"), [
    Tbl([[T("a | b")], [T("c")]], [[[T("x | y")], [T("z")]]]),
  ]);
  assert.deepEqual(parseMd("| **a \\| b** |\n|---|\n| c |"), [
    Tbl([[{ t: "strong", c: [T("a | b")] }]], [[[T("c")]]]),
  ]);
});
test("tables: a table interrupts a paragraph without a blank line", () => {
  assert.deepEqual(parseMd("intro\n| a | b |\n|---|---|\n| 1 | 2 |"), [
    Pt("intro"),
    Tbl([[T("a")], [T("b")]], [[[T("1")], [T("2")]]]),
  ]);
  assert.deepEqual(parseMd("one\ntwo\n| a |\n|---|\n| 1 |"), [
    P(T("one"), T("\n"), T("two")),
    Tbl([[T("a")]], [[[T("1")]]]),
  ]);
});
test("tables: at most 12 columns; 13 columns stay text", () => {
  const cols = (n: number, w: string): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" | ");
  const delim = (n: number): string => `| ${Array.from({ length: n }, () => "---").join(" | ")} |`;
  const ok = parseMd(`| ${cols(12, "c")} |\n${delim(12)}\n| ${cols(12, "v")} |`);
  assert.equal(ok.length, 1);
  const table = ok[0] as Extract<MdBlock, { t: "table" }>;
  assert.equal(table.t, "table");
  assert.equal(table.head.length, 12);
  assert.equal(table.rows.length, 1);
  const many = parseMd(`| ${cols(13, "c")} |\n${delim(13)}\n| ${cols(13, "v")} |`);
  assert.ok(many.every((b) => b.t === "p"));
  assert.match(mdPlain(`| ${cols(13, "c")} |\n${delim(13)}\n| ${cols(13, "v")} |`), /c12/);
});
test("tables: at most 200 body rows; the rest stays text", () => {
  const rows = Array.from({ length: 201 }, (_, i) => `| r${i} |`);
  const blocks = parseMd(["| a |", "|---|", ...rows].join("\n"));
  assert.equal(blocks[0]!.t, "table");
  const table = blocks[0] as Extract<MdBlock, { t: "table" }>;
  assert.equal(table.rows.length, 200);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1]!.t, "p");
  assert.equal(blockPlain(blocks[1]!), "| r200 |");
});
test("tables: a table inside a code fence stays code", () => {
  assert.deepEqual(parseMd("```\n| a | b |\n|---|---|\n| 1 | 2 |\n```"), [Code("| a | b |\n|---|---|\n| 1 | 2 |")]);
});
test("tables: blockPlain and mdPlain join the cells with spaces", () => {
  const text = "| a | b |\n|---|---|\n| **c** | `d` |";
  const table = parseMd(text)[0]!;
  assert.equal(blockPlain(table), "a b c d");
  assert.equal(mdPlain(text), "a b c d");
});

// ---- table renderer and CSS ----
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function ser(c: ComponentChild): string {
  if (c === null || c === undefined || typeof c === "boolean") return "";
  if (Array.isArray(c)) return c.map(ser).join("");
  if (typeof c === "string" || typeof c === "number") return esc(String(c));
  const v = c as VNode<Record<string, unknown>>;
  const { children, key: _k, ...rest } = v.props as Record<string, unknown>;
  const attrs = Object.entries(rest).map(([k, val]) => ` ${k}="${String(val)}"`).join("");
  return `<${String(v.type)}${attrs}>${ser(children as ComponentChild)}</${String(v.type)}>`;
}
function walk(c: ComponentChild, check: (type: string, props: Record<string, unknown>) => void): void {
  if (Array.isArray(c)) { c.forEach((x) => walk(x, check)); return; }
  if (c === null || c === undefined || typeof c === "boolean" || typeof c === "string" || typeof c === "number") return;
  const v = c as VNode<Record<string, unknown>>;
  const { children, key: _k, ...rest } = v.props as Record<string, unknown>;
  check(String(v.type), rest);
  walk(children as ComponentChild, check);
}
test("tables render as a scroll box with table, thead/tbody and inline-only cells; HTML stays text", () => {
  const out = renderMd("| a | **b** |\n|---|---|\n| `x` | <script> |");
  assert.equal(out.length, 1);
  const seen: Array<[string, Record<string, unknown>]> = [];
  walk(out as ComponentChild, (type, props) => seen.push([type, props]));
  assert.deepEqual(seen[0], ["div", { class: "md-tablebox", tabIndex: 0 }]);
  assert.deepEqual(seen.find(([t]) => t === "table"), ["table", { class: "md-table" }]);
  for (const tag of ["thead", "tbody", "tr"]) assert.ok(seen.some(([t]) => t === tag), tag);
  const cells = seen.filter(([t]) => t === "th" || t === "td");
  assert.equal(cells.length, 4);
  for (const [, props] of cells) assert.deepEqual(props, { dir: "auto" });
  const allowed = new Set(["div", "table", "thead", "tbody", "tr", "th", "td", "strong", "em", "del", "code", "br"]);
  for (const [type, props] of seen) {
    assert.ok(allowed.has(type), type);
    for (const k of Object.keys(props)) assert.ok(k === "class" || k === "tabIndex" || k === "dir", `${type}.${k}`);
  }
  assert.equal(
    ser(out as ComponentChild),
    '<div class="md-tablebox" tabIndex="0"><table class="md-table"><thead><tr><th dir="auto">a</th><th dir="auto"><strong>b</strong></th></tr></thead><tbody><tr><td dir="auto"><code class="md-code">x</code></td><td dir="auto">&lt;script&gt;</td></tr></tbody></table></div>',
  );
});
test("markdown.css: the table box scrolls sideways, never vertically, with tokens and rem sizes", () => {
  const css = stripComments(readFileSync(new URL("./markdown.css", import.meta.url), "utf8"));
  assert.deepEqual(colorLiterals(css), []);
  assert.doesNotMatch(css, /font-size:\s*[\d.]+px/);
  const rule = (sel: string): string => css.split("}").filter((r) => (r.split("{")[0] ?? "").split(",").some((s) => s.trim() === sel)).join("}");
  const box = rule(".md-tablebox");
  assert.match(box, /overflow-x:\s*auto/);
  assert.match(box, /overflow-y:\s*hidden/);
  assert.match(box, /max-width:\s*100%/);
  assert.match(box, /min-width:\s*0/);
  assert.match(box, /var\(--line\)/);
  assert.match(box, /var\(--surface-2\)/);
  assert.match(rule(".md-table"), /font-size:\s*[\d.]+rem/);
  assert.match(rule(".md-table td"), /max-width:\s*20rem/);
});
test("tables render a row with as many td as cells it has, never padded", () => {
  const out = ser(renderMd("| a | b |\n|---|---|\n| 1 |") as ComponentChild);
  assert.equal((out.match(/<td /g) ?? []).length, 1);
});
