// [lc65 M1] The inline half of the markdown parser: marks, escapes, unclosed markers, links [lc76 1e], the depth cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInline, type MdInline } from "./mdinline.ts";

const T = (v: string): MdInline => ({ t: "text", v });
const S = (...c: MdInline[]): MdInline => ({ t: "strong", c });
const E = (...c: MdInline[]): MdInline => ({ t: "em", c });
const D = (...c: MdInline[]): MdInline => ({ t: "del", c });
const C = (v: string): MdInline => ({ t: "code", v });
const L = (href: string): MdInline => ({ t: "link", href });
const p = (s: string): MdInline[] => parseInline(s);

test("plain text is one text node; the empty string is no node", () => {
  assert.deepEqual(p("plain words"), [T("plain words")]);
  assert.deepEqual(p(""), []);
});
test("bold with ** and __", () => {
  assert.deepEqual(p("a **b** c"), [T("a "), S(T("b")), T(" c")]);
  assert.deepEqual(p("a __b__ c"), [T("a "), S(T("b")), T(" c")]);
});
test("italic with * and _", () => {
  assert.deepEqual(p("a *b* c"), [T("a "), E(T("b")), T(" c")]);
  assert.deepEqual(p("a _b_ c"), [T("a "), E(T("b")), T(" c")]);
  assert.deepEqual(p("(_x_)"), [T("("), E(T("x")), T(")")]);
});
test("strike with ~~; a single ~ is text", () => {
  assert.deepEqual(p("a ~~b~~ c"), [T("a "), D(T("b")), T(" c")]);
  assert.deepEqual(p("~x~ and ~y~"), [T("~x~ and ~y~")]);
});
test("inline code: single and double backticks, one surrounding space dropped", () => {
  assert.deepEqual(p("a `b` c"), [T("a "), C("b"), T(" c")]);
  assert.deepEqual(p("``a`b``"), [C("a`b")]);
  assert.deepEqual(p("`` ` ``"), [C("`")]);
  assert.deepEqual(p("` a `"), [C("a")]);
  assert.deepEqual(p("`**x**`"), [C("**x**")], "marks inside code stay literal");
});
test("***x*** is bold italic", () => {
  assert.deepEqual(p("***x***"), [S(E(T("x")))]);
});
test("SNAKE_CASE: an underscore inside a word is not emphasis", () => {
  assert.deepEqual(p("snake_case_name"), [T("snake_case_name")]);
  assert.deepEqual(p("call my_func_name() and other_var_"), [T("call my_func_name() and other_var_")]);
  assert.deepEqual(p("see https://a.example/x_y_z now"), [T("see "), L("https://a.example/x_y_z"), T(" now")]);
  assert.deepEqual(p("__init__ here"), [S(T("init")), T(" here")]);
});
test("a star with spaces around it is not emphasis", () => {
  assert.deepEqual(p("2 * 3 * 4"), [T("2 * 3 * 4")]);
  assert.deepEqual(p("** a **"), [T("** a **")]);
});
test("nesting: bold around italic works; the 3rd level is text (inline depth cap 2)", () => {
  assert.deepEqual(p("**a *b* c**"), [S(T("a "), E(T("b")), T(" c"))]);
  assert.deepEqual(p("**a *b ~~c~~ d* e**"), [S(T("a "), E(T("b ~~c~~ d")), T(" e"))]);
});
test("an unclosed marker is literal text", () => {
  for (const s of ["**a", "*a", "_a", "__a", "~~a", "`a", "``a`", "a **b", "[a](b", "[a", "***a**"]) assert.deepEqual(p(s), [T(s)], s);
});
test("a marker run that is too long is literal", () => {
  assert.deepEqual(p("**** a ****"), [T("**** a ****")]);
  assert.deepEqual(p("*".repeat(50)), [T("*".repeat(50))]);
});
test("escapes: a backslash makes a marker literal; other backslashes stay", () => {
  assert.deepEqual(p("\\*a\\*"), [T("*a*")]);
  assert.deepEqual(p("\\**a*"), [T("*"), E(T("a"))]);
  assert.deepEqual(p("\\\\"), [T("\\")]);
  assert.deepEqual(p("C:\\Users\\me"), [T("C:\\Users\\me")]);
  assert.deepEqual(p("a\\`b\\`"), [T("a`b`")]);
  assert.deepEqual(p("\\_x\\_"), [T("_x_")]);
  assert.deepEqual(p("\\[a](b)"), [T("[a](b)")]);
  assert.deepEqual(p("end\\"), [T("end\\")]);
});
test("a link is `label (url)`, only the url part is the link node; refused and invalid links stay text", () => {
  assert.deepEqual(p("see [docs](https://x.example/a) ok"), [T("see docs ("), L("https://x.example/a"), T(") ok")]);
  assert.deepEqual(p("https://x.example/a?b=1"), [L("https://x.example/a?b=1")]);
  assert.deepEqual(p("[**t**](u)"), [S(T("t")), T(" (u)")]);
  assert.deepEqual(p("[**t**](https://x.example/a)"), [S(T("t")), T(" ("), L("https://x.example/a"), T(")")]);
  assert.deepEqual(p("[](u) [t]() [t] (u)"), [T("[](u) [t]() [t] (u)")]);
  assert.deepEqual(p("[a [b](u)"), [T("[a b (u)")], "the inner bracket pair is the link");
  assert.deepEqual(p("![alt](u)"), [T("!alt (u)")]);
  assert.deepEqual(p("[x](javascript:alert(1))"), [T("x (javascript:alert(1))")]);
});
test("a soft line break is its own text node `\\n`, also inside a mark", () => {
  assert.deepEqual(p("a\nb"), [T("a"), T("\n"), T("b")]);
  assert.deepEqual(p("**a\nb**"), [S(T("a"), T("\n"), T("b"))]);
});
test("HTML-looking text stays text", () => {
  assert.deepEqual(p("<script>alert(1)</script>"), [T("<script>alert(1)</script>")]);
  assert.deepEqual(p("<img src=x onerror=1>"), [T("<img src=x onerror=1>")]);
  assert.deepEqual(p("**<b>x</b>**"), [S(T("<b>x</b>"))]);
});
test("inside a code span a backslash is literal", () => {
  assert.deepEqual(p("`a\\*b`"), [C("a\\*b")]);
});
