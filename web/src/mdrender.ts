// [lc65 M2; lc76 1e] The markdown AST as Preact elements. Elements only: text goes in as strings (text nodes), never as HTML; the tree has no handler, no style.
// A link node renders as a native anchor whose href and visible text are the same safeLinkHref() result; no title, aria-label or click handler.
// Kept out of the component file so a test can walk the tree without a DOM. `Markdown.tsx` is the component around it.
import { h, type ComponentChild } from "preact";
import { parseMd, type MdBlock, type MdInline, type MdOpts } from "./md.ts";

const HEADING = ["", "md-h md-h1", "md-h md-h2", "md-h md-h3", "md-h md-h4"] as const;

function inlines(nodes: readonly MdInline[]): ComponentChild[] {
  return nodes.map((n, i): ComponentChild => {
    switch (n.t) {
      case "text": return n.v === "\n" ? h("br", { key: i }) : n.v; // a soft line break is the only text node that is a newline
      case "code": return h("code", { key: i, class: "md-code" }, n.v);
      case "link": return h("a", { key: i, href: n.href, target: "_blank", rel: "noopener noreferrer", dir: "ltr" }, n.href);
      default: return h(n.t, { key: i }, inlines(n.c)); // strong | em | del
    }
  });
}

function blocks(list: readonly MdBlock[], onCode?: (code: string) => ComponentChild): ComponentChild[] {
  return list.map((b, key): ComponentChild => {
    switch (b.t) {
      case "p": return h("p", { key, class: "md-p", dir: "auto" }, inlines(b.c));
      case "h": return h("p", { key, class: HEADING[b.level], dir: "auto" }, inlines(b.c));
      case "code": {
        const pre = h("pre", { key, class: "md-pre", tabIndex: 0 }, h("code", null, b.v)); // focusable: a keyboard user can scroll a long line
        return onCode === undefined ? pre : h("div", { key, class: "md-codebox" }, onCode(b.v), pre);
      }
      case "ul": return h("ul", { key, class: "md-ul" }, b.items.map((it, i) => h("li", { key: i }, blocks(it, onCode))));
      case "ol": return h("ol", { key, class: "md-ol", ...(b.start !== undefined ? { start: b.start } : {}) }, b.items.map((it, i) => h("li", { key: i }, blocks(it, onCode))));
      case "quote": return h("blockquote", { key, class: "md-quote" }, blocks(b.c, onCode));
      case "table": return h("div", { key, class: "md-tablebox", tabIndex: 0 },
        h("table", { class: "md-table" },
          h("thead", null, h("tr", null, b.head.map((c, i) => h("th", { key: i, dir: "auto" }, inlines(c))))),
          h("tbody", null, b.rows.map((r, ri) => h("tr", { key: ri }, r.map((c, ci) => h("td", { key: ci, dir: "auto" }, inlines(c)))))),
        ));
      case "hr": return h("hr", { key, class: "md-hr" });
    }
  });
}

/** `onCode` puts the caller's control (the copy button) above every code block; `opts.truncated` marks text cut by the server cap. */
export const renderMd = (text: string, onCode?: (code: string) => ComponentChild, opts?: MdOpts): ComponentChild[] => blocks(parseMd(text, opts), onCode);
