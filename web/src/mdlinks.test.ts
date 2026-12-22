// [lc76 1e] Clickable http(s) links in markdown: rules 1-10 of lc76-secrules Q1. No DOM: walk the VNode tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ComponentChild, VNode } from "preact";
import { colorLiterals, stripComments } from "./colortest.ts";
import { clipEnd } from "./md.ts";
import { mdPlain, parseMd } from "./md.ts";
import { parseInline, type MdInline } from "./mdinline.ts";
import { renderMd } from "./mdrender.ts";
import { safeLinkHref } from "./safelink.ts";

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
function textOf(c: unknown): string {
  if (c === null || c === undefined || typeof c === "boolean") return "";
  if (Array.isArray(c)) return c.map(textOf).join("");
  if (typeof c === "string" || typeof c === "number") return String(c);
  return textOf((c as VNode).props.children);
}
interface Anchor { href: unknown; text: string; props: Record<string, unknown> }
function anchorsOf(c: unknown, out: Anchor[] = []): Anchor[] {
  if (Array.isArray(c)) { c.forEach((x) => anchorsOf(x, out)); return out; }
  if (c === null || c === undefined || typeof c === "boolean" || typeof c === "string" || typeof c === "number") return out;
  const v = c as VNode<Record<string, unknown>>;
  const { children, key: _k, ...rest } = v.props as Record<string, unknown>;
  if (v.type === "a") out.push({ href: rest.href, text: textOf(children), props: rest });
  anchorsOf(children, out);
  return out;
}
const anchors = (text: string): Anchor[] => anchorsOf(renderMd(text));
const html = (text: string, truncated?: boolean): string => ser(renderMd(text, undefined, truncated ? { truncated: true } : undefined));

test("Q1 text, no <a>: every refused scheme/shape/hostile character stays plain text", () => {
  for (const u of [
    "javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "vbscript:x", "blob:https://a/b", "//host", "/path", "#/s/x",
    "https:evil.example", "https://a\\@b", "https://github.com@evil.example", "user:pw@evil.example",
    "[x](https://a \"t\")", "[x](https://a.example/\tx)", "[x](https://a.example/\nx)", "[x](https://a.example/\u202ex)",
    "[x](https://a.example/\u200bx)", "[x](https://a.example/\u2066x)", "[x](https://a.example/" + "a".repeat(2040) + ")",
  ]) {
    const body = u.startsWith("[x]") ? u : `[x](${u})`;
    const out = renderMd(body);
    assert.deepEqual(anchorsOf(out), [], body);
    assert.doesNotMatch(ser(out), /<a[ >]/, body);
  }
  for (const bad of ["\u202e", "\u200b", "\u2066"]) assert.equal(anchorsOf(renderMd(`https://a.example/x${bad}y`)).length, 0, `bare U+${bad.charCodeAt(0).toString(16)}`);
  assert.equal(anchorsOf(renderMd("`https://a.example/x`")).length, 0, "code span");
  assert.equal(anchorsOf(renderMd("```\nhttps://a.example/x\n```")).length, 0, "fence");
  assert.equal(anchorsOf(renderMd("[x](https://a.example/" + "a".repeat(2049) + ")")).length, 0, "2049+ chars");
});

test("Q1 explicit link: `label (url)`, only the normalized url part is the <a>; label cannot fake a host", () => {
  const a = anchors("[docs (github.com)](https://evil.example/x)");
  assert.equal(a.length, 1);
  assert.equal(a[0]!.href, "https://evil.example/x");
  assert.equal(a[0]!.text, a[0]!.href);
  assert.equal(html("[docs (github.com)](https://evil.example/x)"), '<p class="md-p" dir="auto">docs (github.com) (<a href="https://evil.example/x" target="_blank" rel="noopener noreferrer" dir="ltr">https://evil.example/x</a>)</p>');
  assert.deepEqual(parseInline("[**t**](https://x.example/a)"), [{ t: "strong", c: [{ t: "text", v: "t" }] }, { t: "text", v: " (" }, { t: "link", href: "https://x.example/a" }, { t: "text", v: ")" }]);
  const bold = anchors("[**t**](https://x.example/a)");
  assert.deepEqual([bold.length, bold[0]!.href, bold[0]!.text], [1, "https://x.example/a", "https://x.example/a"]);
});

