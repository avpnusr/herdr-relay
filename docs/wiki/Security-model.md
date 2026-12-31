# Security model

> What protects your herdr-webui, what it stores and where, what a stolen login can do, and what it deliberately does **not** defend against.

## What it is

A web terminal is a remote shell as your user. So herdr-webui is built like one: it listens on your own machine only (unless you say otherwise), asks
for a login token, checks where every request comes from, keeps terminals read-only until you ask for control, and treats everything a pane prints
as hostile. It does **not** defend against a program that already runs as your user: that program can use herdr directly. Read the last section once.

## How it protects you

### Login

- **One secret: the login token.** `node src/server/main.ts init` prints it once; on a first start the web wizard can also create it, through the setup code below. Only an scrypt hash is stored (`~/.config/herdr-webui/token.hash`, mode `0600` in a `0700` directory). The service refuses to start if that file or its directory has wrong permissions, belongs to someone else, is a link or is corrupt. The hash is read once at start.
- **First start and the setup code.** Before a login token exists, `deploy/setup.sh web` writes a one-time setup code: 20 base32 characters (100 bits, shown as four groups of five), stored only as a sha256 hash with its 60-minute expiry in `~/.config/herdr-webui/setup.code` (mode `0600`). While that file exists and `token.hash` does not, the service listens on `127.0.0.1` only and serves one setup page with `GET /api/setup`, `POST /api/setup/claim` and `POST /api/setup/confirm`; every other `/api` and `/ws` request gets `404`. Claiming the code issues a login token in memory; confirming writes `token.hash` create-only, deletes `setup.code` and starts the rest of the app. The code has no lock-out (a flood of wrong codes is only rate-limited in the audit log), which is safe at 100 bits for 60 minutes. The code and token live only in the page's memory, not in a URL, browser storage or the journal.
- **Brute force.** At most 10 login attempts per source address and 50 in total per 10 minutes, then the answer is `429 Retry-After 600`. Behind a
  proxy every request seems to come from the proxy (the app ignores `X-Forwarded-For` on purpose), so the limit acts as a global one: someone who
  can reach the login page can lock you out for 10 minutes, but cannot guess a long random token.
- **The cookie.** After a good login the browser gets `__Host-hw_session` with `HttpOnly`, `Secure`, `SameSite=Strict` and `Path=/`. It lives 30 days and survives a restart of the service: only sha256 hashes of the cookie ids and their expiry are saved, tied to the token hash, at most 50 at once (the least recently used goes first). **Log out** ends this browser's login, **Log out all browsers** ends all of them, and a new token (`rotate` + restart) ends all saved logins. When a login ends and the app is opened on that device again, its push alerts are turned off too; a device that is never opened again keeps its alerts until **Log out all browsers** (or `rotate` + restart). With
  `cookieSecure: false` (plain `http://` development only) the cookie is called `hw_session` and has no `Secure` flag.
- **Log out all browsers** (in the sidebar) clears every session at once, closes every open connection, deletes every stored push subscription,
  clears a standing snooze and cancels a team start in progress. Use it when a device is lost. A logout is saved to disk; if that write fails the service deletes the sessions file, and if neither works it answers an error and keeps retrying until one of them works. The web app then warns: "Logged out here, but the server could not save it. A restart may bring the login back."
- **Changing the token.** `node src/server/main.ts rotate` makes a new token; it takes effect after `systemctl --user restart herdr-webui`. A new token ends all saved logins, because the saved sessions are tied to the token hash. A rotation or an existing token removes `setup.code` (a token created outside the wizard, for example with `init`, ends the setup gate the same way).

### Where requests may come from

- **Host header.** Only the loopback names, the configured bind address and the hosts of your `allowedOrigins` (plus `allowedHosts`) are accepted.
- **Origin header.** Every request that changes something (not GET or HEAD) and every WebSocket upgrade must carry an `Origin` that matches your
  list exactly; otherwise `403`. That stops other websites from driving your logged-in browser.
