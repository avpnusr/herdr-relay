// [lc65 M1] Block markdown for agent and host messages: paragraphs, headings #..####, fenced code, lists, blockquotes, a rule, tables [lc74 fx9]. Pure and bounded: at most 1200 blocks, sized for a 24,000-character report (the rest is ONE
// plain paragraph), containers (lists and quotes) nest 3 deep (deeper lines are plain text), a single pass over the lines, no regex on the whole text. The text is untrusted:
// the parser never throws and every unknown thing is text. Inlines are in `mdinline.ts`.
import { parseInline, type MdInline } from "./mdinline.ts";

export type { MdInline };
export type MdOpts = { links?: boolean; truncated?: boolean };
export type MdBlock =
  | { t: "p"; c: MdInline[] }
  | { t: "h"; level: 1 | 2 | 3 | 4; c: MdInline[] }
  | { t: "code"; v: string }
  | { t: "ul"; items: MdBlock[][] }
  | { t: "ol"; items: MdBlock[][]; start?: number } // `start` only when the first number is not 1 (0..999999)
  | { t: "quote"; c: MdBlock[] }
  | { t: "table"; head: MdInline[][]; rows: MdInline[][][] }
  | { t: "hr" };

export const MD_MAX_BLOCKS = 1200;
export const MD_MAX_DEPTH = 3;
const TABLE_MAX_COLS = 12;
const TABLE_MAX_ROWS = 200;

interface State { n: number }
type Kind = "blank" | "fence" | "h" | "hr" | "quote" | "li" | "p";
interface Li { ordered: boolean; one: boolean; num: number; text: string }

const LEAD = /^[ \t]*/; // linear: one class, no alternation; native speed on a line of thousands of spaces
/** The indent in columns; `max` stops the count early (a block start only cares whether it is at most 3). */
function indentOf(line: string, max = Infinity): number {
  if (line.indexOf("\t") < 0) return LEAD.exec(line)![0].length;
  let col = 0;
  for (let i = 0; i < line.length && col <= max; i++) {
    const c = line.charCodeAt(i);
    if (c === 32) col++; else if (c === 9) col += 4 - (col % 4); else break;
  }
  return col;
}
function stripCols(line: string, n: number): string {
  if (line.indexOf("\t") < 0) return line.slice(Math.min(n, LEAD.exec(line)![0].length));
  let col = 0, i = 0;
  while (i < line.length && col < n) {
    const c = line.charCodeAt(i);
    if (c === 32) col++; else if (c === 9) col += 4 - (col % 4); else break;
    i++;
  }
  return line.slice(i);
}

function listMarker(line: string): Li | undefined {
  const i = LEAD.exec(line)![0].length;
  const c = line[i];
  let end: number;
  let ordered = false, one = false, num = 0;
  if (c === "-" || c === "*" || c === "+") end = i + 1;
  else if (c !== undefined && c >= "0" && c <= "9") {
    let j = i;
    while (j < line.length && line[j]! >= "0" && line[j]! <= "9" && j - i < 9) j++;
    if (line[j] !== ".") return undefined;
    ordered = true; num = Number(line.slice(i, j)); one = line.slice(i, j) === "1"; end = j + 1;
  } else return undefined;
  const n = line[end];
  if (n !== undefined && n !== " " && n !== "\t") return undefined;
  return { ordered, one, num, text: line.slice(end).trim() };
}

function fenceOpen(line: string): { ch: string; n: number } | undefined {
  if (indentOf(line, 3) > 3) return undefined;
  const t = line.trimStart();
  const ch = t[0];
  if (ch !== "`" && ch !== "~") return undefined;
  let n = 0;
  while (t[n] === ch) n++;
  if (n < 3 || (ch === "`" && t.indexOf("`", n) >= 0)) return undefined; // ```x``` is inline code
  return { ch, n };
}
function fenceCloses(line: string, ch: string, n: number): boolean {
  if (indentOf(line, 3) > 3) return false;
  const t = line.trim();
  let k = 0;
  while (t[k] === ch) k++;
  return k >= n && k === t.length;
}

