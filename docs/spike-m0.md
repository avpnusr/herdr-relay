# M0 spike results (herdr 0.9.5, protocol 22, Linux)

Run 2026-11-28 against throwaway sessions `webui-test-<id>` only (never `default` or `myproject`); all of them were stopped and deleted afterwards.
Probe script: `scripts/m0-probe.mjs` (`size`, `takeover`, `osc`, `scroll`, `backpressure`; refuses any session not named `webui-test-*`).
A human was not available: the TUI was driven through a pty (a Python harness running `herdr --session X` at 160x50 and typing into it), which is the same
keyboard path a person uses. Anything that needs eyes on a real TUI says "not verified (needs human)".

## 0. Setup facts (not on the verify list, but every later task needs them)

- **Start a throwaway server headlessly:** `setsid herdr --session webui-test-$RANDOM server >log 2>&1 </dev/null &`. It prints `api socket: <path>` and keeps
  running after the starter exits. Socket: `~/.config/herdr/sessions/<name>/herdr.sock` (JSON API) and `herdr-client.sock` (used by `terminal session`).
  `{"id":"1","method":"ping","params":{}}` answers `{"id":"1","result":{"type":"pong","version":"0.9.5","protocol":22,"capabilities":{...}}}`.
  A fresh server has no workspaces; `herdr --session X workspace create --cwd /tmp --label L --no-focus` makes the first pane.
- **Environment trap:** processes inside a pane inherit `HERDR_SESSION`, `HERDR_SOCKET_PATH`, `HERDR_PANE_ID`, `HERDR_ENV`, ... A test or the app run from such a
  pane would silently talk to the *outer* session. Always spawn `herdr` with an allowlisted env (spec already requires it) and tests must unset all `HERDR_*`.
- **`--session <name>` before the subcommand** is accepted by every command tried: `pane list`, `workspace list`, `api snapshot`, `status --json`,
  `terminal session observe|control`, `session stop`, `server stop`. `herdr --session X session stop X --json` works.
- **IDs are base32, not decimal:** workspaces `w1..w9,wA,wB,...`; panes `w1:p1..p9,pA,pB,pC,pD,pE,pF,pG,pH,pJ,pK,pM,pN,pP,pQ,pR`; tabs `w1:t1..tA,tB,tC`
  (Crockford alphabet: digits + uppercase minus I, L, O, U). Counters are never reused inside a session (gap `w1:p4` after closing it). Patterns:
  `^w[0-9A-Z]+$`, `^w[0-9A-Z]+:p[0-9A-Z]+$`, `^w[0-9A-Z]+:t[0-9A-Z]+$`. Each pane also has `terminal_id` (`term_<14 hex>`): it is **new after a server
  restart while `pane_id` stays the same**, so use `terminal_id` as the instance identity (H1 in the spec).
- **`session.snapshot`** (socket method, params `{}`) returns `{id,result:{type:"session_snapshot",snapshot:{version,protocol,focused_workspace_id,focused_tab_id,
  focused_pane_id,workspaces[],tabs[],panes[],agents[],layouts[]}}}`; `herdr api snapshot` wraps the same object.
  - `workspaces[]`: `workspace_id, number, label, focused, pane_count, tab_count, active_tab_id, agent_status`
  - `tabs[]`: `tab_id, workspace_id, number, label, focused, pane_count, agent_status`
  - `panes[]`: `pane_id, workspace_id, tab_id, terminal_id, cwd, foreground_cwd, focused, agent_status, revision, terminal_title, terminal_title_stripped, scroll:{offset_from_bottom,max_offset_from_bottom,viewport_rows}` (plus `agent` when an agent is present)
  - `agents[]`: `agent, agent_status, pane_id, tab_id, workspace_id, terminal_id, cwd, foreground_cwd, focused, revision, state_change_seq, terminal_title, terminal_title_stripped`
  - `layouts[]` (one per tab): `workspace_id, tab_id, zoomed, focused_pane_id, area:{x,y,width,height}, panes:[{pane_id,focused,rect:{x,y,width,height}}], splits:[{id,direction:"right"|"down",ratio,rect}]`
  - `agent_status` is one of `idle working blocked done unknown`.
  - Test aid: `herdr --session X pane report-agent <pane> --source s --agent claude --state working|blocked|idle|unknown` simulates an agent (a first `idle` shows as `done`).
- **Panes need no TUI:** with no client attached, a server created from `server` still runs shells, so everything above is testable headlessly.

## 1. Does `control` at the current size change anything; does `observe` resize; does a controller block the TUI keyboard?

