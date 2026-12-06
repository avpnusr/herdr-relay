// iOS dictation and predictive text replace text that is still SELECTED in xterm's helper textarea: beforeinput/input with inputType
// "insertText" and a non-collapsed selection, data = the whole text so far, and no composition events (WebKit bug 261764). xterm.js forwards
// every such `data` to the terminal, so a terminal that cannot retract text gets "t", "this", "this is", ... appended. Here the replacement
// is sent as one backspace (DEL) per selected character plus the new text, once, through the terminal's own input path (all the guards of createTerminal apply).
// Everything else (collapsed selection, composition, other input types, other targets) is left to xterm untouched. We never preventDefault and
// never touch the textarea: iOS tracks its interim text there.

/** Longest selection (in characters) we replace: a few words. A longer one is not dictation; xterm keeps it (never a capped, wrong erase). */
export const MAX_ERASE = 256;
const LINE_BREAK = /[\r\n]/;
const MAX_DIAG_LINES = 12;
const MAX_DIAG_DATA = 40;

export interface ReplaceInput {
  value: string;
  start: number | null;
  end: number | null;
  data: string | null;
  inputType: string;
  isComposing: boolean;
  /** The textarea's value at its last input event: a different value now means xterm rewrote it (selection fill), not iOS. */
  lastValue: string;
}

/**
 * The characters to erase when this insertText replaces selected text; undefined when it is not a replacement we handle. The erase assumes the
 * replaced text is what the terminal's cursor just typed, so only a replacement at the TAIL of an untouched textarea qualifies.
 */
export function dictationReplace(i: ReplaceInput): { erase: number } | undefined {
  if (i.isComposing || (i.inputType !== "insertText" && i.inputType !== "insertReplacementText")) return undefined;
  if (i.start === null || i.end === null || i.start >= i.end || i.end !== i.value.length || i.value !== i.lastValue) return undefined;
  if (i.data !== null && LINE_BREAK.test(i.data)) return undefined;
  // code points: one backspace erases one character, an emoji is two UTF-16 units. A grapheme-aware editor may erase a ZWJ emoji or a combined
  // accent with one backspace; dictation text is NFC words, so that risk is accepted.
  const erase = [...i.value.slice(i.start, i.end)].length;
  return erase > MAX_ERASE ? undefined : { erase };
}

/** `?inputdiag=1` turns the input diagnostics overlay on. It shows the typed text on screen (opt-in debugging aid: do not enter secrets while it is on). */
export const parseInputDiag = (search: string): boolean => new URLSearchParams(search).get("inputdiag") === "1";

export interface DiagEvent {
  type: string;
  inputType: string;
  data: string | null;
  selStart: number | null;
  selEnd: number | null;
  isComposing: boolean;
  composed: boolean;
}

/** One overlay line: type, inputType, data (JSON, cut at 40), selection, isComposing, composed, and a note ("REPLACE erase=N"). */
export function diagLine(e: DiagEvent, note?: string): string {
  const cut = e.data === null ? undefined : [...e.data];
  const data = cut === undefined ? "null" : JSON.stringify(cut.length > MAX_DIAG_DATA ? `${cut.slice(0, MAX_DIAG_DATA).join("")}…` : e.data);
  return `${e.type} ${e.inputType || "-"} ${data} sel=${e.selStart}-${e.selEnd} comp=${e.isComposing ? 1 : 0} composed=${e.composed ? 1 : 0}${note ? ` ${note}` : ""}`;
}

// One overlay per document, shared by every terminal; removed with the last one.
let overlay: HTMLElement | undefined;
let users = 0;
const lines: string[] = [];
function showDiag(line: string): void {
  lines.push(line);
  if (lines.length > MAX_DIAG_LINES) lines.shift();
  if (overlay) overlay.textContent = lines.join("\n");
}

const isHelper = (t: EventTarget | null): t is HTMLTextAreaElement => t instanceof HTMLTextAreaElement && t.classList.contains("xterm-helper-textarea");

/**
 * Listens on the terminal's host element in the capture phase (an ancestor of xterm's helper textarea runs before the textarea's own listeners).
 * `send` is the terminal's input path (`term.input(s, true)`), called once per DEL and once for the new text. Returns the disposer.
 */
export function attachIme(el: HTMLElement, send: (data: string) => void, diag: boolean): () => void {
  let pending: { erase: number } | undefined; // set by beforeinput, consumed by the next input event of the textarea
  let last = ""; // the textarea's value at its last input event (ours or not)
  const log = (ev: Event, ta: HTMLTextAreaElement, note?: string) => {
    if (!diag) return;
    const ie = ev as InputEvent;
    showDiag(diagLine({
      type: ev.type, inputType: ie.inputType ?? "", data: ie.data ?? null, selStart: ta.selectionStart, selEnd: ta.selectionEnd,
      isComposing: ev.type.startsWith("composition") ? ev.type !== "compositionend" : ie.isComposing, composed: ev.composed,
    }, note));
  };
  const onBefore = (ev: Event) => {
    if (!isHelper(ev.target)) return;
    const ta = ev.target;
    const ie = ev as InputEvent;
    pending = dictationReplace({ value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, data: ie.data, inputType: ie.inputType, isComposing: ie.isComposing, lastValue: last });
    log(ev, ta);
  };
  const onInput = (ev: Event) => {
    if (!isHelper(ev.target)) return;
    const ie = ev as InputEvent;
    const p = pending;
    pending = undefined;
    const ta = ev.target;
    last = ta.value;
    const data = ie.data ?? ie.dataTransfer?.getData("text/plain") ?? "";
    const replace = p !== undefined && data !== "" && !LINE_BREAK.test(data); // the data of an insertReplacementText is only known now
    if (p && replace) {
      ev.stopImmediatePropagation(); // xterm must not send `data` again
      for (let i = 0; i < p.erase; i++) send("\x7f"); // one DEL per call: sanitizeInput lets a single character pass but strips controls from longer text
      send(data); // the new text goes through the same filter as any IME text
    }
    log(ev, ta, p && replace ? `REPLACE erase=${p.erase}` : undefined);
  };
  const onComposition = (ev: Event) => { if (isHelper(ev.target)) log(ev, ev.target); };
  const types: [string, (ev: Event) => void][] = [
    ["beforeinput", onBefore], ["input", onInput], ["compositionstart", onComposition], ["compositionupdate", onComposition], ["compositionend", onComposition],
  ];
  for (const [t, f] of types) el.addEventListener(t, f, true);
  if (diag) {
    if (users++ === 0) {
      overlay = document.createElement("pre");
      overlay.className = "inputdiag";
      overlay.setAttribute("aria-hidden", "true");
      overlay.textContent = lines.join("\n");
      document.body.append(overlay);
    }
  }
  return () => {
    for (const [t, f] of types) el.removeEventListener(t, f, true);
    if (diag && --users === 0) { overlay?.remove(); overlay = undefined; }
  };
}
