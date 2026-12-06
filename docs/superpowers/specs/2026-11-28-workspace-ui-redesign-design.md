# herdr-webui: workspace UI redesign

Date: 2026-11-28 · Status: Rev 3 (after builder check, a first review, and an independent Opus review), draft for approval · Size: project (client rebuild + one small server addition)
Supersedes the UI parts of `2026-11-28-herdr-webui-design.md` (goals 2, 3, 4, 5 as screens). Server, streams, auth and the security model of
that spec stay as they are.

## Intent and why

The first version is a page-by-page flow (sessions list, then pane list, then a separate terminal page) in a light/OS-theme style with the terminal in a small
box. The user wanted **the herdr CLI experience in a modern browser UI**: reference screenshot of the herdr TUI (a herdr TUI: a "spaces" list and an "agents" list on the left, the tab strip on top,
one big pane in the middle). Selecting a session, space, tab or agent on the left or top switches the main area to exactly that, so the user can look at
any agent or worker with one click, from any machine without a terminal.

## Goals

1. **One workspace screen** (no page flow): left sidebar, top tab strip, large main area, slim status bar.
2. **Left sidebar**, top to bottom:
   - *sessions*: every herdr session on the host (state dot, name, blocked-agent badge). Selecting one switches everything else to it. Stop (confirmed, typed name) is in a row menu.
   - *spaces*: the workspaces of the selected session (label, tab count, aggregated state dot).
   - *agents* with a `grouped | flat` toggle: every agent pane of the selected session as `Space · tab` + agent name + state dot; blocked agents sort first, then recently-done ones (the 10-minute window of `web/src/attention.ts`, reused), and blocked ones pulse ("needs you"
     replaces the old separate page). Shell panes (no agent) are not listed here, only in the grid.
3. **Top tab strip**: the tabs of the selected space, active tab filled, state dot per tab.
4. **Main area**:
   - A tab with **several panes is mirrored like the CLI**: the panes appear in herdr's real split layout (rectangles from the snapshot), each with a slim header (agent name, state pill, zoom, History, Take control). A single-pane tab shows no pane header (like the screenshot); its actions sit in the status bar / a small toolbar.
   - A tab with **one pane shows that pane big** in the whole area.
   - **Clicking an agent in the list shows that exact agent** zoomed to the full area with a "back to tab layout" button (zoom also works from any pane header, key `z`).
   - **Zoom and back are a layout change only**: the same xterm instance and the same stream stay alive (re-mounting would end control). Zooming closes the *other* panes' streams, never a controlled pane's.
   - Every pane opens **read-only** (observe) as before; "Take control" per pane, same lease rules, "Fit pane to this screen" stays a separate action.
5. **Status bar** (bottom, one line): selected session · space · tab, connection state, live streams `n/4`, and the controller state of the focused pane (observe/controlling).
5b. **Look**: modern dark theme matching the CLI feel: teal-black background, cyan accent, flat highlight bar for the selection, monospace chrome (system `ui-monospace` stack, no external fonts, CSP unchanged),
   terminals in the same font, no light theme for now. Subtle motion only (state pulse, hover).
6. **Phone**: the sidebar becomes a drawer, tabs scroll horizontally, the main area shows one pane at a time with a pane switcher (a multi-pane tab does not mirror on narrow screens).
7. **Selection is the URL** (`#/` opens the first running session's default tab, or an empty state listing the stopped sessions when none runs; `#/s/<session>` opens that session's default tab). These two resolve **once** with `location.replace` to `#/s/<s>/t/<tab>`, so a later tab switch in the TUI never moves the browser view. A route `t/<tab>/p/<pane>` whose pane has moved to another tab resolves to the pane's real tab: `#/s/<session>/t/<tab>` and `#/s/<session>/t/<tab>/p/<pane>` (zoomed). Reload and sharing a link keep the view. The old `#/s/<s>/p/<pane>` route still resolves (opens that pane's tab zoomed).

## Non-goals

- Browser selection never moves herdr's own focus or zoom (it must not disturb someone at the TUI). The browser keeps its own view state.
- No layout editing: no new space/tab/pane, no split resize, no rename, no "new"/"menu" buttons from the screenshot yet (spec milestone M3; they are omitted, not rendered dead).
- No light theme, no theming settings. No change to auth, streams, leases or the security rules.

