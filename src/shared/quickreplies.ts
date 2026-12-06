// Quick replies (quick replies spec): the chip texts, ONE normaliser shared by the file
// parser, the wire validator and the client. Browser-safe: no node: imports.
// A stored text is exactly what is shown and sent: strip hidden characters FIRST (a
// zero-width ! is still refused as a shell escape), then the reply box's prompt normaliser,
// then the 200-unit cap, then a fixpoint check.
import { normalizePrompt } from "./prompt.ts";

export const QUICK_REPLY_MAX = 12;
export const QUICK_REPLY_CHARS = 200;
export const STARTER_QUICK_REPLIES: readonly string[] = Object.freeze(["continue", "yes", "no", "run the tests"]);

// hidden characters never belong in a chip text (Cf + everything default-ignorable)
// (this also strips ZWJ and VS16: an emoji sequence such as a family or a heart with a variation selector falls apart in a chip. Accepted: hidden characters must never reach an agent.)
export const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

const normalizeOnce = (raw: string): string | undefined => {
  const norm = normalizePrompt(raw.replace(HIDDEN, "")); // strip FIRST, then the prompt rules
  if (!norm.ok) return undefined; // empty, ill-formed, a leading ! or control characters
  return norm.text.length > QUICK_REPLY_CHARS ? undefined : norm.text;
};

/** Normalise one reply. The result is a fixpoint: normalising it again changes nothing. */
export function normalizeReply(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = normalizeOnce(raw);
  if (text === undefined) return undefined;
  return normalizeOnce(text) === text ? text : undefined; // an unstable result is refused whole
}

/** Validate a chip list. Array-ness and length are checked BEFORE any element is touched; every element goes through normalizeReply; duplicates AFTER normalisation refuse the list unless dedupe (the file parser keeps the first). The result is frozen. */
export function validQuickReplies(v: unknown, dedupe?: boolean): readonly string[] | undefined {
  if (!Array.isArray(v) || v.length > QUICK_REPLY_MAX) return undefined;
  const out: string[] = [];
  for (const el of v) {
    const text = normalizeReply(el);
    if (text === undefined) return undefined;
    if (out.includes(text)) {
      if (dedupe) continue; // the first stays
      return undefined;
    }
    out.push(text);
  }
  return Object.freeze(out);
}
