// The owner's quick replies (quick replies spec): a server setting (`quickReplies`, a list of normalised texts) every device shares, shown as chips in the reply dialog and edited in
// Settings. The pending helper does the send / confirm / revert dance; this module only names it. Its status line is its own, never the palette's. The texts live only here, in the
// `settings` broadcast and in the request that carries them; memory only, no browser storage. The starters show until the first `settings` push says otherwise.
import { normalizePrompt, promptChars } from "../../src/shared/prompt.ts";
import { HIDDEN, normalizeReply, QUICK_REPLY_CHARS, QUICK_REPLY_MAX, STARTER_QUICK_REPLIES } from "../../src/shared/quickreplies.ts";
import { createPending } from "./pendingsetting.ts";
import type { PendingStatus } from "./pendingsetting.ts";
import { signal, type Signal } from "./store.ts";

const key = (l: readonly string[]): string => l.join("\n"); // stored texts contain no line break
export interface ReplyRow { id: number; text: string }
/** The editor's draft rows (undefined = no draft open: the editor shows the stored list). While it is open incoming broadcasts only update the confirmed copy. */
export const quickDraft: Signal<ReplyRow[] | undefined> = signal<ReplyRow[] | undefined>(undefined);
let nextId = 0;
let validationShown = false; // the status line currently shows a validation message of ours (not a save outcome)
export const quickPending = createPending<readonly string[]>({
  key: "quickReplies", noun: "the quick replies", initial: STARTER_QUICK_REPLIES,
  encode: (l) => ({ t: "settings.put", key: "quickReplies", value: l }),
  equal: (a, b) => key(a) === key(b),
  onReset: (lost) => { if (!lost) { quickDraft.set(undefined); nextId = 0; validationShown = false; } }, // logout: the draft goes with the login
});

/** The shown list: the starters until the first push, then the server's. */
export const quickReplies: Signal<readonly string[]> = quickPending.value;
export const quickStatus: Signal<PendingStatus> = quickPending.status;

// ---- the editor ----
// Typing sends NOTHING (no half-typed word is broadcast, no limiter budget burnt). A change is sent when a text row is committed (blur / Enter), after a move or a delete (debounced 400 ms),
// and when the panel closes. A row with a problem or a duplicate blocks the whole save; empty rows are dropped at save.
export const QUICK_DEBOUNCE_MS = 400;
export const DUPLICATE_TEXT = "Remove the duplicate reply.";
export const FIX_TEXT = "Fix the marked replies.";

// the hidden characters the shared normaliser strips first (a zero-width ! is still a shell escape): the one regex of src/shared/quickreplies.ts
const isEmptyRow = (text: string): boolean => { const n = normalizePrompt(text.replace(HIDDEN, "")); return !n.ok && n.why === "empty"; };

/** Why a row cannot be saved (empty rows are no problem: they are dropped), or undefined. */
export function replyProblem(text: string): string | undefined {
  const n = normalizePrompt(text.replace(HIDDEN, ""));
  if (!n.ok) {
    if (n.why === "empty") return undefined;
    if (n.why === "shell") return "Starts with ! (that would run a shell command).";
    if (n.why === "too_long") return `Longer than ${QUICK_REPLY_CHARS} characters.`;
    return "Contains an invalid character.";
  }
  if (n.text.length > QUICK_REPLY_CHARS) return `Longer than ${QUICK_REPLY_CHARS} characters.`;
  return normalizeReply(text) === undefined ? "This reply cannot be saved." : undefined;
}

/** The counter of a row: the length of what would be saved. */
export const replyChars = (text: string): number => promptChars(text.replace(HIDDEN, ""));

/** Rows whose normalised text equals another row's (`yes` and ` yes ` collide). */
export function duplicateIds(rows: readonly ReplyRow[]): Set<number> {
  const seen = new Map<string, number>();
  const dup = new Set<number>();
  for (const r of rows) {
    const t = normalizeReply(r.text);
    if (t === undefined) continue;
    const first = seen.get(t);
    if (first === undefined) seen.set(t, r.id);
    else { dup.add(first); dup.add(r.id); }
  }
  return dup;
}

