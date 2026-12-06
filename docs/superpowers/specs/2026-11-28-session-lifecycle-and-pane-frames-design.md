# herdr-webui: session lifecycle, resizable sidebar, pane frames

Date: 2026-11-28 · Status: Rev 3 (after builder check and two rounds of security and independent Opus review), draft for approval · Size: project
Builds on `2026-11-28-workspace-ui-redesign-design.md` (screen, sidebar, grid/zoom) and `2026-11-28-herdr-webui-design.md` (security model, binding).
Pulls the first spec's M2 items "session start" and "session delete" in.

## Intent and why

The user likes the workspace UI and wants to run the whole herdr setup from the browser without a terminal: **create a new session** (it opens pi right away), **start** a stopped one,
**delete** one they no longer need, **resize the sidebar**, and have panes look like deliberate framed windows: today the main pane ends mid-height (the terminal is only as tall as herdr's pty) and text can look
clipped at the right edge, which reads as "cut off".

## Goals

1. **New session** (sidebar `sessions` header, button "new"): a dialog asks for a **name** (suggested from the directory, validated) and a **start directory** (typed path, suggestions from existing panes' cwds, most-used first).
   The server starts a herdr server for that name, creates one workspace in the directory and **starts pi in its first pane** (agent name `pi`). The dialog stays open and shows progress (`starting server`, `opening workspace <resolved path>`, `starting pi`)
   until `done`/`failed`; the sidebar shows a client-side pending row meanwhile; on `done` the view opens the new session's tab.
2. **Start** a stopped session (stopped rows get a menu with Start and Delete; the empty-state list gets a Start button too): herdr restores the saved layout. No pi is started for a restored session. `default` can be started like any other (verify at build time that `--session default` addresses `~/.config/herdr/herdr.sock`; if not, start the default session without `--session`). Start keeps the view where it is: the stopped session's route resolves again once it runs (pane and tab ids are restored).
3. **Delete** a stopped session (row menu): a confirmation dialog states that the saved layout is removed for good and requires typing the name (the existing stop dialog becomes one generic confirm dialog). Never the session flagged `default` (`SessionSummary.default?: boolean` reaches the client so the menu hides Delete), never a running session. Sessions created outside the app can be deleted.
4. **Resizable sidebar**: a drag handle on its right edge; pointer drag plus keyboard (arrows step 16px, Home/End jump to min/max; `role="separator"`, `tabindex=0`, `aria-orientation`, `aria-valuenow/min/max`); double-click resets to the default (about 26 monospace columns).
   The user's value lives in `--sidebar-user` (a single number, `localStorage["hw.sidebar"]`, read with `Number()`, NaN ignored, no other key) and `--sidebar-w: clamp(180px, var(--sidebar-user, 26ch), min(520px, 50vw))` (the stored number is set as `<n>px`; `css.test.ts` still finds `--sidebar-w` in `:root`), so the bounds re-clamp when the window changes. Refits during a drag are throttled with `requestAnimationFrame`. Phones keep the fixed drawer, no handle.
5. **Pane frames** for every terminal view (grid cell, zoom, single):
   - A rounded frame with a **title bar** (state dot, name, state pill, directory chip, size chip) and the existing actions. This deliberately overrides the redesign's "single pane shows no header". The frame border carries the state: blocked amber (gentle pulse), working cyan (slow breathe), done green, idle neutral; the focused pane keeps the 2px cyan ring (pinned by `css.test.ts`) plus a soft glow; subtle corner accents; all motion off under `prefers-reduced-motion`.
   - **Structure** (FitAddon measures `terminal.element.parentElement`, so the measured element must never be the frame, or the font could never grow with the window): the stage (full size, watched by the ResizeObserver) is what the fit is computed from. The font fit is computed from the **stage's pixel size and the cell metrics**
     (measured with a canvas `measureText` of the real font, or xterm's render dimensions), not from `proposeDimensions()` of a font-dependent parent; the title bar's height is subtracted from the stage. The *frame* (border, glow, corners) then wraps the xterm at `max(80, used columns) x rows` cells at the fitted font, centered on a quiet dotted desk background (`background-image`, so the `.cell-body { background: var(--term-bg) }` pin in `css.test.ts` still holds).
     A unit test pins "the window grows -> the font grows". The frame crops the observe padding and scrolls only when the content does not fit at the 8px floor. A terminal shorter than the window reads as a window, not a cut-off page. The frame width only grows per stream until `frame.width/height` changes (a redrawing TUI must not make the frame jump).
   - Grid cells get a visible 8px gap, done as `.cell { padding: 4px }` so the percent rectangles and `css.test.ts` stay valid.
   - Size chip and hint: the chip shows the displayed terminal's `rows` (`term.rows`, no protocol addition); the width is **not** claimed (no API exposes the pty columns). The hint under a frame that is shorter than the area reads `herdr sets the size (27 rows)` with "Fit pane to this screen" (existing action, needs control).
   - **No horizontal clipping**: a line using the pty's full width must be fully visible in single and zoom views. The cause is not proven yet. Suspects: observe requested at 200 columns when no size is applied (a wider pty is cropped by herdr), a stale `appliedSizes` entry (never pruned within an instance, so a pty resized later is cropped at the old width), or a stale used-width estimate in the font fit.
     The builder first logs `frame.width`, the real pty width, `bufferCols` and `fit.cols` for the real wide pane (read-only), then fixes the proven cause. Raising 200 to 320 is allowed only with that evidence; it costs about 1.6x wider xterm buffers (about 19 MB worst case per terminal, up to 4 live) and updates `streams.test.ts`.
6. Stop stays. Start/Stop/New/Delete share one guard and are audited.

## Non-goals

- No agent choice: a new session always opens **pi** (the user's decision), no model or prompt options.
- No other layout creation (extra workspaces, tabs, splits), no rename, no delete of a running session (stop first). Those stay in the later layout-actions milestone.
- No directory allowlist (the app already gives a shell as the user; an allowlist would be no boundary; the user agreed).
- Nothing but the sidebar width in `localStorage`; the first spec's rule "no frame/terminal data stored client-side" is unchanged.
- No listing/killing of leftover units at app start. An app crash mid-way can leave a running session without a workspace: it shows in the list and can be stopped and deleted.

## Anti-goals

- A browser request must never run anything except fixed argv shapes of `herdr`, `systemd-run` and `systemctl` (absolute paths): session names and directories are validated, never passed through a shell.
- A restart of the web app must never kill sessions it started, and a failed new-session must not leave a half-started session behind (except the app-crash case above).
- An accidental tap must never delete a session; one session's failure cleanup must never touch another request's session.

## Constraints

- **Starting a server**: a transient *service*, not a scope (verified 2026-11-28: `NoNewPrivs: 0` in a pane, pi starts in about 3 s, stopping the session ends the unit, nothing is left after delete; a scope child would inherit the app's `NoNewPrivileges` (so `sudo` would fail in every web-started pane), its minimal env and its pipes):
  `<systemd-run> --user --collect --quiet --unit=<unit> --property=Type=simple --property=KillMode=control-group --property=TimeoutStopSec=15s --property=StandardOutput=null --property=UnsetEnvironment=HERDR_SESSION HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_ENV --setenv=PATH=<sessionPath> --setenv=HOME [--setenv=LANG and --setenv=XDG_CONFIG_HOME only when the app's value is non-empty: an unset caller value would give the unit an empty one (Task 0 (b))] -- <herdrBin> --session <name> server`.
  `<unit>` is `herdr-webui-<name>-<8 hex from crypto.randomBytes(4)>.service`, kept only in this request's memory and checked against `^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}\.service$` before every argv (`systemctl stop` expands globs; with this the app cannot stop a unit it did not create). `systemdRunBin`, `systemctlBin` and `herdrBin` are absolute paths from config (defaults `/usr/bin/systemd-run`, `/usr/bin/systemctl`), never resolved through `PATH`.
  systemd-run returns at once; the server is not a child of the app and ignores its pipes. `KillMode=control-group` is deliberate and documented: stopping a web-started session ends **all** of its processes (a terminal-started session behaves differently). No sandbox properties (no `ProtectHome`, `NoNewPrivileges` off so `sudo` works); the comments in `deploy/herdr-webui.service` and the README ("the app never starts a session") are rewritten.
  Web-started panes get the user manager's environment (no `SSH_AUTH_SOCK` unless imported there, plus `JOURNAL_STREAM`/`INVOCATION_ID`), not the app's. **`sessionPath`** (new config key, default: the app's `PATH` plus `~/.linuxbrew/bin` when it exists) must contain the directories of the tools the agent launcher needs:
  a launcher that loads its secrets through a helper tool prints a warning on stderr and starts the agent anyway, so readiness does not prove the secrets loaded. The builder verifies once with the real launcher that no such warning appears in a web-started pane (reading the pane, never printing values) and documents the result.
  After `ping`, require `systemctl --user show -p ActiveState,MainPID <unit>` = `active` with a MainPID > 0, otherwise fail with `exists` and **no** stop/delete (a terminal user may have won the race for the name); the same check precedes every stop/cleanup of a failed start.
- **Sequence and cleanup** (inside the lifecycle mutex, every check repeated inside it): validate name/dir -> re-check in a fresh list that the name is not running -> `lstat <sessions dir>/<name>` must not exist (for new) -> start the server -> unit check above -> `workspace create --cwd <resolved dir> --label <name>` (20 s) ->
  validate the returned root pane id with `isPaneId` -> `agent start pi --kind pi --pane <root>` (75 s; herdr waits for readiness). A failure after the server start cleans up **only if this request started the unit and the session directory did not exist before**: `systemctl --user stop <unit>` (20 s timeout) then, if the session directory now exists, `herdr session delete`.
  A failed **start** of an existing session runs `systemctl --user stop <unit>` only (without a socket `herdr session stop` cannot work) and leaves the session as it was. After the agent step succeeded there is never a cleanup: a slow list/tree only turns `done` into `failed: timeout` (30 s), the healthy session stays.
  Operations are not bound to the browser connection: they finish or clean up after a disconnect or logout; their progress goes to the requesting connection only, and the client drops its pending row when that socket drops (the list shows the result).
- **Visibility**: after the server answers, the hub does a queued `refresh()`: it clears the timer and, if a tick is running, sets a "run again" flag instead of starting a second timer chain (`hub.ts` tick reschedules itself in `finally`); `done` is sent once `onList` and `onTree` show the session running with a tree. Progress `failed` with a code is the error channel for new/start/delete; the dialog also ends on a bare `bad_request`/`limit` (parse failures and the message budget carry no name), and the client pre-checks name and directory with the shared validators.
  The pending row is a non-link div (like stopped rows), so `resolveRoute` never sees an unknown name; it disappears on `failed`, on disconnect, or once the list has the name.
- **Name and prefix**: `isSessionName`, not listed, not on disk, and with a non-empty `sessionNamePrefix` (new config key, empty or `^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$`, default empty) every lifecycle operation (new, start, stop, delete) refuses names without it (`forbidden`); the e2e sets `webui-test-` and uses alphanumeric names; the client cannot change it and does not apply it to suggested names.
- **Directory**: absolute, at most 4096 UTF-8 bytes, no NUL and no C0 controls (checked in the parser before any filesystem call); `realpath` must resolve to an existing directory the user can enter (`stat` + `access(X_OK)`), checked only inside the mutex. If the resolved path differs from the typed one (symlink), the operation fails with `bad_request` and `path` = the resolved directory so the dialog can show it and the user confirms by resending it; otherwise the resolved path is passed as one argv element and shown in the progress row.
  The tree's `cwd` cap rises from 80 to 1024 characters (CSS ellipsis, the full path in a `title`); suggestions are sanitized (controls, bidi) because an agent in a pane controls its cwd.
- **Limits and the mutex**: one process-wide lifecycle mutex for new/start/stop/delete that **refuses at once** with `busy` (no queue) and is always released in `finally`, with a hard ceiling of 150 s per operation; a global 2 s cooldown between lifecycle operations (replaces the per-connection stop cooldown); at most 16 running and 64 total sessions (`limit`); `exists` for a taken name.
  Stop of a name with no operation in flight bypasses the global mutex (per-name lock), so the safety action is never stuck behind a slow create; Stop keeps its current reply channel and error codes (pinned by `ws.test.ts`).
- **Delete**: a fresh `session list` must show `running:false`; `typedName` must equal the name (capped at 64 chars in the parser); the session must not carry herdr's `default` flag (the CLI wrapper maps the flag, `cli.ts` drops it today; the literal name is not used); herdr's own refusal for running sessions is the backstop. Audit `session_delete`.
- **Protocol** (additions to `src/shared/protocol.ts`): `ClientMsg`: `{ t: "session.new"; name; cwd }`, `{ t: "session.start"; name }`, `{ t: "session.delete"; name; typedName }`. `ServerMsg`: `{ t: "session.progress"; name; step: "server" | "workspace" | "agent" | "done" | "failed"; code?: ErrorCode; path?: string }`
  (`path` = the resolved directory on the workspace step and on a symlink `bad_request`). `SessionSummary` gains `default?: boolean`. New error codes `exists`, `agent_unavailable`, `timeout` go into `CODES` in `ws-handler.ts`; `store.ts` gets a `session.progress` case. Errors never carry herdr or systemd text. New CLI wrappers (`deleteSession`, `workspaceCreate`, `agentStart`, `spawnServer`) each validate ids at the checkpoint and have their own timeouts (the shared 10 s CLI timeout would kill `agent start`); the server spawn is separate from `run()`.
- **Audit** (stdout JSON lines): `session_new`, `session_start`, `session_delete` with the session name, browser fingerprint, result code, failing step, the unit name and the cleanup outcome (`session_new_cleanup ok|failed`); never the directory path or terminal data.
- **Threat model addition**: a stolen cookie gains nothing over today's shell (create/start/delete can already be done from a pane); new sessions can outlive a logout, as processes started in panes already do. A prompt-injected agent cannot call the API without a cookie it cannot get.
- New config keys (`config.ts` rejects unknown keys): `sessionNamePrefix`, `sessionPath`, `systemdRunBin`, `systemctlBin` (absolute paths validated with `isAbsolute`); `config.test.ts`, the README config section and the e2e harness config are updated.
- UI text in English; first-spec security rules stay binding (names sanitized, no innerHTML, CSP).

## Approaches

| Question | Options | Choice |
|---|---|---|
| How to start a server | A. `systemd-run --user --scope` (child of the app: inherits NoNewPrivileges, env, pipes) / B. direct child (dies with the app) / **C. a transient `.service` via `systemd-run --user`** (verified) / D. a `herdr@<name>.service` template unit (extra install step) | C |
| Sidebar resize | **A. CSS variables + pointer/keyboard handle** / B. a layout library | A, no dependency |
| Pane decoration | **A. CSS frame as a child of the measured stage** / B. shrink the stage to the terminal (feedback loop with FitAddon) / C. draw the frame in the xterm canvas | A |

Built as: a server module `lifecycle.ts` (mutex, validation, sequence, cleanup) behind the existing websocket handler; the hub keeps listing sessions and gets a queued `refresh()` and the `default` flag; directory suggestions are computed client-side from the trees already followed; sidebar width and frames are client-only.

## Tests

`protocol.test.ts` (the three messages: bad names, relative cwd, NUL, over 4096 bytes, empty/missing typedName); `ws.test.ts` (shared guard and cooldown, new codes survive classify); `lifecycle.test.ts` with fake `systemd-run`/`systemctl`/herdr (sequence, cleanup ownership, two connections creating the same name, a terminal user winning the name race, delete vs start race, caps, `busy` refusal, the 150 s ceiling releases the mutex, failure after the server start, no cleanup after the agent step); `hub.test.ts` (`refresh()` during a running tick keeps one timer chain, `close()` clears it, `default` in the summary);
client unit tests for the sidebar clamp/keyboard math, suggestion ordering, progress rendering, the generic confirm dialog; e2e with a **stub `pi`** (the real launcher would load the user's extensions and secrets): the e2e runs the app with `HOME=<tmp home>` whose `.bashrc` puts the stub first (herdr types the bare word `pi` into the pane's interactive shell, where the user's alias would otherwise win; Task 0 (d2)) and `XDG_CONFIG_HOME` pointing at the real config dir; the stub must run its long-lived child without `exec` (herdr needs the foreground process name `pi`) and writes a marker file the test asserts. Real `systemd-run` with throwaway `webui-test-<alphanumeric>` names; the harness cleanup sweeps every session with that prefix (stop + delete) and `systemctl --user stop 'herdr-webui-webui-test-*'` for a hung unit.

## Visual acceptance

The controller takes screenshots (single, zoom, 2x2, phone, new-session dialog, sidebar at three widths) with the e2e harness plus a read-only look at the real session, compares them with the reference and shows them to the user, who has the last word (expect one adjustment round).

## Left to the builder

Dialog layout and wording, progress rendering, colours/spacing of the frames, exact CSS of the desk background and corner accents, keyboard step details, the internal API of `lifecycle.ts`, test fixtures.
