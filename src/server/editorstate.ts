// [lc94-b29a] Pure editor-screen detector: does a pi screen show an empty editor, a draft, or no
// recognizable editor? It never returns, throws or logs screen text; all scans are linear and
// bounded to the last 200 lines.
import { dialogOpen } from "./workernotice.ts";

export type EditorState = "empty" | "draft" | "none";

const RULE = "─";
const MORE_RE = /[↑↓] [0-9]+ more/;
// [lc94-r5fix P1-1] every regex in this module only sees lines at or under this cap; a hostile
// container screen with a longer line is refused before any regex runs.
const LINE_MAX = 4096;

const ruleLine = (line: string): boolean => line.startsWith(RULE);
const ruleWidth = (line: string): number => {
  let n = 0;
  for (const _ of line) n++;
  return n;
};
const hasNonRule = (line: string): boolean => {
  for (const c of line) if (c !== RULE) return true;
  return false;
};

// JS \s / \w without a regex, for the linear box-hint and menu scans.
const isWsCode = (c: number): boolean =>
  (c >= 9 && c <= 13) || c === 32 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
const isWordCode = (c: number): boolean =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

// [lc94-b29a] an extension list rendered below the editor border keeps the editor itself empty;
// its select footer is the positive evidence that keys go to the list, not to the editor.
// [lc94-r5fix P1-1] same language as /↑↓\/\S+\s+select\b/, scanned once with indexOf/charCode (no regex).
const menuLine = (line: string): boolean => {
  let i = 0;
  while (i < line.length) {
    const p = line.indexOf("↑↓/", i);
    if (p < 0) return false;
    let j = p + 3;
    if (j >= line.length || isWsCode(line.charCodeAt(j))) { i = p + 1; continue; }
    while (j < line.length && !isWsCode(line.charCodeAt(j))) j++;
    if (j >= line.length) return false;
    const blockEnd = j;
    while (j < line.length && isWsCode(line.charCodeAt(j))) j++;
    if (line.startsWith("select", j)) {
      const end = j + 6;
      if (end >= line.length || !isWordCode(line.charCodeAt(end))) return true;
    }
    i = blockEnd;
  }
  return false;
};

const startsLower = (s: string, at: number, pat: string): boolean => {
  if (at < 0 || at + pat.length > s.length) return false;
  for (let k = 0; k < pat.length; k++) if (s.charCodeAt(at + k) !== pat.charCodeAt(k)) return false;
  return true;
};

// [lc94-r5fix P1-1] same language as the old /│.*\besc(?:ape)?(?:\/ctrl\+c)?:?\s+(?:to\s+)?(?:cancels?|closes?|go back)\b.*│/i
// over an already-lowercased line, linear and with no .* backtracking.
const hintAt = (s: string, i: number): boolean => {
  if (i > 0 && isWordCode(s.charCodeAt(i - 1))) return false;
  let j = i + 3;
  if (startsLower(s, j, "ape")) j += 3;
  if (startsLower(s, j, "/ctrl+c")) j += 7;
  if (s.charCodeAt(j) === 58) j++;
  let k = j;
  while (k < s.length && isWsCode(s.charCodeAt(k))) k++;
  if (k === j) return false;
  j = k;
  if (startsLower(s, j, "to")) {
    let t = j + 2;
    while (t < s.length && isWsCode(s.charCodeAt(t))) t++;
    if (t > j + 2) j = t;
  }
  let end = -1;
  if (startsLower(s, j, "cancel")) {
    end = j + 6;
    if (s.charCodeAt(end) === 115) end++;
  } else if (startsLower(s, j, "close")) {
    end = j + 5;
    if (s.charCodeAt(end) === 115) end++;
  } else if (startsLower(s, j, "go back")) {
    end = j + 7;
  }
  if (end < 0) return false;
  return end >= s.length || !isWordCode(s.charCodeAt(end));
};

const hintBetween = (raw: string): boolean => {
  if (raw.length < 3) return false;
  const s = raw.toLowerCase();
  if (s.trimStart().startsWith("enter: ")) return true; // [lc120] a narrow overlay cuts "esc … close" off its footer, the start survives
  let pos = 0;
  while (pos <= s.length - 3) {
    const i = s.indexOf("esc", pos);
    if (i < 0) return false;
    if (hintAt(s, i)) return true;
    pos = i + 1;
  }
  return false;
};

// [lc94-b29a] an extension overlay renders its own rounded/double box above the normal editor; the
// editor itself can still look empty, so a complete bordered box with a dialog hint inside marks a
// draft. A plain transcript diagram/table is not a dialog (lc94-d2spike: S1 answers must stay empty).
// [lc120] the edges may sit anywhere in the line: a box centred over the transcript has text beside them.
// Linear: the middle class holds no start character, so no scan passes the next start.
const boxTop = (line: string): boolean => /[╭┌╔][─═-]*[╮┐╗]/.test(line);
const boxBottom = (line: string): boolean => /[╰└╚][─═-]*[╯┘╝]/.test(line);

const boxDialog = (lines: string[]): boolean => {
  let open = false;
  let hint = false;
  for (const line of lines) {
    // [lc120] once open, stay open: a drawing beside the box must neither close it nor forget its hint
    if (!open) { open = boxTop(line); continue; }
    if (!hint) {
      const first = line.indexOf("│");
      if (first >= 0) {
        const last = line.lastIndexOf("│");
        if (last > first && hintBetween(line.slice(first + 1, last))) hint = true;
      }
    }
    if (hint && boxBottom(line)) return true;
  }
  return false;
};

export function editorState(screen: string): EditorState {
  try {
    if (typeof screen !== "string") return "none";
    const raw = screen.split("\n").slice(-200);
    for (const l of raw) if (l.length > LINE_MAX) return "none";
    const lines = raw.map((l) => l.trimEnd());
    if (boxDialog(lines)) return "draft";
    let bottom = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (ruleLine(lines[i]!)) { bottom = i; break; }
    }
    if (bottom < 0) return "none"; // no bottom border
    const width = ruleWidth(lines[bottom]!);
    let top = -1;
    for (let i = bottom - 1; i >= 0; i--) {
      const l = lines[i]!;
      if (!ruleLine(l)) continue;
      // A pure-─ line of another width is CONTENT (e.g. a draft whose last line is ────), and so is a
      // short labelled rule (lc94-d2spike S4); a real labelled top border is about full width.
      if (ruleWidth(l) === width || (l.endsWith(RULE) && hasNonRule(l) && ruleWidth(l) * 2 >= width)) { top = i; break; }
    }
    if (top < 0) return "none";
    if (MORE_RE.test(lines[top]!) || MORE_RE.test(lines[bottom]!)) return "draft";
    for (let i = top + 1; i < bottom; i++) {
      if (lines[i]!.trim() !== "") return "draft";
    }
    for (let i = bottom + 1; i < lines.length; i++) {
      // [lc120] the footer of an extension editor: on a short pane only its empty inner box is left above it
      if (menuLine(lines[i]!) || /^\s*enter submit(\s|$)/.test(lines[i]!)) return "draft";
    }
    return "empty";
  } catch {
    return "none";
  }
}

/** The owner's reply is refused on positive evidence: draft, or no editor + a dialog hint. */
export function replyBlocked(screen: string): boolean {
  try {
    const state = editorState(screen);
    // [lc120] a rule or box line but no whole editor = a dialog taller than the pane, its hint below the screen
    return state === "draft" || (state === "none" && typeof screen === "string" && (dialogOpen(screen) || /^─{10}|^ *[╭├│]/m.test(screen)));
  } catch {
    return false;
  }
}
