// [lc65 M1; lc76 1e] Inline markdown: **bold** __bold__ *italic* _italic_ ~~strike~~ `code`, [label](url) and bare http(s) URLs.
// Pure; one left-to-right pass. The text is untrusted: a link node holds only the safeLinkHref() result (mdrender puts it in a native anchor, the visible text is that
// same href), nothing here produces HTML. An unclosed/odd marker or refused URL is literal text. Linear: failed closer searches are remembered (`gone`), and a
// bare URL is consumed in one scan (before emphasis, so `_`/`*` inside it survive).
import { safeLinkHref } from "./safelink.ts";

export type MdInline = { t: "text"; v: string } | { t: "strong" | "em" | "del"; c: MdInline[] } | { t: "code"; v: string } | { t: "link"; href: string };
export interface MdInlineOpts { links?: boolean; truncated?: boolean }

/** Marks nest at most this deep (strong > em); at this depth the text is only unescaped. */
export const MD_INLINE_DEPTH = 2;
const ESCAPABLE = "\\`*_~[]()#>+-.!";
const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c);

interface Cache { lo: number; at: number } // no `ch` in [lo, at); at -1: none at or after lo

export function parseInline(s: string, depth = 0, opts: MdInlineOpts = {}): MdInline[] {
  // Fast path: a string with no mark, escape, newline, link or URL lead is one plain text node.
  if (!/[\\\n`*_~[hH]/.test(s)) return s === "" ? [] : [{ t: "text", v: s }];
  const out: MdInline[] = [];
  const marks = depth < MD_INLINE_DEPTH;
  const links = opts.links !== false;
  const gone = new Map<string, number>(); // "*2" -> a closer search from here on found nothing
  const tickGone = new Map<number, number>();
  const cBracket: Cache = { lo: Infinity, at: -1 };
  const cParen: Cache = { lo: Infinity, at: -1 };
  let buf = "";
  const flush = (): void => { if (buf !== "") { out.push({ t: "text", v: buf }); buf = ""; } };

  const runEnd = (i: number, ch: string): number => { let e = i; while (s[e] === ch) e++; return e; };

  /** The start of the next run of exactly `k` `ch` that can close a mark opened before `from`, or -1. */
  const findCloser = (ch: string, k: number, from: number): number => {
    const key = ch + k;
    const g = gone.get(key);
    if (g !== undefined && from >= g) return -1;
    let j = from;
    while (j < s.length) {
      const c = s[j]!;
      if (c === "\\") { j += 2; continue; }
      if (c === ch) {
        const e = runEnd(j, ch);
        if (e - j === k && !isSpace(s[j - 1]) && (ch !== "_" || !isWord(s[e]))) return j;
        j = e;
        continue;
      }
      j++;
    }
    gone.set(key, from);
    return -1;
  };

  const findTick = (n: number, from: number): number => {
    const g = tickGone.get(n);
    if (g !== undefined && from >= g) return -1;
    let j = s.indexOf("`", from);
    while (j >= 0) {
      const e = runEnd(j, "`");
      if (e - j === n) return j;
      j = s.indexOf("`", e);
    }
    tickGone.set(n, from);
    return -1;
  };

  const nextChar = (ch: string, from: number, cache: Cache): number => {
    if (from >= cache.lo && (cache.at === -1 || from <= cache.at)) return cache.at;
    let j = from;
    while (j < s.length) {
      const c = s[j]!;
      if (c === "\\") { j += 2; continue; }
      if (c === ch) { cache.lo = from; cache.at = j; return j; }
      j++;
    }
    cache.lo = from; cache.at = -1;
    return -1;
  };

  /** `https?://...` at i -> the index after it, emitting a link node or its raw text; or -1 when no URL starts here. */
  const bareUrl = (i: number): number => {
    if (s[i] !== "h" && s[i] !== "H") return -1;
    const prev = s[i - 1];
    if (prev !== undefined && /[A-Za-z0-9_]/.test(prev)) return -1; // word boundary
    const head = s.slice(i, i + 8).toLowerCase();
    const pfx = head.startsWith("https://") ? 8 : head.startsWith("http://") ? 7 : 0;
    if (pfx === 0) return -1;
    let j = i + pfx;
    while (j < s.length) {
      const c = s[j]!;
      if (c.charCodeAt(0) > 0x7f || /\s/.test(c) || c === "<" || c === ">" || c === '"' || c === "`") break;
      j++;
    }
    const rawEnd = j;
    let end = rawEnd;
    let open = 0, close = 0;
    for (let k = i; k < end; k++) { if (s[k] === "(") open++; else if (s[k] === ")") close++; }
    for (let changed = true; changed && end > i;) {
      changed = false;
      const tail = s[end - 1]!;
      if (".,;:!?*_~'".includes(tail)) { end--; changed = true; continue; }
      if (tail === ")" && close > open) { end--; close--; changed = true; }
    }
    const raw = s.slice(i, end);
    const after = raw.indexOf("://") + 3;
    let delim = -1;
    for (let k = after; k < raw.length; k++) if (raw[k] === "/" || raw[k] === "?" || raw[k] === "#") { delim = k; break; }
    const next = s[rawEnd];
    let refuse = next === "…"; // cut marker after a bare URL
    if (depth === 0) { // only the whole inline text can be cut at its end
      if (opts.truncated === true && rawEnd === s.length) refuse = true; // the untrimmed match reaches the end: a cut could be inside the host
      if (end === s.length && delim < 0) refuse = true; // nothing after the host: a cap could have shortened the host
    }
    if (next !== undefined && next.charCodeAt(0) > 0x7f && next !== "…" && delim < 0) refuse = true; // Cyrillic/other non-ASCII continuation of the host
    if (next !== undefined && /[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u007f-\u009f]/.test(next)) refuse = true; // bidi/ZW/control in the URL
    const href = refuse ? undefined : safeLinkHref(raw);
    if (href === undefined) { buf += s.slice(i, rawEnd); return rawEnd; }
    flush();
    out.push({ t: "link", href });
    return end;
  };

  /** `[label](url)` at i -> the index after it, having emitted `label (` + link/raw + `)`; or -1. */
  const link = (i: number): number => {
    const c1 = nextChar("]", i + 1, cBracket);
    if (c1 < 0 || s[c1 + 1] !== "(") return -1;
    const c2 = nextChar(")", c1 + 2, cParen);
    if (c2 < 0) return -1;
    const label = s.slice(i + 1, c1);
    const url = s.slice(c1 + 2, c2);
    const inner = s.indexOf("[", i + 1);
    if (label === "" || (inner >= 0 && inner < c1) || url.trim() === "") return -1; // trim last: many "[" share one long url
    const nodes = parseInline(label, depth + 1, { links: false }); // no links inside a label
    const href = url.includes("\n") ? undefined : safeLinkHref(url); // a newline in the url: old plain text, never a bare prefix inside
    if (href === undefined) {
      if (nodes.length === 1 && nodes[0]!.t === "text") buf += `${nodes[0]!.v} (${url})`;
      else { flush(); out.push(...nodes); buf = ` (${url})`; }
      return c2 + 1;
    }
    if (nodes.length === 1 && nodes[0]!.t === "text") buf += `${nodes[0]!.v} (`;
    else { flush(); out.push(...nodes); buf = " ("; }
    flush();
    out.push({ t: "link", href });
    buf = ")";
    return c2 + 1;
  };

  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "\\") {
      const n = s[i + 1];
      if (n !== undefined && ESCAPABLE.includes(n)) { buf += n; i += 2; } else { buf += c; i++; }
      continue;
    }
    if (c === "\n") { flush(); out.push({ t: "text", v: "\n" }); i++; continue; }
    if (links && (c === "h" || c === "H")) {
      const e = bareUrl(i);
      if (e >= 0) { i = e; continue; }
    }
    if (links && c === "[") {
      const e = link(i);
      if (e >= 0) { i = e; continue; }
    }
    if (!marks) { buf += c; i++; continue; }

    if (c === "`") {
      const e = runEnd(i, "`");
      const n = e - i;
      const j = findTick(n, e);
      if (j < 0) { buf += s.slice(i, e); i = e; continue; }
      let raw = s.slice(e, j).replace(/\n/g, " ");
      if (raw.length > 2 && raw.startsWith(" ") && raw.endsWith(" ") && raw.trim() !== "") raw = raw.slice(1, -1);
      flush();
      out.push({ t: "code", v: raw });
      i = j + n;
      continue;
    }
    if (c === "*" || c === "_" || c === "~") {
      const e = runEnd(i, c);
      const r = e - i;
      const k = c === "~" ? (r === 2 ? 2 : 0) : r <= 3 ? r : 0;
      const opens = k > 0 && !isSpace(s[e]) && (c !== "_" || !isWord(s[i - 1])) && depth + (k === 3 ? 1 : 0) < MD_INLINE_DEPTH;
      const j = opens ? findCloser(c, k, e) : -1;
      if (j < 0) { buf += s.slice(i, e); i = e; continue; }
      const inner = s.slice(e, j);
      flush();
      if (c === "~") out.push({ t: "del", c: parseInline(inner, depth + 1, { links }) });
      else if (k === 3) out.push({ t: "strong", c: [{ t: "em", c: parseInline(inner, depth + 2, { links }) }] });
      else out.push({ t: k === 2 ? "strong" : "em", c: parseInline(inner, depth + 1, { links }) });
      i = j + k;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}