observed:
- `observe` never changes the pty, whatever `--cols/--rows` (200x60 on a 119x40 pty: pty stayed `40 119`). Its frame is the pty screen cropped/padded to the requested
  size, top-aligned, no reflow (an 18-row pane observed at 30 rows shows the same 17 lines and blank rows below). Without `--cols/--rows` it renders 120x40, unrelated to the pane.
- `control` **always** sets the pty to `--cols/--rows`; without them it uses **120x40** (pty `40 119` became `40 120`). `control` with exactly the current pty size changes nothing.
- The exact pty **rows** are in the snapshot (`panes[].scroll.viewport_rows`). The pty **cols are in no API field** (not in the snapshot, `pane get`, `pane layout`, nor the frame).
  Measured relation with a TUI attached at 160x50 (layout area 134x49): single-pane tab: cols = `rect.width - 1`, rows = `rect.height`; tab with several panes:
  cols = `rect.width - 3`, rows = `rect.height - 2`; a zoomed pane: 131x47 = `area.width - 3` x `area.height - 2` while `layouts[].panes[].rect` keeps the unzoomed rect. Headless (no TUI)
  the ptys are **not** resized to the rects at all (a split-created pane keeps the size it had), so rect-based math is wrong there.
- Release: with a TUI attached the pty snaps back to the TUI's size when the controller exits (`control 70x15` then SIGTERM or `terminal.release`: `15 70` during, `49 133` after,
  also for a pane in a hidden workspace). Headless it **stays** at the controller's size (`15 70` two seconds later).
- Active controller vs TUI keyboard: **not blocked**. With a controller open on the TUI-focused pane, keys typed into the TUI (pty harness) reached the pane
  (`TUIKEY-B-during-control` was executed), interleaved with controller input. Not verified (needs human): what a person sees in the TUI while the pty is resized by the browser.

decision:
- Take control sends `--cols`/`--rows` from the snapshot: rows = `viewport_rows`, cols = layout estimate above (`width-1` single pane, `width-3` otherwise; zoomed: `area.width-3`). The estimate can be a column off, so an
  explicit "Fit pane to this screen" stays a separate audited action and "Take control" is documented as "may shift the pane by a column; restored when you release if a TUI is attached".
  Never run `control` without `--cols/--rows`. Observe is spawned at the estimate too (any size is harmless).
- Spec statement "control at the current size changes nothing" holds only when the size is exact; Task 7 must pass clamped integers and must not omit them.

## 2. What if the bridge's stdout is not read?

observed (`backpressure`): observer child with stdout paused for 30 s while the pane ran `yes | head -c 50000000` (50 MB). The pane finished normally (12.6 s, 14.3 s in a first run; 10.0 s
with no bridge attached at all, so only a rendering-time difference) and `pane read` advanced, so herdr does **not** stall the pane. After resuming, the child was still alive and delivered only
3 frames / 5.5 kB (`seq 1/full, 2/delta, 3/delta`, contiguous, 100x30): herdr coalesces while the reader is slow instead of buffering 50 MB. Not observed: any `terminal.closed` for a slow reader.

decision: keep the spec's design (never pause child stdout; kill/respawn the child above the 1 MB WebSocket high-water mark). The risk of an unbounded herdr-side queue is not present; the bound that matters is our own WebSocket buffer.

## 3. Auto-start of stopped sessions; headless start; does `systemd-run --user --scope` keep it alive?

observed:
- Stopped session: `herdr session stop X --json` returns `{"session":{...,"running":false},"stopped":true}`. `session list --json` then still lists it with `running:false` and the same `socket_path`.
- Against a stopped session `status --json` (`"server":{"status":"not_running"}`, rc 0), `pane list`, `workspace list`, `api snapshot` (JSON error `server_not_running`, rc 1) and `server stop` (rc 1) **do not start a server**
  (`session list` stayed `running:false`, no socket file appeared). `terminal session observe|control` exits rc 1 with stderr `failed to connect to server: No such file or directory ... Is herdr server running?`
  (and creates only `herdr-client.log`). No auto-start for any command tried, including `session list`.
- A stopped session can be started headlessly with `herdr --session X server`; it **restores the previous workspaces, tabs and panes from `session.json`** (same pane ids, new `terminal_id`s, fresh shells).
- Direct child of a service: when the unit was stopped (`systemctl --user stop`), the server died with it (`running:false`). Started through `systemd-run --user --scope --unit=<n> -- /abs/path/herdr --session X server`
  from inside that service: the server **survived** stopping the service, also with `-p NoNewPrivileges=yes` on the service. The scope is removed when the session is stopped. `herdr` must be an absolute path (units have no `~/.local/bin` in PATH).

