// [lc65 M2] The markdown renderer: the VNode tree `renderMd` builds (no DOM in the repo's tests, so the tree is walked directly) and the source pins of Markdown.tsx / markdown.css.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ComponentChild, VNode } from "preact";
import { colorLiterals, stripComments } from "./colortest.ts";
import { renderMd } from "./mdrender.ts";

const ALLOWED = new Set(["p", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "blockquote", "hr", "br", "a"]);
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const types = new Set<string>();
const badProps: string[] = [];
function ser(c: ComponentChild): string {
  if (c === null || c === undefined || typeof c === "boolean") return "";
  if (Array.isArray(c)) return c.map(ser).join("");
  if (typeof c === "string" || typeof c === "number") return esc(String(c));
  const v = c as VNode<Record<string, unknown>>;
  const type = v.type as string;
  types.add(type);
  const { children, key: _k, ...rest } = v.props as Record<string, unknown>;
  for (const k of Object.keys(rest)) if (k !== "class" && k !== "tabIndex" && k !== "dir" && k !== "href" && k !== "target" && k !== "rel") badProps.push(`${type}.${k}`);
  const cls = typeof rest.class === "string" ? ` class="${rest.class}"` : "";
  return type === "br" || type === "hr" ? `<${type}${cls}>` : `<${type}${cls}>${ser(children as ComponentChild)}</${type}>`;
}
const html = (text: string): string => ser(renderMd(text));

test("a paragraph, a soft break (<br>) and the inline marks", () => {
  assert.equal(html("a\nb"), '<p class="md-p">a<br>b</p>');
  assert.equal(html("x **b** _i_ ~~d~~ `c`"), '<p class="md-p">x <strong>b</strong> <em>i</em> <del>d</del> <code class="md-code">c</code></p>');
});
test("headings are bold paragraphs with a level class, never h1..h4", () => {
  assert.equal(html("# a\n#### d"), '<p class="md-h md-h1">a</p><p class="md-h md-h4">d</p>');
  assert.ok(![...types].some((t) => /^h\d$/.test(t)));
});
test("fenced code is a pre with a code child; the content is literal text", () => {
  assert.equal(html("```js\nconst a = **b**;\n```"), '<pre class="md-pre"><code>const a = **b**;</code></pre>');
});
test("a code block is keyboard-focusable (tabIndex 0) so a long line can be scrolled without a mouse", () => {
  const pre = (renderMd("```\nx\n```") as VNode<{ tabIndex?: number }>[])[0]!;
  assert.equal(pre.type, "pre");
  assert.equal(pre.props.tabIndex, 0);
});
test("lists: ul and ol with li holding blocks; three levels", () => {
  assert.equal(html("- a\n- b"), '<ul class="md-ul"><li><p class="md-p">a</p></li><li><p class="md-p">b</p></li></ul>');
  assert.equal(html("1. a"), '<ol class="md-ol"><li><p class="md-p">a</p></li></ol>');
  const deep = html("- a\n  - b\n    - c");
  assert.equal((deep.match(/<ul /g) ?? []).length, 3);
});
test("a quote, a list inside a quote, a rule", () => {
  assert.equal(html("> q"), '<blockquote class="md-quote"><p class="md-p">q</p></blockquote>');
  assert.equal(html("> - a"), '<blockquote class="md-quote"><ul class="md-ul"><li><p class="md-p">a</p></li></ul></blockquote>');
  assert.equal(html("---"), '<hr class="md-hr">');
});
test("HOSTILE: script and img text become TEXT; no element but the allowed ones, no handler or html prop", () => {
  types.clear(); badProps.length = 0;
  const out = [html("<script>alert(1)</script>"), html("<img src=x onerror=1>"), html("**<b>x</b>**"), html("[a](javascript:alert(1))"), html("```\n<script>x</script>\n```"), html("# <iframe src=x>")].join("|");
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(out, /&lt;img src=x onerror=1&gt;/);
  assert.doesNotMatch(out, /<(script|img|b|iframe|a)[ >]/);
  for (const t of types) assert.ok(ALLOWED.has(t), `element ${t}`);
  assert.deepEqual(badProps, []);
});
test("empty text renders nothing; 10 000 `*` renders in bounded time", () => {
  assert.deepEqual(renderMd(""), []);
  const t0 = performance.now();
  const out = html(`a${"*".repeat(10_000)}`);
  assert.ok(performance.now() - t0 < 200);
  assert.equal(out, `<p class="md-p">a${"*".repeat(10_000)}</p>`);
  assert.equal(html("*".repeat(10_000)), '<hr class="md-hr">', "a line of stars alone is a rule");
});
test("keys are indexes: every vnode of a list has a distinct key", () => {
  const v = renderMd("a\n\nb\n\nc") as VNode[];
  assert.deepEqual(v.map((x) => x.key), [0, 1, 2]);
});

