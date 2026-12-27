// lc113-a1: the pure answer helpers shared by server and browser (no fs, no process, no clock).
import { ENTRY_ID_RE, TASK_RE } from "./queue.ts";

export interface AskRef { id: string; task?: string }
export interface AskAnswer { id: string; text: string }

/** [lc113-a1fix] the fixed decision text recorded when the owner taps "Already answered". */
export const ASK_CLOSED_TEXT = "Closed by the owner without a recorded answer";

const PREFIX = "Answer to ";
const COLON = 58;
const SPACE = 32;
const TAB = 9;
const LPAREN = 40;
const RPAREN = 41;
const MAX_IDS = 8;

/** The answer prefix label of one question: "task (id)" with a task, else "id". */
export function askRef(ask: AskRef): string {
  return ask.task !== undefined && ask.task !== "" ? `${ask.task} (${ask.id})` : ask.id;
}

/** Parse one line-anchored prefix at `pos`; returns the id and the index right after its colon. */
function prefixAt(text: string, pos: number, lineEnd: number): { id: string; end: number } | undefined {
  if (pos + PREFIX.length > lineEnd || !text.startsWith(PREFIX, pos)) return undefined;
  const p = pos + PREFIX.length;
  // id form: "Answer to <id>:"
  if (p + 9 <= lineEnd && text.charCodeAt(p + 8) === COLON) {
    const id = text.slice(p, p + 8);
    if (ENTRY_ID_RE.test(id)) return { id, end: p + 9 };
  }
  // task form: "Answer to <task> (<id>):"
  const scanEnd = Math.min(lineEnd, p + 61); // TASK_RE max 60, then the space
  let sp = -1;
  for (let i = p; i < scanEnd; i++) {
    if (text.charCodeAt(i) === SPACE) { sp = i; break; }
  }
  if (sp === -1) return undefined;
  const task = text.slice(p, sp);
  if (!TASK_RE.test(task)) return undefined;
  if (sp + 1 >= lineEnd || text.charCodeAt(sp + 1) !== LPAREN) return undefined;
  const idStart = sp + 2;
  if (idStart + 10 > lineEnd) return undefined;
  if (text.charCodeAt(idStart + 8) !== RPAREN || text.charCodeAt(idStart + 9) !== COLON) return undefined;
  const id = text.slice(idStart, idStart + 8);
  if (!ENTRY_ID_RE.test(id)) return undefined;
  return { id, end: idStart + 10 };
}

/**
 * The answers in a delivered text: line-anchored "Answer to <task> (<id>): <answer>" or
 * "Answer to <id>: <answer>" prefixes. At most 8 ids, first occurrence wins; a segment runs
 * to the next prefix line; a blank segment is dropped. Linear in the text length.
 */
export function answersIn(text: string): AskAnswer[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const out: AskAnswer[] = [];
  const seen = new Set<string>();
  let open: { id: string; bodyStart: number } | undefined;
  const finish = (end: number): void => {
    if (open === undefined) return;
    const body = text.slice(open.bodyStart, end).trim();
    const id = open.id;
    open = undefined;
    if (body !== "") out.push({ id, text: body });
  };
  let lineStart = 0;
  while (lineStart < text.length) {
    const nl = text.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const contentEnd = lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    let p = lineStart;
    while (p < contentEnd && (text.charCodeAt(p) === SPACE || text.charCodeAt(p) === TAB)) p++; // [lc113-a1fix] delivered text is trimmed
    const pre = prefixAt(text, p, contentEnd);
    if (pre !== undefined) {
      finish(lineStart);
      if (!seen.has(pre.id) && seen.size < MAX_IDS) {
        seen.add(pre.id);
        open = { id: pre.id, bodyStart: pre.end };
      }
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  finish(text.length);
  return out;
}