- **WebSocket.** The upgrade needs a valid cookie session. At most 20 connections are open at once, and every connection has message and input rate
  limits.
- **Pages** are served with a strict content security policy (`default-src 'self'`, `script-src 'self'`, no framing), `no-store`, `nosniff`,
  `Referrer-Policy: no-referrer` and `Cross-Origin-Opener-Policy: same-origin`.

### Terminals

- **Read-only by default.** A terminal opens read-only. **Take control** gives you one lease per pane, enforced on the server: a read-only stream gets
  no input. Any logged-in browser may take a pane over from another one; the previous controller drops back to read-only and the takeover is logged.
  [Terminals: fill and control](Terminals-fill-and-control.md).
- **Pane output is hostile.** The page never reads your clipboard on behalf of a program (OSC 52 is swallowed and xterm's clipboard add-on is not
  loaded), links are restricted (no `javascript:`), titles and names are cleaned and capped, and nothing is inserted as HTML. Markdown in agent messages is parsed by a small bounded parser of the app's own and drawn as elements and text nodes; a link shows as text, and `<script>` or `<img>` in a message stays visible text.
- **Limits on the rest:** the text of a reply (at most 6 per minute per login), pictures, renames and settings writes all have per-login rate limits.

### The audit trail

Every sensitive action is **one JSON line** in the journal (`journalctl --user -u herdr-webui`): logins and refusals, take control and release,
stop, delete, session starts, a reply sent (**without its text**), settings changes (without private values) and more. Each line has a short
fingerprint of the cookie session, so you can tell browsers apart. **Never logged:** terminal bytes, keystrokes, pastes, the text of a reply or a
rename, the token, the cookie, query strings, header values, your API keys, push endpoints and keys. The agents in the panes cannot edit your
journal.

At every start the service logs `token_fingerprint` (8 hex characters derived from the token hash). **Compare it after each update:** if it changed
and you did not run `rotate`, the token was replaced behind your back.

## Agent API

Herdr Relay can also expose an **agent API** so an external assistant can list granted sessions, submit assignment requests, follow or cancel its own requests and download files you released. It is off by default; turn it on in **Settings > Integrations**. The full setup, limits and error list are in [Agent API](Agent-API.md).

**What it can honestly claim (the limits text, unchanged):**

> The agent API protects your Relay against remote clients and against each other. It does not protect it against programs that run as your own user on this computer, and that includes the agents in host sessions.

- **May claim:** a remote client can do only the five operations, only on granted sessions and its own requests; nothing from a client is sent by Relay to an agent before the owner approved that exact text; revocation stops Relay from dispatching and answering; Relay hands out only bytes the owner released.
- **Must not claim:** isolation from local agents; that a token on the same machine is secret from agents there; that a local agent cannot forge an approval, a request or a result; that approved text is byte for byte what the agent read; that the audit trail is evidence against a local agent; that a spend limit is hard.

**The second port and the proxy.** The agent API has its own HTTP listener, separate from the web app: it serves `/api/v1/*` and, while remote sign-in is on, `/mcp`, `/oauth/*` and the two `/.well-known` sign-in metadata paths. It serves no web app page, has no WebSocket and does not accept your browser login cookie; its only pages are the OAuth sign-in pages under `/oauth` while remote sign-in is on. Unless you configure a proxy it listens on `127.0.0.1` only, on its own port from 1024 to 32767 (8788 when you first turn Integrations on without saving a port); port, public name and proxy addresses live in `integrations.json`, never in `config.json`. For a proxy on another computer, set a public name and up to 4 proxy addresses; this needs Relay's own `host` in `config.json` to be one specific address on a WireGuard interface. Relay then also listens on that address for the agent port and accepts a request there only from a listed proxy address, with `Host` exactly the public name and exactly one `X-Forwarded-Proto: https`. A TLS proxy on the Relay computer can use a public name with no proxy addresses from loopback. TLS ends at the proxy; the last hop to Relay is plain HTTP over the private network or loopback. Forwarded headers are only used to refuse, never to grant; a foreign `Host` gets `421` and REST and `/mcp` requests with any `Origin` are refused. Never expose the API name to the public internet.

