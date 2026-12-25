// A small highlighter [lc98-f0]: comments, strings, numbers and keywords, as tokens the caller renders as text nodes. The input is agent-made and hostile:
// every pattern is linear and the size of the answer is bounded. An unknown language is plain text; the text itself is never changed (only CRLF becomes LF).
export type TokenKind = "plain" | "comment" | "string" | "number" | "keyword";
export interface Token { kind: TokenKind; text: string }
export type Lang = "ts" | "js" | "json" | "py" | "sh" | "css" | "html" | "yaml" | "go" | "rust" | "sql";

export const CODE_MAX_LINES = 2000;
export const CODE_MAX_CHARS = 400_000;
/** Coloured tokens per answer (each one is a DOM node); past it the rest is plain. */
export const TOKEN_MAX = 20_000;

const EXT: ReadonlyMap<string, Lang> = new Map([
  ["ts", "ts"], ["tsx", "ts"], ["mts", "ts"], ["cts", "ts"], ["js", "js"], ["jsx", "js"], ["mjs", "js"], ["cjs", "js"], ["json", "json"], ["py", "py"], ["sh", "sh"], ["bash", "sh"], ["zsh", "sh"],
  ["css", "css"], ["html", "html"], ["htm", "html"], ["xml", "html"], ["yml", "yaml"], ["yaml", "yaml"], ["go", "go"], ["rs", "rust"], ["sql", "sql"],
]);
export function langOf(file: string): Lang | undefined {
  const dot = file.lastIndexOf(".");
  return dot < 0 ? undefined : EXT.get(file.slice(dot + 1).toLowerCase());
}

const words = (s: string): ReadonlySet<string> => new Set(s.split(" "));
const JS = "async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while yield";
const SLASH = String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`;
const HASH = String.raw`#[^\n]*`;
const HASH_AT_WORD = String.raw`(?<![^\s;(])#[^\n]*`; // shell and YAML: `a#b` and `${"$"}{#x}` are not comments
const DQ = String.raw`"(?:[^"\\\n]+|\\.)*"?`;
const SQ = String.raw`'(?:[^'\\\n]+|\\.)*'?`;
const BQ = String.raw`\x60(?:[^\x60\\]+|\\[\s\S])*\x60?`;
const NUM = String.raw`0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?`;
const WORD = String.raw`[A-Za-z_$][\w$]*`;

interface Rule { re: RegExp; keywords: ReadonlySet<string>; fold?: true }
/** One sticky pattern per language; the named group says what matched. `tag` is an HTML tag with its attributes. */
const rule = (p: { comment?: string; string?: string; number?: string; word?: string; tag?: string; keywords?: string; fold?: true }): Rule => ({
  re: new RegExp((["comment", "tag", "string", "number", "word"] as const).flatMap((k) => (p[k] === undefined ? [] : [`(?<${k}>${p[k]})`])).concat(String.raw`\s+`, String.raw`[\s\S]`).join("|"), "y"),
  keywords: words(p.keywords ?? ""), ...(p.fold ? { fold: true as const } : {}),
});