export interface Fence { ch: string; n: number }
/** The fence still open after `lines` (the parser's own open and close rules), starting inside `inside` when given. */
export function openFenceAfter(lines: readonly string[], inside?: Fence): Fence | undefined {
  let cur = inside;
  for (const l of lines) {
    if (cur === undefined) cur = fenceOpen(l);
    else if (fenceCloses(l, cur.ch, cur.n)) cur = undefined;
  }
  return cur;
}
/** Text whose START was cut off: the fence it begins inside of (an odd number of fence lines; the first one is the closer), else undefined. */
export function fenceAtCut(lines: readonly string[]): Fence | undefined {
  let first: Fence | undefined, n = 0;
  for (const l of lines) { const f = fenceOpen(l); if (f !== undefined) { n++; first ??= f; } }
  return n % 2 === 1 ? first : undefined;
}
export const fenceLine = (f: Fence): string => f.ch.repeat(f.n);
/** Text whose END was cut off, with the `…` marker after it: a code block left open is closed first, so the marker is not code. */
export function clipEnd(text: string): string {
  const f = openFenceAfter(text.split("\n"));
  return f === undefined ? `${text}…` : `${text}\n${fenceLine(f)}\n…`;
}

function heading(line: string): { level: 1 | 2 | 3 | 4; text: string } | undefined {
  if (indentOf(line, 3) > 3) return undefined;
  const t = line.trimStart();
  let n = 0;
  while (t[n] === "#") n++;
  if (n < 1 || n > 4 || (t[n] !== " " && t[n] !== "\t")) return undefined; // 5+ # is a paragraph
  return { level: n as 1 | 2 | 3 | 4, text: t.slice(n).trim() };
}

function isHr(line: string): boolean {
  if (indentOf(line, 3) > 3) return false;
  const t = line.trim();
  const c = t[0];
  if (t.length < 3 || (c !== "-" && c !== "*")) return false;
  for (let i = 1; i < t.length; i++) if (t[i] !== c) return false;
  return true;
}

/** Cells of one table row: trim spaces, `\\|` is a literal pipe; `more` says there were more than `max` cells; merge joins extras into the last cell instead. Linear, never throws. */
function rowCells(line: string, max: number, merge = false): { cells: string[]; more: boolean } | undefined {
  const s = line.trim();
  if (s.indexOf("|") < 0) return undefined;
  let i = 0;
  if (s[0] === "|") i = 1;
  const cells: string[] = [];
  let more = false;
  let cell = "";
  const add = (): void => {
    const c = cell.trim();
    cell = "";
    if (cells.length < max) cells.push(c);
    else if (merge && max > 0) cells[max - 1] = `${cells[max - 1]} | ${c}`;
    else more = true;
  };
  for (; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && s[i + 1] === "|") { cell += "|"; i++; continue; }
    if (c === "|") {
      if (i === s.length - 1) { add(); return { cells, more }; }
      add();
      continue;
    }
    cell += c;
  }
  add();
  return { cells, more };
}

function isDelimiterCell(c: string): boolean {
  let i = 0, j = c.length;
  if (c[0] === ":") i++;
  if (j > i && c[j - 1] === ":") j--;
  if (j <= i) return false;
  for (let k = i; k < j; k++) if (c[k] !== "-") return false;
  return true;
}

function isDelimiterRow(line: string, count: number): boolean {
  if (line.indexOf("|") < 0) return false; // a bare --- stays a rule / text
  const row = rowCells(line, count + 1);
  return row !== undefined && row.cells.length === count && row.cells.every(isDelimiterCell);
}

