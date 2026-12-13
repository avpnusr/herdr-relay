# UI declutter [lc46] (design)

Status: built; the choices inside each part are listed under Decisions.
Source: the owner's look at the UI (screenshots of a throwaway copy, desktop 1400x900 and phone 390x844) found that the clutter comes from repeated patterns, not from too many functions.
**Rule for every part: no function is removed.** A control that moves stays reachable with the same behaviour; an element that is hidden is hidden only where it shows the same thing a second time.

## Parts

### U1 Pane header diet (`PaneHeader.tsx`, `PaneTerminal.tsx`, `app.css`)
- One bright (`primary`) button per pane, chosen by state: **Reply** is primary when the pane is `blocked` or `done`; otherwise no button is primary. **Take control** stays visible but is a normal (quiet) button.
- Directory chip, rows chip (the tail/whole toggle) and **Zoom** / **Back to tab layout** move into a "⋯" pane menu (a popover anchored under the button; Escape or a press outside closes it; the same `useDismiss` the session menu uses). The menu shows the directory as a text line, the rows chip as the toggle button it is now, and Zoom. A double click on the header (not on a button) zooms like the Zoom button; the `z` key stays.
- Visible in the header: dot, name, state pill, Take control / Release (+ Take over, Fit, Paste, Copy while they apply today), History, Reply, "⋯". The pill and the container-query rules that hide chips at narrow widths stay as they are, so a narrow cell keeps working.
- Test ids stay: `take-control`, `pane-history`, `pane-reply`, `pane-zoom` (now inside the menu), `pane-size` (inside the menu), plus new `pane-menu` (the button) and `pane-menu-body`.

### U2 Phone chrome (`MainArea.tsx`, `ExtraKeys.tsx`, `StatusBar.tsx`, `shellstate.ts`, `app.css`)
- On a phone with a pane switcher (more than one pane) the pane header does not repeat the name, dot and pill the active switcher chip shows: on narrow screens `.cell-head-single` hides them when the switcher is shown (CSS keyed on a class on `.main-area`). With one pane (no switcher) the header keeps them.
- `ExtraKeys` render nothing while no pane is under control (`enabled === false`); with control they appear as today. (Read-only they did nothing.)
- Status bar on a phone is one line: `where` (shortened), the connection state (the text stays as the live region; on a phone a small dot + sr-only text), streams, and the control state; the usage chips stay on their own line only if there are any. The status-bar `where` no longer repeats a space that has the session's name: `herdr-relay · build` instead of `herdr-relay · herdr-relay · build` (rule in `statusBarText`, unit test).

### U3 Sidebar (`Sidebar.tsx`, `nav.ts`, `shellstate.ts`, `app.css`)
- Agents: one line per agent. Grouped: `<tab> <role>` with the tab dimmed (no separator character: the accessible name reads "tab role"). Flat: `<space> · <tab> · <role>`. Same links, same `agent-row` test id.
- The `spaces` section is hidden when there is exactly one space and its label equals the session name; the agents group heading is hidden under the same rule.
- The foot (activity, settings, log out, log out all) is pinned to the bottom of the sidebar; the middle scrolls. On a phone drawer the foot is always visible.
- The session "⋯" menu opens as a popover over the list (absolute, no list push-down), not inline. `order-edit` (Reorder) stays in the section head: moving it would cost the order flow more than it saves.

### U4 Settings in four tabs (`SettingsPanel.tsx`, `panelstate.ts`, `app.css`)
- A tab bar (`role="tablist"`) under the header: **Look** (Appearance, Text size, Background), **Alerts** (Alerts for the lead agent, Snooze, Wait before alerting, Quiet hours), **Quota** (usage readouts Claude/Ollama/Radius, usage-limit alert, Pause agents near the quota limit), **Replies** (Quick replies). One tab is shown, the others are not rendered. Test ids `settings-tab-look|alerts|quota|replies`.
- A section request (`openPanel("usage")` from a status-bar meter, `openPanel("notifications")` from the alert chip) selects the tab that holds that section and scrolls to it. The first tab is Look; the last chosen tab is not stored.
- Snooze sits right under the Alerts toggle on the Alerts tab (it is the one wanted quickly). The alert chip in the status bar already opens it. No "?" fold for help text: four short tabs make the notes cheap, and a fold on 20 controls would be new clutter.

### U5 Dialogs (`TeamPicker.tsx`, `NewSessionDialog.tsx`, `ScrollHistory.tsx`/`scrollhistory.ts`, `app.css`)
- Team picker: the three questions (job, touches, length) are compact inline chip rows instead of three tall radio lists; the suggestion line stays; the role chips sit in a `<details class="team-roles-fold">` whose summary reads `Roles (n): a, b, c` and is **open** when the owner has touched a role and closed otherwise. Same test ids.
- History bar on a phone: the note gets its own full-width line below the buttons (it is cut to "N." now).

### U6 History Screen refresh (`scrollhistory.ts`, `ScrollHistory.tsx`) — lead
- Measured: herdr takes about 3.3 s for the text-format read of a pi pane, and the Screen view re-requested it every 3 s, so the pane was read nearly continuously. When the last reply was the plain-text fallback (`note: "text"`) the view no longer auto-refreshes; the Refresh button stays. Coloured (ansi) views keep the 3 s refresh.

## Decisions (lead)
1. Zoom into the menu, size chip into the menu: they are the two things a person reads once, not every second.
2. Reply is the primary button only when it is the likely next action (blocked, done).
3. Tabs over accordion: a hidden section is not rendered, so the panel stays short and no collapse state needs saving.
4. The sidebar `order-edit` link stays where it is (cost > gain).
5. All of it is CSS and view code on the client: no protocol, no server, no new dependency.

## Test plan
- Pure rules get unit tests in `web/src/*.test.ts`: header primary rule, status bar where dedupe, space-hide rule, agent line text, settings tab for section, history refresh rule.
- Components are covered by the e2e files that already drive them; the ones that click a moved control get updated (`tests/e2e/ui.test.ts`, `lifecycle.test.ts`, `settings.test.ts`, `snooze.test.ts`, `push.test.ts`, `usagealert.test.ts`, `textsize.test.ts`, `quickreplies.test.ts`, `background.test.ts`, `team.test.ts`, `order.test.ts`, `reply.test.ts`, `historysearch.test.ts`, `container*.test.ts`).
- The lead looks at screenshots (desktop + phone) after each part.