const RULES: Record<Lang, Rule> = {
  ts: rule({ comment: SLASH, string: `${DQ}|${SQ}|${BQ}`, number: NUM, word: WORD, keywords: `${JS} abstract any as boolean declare enum implements interface keyof namespace never number private protected public readonly string type unknown` }),
  js: rule({ comment: SLASH, string: `${DQ}|${SQ}|${BQ}`, number: NUM, word: WORD, keywords: JS }),
  json: rule({ string: DQ, number: NUM, word: WORD, keywords: "true false null" }),
  py: rule({ comment: HASH, string: String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|${DQ}|${SQ}`, number: NUM, word: WORD, keywords: "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield" }),
  sh: rule({ comment: HASH_AT_WORD, string: String.raw`"(?:[^"\\]+|\\[\s\S])*"?|'[^']*'?`, number: NUM, word: WORD, keywords: "case do done elif else esac exit export fi for function if in local return set then unset until while" }),
  css: rule({ comment: String.raw`\/\*[\s\S]*?(?:\*\/|$)`, string: `${DQ}|${SQ}`, number: String.raw`#[\da-fA-F]{3,8}\b|\d+(?:\.\d+)?`, word: String.raw`@?[A-Za-z_-][\w-]*`, keywords: "@media @supports @container @keyframes @import @font-face important" }),
  html: rule({ comment: String.raw`<!--[\s\S]*?(?:-->|$)`, tag: String.raw`<\/?[A-Za-z][\w:-]*(?:[^<>"']+|"[^"]*"|'[^']*')*>?` }),
  yaml: rule({ comment: HASH_AT_WORD, string: `${DQ}|${SQ}`, number: NUM, word: WORD, keywords: "true false null yes no on off" }),
  go: rule({ comment: SLASH, string: `${DQ}|${SQ}|${BQ}`, number: NUM, word: WORD, keywords: "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var" }),
  rust: rule({ comment: SLASH, string: String.raw`${DQ}|'(?:\\.|[^'\\\n])'`, number: NUM, word: WORD, keywords: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while" }),
  sql: rule({ comment: String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, string: String.raw`'(?:[^']+|'')*'?|"[^"\n]*"?`, number: NUM, word: WORD, fold: true, keywords: "add all alter and as asc between by case create default delete desc distinct drop else end exists from group having in index inner insert into is join key left like limit not null offset on or order outer primary references right select set table then union unique update values view when where with" }),
};

/** At most `maxLines` lines and CODE_MAX_CHARS characters of `source`. */
function cut(source: string, maxLines: number): { text: string; truncated: boolean } {
  let text = source.slice(0, CODE_MAX_CHARS).replace(/\r\n/g, "\n");
  let truncated = source.length > CODE_MAX_CHARS;
  let end = -1;
  for (let n = 0; n < maxLines; n++) {
    end = text.indexOf("\n", end + 1);
    if (end < 0) return { text, truncated };
  }
  truncated ||= end < text.length - 1;
  return { text: text.slice(0, end + 1), truncated };
}

const linesOf = (text: string): string[] => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");

export function highlight(source: string, lang: string | undefined): { lines: Token[][]; truncated: boolean } {
  const { text, truncated } = cut(source, CODE_MAX_LINES);
  const r = lang !== undefined && Object.hasOwn(RULES, lang) ? RULES[lang as Lang] : undefined;
  const lines: Token[][] = [[]];
  let coloured = 0;
  const push = (kind: TokenKind, value: string): void => {
    value.split("\n").forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part === "") return;
      const k = kind !== "plain" && coloured < TOKEN_MAX ? (coloured++, kind) : "plain";
      const line = lines[lines.length - 1]!;
      const last = line[line.length - 1];
      if (k === "plain" && last?.kind === "plain") last.text += part; else line.push({ kind: k, text: part });
    });
  };
  if (r === undefined) push("plain", text);
  else {
    r.re.lastIndex = 0;
    for (let m = r.re.exec(text); m !== null; m = r.re.exec(text)) {
      const g = m.groups ?? {};
      if (g.comment !== undefined) push("comment", g.comment);
      else if (g.tag !== undefined) tag(g.tag, push);
      else if (g.string !== undefined) push("string", g.string);
      else if (g.number !== undefined) push("number", g.number);
      else if (g.word !== undefined) push(r.keywords.has(r.fold ? g.word.toLowerCase() : g.word) ? "keyword" : "plain", g.word);
      else push("plain", m[0]);
      if (r.re.lastIndex >= text.length) break;
    }
  }
  if (text.endsWith("\n") || text === "") lines.pop();
  return { lines, truncated };
}

/** The name of an HTML tag is its keyword, its quoted values are strings. */
function tag(value: string, push: (kind: TokenKind, value: string) => void): void {
  const name = /^<\/?[\w:-]+/.exec(value)![0];
  push("keyword", name);
  value.slice(name.length).split(/("[^"]*"|'[^']*')/).forEach((part, i) => push(i % 2 === 1 ? "string" : "plain", part));
}

export type DiffKind = "add" | "del" | "hunk" | "context";
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/** One class per line of a unified diff. The hunk header's counts say where a hunk ends, so "--- a/x" between hunks is a file header and "--- x" inside one is a removed line. */
export function diffLines(source: string): { lines: { kind: DiffKind; text: string }[]; truncated: boolean } {
  const { text, truncated } = cut(source, CODE_MAX_LINES);
  let old = 0, neu = 0, seen = false;
  const lines = (text === "" ? [] : linesOf(text)).map((line): { kind: DiffKind; text: string } => {
    const h = HUNK.exec(line);
    if (h) {
      seen = true;
      old = Number(h[1] ?? 1); neu = Number(h[2] ?? 1);
      return { kind: "hunk", text: line };
    }
    const inHunk = old > 0 || neu > 0;
    if (!inHunk && (seen ? true : /^(?:\+\+\+|---) /.test(line))) return { kind: "context", text: line };
    const c = line[0];
    if (c === "+") { neu--; return { kind: "add", text: line }; }
    if (c === "-") { old--; return { kind: "del", text: line }; }
    if (c !== "\\") { old--; neu--; }
    return { kind: "context", text: line };
  });
  return { lines, truncated };
}