**Remote sign-in (`/mcp`).** Remote sign-in is a second switch, off by default; it needs a public name and clients that reach `/mcp` and the sign-in paths through that name (a TLS proxy on the Relay computer is enough). Turn it on with your login token. You register each client in **Settings > Integrations** with a label and its exact redirect URI; there is no dynamic registration and Relay fetches no URL a client names. The assistant signs in on Relay's own consent page: your login token is required, session names appear only after it, the page cannot be framed and a decision needs a one-time nonce and the right `Origin`. OAuth uses the authorization code flow with PKCE `S256` and exact redirects; access tokens are opaque and last 10 minutes, refresh tokens rotate and expire after 30 days unused, and are bound to the exact `https://<public name>/mcp` address. A reused code ends the sign-in; a refresh token reused after 10 seconds also ends it. An OAuth token acts as its assistant with the same five operations, grants, limits and owner approval; REST tokens and OAuth tokens are not interchangeable. Turning remote sign-in off, turning Integrations off, changing the public name, removing a client, revoking the assistant or confirming after a login token change ends the sign-ins; rotating an assistant's token does not.

**Where the files are.** The API's state lives in `integrations.json` and `agent-oauth.json` in the config folder and in `agent-api/` in the data folder (listed in [Where things are stored](#where-things-are-stored)); none of them is in a backup.

**A stolen browser login.** A stolen browser login can approve or reject pending assistant requests, release or withdraw released files, and switch Integrations or remote sign-in off, revoke or narrow an assistant or remove a registered client. It cannot turn Integrations or remote sign-in on, create, widen, extend, raise the limits of or rotate an assistant, register a client, change the port or proxy, or continue after a login token change without your login token. Only you can revoke a token, in **Settings > Integrations**; use **Log out all browsers** and change the login token, and the dialog also offers **Also turn off Integrations**.

## Where things are stored

