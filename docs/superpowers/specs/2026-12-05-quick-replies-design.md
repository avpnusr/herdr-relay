# Quick replies in the reply box

Status: design rev 2 (after Opus design + security reviews), awaiting the owner's approval. Date: 2026-12-05. Size: a small change on top of the groundwork (S0).

## Intent
After a "Finished, waiting for you" alert the owner answers from a phone. **Quick replies** are tappable chips in the reply box that send a saved text at once.

## Decided by the owner
**A chip sends at once** (one tap, no preview step). All safeguards of the reply box stay.

## Goals
- A row of chips above the text field in the reply dialog; a tap sends that text through the existing `pane.prompt` path (same gates, limits, audit, one-in-flight, "Not confirmed" handling). The draft in the text field is **never touched** by a chip.
- Chips are enabled only when the dialog allows a prompt (agent idle or done, not sending); otherwise disabled with the dialog's own reason line.
- Edited in **Settings > Quick replies**: add, edit, delete, ▲▼. Up to **12** replies, each **1 to 200 characters**. Starters until the owner edits: "continue", "yes", "no", "run the tests". **Stored on the server, shared by all devices.**

## Non-goals
Per-session lists, variables, chips outside the reply dialog, import/export, a confirm step, "Reset to starters".

## Anti-goals
A chip sending twice; a chip that DISPLAYS one text and sends another (reordering/zero-width characters, truncated display); a chip sending to a pane that is not waiting; a flood of broadcasts from the editor; half-typed words broadcast to every device.

## Design
- **Setting** (via the groundwork's `settings.put`, key `quickReplies`): `string[]`, at most 12, each **normalised** (`normalizePrompt(x).text`, which refuses control characters, the leading `!`, empty text) and then additionally stripped of `[\p{Cf}\p{Default_Ignorable_Code_Point}]` (the tablabel set: bidi, zero-width, variation selectors), at most 200 characters, duplicates refused on the wire and dropped in the file parser. **The STORED text is the normalised text**, so a chip shows exactly what is sent (line breaks and tabs are already spaces). A missing key means the starters; `[]` is a valid, distinct "no replies". An invalid file value resets only that key (to the starters). The `settings` broadcast carries the list (about 2.4 KB; the reply box's anti-goal "text in no other ws message" gets this one documented exception). The server re-normalises on send anyway (`pane.prompt`), so a later rule change makes a stored reply end as a plain `failed` with its reason.
- **Chip flight (separate from the draft flight).** A new `sendQuick(session, pane, text)` in `composer.ts`: checks the current tree and `promptBlock` directly (no bound draft needed), sets `sending` BEFORE `send()`, and records `source: "chip"` in the flight. On delivery the draft is never compared or cleared and the dialog closes at once (rev: there is no "Sent: <text>" note any more; it used to show for 1.2 s); on `unconfirmed` the status names the chip and the main button stays **Send** (never "Send again" for the draft); a chip is never auto-resent, the owner taps it again knowingly; a chip tap while sending does nothing.
- **Chips render the FULL text** (wrap, no `text-overflow`, `dir="auto"` with `unicode-bidi: isolate`, `min-height: var(--tap)`, a max-height row that scrolls with 12 chips on a phone), text nodes, `data-testid="quick-reply"`.
- **Editor.** Rows with a text input (font >= 16 px, maxlength 200, the shared normaliser's counter), ▲/▼/delete, **Add**. It **saves on blur or Enter of a text row, on ▲▼/delete (debounced), and when the panel closes** (Esc closes the panel in the capture phase: closing flushes the draft first), never on every keystroke (no half-typed words broadcast, no limiter burn). Duplicate texts are flagged in the editor before sending. Incoming broadcasts do not overwrite a draft being edited; own status line (`settings:quickReplies` ref).

## My calls (owner may change)
12 x 200; the four starters; chips only in the reply dialog; "Logout all" keeps the list (it is not a secret and the owner sees the real texts).

## Testing
Unit: the validator (normalised store, `!`, controls, bidi/zero-width/variation selectors, 200/201, 12/13, duplicates, `[]` vs missing), the chip flight (draft untouched, the dialog closes on delivery, unconfirmed names the chip and no "Send again", double tap, disabled states), the editor draft (save on blur/Enter/close, flush on Esc, duplicate flag, broadcast ignored while editing). e2e (throwaway `pi`-named fixture): tap a chip, the text appears in the pane, "Sent", the draft stays; a second chip within 1.5 s is refused with the limit text; a working agent disables the chips. Not testable here: how it feels on a phone.
