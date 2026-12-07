# Reply shortcut: plain `r` opens the reply dialog (design, rev 1)

Status: rev 1. Idea `a48511b8`. Owner decision (2026-12-07): option A, a plain **`r`** on the **focused pane**, with the **same guard as the existing `z` (zoom) shortcut**. Everything else is the lead's call.

## Behaviour
- Pressing `r` (exactly the key `r`, no Ctrl/Meta/Alt; Shift+R and caps lock are not `r`, like `z`) opens the reply dialog (`openComposer(session, pane)`, the same call as the Reply button) for the **focused pane** (`effFocused` in `MainArea`: the pane that has the focus ring; it starts from herdr's focus and follows the pane the owner clicks).
- Not handled (the key keeps its normal meaning, no `preventDefault`): the target is an `INPUT`, `TEXTAREA`, `SELECT`, a contenteditable, inside `.xterm` (a controlled terminal gets its keystroke), inside `.history-dialog` or a hidden cell (the existing `z` guard, shared); a dialog/backdrop is open (`.backdrop` exists: the reply dialog itself, settings, confirm, new session, ideas); the settings panel is open (`panelOpen`); the composer slot is already open.
- Nothing happens (no `preventDefault`) when the focused pane is not an agent pane (no Reply button: `status === undefined`), when no pane is focused, or when the pane is not mounted as a live cell (the dialog mounts inside the pane's `PaneTerminal`).
- Works in the grid and in the single/zoom view, at every width (an iPad with a hardware keyboard), also on the home/sessions screens it is simply not wired (no focused pane).
- On a match: `preventDefault()` (so the `r` is not typed into the freshly focused textarea); the dialog's existing focus logic does the rest (`Esc` closes, `Ctrl/Cmd+Enter` sends: unchanged).
- Discoverability: the Reply button gets `title="Reply (r)"` and `aria-keyshortcuts="r"`; README names the shortcut next to `z`.

## Implementation notes
- One shared pure guard in `web/src/mainstate.ts`: `plainKeyAllowed(e, key)` (the body of `zoomKeyAllowed` with the key as a parameter); `zoomKeyAllowed(e) = plainKeyAllowed(e, "z")` (behaviour unchanged) and a new `replyKeyAllowed(e) = plainKeyAllowed(e, "r")`.
- A pure `replyTarget({ focused, statusOf, live, composerOpen, panelOpen, dialogOpen }) => string | undefined` decides the pane; the `MainArea` keydown handler (next to the `z` one) only wires events to it.
- No new server code, no settings, no storage.

## Tests
- Unit: `replyKeyAllowed` table (`r` allowed; `R`, `z`, Ctrl/Meta/Alt+r refused; INPUT/TEXTAREA/SELECT/contenteditable/`.xterm`/`.history-dialog`/`.cell.hidden` targets refused; null target allowed); `zoomKeyAllowed` rows unchanged; `replyTarget` table (agent pane yes; no status, none focused, not live, composer/panel/dialog open: undefined).
- e2e (throwaway sessions, from a build copy; status-changing flips are fine now that the live service ignores `webui-test-*`): `r` on a focused agent pane opens the dialog on THAT pane with the textarea focused and no `r` typed into it; `Esc` closes; typing `r` in the textarea types it; with the terminal under control `r` reaches the terminal and no dialog opens; `r` on a plain shell pane does nothing; `r` with the settings panel open does nothing; the button carries `aria-keyshortcuts="r"`.
- Manual (owner): the shortcut on a real desktop browser and an iPad keyboard.

## Amendment A1 (2026-12-07, after the owner's first try)
Defect found by the owner: `r` only worked after clicking the pane HEADER ("lead"), not after selecting the pane by clicking its terminal body. Cause (to be confirmed in a real browser first): a click in the body focuses xterm's helper `<textarea>` (inside `.xterm`), and `plainKeyAllowed` refuses every INPUT/TEXTAREA/`.xterm` target. The e2e row `j` focused the pane by clicking its header, which hid it. Rules:
- In a pane whose `data-mode` is NOT `control` (read-only observe), nothing typed goes anywhere, so the terminal's helper textarea is NOT a typing target: `r` works there. Under control (`data-mode="control"`) the guard stays as is (the keystroke belongs to the terminal). All other refusals (real INPUT/TEXTAREA/SELECT, contenteditable, `.history-dialog`, hidden cell, open dialogs) are unchanged.
- xterm may consume the keydown (and stop its propagation) before a bubble-phase listener on `document` sees it: the `r` handler runs in the CAPTURE phase and calls `preventDefault()` AND `stopPropagation()` on a match, so xterm never sees that `r`.
- Scope: `r` only. `z` keeps today's behaviour (the owner may ask for the same later; say so in the report).
- Tests (TDD): the e2e rows click INSIDE the terminal body (not the header) of a read-only pane, press `r` -> the dialog opens on that pane; first run against the CURRENT build and confirm it FAILS; also: a controlled pane still gets the `r` in its terminal; the held-key swallow, the focused-pane choice and the other refusals still hold. The unit guard table gets the observe/control split.