## Constraints

- **Terminal size in a cell (blocker of the second review):** the server opens observe at 200 columns when no size is known, and herdr pads the frame to that width, so fitting the padded width would make a grid cell unreadable.
  The client therefore fits a cell to the frame's *used* width (rightmost non-blank column over the visible rows, minimum 80 columns) and the frame's height, letterboxed; it never crops. When a TUI is attached and the layout rect gives
  an estimate, the server may observe at that estimate (`hub.paneSize`). An e2e with a 2x2 split fixture asserts the text in a cell is readable (font >= 8px).
- Streams: the existing caps hold (4 live per connection, 16 global). A mirrored tab with more than 4 panes opens the first 4 live (herdr's focused pane first, only for the *first* live set; later tree pushes never reshuffle the live panes) and shows a placeholder (pane title and state, not an error) in the others. "Go live" on a placeholder swaps out the least-recently-focused live pane that is not controlled; it never takes a slot from a controlled pane. Hidden browser tab (Page Visibility) closes streams as today.
- Each pane cell is an xterm sized from the frame's width/height and scaled to fit its cell ("herdr owns the size, the browser follows"), never resizing the pty. Grid cells never go below an 8px font; a wider screen is then clipped inside the cell (use zoom to read it), zoom and single views scroll. Zoom scales the font up (capped at 1.6x), the rest is letterboxed.
- Single-pane or zoomed view opens one stream and closes the others of that tab.
- **One controlled pane per view**: taking control of another pane releases the first once the second control is confirmed (a refused second control keeps the first; keystrokes only ever go to the visible, focused pane, and a hidden controlled pane gets none) (keeps the spirit of the first spec's H1 in a grid). The focused pane (status bar, keyboard target, `ExtraKeys`) has a strong focus ring. The shortcut `z` only works when focus is outside an xterm (a controlled xterm receives the key); each header has a zoom button. One `ExtraKeys` row per view, bound to the controlled or focused pane.
- Input budget: the `term.input` rate budget in `ws-handler.ts` becomes per stream (sid) instead of per connection, so four live panes do not share one budget (first spec: per-pane budget). The `msgPerSec` cap of 200/s per connection stays on top; only open sids get a budget entry (no unbounded map). History: one slot in the store plus the pending (session, pane); answers that do not match it are dropped; history errors carry the pane in their ref; the 2 s history cooldown becomes per pane (opening another pane's history is not refused).
- Layout rectangles are proportions only. The server sends them relative to the layout `area` (`x - area.x`, `y - area.y`; the real data has area x=y=0 today, a test uses a non-zero area). For a headless session herdr's rects are not the real pty sizes, so the grid uses the rects' proportions and each terminal keeps its own frame size.
- Security rules of the first spec stay binding (OSC 52, links, titles sanitized, no innerHTML, paste strip, observe drops input, CSP). New text shown from herdr (tab/space/agent names) goes through the sanitizer.

## Approaches (user decided the first question; the build approach is my call)

| | Center view | Trade-off |
|---|---|---|
| **A. Mirrored tab, one big pane for single-pane tabs, agent click zooms (chosen by the user, 2026-11-28)** | herdr's split layout with up to 4 live panes, zoom to one | Closest to the CLI; needs the layout in the tree and several live streams; phones fall back to one pane |
| B. One pane at a time everywhere | single terminal, tabs/agents switch it | Simpler and phone-friendly; loses the CLI overview the user asked for |

How it is built (my calls, state them): keep the Preact + Vite client and the existing store/ws/term modules (streams, lease, hostile-output rules stay as they are); replace the shell
(`main.tsx`, `SessionList`, `SessionView`, `Attention`, `app.css`) with the workspace screen; the terminal component becomes reusable per pane (grid cell, zoomed, phone single).

## Server addition (backend lane, small)

In `src/shared/protocol.ts`: `TabNode.layout?: { width: number; height: number; focusedPane?: string; panes: { paneId: string; x: number; y: number; w: number; h: number }[] }` and `SessionTree.focusedTabId?: string`;
`PaneNode.agentName` is filled from the snapshot's `agents[].name` (it exists: `herdr agent start <name>`; the field was never mapped). Built in `hub.ts` from `layouts[]` (`area`, `panes[].rect`, `focused_pane_id`) and `focused_tab_id`; herdr's `zoomed` flag is ignored.
It is part of the tree notification, so a split or close in herdr updates the grid live (`layout.updated` is subscribed; `pane.focused` is not, so focus changes arrive with the 5 s re-read, which is fine because focus never moves the view).
Trust boundary: `tabId` is validated with `isTabId` (`^w[0-9A-Z]+:t[0-9A-Z]+$`); layout panes must exist in the tree; non-finite or negative rects are dropped. "Inconsistent" means: a pane missing from the tab, rects outside the area, or overlapping
rects. The client then falls back to an even grid of the tab's panes. Read-only data, no new actions, no new trust. Also in this lane: the per-sid input budget and the per-pane history cooldown (constraints above).

## Look: tokens taken from the reference screenshot

Page and sidebar background teal-black (about `#0a1418`), terminals use the same background through one token `--term-bg` (not the hard-coded `#000000` in `TerminalView.tsx`). Active tab: cyan fill with dark text. Selected sidebar row: muted slate-blue bar (not cyan). Section headers (`sessions`, `spaces`, `agents`) lowercase, cyan.
Sidebar about 26 monospace columns with a 1px divider. Agent row = agent `name` (else the title, else the kind) on the second line, `Space · tab` on the first, a state dot in front. The blocked pulse is disabled under `prefers-reduced-motion`.
Pane positions are set through a ref with `el.style.setProperty('--x', ...)` (CSP-safe, and `css.test.ts` forbids `style=` attributes). Zoomed terminals may grow to 22px font (1.6x of 14px; the normal cap stays 18px).

## Visual acceptance

The user judges the look. The builder takes real screenshots of the finished screens (sessions sidebar, 2x2 tab, single-pane tab, zoomed agent, phone width) with the existing
e2e Playwright harness and the controller compares them against the reference screenshot before reporting. The user has the last word on the look; expect one adjustment round.

## Impact on existing work

Replaced: session list/cards, session tree page, attention page, global CSS. Kept: ws/store/term/history modules, stop dialog (moved into the sidebar row menu), Take control / History / Fit logic.
Unit tests of replaced modules are rewritten in the same change (`route.test.ts`, `attention.test.ts`/`useAttention.ts`, `sessions.test.ts`); the rules of `css.test.ts` (pill classes, no inline styles, CSP, reduced motion) stay binding for the new `app.css`; its light-theme assertion is removed (no light theme). `store.test.ts` (history) and `hub.test.ts` (layout mapping) change too.
The recently-done ordering needs the trees of **all running sessions** followed in the background (`useAttention.ts` is rewritten to do that; `attention.ts` is reused as is), otherwise the ordering is empty after every session switch. The e2e harness gets a split fixture (2x2 panes) for the grid tests and screenshots.
The e2e suite uses selectors of the old pages (`li.session-card`, `a.pane-row`, ...): its login/stop/observe/control tests are updated to the new screen in the same change.

## My calls from the builder check (correct them while reading)

- Default view when the URL names no tab: herdr's `focused_tab_id` from the snapshot, else the first space's first tab. The browser only reads it, never sets it.
- Tab ids in routes are validated like pane ids (`isTabId`, same base32 pattern `^w[0-9A-Z]+:t[0-9A-Z]+$`) in `src/server/ids.ts`/route parsing.
- The layout field also carries `focusedPane` (from `layouts[].focused_pane_id`) so a tab with more than 4 panes opens that pane's stream first.
- State dots for a space or tab are rolled up on the client from the panes' statuses (not from herdr's `tabs[].agent_status`, so shell panes never count). They roll up as blocked > working > done > idle > unknown. The removed `#/attention` route redirects to the home view.

## Left to the builder

Component split, exact colours and spacing (tokens in `app.css`), icons (inline SVG or text), keyboard shortcuts beyond `z`, the layout-to-CSS function (percent rounding of rectangles,
gaps), the `grouped`/`flat` grouping details, transitions.