/** The list to save: the normalised texts of the non-empty rows, in order; undefined while a row has a problem or a duplicate (nothing is sent). */
export function quickPayload(rows: readonly ReplyRow[]): string[] | undefined {
  if (duplicateIds(rows).size > 0) return undefined;
  const out: string[] = [];
  for (const r of rows) {
    if (isEmptyRow(r.text)) continue;
    const t = replyProblem(r.text) === undefined ? normalizeReply(r.text) : undefined;
    if (t === undefined) return undefined;
    out.push(t);
  }
  return out.length > QUICK_REPLY_MAX ? undefined : out;
}

export function beginQuickEdit(): void {
  if (quickDraft.get() !== undefined) return;
  const rows = quickPending.confirmed().map((text, i) => ({ id: i, text })); // ids = the positions, so the inputs keep their identity when the draft opens
  nextId = rows.length;
  quickPending.holdIncoming(true);
  quickDraft.set(rows);
}

const update = (f: (rows: ReplyRow[]) => ReplyRow[] | undefined): boolean => {
  beginQuickEdit();
  const rows = quickDraft.get();
  if (rows === undefined) return false;
  const next = f(rows);
  if (next === undefined) return false;
  quickDraft.set(next);
  return true;
};

/** Keystrokes: the row changes, nothing is sent. */
export function editRow(id: number, text: string): void { update((rows) => rows.map((r) => (r.id === id ? { id, text } : r))); }

/** What a debounce, a blur/Enter or the panel closing would send (and the validation message for what blocks it). */
function produce(): string[] | undefined {
  const rows = quickDraft.get();
  if (rows === undefined) return undefined;
  const p = quickPayload(rows);
  if (p === undefined) {
    quickStatus.set({ kind: "error", text: duplicateIds(rows).size > 0 ? DUPLICATE_TEXT : FIX_TEXT });
    validationShown = true;
    return undefined;
  }
  if (validationShown) { validationShown = false; if (quickStatus.get().kind === "error") quickStatus.set({ kind: "idle" }); }
  return key(p) === key(quickPending.pendingValue() ?? quickPending.confirmed()) ? undefined : p;
}

/** Blur or Enter of a text row: validate and send now. */
export function commitRow(): void {
  const v = produce();
  if (v !== undefined) { validationShown = false; quickPending.save(v); return; }
  // nothing to send: a draft that equals what is stored (and holds no blank row the owner is about to fill) is no draft: broadcasts show again
  const rows = quickDraft.get();
  const p = rows === undefined ? undefined : quickPayload(rows);
  if (rows !== undefined && p !== undefined && quickPending.pendingValue() === undefined && key(p) === key(quickPending.confirmed()) && rows.every((r) => !isEmptyRow(r.text))) closeDraft();
}

export function moveRow(id: number, dir: -1 | 1): void {
  const moved = update((rows) => {
    const i = rows.findIndex((r) => r.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= rows.length) return undefined;
    const next = [...rows];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  if (moved) quickPending.schedule(produce, QUICK_DEBOUNCE_MS);
}

export function deleteRow(id: number): void {
  const removed = update((rows) => (rows.some((r) => r.id === id) ? rows.filter((r) => r.id !== id) : undefined));
  if (removed) quickPending.schedule(produce, QUICK_DEBOUNCE_MS);
}

/** An empty row; refused at 12. It sends nothing (an empty row is dropped at save). */
export function addRow(): void { update((rows) => (rows.length >= QUICK_REPLY_MAX ? undefined : [...rows, { id: nextId++, text: "" }])); }

function closeDraft(): void {
  quickPending.holdIncoming(false);
  quickDraft.set(undefined);
  quickPending.value.set(quickPending.pendingValue() ?? quickPending.confirmed());
}

/** The panel closed (Esc, Close, navigation): send a pending change at once; the draft goes away unless a save is still awaited or a row is invalid (the owner's text is not lost silently). */
export function flushQuick(): void {
  const v = produce();
  if (v !== undefined) { validationShown = false; quickPending.save(v); } else quickPending.cancelScheduled();
  const rows = quickDraft.get();
  if (rows !== undefined && quickPending.pendingValue() === undefined && quickPayload(rows) !== undefined) closeDraft();
}

// A confirmed save closes the draft (the rows then show the stored, normalised texts), unless the owner has kept typing since.
quickStatus.subscribe(() => {
  if (quickStatus.get().kind !== "saved") return;
  const rows = quickDraft.get();
  if (rows === undefined) return;
  const p = quickPayload(rows);
  if (p !== undefined && key(p) === key(quickPending.confirmed())) closeDraft();
});
