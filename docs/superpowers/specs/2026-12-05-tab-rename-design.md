# Rename a tab from the web UI

Status: design rev 2 (after an Opus design review and an Opus security review), awaiting the owner's approval. Date: 2026-12-05. Size: a small change.

## Intent
Renaming a tab today means asking an agent or using the herdr screen. The owner wants to do it directly in the web UI. The new name is herdr's own tab label: it shows up everywhere at once (the herdr screen, the agents, other browsers; the agents list and the page title already read labels fresh from the tree, and push alerts carry ids only).

## Goals
- A **pencil button** (✎, 44 px) on the active tab, and a double-click on the **active** tab's label on a desktop (the first click on an inactive tab navigates), replace the tab with an inline field showing the current name selected. **Enter** or ✓ saves, **Esc** or ✕ cancels. No long-press (iOS link-menu conflict).
- The field **stays open until the outcome is known**: success closes it, a failure keeps it open with the reason next to it, no answer within ~12 s shows "Not confirmed: check the tab" (a rename is idempotent, so no "unconfirmed" safeguard is needed).

## Non-goals
Renaming sessions, spaces or panes, undo, tab colours.

## Design
- **Label rules (shared normaliser, `src/shared/tablabel.ts`, used by the server AND the client's counter/maxlength).** The existing `sanitizeLabel` is only a display filter (it truncates at 80, does not collapse whitespace, keeps U+2028/2029, NBSP, soft hyphen and tag characters), so it is NOT used for this. `normalizeTabLabel`: refuse ill-formed text (lone surrogates) on the raw text; remove `\p{Cc}`, `\p{Cf}` and `\p{Co}` (ESC, C1, bidi, zero-width, and the invisible tag characters used to smuggle text to AI agents); replace every whitespace run (incl. U+2028/2029, NBSP) by one space and trim; refuse empty; refuse more than **40 characters (code points)**; refuse a label equal (case-insensitive, after normalising) to **another tab's label in the same session** (`exists`: scripts that find tabs by name must not be confusable). Shell metacharacters are accepted (documented: scripts must quote labels).
- **Protocol.** `{t:"tab.rename", session, tab, instance, label}` (strict: `isSessionName`, `isTabId`, `instance` as in `pane.history`, `label` a string of at most 200 raw characters) and a new reply `{t:"tab.rename.result", session, tab}` on success. Errors are `error` with `ref:"tab:<session>/<tab>"` built only from validated ids (also in the unparsable-message branch, like `promptRef`), using existing codes only (`bad_request` for empty/ill-formed/too long, `exists` for a duplicate, `not_found`, `limit`, `failed`); the client store routes the `tab:` ref to the field, not to a page banner. The label is never echoed.
- **Server gates, in order.** logged in; strict parse; normalise; one rename in flight per connection; per-login budget keyed by the browser fingerprint (**10 per minute, 1 per second**) plus a **global 30 per minute** (the prompt limiter's shape); `hub.tabExists(session, tab, instance)` (a copy of `paneExistsImpl`: the tree has the tab and the instance matches) and the duplicate check against the current tree; then herdr's socket method `tab.rename {tab_id, label}` through `requestOnce` (10 s timeout; herdr's codes are mapped inside the hub, `ERROR_CODES` is not widened). An unchanged label sends nothing. Amplification is small: one rename gives one `tab.renamed` event, one coalesced snapshot re-read, one tree push to that session's subscribers.
- **Audit.** `tab_rename {session, tab, chars, result}` with the fingerprint, never the label; `label` is added to the audit deny list as insurance; limit refusals are not audited per message.
- **Inline field.** It replaces the link (an `<input>` inside an `<a>` is invalid) as a `<form>` (Enter submits); ✓/✕ use `onPointerDown preventDefault` (so iOS's blur does not eat the click); blur outside the form cancels; `font-size >= 16px`, `enterkeyhint=done`, `autocapitalize/autocorrect off`, focused **synchronously in the pencil handler** (iOS opens the keyboard only inside the gesture); Esc calls `stopPropagation` (the drawer's and the row menu's document listeners must not react). The draft is seeded once and never bound to the tree label: a tree push (status changes, or another client renaming the same tab) does not overwrite what the owner types; Save then overwrites (last write wins, single owner); if the tab disappears, the instance changes or the route changes the field closes with a notice. The terminal never takes focus while the field is open (`terminalMayFocus()` is also false then: the two `term.focus()` calls in `PaneTerminal`). One muted line under the field: "Scripts that find tabs by name use this name."
- **Spike first (plan task 1, throwaway session only, `--session` explicit):** confirm the socket method name and params, herdr's own label limit and its answer to an empty label, that **tab ids are not reused** within a server (a create/close loop; if they ARE reused the message also carries `from` = the label the client showed and the server refuses `not_found` on a mismatch), that `tab.renamed` arrives, and herdr's error code for a missing tab.

## My calls (owner may change)
Pencil on the active tab plus double-click; 40 code points; duplicates in the same session refused; last write wins when two clients rename the same tab; a hint line about scripts.

## Things to know
Renaming a tab that a script finds by its label (for example the team scripts) can break that script: rename those on purpose only. A label is a 40-character text channel into every agent that reads tab labels; the normaliser removes invisible characters, but the visible text is the owner's own.

## Testing
Unit: the normaliser table (U+2028, NBSP, lone surrogates, tag characters, ESC, bidi, 40/41, duplicate case-insensitive), protocol strictness, gates and their order, `hub.tabExists` against a fake herdr, the code mapping, budgets (per login, global), one in flight, the audit scan (the label never in any audit line, frame or console), the field state machine (result, error, 12 s timeout, tab gone, tree push during edit, double tap), the focus guard (`terminalMayFocus`). e2e (throwaway session): rename from the page, a second page follows, `herdr tab list` shows the new name, an empty and a duplicate label are refused. Not testable here: the iOS keyboard and the ✓ button, horizontal scrolling of the tab strip on a phone, double-width characters in herdr's tab bar.

## Left to the builder
Layout of the inline field in the tab strip, wording.
