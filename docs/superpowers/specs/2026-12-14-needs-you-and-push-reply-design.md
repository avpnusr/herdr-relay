# Needs-you from the server, and a push tap that opens Reply [lc47]

Date: 2026-12-14. Status: approved and built.
Left out on purpose (the owner's call): the last agent message inside the Reply box It stays an open idea.

## Intent and why

A push tells you an agent waits or finished. You tap it and want to answer. Two things get in the way today:

1. **The "needs you" list is built in each browser** (`web/src/attention.ts`). A blocked pane is always listed, but a *done* pane is listed only if that browser saw it turn done, and the list shows no age. A phone opened from a push has seen nothing, so the done work is missing, and there is no "done 12 min" or "blocked 47 min" to tell old from new.
2. **A push tap opens only the tab.** The push payload already carries session, tab and pane (`src/server/notify.ts`, `buildPayload`), but `web/public/sw.js` drops the pane, so you find the pane and press Reply yourself.

## Goals

- **N1.** Every agent row shows how long its agent has been in its current state, and the "needs you" list is the same on every device: blocked panes, plus panes that turned `done` within the window (10 minutes, `DONE_WINDOW_MS`), as seen by the **server**.
- **N2.** Tapping a push opens that pane's Reply box directly, in the running app or from a cold start.

## Non-goals and anti-goals

- No last-message view in the Reply box (the owner's call).
- No new message type, no new file, no new dependency. The state times live in server memory; after a service restart they are unknown (see N1 below).
- The tap never carries text, only ids. A tap never sends anything: it only opens the box.
- No change to what a push says, to alert timing, quiet hours, snooze or the activity feed.
- No change to `quotaGuard` or any other setting.

## Constraints

- Container sessions: their herdr server is adversarial and the tree is hardened (`hardenTree`). The time is stamped by **our** hub after hardening, never read from the herdr snapshot, so a container cannot forge it. `hardenTree` builds each pane from a fixed list of fields, so a raw `since` from a container is already dropped; a test pins that.
- All herdr-supplied text stays text nodes; ids are validated with the existing id rules (`isSessionName`, `isTabId`, `isPaneId`) on both ends.
- The server stays the authority: the Reply box still goes through the existing gates (`promptGate`, status rules).
- No `style` attributes (CSP). Every existing test id stays.

## Approaches (chosen: A)

- **A. The hub stamps the time on the pane (chosen).** When the hub sees a pane's status change, it stores `since` (server epoch ms) on that `PaneNode` and sends it with the tree it already sends. No new message, no extra traffic: the tree JSON only changes on real transitions, so `treeJson` dedupe still works. Cost: in memory only; a pane that is already `done` when the service starts has no age and is not listed (today's rule, now the same on every device).
- **B. Use the activity feed.** Survives restarts but only records lead-pane alerts and drops rows under its brakes; workers would be missing. Rejected.
- **C. Like A, saved to a file.** Survives restarts but adds a file to protect for a rare case. Rejected.

## N1 design

**Server (`src/server/hub.ts`, `src/shared/protocol.ts`):**
- `PaneNode` gets an optional `since?: number` (epoch ms, server clock). Set only on agent panes (those that have a `status`).
- The hub keeps its own small map per watcher, `paneSince: Map<paneId, { status, gen, since? }>`, **not** `w.tree` (the tree is cleared on every disconnect). After the hub builds and (for containers) hardens the new tree, and **before** `JSON.stringify` / the `treeJson` dedupe, it compares each agent pane with that map and writes `since` into the tree it is about to send (mutating the new tree in place is fine):
  - same pane id **and same `gen`**, same status: keep the old `since`;
  - same pane and gen, new status: `since = now()`; a pane (or a changed `gen`, i.e. a reused id) that appears while the map already exists: `since = now()` too;
  - the **first tree of an instance** (service start, herdr restart detected by the instance change): the map is empty, so **no `since`** (unknown), nothing old is invented. The map is cleared on an instance change and kept across a disconnect/reconnect of the **same** instance (so a pane blocked for 40 minutes keeps its age after a socket hiccup);
  - a pane that vanished or whose `status` becomes `undefined` (agent exited, now a shell) leaves the map and carries no `since`.
- `unknown` never stamps and never changes an existing `since`: blocked -> unknown -> blocked keeps the old time (a transient glitch is not a new state), as the alert watcher also ignores `unknown`.
- Host sessions: the first tree of an instance is byte for byte as today; only later trees gain `since` after a seen transition. Existing host tests that compare a later tree with a fixture are updated where needed.
- The stamp is a pure function `stampSince(prev, next, now)` in its own small module with unit tests (including the restart case, a flapping pane, a vanished pane, `unknown`).
- `hardenTree` needs no change (it whitelists pane fields, so a container's raw `since` never gets through); a test pins this. The stamp runs after hardening. The client treats a `since` that is not a finite non-negative number, or lies in the future by more than a small slack, as unknown.

**Client (`web/src/attention.ts`, `useAttention.ts`, `nav.ts`, `Sidebar.tsx`, `paneheader`/pane chip if useful):**
- The list is a pure filter of the trees: blocked, plus `done` with `since` inside the 10-minute window. The browser-side `updateDoneSince` bookkeeping goes away (the function and its tests are removed; nothing else uses it).
- Age is `serverNow() - since` using the existing clock offset (`web/src/clock.ts`), shown as "12 min" / "2 h 5 min" in the agent row's tooltip-free text (a dim suffix, one line, no wrap on phone), for `blocked`, `done` and `working`.
- A pane with no `since` shows no age and, if `done`, is not in the list (blocked panes are always in the list, with or without age). So right after a service restart a done pane stays unlisted until its next transition: the owner's accepted trade-off of approach A.
- The sort contract stays (blocked by session and pane order, then newest finished first, then tree order); `agentRows` takes the recent-done rank from the same items, and only `Sidebar` adds the age suffix. One shared ticking `now` (the existing `useNow`/attention tick, an implementation choice) re-renders the ages; ages are clamped at 0. The clock offset (`clock.ts`) may not be known before the first `usage` frame: the first render then uses the device clock, which is fine.

## N2 design

**The tap.** `sw.js` `notificationclick` builds `#/s/<session>/t/<tab>?reply=<pane>` when the push data carries valid ids (the `data` object gets `pane` next to `session` and `tab`; `okId` checks all three). Cold start: `openWindow("./" + hash)`; a running window: `postMessage({type:"hw-open", hash})` as today. The hash cap in `openHashOf` rises from 200 to 512 (percent-encoded ids are longer).

**One-shot marker, not a route.** `parseRoute` accepts the optional `?reply=<pane>` on the tab route (pane by `isPaneId`; anything else is ignored: the plain tab). The Shell, the first time it sees it (boot or `hw-open`), moves it into a module signal `pendingReply = { session, pane, at }` and replaces the hash with the plain route at once (and updates the Shell's own hash state, so no stale comparison). Redirects (`resolveRoute`, `RedirectGate`) therefore never see or lose it. A newer tap replaces the pending one.

**Who consumes it.** `MainArea` (not Shell/nav), because the Reply dialog is rendered inside the pane's own `PaneTerminal` and only live cells have one. The consumer waits for the first **real** tree of that session (state `running`) and then:
- the pane must exist in it and be an agent pane. The tab comes from the **pane**, not from the push's tab (a stale tab id does not matter). If not, or if no real tree arrives within **20 seconds** of `at`, the marker is dropped silently (a session that starts 20 minutes later never pops a box open);
- it makes the pane live exactly the way a click on its agent row does today (zoom to that pane, which the e2e suite already pins as "clicking an agent row zooms that exact pane"), then
- by the pane's status:
  - **`done` / `idle`:** opens the Reply box for it (`openComposer`, the same call as the button);
  - **`blocked`:** the Reply box refuses blocked panes by design (answering a permission prompt blind is unsafe), so the tap **only zooms the pane** and no box opens (decision of the owner, see below);
  - **`working`:** same as the Reply button today (the box opens; Send is refused while the agent works).

**Stale pushes.** The payload has no instance or `gen`, so a very old push after a herdr restart could point at an id that a different agent now holds. Accepted: the box shows the pane's label, the existing gates still run on send, and adding an instance to the payload is out of scope (the payload stays as it is).

## Tests

- Unit: `stampSince` (first tree, same-instance reconnect, gen change, `unknown`, status `undefined`, instance change); `hardenTree` drops a raw `since`; protocol validation of `PaneNode.since` if the client validates trees; `attentionItems` with `since`; age text; route parse of `?reply=` (valid, bad id, wrong shape); `sw.js` click for tab+pane, missing pane, bad ids; `openHashOf`.
- Mutation check: each rule (no stamp on first tree, the window, the future-slack drop, the pane-id check) is shown to fail when removed, with a positive control.
- E2E (harness): a done pane that a second browser never saw turning done appears in its list; the age renders; opening `#/s/S/t/T?reply=P` opens the Reply box for a done P once and strips the marker; a blocked P only zooms; a bad or missing pane opens nothing; a marker whose session never gets a real tree expires.
- Docs: wiki pages "Sessions and the pane grid" (agent rows, "needs you"), "Notifications and activity" (tap opens Reply), "Replying to agents".

## Left to the implementation

The age wording and where exactly the dim suffix sits in the agent row, the slack value for a future `since` (client side), the file split of the pure helpers, and the exact hash-rewrite mechanics. The 20 second expiry and the 512 character cap are my calls.