/** A table at `i` (header + delimiter + up to 200 body rows), or undefined when the lines are not a table. */
function tableAt(lines: string[], i: number, depth: number, opts: MdOpts): { block: MdBlock; next: number } | undefined {
  const headerLine = lines[i]!;
  if (i + 1 >= lines.length || headerLine.indexOf("|") < 0) return undefined;
  const headRow = rowCells(headerLine, TABLE_MAX_COLS);
  if (headRow === undefined || headRow.more || headRow.cells.length === 0) return undefined;
  const n = headRow.cells.length;
  if (!isDelimiterRow(lines[i + 1]!, n)) return undefined;
  const cellOpts: MdOpts = { ...opts, links: false }; // table cells are narrow and clipped: never live links
  const cellsOf = (line: string): MdInline[][] => rowCells(line, n, true)!.cells.map((c) => inlines(c, cellOpts));
  const head = headRow.cells.map((c) => inlines(c, cellOpts));
  const rows: MdInline[][][] = [];
  let j = i + 2;
  while (j < lines.length && rows.length < TABLE_MAX_ROWS) {
    const line = lines[j]!;
    if (line.indexOf("|") < 0 || kindOf(line, depth, true) !== "p") break;
    rows.push(cellsOf(line));
    j++;
  }
  return { block: { t: "table", head, rows }, next: j };
}

function kindOf(line: string, depth: number, interrupting: boolean): Kind {
  if (line.trim() === "") return "blank";
  if (fenceOpen(line) !== undefined) return "fence";
  if (heading(line) !== undefined) return "h";
  if (isHr(line)) return "hr";
  if (depth < MD_MAX_DEPTH) {
    if (indentOf(line, 3) <= 3 && line.trimStart()[0] === ">") return "quote";
    const m = listMarker(line);
    if (m !== undefined && (!interrupting || (m.text !== "" && (!m.ordered || m.one)))) return "li";
  }
  return "p";
}

const inlines = (text: string, opts: MdOpts): MdInline[] => parseInline(text, 0, opts);

/** Everything from here on as ONE plain paragraph (the block cap): text and `\n` nodes only. */
function tail(lines: string[]): MdBlock {
  let a = 0, b = lines.length;
  while (a < b && lines[a]!.trim() === "") a++;
  while (b > a && lines[b - 1]!.trim() === "") b--;
  const c: MdInline[] = [];
  for (let x = a; x < b; x++) {
    if (x > a) c.push({ t: "text", v: "\n" });
    if (lines[x]!.trim() !== "") c.push({ t: "text", v: lines[x]!.trimEnd() });
  }
  return { t: "p", c };
}

function parseList(lines: string[], i: number, depth: number, st: State, opts: MdOpts): { block: MdBlock; next: number } {
  const first = listMarker(lines[i]!)!;
  const b = indentOf(lines[i]!);
  const items: string[][] = [];
  let cur: string[] | undefined;
  let j = i;
  while (j < lines.length) {
    const line = lines[j]!;
    if (line.trim() === "") {
      let k = j;
      while (k < lines.length && lines[k]!.trim() === "") k++;
      if (k >= lines.length || cur === undefined) break;
      const nx = lines[k]!;
      if (indentOf(nx) >= b + 2) { for (let x = j; x < k; x++) cur.push(""); j = k; continue; }
      if (listMarker(nx) !== undefined) { j = k; continue; }
      break;
    }
    const ind = indentOf(line);
    const m = ind < b + 2 ? listMarker(line) : undefined;
    if (m !== undefined) {
      if (m.ordered !== first.ordered || ind < b) break;
      cur = [m.text];
      items.push(cur);
      j++;
      continue;
    }
    if (cur === undefined) break;
    if (ind >= b + 2) { cur.push(stripCols(line, b + 2)); j++; continue; }
    if (lines[j - 1]!.trim() !== "" && kindOf(line, depth, true) === "p") { cur.push(line.trim()); j++; continue; } // lazy continuation
    break;
  }
  const parsed: MdBlock[][] = [];
  for (let x = 0; x < items.length; x++) {
    if (st.n >= MD_MAX_BLOCKS - 1) { // the cap: the remaining items become ONE plain paragraph in one item
      const rest = tail(items.slice(x).flat());
      parsed.push(rest.t === "p" && rest.c.length === 0 ? [] : [rest]);
      break;
    }
    st.n++;
    parsed.push(parseBlocks(items[x]!, depth + 1, st, opts));
  }
  if (!first.ordered) return { block: { t: "ul", items: parsed }, next: j };
  return { block: { t: "ol", items: parsed, ...(first.num !== 1 && first.num <= 999_999 ? { start: first.num } : {}) }, next: j };
}