decision: session start is feasible in M2 as `systemd-run --user --scope --unit=herdr-webui-<name> -- <herdrBin> --session <name> server` (one start per request, name validated); `NoNewPrivileges` may stay in the unit. M1 still leaves "start" out.
The app may treat every CLI/`observe`/`control` failure on a stopped session as "stopped" without fear of side effects.

## 4. Scrollback and copy; does a controller's scroll move the TUI view?

observed (`scroll`, 300 lines of `seq`):
- Frames are screen renders, not a byte stream: first frame `full:true` (clear + full repaint), later `full:false` deltas; there is no scrollback in the frames.
- `pane read <pane> --source recent --lines 1000` returns the scrollback as text (302 lines for 300 printed + prompts); `--source visible` only the screen. `--format ansi` keeps colours.
- `observe` has no stdin, so it cannot scroll. A controller's `{"type":"terminal.scroll","lines":10,"direction":"up"}` works and yields a delta frame; the **scroll offset is a property of the pane**:
  snapshot `scroll.offset_from_bottom` became 10, a new observer joining afterwards got a first frame already scrolled (lines 262..), and the offset **stays 10 after the controller exited**.
  The socket method `pane.scroll {pane_id, offset_from_bottom: 0}` resets it (verified).
- Therefore a browser controller's scroll moves the TUI user's view. Not verified (needs human): how the TUI looks while scrolled.

decision: in observe mode xterm.js shows the live screen only; "History" uses `pane.read` (`recent`, `ansi`) in a separate read-only view. Copy works on xterm's own selection (screen text) and for history on the read text.
(Update 2026-12-05: the History button now opens the scrollable history view - `pane.read` with `recent_unwrapped` / `ansi`, 3000 lines, SGR colours only - see [the design](superpowers/specs/2026-12-04-scroll-history-design.md).)
In control mode do not forward wheel scroll as `terminal.scroll` by default; if the browser scrolls, call `pane.scroll {offset_from_bottom:0}` on release/take-over so the TUI user is not left scrolled (Task 7/M2).

## 5. `--takeover` semantics

observed (`takeover`): only one controller per pane. A second plain `control` gets `{"reason":"terminal attach failed: terminal <id> already has an attached client; retry with --takeover","type":"terminal.closed"}` on stdout and **exits 0** with no frames. `--takeover` replaces the
first controller, which receives `{"reason":"terminal attach taken over","type":"terminal.closed"}` and exits 0. Observers coexist with a controller and are not disturbed by a takeover (still streaming).
The TUI client is **not** an "attached client" for this purpose: `control` without `--takeover` succeeds while the TUI shows that pane, and `--takeover` does not remove or block the TUI; its typing keeps working.
Not verified: conflict with `herdr terminal attach <id>` / `herdr agent attach` (those are the other "attached clients" the message refers to).

decision: the server's single-controller lease (spec) stays the first line (browser vs browser); on spawn failure map `terminal.closed` with reason containing `already has an attached client` to a "controlled elsewhere" error and offer "Take over" (`--takeover`) only on an explicit user action, with an audit entry.
A kicked controller shows `terminal attach taken over` as the close reason: treat it like demotion to observe.
Input protocol (verified): stdin lines `{"type":"terminal.input","text":"..."}` or `{"type":"terminal.input","bytes":"<base64>"}` (not both), `terminal.resize {cols,rows}`, `terminal.scroll {lines,direction}`, `terminal.mouse`, `terminal.release` (answers `terminal.closed {"reason":"detached"}`, exit 0).
Bad input lines are reported on **stderr** (`terminal session control input ignored: ...`) and do not end the stream.

## 6. `events.subscribe` names; socket file of a stopped session

observed:
- `events.subscribe` params `{"subscriptions":[{"type":"pane.created"},...]}` answer `{"id","result":{"type":"subscription_started"}}`, then one JSON line per event: `{"data":{...,"type":"pane_created"},"event":"pane_created"}`.
  Subscription types are dotted (`workspace.created|updated|metadata_updated|renamed|moved|reordered|closed|focused`, `worktree.created|opened|removed`, `tab.created|closed|focused|renamed|moved`,
  `pane.created|closed|updated|focused|moved|exited|agent_detected|output_matched|agent_status_changed|scroll_changed`, `layout.updated`); stream `event` names are underscored (`pane_created`, `layout_updated`, `workspace_renamed`, ...).
  Seen live: `pane_created` + `layout_updated` + `pane_updated` (title) on split/tab create, `workspace_created` + `tab_created` + `pane_created` + `layout_updated` on workspace create, `workspace_renamed`, `pane_closed`, `workspace_closed`, `tab_created`, `pane_agent_detected`.