test("Q1 attributes are exactly href, target=_blank, rel=noopener noreferrer, dir=ltr; no handler/title/aria", () => {
  const out = renderMd("https://a.example/x");
  const a = anchorsOf(out)[0]!;
  assert.deepEqual(a.props, { href: "https://a.example/x", target: "_blank", rel: "noopener noreferrer", dir: "ltr" });
  assert.doesNotMatch(ser(out), /onclick|onClick|window\.open|title=|aria-label=/i);
  assert.equal(html("https://a.example/x"), '<p class="md-p" dir="auto"><a href="https://a.example/x" target="_blank" rel="noopener noreferrer" dir="ltr">https://a.example/x</a></p>');
});

test("Q1 Cyrillic host: explicit link shows and links the punycode href; bare does not link a shortened host", () => {
  const cyr = "https://ex\u0430mple.com/x";
  assert.equal(safeLinkHref(cyr), "https://xn--exmple-4nf.com/x");
  const a = anchors(`[site](${cyr})`);
  assert.deepEqual([a.length, a[0]!.href, a[0]!.text], [1, "https://xn--exmple-4nf.com/x", "https://xn--exmple-4nf.com/x"]);
  assert.equal(html(`[site](${cyr})`).startsWith('<p class="md-p" dir="auto">site (<a href="https://xn--exmple-4nf.com/x"'), true);
  const bare = renderMd("see https://ex\u0430mple.com here");
  assert.equal(anchorsOf(bare).length, 0);
  assert.match(textOf(bare), /https:\/\/ex\u0430mple\.com here/);
  assert.doesNotMatch(ser(bare), /href="https:\/\/ex\/?"/);
});

test("Q1 long host is fully visible; bold/underscore, parentheses and trailing punctuation get the right href", () => {
  const long = "https://github.com.evil.example/" + "a".repeat(400);
  const la = anchors(long);
  assert.deepEqual([la.length, la[0]!.href, la[0]!.text], [1, long, long]);
  const cases: Array<[string, string]> = [
    ["**https://a.example/x_y_z**", "https://a.example/x_y_z"],
    ["(https://a.example/b)", "https://a.example/b"],
    ["https://a.example/b.", "https://a.example/b"],
    ["see https://a.example/x_y_z now", "https://a.example/x_y_z"],
    ["(https://a.example/x_y_z)", "https://a.example/x_y_z"],
  ];
  for (const [text, href] of cases) {
    const a = anchors(text);
    assert.equal(a.length, 1, text);
    assert.equal(a[0]!.href, href, text);
    assert.equal(a[0]!.text, href, text);
  }
  assert.match(ser(renderMd("(https://a.example/b)")), /^<p class="md-p" dir="auto">\(<a [^>]*>https:\/\/a\.example\/b<\/a>\)<\/p>$/);
  assert.match(ser(renderMd("https://a.example/b.")), /<\/a>\.<\/p>$/);
});

test("Q1 cut text: bare URL followed by … or ending the whole text with nothing after the host stays text", () => {
  for (const s of ["https://example.com\u2026", "https://example.com/path\u2026", "see https://example.com\u2026", clipEnd("https://example.com/path")]) {
    assert.equal(anchorsOf(renderMd(s)).length, 0, s);
  }
  for (const s of ["https://example.com", "https://Example.com", "see https://example.com"]) {
    const out = renderMd(s);
    assert.equal(anchorsOf(out).length, 0, s);
    assert.equal(textOf(out), s, s);
  }
  // Path or explicit link at the end is complete where the host is; explicit link still links.
  assert.equal(anchors("https://example.com/").length, 1);
  assert.equal(anchors("[site](https://example.com)").length, 1);
  // The truncated flag passed by MessagesView/ConversationView refuses a trailing bare URL even with a path.
  assert.equal(anchorsOf(renderMd("see https://example.com/path", undefined, { truncated: true })).length, 0);
  assert.equal(anchorsOf(renderMd("see https://example.com/path", undefined, { truncated: false })).length, 1);
  assert.doesNotMatch(JSON.stringify(parseMd("see https://example.com/path", { truncated: true })), /"t":"link"/);
  assert.equal(anchors("https://example.com/path see").length, 1);
});