function parseBlocks(lines: string[], depth: number, st: State, opts: MdOpts): MdBlock[] {
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const kind = kindOf(line, depth, false);
    if (kind === "blank") { i++; continue; }
    if (st.n >= MD_MAX_BLOCKS - 1) { out.push(tail(lines.slice(i))); return out; }
    if (kind === "p") {
      const table = tableAt(lines, i, depth, opts);
      if (table !== undefined) {
        st.n++;
        out.push(table.block);
        i = table.next;
        continue;
      }
    }
    st.n++;
    if (kind === "fence") {
      const f = fenceOpen(line)!;
      let j = i + 1;
      while (j < lines.length && !fenceCloses(lines[j]!, f.ch, f.n)) j++;
      out.push({ t: "code", v: lines.slice(i + 1, j).join("\n") });
      i = j + 1;
    } else if (kind === "h") {
      const h = heading(line)!;
      out.push({ t: "h", level: h.level, c: inlines(h.text, opts) });
      i++;
    } else if (kind === "hr") {
      out.push({ t: "hr" });
      i++;
    } else if (kind === "quote") {
      const inner: string[] = [];
      while (i < lines.length && kindOf(lines[i]!, depth, false) === "quote") {
        const r = lines[i]!.trimStart().slice(1);
        inner.push(r[0] === " " ? r.slice(1) : r);
        i++;
      }
      out.push({ t: "quote", c: parseBlocks(inner, depth + 1, st, opts) });
    } else if (kind === "li") {
      const l = parseList(lines, i, depth, st, opts);
      out.push(l.block);
      i = l.next;
    } else {
      const para = [line.trim()];
      i++;
      while (i < lines.length && kindOf(lines[i]!, depth, true) === "p" && tableAt(lines, i, depth, opts) === undefined) { para.push(lines[i]!.trim()); i++; }
      out.push({ t: "p", c: inlines(para.join("\n"), opts) });
    }
  }
  return out;
}

export function parseMd(text: string, opts: MdOpts = {}): MdBlock[] {
  try {
    return parseBlocks(text.split(/\r\n|\r|\n/), 0, { n: 0 }, opts);
  } catch {
    return text.trim() === "" ? [] : [{ t: "p", c: [{ t: "text", v: text }] }];
  }
}

const inlinePlain = (c: readonly MdInline[]): string => c.map((n) => (n.t === "text" || n.t === "code" ? n.v : n.t === "link" ? n.href : inlinePlain(n.c))).join("");
export function blockPlain(b: MdBlock): string {
  switch (b.t) {
    case "p": case "h": return inlinePlain(b.c);
    case "code": return b.v;
    case "ul": case "ol": return b.items.map((it) => it.map(blockPlain).join(" ")).join(" ");
    case "quote": return b.c.map(blockPlain).join(" ");
    case "table": return [...b.head, ...b.rows.flat()].map(inlinePlain).join(" ");
    default: return "";
  }
}
/** The text without marks for ONE-LINE previews: blocks joined by a single space, every run of whitespace collapsed (so it never contains a newline). */
export function mdPlain(text: string): string {
  return parseMd(text).map(blockPlain).join(" ").split(/\s+/).filter((w) => w !== "").join(" ");
}