- **Agent state changes have no global event.** Only `{"type":"pane.agent_status_changed","pane_id":"<id>"}` (pane_id required; `*`/empty fail; an unknown pane makes the whole subscribe fail with `pane_not_found`) emits
  `{"event":"pane.agent_status_changed","data":{agent,agent_status,pane_id,workspace_id}}` (dotted name). `pane.updated`/`workspace.updated` stay silent for it. A new agent in a pane fires global `pane_agent_detected`.
- When the server stops the subscription socket is simply **closed**, with no final event. No `events_lost` event exists in the bundled schema (`herdr api schema --json`); a lagging subscriber is not observed.
- Stopped session sockets: after a clean stop no `herdr.sock` / `herdr-client.sock` remains (only `session.json`, `herdr-server.log`, `session-snapshots/`). After `kill -9` of the server both **stale socket files remain**,
  `session list` reports `running:false`, connecting gives `ECONNREFUSED`, and `session delete` still works.

decision: Task 6 subscribes to the global types (workspace/tab/pane created|closed|updated|renamed|moved, layout.updated, pane.agent_detected) plus one `pane.agent_status_changed` per pane in the snapshot (re-subscribe on pane create/close), and
also re-reads the snapshot on a slow timer (about 5 s, with the session-list poll) as a safety net; events stay invalidation only. Treat socket close as disconnect and a missing/stale socket as stopped.

## 7. xterm.js vs the CSP of the copied `http.ts`

observed (by the frontend worker, headless Chromium, xterm 6.0.0 DOM renderer; recorded here at the controller's request): the renderer injects `<style>` elements via `document.createElement('style').textContent`;
with `style-src 'self'` they are blocked (console: "Applying inline style violates ... style-src 'self'", text colours lost, rows 0px high). With `style-src 'self' 'unsafe-inline'` it renders (red = `rgb(204,0,0)`). xterm has no nonce option.
The WebGL addon (not installed) would still inject a style.

decision (approved by controller): CSP is `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`.
Only `style-src` is relaxed; `script-src` never gets `unsafe-*` (spec: untrusted terminal output). Task 8 pins the string in a test.

## 8. Do frames re-emit OSC 52, OSC 8, title, DA/DSR queries?

observed (`osc`: a pane printed `OSC 52 ?`, an OSC 8 hyperlink `javascript:x`, `OSC 0 title`, `CSI c`, `CSI 6 n`, `OSC 52 set`):
- OSC 52 (read and write): **not** in the frames (consumed by herdr's emulator).
- Title (OSC 0/2): **not** in the frames; `pane get` reports `terminal_title` (from the shell prompt in this test).
- DA1/DSR queries: **not** in the frames (herdr's emulator answers them itself; the reply `62;22c` was typed into the pane's shell).
- OSC 8: **re-emitted**, including `javascript:`: the frame contains `\x1b]8;;javascript:x\x1b\\XLINK\x1b]8;;\x1b\\`. Every frame also starts with `\x1b[?2026h\x1b[?25l\x1b]8;;\x1b\\` (synchronized output, hide cursor, OSC 8 reset) and ends with `\x1b[?25h...\x1b[?2026l`.
- Frames therefore contain only SGR/cursor/erase CSI, OSC 8 and mode 2026 sequences (as seen), not clipboard or title sequences.

decision: the browser's `linkHandler` is mandatory (only `http:`/`https:`, spec H2) because `javascript:` links reach xterm. Keep the OSC 52 swallow handler and title sanitising as defence in depth (herdr strips them today, a future version may not). `onData` stays dropped in observe (no queries reach xterm today, but future frames could carry them).
Titles shown in the UI come from the snapshot (`terminal_title_stripped`) and still go through `sanitizeLabel`.

## Spec impact

No answer contradicts a decision in the spec. Corrections the spec text should pick up (controller decides): IDs are base32 (not decimal); `control` always applies a size (defaults 120x40) and the pane's pty cols are not exposed, so "current size" is an estimate; a controller's scroll is shared pane state and persists; agent-state events need per-pane subscriptions.

## Addendum 2026-11-28 (workspace redesign)

- `session.snapshot` `agents[]` entries carry `name` when the agent was started with `herdr agent start <name>` (e.g. `architect`); otherwise the field is absent. The tree maps it to `PaneNode.agentName`.
- Tab layout rects are relative to `layouts[].area` (real data: area x=y=0); `layouts[].focused_pane_id` and `snapshot.focused_tab_id` exist.
