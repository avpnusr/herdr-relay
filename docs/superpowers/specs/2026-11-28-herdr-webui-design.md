# herdr-webui: Design

Date: 2026-11-28 · Status: Rev 3 (after builder check, architect review and security review), draft for approval · Size: project · Target: herdr 0.9.5 (protocol 22), Linux

## Intent and why

The user runs coding agents (pi, Claude Code, ...) in [herdr](https://herdr.dev) sessions on one Linux host. Several named
sessions exist side by side (`default`, `myproject`, more later), each with workspaces, tabs, panes and agents.

Pain: **on some of the user's workstations there is no terminal**, so those sessions cannot be reached. `herdr-webui` is a
web app that lets the user manage all herdr sessions on the host from any browser, **including a real, typeable live
terminal for every pane**. It should look and feel like the user's `pi-command-center` (dark-first, modern, status pills,
mobile-capable PWA) and cover the daily work: see which agents need attention, answer them, open a shell, split panes,
stop a session.

## Goals

1. **Sessions:** list every herdr session on the host (name, running/stopped, directory, agent counts and states). Open (attach),
   close the view (detach), stop (confirmed), delete (confirmed, only stopped sessions). Starting a stopped session is **not in M1**:
   see "Session lifecycle" (it must not run inside this app's systemd cgroup).
2. **Session view:** the live tree workspace > tab > pane, each pane with its agent kind, name, cwd and state
   (`idle`, `working`, `blocked`, `done`, `unknown`) as pills. Updates live from herdr events, no manual refresh.
3. **Live terminal per pane (the core):** xterm.js rendering of the pane, full colour, scrollback, resize, copy/paste,
   touch-friendly extra keys (Esc, Tab, Ctrl, arrows) for phones.
   - **Opens read-only** (observe). An explicit "Take control" button switches to interactive (control).
   - **Herdr owns the pty size; the browser follows.** xterm is sized from the frame's width/height and the font is scaled or
     letterboxed to fit. Take control spawns `control --cols W --rows H` with the pane's *estimated current* size (M0: `control` always applies the given size, defaults to 120x40 if omitted, and the pty's
     columns are not exposed by any API; rows come from the snapshot's `viewport_rows`, columns are estimated from the layout rect, so the pane may shift by a column; never run `control` without `--cols/--rows`). Resizing the real pty to the browser is a separate, explicit, audited action ("Fit pane to this screen"). There is
     no automatic "restore size on release" (it cannot be guaranteed if the tab, connection or process dies).
4. **Pane grid:** a tab opens as a grid that mirrors herdr's layout (the user works in 2x2 tabs); on narrow screens one pane at a time
   with a switcher. A bounded number of simultaneous live streams (default 4); others show a text snapshot.
5. **Attention view ("Needs you") (M1):** panes whose agent is `blocked` (or recently `done`) across all sessions, one tap to
   open. Browser notification for these is a later milestone.
6. **Agent actions:** send a prompt to an agent (`agent prompt`), rename, focus, start an agent in a free shell pane.
7. **Layout actions:** create workspace/tab, split pane (right/down), rename, close (confirmed), run a command in a new pane,
   open/create git worktrees.
8. **Deployment like pi-command-center:** one local Node process, systemd `--user` unit, loopback bind behind
   Tailscale/reverse proxy with TLS, token login.

Delivery order (architect-reviewed): **M0** = verify spike, half a day, against a throwaway session (list below). **M1** = goals 2, 3, 8,
list and stop from goal 1, and the attention view (goal 5, a filter over tree state M1 already has; "who needs me" is the daily pain).
**M2** = goals 4 and 6, session delete, and session start (only if the cgroup problem is solved). **M3** = goal 7 and polish
(notifications, PWA install, themes). Goal 7 (worktrees, run command in a new pane) stays in M3 unless the user wants it earlier.

## Non-goals

- No multi-user mode. One user.
- No remote herdr machines in v1 (herdr's saved SSH machines feature could be a later milestone).
- Not a re-implementation of the herdr TUI keybindings, plugins UI or config editor.
- No file editor, no file browser, no git UI beyond worktrees.
- No exposure to the public internet without TLS and the token login.

## Anti-goals (failure even if it technically works)

- Anyone but the user gets a shell. A web terminal is a remote shell as the user; auth and origin checks are not optional.
- The server's own secrets (login token, its env vars) appear in the UI, logs or the browser. (Pane content is shown raw: redacting delta ANSI frames is not feasible. Frames are never persisted client-side, and terminals are cleared on logout.)
- A browser quietly resizes or steals a pane from the user sitting at the TUI.
- Stop/delete/close happens by accident (one mis-tap on a phone).
- The UI diverges from herdr's truth: it never keeps its own copy of sessions/layout beyond a cache that events refresh.

## Constraints

- Targets herdr 0.9.5; the server must read `herdr status`/`ping` and refuse or warn on an incompatible protocol.
- Per session there is a Unix socket: `~/.config/herdr/herdr.sock` (default) and `~/.config/herdr/sessions/<name>/herdr.sock`.
  JSON request/response plus long-lived `events.subscribe` (see herdr's Socket API doc; builder reads it in full).
- Live terminals only exist through the CLI: `herdr terminal session observe|control <pane> --cols N --rows N` (documented by
  herdr for "third-party bridges"). The CLI protocol may change between herdr versions, so it is isolated in one module.
- Node >= 22 (as on the host, runs `.ts` directly), no native add-ons required (no node-pty).
- The server inherits the user's environment; it only spawns the `herdr` binary, never a shell of its own.

## Spike results (2026-11-28, run against the live host, scratch tab, closed afterwards)

- `observe` and `control` print newline-delimited JSON on stdout: `{"type":"terminal.frame","seq":N,"full":bool,"encoding":"ansi","width":W,"height":H,"bytes":"<base64 ANSI>"}`
  then `{"type":"terminal.closed","reason":"detached"}`. First frame is `full:true`, later ones are deltas.
- `control` reads newline-delimited JSON on stdin: `terminal.input` (`{"text":"..."}` works; base64 variant documented),
  `terminal.resize` (`{"cols":N,"rows":N}`), `terminal.scroll`, `terminal.mouse`, `terminal.release`.
- Verified: typing `echo spike-$((6*7))\r` through `terminal.input` ran in the pane and `spike-42` came back in the frames.
- Verified: `terminal.resize` changes the **real pty size** (`stty size` printed `15 70` while controlled). So a browser
  controller affects TUI users of that pane. Whether the size is restored on release is not verified.
- Docs: https://herdr.dev/llms-full.txt (sections "Socket API", "terminal session control").

## Approaches

| | How | Trade-off |
|---|---|---|
| **A. Pane bridge (chosen)** | Node server relays `terminal session control|observe` per pane over WebSocket to xterm.js; JSON socket for tree, state and actions; CLI for `session stop|delete` | Custom UI (session list, tabs, pane grids, pills). Depends on a CLI stream protocol herdr calls internal, mitigated by one adapter module and a version check |
| B. Wrap the whole TUI | `node-pty` runs `herdr session attach <name>` in one xterm.js | Fast, all keybindings, but no custom UI, poor on phones, native add-on, sizes the session to one browser |
| C. Snapshot polling | `pane read` + `send-keys` | No add-ons, but TUIs (pi, vim) are laggy and wrong |

The user picked **A** on 2026-11-28 (reason: B and C do not give a modern multi-session UI, and the stream protocol is simple and verified).

## Decided (by the user, in conversation)

- Web UI for managing multiple herdr sessions: attach, detach, stop, feature rich, modern look as `pi-command-center`.
- Must work where no terminal is available, so interactive terminals are required.
- Approach A.

## My calls (not yet confirmed by the user; check these while reading)

- Stack: same as pi-command-center: Preact + Vite + TypeScript, Node `ws` server, token login with hashed token in
  `~/.config/herdr-webui/`, systemd user unit, design tokens copied from its `app.css`. New: `@xterm/xterm` (+ fit addon).
- Scope: sessions on this host only.
- Terminals open **read-only**; "Take control" is explicit and keeps the pane's size; resizing the pty to the browser is a separate audited action (B1 of the architect review).
- Detach means closing the view (the herdr session keeps running). Stop and delete are always confirmed, delete only for stopped sessions.
- State via raw socket + `events.subscribe`; CLI only for terminal streams and `session stop|delete|list`.
- Tests: unit tests with a fake herdr, e2e against a **throwaway named herdr session** (`--session webui-test-<rand>`), never the user's sessions.
- English UI text and docs (command-center is German; this project follows the language the user wrote in).
- Own repo conventions: `docs/superpowers/specs`, `deploy/README.md`, `npm test` / `npm run e2e` like command-center.

## Server architecture (from the architect review)

**Stream model.** One `herdr terminal session` child process per (WebSocket connection, pane). No server-side fan-out, no server-side
terminal emulator. Frames are deltas, so none may be dropped: a resync means respawning the child (first frame is `full:true`), and a
reconnect gets the same for free. Never pause the child's stdout (herdr may block on a slow reader and that could backpressure the pane
and its agent; verify in M0). When a pane's queued bytes on the WebSocket pass a high-water mark (about 1 MB), kill that pane's child, tell the
browser to resync, respawn once `bufferedAmount` drains. Overflow only affects that pane, never the connection.
Caps: 4 live panes per connection, about 16 in total; streams of hidden tabs are closed (Page Visibility). Panes beyond the cap show a
"Go live" placeholder (no polled text snapshots; that mechanism is dropped).

**Session lifecycle.** The session list comes from `herdr session list --json`, polled about every 5 s (there is no host-wide event); socket paths
come from that output, not hardcoded. A `SessionWatcher` per session has states `running` (socket answers `ping`), `stopped` (no socket
or connection refused; a stale socket file counts as stopped) and `incompatible` (protocol is not 22; read-only list, no streams or actions,
version shown, checked per connect). For running sessions: subscribe to events, then read `session.snapshot` on another connection. **Events are invalidation signals only**
(herdr's docs: snapshots and events share no sequence boundary, so never replay buffered event payloads onto a snapshot): each event triggers a serialized
re-read of the snapshot, and `events_lost` means resubscribe and re-read. On socket close: show "disconnected", retry with backoff, re-snapshot; pane ids may not survive a herdr
restart, so terminals for vanished panes close with a reason. The reuse pattern is pi-command-center's `createListHub`.

**Starting sessions.** If the app started a herdr server as its own child, a restart or crash of the app's systemd unit would kill the server and
every agent in it (pi-command-center's unit does exactly that). Any session start therefore goes through `systemd-run --user --scope` (or a
dedicated `herdr@<name>` user unit), never as a direct child. M0 must also confirm that `observe`, `control`, `status` and other CLI calls never
auto-start a server for a stopped session. Until both are confirmed, "start" stays out of the app.

**One controller per pane.** The server keeps a single-controller lock per pane. A second browser gets observe plus a "Take over" button; taking
over demotes the first browser to observe with a visible notice and writes an audit entry.

**Input.** The browser batches keystrokes (about 16 ms); the server applies a per-pane byte budget instead of killing the connection;
pastes are sent in chunks below the payload cap. (pi-command-center's 50 msg/s limit and whole-connection kill on overflow do not suit terminals.)

**Reuse of pi-command-center.** Copy as is: `auth.ts`, `http.ts` (preflight, login, upgrade, `__Host-` cookie), `static.ts`, the `config.ts` pattern,
`deploy/install.sh` and the proxy section of its README, the JSONL framing of `rpc-client.ts` (send/onRecord/close only), and in the web app
`app.css`, the status pill, `Login.tsx`, `ws.ts`, `route.ts`. Write new: the WebSocket handler (its session/follow model is pi-specific) and all terminal
and tree components (none of its chat components apply).
**CSP:** its `style-src 'self'` may block styles that xterm.js injects. Check on day one of M1; prefer the WebGL/canvas renderer over loosening the CSP.

**Optional:** binary WebSocket frames instead of re-wrapped base64 JSON (about 33 % less bandwidth on phones); decide during M1.

## Security model (security review folded in; no Critical findings)

**Threat model.** Defended: network and browser attackers (cross-site WebSocket hijacking, DNS rebinding, CSRF, stolen cookie, brute force) and a
hostile program in a pane trying to attack the browser. **Not defended:** any process running as the user (including a prompt-injected agent in a
pane). It can drive herdr directly, edit this app's config, `dist/` or unit file, and re-mint the app's token with `rotate` plus a restart.
This differs from pi-command-center, where a restart visibly kills sessions, so its "Restrisiken" text must not be copied. Mitigation: log a
fingerprint of the token hash at startup so a changed token is visible in the journal.

**Perimeter (copied from pi-command-center, verified safe for a web terminal):** loopback bind, Host allowlist (blocks DNS rebinding), exact `Origin`
match on the WebSocket upgrade (blocks cross-site WebSocket hijacking), `__Host-` cookie `HttpOnly; SameSite=Strict`, 256-bit scrypt-hashed token,
login rate limiter, connection cap, `maxPayload`, deflate off, CSP and `frame-ancestors`. Changes: rename the cookie to `__Host-hw_session` (cookies are not
port-scoped; the old name would collide with pi-command-center on the same ts.net host); check `Origin` for every method except GET/HEAD; the
WebSocket handler keeps a timer that calls `stillValid()` and kills all of that connection's children (streams flow without client messages);
drop `roots` from `/api/me`; session TTL about 24 h instead of 7 days; "Log out all browsers" (clears the session store, closes all sockets);
the UI shows the number of active browser sessions.

**Keystrokes must never land in the wrong place (H1).** Always pass `--session <name>` (or the socket) explicitly; identify a stream as
(session name, server instance from `status`/socket inode, pane id); check the pane exists in the current snapshot before every spawn. Only observe
streams reconnect or respawn on their own. After a browser reconnect, a herdr reconnect or an instance change, control comes back as observe and needs
a new click. The browser drops any input buffered while disconnected. (The copied `ws.ts` replays subscriptions after reconnect; change that to observe only.)

**Untrusted terminal output (H2).** A prompt-injected agent controls everything in a pane. Never load xterm's ClipboardAddon and swallow OSC 52
(`term.parser.registerOscHandler(52, () => true)`): clipboard read would send the workstation clipboard to the agent. Custom `linkHandler`: only
`http:`/`https:`, show the full URL first, open with `noopener,noreferrer`. Titles and all names from herdr (pane, tab, workspace, session, agent)
are text only: strip C0/C1 controls and bidi overrides, cap about 80 characters; no `dangerouslySetInnerHTML`. Never relax `script-src 'self'`; if xterm
needs inline styles, relax `style-src` only. Drop xterm's `onData` entirely in observe (also avoids terminal query replies DA/DSR becoming input;
check in M0 whether frames contain such queries).

**Read-only is enforced on the server (H3), not only in the UI.** Observe children are spawned with `stdio[0] = 'ignore'`. The server accepts
`terminal.input|resize|scroll|mouse` only from the connection that holds that pane's controller lease. The lease id grows with every takeover and
messages with a stale id are dropped (closes the in-flight-input race). `cols`/`rows` are clamped server-side (2..500) on spawn and resize; observe is
spawned with the pane's current size. This is a safety control, not authorization: any logged-in browser may take control, and `agent prompt` is a write
action of the same class.

**Spawning herdr (M1).** `herdrBin` is an absolute path from config. Session and pane ids must match herdr's pattern, with no leading `-`, no `/`, no `..`,
and exist in the current tree. Free text (prompt, rename, run command) goes only through the socket JSON, never argv. The child gets an **allowlisted**
env (`PATH HOME USER LANG LC_* TERM XDG_RUNTIME_DIR XDG_CONFIG_HOME`); pi-command-center's `cleanEnv` is a denylist and would pass secrets and `HERDR_*`
overrides. Cap a child's stdout line (about 8 MB, then kill and resync). herdr's stderr and error text reach the browser only as codes. Before connecting to a
socket path from `session list`, `lstat` it: must be a socket, owned by the user, under `~/.config/herdr/`.

**Resource limits (M6).** The 16-stream limit is global (not per connection). Overflow respawns are rate-limited per pane (then "paused, Go live"). Over-limit
input is dropped, not punished by killing the connection. A single paste is capped (about 1 MB) and multi-line pastes into control ask for confirmation.
xterm scrollback is capped (about 5000 lines). The unit sets `TasksMax` and `MemoryMax`; `NoNewPrivileges` only while the app never starts sessions.

**Destructive actions (M7).** The server re-checks "stopped" with a fresh session list right before delete, and the request must carry the session name
the user typed. Close names the running agent in its confirmation. One destructive action per message, with a short cooldown. Ids in confirmations are
monospace with bidi characters stripped (L4).

**Audit log (M5).** One JSON line per event to stdout (lands in the user journal, which agents cannot edit), every agent-controlled field JSON-escaped and
length-capped (no log injection through pane names), plus a short cookie-session fingerprint (8 hex of sha256) to tell browsers apart. Log: login ok/fail,
logout, take/release/demote, fit-resize, stop/delete/close, prompt sent (no text), WebSocket refusals. **Never log:** terminal bytes, input, paste,
prompt/rename/run-command text, token, cookie, query strings, header values, herdr stderr.

**Exposure (L1, L2).** Tailscale `serve` only, never `funnel`, restricted by Tailscale ACL to the user's own devices. A public reverse proxy only
with an extra auth layer (proxy SSO or mTLS) and HSTS. Behind a proxy the per-IP login limiter sees 127.0.0.1, so it is effectively global (accepted: a reachable
attacker can lock the owner out for 10 minutes; brute force against a 256-bit token is pointless).

**Supply chain (L6).** The only runtime server dependency is `ws`. Client side only `@xterm/xterm`, `@xterm/addon-fit` and optionally `@xterm/addon-webgl`,
exact pins, committed lockfile, `npm ci --ignore-scripts`, bundled locally (CSP `'self'` forbids a CDN). No clipboard, serialize, image or third-party
addons. `npm audit` in CI; take xterm security releases promptly.

## M0 verify list (run first, against a throwaway `--session webui-test-<rand>`)

1. Does `control` at the pane's current size change nothing? Does `observe` ever resize? Does an active controller block the TUI user's keyboard?
2. What does herdr do when the bridge's stdout is not read (does it block, drop, or backpressure the pane)?
3. Do `observe`, `control`, `status` or other CLI calls auto-start a server for a stopped session? Can a stopped session be started headlessly, and does `systemd-run --user --scope` keep it alive?
4. Scrollback: frames carry width/height/`full`, so they may be screen renders, not a raw byte stream. How does scrolling and copy work in observe and in control (`terminal.scroll`, `pane read`)? Does a controller's scroll move the TUI user's view?
5. `--takeover` semantics against the TUI and against another bridge.
6. `events.subscribe` event names for layout and agent-state changes; whether a stopped session still has a socket file.
7. xterm.js vs the CSP of the copied `http.ts`.
8. Do herdr frames re-emit OSC 52, OSC 8 and title sequences from the pane, and do they contain terminal queries (DA/DSR)?

## Left to the builder

Layout of the code, protocol between browser and server, exact UI design, frame coalescing, reconnect timings, test fixtures, listening port, the
"recently done" window for the attention view, first-login token provisioning (as in pi-command-center `init`).

## Review log

- Builder check (`planner`, Sonnet 5.5, cold read): nothing important left; suggested restoring pty size on release (since superseded by B1).
- Architect review (`architect`, Opus 5.5, read-only; no shell or web access, so herdr behaviour is inferred and covered by M0): three blockers
  (pty size ownership, stream model/backpressure, herdr server dying with the app's cgroup) and five should-fix items, all folded in above.
- Security review (`secrev`, Opus 5.5, read-only, did not run anything against herdr): no Critical findings; three High (wrong-pane input, hostile terminal output, read-only only in the UI), eight Medium and six Low, all folded into "Security model" above.

## M0 results that changed this text (2026-11-28, see docs/spike-m0.md)

- Pane, tab and workspace ids are Crockford base32 (`w1`..`w9`, `wA`.., `w1:pA`), not decimal; `terminal_id` changes on a herdr server restart while pane ids can repeat, so the (session, instance, pane) identity of H1 is required.
- `observe` never resizes the pty; `control` always sets it to the given size and, with a TUI attached, the pty snaps back to the TUI's size on release; headless it stays at the controller's size.
- Agent-state changes are only announced through per-pane `pane.agent_status_changed` subscriptions (no wildcard); the hub subscribes per pane and re-subscribes when panes appear or close.
- A controller does not block the TUI keyboard; a controller's scroll is shared pane state. "History" in the browser uses `pane read`.
- xterm 6 injects `<style>` elements: the CSP uses `style-src 'self' 'unsafe-inline'`, `script-src` stays `'self'`.
- A stopped session keeps its directory but has no socket; CLI calls do not auto-start it; starting is feasible in M2 via `systemd-run --user --scope`.