| Where | What | Protection |
|---|---|---|
| `~/.config/herdr-webui/config.json` | your settings for the service (paths, origins) | you create it; no secrets by default |
| `~/.config/herdr-webui/token.hash` | scrypt hash of the login token | `0600`, directory `0700` |
| `~/.config/herdr-webui/setup.code` | sha256 hash and 60-minute expiry of the one-time setup code (100 bits of code) | `0600`, directory `0700`; deleted when a token exists or is rotated |
| `~/.local/share/herdr-webui/setup/draft.json` | an unfinished setup wizard draft (settings, provider and model choices; no token or provider secret) | `0600`, directory `0700` |
| `~/.config/herdr-webui/sessions.json` | saved browser logins: sha256 hashes of the cookie ids and their expiry, tied to the token hash (at most 50) | `0600`, directory `0700`, written by the service; never a cookie or token; not in a backup |
| `~/.config/herdr-webui/integrations.json` | Integrations and remote sign-in settings (switch, login fingerprint, port, public name, proxy addresses), granted sessions, connected assistants with their labels, dates and limits, and hashed client credentials and grants; never the plain client token or the login token | `0600`, directory `0700`, own user, at most 256 KiB, strict parser; not in a backup |
| `~/.config/herdr-webui/agent-oauth.json` | registered remote clients (label, redirect address, assistant), consents and hashed refresh-token records; access tokens and codes live in memory only | `0600`, directory `0700`, own user, at most 256 KiB, strict parser; a file Relay cannot use makes remote sign-in show why and refuse to start; not in a backup |
| `~/.local/share/herdr-webui/agent-api/` | assistant request records (the submitted text, approvals, dispatch marks and releases), tombstones of closed requests' idempotency keys, the Integrations audit view (`audit.jsonl` and `.1`, kept 90 days) and last-use marks (`last-use.json`) | `0600`, directories `0700`, own user, no links, strict parsers, bounded (512 KiB per request, at most 1,000; 1 MiB per audit file; 2 MiB per tombstone file; 16 KiB for last use); an unreadable or unsafe file pauses the API (except `last-use.json`, which then starts empty); not in a backup |
| `~/.config/herdr-webui/settings.json` | the settings you change in the web UI ([the list](Settings-palettes-and-backgrounds.md)) | `0600`, written by the service |
| `~/.config/herdr-webui/providers.json` | Relay's records of local/custom connections: id, origin, saved URL, label, address class, timestamps, whether a key was saved and the last test marks | `0600`, directory `0700`, at most 256 KiB; no key or provider text; not in a backup |
| `~/.config/herdr-webui/provider-marks.json` | the last reply and tool test mark per provider (model id, fixed word, time, milliseconds) | `0600`, directory `0700`, at most 64 providers and 64 KiB; no secret or provider response; a corrupt, foreign-owned or others-readable file is ignored; not in a backup |
| `~/.config/herdr-webui/vapid.json`, `push.json` | the push signing key pair; the subscribed devices (at most 20) | `0600`; the store is tied to the token and emptied by `rotate` plus a restart |
| the file named by `ollamaKeyFile` | your Ollama API key | you create it; the service only reads it and sends it to `https://ollama.com` |
| the file named by `claudeCredentialsFile` | your Claude subscription OAuth token (Claude Code's own credentials file, `~/.claude/.credentials.json`) | read-only: the service reads it (your own file, mode exactly `0600`, at most 64 KiB), sends the token only to `https://api.anthropic.com` and **never** refreshes it, never writes to `~/.claude` and never logs it |
| the file named by `radiusKeyFile` | your Radius API key | read-only: the service reads it (your own file, mode exactly `0600`, at most 4 KiB, only the key inside), sends it only to `https://radius.pi.dev` with GET requests and **never** logs it. The Radius key is never read from `~/.pi/agent/auth.json`; the key is not in the config file |
| the file named by `openaiAuthFile` | the OpenAI (ChatGPT) login that pi wrote, normally `~/.pi/agent/auth.json` | read-only: the service reads it (your own file, a regular file, **not** a link, mode exactly `0600`, at most 256 KiB) and takes **only** the `openai-codex` entry from it. The token goes only to `https://chatgpt.com` with GET requests, is **never** refreshed, never written back and **never** logged. Every other entry of the file (and the refresh value) is never read into anything that outlives the parse |
| `~/.cache/herdr-webui/claude-usage.json`, `ollama-usage.json`, `radius-usage.json` | usage numbers only | numbers, no tokens |
| `~/.local/share/herdr-webui/activity/events.jsonl` | the activity log (kind, outcome, ids; the newest 500 events, the file holds at most 1000 lines) | `0600`, directory `0700`; no terminal text, no paths |
| `~/.local/share/herdr-webui/ideas/<session>.jsonl` | the ideas lists | `0600`, directory `0700` |
| `~/.local/share/herdr-webui/uploads/` | pictures attached to replies (at most 64, kept at most 7 days) | `0600`, directory `0700`; no route serves them back |
| `~/.local/share/herdr-webui/backgrounds/` | background pictures, session icons and your own picture (at most 131 files) | `0600`, directory `0700` |
| `~/.local/share/herdr-webui/session-backends.json` and `container-*` | container session records and per-session files | `0600` / `0700`, outside every container mount |

All of it sits in your own home directory, so **anything that runs as your user can read it** - and can edit the saved logins in `sessions.json` just as it could replace `token.hash`. That is the model: see below. **pi's own files** (`~/.pi/agent/auth.json` and `~/.pi/agent/models.json`) are pi's: the meter reads only the `openai-codex` entry of `auth.json`; **Enter API key** hands a key to pi's own login, which saves it as plain text in `auth.json`, and a Relay local/custom connection writes only Relay's own block into `models.json`. Keys saved there are readable by your user and by agents running as you, and are not part of Relay's backup. The key entry field exists only in the page's memory and is sent once to the Relay server, which accepts the POST only from its own loopback peer (the browser on that computer, or a proxy on that computer) and only with an `https://` origin or a loopback `http://` origin; the page itself also refuses to send a key over plain `http://` from another computer. The key is never logged or shown again and is not written into `providers.json`, `provider-marks.json`, settings or the journal; only the provider id and a fixed result word are audited (`provider_key_saved`, `provider_key_refused`). Local and custom server addresses are checked by Relay before it connects (one address class, no link-local or metadata addresses, its own port refused) and discovery is one bounded request with no key, no proxy and no redirects.

**The Claude poll checks one TLS switch.** If `NODE_TLS_REJECT_UNAUTHORIZED` is `0` in the service's environment, the poll refuses to run: it reads no secret and sends nothing. `NODE_EXTRA_CA_CERTS` and a custom TLS dispatcher are out of scope; the poll uses Node's defaults and the system's trust store.

**The Radius poll behaves the same way.** With `radiusKeyFile` set, the service makes **GET** requests to `https://radius.pi.dev` only (redirects refused, a 10 s timeout, and nothing at all if `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in its environment). The key is read for the request and never written to a file, a log line, an audit line, an error or the browser. The service never changes anything in your Radius account: it only reads the plan credit.

**The OpenAI poll behaves the same way.** With `openaiAuthFile` set, the service makes **GET** requests to `https://chatgpt.com` only (redirects refused, a 10 s timeout, and nothing at all if `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in its environment). It reads only the `openai-codex` entry of your own file and sends only that token; the reading stays in memory (no file is written) and never reaches a log line, an audit line, an error or the browser. The endpoint is not documented by the provider: it may change or refuse the request, and then the meter degrades to a short text instead of a bar. The service never changes anything in your OpenAI account: it only reads the two usage windows.

## What a stolen login can do

An attacker with a valid cookie (or your token) can do what you can do in the app: open and read terminals, take control and type, start, stop and
delete sessions, send replies, change settings. A copied cookie is not tied to a device or address: it works for up to 30 days, survives a restart of the service, and ends when you log out in that browser, use
**Log out all browsers** or change the token (`rotate` + restart). All of that a program in one of your panes could do already, because it runs as you. Specifically for
the data the app stores:

- **Agent API.** It can approve or reject pending assistant requests, release or withdraw released files, and switch Integrations or remote sign-in off, revoke or narrow an assistant or remove a registered client; it cannot turn Integrations or remote sign-in on, create, widen, extend, raise the limits of or rotate an assistant, register a client, change the port or proxy, or continue after a login token change without your login token. See [Agent API](Agent-API.md).
- **Pictures.** It can fill the upload store (64 files), learn your absolute home path from the answer, and look at the background pictures
  you uploaded (those are served to every logged-in browser). It **cannot read the reply pictures back**: no route serves them.
- **Activity.** It can read the last 200 events of the activity log (the app itself asks for them no more, the server still answers): the session names, when your agents finished, and your snooze and quiet-hours
  schedule (held-back alerts are marked). There is no time limit on how old those events may be. It can also **delete the whole log** with one message (no entry is ever changed, only all removed; audited). [Notifications and activity](Notifications-and-activity.md).
- **Push.** It can subscribe its own device (up to 20) and then receive the same short alerts you get: session name and the kind of alert, no
  terminal text.
- **Containers.** It can create container sessions within your `roots`, the forbidden-folder rules and the cap. It cannot change mounts, the image,
  limits or the allowlist: those live in `config.json` only.
- **Diagnostics.** It can ask for a health snapshot (the Settings > System health tab, its own window of at most 4 asks per second, next to the activity
  log's - the server answers an over-ask with one limit error). The answer carries only fixed words, integers and the four 7-character commit ids of the
  codebase: uptime, free/total bytes of each distinct filesystem, load average, memory, the names of container sessions whose `.git` guard flagged a project (at most 20 per list, each checked against the session-name pattern; herdr session names are shown everywhere in the app anyway), and the service is asked at most once per second across all
  browsers. Never a path, a hostname or a user name. The commit ids are read hardened: `.git` and ref files cannot be links or FIFOs, sizes are capped,
  only a well-formed `refs/…` ref with a 40-hex id counts, and only the first 7 hex characters of a validated id ever leave. The build id file
  (`dist/build.json`) sits one level above the served web directory; note that the same id is **also baked into the web bundle itself**, which is served
  without a login - see [Known limits](Known-limits-and-untested-cases.md). [Diagnostics](Diagnostics.md).

**A stolen login and the provider controls.** The browser can read connection names, test marks and the Relay default in **Providers & models**, not keys, and no route returns a saved key. It can save a provider key only by sending the key value itself, connect or disconnect a Relay local/custom server (subject to the address checks), change the Relay default model for new sessions and teams, and run reply and tool tests, which are real model requests: at most one at a time, 10 seconds apart, 20 per hour for the server, each 60 seconds at most. A new key replaces an existing login only after a second confirm.

**What to do:** press **Log out all browsers** in the sidebar, then run `rotate` and restart the service, then check the `token_fingerprint` line.

## Today by session

The *Today by session* block of the Usage & budget page makes the server read pi's session files (`~/.pi/agent/sessions`) on demand. The reader only opens regular `.jsonl` files that belong to the service's user, never follows a link, checks that the real path stays inside the sessions folder, caps the number of files, folders, line length and bytes read per scan, and treats every byte of a file as hostile (a broken line is skipped and the tab says *incomplete*). The answer to the browser carries session names (from herdr), dollar amounts, partial flags and counts of replies without a price only: no path, no file name, no conversation text. A folder written into a file can only decide which of your own sessions a cost is shown under, or *Other*. Container sessions are never matched. The ask is read-only, has its own 4-per-second limit and needs the same login as everything else.

## Work timeline

The Activity page (the timeline) makes the server read, in the background from its start and then once a minute, the same pi session files as *Today by session*, with the same hardened reader: regular `.jsonl` files of the service's user, never a link, the real path inside the sessions folder, only the two levels `<folder>/*.jsonl`, a cap on files, line length and bytes per scan (the rest of a cold scan continues on the next one). Every line is hostile input: a broken or oversized line is skipped and counted. The answer carries only lane names that pass a fixed pattern, times, counts, a cost, a model name that passes a pattern and bounded splits of provider, model and dollars that pass fixed patterns and length limits; never a path, a file name, a prompt or an answer text, and the alert markers are routed by the session name only. A name written in a file only decides under which of your own agents a bar is shown: files of your own user are trusted labels, so anybody who can write them can put work on another agent's row. The ask is read-only, has its own limit of 4 per second, its answer is at most 1 MiB, and it needs the same login as everything else.

## Spend limits

The *Monthly limits* block makes the server read pi's session files again (same hardened reader as the Timeline) once for each evaluation, and write one small state file `budget-state.json` (mode `0600`, folder `0700`, written by rename) that lists the paused session names. A pi extension, the budget guard, reads that file and holds the **start of a turn** of a paused session. It reads one fixed path set at install time, only a regular file of its own user with mode exactly `0600` (at most 64 KiB), and every doubt lets the turn run. It writes nothing but a marker entry in pi's own session file, opens no connection and runs no command. The push alert carries only a fixed text, the session name and the limit. The marker and the costs are labels in files of your own user: anybody who can write them can charge a name, hide spend or un-pause a session, so the pause is a courtesy brake and not a boundary. Feature page: [Spend limits](Spend-limits.md).

## Worker queue

The server types into a worker's pane only the fixed `GO` text built from the task id (letters, digits, `.`, `_`, `-`, at most 60 characters, starting with a letter or digit), the absolute path of a brief and the team prefix; the brief itself is never typed. Before **each** delivery it checks the brief again (regular file, no symlink, owned by the server's user, not writable by others, at most 256 KiB, inside `<project>/.herdr-team/briefs`, a single link) and reads the team's `state.json` fresh (own uid, not group- or world-writable, bounded, the session name and project directory must match). The queue folder is mode 0700 and refused when it is a symlink or owned by someone else. The log is written ahead of the typing and never resent. Delivery stops for paused spend-limit sessions, container sessions and when the budget state is not yet known. **What it does not protect against:** a process of the same user can write briefs and claim the lead's pane id, so a GO is only as trustworthy as whoever can write `.herdr-team/briefs`. The server also types ONE status line into the lead's pane (`[queue] <worker>: ...`). It is built only from worker role names, task ids that passed the pattern above and whole minutes, never starts with `/` or `!`, is at most 400 characters and never contains a path, a brief's content or text read from a pane. It is typed only when the lead is idle in a pi pane of the right terminal, no key from the web interface reached the pane since the lead's last turn began, the visible screen shows no open dialog (read read-only, at most 256 KiB, refused when the pane is scrolled), and at most once every 10 minutes per session. Audit events carry names only (the `queue_notice` event has the session, the reasons and the result). Page: [Worker queue](Worker-queue.md).

The queue screen (`queue.get`) is read-only and has its own limit of four asks per second per connection. The answer carries only fixed words, counts, task names that passed the same check as above, the worker names, times and the pane state; it never carries a brief path, a folder, a pane or terminal id, or the time pi was started (that is only turned into one "restarted" flag). A name that is not a running session is answered before any file is touched, so the screen cannot be used to find out which files exist. The screen reads the queue log and the team record with the same safety checks as the delivery (no symlink, your own files, private folder) and never writes or creates anything. The browser parses the answer strictly and shows every value as plain text.

## Team room

The Team room adds one free-text field: the text of a declared wait (`herdr-queue waiting-for`). It is 1 to 80 characters from letters, digits, spaces and `. , : ; ' ( ) / + _ -`, is checked by the command, by the server's reader and again by the browser's parser, and so cannot carry an escape byte, a line break, markup or a link. The browser shows it as plain text. A worker declares for itself only and the lead for any role of its team, but the pane id the command trusts can be claimed by any process of your user, as with the other queue commands: the check is advisory, not a boundary. A wait is not audited and never carries a path, a brief or a pane id. Everything else in the room (names, status, messages) is shown as text; face images come from a fixed table, never from data; the room adds no endpoint. A failed reply from the session file travels as a flag and its recorded text only; the recorded error message is never read, copied or sent. Model switch history carries only time, provider, model and an optional direction. A message to an agent from the room goes through the same check and the same limits as the Reply dialog. The room is the home of every session and nothing about the choice of view is stored any more (the old `hw.ui` key of an earlier version is ignored). Page: [Team room](Team-room.md).

## The palette setting

The app has one design, and the stored palette is one of the existing settings: `auto`, `light`, `dark` or `contrast` (default `auto`), a string of at most 32 characters from a fixed list, with the same validation, rate limit and audit line as the other settings and no endpoint or file of its own. Earlier versions stored `teal` or `graphite`; the server reads both from `settings.json` as `dark`, silently and for good (it does not rewrite the file, so `teal` may stay in it), and it still accepts them from a client. The page the server sends carries the palette name and two `theme-color` values for Auto. The browser accepts only the four names and shows them as the palette choices.

## The last message in the Reply dialog

The Reply dialog's last-message block makes the server read the tail (the last 1 MiB) of the pane's pi session file, with the same rules as the deep history: only a regular `.jsonl` file of the service's user inside a private sessions folder, no links, no other owner. The answer is one message of at most 4000 characters with control characters (including the escape byte) and bidirectional controls removed; it never carries the path, the size or a reason. The ask is read-only, has its own limit (one per second per pane, a server-wide cap of four reads at a time that is separate from the history's) and is never logged or audited. The browser shows the text as plain text.

## Team models

A team start can carry a model choice per role and for the lead. The browser sends only ids that match a strict pattern (letters, digits and `. _ : / @ + -`, no spaces, no `=`, no `,`, no leading dash), only for the lead or a role it picked, at most 17. The server then checks each against the model list it read from pi (a role's own default always passes) **before** it takes the start budget or creates a unit; a stranger refuses the whole start with a bare code. Accepted ids reach the team script and herdr as single argument elements, never through a shell. The audit line names the changed ids and nothing else. The persona file for the senior developer is installed by the deploy script with mode 0644 and only if it is absent; the persona trust check (owner, no group or world write) stays.

## Push notifications and privacy

The service makes outbound HTTPS requests to four push services and to nothing else: `fcm.googleapis.com`, `push.apple.com`,
`updates.push.services.mozilla.com` and `notify.windows.com`. A subscription that points anywhere else is never contacted. With no subscribed device it makes no
push request at all. A notification holds only a fixed sentence and at most the session name and ids needed to open the right page (the blocked and finished alerts carry the session name as title and three ids; the question and result alerts carry the session name and a fixed sentence, plus a short result id for a result; the usage and monthly-limit alerts carry a fixed sentence, with the session name in a monthly-limit alert; the assistant alert carries only `An assistant is waiting for your approval.` with no session name and no ids, opens Integrations behind the login, is suppressed by snooze and quiet hours and is sent at most once every 5 minutes), and never terminal text, a prompt, a pane title or a directory. [Notifications and activity](Notifications-and-activity.md).

## Good to know

- **Never publish the service to the internet.** The app is protected by the token only. A public proxy would need its own login in front (single
  sign-on or client certificates). Keep it on loopback or a private network, and let only your reverse proxy reach the port
  ([Install](Install.md#6-use-it-from-a-phone-https)).
- **The service runs as you, without a file system sandbox.** It has `NoNewPrivileges`, but a pane can do whatever you can. This is deliberate: a
  sandbox would only get in the way of the work.
- **Sessions you start from the browser outlive a logout.** They are units of your user manager. Stop them explicitly if you do not want them.
- **A crash in the middle of creating a session** can leave a half-started session (a running server without a workspace). It shows up in the list;
  stop and delete it by hand ([Troubleshooting](Troubleshooting.md)).
- **Everything a pane shows is shown raw.** Whoever is logged in sees what a prompt-injected agent prints.
- **Containers** add isolation for agents, not for the web UI: [Container sessions](Container-sessions.md).
- **The backup file holds secrets.** `backup` (run by you, on the host) copies the token hash, the VAPID key, the push subscriptions and the Ollama and Radius key files into one file encrypted with your passphrase (scrypt and AES-256-GCM). The Claude credentials and the OpenAI auth file are never copied. Keep the file and the passphrase apart, and use `--no-secrets` for a file without credentials. A restore only writes the files it knows, never follows a symlink and never writes a key file over a hidden or login-time path. See [Backup and restore](Backup-and-restore.md#safety).
- **The Radius key and the OpenAI auth file never reach a container.** The file named by `radiusKeyFile` and the directory it lives in are refused as a container project, and neither is ever mounted into a container session. The file named by `openaiAuthFile` is refused as a mount source too (a source that is the file or that contains it): its directory is not protected, so the pi install can still be mounted.

## Residual risks

Defended: network and browser attackers (cross-site WebSocket hijacking, DNS rebinding, request forgery from other sites, brute force) and a hostile program in a pane that tries to attack the browser.

**Not defended:** any process running as your user, **including a prompt-injected agent in a pane** (outside a container). It can read and write
`~/.config/herdr-webui` (token hash, config), the built client and the unit file, drive herdr directly, and mint a new token with `rotate` plus a
restart of the service. A restart of the web UI does **not** stop your herdr sessions, so a replaced token would go unnoticed without the
fingerprint check above. That check is your alarm for a replaced token: **look at `token_fingerprint` after every update**. It does not catch a login planted in `sessions.json`, which does not change the token hash; for that, check the browser count next to **Log out all browsers** in the Account menu and press **Log out all browsers** if the number is higher than you expect.

## See also

- [Install](Install.md)
- [Agent API](Agent-API.md)
- [Configuration reference](Configuration-reference.md)
- [Container sessions: network and security](Container-sessions-network-and-security.md)
- [Troubleshooting](Troubleshooting.md)
- The full deployment notes: [deploy/README.md](../../deploy/README.md)
