// The command menu's matcher [lc67 C2-T2]. Pure: a score for one text and a stable ranking of items. Nothing here is a regular expression built from the query.
const QUERY_MAX = 200; // a pasted wall of text must not make the scan slow
const [PREFIX, WORD, SUBSTRING, SUBSEQUENCE] = [400, 300, 200, 100];
const LETTERS = /^\p{L}+$/u;
const ALNUM_END = /[\p{L}\p{N}]$/u;

function tokenScore(tok: string, text: string): number | undefined {
  if (text.startsWith(tok)) return PREFIX;
  let found = false;
  for (let i = text.indexOf(tok); i >= 0; i = text.indexOf(tok, i + 1)) {
    found = true;
    if (!ALNUM_END.test(text.slice(0, i))) return WORD; // after a space, a dash, a colon...: the start of a word
  }
  if (found) return SUBSTRING;
  if (!LETTERS.test(tok)) return undefined; // a subsequence is only for letters ("tl" finds "timeline"); "w1l" or "a-b" must be a real substring
  let at = 0;
  for (const ch of tok) { at = text.indexOf(ch, at); if (at < 0) return undefined; at += ch.length; }
  return SUBSEQUENCE;
}

/** Higher is better; undefined = no match. Every whitespace separated token of the query must match (AND); the empty query matches with 0. */
export function score(query: string, text: string): number | undefined {
  const toks = query.slice(0, QUERY_MAX).toLowerCase().split(/\s+/).filter((t) => t !== "");
  const t = text.toLowerCase();
  let sum = 0;
  for (const tok of toks) { const s = tokenScore(tok, t); if (s === undefined) return undefined; sum += s; }
  return sum;
}

export interface Rankable { label: string; keywords?: string }

/** The items that match, best first; equal scores keep the input order (so the group order). The empty query returns the first `max` items as they are. */
export function rank<T extends Rankable>(items: readonly T[], query: string, max = 50): T[] {
  if (query.trim() === "") return items.slice(0, max);
  const hits: { item: T; s: number; i: number }[] = [];
  items.forEach((item, i) => {
    const label = score(query, item.label);
    const kw = label === undefined && item.keywords !== undefined ? score(query, item.keywords) : undefined; // a keyword is a weaker hint than the label
    const s = label ?? (kw === undefined ? undefined : kw / 2);
    if (s !== undefined) hits.push({ item, s, i });
  });
  return hits.sort((a, b) => b.s - a.s || a.i - b.i).slice(0, max).map((h) => h.item);
}