// ---- source pins ----
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = stripComments(read("markdown.css"));
const sources = read("Markdown.tsx") + read("mdrender.ts");

test("Markdown.tsx / mdrender.ts: no innerHTML, dangerouslySetInnerHTML or style attribute; dir=auto wrapper; useMemo on the text; the stylesheet is imported", () => {
  assert.doesNotMatch(sources, /innerHTML|dangerouslySetInnerHTML|\sstyle=/);
  assert.match(read("Markdown.tsx"), /dir="auto"/);
  assert.match(read("Markdown.tsx"), /useMemo\(\(\) => renderMd\(text, withCopy \? copyButton : undefined, \{ links, truncated \}\), \[text, withCopy, truncated, links\]\)/);
  assert.match(read("Markdown.tsx"), /links = true/);
  assert.match(read("Markdown.tsx"), /import "\.\/markdown\.css";/);
  assert.match(read("Markdown.tsx"), /class=\{cls === undefined \? "md" : `md \$\{cls\}`\}/);
});
test("every md-* class the renderer uses has a rule in markdown.css, and the stylesheet has no rule for a class nobody uses", () => {
  const used = new Set([...sources.matchAll(/\bmd(?:-[a-z0-9]+)+\b/g)].map((m) => m[0]));
  for (const c of ["md-p", "md-h", "md-h1", "md-h2", "md-h3", "md-h4", "md-pre", "md-ul", "md-ol", "md-quote", "md-hr", "md-code"]) assert.ok(used.has(c), `${c} is used`);
  for (const c of used) assert.match(css, new RegExp(`\\.${c}(?![\\w-])`), `${c} has a rule`);
  const ruled = new Set([...css.matchAll(/\.(md-[a-z0-9-]+)/g)].map((m) => m[1]!));
  for (const c of ruled) assert.ok(used.has(c), `${c} is used`);
});
test("markdown.css: tokens only (no colour literal), rem type, no !important, no style hacks; the box rules", () => {
  assert.deepEqual(colorLiterals(css), []);
  assert.doesNotMatch(css, /!important|@import|url\(/);
  assert.doesNotMatch(css, /font-size:\s*[\d.]+px/);
  const rule = (sel: string): string => css.split("}").filter((r) => (r.split("{")[0] ?? "").split(",").some((s) => s.trim() === sel)).join("}");
  assert.match(rule(".md"), /overflow-wrap:\s*anywhere/);
  assert.match(rule(".md"), /min-width:\s*0/);
  assert.match(rule(".md"), /unicode-bidi:\s*isolate/);
  assert.match(rule(".md-pre"), /overflow:\s*auto/);
  assert.match(rule(".md-pre"), /max-width:\s*100%/);
  assert.match(rule(".md-pre"), /unicode-bidi:\s*isolate/);
  assert.match(rule(".md-p"), /white-space:\s*normal/);
  assert.match(rule(".md > :first-child"), /margin-top:\s*0/);
  assert.match(rule(".md > :last-child"), /margin-bottom:\s*0/);
  for (const h of ["md-h1", "md-h2", "md-h3", "md-h4"]) assert.match(rule(`.${h}`), /font-size:\s*[\d.]+rem/);
  const biggest = Math.max(...[...css.matchAll(/\.md-h\d\s*{[^}]*font-size:\s*([\d.]+)rem/g)].map((m) => Number(m[1])));
  assert.ok(biggest <= 1.15, `heading sizes stay at or below 1.15rem (${biggest})`);
});
test("markdown.css only uses tokens that exist in the palettes (var(--x) names are defined in base.css)", () => {
  const base = read("base.css");
  for (const m of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(new RegExp(`${m[1]}:`).test(base), `${m[1]} is defined in base.css`);
});
