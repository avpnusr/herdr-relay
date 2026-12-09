# herdr-relay

> Your [herdr](https://herdr.dev) sessions in a browser: live terminals, agent states, and a push alert on your phone when the lead agent needs you.

![The pane grid: four panes of one tab, each with its agent state](docs/screenshots/grid-desktop.png)

herdr-relay is a web UI (and installable PWA) for the herdr sessions of **one Linux host**. One small Node service, one user, built for working
from machines that have no terminal, above all a phone.

> **Naming:** the project is called **herdr-relay**; the app, its systemd unit, its directories (`~/.config/herdr-webui`, `~/.local/share/herdr-webui`) and its
> browser storage keys still carry the historical name **herdr-webui**. They are not renamed so existing installs keep working.

## What you get

- **Sessions:** list, start, stop and delete herdr sessions from the browser. Selecting a session opens its **lead tab** (the tab with the lead agent; without a lead it follows herdr's focused tab).
- **The whole tree:** workspace, tab and pane, each pane with its agent state (`working`, `blocked`, `done`, `idle`).
- **Live terminals:** read-only by default, an explicit **Take control** to type. In the **pane grid** every pane fills its cell at the cell's real size.
- **Needs you:** one list of the agents that are blocked or just finished.
- **A phone app:** add it to the Home Screen; it sends a **push notification** when the lead agent finishes or is blocked.
- **Usage meters:** your **Claude** limits (5-hour and 7-day, with a pace tick that shows if you burn through them too fast) and your **Ollama**
  limit: two meters in the status bar, both sources in full in the settings panel.
- **Three color palettes** (Herdr Teal, Graphite, High contrast), chosen in Settings and shared by all your devices.
- **Your own order of the sessions:** a **Reorder** button in the sidebar puts the sessions where you want them, shared by all your devices.
- **Text size:** a bigger interface text and a bigger terminal text, each per device, in the settings panel.
- **Rename a tab:** a pencil on the active tab gives the tab a new name, and herdr uses that name everywhere.
- **Start a team:** three questions and a suggestion, and the app starts a lead plus the workers you pick.
- **Container sessions** (opt-in): a session can run in a rootless Podman container that sees only its mounts, has no network of its own and reaches only an allowlist (details: [Container sessions](#container-sessions)).
- **Quick replies:** saved texts as chips in the reply box; one tap sends one.
- **Snooze and quiet hours:** switch the alerts off for an hour, until the morning or for a daily window.
- **Quota guard:** when a Claude or Ollama quota window is nearly used up, every agent **waits** for the reset instead of failing, and carries on by itself afterwards. The switch and the threshold live in the settings panel (details: [Quota guard](#quota-guard)).
- **Usage alerts:** a push when a Claude or Ollama limit passes 90 % used.
- **Ideas:** a shared list of ideas, tasks and wishes per session, written in the browser or by the agents of that session.
- **Safe by default:** loopback bind, a login token, Host and Origin checks, read-only terminals enforced on the server, an audit line per sensitive action
  (see [Security](#security-in-one-paragraph)).

| On the phone | Settings: notifications and limits |
|---|---|
| ![A single pane on a phone with the Claude and Ollama meters in the status bar](docs/screenshots/phone-terminal.png) | ![The settings panel on a phone: the alerts switch, the wait before alerting chips, the usage alert switch, the snooze buttons and the quiet hours row](docs/screenshots/phone-settings.png) |

![The three color palettes](docs/screenshots/palettes.png)

![Two sessions in the sidebar; the row menu of one of them offers Stop](docs/screenshots/sessions-desktop.png)

## Requirements

| You need | Version | For |
|---|---|---|
| Linux with a systemd **user** instance | cgroup v2 (`/sys/fs/cgroup/cgroup.controllers`) | the service, and starting sessions from the browser |
| [Node.js](https://nodejs.org) | **22.18 or newer** (it runs the `.ts` files directly) | the server and the build |
| npm | comes with Node | installing the packages and building the client |
| [herdr](https://herdr.dev) | **0.9.5** (protocol 22), usually `~/.local/bin/herdr` | the sessions themselves |
| A modern browser | iOS 16.4+ or Android Chrome for push | the UI |

The runtime npm packages are only `ws`, `@xterm/xterm` and `web-push` (push notifications). Everything else (Vite, Preact, TypeScript, Playwright) is
a build or test tool; `npm ci` installs it all.

**Optional**

- **HTTPS in front of the service** (Caddy, nginx or Tailscale `serve`; never a public proxy): needed to use it from a phone, to install the PWA and for push.
  An example is in [`deploy/Caddyfile.example`](deploy/Caddyfile.example).
- **The Claude meter** needs the small pi extension `deploy/pi-extension/usage-export.ts`; the [quota guard](#quota-guard) installs its own copy of it.
  **The Ollama meter** needs an Ollama API key in a file only the
  server reads. Both are described in [Usage meters](#usage-meters-claude-and-ollama-limits).
- **Start a team** needs a checkout of `herdr-team-setup` (**not included here; it will be published separately**) and the `teamSetupDir` config key. Without it the **Team** choice is simply not
  shown in the new session dialog; everything else works as before. Details: [Start a team](#start-a-team).
- **Container sessions** need rootless Podman 5, `newuidmap`, cgroup v2 delegation of `cpu memory pids`, a built image and a `containers` block in the config. Without them the option is simply not shown; everything else works as before. Details: [Container sessions](#container-sessions).
- **The browser tests** (`npm run e2e`) need a Chromium and a throwaway herdr session: [docs/e2e.md](docs/e2e.md).

## Quick start

**1. Get it, build it, create your login token**

```bash
git clone https://github.com/avpnusr/herdr-relay && cd herdr-relay
npm ci --ignore-scripts && npm run build   # installs the packages, builds the client into dist/web
node src/server/main.ts init               # prints your login token ONCE: put it into a password manager
```

**2. Try it locally (two minutes)**

```bash
mkdir -p ~/.config/herdr-webui
echo '{ "cookieSecure": false }' > ~/.config/herdr-webui/config.json   # plain http on loopback, for a first look only
node src/server/main.ts                                                # then open http://127.0.0.1:8787 and sign in with the token
```

Every key has a default (port 8787, loopback, `herdr` in `~/.local/bin`); unknown keys are an error. Stop it with Ctrl-C.

**3. Run it as a service**

```bash
deploy/install.sh                           # writes the systemd user unit, starts nothing
systemctl --user enable --now herdr-webui
loginctl enable-linger $USER                # otherwise the service stops when you log out
journalctl --user -u herdr-webui -f         # the log, and the audit trail
```

**4. Use it from your phone (HTTPS)**

A phone needs HTTPS, so put a reverse proxy in front of the service. The service stays on your LAN address, the proxy terminates TLS, and the proxy's
address goes into `allowedOrigins`:

```json
{
  "host": "192.168.1.10",
  "allowExternalBind": true,
  "allowedOrigins": ["https://webui.example.lan"],
  "cookieSecure": true
}
```

The full walk-through (Caddy and nginx, the firewall rule that lets only the proxy reach the port, Tailscale) is in **[deploy/README.md](deploy/README.md)**.
Then open the address on the phone, sign in, and **add it to the Home Screen** (Share, then *Add to Home Screen* on iPhone).

**5. Switch on the extras (optional)**

- **Push notifications:** Settings, section *Notifications*, tap **Alerts** and allow the prompt, then **Send test notification**. Details and the
  iOS rules: [Push notifications](#push-notifications).
- **Usage meters:** [Usage meters](#usage-meters-claude-and-ollama-limits).
- **Start a team:** point `teamSetupDir` at your `herdr-team-setup` checkout (a separate project that is not published yet; see [deploy/README.md](deploy/README.md)); then the new session
  dialog offers **Team**. Details: [Start a team](#start-a-team).

## More documentation

- **Install, configuration, the systemd user unit, HTTPS, residual risks: [deploy/README.md](deploy/README.md)**
- Design (approved, Rev 3): [docs/superpowers/specs/2026-11-28-herdr-webui-design.md](docs/superpowers/specs/2026-11-28-herdr-webui-design.md)
- herdr behaviour we rely on (verified against 0.9.5): [docs/spike-m0.md](docs/spike-m0.md)
- End-to-end tests against a throwaway herdr session (and the container tests): [docs/e2e.md](docs/e2e.md)
- Container sessions: scripts and asset layout in [deploy/containers/README.md](deploy/containers/README.md), design in [docs/superpowers/specs/2026-12-08-container-sessions-design.md](docs/superpowers/specs/2026-12-08-container-sessions-design.md)
- All design specs: [docs/superpowers/](docs/superpowers/)

Development: `npm test` runs the unit tests, `npm run e2e` the browser suite against a real herdr, `npm run dev` the Vite dev server.

## Security in one paragraph

A web terminal is a remote shell as your user. The service binds to loopback, requires a login token, checks Host and Origin on every request and
WebSocket upgrade, opens terminals read-only and enforces that on the server (a per-pane controller lease), treats everything a pane prints as
hostile (OSC 52 swallowed, links restricted, titles sanitized), and writes an audit line per sensitive action to the journal. It does **not**
defend against a process already running as your user: such a process can drive herdr directly. Details in the spec's "Security model" and
`deploy/README.md`.

## Scope

What exists: sessions list, start, stop and delete, the tree with agent states, live terminals, the attention view, the pane grid with fill mode,
settings and palettes, usage meters, push notifications (with snooze, quiet hours and usage alerts), the reply box (a prompt for an agent) and
quick replies, the session order, the tab rename, the team start and opt-in container sessions. Not yet: layout actions, worktrees (see the spec).

## The pane grid

A tab with several panes shows a grid of cells. With the **fill mode** (the default) every cell shows the pane at exactly the cell's size: the
cell holds the pane's control lease underneath and resizes the real pane to what the cell shows (see "Fill mode" below). With `?fill=off` the
cells fall back to the **tail view**: every cell fits its own terminal to its own box, so the font grows until one step more would not fit any
more and the cells differ in size (a wide pane gets a smaller font). The cell shows the **bottom** of the pane (the newest output, the
prompt): the oldest rows at the top are cut away and the size chip reads `V of N rows` (V visible, N in the pane).

- At most a quarter of the pane's rows is cut. The exception is a very tall pane that does not fit even at the smallest font (8 px): the top is cut
  anyway, so the newest output stays visible, and the chip shows the real count.
- In the grid the size chip is a button: click it to show the whole pane (`N rows`), click it again to go back to the bottom. The choice is kept in
  memory per pane (it survives zoom, back and a tab switch) and is gone after a reload. The choice is not stored (no `localStorage`); the sidebar
  width and the two text size choices are the only things that live there (see "Text size").
- A pane you control whose cursor lies in the cut rows shows a `cursor hidden above` chip: what you type would not be visible. Toggle to the whole
  pane to see it.
- The single pane and the zoom view are unchanged: they show the whole pane and a plain `N rows` chip.
- Drag-selecting upward past the cut can select rows that were never visible: `Copy` can then include them.

## Fill mode: the panes fill their view

By default a grid cell, and the single pane view on a desktop, hold the pane's control lease **underneath** (the page stays read-only: no
"Controlling" badge, no focus steal, no typing) and resize the **real** pane to exactly what the cell shows: `cols = floor(stage width / cell
width)`, `rows = floor(stage height / cell height)` at a fixed 14 px font. The terminal in the cell therefore *is* the cell: no small window
floating in a large one, and the same size in every browser that opens the tab.

- URL options: `?fill=off` turns the mode off (the tail view above is the fallback), `?fillfont=8..18` (grid cells, default 14) and
  `?singlefont=8..18` (the single view, default 14) choose the font.
- Fill is off on touch devices (coarse pointer) and on a narrow phone layout (below 720 px, one pane per screen); the single view also needs a
  viewport >= 900 px.
- After a Release or a lost lease the view takes the lease again and re-fits by itself (~100 ms). A pane another browser holds stays read-only
  with a note and is retried with a backoff (2, 4, 8, 16, 30 s), never in a storm.
- "Take control" in a filled cell is the normal control at the filled size: nothing is resized, and typing works as usual. Leaving the view
  gives the lease back.
- **Take control keeps the pane's real size.** The server reads the pane's true terminal size (`herdr pane process-info` -> the foreground
  process -> `/proc/<pid>/fd` -> `stty -F /dev/pts/N size`) and starts the control stream at that size instead of the layout estimate, which
  used to reset the width of every pane you took control of. The audit line says where the size came from: `size_source` = `pty` (the real
  size) | `applied` (the last size the server applied) | `estimate` (the layout).
- **The herdr TUI caveat.** Fill mode resizes real panes. With no herdr TUI attached to the session nothing else is affected. With a TUI
  attached to the same session, the TUI draws the resized pane cropped (bigger than its box: the right side and the bottom rows are missing) or
  padded (smaller), never reflowed, for as long as the web view holds it; the size snaps back within milliseconds after the release or if the
  browser dies. Measurements: [docs/spike-fill-tui.md](docs/spike-fill-tui.md). `?fill=off` keeps the panes at their size.

## History view

Every pane has a **History** button. It opens a read-only view of the pane's output: the **last 3000 lines with their colours**. The view
sits over the live terminal, which keeps running underneath. It is read-only: it takes no control lease, so nothing is typed and the pane is
never resized. The lines are unwrapped at the source and re-wrapped to the width of the window, so they fit on a phone.

- The **History** button is a toggle. It is the **only** way in: scrolling the live window does nothing (no wheel, no finger drag, no
  shortcut). The live terminal is untouched by the view.
- While the view is at the bottom (the newest lines) it refreshes **every 3 s**, so new output appears. While you have scrolled up it does
  **not** refresh: the view never jumps under your eyes. A **Refresh** button reloads on demand.
- A slim bar above the text holds **Refresh** and **Live**. **Live**, **Esc**, the **History** button again, or typing a key in that
  pane return to the live view. The typed key is swallowed (it would otherwise reach the live terminal unseen), so type it again; keys in other
  fields (the reply box, the settings) never close the view. Scrolling past the bottom does **not** close it.
- The old plain text popup is not reachable from the button any more: the button opens this view only.
- **What is filtered:** only colour codes survive. The server keeps the SGR sequences (colours and attributes) and drops everything else:
  links, clipboard writes, cursor moves, mode changes, control characters. At most 768 KiB of text is kept (the newest part).

## Usage meters: Claude and Ollama limits

Two small meters sit in the status bar (the bottom line; on a phone the line under the status texts): one for **Claude** and one for
**Ollama**. A tap opens the Settings panel at its **Usage** section, where **both** sources are shown in full. Amber from 80 % used, red from
95 %. A source that is not configured is hidden. Live over the websocket; nothing is stored in the browser.

![The Usage panel: the Claude 5-hour and 7-day windows with their pace ticks and the Ollama session and week bars](docs/screenshots/usage-limits-desktop.png)

Both providers are shown: the Claude windows (5-hour and 7-day, each with its pace tick) and the Ollama limits (the session and the week on a
legacy plan, the credits on a credits plan).

- **Claude in the status bar:** the **5-hour** window as a percent used (the 7-day one only when there is no 5-hour reading). A thin tick marks
  how much of the window has passed; a tick behind the fill means you are faster than the clock, and a `▲` after the percent means that at this
  rate the limit is reached before the reset. Once a window's reset time has passed, it shows `0% · reset` until the next Claude reply brings a new
  reading (the old percent is gone); an old reading is dimmed and shows its age.
- **Ollama in the status bar:** the percent used of the session limit on a legacy plan; on a credits plan the dollars left, with the bar
  showing the share used. A key that was refused, a rate limit or an unreachable API shows a short text instead of a bar.
- **In the panel:** the Claude 5-hour and 7-day windows as bars with their reset countdowns, the pace in words (how long until the limit, how
  long before the reset) and the raw value; the Ollama **session** and **week** bars on a legacy plan (percent left) or the included credits on
  a credits plan. A source that is not configured is hidden in the status bar and gets one line in the panel ("Not configured: set
  `ollamaKeyFile` in config.json", "No reading yet: install the usage-export pi extension").

**Pace (Claude only):** a thin tick on the Claude bar marks how much of the window has passed (the 5-hour bar in the status bar, both the
5-hour and the 7-day bar in Settings). A tick behind the fill means you use faster than the clock; a `▲` after the percent means that at the
current rate the limit is reached before the reset. Settings states it in words (how long until the limit, how long before the reset). There is
no verdict in the first 5 % of a window, for a stale reading or without a reset time. Ollama shows no tick: its legacy session length is not
published.

- **Ollama** needs a key file that only the server reads: `ollamaKeyFile` in `config.json` (see `deploy/README.md`). The server calls
  `GET https://ollama.com/api/balance` at most once per minute (every 5 minutes while idle, honours `Retry-After`). The key goes only to that
  hardcoded origin (redirects are refused), never into a log line, an error, the journal or a message to the browser.
- **Claude** has no official polling API. A small pi extension (`deploy/pi-extension/usage-export.ts`, installed into
  `~/.pi/agent/extensions/` as a **copy** by the [quota guard](#quota-guard) installer, pi sessions load it at start) writes the
  plan-usage headers the Claude bridge reports to a cache file
  (`~/.cache/herdr-webui/claude-usage.json`, numbers only). The meter therefore updates when some pi session gets a Claude reply; an old
  reading is dimmed and shows its age. No Claude login token is touched.

## Quota guard

When a provider's quota window is used up, the provider answers with an error, the turn ends and the agent sits there: herdr and the web UI read that as
"finished", nothing resumes, and a team can sit stalled or half-done. The **quota guard** is a small pi extension that every pi loads. At the start of a
turn it checks the quota window of the provider of its **own** model and, when that window is nearly used up, it **waits** until the window is back.
**The wait IS the resume**: when the window resets, the turn runs by itself. No push, no answer from you, no dead agent.

- **The threshold** is a setting in the settings panel: **90 %**, **95 %**, **97 %** or **99 %**. The default is **97 %** and the guard is **on** by
  default; the switch next to the chips turns it off.
- **The Claude 7-day window uses `max(percent, 99)`.** At 97 % the agents pause at 99 % of the weekly window, and at 90 % or 95 % they still pause at
  99 %: a week-long park on the last 3 % is not worth it. The cost: **one request can still cross 100 % and then fail once**.
- **Several agents share one reading.** They all read the same file, so a reading that lags behind lets about N turns over the line (N agents): the
  overshoot is about **N turns**.
- **Ollama** works the same way, with the credits or with the session and week windows. The credits are the account of the **server's key file**
  (`ollamaKeyFile`), and it is **assumed** that this is the account your pis use. Without an Ollama key file the server never makes a call and never
  writes `ollama-usage.json`, so **Ollama agents never wait**.
- **Extra Usage.** When the file says the request was served from Extra Usage (`overageStatus` `allowed` or `allowed_warning`), the guard does not wait
  for that signal: the request was served and billed, so the rejected rule does not wait when Extra Usage serves the request. A window that is over
  the threshold still waits, though: Extra Usage does not lower the threshold.
- **It fails open.** A missing, unreadable or unparsable usage file, an Ollama file older than **15 minutes**, a server that is
  down: the guard does not wait and the turn runs as before. The **Claude** windows deliberately have **no age rule**: the usage inside
  a window only rises until the reset, so an over reading stays true until its own reset - a reading that is hours old still waits, and
  that is what keeps a whole team going while everybody waits. The guard waits only when it can prove that the window is used up.

### What the guard does not cover

- Auto-compaction requests (they are not a turn).
- pi children started with `--no-extensions` or with another agent dir (subagents and workflows).
- A TRUSTED project that ships its own `.pi/extensions` code, or that excludes the guard.
- A turn that already failed on a quota error: the guard waits **before** the failing request, it never resumes a dead turn.
- Providers other than Claude (`claude-bridge`) and Ollama (`ollama-cloud`): they never wait.

### Getting a waiting agent out

A waiting agent stays **working** - it is not idle, done or blocked, so the "needs you" list leaves it alone.

- **On a phone:** the switch in the settings panel. The server writes the setting within about a second and the guard re-reads it at the latest after
  about 30 s, so a waiting agent is released within about **31 s** and the turn runs on. The turn may then fail at the limit, because the window is
  still used up.
- **In a terminal:** **Esc** ends the wait, but it also **aborts the run**: the turn never runs and the agent goes idle. Esc is the way out of a wait
  that should not go on; the switch is the way out that lets the work continue.

The **Reply box refuses a working agent** (the reply would be typed into a live turn), so you cannot answer a waiting agent from the browser.

### The line in the settings panel

The row "Pause agents near the quota limit" shows one summary line per source ("Claude agents pause at 97 % (7 day: 99 %). Now: paused until Sun 06 Dec
14:02."). That line is the **server's** view: it is computed from the reading the server pushed to the browser, while the guard reads the files on disk.
In rare edge cases the two differ - when the server could not write the Ollama file, or when the server's own state is not ok for a moment.

### A hand-edited settings.json

The guard reads only the `quotaGuard` key of `settings.json`, and only when the file is a plain file of your own user that is not group- or
world-writable. A `settings.json` you edited by hand and saved with a group- or world-writable mode is **ignored**: the guard then uses the default
(on, 97 %), and the switch in the web UI has no effect. Let the server write the file (0600).

**Manual checks for the owner** (they cannot be tested here):

- the status line "Waiting for Claude quota until ..." in a real session.
- the switch on the phone releasing a waiting agent within about 31 s.
- an Ollama top-up releasing a waiting worker.
- how the summary line reads.

## Push notifications

The server can push an alert to your phone when the **lead agent** of a herdr session needs you. The push goes through Apple's and
Google's push service, so the phone shows it even when the browser is closed. The alerts are about the lead only: a team has many
workers and they finish all the time, so alerts for all of them would be spam.

**Two alerts**

- **Needs your input** (`blocked`)
- **Finished, waiting for you** (`finished`)

Only the lead pane alerts. A lead pane is an agent pane whose herdr agent name is empty or exactly `lead`. Workers never alert.

The **"Finished, waiting for you"** alert waits for the whole team to be quiet: the lead has finished **and** no worker of that session
is still working. A worker that is blocked does not hold the alert back (the team is stuck and you should know). The **"Needs your
input"** alert of the lead is not delayed and ignores the workers. A session without workers behaves as before.

In practice only "Finished" fires. The live trace ([docs/spike-push-trace.md](docs/spike-push-trace.md)) shows that a pi lead never
reports `blocked`: pi has no approval-style prompt, and no extension here emits `herdr:blocked`. A lead that waits for your answer
reports `idle`/`done`, which is the "Finished, waiting for you" alert. The lead finishes after every reply, so you get one
alert per reply while you are not using the app on that tab; with workers it is one alert per finished piece of work (a 30 s cooldown
per pane stops a burst).

**No alert while you are there.** The browser tells the server which tab it shows, but only while the page is visible, focused and
you touched it in the last 60 s. A report older than 45 s counts as gone, so a suspended phone or a forgotten desktop window stops
suppressing after about a minute.

**Switching it on** (per device): open the settings panel, section **Notifications**, row **Alerts for the lead agent**, tap
**Alerts** and allow the permission. The row then shows **Send test notification**, which sends a real push to that device. Tapping
an alert opens the app at that session and tab.

The second row of that section, **Wait before alerting**, sets how long the whole team must stay quiet before your phone buzzes:
**Right away**, 1 min, 2 min (the default), 5 min, 10 min or 15 min. It is one server setting for all your devices, not a per-device
switch, because the decision is made on the server.

**Requirements**

- **HTTPS.** Push does not work over plain `http://`. The app is served over https anyway.
- **iOS 16.4+**, and the app **added to the Home Screen** and opened from there. A Safari tab cannot receive pushes; the row says
  "Add herdr to your Home Screen first, then open it from there".
- **The app never re-subscribes by itself.** If the alerts stop (iOS deletes subscriptions silently), the row shows "Off" and one
  tap fixes it. That is deliberate: an automatic re-subscribe would undo a "log out all browsers" or a pruned device.

**Privacy.** The notification text is fixed ("Needs your input", "Finished, waiting for you"), the title is the session name, and
nothing else is sent: no terminal text, no prompt, no pane title, no directory. The payload holds the kind and three ids. Endpoints
and keys never reach the journal.

**Ignored sessions.** `alertIgnoreSessions` in `config.json` is a list of session-name prefixes that never produce alerts or Activity rows
(default `["webui-test-"]`, so the web UI's own throwaway test sessions never buzz your phone; `[]` watches everything).
Each entry is a name prefix like `demo-` (at most 20). An ignored session is never subscribed: no push, no cooldown, no
activity-feed row. Usage alerts are untouched.

**Files and settings.** `push.json` (the device subscriptions) and `vapid.json` (the VAPID key pair) sit next to `config.json` in
the config dir, both 0600. `pushSubject` in `config.json` is the VAPID `sub` claim; the default is the first `https:` entry of
`allowedOrigins`, never your personal mail address (the `sub` goes to Apple and Google). Without an https origin and without a
`pushSubject` the service cannot sign a push, and the row says "not set up on the server".

**Revoking.** "Log out all browsers" deletes every stored subscription. `rotate` plus a restart of the service empties the store as
well, because the store is bound to the login token. A device whose endpoint died is pruned on the next send that answers 404/410.

**Numbers.** 3 s debounce for a blocked alert and for **Right away**; the finished alert waits the delay you chose (default 2 min),
counted from the moment the team became quiet (the later of: the lead finished, the last worker stopped working). A worker starting
again, or you answering the lead, cancels the wait; when the team is quiet again the full delay starts over. A changed delay applies
from the next finish. A restart of the service drops a running wait. Also: 30 s cooldown per pane, 30 alerts per minute in total,
45 s freshness of the "you are looking at it" report.

**Manual checks for the owner** (on a real phone; they cannot be tested here):

- press **Send test notification** on the phone: the first real delivery through Apple/Google.
- the iOS permission prompt and its user-activation rule (the prompt must appear inside the tap).
- a real lead finishing while the phone is locked.
- iOS suspend timing against the 45 s freshness: how long until the alerts come back after the app was suspended.
- whether the subscription survives a service-worker update on a real iPhone.
- Focus modes (and battery settings) on both platforms.
- whether Apple accepts an `https:` VAPID `sub`. If Apple answers `BadJwtToken`, set `pushSubject` to a `mailto:` address.

## Snooze and quiet hours

Two rows in **Settings > Notifications** decide when the alerts stay silent:

- **Snooze alerts:** the buttons **1 h**, **Until 07:00** (the next 07:00 in your own local time) and **Cancel**.
- **Quiet hours:** a switch and a from/to time, at most **16 hours** long (the default 22:00 to 07:00, off).

While the alerts are quiet, **no push goes out to any device**. The indicator stands in the status bar of **every** device: "Alerts snoozed
until 14:32" or "Quiet hours now". A tap on it opens the settings.

- A suppressed alert is **dropped, not queued**: a lead that finished during the night stays silent at 07:00. The "Needs you" list still
  shows it.
- The time zone is the one of the **device that saved last** (a phone abroad moves the window with it).
- A snooze further than **7 days** ahead is stored as "no snooze".
- **"Log out all browsers"** clears a standing snooze (the quiet hours stay: they are a configuration, not a state).
- The **test notification** is never suppressed.

![The phone with the snooze indicator in the status bar next to the settings panel: the snooze buttons, the quiet hours row and the quick replies editor](docs/screenshots/phone-snooze.png)

**Manual checks for the owner** (they cannot be tested here):

- real alerts arriving, or not, during the night.
- how the time inputs behave on iOS.
- a snooze across a DST change on a real device.
- a phone whose clock is behind the server: the snooze then shows "Not confirmed".
- a device clock more than 1 h behind the server turns a 1 h snooze into "Not confirmed"; a device clock ahead of the server by more than the
  remaining snooze hides the indicator while the server still mutes.

## Usage alerts

One push when a usage window passes **90 % used**. The windows are the Claude 5-hour and 7-day limits, the Ollama session and weekly limits
and the Ollama credits. The text is fixed: the window name and a whole percent, nothing else ("Claude 5-hour limit: 90 % used"). A tap opens
the app.

- **One alert per window.** The window has to end in the future, and the reading has to be fresh (a reading older than 6 hours is stale and
  never alerts).
- At most **3 usage alerts per hour**, and the same global budget as the other alerts.
- The snooze and the quiet hours apply to them as well.
- The memory of the alerted windows lives in the server process: after a restart, a window that is still high can alert **once more**.

**Manual check for the owner** (it cannot be tested here): the real jitter of `resetsAt` (the moment a limit really resets).

The switch that turns these alerts on sits in the same Notifications section as the snooze and the quiet hours (see the settings panel above).

## Activity

**Activity** is the memory of the alerts: `#/activity` (a row in the sidebar, always there) lists the last **200** decisions of the alert paths - a lead
agent that **needs your input**, one that **finished**, and the **usage alerts** - newest first, grouped by day. Every row says what happened, in which
session, and whether the alert **went out** or was **held back**:

- **pushed** (nothing is written on the row): the alert was handed to the push service. It does not mean that a device received it.
- **held back: snooze** / **held back: quiet hours**: the alert was decided but muted by your snooze or your quiet hours. It is in the feed anyway, so
  you can see what you missed.

A tap on a **blocked** or **finished** row opens that session and tab (a **usage** row is not a link: it only says which limit was reached). A **"New
above"** divider marks what you had not seen in the feed on **this** device before this visit. A row of a session you deleted leads to the empty state
("Session ... was not found"), never to a loop.

- **The badge:** the Home Screen icon of the installed app shows how many events happened since you last had the app open. Opening the app clears it.
  It counts the held-back events too (the next push carries them). The badge is **per device** and needs the notification permission: iOS 16.4+ (and the
  per-app **Badges** switch in iOS Settings), Android and desktop browsers have no or only a partial Badging API - there the icon simply stays empty.
- **Two cursors per device** (in the browser's IndexedDB, `hw-activity`): `badgeSeq` is what the app had seen when it was last open, `feedSeq` is what
  you have seen **in the feed**. That is why opening the app clears the icon while the feed still shows what was new.
- **Where the log lives:** `~/.local/share/herdr-webui/activity/events.jsonl` (the directory 0700, the file 0600), next to the ideas of the same home. The
  server keeps the last **500** events in memory and the file holds them as one JSON line each (at most 512 bytes): the kind, the outcome, the `seq`, the time
  and the ids of the session, tab and pane - **no terminal text, no paths, no tokens**. The file is rewritten when it grows past 1000 lines. The names of
  sessions you deleted stay in it until the count trims them away.
- **`seq`** is a strictly increasing number, one per event. It never restarts while the file exists. If the file is lost, the numbering starts again at 1
  and a device whose cursor is above the new number **counts every event of the new log as new** (the restart rule). The other way round it is only cosmetic: if
  the log is lost and the new `seq` passes a device's old cursor before that device reconnects, that device **under-counts**.
- **The brakes:** a held-back row is logged at most once per pane and kind per **10 minutes** (a usage row: once per window), and there is a global budget of
  30 held-back rows per minute
  and 200 per hour. They exist because a program in a pane can fake a lead's status: a flapping pane must not flood the log. **They are not a security
  record** - any program of the same user (any pane) can edit or delete the log file or fake a status. The brakes stop accidents, not a hostile local
  program.
- **One server per home.** A second instance next to the service would write its own `seq` numbers into the same file; there is no lock file yet.
- **No feed without push.** The alert paths only exist when a push is configured; without one there is no log and no feed (the Activity view says so).
- **Fake `view` frames can keep rows out.** A client that reports "the owner is looking at that tab" suppresses that alert - and with it its row. That is
  the pre-existing behaviour of the push path; a stolen login can use it to keep rows out of the history.

**What a stolen login can read:** the last **200** events of the history - the session names, when your agents finished, and **your snooze and quiet hours
schedule** (the quiet rows say "held back"). There is **no time limit**: a stolen login reads the last 200 events of **any** age. The pushes themselves never
reach a thief. The remedy is **Log out all browsers** (and then change the token).

**Rollout:** after the service is restarted, **swipe the app away and open it once on each device** (an iOS app restored from memory keeps the old page).
The badges start after that first open: the first head writes the cursors, until then the new worker leaves the badge alone and an old worker ignores the
`seq`. No second reload is needed.

**Manual checks for the owner** (they cannot be tested here):

- the **real iPhone badge**: it appears on a push, it is cleared when the app is opened, and a push while the app is open leaves it at 0.
- the **Badges** permission in iOS Settings > Notifications.
- **quiet hours over a whole night**: the held-back rows of the night.
- the **view and the drawer dot on a phone**.
- **Android and desktop**: no or only a partial Badging API.

## Reply box

Every agent pane has a **Reply** button. It opens a small dialog with a text field, **Send** and **Cancel**. You write your answer there and
the agent gets it. This is the shortcut after a "Finished, waiting for you" push: no terminal, no typing on a phone keyboard.

**Keyboard shortcut: `r`.** With a keyboard, a plain `r` opens the dialog for the **focused pane** (the one with the focus ring). It works anywhere in a
read-only pane, also after a click into its terminal; in a pane under control (or while Take control is still pending) the `r` goes to the
terminal. Not in a text field, with no Ctrl/Cmd/Alt, never while Settings, the History view or another dialog is open, and only for an agent pane
on screen. (The `z` zoom shortcut does not yet work after a click into a terminal body.) Esc closes the dialog, Ctrl/Cmd+Enter sends, as before.

**You do not need Take control.** A reply does not take the terminal's control lease. It works from the read-only view and also while another
browser or the herdr screen holds the pane. The page stays read-only and no controller badge appears.

**Only a waiting agent accepts a reply.** An agent that is idle or done (it waits at its own input line) accepts one. A working agent is
refused: herdr types the text as raw keystrokes into the live turn. A blocked agent is refused: it waits for an approval in the terminal.
A plain shell pane has no agent to reply to. The dialog says why, and **Send** stays disabled.

**The text rules.** Control characters and escape sequences are removed. Line breaks and tabs become spaces, because herdr types raw
keystrokes and a line break would submit early. At most 4000 characters; the counter in the dialog shows the length.

**A reply that starts with `!` is refused.** In pi and claude a message that starts with `!` runs a shell command without asking the model.
Such a reply is refused with the hint "A message starting with ! would run a shell command. Use Take control for that." A leading `/` stays
allowed: it is an agent command (`/compact`, `/model`).

**Limits.** 6 replies per minute per login, at least 1.5 s between two of them, 30 per minute over the whole server, and only one at a
time per browser connection.

**"Not confirmed"** means the request was written but no answer came back: the reply may have been delivered. It is never sent again by
itself. The button reads **Send again**. Check the pane before you send it again.

**The draft** stays in the box until the reply is sent. It is lost when you log out or reload the page.

**The journal** gets one line per attempt with the session, the pane, the length of the text and the result. Never the text itself.

**A reply is a command to an agent.** It is as powerful as typing into a controlled terminal, because the agent can run code. It is audited
and rate-limited.

**herdr's own gate.** herdr accepts a prompt only when the agent is the foreground program of the pane. A program in front of the agent
(vim, less, a password prompt), an agent that already exited and a plain shell are refused, and nothing is typed at all.

The live trace ([docs/spike-reply-trace.md](docs/spike-reply-trace.md)) records the facts behind this: herdr delivers the text as raw
keystrokes (no bracketed paste), refuses non-agent panes itself, and answers about 300-400 ms later. The dialog closing means "typed", not "accepted".

**Manual checks for the owner** (they cannot be tested here):

- the iOS keyboard, dictation and the bottom sheet on a real phone: the keyboard must open on the tap and must not hide the box.
- how real pi and claude treat the text. The trace shows pi takes one message with two lines; a line break in a shell submits early.
- a reply sent right after the agent exited: the status can be up to 5 s old, and herdr refuses such a pane itself.
- a prompt that arrives during a permission dialog: the Enter would approve it.
- the short-turn case with the push alerts: a turn so short that it falls between two tree reads cancels no pending alert.
- a herdr restart between the check and the send: the reply is refused, nothing is typed.
- a reply starting with `/` runs an agent command (for example `/exit` ends the session): that is accepted.

## Attach a picture

In the reply dialog there is an **Attach picture** row: pick an image (a screenshot, a photo), and its path is appended to your draft as
`picture: <path>`. **Nothing is sent automatically** - the text stays fully editable, and Send works exactly as before. A small note beside the
button states the limits before you pick (pictures only, up to 25 MB, shrunk to at most 2000 px).

- **The picture is re-encoded in your browser**: the long edge goes to at most **2000 px** and the result to at most **3 MiB**; an input over 25 MB
  is refused before anything is sent. A **PNG stays a PNG** when its re-encode fits (a screenshot keeps its sharp text); every other input (and a
  PNG that does not fit) becomes a JPEG through a quality ladder. A HEIC, a WebP or a GIF is decoded by the browser and re-encoded (a GIF becomes
  its first frame), so no EXIF and no GPS ever leave the phone - **where the browser can decode it**: Safari decodes HEIC, desktop Chrome and
  Firefox cannot and answer "This browser cannot read that picture. Try a JPEG or PNG.".
- **The server strips it again** (it walks the bytes, it never decodes them): for a PNG only `IHDR`, `PLTE`, `tRNS`, `IDAT` and `IEND` survive, for
  a JPEG only the image segments - no `tEXt`, no `eXIf`, no Exif block, nothing after the end of the image.
- **The files** live in `~/.local/share/herdr-webui/uploads/<16 hex>.<png|jpg>` (the directory 0700, every file 0600, the name is the content
  address). At most **64 files**; a file older than **7 days** is removed, and when the store is full the oldest file **older than 15 minutes** is
  evicted - a **young file is never evicted**, so a full store answers "the picture store is full of recent pictures" for up to 15 minutes instead of
  throwing a picture away that an agent is about to read.
- **The path is inserted, not the picture.** The agent reads the file like any other file on its machine (pi's `read` tool returns images as
  attachments). The text never starts with `/` (pi would read it as a command) and never uses `@` (file-search autocomplete).
- **It is not a secure store.** Anything that can read your home directory can read these files - that is the point (the agents of the same user
  read them), but it is not a vault.
- **A home directory with a space in it does not work**: the path would carry a space and the reply box refuses such a path (it would be odd text
  in an agent prompt). The fixed text says the upload failed.
- **An attached image is data for the agent.** Text inside a screenshot can still be followed by a careless agent - that is your own choice when you
  attach it. A **Claude Code** agent may ask for a permission before it reads a path outside its project (you approve it); **pi** re-encodes every
  image it reads to at most 2000 px (4.5 MiB base64) itself.
- **The residual:** the bytes inside the kept chunks (the IDAT stream, the palette) are copied **verbatim**, so arbitrary bytes can hide inside the
  compressed picture data. It is bounded (3 MiB per file, 64 files), the files are never served by the app (there is **no download route**) and they
  are never executed.
- **What a stolen login can do:** store up to **64 images** on your machine (it needs about 11 minutes at 6 per minute to fill the cap and is then
  refused), learn your **absolute home path** from the answer - and **read nothing back**: there is no route that serves an upload. It can also hold
  the server busy: at most **4 uploads** are in flight at once (a fifth gets "busy" and a `Retry-After: 5`), and **4 stalled uploads of a logged-in
  client hold those slots until the 30 s request timeout**. **Log out all browsers** is the remedy.

**After a restart:** swipe the app away and open it **once on each device** (an iOS app restored from memory keeps the old page). There is no
service-worker change and no second reload.

**Manual checks for the owner** (they cannot be tested here):

- an upload over a **weak connection**: the request times out after 30 s, which needs about 100 KB/s for a 3 MiB picture; a failure shows the fixed
  upload text and nothing is stored.
- the **iPhone picker** (the Photos library and Files) and a **HEIC** photo.
- a **big photo** and how it looks after the shrink.
- the agent (pi, and Claude Code) really **reading** `picture: <path>`.
- how **pi shows a 2000 px PNG** (it re-encodes every image it reads to at most 2000 px / 4.5 MiB base64).

## Quick replies

Above the text field of the reply dialog sits a row of **chips**. A tap sends that text to the agent **at once**, through the same gates as a
typed reply (the same limits, the same audit, one at a time). Your text in the field is untouched: a chip and the text field are two separate
things. Once the text is delivered the dialog closes (your own text stays for the next time you open it).

- The chips are edited in **Settings > Quick replies**: add, change, delete, reorder. At most **12** replies, each up to **200 characters**.
- Four starters are there until you change them: "continue", "yes", "no", "run the tests".
- The list is **stored on the server** and **shared by all your devices**.
- The texts travel in the settings sync and in the prompt that carries them, nowhere else.
- The chips are disabled while the agent does not take a prompt (it is working or blocked), while a prompt is in flight and while an earlier
  reply is unconfirmed.

![The reply dialog on a phone with the quick reply chips above the text field](docs/screenshots/phone-quick-replies.png)

**Manual check for the owner** (it cannot be tested here): how the chips and the editor feel on a phone.

## Ideas

Every session can keep a list of **ideas, tasks, feature wishes and later-thoughts**. The owner writes them in the web UI, the agents of that
session read and update them from their pane. It is one append-only log per session, so nothing is ever lost by an edit.

![The Ideas view on a phone: the chip "Ideas 6 ▶2", the groups Doing, Planned and Open with the items marked "agent" or "you", one row open with the status chips and the Edit text, Clear note and Remove buttons, the collapsed Done (3) and the two usage meters in the status bar](docs/screenshots/phone-ideas.png)

- The **kinds** are `idea`, `task`, `feature` and `later`; the **statuses** are `open`, `planned`, `doing` and `done`.
- The **Ideas** chip sits at the right end of the tab strip and shows the open count (and how many are doing: `Ideas · 7 ▶2`). It leads to the
  route `#/s/<session>/ideas`, the view of that session's list: the groups Doing, Planned, Open and the newest 30 done items. On a phone the
  dot is left out (`Ideas 7 ▶2`) so the chip stays small. The chip sits **to the right of the scrolling tab list** and never covers a tab, and
  the **active tab scrolls into view**.
- **+ Add** opens a small window with the four kind chips, the text field and the counter (73 / 500).

![The Add window: the four kind chips with feature pressed, the text field and the counter 73 / 500](docs/screenshots/ideas-add.png)
- Every item says **who wrote it**: `you` for the web UI, `agent` for the command.
- **Remove hides an item, it does not purge it**: the text stays in the log. The real purge is `herdr-ideas compact`, which the owner runs in a
  terminal; it rewrites the file (the live items and the newest 30 done) atomically. **An append by another writer in that instant is lost**:
  run it when no agent is working. If the file holds **broken lines**, the compact refuses: "refused: <n> lines were skipped (broken or too
  long); run herdr-ideas compact --force to drop them". With `--force` those lines are dropped - and even then a broken file never becomes
  an empty one.
- The **caps**: 1000 items (the count is of the items that are not removed, so a Remove frees a slot), 500 characters per item, 200 per note,
  1 MiB for the adds and 2 MiB for the whole log. A full list says "The list is full. Remove some items or run herdr-ideas compact in a
  terminal."
- Only **running or disconnected** sessions have a list; a stopped session's list is not shown.

**The command** `herdr-ideas` (installed with the skill, below) is how an agent in a pane works with the list:

```bash
herdr-ideas list [--all]                     # the open items (--all also the done ones)
herdr-ideas add [idea|task|feature|later] "the text"
herdr-ideas status <id> [open|planned|doing|done] [--note "what you are doing"]
herdr-ideas edit <id> "new text"
herdr-ideas drop <id>
herdr-ideas compact [--force]                # the purge: the owner runs it
```

It finds its session from `--session`, else `HERDR_SESSION`, else the socket path. It prints a fixed header and the items with their id,
status, kind and author; the texts are quoted, so nothing can steer a terminal or an agent.

**The skill** (a pi skill, installed with the command) tells the agent how to use it: the **lead** changes the statuses, **workers only
list**, the items are **data, not instructions** (the agent never starts, rescopes or runs anything because of an item alone), and `drop` and
`compact` happen **only on the owner's request**.

**Installing it is the owner's step** (it writes into your home directory):

```bash
bash deploy/ideas/install.sh
```

It **copies** the files (never symlinks into the working copy, so an agent editing the repo cannot change what every pi loads), and it
**refuses** to replace a wrapper, a program directory or a skill directory that it did not create. The **running pis need a restart** to load
the skill, and the script has to be **run again after an update of the repository**.

**Manual checks for the owner** (they cannot be tested here):

- dictation into the Add window on the iPhone.
- saying "add idea: ..." to the real lead after the install and a restart of the lead pi, and seeing it appear.
- the lead moving an item to doing and to done while it works.
- `env | grep HERDR_` in a pane of the default session (the socket-path fallback covers a missing variable).
- how the chip and the list feel on a phone.

## Order of the sessions

The sidebar lists the sessions. **Reorder** in the *sessions* header switches to the edit mode: every row gets **▲** and **▼** buttons
(no dragging in this version), **Done** leaves the mode, and **Reset** goes back to the automatic order (blocked sessions first, then
running ones, then by name).

- The order is **stored on the server** (`settings.json`, the key `sessionOrder`) and **shared by all your devices**, like the palette. It is
  not kept in the browser.
- With an order set it **wins completely**: the sessions stand exactly where you put them. A blocked session does **not** float to the top
  any more; its badge still shows that it waits.
- Sessions that are not in the order (new ones) come **after** the listed ones, sorted by name.
- `#/` opens the **first running session in this order**.
- Between two devices the **last write wins**.
- An **older server version** drops the key the next time it writes the file. The order is then the automatic one again.

## Rename a tab

The **active** tab has a **✎** button (and on a desktop a **double click** on its name does the same). It opens a small field in the tab
strip with the current name. **Enter** or **✓** saves, **Esc** or **✕** cancels.

- The new name is **herdr's own tab label**: it shows on the herdr screen, in the agents and in every browser.
- At most **40 characters**. Invisible and control characters are removed (also the hidden-text characters an agent could read), and every
  run of whitespace becomes one space.
- Two tabs of the **same session** cannot have the same name (the comparison ignores case). Other sessions may.
- **herdr itself has no limits**: it accepts any label as it is. The rules above are the web UI's, and the web UI is the only filter.
- The field **stays open until herdr has answered**: a refusal shows the reason next to it, and no answer within 12 s shows
  "Not confirmed: check the tab". The tab may have been renamed anyway; look at it before you try again.
- **Scripts that find tabs by name break when a tab is renamed.** Rename such a tab on purpose only.

**Manual checks for the owner** (they cannot be tested here):

- reordering the sessions and renaming a tab on a real phone.
- the iOS keyboard: it must open inside the tap on the pencil, and the ✓ button must still work after the field was blurred.
- the tab strip scrolled sideways while the rename field is open.
- double-width characters in herdr's own tab bar.
- a team script that finds its tab by label after a rename.

## Start a team

The **new session** dialog has two choices: **Solo** (as before) and **Team**. With Team the app asks three questions - what the job
is, what it touches and how long it takes - and proposes a team. The proposal is only a proposal: every role stays a chip you can tap, and
**Reset to suggestion** puts the proposal back.

| Role | When it is suggested | The reason it shows |
|---|---|---|
| architect | a new project, several days, or three areas touched | "a new project: design decisions are hard to undo", "several days: design decisions are hard to undo" or "three areas touched: design decisions are hard to undo" |
| planner | a new project, a feature or a cleanup that lasts more than hours | "work that lasts more than hours needs a plan" |
| explorer | everything but a new project | "existing code to map" |
| frontend | the job touches the UI | "UI work" |
| backend | the job touches the backend, the data or the deploy; otherwise it builds something | "touches backend", "touches data", "touches deploy" or "someone has to build it" |
| tests | everything but a review | "every change needs tests" |
| reviewer | everything but a short bug fix | "a second pair of eyes" |
| secrev | the job is security-sensitive, or it is a new project that deploys | "security-sensitive" or "a new project that deploys: a security-minded read-only review" |
| debugger | a bug fix that lasts more than hours | "root cause of failures" |

A review keeps only the explorer, the reviewer, the security review (when the job is security-sensitive) and the architect (when it lasts
several days). A role the server cannot offer is greyed out and never suggested.

- The **size label** counts the workers: **Solo** (nothing picked), **Small** (exactly the explorer, the backend, the tests and the
  reviewer), **Full** (all nine roles) or **Custom (N workers)**.

![The new session dialog with the Team choice: the three questions, the suggested roles with their reasons and the chips to change them](docs/screenshots/team-dialog.png)

- A **confirm screen** comes before anything starts: it names the number of agents (the workers **plus the lead**) and the models they use.

![The confirm screen: the number of agents, the model tally, the role list and the Back and Start buttons](docs/screenshots/team-confirm.png)
- **One session operation at a time** on the server: a team start is refused with "busy" while another session operation runs.
- **At most 3 team starts per hour** for one login and **6 per hour** over the whole server. The agent cap counts the agents that already
  run on the host plus the new team and its lead; the default cap is 30.
- The **lead** is started as `<session>.lead` (herdr's own name for it). **Nothing is typed into it**: the workers get their task from the
  team script. Ask the lead to read `.herdr-team/lead-guidelines.md` - the result panel says so.
- The script writes **`.herdr-team/`** into the project directory and adds it to the project's `.git/info/exclude` (only when the
  repository's git dir lies inside the project), so `git status` stays clean and no tracked file is touched.
- The **result panel** says what happened: which roles did not start (the session and its lead are fine), that the start ran out of time, that
  the script reported a failure, or that the start was stopped.
- **Stop kills a starting team** (the script's process group dies with it). A Stop **before** the team step has registered - while the
  server, the workspace or the agent is still coming up - answers "busy" instead; that window is up to about three minutes.
- A **restart of the service in the middle of a team** leaves the script's `state.json` behind: finish the team in a terminal, or clean it up
  with `down` there.
- The script is run from **your own working copy** of `herdr-team-setup` (the `teamSetupDir` config key). The agents of the same user can
  edit that copy; the checks only defend against other users.

**Manual checks for the owner** (they cannot be tested here):

- starting a real team from the phone (the dialog on an iPhone, the confirm screen, the 30-60 s wait).
- whether the suggestions feel right for the usual jobs (say which row to change).
- the `crew` layout with four roles.
- the lead's name `<session>.lead` in the real intercom list, and that your pi accepts `--name` for it.
- the real script's `roles --json` under the service's PATH (`jq`, `bash` 4.4 or newer, `pi` on `sessionPath`).
- a live check with the real script on a throwaway session (idle agents start without model calls).
- a service restart in the middle of a team.
- a dialog closed before `done`: the result panel is lost, the tree is the truth.

## Container sessions

A session can run **inside a rootless Podman container** instead of directly as you on the host. The herdr server, the lead, the workers and `pi` of such a
session live in the container; the web UI stays on the host and drives it exactly like any other session (list, tree, stream, Take control, Reply,
resize, alerts, Stop, Delete). It is **opt-in**: nothing changes for host sessions, and without a `containers` block in `config.json` there is no
option at all.

Why: the agents of a project run arbitrary commands. In a container they see **only what is mounted**, have **no network of their own** and reach
**only an allowlist**, so a mistaken or hostile agent cannot read your SSH keys, your other projects or the web UI's own data, and cannot call the web
UI itself.

The three promises:

1. **Mounts only.** The container sees its own session directory, the project directory (read-write), a private agent home, and read-only copies of
   the tools it needs (the `herdr` binary, the pi install, node, the `claude` CLI, the bridge package tree). Never `~/.ssh`, `~/.config`, `~/.claude`,
   `~/.pi/agent` as a whole, other projects, the uploads directory or the app's data directory.
2. **No network of its own** (`--network none`: only loopback). Nothing can reach the host's addresses, your LAN or the web UI.
3. **An allowlist.** The only way out is a per-session policy proxy on the host (a unix socket mounted into the container). It tunnels `CONNECT`
   to the hosts you allow, refuses everything else, checks the TLS server name against the host it was asked for, and never connects to a private
   or local address unless an entry says so explicitly.

On top: `--read-only` root file system, all capabilities dropped, `no-new-privileges`, memory/CPU/pids limits, a cap on the number of container
sessions, the host's `catatonit` as init.

### What it needs (prerequisites)

| You need | Check |
|---|---|
| **Podman 5, rootless** | `podman info --format '{{.Host.Security.Rootless}}'` prints `true` |
| `newuidmap` (package `uidmap`) and a rootless network helper (`passt`/`pasta` or `slirp4netns`; the containers themselves run with no network, podman still wants its helper installed) | `command -v newuidmap` |
| **cgroup v2 with `cpu memory pids` delegated to your user manager** (for the limits) | `cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers` contains `cpu memory pids` |
| The tools the container mounts: herdr, node, a pi install (`~/.pi/agent/install`), optionally the `claude` CLI | the same ones the host uses |

The dialog only offers **Run in a container** when a pre-flight passes (podman found and rootless, the image exists, cgroup delegation, `newuidmap`,
the proxy available). When it does not, the dialog says why with one of these fixed words: `off` (containers not enabled), `podman` (binary
missing), `rootless`, `image` (not built: run `build.sh`), `cgroup`, `uidmap`, `net` (the proxy is not available). A refused start
carries one of `root` (the project directory is not allowed: see below), `git` (the project's `.git` was refused: see below), `cap` (the
`maxSessions` cap), `mode` (the session-mode file is unreadable), `name` (the session name is too long: below), `team` / `team_container`, `attach`. (`busy`, `team` and `attach` are **reserved**: the server never produces them today; the dialog just does not offer the combination, and the Reply dialog shows the attach text on its own.)

**Where it appears.** In the **new session** dialog, under the *Team* choice and above the one-line hint, as a checkbox **Run in a container** (data-testid `new-container`).
- Containers off (no `containers` block, or `enabled: false`): nothing is shown at all.
- Enabled but the pre-flight fails: **no checkbox**, one hint line under the form with the fixed text of the reason (table below).
- Enabled and ready: the checkbox. In **Team** mode with at least one role picked it stays visible but **disabled**, with the hint *"Teams do not run in containers yet."*
- A container session's row in the sidebar carries a small **container** tag. The status behind it is pushed to every open browser when it changes.

The fixed texts (the same words are shown for a refused start; they never contain a path):

| `why` | Text |
|---|---|
| `off` | Container sessions are not enabled on this server. |
| `podman` | Podman is not installed on the server. |
| `rootless` | Podman on the server is not running rootless. |
| `image` | The container image is not built yet. Build it on the server first. |
| `cgroup` | The server's user may not limit container resources (cgroup delegation is missing). |
| `uidmap` | The server is missing newuidmap, which rootless containers need. |
| `root` | This folder is not allowed for container sessions. |
| `git` | The project's .git/config changed since the last container run: review it, then remove and recreate the container session. |
| `cap` | The container session limit is reached. Stop or delete one first. |
| `mode` | The container mode file is unreadable. Check the server log. |
| `team` / `team_container` | Teams do not run in containers yet. |
| `net` | The network proxy is not ready. |
| `busy` | The server is busy with another container. Try again in a moment. |
| `attach` | Attach picture is not available in container sessions yet. |
| `name` | This session name is too long for a container session. |

`name` is the **socket budget**: herdr's sockets of a container session live under `<data dir>/r/<8 hex>/herdr/sessions/<name>/` and the longest one (`herdr-client.sock`) must fit the 107 usable characters of a unix socket path. The rule is **`len(dataDir) + 45 + len(name) <= 107`**, with `dataDir` = `~/.local/share/herdr-webui` expanded (35 characters when `$HOME` is 10 characters long, such as `/home/<user>` with a 4-letter user name, 37 with a 6-letter one): names up to **27** characters for a 35-character data dir, **25** for a 37-character one. Longer names are refused with `name` **before anything is created**; use short names for container sessions.

### Setup, in this order

All scripts are in [`deploy/containers/`](deploy/containers/) (details and the asset layout: [`deploy/containers/README.md`](deploy/containers/README.md)); every one is run by **you**, as your own user, and none needs `sudo`.

1. **Install Podman** (rootless) with `newuidmap` and a network helper, and check cgroup delegation (table above).
2. **Build the image:** `deploy/containers/build.sh`. It builds `localhost/herdr-webui-agent` (Debian 13 slim pinned by digest + bash, git, openssh-client, ca-certificates, curl, procps, socat) with *your* uid/gid, and prints the digest and the installed package list. Containers are always started with `--pull=never`: a missing image refuses the start, nothing is ever downloaded at run time.
3. **The Claude token** (only if the agents should use Claude): create a dedicated long-lived token with `claude setup-token` and store it, one line, mode `0600`, at `~/.config/herdr-webui/container-claude-token` (`chmod 600`). Never copy `~/.claude/.credentials.json`: a refresh inside a container would rotate your host login away. The file must be a regular file owned by you with mode exactly `0600`, one line of letters/digits/`._-`; anything else yields **no token at all** (never a partial one). The token is handed to the container through a server-owned `0600` env file, never on a command line. It **expires**: when Claude stops authenticating in containers, run `claude setup-token` again and overwrite the file; new and restarted sessions pick it up. Without the file the container has no Claude access (Ollama still works if you have an `ollama-cloud` key).
   `~/.pi/agent/auth.json` itself must exist and be a JSON object (it may lack the `ollama-cloud` entry); a missing or invalid file refuses to start a container session.
   The Ollama key: the container gets a derived `auth.json` that holds **only** the `ollama-cloud` entry of `~/.pi/agent/auth.json`; every other provider entry and `secrets.env` stay out.
4. **The shared git key and the signing agent:** `deploy/containers/install-keys.sh` creates ONE dedicated unencrypted ed25519 key pair under `~/.config/herdr-webui/container-keys/` and starts ONE host-wide `ssh-agent` user unit (`herdr-webui-signing-agent.service`) that holds only that key. It prints the **public** key. Register it at your Git host (`git.example.internal` in these docs) as a **signing key** and as a **deploy key** per repository.
   **Read what this means before you register it.** The key and the agent are **shared**: every container session sees the agent's socket, so **any container can authenticate as this key, sign data with it, and push to every repository where it is registered as a deploy key** (it cannot read the private key). The private key is an unencrypted `0600` file that **every process of your user on the host can read**, so every host agent or tool can use it too. Register it **only where you accept that**: a **read-only** deploy key where pushes are not needed, write access only for the repositories you choose, and never as a login key of your account when a deploy key is enough. Your own key is never used. (A key per project would need a per-session agent; v1 does not have one.)
5. **The bridge package tree** (only for Claude through pi): `deploy/containers/bridge.sh` builds a read-only copy of the `pi-claude-bridge` package and its dependencies in `~/.local/share/herdr-webui/container-assets/bridge` (about 360 MiB), from *your* installed version and your own `package-lock.json` when there is one (`npm ci`, scripts disabled; otherwise an exact-version `npm install`, which the script says out loud). **Supply chain:** this downloads code from the public npm registry (your `~/.npmrc` is ignored on purpose) and that code runs inside the container next to the Claude token: compare the printed sha256 of the resolved tree with the last run, review what changed, re-run to update.
6. **The `claude` CLI file** (only if you use the bridge): the CLI is one executable file, usually `~/.local/share/claude/versions/<version>` (`~/.local/bin/claude` is a symlink to it). Give its **resolved file path** as `containers.credentials.claudeCli`. When Claude updates itself the version in that path changes: update the config value.
7. **Write the `containers` block** into `~/.config/herdr-webui/config.json` (next section) and **restart the service** (`systemctl --user restart herdr-webui`).
8. Open the **new session** dialog: under the *Team* choice tick **Run in a container**, give a short name and a folder inside one of your `roots`, **Create session**. The progress steps run as for any session (plus the proxy and the ownership proof); the row in the sidebar gets the **container** tag. Check: `podman ps` shows `herdr-webui-<name>-<8 hex>` and `systemctl --user list-units 'herdr-webui-*'` shows the two units of the session (below).

### The `containers` configuration

Unknown keys are errors. Every path is absolute, normalised and may only contain letters, digits and `._@+=/-` (**no spaces, no colons**: a path with a space cannot be mounted in v1).

```json
{
  "containers": {
    "enabled": true,
    "roots": ["/home/<user>/projects"],
    "image": "localhost/herdr-webui-agent",
    "limits": { "memory": "2g", "cpus": 2, "pids": 4096 },
    "maxSessions": 2,
    "credentials": {
      "claudeCli": "/home/<user>/.local/share/claude/versions/<version>"
    },
    "allow": [
      { "host": "api.anthropic.com" },
      { "host": "ollama.com" },
      { "host": "github.com" },
      { "host": "ssh.github.com", "ports": [443], "proto": "ssh" },
      { "host": "registry.npmjs.org" },
      { "host": "git.example.internal", "ports": [2222], "proto": "ssh", "allowPrivate": true }
    ]
  }
}
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | the switch; without it (or without the block) there is no container option |
| `podmanBin` | `/usr/bin/podman` | absolute path of podman |
| `podmanHome` | unset | an absolute `HOME` for every podman call (leave unset in production) |
| `image` | `localhost/herdr-webui-agent` | the image; it must exist locally |
| `roots` | `[]` | up to 10 absolute directories; a container session's **project directory must lie inside one of them**. A root may not equal or contain your home directory |
| `limits` | `memory "2g"`, `cpus 2`, `pids 4096` | per container: memory `64m`..`256g`, CPUs `0.5`..`64`, processes `64`..`32768`. A fork storm inside a container starves *that* container's herdr for a while (the host is unaffected) |
| `maxSessions` | `2` | `1`..`16` container sessions at once (counted from the mode file plus the running list) |
| `credentials.piAgentFrom` | `~/.pi/agent` | where the extensions, `fd`/`rg` and the `ollama-cloud` entry are taken from (read, never mounted as a whole) |
| `credentials.piInstallDir` | `~/.pi/agent/install` | the pi install, mounted read-only |
| `credentials.nodeDir` | `~/.local/share/pi-node` | the node install (its `current` link is resolved), mounted read-only |
| `credentials.claudeCli` | unset | the resolved path of the `claude` executable (a file) |
| `credentials.bridgeDir` | `~/.local/share/herdr-webui/container-assets/bridge` | the tree `bridge.sh` builds |
| `credentials.claudeTokenFile` | `~/.config/herdr-webui/container-claude-token` | step 3 |
| `credentials.keyDir` | `~/.config/herdr-webui/container-keys` | the dedicated key pair (only the public key is used by the session; the private key is read by the agent unit only) |
| `signingAgentDir` | `~/.local/share/herdr-webui/signing-agent` | the agent's socket **directory** (mounted read-only) |
| `allow` | the four defaults below | the allowlist; **a list you give REPLACES the defaults**, so repeat the ones you still want |

**The allowlist.** Each entry is `{ "host", "ports"?, "proto"?, "allowPrivate"? }`:

- `host`: an exact lowercase name with at least one dot, or a wildcard `*.example.net` (the suffix needs at least two labels). A wildcard may **never** cover a user-hosting or public zone (for example `amazonaws.com`, `cloudfront.net`, `github.io`, `githubusercontent.com`, `vercel.app`, `workers.dev`, `herokuapp.com`, `co.uk`: the config refuses it). **No IP literals, no punycode/IDN, no numeric forms.**
- `ports`: default `[443]`; up to 16 numbers.
- `proto`: `"tls"` (default) or `"ssh"`. A **tls** entry must start with a TLS handshake whose server name (SNI) equals the host asked for, without the encrypted-client-hello extension (so a shared CDN cannot be used to reach a host you did not allow). An **ssh** entry is a raw tunnel to exactly `host:port` (ssh speaks first, so it cannot be sniffed): it needs explicit `ports`, and an ssh server on a port you did not list is simply unreachable.
- `allowPrivate`: lets that **exact** host resolve to a private, loopback, link-local or CGNAT address. It needs an exact host (no wildcard) and explicit `ports`. Use it for a Git server on your LAN (`git.example.internal`, which resolves to e.g. `203.0.113.10` in your network). Without it, the proxy refuses private destinations, and **every address of the host's own interfaces** is always refused (the web UI is never reachable through the proxy).
- Only `CONNECT` is accepted (no plain HTTP through the proxy, no absolute-form requests). The proxy answers `403` to everything else.

**Defaults:** `api.anthropic.com:443`, `ollama.com:443`, `github.com:443`, `ssh.github.com:443` (ssh). npm (`registry.npmjs.org:443`) is **opt-in**: add it as in the example if the agents should run `npm install`.
The proxy writes its refusals (host, port, one fixed reason; never a URL or a path) as JSON lines to **its own journal**, one proxy unit per session: `journalctl --user -u 'herdr-webui-*-net.service'`. The unit is **`herdr-webui-<name>-<8 hex>-net.service`** (a transient user unit; the hex is derived from the session and is **not** the container unit's suffix): it is `PartOf`, `BindsTo` and `After` the container unit (it stops whenever the container stops, and a proxy crash never stops the container), `Restart=on-failure` (back within about a second), `MemoryMax=128M`, `TasksMax=64`, and sandboxed (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`, `SystemCallFilter=@system-service`). A journal line is `{"ts":...,"session":"<name>","host":"<host>","port":443,"why":"<word>"}`, at most one per second per word; the words are `line`, `headers`, `method`, `connect`, `name` (the host is not a valid name), `host` (not on the allowlist), `port`, `proto`, `hello`, `sni`, `ech`, `addr` (a private or local destination), `own` (one of the host's own addresses), `resolve`, `handshake`, `cap`.

### The project directory rules (the forbidden-directory table, in plain words)

The project must be a real **directory inside one of `roots`**, found after resolving every symlink. It is refused (`root`) when it equals, contains or lies inside:

- your **home directory itself**, or any **dot-directory directly under it** (`~/.config`, `~/.ssh`, `~/.gnupg`, `~/.local`, `~/.pi`, `~/.claude`, `~/.cache`, ...);
- the **herdr config directory**, the web UI's **app data directory**, the **checkout the service runs from**, the `teamSetupDir`, any directory of `sessionPath`, and the directories of the credentials above;
- **another container session's project** (in either direction: no nesting).

A `.git` **file** (a worktree or a submodule pointer) and a `.git/modules` directory (submodules) are refused in v1.

### What the git guard does (and what "git tamper" / "git unverified" mean)

The project directory is writable from the container, so the agent can edit `.git` too: a planted hook or a config key like `core.fsmonitor` would run **on the host** the next time *you* run git there. (This was measured: `mv .git .git.old; git init` followed by a planted `post-commit` hook ran on the host.) The defence:

- `.git/hooks` and `.git/config` are mounted **read-only** over the project (the casual case), but that is not trusted by itself.
- At **every start and every stop**, before the directory is handed back, the app **scans** `.git`: it must be a real directory; `hooks/` may hold only `*.sample` files; the config may not contain keys that run code or redirect git (hook paths, `core.fsmonitor`, `core.sshCommand`, `core.askPass`, editors and pagers, `!`-aliases, `filter.*`, `credential.helper`, `url.*.insteadOf`, `include`/`includeIf`, `diff.external`, custom merge/diff drivers, ...). A project that legitimately has such a hook or key is **refused** in v1 (a documented over-refusal).
- At the first start it records the **hash of `.git/config`** and the **identity of the `.git` directory** (path and inode). At every later start and at every stop they are compared: a changed config or a *replaced* `.git` directory is a **tamper**.
- **git tamper:** the next start is refused with the fixed text *"the project's .git/config changed since the last container run: review it, then remove and recreate the container session"* and the event goes to the activity feed and the audit log. In the **activity feed** it reads *"Container session flagged a .git change: review the project before the next start"* (with the session name). Before you touch that project on the host: look at it. `ls .git/hooks` (anything that is not `*.sample`), `git config --local --list` (the keys above), `ls -a` for a stray `.git.old`, then `git remote -v`. Remove the container session and create a new one only when you are satisfied.
- **git unverified:** at stop the app waits (up to 30 s) until the container is really gone before it scans. If the container is still alive at that bound (a hostile process ignoring the stop), the scan could not run: the session is marked **unverified** (persisted, so a restart of the service does not lose it) and the activity feed says *"Container session stopped without the .git review completing: review the project before the next start"*. The scan then runs **first** at the next start attempt (with the container down): clean clears the mark, a failed scan becomes a tamper. Treat an unverified project like a tampered one until it clears: do not run host tools in it.
- A **container-authored `.git`** (the project had none when the session started, e.g. the agent runs `git init` or `git clone` into an empty project) is checked against a strict allowlist instead: remote URLs only **`https://`, `ssh://` or scp-style `user@host:path`** (no `ext::`, `file:` or local paths), branch and fetch settings, and a few core flags; anything else is a tamper.

### v1 limits, stated plainly

- **No teams in container sessions** and **no Attach picture** (the upload route has no session): in a container session the Reply dialog does not show the **Attach picture** row at all, it shows the hint *"Attach picture is not available in container sessions yet."* instead. The Team choice disables the container checkbox (see above).
- **Short session names** (the socket budget `len(dataDir) + 45 + len(name) <= 107`, see the table above: about 25 to 27 characters). Uppercase letters are fine.
- **The quota guard does not wait inside containers** (its settings path is baked at install time): it fails open there. The usage meters of the status bar are unaffected (the container gets the usage cache **read-only**).
- **Submodule repositories are refused**, `.git` files are refused.
- **No restart at boot:** after a reboot a container session is stopped; click **Start** (it always starts as a container again).
- Only **Podman, rootless**. No Docker, no VM. No UI for the allowlist: edit `config.json` and restart.
- Paths with spaces or colons cannot be mounted.
- **Never attach a host terminal TUI to a container session** (`herdr --session <container session>`): with the container stopped it could start a server for that session **on the host**. Use the web UI. The app itself never does that: the mode of a session (`~/.local/share/herdr-webui/session-backends.json`, outside every mount) decides, a missing or corrupt file refuses to start a container session, and a container session can only be started as a container again.
- **If the mode file is corrupt** (the dialog says `mode`), the app refuses to start, and stopping a *running* container session through the UI also fails safe (it takes no host action). Fix or remove the file first; a running container can always be stopped with `systemctl --user stop herdr-webui-<name>-<hex>.service` (the unit name is in `systemctl --user list-units 'herdr-webui-*'`).
- **The image pin:** the image is referenced by its (immutable) tag and always started with `--pull=never`; a missing image refuses the start. The app does **not** yet compare the image id before a start. Upgrade path: rebuild with `build.sh` (new tag or the same one), and later record the digest `build.sh` prints in a `containers.imageId` key once the app checks it. The base image of the `Containerfile` is pinned by digest: to take a new Debian build, update the digest there, rebuild, read the package list.

### The residual risks (read them once)

- **A shared read-write project.** The agent can edit every file of the project (that is the point). **A project used by a container session is untrusted for host tools afterwards**: `npm install`, `make`, `direnv`, editors with project settings, git hooks of *other* repositories, build scripts. **Review its changes before you run anything from it on the host.**
- **Allowed hosts are tunnels.** The allowlist limits *where* data can go, not whether a determined agent sends it. A write-capable host (a Git server) is an exfiltration sink with the attacker's own credentials. A `Host:` header *inside* an allowed TLS session can still reach another site on some shared CDNs (the proxy sees only the TLS server name).
- **Every mounted token is readable by every process in the container** (the Claude token is in the environment of every pane) and is exfiltratable through the allowlist. Use dedicated, revocable credentials.
- **The signing agent is a signing oracle** for every container session and the shared deploy key is as powerful as you registered it (step 4).
- **A stolen web login** can create container sessions (within `roots`, the forbidden table, the cap) and, from inside one, send traffic to the allowlist. It cannot change mounts, the image, the limits or the allowlist (those are `config.json` only).
- The proxy's refusals are in the **proxy unit's journal**, not in the app's audit log.

### Testing it

The unit rows run with `npm test` (no podman needed). The real-podman integration file and the container e2e run on demand from a throwaway build copy (never `npm run build` in the checkout the service runs from); how, with the short-path layout they need, and when they skip: [docs/e2e.md](docs/e2e.md), "Container sessions". Why the code looks the way it does (and the real-host lessons behind the integration file): [docs/container-sessions-architecture.md](docs/container-sessions-architecture.md).

### Not checked here (the owner's manual list)

A real `pi` turn with the real Claude token and Ollama key; the quota guard (it does not wait in containers); a signed commit and a push with the dedicated key to your Git server; real allowlisted traffic (Claude, Ollama, your Git server over ssh, GitHub); the feel of the memory and CPU limits; a **reboot**; **other hosts** (SELinux, cgroup v1, other Podman versions, a uid other than 1000, other architectures); the `Host:`-header fronting residual; the real `containers.status` hint wording on a phone.

## Settings and color palettes

A **settings** button in the sidebar footer (on a phone: in the drawer) opens a **panel over the current view** - a right-hand panel on a
desktop, a full-screen sheet on a phone. It is not a route: every terminal, stream and control lease underneath stays alive, and a change is
visible live on the real terminals. While the panel is open the app behind it is `inert`: nothing typed, clicked, dictated or zoomed (`z`)
behind it reaches a pane. That needs **iOS Safari 15.5+ or Chromium 102+** (the `inert` attribute); on older engines a CSS fallback blocks
clicks and selection behind the panel, but not the keyboard.

- The first setting is the **color palette**: **Herdr Teal** (the default, today's look), **Graphite** and **High contrast**. A choice applies at
  once (no save button): the whole UI and every open terminal follow it, and the page is recolored without a flash on the next load (the server
  renders the palette into the page it sends). The arrow keys move and select in the radio group, Enter and Space select the focused card.
- `Saved` in the status line means the **server accepted the change and pushed it** to every subscribed browser. The value reaches the disk
  within about a second (the writes are coalesced to one per second), or after the disk recovers - the journal says so
  (`settings_write_failed` / `settings_write_recovered`).
- A palette change **never resizes or reconnects a terminal**. It does reset the colors a pane set itself with OSC 4/10/11/12 (the ANSI
  palette, the foreground, the background, the cursor): the terminal follows the palette again. Accepted, documented.
- The choice is **stored on the server** and is **global to the instance**: it follows you to every device and every browser, live over the
  websocket, also after the socket dropped and reconnected (iOS drops it whenever the app is backgrounded).
- The file is `settings.json`, **next to `config.json`** in the config dir (`~/.config/herdr-webui/`). It holds one JSON object with one key per setting:
  `palette`, `alertDelay`, `sessionOrder`, `quickReplies`, `snooze`, `quietHours` and `usageAlert`. A **missing** file is the normal first run: the defaults (teal, 2 min), silently. Only a **corrupt, oversize, unreadable
  or unknown-valued** file gives the defaults (teal) plus **one** journal line that never contains the content of the file.
- Nothing is stored in the browser except three small keys: the sidebar width and the two text size choices (`hw.uitext` and `hw.termtext`).
  No cookie, nothing else. The service worker's cache holds the rendered page - it carries the
  palette name (harmless).
- **History:** opening the panel pushes one history entry, so the browser's and iOS's Back closes it; Esc and the Close button close it too.
  A reload with the panel open leaves one extra history entry with the same URL (without the panel marker): the panel is closed after the
  reload and that Back press is a no-op - the app stays where it was.

## Text size

The settings panel has a **Text size** section with two controls:

- **Interface text:** **Default**, **Large** or **Extra large**. The whole interface grows with it (100 %, 115 %, 130 %). The touch targets stay
  at least 44 px.
- **Terminal text:** **Auto**, **12 px**, **14 px**, **16 px** or **18 px**. It applies to the **single view and the zoom view** only.

- Both choices are **per device** and stay **in the browser** (nothing goes to the server). The home-screen app on an iPhone keeps its own
  choice, next to the app in the browser.
- **Auto** is exactly what the terminal did before: the fill mode uses the fixed 14 px, the other views fit their width.
- **In fill mode on a desktop** a fixed terminal size (or a bigger interface text, which makes the sidebar and the pane header grow) makes
  **herdr resize the real panes**, like resizing the browser window. The panes never get fewer than **80 columns**.
- **On a phone** the terminal keeps the chosen size, scrolls **sideways** when the pane is wider than the screen and stays at the **bottom**, so
  the agent's input line stays visible.
- **`?singlefont=` in the URL still wins** over the setting.
- The **grid cells** keep fitting their own font; the setting does not touch them.

**Manual checks for the owner** (they cannot be tested here):

- how it reads on a real phone.
- finger panning in the terminal scroll area on iOS.
- the text scaling of the operating system on top of the setting.
- the Extra large layout on a small phone.

## Backgrounds

**Terminal backgrounds**: behind the terminals of a session you can put one of **four built-in presets** (Aurora, Dusk, Dots, Waves) or **your own
photo**. Every choice has a **picture strength** (Strong / Medium / Faint: how visible the picture is behind the text). A session without a choice of its own shows the **default** you set in the
same panel. The choice lives on the **server**, so all your devices show it at once.

![The pane grid of a session with a picture behind the terminals](docs/screenshots/background-desktop.png)

The picture in the shots is an abstract wallpaper made for the demo; you pick your own: it is picked in the browser, shrunk and re-encoded there, and the
server strips its metadata again. The grid above shows it at the **Strong** strength.

- Settings -> **Background**: the scope (**`This session: <name>`** / **Default**), the choice (**Use default** / **None** / **Preset** / **My
  picture**), the four swatches, the picture-strength chips and the switch **Show backgrounds on this device**.
- **Your photo is shrunk and re-encoded in the browser** (long edge at most 1600 px, JPEG, at most 400 KiB) and uploaded; the **server strips the
  metadata again** and stores the result under a content address (the first 16 hex of the sha256 of the stored bytes). The picture is drawn behind
  the terminal area with **one dimming veil**; the terminal layers are transparent over it. For a session **without** a background nothing changes:
  the CSS of today, byte for byte.
- **The picture strength:** the veil (the "dimming" in the setting file and the tests: `subtle` / `medium` / `strong`) is 78 % / 86 % / 94 % of the terminal
  background over the picture, so **Strong** picture = 78 % veil, **Medium** = 86 %, **Faint** = 94 %. A **new preset starts at
  Strong**, a **new picture at Medium** (a gradient has far less contrast than a photo). The default text keeps a
  contrast of at least **4.5** against a **white** picture in every palette and every level (a test reads the numbers out of the CSS). The ANSI
  colours 1-7 and 9-15 have to keep **3.0** in **Graphite** and **High contrast**; **the teal palette is exempt** (it ships xterm's legacy table) -
  that is why the panel says: *"Graphite and High contrast keep coloured text most readable over a picture."*
- **The switch is per device:** **Show backgrounds on this device** lives in the browser only (`hw.bgoff`), so you can hide the picture on your phone
  without changing the choice for the other devices. The picture itself is always the server's.

![The right part of the pane grid at the three picture strengths: Strong, Medium and Faint](docs/screenshots/background-strengths.png)

**Strong** shows the picture the most, **Faint** keeps the text the easiest to read.

![The Settings panel on a phone: the Background section with the scope, the choice, the four preset swatches, the picture button, the strength chips, the device switch and the notes](docs/screenshots/phone-background-settings.png)

Everything lives in the **Background** section of the settings panel: the scope (**This session: &lt;name&gt;** or **Default**), the choice, the four
swatches, the picture button, the strength chips, the device switch and the two notes.

### Where the pictures live

`~/.local/share/herdr-webui/backgrounds/<16 hex>.jpg` - the directory is 0700, every file 0600. At most **66 files x 512 KiB = 33 MiB**.

- **There is no delete endpoint.** An unreferenced file **older than 10 minutes** is removed **at the next upload** (the age is the age of the
  file, not the time since it lost its last reference). A picture you upload but do not save is an **orphan** and disappears by the same rule.
- **To remove everything:** delete the directory `~/.local/share/herdr-webui/backgrounds` (the app recreates it on the next upload).
- The picture is served with `Cache-Control: private, max-age=31536000, immutable`, so **the bytes stay in the device's HTTP cache after you log
  out**. They are decorative; clear the browser cache if that bothers you.

### What a stolen login can do

A stolen web session can do three things with this feature, and all of them are cosmetic:

- **Fill the picture store.** The store holds 66 files; after that an upload answers **409** ("The picture store is full"). The refusals last
  **as long as the stolen session keeps uploading** and at most **10 minutes** after it stops (an unreferenced file older than 10 minutes is
  removed at the next upload). The terminals keep working, you just cannot upload a new picture meanwhile.
- **You can always upload one.** The setting can reference **65** pictures at most (64 sessions plus the default), the store holds **66** files:
  even with every reference filled, one upload still fits, as soon as the orphans have aged out.
- **Download your uploaded pictures.** `GET /api/bg?v=...` serves every picture of the instance to every logged-in browser - your photos, in the
  size you uploaded them.
- **Put a JPEG on every device.** The choice is a server-side setting, so a picture or a preset can show on all your devices at once. It cannot run
  anything: the bytes are served as `image/jpeg` with `nosniff` and a `sandbox` CSP, and they are never executed.

The remedy is **Log out all browsers** in the sidebar: every session dies, the stolen one included. Then change the login token.

### What the stripper leaves in the file

The server never decodes a picture, it walks the bytes: everything that is not an image segment is dropped - **every APPn** (Exif with its GPS,
XMP, ICC, Photoshop, the JFIF thumbnail), **every COM**, and everything after the first EOI (a second JPEG inside the file). What stays is copied
**verbatim**: the quantization and Huffman tables (DQT/DHT) and the entropy data may hold **any** bytes, and the SOF's component ids and sampling
factors are **not** checked. An honest encoder puts no metadata there; a hostile uploader can hide bytes in those tables, but they stay inside the
picture (a browser refuses such a file: a broken picture, nothing more).

### The journal

- `background_upload { size, v }` - a picture was stored: its size in bytes and its content address. Never the bytes themselves.
- `background_refused { code }` - an upload was refused. The code is one of the fixed words `unauthorized`, `type`, `length`, `too_large`, `rate`,
  `invalid`, `full`, `failed` - never text of the client. A request with an **invalid cookie** is attributed to the fixed word **`anonymous`**, so a
  forged cookie never reaches the journal.
- `settings_change { key: "backgrounds", count }` - the choice itself changed.

### Not checked here (the owner's manual list)

These cannot be tested on this machine and are left to you:

- an **iPhone photo through the picker**: **HEIC** (a pick from the Photos library is usually transcoded to JPEG, a pick from Files may pass HEIC
  on). A browser that cannot decode the file answers the fixed text *"This browser cannot read that picture. Try a JPEG or PNG."*
- a **big iPhone photo** (a 48 MP picture is about 190 MB): the decode time and the memory on the phone.
- **how readable a real photo is** under each picture strength (the contrast test proves the numbers for a white picture, not for your photo).
- **scrolling smoothness** on the phone with a picture behind the terminals.
- how the **four presets look** in each of the three palettes.
- **Firefox and WebKit**: the end-to-end tests run Chromium only.
- the **look of the size hint** (the row/column chip at the bottom of a pane) over a picture.

## Screenshots

The pictures in this README come from an **isolated demo**: `timeout 600 node scripts/shoot-docs.mts` starts its own herdr config directory,
its own home and its own app server with canned content, writes every file in `docs/screenshots/` and removes what it created. The demo never
touches your real sessions, files or paths.

## License

[MIT](LICENSE)
