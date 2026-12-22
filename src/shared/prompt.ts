// Reply-box prompt text normaliser (reply box spec): ONE source of truth for the
// server handler and the client counter. Browser-safe: no node: imports.
// The text NEVER reaches a log, an audit line or an error message.
import { isPaneId, isSessionName } from "../server/ids.ts";
import type { AgentStatus } from "./protocol.ts";

export const PROMPT_MAX_CHARS = 4000; // normalised UTF-16 code units
export const PROMPT_RAW_MAX = 16000; // parser ceiling on the raw text (envelope headroom)

// Spike Decision D3 (docs/spike-reply-trace.md): herdr delivers raw pty keystrokes,
// no bracketed paste, and a raw LF submits early in a shell -> TAB and each run of LF become one space.
export const PROMPT_PASTE: boolean = false;

/** idle and done always; working only for a pi agent (pi queues the text as steering, spike D4); everything else refused. */
export function promptAllowed(status: AgentStatus | undefined, agent: string | undefined): boolean {
  return status === "idle" || status === "done" || (status === "working" && agent === "pi");
}

export type PromptText = { ok: true; text: string } | { ok: false; why: "empty" | "ill_formed" | "too_long" | "shell" };

// lone surrogates on the RAW text (not isWellFormed: older browsers); checked first
const ILL_FORMED = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// CRLF, CR, U+2028 and U+2029 all become one LF
const LINE_BREAKS = /\r\n|[\r\u2028\u2029]/g;
// C0 except LF and TAB, DEL and C1: herdr passes bytes through verbatim, so ESC or NUL
// could smuggle terminal sequences into the pane
const BAD_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const LF_RUN = /\n+/g;

const cleaned = (raw: string, paste: boolean): string => {
  let text = raw.replace(LINE_BREAKS, "\n").replace(BAD_CONTROLS, "");
  if (!paste) text = text.replace(LF_RUN, " ").replace(/\t/g, " "); // raw keystrokes: TAB and each run of LF become one space
  return text.trim();
};

/** Normalise one prompt: ill_formed -> a lone surrogate on the raw text; shell -> a leading ! (in pi and claude it runs a shell command without the model, a deliberate, reversible rule of the reply-box review); empty after normalisation; too_long over 4000 UTF-16 units. Bidi and zero-width characters stay. */
export function normalizePrompt(raw: string, paste: boolean = PROMPT_PASTE): PromptText {
  if (ILL_FORMED.test(raw)) return { ok: false, why: "ill_formed" };
  const text = cleaned(raw, paste);
  if (text.startsWith("!")) return { ok: false, why: "shell" }; // after the trim: " !cmd" is refused too; an inner ! and a leading / are fine
  if (text.length === 0) return { ok: false, why: "empty" };
  if (text.length > PROMPT_MAX_CHARS) return { ok: false, why: "too_long" };
  return { ok: true, text };
}

/** The client's counter: the normalised length (the pre-cap length when too_long, 0 when empty or ill-formed). */
export function promptChars(raw: string, paste: boolean = PROMPT_PASTE): number {
  if (ILL_FORMED.test(raw)) return 0;
  return cleaned(raw, paste).length;
}

/** The pane generation format: 8 lowercase hex. */
export const GEN_RE = /^[0-9a-f]{8}$/;

/** The error ref of a prompt attempt: pane-attributed when the ids are valid, else the bare "prompt". */
export function promptRef(session: unknown, pane: unknown): string {
  return isSessionName(session) && isPaneId(pane) ? `prompt:${session}/${pane}` : "prompt";
}