test("Q1 no links in code, fence, or inside a label; code spans stay literal", () => {
  assert.equal(anchors("`https://a.example/x`").length, 0);
  assert.equal(anchors("```\nhttps://a.example/x\n```").length, 0);
  const a = anchors("[https://a.example](https://b.example/x)");
  assert.equal(a.length, 1);
  assert.deepEqual([a[0]!.href, a[0]!.text], ["https://b.example/x", "https://b.example/x"]);
  assert.match(ser(renderMd("[https://a.example](https://b.example/x)")), /^<p class="md-p" dir="auto">https:\/\/a\.example \(<a [^>]*>https:\/\/b\.example\/x<\/a>\)<\/p>$/);
  const nested = anchors("[**https://a.example**](https://b.example/x)");
  assert.deepEqual([nested.length, nested[0]!.href], [1, "https://b.example/x"]);
});

test("Q1 same origin stays text; a U+202E before a link does not reorder the anchor", () => {
  const g = globalThis as unknown as { location?: unknown };
  const old = Object.getOwnPropertyDescriptor(g, "location");
  Object.defineProperty(g, "location", { value: { origin: "https://app.example" }, configurable: true, writable: true });
  try {
    for (const s of ["[x](https://app.example/x)", "see https://app.example/x now", "https://app.example/x"]) assert.equal(anchorsOf(renderMd(s)).length, 0, s);
    assert.equal(html("[x](https://app.example/x)"), '<p class="md-p" dir="auto">x (https://app.example/x)</p>');
    assert.equal(anchors("[x](https://other.example/x)").length, 1);
  } finally {
    if (old === undefined) delete g.location;
    else Object.defineProperty(g, "location", old);
  }
  const rtl = renderMd("\u202ehttps://a.example/x");
  const a = anchorsOf(rtl)[0]!;
  assert.equal(a.href, "https://a.example/x");
  assert.equal(a.props.dir, "ltr");
  assert.equal(textOf(rtl), `\u202ehttps://a.example/x`);
});

test("P1 P2 links: links:false and tables never emit an anchor; truncated refuses an untrimmed URL at the end", () => {
  const url = "see https://a.example/x now";
  assert.equal(anchorsOf(renderMd(url, undefined, { links: false })).length, 0);
  assert.equal(anchorsOf(renderMd(url, undefined, { links: true })).length, 1);
  assert.doesNotMatch(JSON.stringify(parseMd(url, { links: false })), /"t":"link"/);
  const table = "| h |\n|---|\n| https://a.example/x |";
  const table2 = "| https://a.example/x | [b](https://b.example/y) |\n|---|---|\n| https://c.example/z | [d](https://d.example/w) |";
  for (const t of [table, table2]) {
    assert.doesNotMatch(JSON.stringify(parseMd(t)), /"t":"link"/, t);
    assert.equal(anchorsOf(renderMd(t)).length, 0, t);
  }
  assert.equal(anchorsOf(renderMd("see https://example.co.", undefined, { truncated: true })).length, 0);
  assert.equal(anchorsOf(renderMd("see https://example.co.", undefined, { truncated: false })).length, 1);
  assert.equal(anchorsOf(renderMd("see https://example.co. more", undefined, { truncated: true })).length, 1);
  assert.equal(anchorsOf(renderMd("see https://example.com", undefined, { truncated: false })).length, 0);
});

test("mdPlain keeps links as text and never throws; markdown.css isolates every anchor", () => {
  assert.equal(mdPlain("see [docs](https://a.example/x) fine"), "see docs (https://a.example/x) fine");
  assert.equal(mdPlain("see https://a.example/x fine"), "see https://a.example/x fine");
  assert.equal(mdPlain("[t](https://a.example)"), "t (https://a.example/)");
  assert.doesNotThrow(() => mdPlain("[**t**](https://a.example/x) https://b.example/y"));
  const css = stripComments(readFileSync(new URL("./markdown.css", import.meta.url), "utf8"));
  assert.deepEqual(colorLiterals(css), []);
  const rules = css.split("}").filter((r) => (r.split("{")[0] ?? "").split(",").some((s) => s.trim() === ".md a")).join("}");
  assert.match(rules, /unicode-bidi:\s*isolate/);
});

test("link node has its own inlinePlain/plain path; AST shape", () => {
  const nodes: MdInline[] = parseInline("see https://a.example/x now");
  assert.deepEqual(nodes, [{ t: "text", v: "see " }, { t: "link", href: "https://a.example/x" }, { t: "text", v: " now" }]);
  assert.equal(mdPlain("https://a.example/x"), "https://a.example/x");
});
