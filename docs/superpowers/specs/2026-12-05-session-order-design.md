# Reorder the sessions in the sidebar

Status: design rev 2 (after an Opus design review and an Opus security review), awaiting the owner's approval. Date: 2026-12-05. Size: a small change.

## Intent
The sidebar lists sessions in an automatic order (blocked first, then running, then by name). The owner wants to put them in their own order, and once set, **it stays like that** (owner decision: "my order wins").

## Goals
- An **Edit order** mode in the sidebar's Sessions header: every row gets ▲ and ▼ buttons (44 px targets), **Done** leaves the mode, **Reset to automatic** clears the order. **No drag in the first version** (my call, from the review: the buttons are the accessible path anyway; drag adds touch/scroll/auto-scroll problems in the scrolling drawer; it can be added later if the owner misses it).
- The order is stored on the **server** (shared by all devices, like the palette and the alert delay).
- With an order set it wins completely: sessions in that order, blocked sessions do NOT float to the top (the blocked badge on the row and the "Needs you" view still show what waits). With no order set, the automatic order is exactly as today.
- Sessions that are not in the order (new ones) come after the listed ones, **sorted by name** (my call: sorting them by the automatic order would make them jump around when their blocked counts change). Names of sessions that no longer exist are dropped when the order is saved. The default route `#/` opens the first running session in this order.

## Non-goals
Drag and drop (later), ordering spaces/tabs/agents, per-device orders, groups, search.

## Design
- **Settings.** `settings.json` gets `sessionOrder: string[]` (empty = automatic), frozen like the rest. `parseSettingsFile` reads each key independently: an invalid order resets only that key (palette and delay stay), and a file that holds only `sessionOrder` is valid (the "no known key" check includes it). `readSettings` keeps the per-key result and only logs the one warning (today it throws the whole parse away on any warning: fixed with a test: a broken order next to a valid palette). Limits: at most **200** names, each passes `isSessionName`, duplicates dropped in the file parser (13 KB worst case, far under the 64 KiB file cap). An older server version drops the key on its next write (documented).
- **Message.** New strict ws message `{t:"settings.order", order: string[]}`: `Array.isArray` and `length <= 200` are checked BEFORE the elements, every element `isSessionName`, **duplicates refused** (`bad_request`, ref `settings`; the unparsable-message branch already routes `settings.*`). It does not use the 5/s per-connection settings budget: it has its own limiter **keyed by the browser fingerprint of the login** (2 per second, 30 per minute; reuse the prompt limiter's shape), because every accepted order is broadcast (13 KB) to every connection of every login. An order equal to the stored one sends nothing, writes nothing, audits nothing. Audit: `settings_change {key:"sessionOrder", count}`, never the list.
- **Client sorting.** `sortSessions(list, order)` builds a name -> index map; listed sessions by index, the rest by name; empty order = the old automatic sort. Callers: the sidebar and `nav.ts` (the default route: `resolveRoute` gets an `order` parameter; `Shell.tsx`, `nav.test.ts`, `shellstate.test.ts` change with it). `#/` waits until the first `settings` message has arrived (a `settingsLoaded` flag), so it never opens a session by the automatic order and then jumps.
- **Edit mode.** Rows render as plain divs (not links; the "⋯" menu is hidden) so a tap never navigates. The mode works on a **local draft**: incoming orders are ignored until Done (nothing moves under the owner's finger), the order is compared by joined names, and it has its **own status line** (the palette panel must not show "Saved" for an order change). Sends: the full order of the currently listed sessions (at most 200), **debounced ~400 ms after the last move and on Done**, and only while the session list is loaded and not empty (a transient empty list must never wipe the order). After a ▲/▼ the focus returns to the moved row's button (to the other button when one becomes disabled at the top or bottom); an `aria-live` line says "moved to 2 of 7".
- Client validates an incoming order (names, cap) before using it.

## My calls (owner may change)
Buttons only in v1; unlisted sessions by name; save after the last move (debounced), no Save button; stopped sessions and `default` are part of the order; the order is not stored in the browser; last write wins between two devices (single owner).

## Testing
Unit: settings parse (per key, only-sessionOrder file, limits, dedupe, garbage, old file), the store (persist, no-op, freeze, broadcast), protocol (length before elements, duplicates refused, extra keys), the limiter (per login, not per connection), `sortSessions` table (order, unknown names, unlisted by name, empty = old, blocked does not float), `resolveRoute` with an order and the settingsLoaded wait, the edit-mode state machine (draft vs incoming broadcast, debounce, empty list never sent, >200 capped), the audit line (no names). e2e: reorder with the buttons, reload, the order persists, a second page follows live after Done. Not testable here: the edit mode on a real phone.

## Left to the builder
Layout and wording of the edit mode.
