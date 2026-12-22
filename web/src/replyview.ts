// What the reply dialog shows and allows for one state (the state machine itself is composer.ts). Pure, so it is tested as a table.
import type { AgentStatus } from "../../src/shared/protocol.ts";
import { normalizePrompt, PROMPT_MAX_CHARS, PROMPT_PASTE, promptChars } from "../../src/shared/prompt.ts";
import { chipUnconfirmed, promptBlock, REBOUND_NOTE, sendLabel, UNBOUND_NOTE, UNCONFIRMED_TEXT, type ComposerStatus } from "./composer.ts";

export interface ReplyView {
  sendLabel: string; sendDisabled: boolean; note?: string; stale?: string; warning?: string; counter: string; over: boolean; collapseNote?: string;
  /** the quick-reply chips cannot be tapped (a prompt is in flight, an earlier one is unconfirmed (its warning says what to do), or the pane does not take one: the reason line is `note`) */
  chipsDisabled: boolean;
  /** the chip's own unconfirmed warning (never the draft's); a delivered chip closes the dialog, so there is no "Sent" note */
  chipNote?: string;
}

export const SHELL_NOTE = "A message starting with ! would run a shell command. Use Take control for that.";

const LINE_BREAK = /[\n\r\u2028\u2029]/;

export function replyView(i: { status: ComposerStatus; text: string; unbound: boolean; rebound?: boolean; paneStatus: AgentStatus | undefined; paneAgent?: string; source?: "chip"; chip?: string }): ReplyView {
  const block = promptBlock(i.paneStatus, i.paneAgent);
  const n = normalizePrompt(i.text);
  const note = i.unbound ? UNBOUND_NOTE : block ?? (!n.ok && n.why === "shell" ? SHELL_NOTE : undefined); // a leading ! runs a shell command in pi and claude: refused by the normaliser
  const chip = i.source === "chip" && i.chip !== undefined;
  return {
    sendLabel: chip && i.status === "unconfirmed" ? "Send" : sendLabel(i.status), // "Send again" belongs to the draft; a chip's doubt never relabels the main button
    chipsDisabled: i.status === "sending" || i.status === "unconfirmed" || block !== undefined,
    sendDisabled: i.status === "sending" || (chip && i.status === "unconfirmed") || i.unbound || block !== undefined || !n.ok, // a chip in doubt blocks the draft too (see sendPrompt)
    ...(note !== undefined ? { note } : {}),
    ...(i.rebound === true && !i.unbound ? { stale: REBOUND_NOTE } : {}),
    ...(i.status === "unconfirmed" && !chip ? { warning: UNCONFIRMED_TEXT } : {}),
    ...(chip && i.status === "unconfirmed" ? { chipNote: chipUnconfirmed(i.chip!) } : {}),
    counter: `${promptChars(i.text)} / ${PROMPT_MAX_CHARS}`,
    over: !n.ok && n.why === "too_long",
    ...(!PROMPT_PASTE && LINE_BREAK.test(i.text) ? { collapseNote: "line breaks become spaces" } : {}),
  };
}
