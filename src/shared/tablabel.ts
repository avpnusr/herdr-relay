// Tab label normaliser (tab rename spec): ONE source of truth for the rename handler and
// the client field. Browser-safe: no node: imports. The label never reaches a log, an
// audit line or an Error. herdr itself accepts ANYTHING unchanged, so this is the only
// defence between a hostile pane and an agent-visible name (spike D2, D8).
import { isSessionName, isTabId } from "../server/ids.ts";

// Spike Decision D2 (docs/spike-tab-rename-trace.md): herdr has NO label limit (1000 chars accepted
// byte-identical, empty and whitespace-only too) -> TAB_LABEL_MAX = min(40, herdr's limit) = 40, all rules ours.
export const TAB_LABEL_MAX = 40;
export const TAB_LABEL_RAW_MAX = 200; // parser ceiling on the raw label (envelope headroom)
// Spike Decision D3: tab ids are NOT reused within one herdr server (16 create+close cycles, all distinct)
// -> no from-field comparison; the parser REFUSES a from key.
export const RENAME_NEEDS_FROM: boolean = false;

export type TabLabel = { ok: true; label: string } | { ok: false; why: "empty" | "ill_formed" | "too_long" };

// lone surrogates on the RAW text first (not isWellFormed: older browsers)
const ILL_FORMED = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// every whitespace run: \s covers TAB/LF/CR/NBSP/U+2028/U+2029/ideographic space, \p{Z} the rest of the separators
const WS_RUN = /[\s\p{Z}]+/gu;
// invisible and unprintable: ESC and C1 (\p{Cc}), bidi/zero-width/soft-hyphen/tags (\p{Cf}), private use (\p{Co}),
// unassigned (\p{Cn}), everything default-ignorable (variation selectors U+FE00-FE0F and U+E0100-E01EF,
// CGJ U+034F, Hangul fillers U+115F/1160/3164/FFA0, U+E0000/E0002-E001F) and the braille blank U+2800.
// Combining-mark stacks stay (cosmetic). (secrev: hidden characters must not smuggle into a name)
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;

const codePoints = (s: string): number => {
  let n = 0;
  for (const _ of s) n += 1; // iterates code points, not UTF-16 units
  return n;
};

const cleaned = (raw: string): string =>
  raw.replace(WS_RUN, " ") // (2) every whitespace run becomes one space
    .replace(INVISIBLE, "") // (3) the invisibles go
    .replace(WS_RUN, " ") // (4) again: a removed invisible may have split two spaces
    .trim();

/** Normalise one label: ill_formed -> a lone surrogate in the raw text; empty after normalisation; too_long over 40 CODE POINTS. */
export function normalizeTabLabel(raw: string): TabLabel {
  if (ILL_FORMED.test(raw)) return { ok: false, why: "ill_formed" };
  const label = cleaned(raw);
  if (label.length === 0) return { ok: false, why: "empty" };
  if (codePoints(label) > TAB_LABEL_MAX) return { ok: false, why: "too_long" };
  return { ok: true, label };
}

/** The client's counter: code points of the normalised label (the pre-cap count when too_long, 0 when empty or ill-formed). */
export function labelChars(raw: string): number {
  if (ILL_FORMED.test(raw)) return 0;
  return codePoints(cleaned(raw));
}

/** The duplicate comparison key: whitespace runs folded, trimmed, lowercased (case and spacing differences collide). */
export function foldLabel(s: string): string {
  return s.replace(WS_RUN, " ").trim().toLowerCase();
}

/** The error ref of a rename attempt: tab-attributed when the ids are valid, else the bare "tab". */
export function tabRef(session: unknown, tab: unknown): string {
  return isSessionName(session) && isTabId(tab) ? `tab:${session}/${tab}` : "tab";
}
