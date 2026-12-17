# Usage and quota

> See how much of your Claude, Ollama and Radius limits you have used, get warned before they run out, and let agents wait for a reset instead of failing.

## What it is

Up to three small **meters** sit in the status bar (the bottom line; on a phone the line under the status texts): one for **Claude**, one for **Ollama** and, with a Radius key, one for **Radius**. A tap opens **Settings** on its **Quota** tab, which shows them in full. A meter turns **amber from 80 % used** and **red from 95 %**. A source that is not configured is hidden.

The meters are sorted by **severity**: a red one comes first, then amber, then the rest. The bar has room for **four** meters on a wide screen and **two** on a phone; any others fold into a **+N** chip (red or amber when one of the hidden meters is). A tap on it opens the same Quota tab. The tab lists every meter as its own block under the row **Quotas**.

The **Radius** block on the same tab shows the plan credit you used and what is left, in dollars, and when the billing period ends; its status-bar meter shows the share of the plan credit used. With that key the guard can also **move an agent to Radius** when its provider is used up (see **Provider failover** below).

Two extras build on the meters: the **quota guard** makes agents wait when a window is nearly used up, and **usage alerts** send a push when a limit passes 90 %.

![The Quota tab: the Claude 5-hour and 7-day windows with their pace ticks and the Ollama session and week bars](../screenshots/usage-limits-desktop.png)

## How to use it

**Read the meters**

1. Look at the status bar. The **Claude** meter shows the 5-hour window as a percent used (the 7-day window only when there is no 5-hour reading).
2. A thin **tick** on the bar marks how much of the window has passed (Claude, and Ollama when its reset time says how far into the window you are). A tick **behind** the fill means you are using the window faster than the clock. A **▲** after the percent means that at this rate the limit is reached before the reset.
3. The **Ollama** meter shows the percent used of the session limit on a legacy plan. On a credits plan it shows the dollars left, with the bar showing the share used.
4. The **Radius** meter shows the percent of the monthly plan credit used (for example 19 % for 21.64 of 114 USD). It is dimmed when its reading is older than 15 minutes, shows "radius key rejected", "radius busy" or "radius unavailable" when the poll has a problem, and is hidden while no Radius key is configured.
5. Tap a meter (or the **+N** chip) to open **Settings > Quota**: the Claude 5-hour and 7-day bars with reset countdowns and the pace in words, the Ollama session and week bars (percent left) or the included credits, and the Radius credit. Each block has its own title.

**See which session used today's quota**

1. Open **Settings > Quota**. The **Today by session** row shows the dollar total since midnight and one bar per herdr session with its share in whole percent. The shares always add up to exactly 100 %. A share that is not any running session's folder is listed as **Other**, always last.
2. The numbers refresh on their own every 30 seconds while the Quota tab is open, and stop when you leave it or hide the page. Nothing is asked while the tab is closed.
3. A word **incomplete** next to the total means the scan had to skip something (a very large file, too many files, an unreadable folder). The shares are then a lower bound.

**Install the pi extensions (once, for Claude meter and guard)**

1. On the host run `bash deploy/quota-guard/install.sh` from your checkout. It copies the guard, the usage exporter and the budget guard (for [Spend limits](Spend-limits.md)) into `~/.pi/agent/extensions/`. Details and removal: [deploy/README.md](../../deploy/README.md).
2. Restart your pi sessions so they load the extensions. Without them there is no Claude reading and no guard.

**Turn on the Claude usage poll (optional)**

The poll makes the Claude numbers fresh **without** waiting for a reply: the service asks Anthropic's own usage endpoint for the 5-hour and 7-day windows and writes the result into the same file the extension writes.

1. Check that Claude Code's credentials file exists and is readable by you alone: `ls -l ~/.claude/.credentials.json` should show mode `-rw-------`. If it does not, `chmod 600 ~/.claude/.credentials.json`.
2. In `config.json` set `"claudeCredentialsFile"` to the absolute path of that file, for example `/home/<user>/.claude/.credentials.json`. Unset means the poll is off and the service never calls Anthropic.
3. Restart the service: `systemctl --user restart herdr-webui`.

The service only **reads** that file (never writes to `~/.claude`, never refreshes the token) and reads it again on every poll, so a token that Claude Code renews is picked up without a restart. The token goes only to `https://api.anthropic.com/api/oauth/usage` and never into a log line, an error or the browser.

**Set up the Ollama meter (optional)**

1. Create a file that holds only your Ollama API key, readable by you alone, for example `(umask 077; jq -r '."ollama-cloud".key' ~/.pi/agent/auth.json > ~/.config/herdr-webui/ollama.key)`. It must be a regular file (not a symlink), up to 4 KiB of printable characters without spaces.
2. In `config.json` set `"ollamaKeyFile"` to the absolute path of that file, for example `/home/<user>/.config/herdr-webui/ollama.key`.
3. Restart the service: `systemctl --user restart herdr-webui`. A rotated key later works without a restart, because the file is read again on every fetch.

**Set up the Radius plan credit (optional, needed for the provider failover)**

1. Create a file that holds **only** your Radius API key, readable by you alone, for example `(umask 077; printf '%s' "$RADIUS_KEY" > ~/.config/herdr-webui/radius.key)`. It must be a regular file (not a symlink), at most 4 KiB, printable characters without spaces. The server **never** reads `~/.pi/agent/auth.json`; copy the key into this file yourself.
2. In `config.json` set `"radiusKeyFile"` to the absolute path of that file, for example `/home/<user>/.config/herdr-webui/radius.key`. Unset means: no Radius meter, no poll, and **no failover** at all.
3. Restart the service: `systemctl --user restart herdr-webui`.
4. Re-run `bash deploy/quota-guard/install.sh` (it bakes the path of the Radius reading into the guard) and restart your pi sessions.
5. The service writes `radius-usage.json` next to `claude-usage.json` (usually `~/.cache/herdr-webui/`). **Settings > Quota** shows the **Radius** block: the dollars used and left, and the end of the billing period.

**Turn on the quota guard**

1. Open **Settings > Quota**, row **Pause agents near the quota limit**.
2. The guard is **on** by default. Pick the threshold: **90 %**, **95 %**, **97 %** (default) or **99 %**.
3. The row shows one line per source, for example "Claude agents pause at 97 % (7 day: 99 %). Now: paused until Sun 06 Dec 14:02."

**Choose when an agent moves to Radius**

1. In the same row, under the percent chips, there are three more chips: **Do not switch**, **Switch back when the quota resets** (the default) and **Stay on the other provider**.
2. The choice is stored on the server and is the same on every device.

**Turn on usage alerts**

1. Open **Settings > Quota**, row **Alert when a usage limit is nearly used up**.
2. Press the switch (**On**/**Off**). It is on by default. You need push alerts set up on your device (see [Notifications and activity](Notifications-and-activity.md)).

**Let a waiting agent continue**

1. **Recognize a waiting agent:** its pi status line reads "Waiting for Claude quota until ...". It stays `working`; it is not idle, done or blocked, so the "needs you" list leaves it alone.
2. **On a phone:** switch the quota guard off in Settings. The server writes the setting within about a second and the guard re-reads it after at most about 30 seconds, so the agent is released within about 31 seconds and its turn runs on. The turn may then fail at the limit, because the window is still used up.
3. **In a terminal:** **Esc** ends the wait but **aborts the run**: the turn never runs and the agent goes idle.

## Good to know

**Why the meter can be late or old**

- **The Claude numbers come from two paths.** The **header path**: a small pi extension (`deploy/pi-extension/usage-export.ts`) writes the usage numbers that the Claude bridge reports into a cache file, so the meter updates **when some pi session gets a Claude reply**. The **poll** (optional, `claudeCredentialsFile`): the service asks Anthropic's usage endpoint itself, every 5 minutes, so the numbers are fresh even while no agent runs.
- **The poll reads your Claude Code token, read-only.** The service reads `~/.claude/.credentials.json` (your own file, mode `0600`) on every poll and sends the token to `https://api.anthropic.com/api/oauth/usage` and nowhere else. It never refreshes the token, never writes to `~/.claude` and never puts the token into a log line, an error or the browser. Without the key the poll is off and nothing is sent to Anthropic.
- **The poll is gentle.** The first poll goes out 5 to 30 s after a start (and waits until the newest reading in the file is 5 minutes old), then every 5 minutes with a small random spread, plus one right after a known reset (+5 s, with retries at +35 s and +65 s). Never more than one request per 30 s. A rate limit (429), a server error (5xx) or any other client error backs the poll off (1, 2, 4 ... minutes, at most 30 minutes, a `Retry-After` capped at 10 minutes); each 401 or 403 in a row pauses the poll longer: 30 minutes, then 2 hours, then 6 hours for the third and every later one. A successful poll resets that escalation, and a renewed credentials file ends the current pause early once (until the next successful poll).
- **The state of the poll is visible.** The journal has one `claude_poll_state` line per change, with the state (`ok`, `no_credentials`, `token_expired`, `unauthorized`, `rate_limited`, `unavailable`) and nothing else about the token. The same state travels in the usage payload the server sends to the browser (`claudePoll.state`), so a client can tell why the numbers are old. A repeated identical failure is logged **once** (`claude_poll_failed` appears when the reason or the status changes), so a quiet journal does not mean a healthy poll: look at the `claude_poll_state` line and at the state in the usage payload.
- **The endpoint is not documented.** Anthropic may change it, throttle it or remove it, and using your subscription token outside Claude Code for a read-only call may not be what Anthropic intends. If the poll stops working, unset `claudeCredentialsFile`: the header path keeps working exactly as before. On a host where Claude Code has not run for a long time the token is not renewed, the poll stops with the state `token_expired`, and the header path keeps working.
- An old reading is **dimmed** and shows its age. Without any reading the panel says "No reading yet: install the usage-export pi extension".
- **`0% · reset`.** Once the reset time of a window has passed, the meter shows `0% · reset` until the next reading arrives (a Claude reply, or the next poll). The old percent is gone because a new window starts empty.
- **The meter flips at the reset itself.** The status bar refreshes once at the next known reset time (plus a moment), so `0% · reset` appears when the window really resets instead of at the next 30 s tick.
- **The meters use the server's clock.** The server sends its own time with every usage update, and the browser computes the "as of" age, the reset countdowns and the `0% · reset` flip against that clock: a phone whose clock is minutes off still flips a window at the right moment. The correction is learned from the first usage update after connecting; until then, and for up to 30 s after it, the device clock is shown. A device clock off by more than 24 hours is treated as garbage and ignored, and an older server that sends no such field changes nothing.
- **Pace** (the tick and the ▲) needs a window length and a reset time that is still ahead. Claude has both. Ollama gets a tick on its session (5 hours) and week windows once the reset time fits the window, and on a credits plan from the length of the credit period. **Radius** gets one too, taking its billing period as a fixed **31 days** before the end of the period (the Radius reading carries only the end date). A reset time that has already passed or lies farther away than the window gives no tick. There is no verdict in the first 5 % of a window or for an old reading.
- **The order of the meters can change** between two readings, because the worst one goes first. On a phone a red or amber meter can push a healthy one behind the **+N** chip.
- **Ollama** needs an API key in a file that only the server reads (`ollamaKeyFile`). The server asks `https://ollama.com/api/balance` every 5 minutes, and once a minute while an Ollama window is within 10 points of the quota-guard threshold; never more than once a minute, and it honors `Retry-After` (capped at 10 minutes). The key goes only to that address, never into a log, an error or a message to the browser. A refused key, a rate limit or an unreachable API shows a short text instead of a bar. Without the key file the panel says "Not configured: set `ollamaKeyFile` in config.json".

**Quota guard**

- **What it is.** When a window is used up, the provider answers with an error, the turn ends and the agent sits there; herdr reads that as "finished". The guard is a small pi extension: at the start of a turn it checks the window of its own model's provider and, if it is nearly used up, **waits until the window is back**. When the window resets, the turn runs by itself.
- **The Claude 7-day window uses `max(percent, 99)`.** At 97 % agents pause at 99 % of the weekly window, and at 90 % or 95 % they still pause at 99 %. The cost: one request can still cross 100 % and fail once.
- **Several agents share one reading,** so a lagging reading lets about as many turns over the line as there are agents.
- **Ollama** works the same way with credits, or with the session and week windows. The credits belong to the account of the server's key file; it is assumed that this is the account your pis use. Without the key file Ollama agents never wait.
- **Extra Usage.** A request served from Extra Usage does not make the guard wait for that signal, but a window over the threshold still waits.
- **It fails open.** A missing, unreadable or unparsable usage file, an Ollama file older than 15 minutes, or a server that is down: the guard does not wait. The Claude windows deliberately have no age rule, because usage only rises until the reset, so even an old reading that is over the threshold keeps the whole team waiting.
- **Not covered:** auto-compaction requests, pi children started with `--no-extensions` or another agent folder, a trusted project that ships its own `.pi/extensions` and excludes the guard, a turn that already failed on a quota error (the guard waits before a failing request, it never resumes a dead turn), and providers other than Claude, Ollama and Radius.
- **The summary line is the server's view.** It is computed from the reading the server pushed to the browser, while the guard reads the files on disk. In rare cases the two differ.
- **A hand-edited `settings.json`.** The guard reads only the `quotaGuard` and `quotaFailover` keys, and only when the file is a plain file of your user that is not group- or world-writable. A file you saved with such a mode is ignored: the guard then uses the default (on, 97 %), and the switch in the web UI has no effect. Let the server write the file.
- **You cannot reply to a waiting agent** from the browser: the Reply box refuses a working agent.

**Provider failover (Radius)**

- **What it does.** When the provider of the current model is over the guard percent, the guard does not only wait: if the **same model id** also exists on Radius and Radius still has plan credit, the next turn runs on Radius. The session keeps its context; only the provider changes.
- **The twins.** A twin is the **same model id** on Radius. These exist today: `claude-opus-5-5` and `claude-sonnet-5-5` (claude-bridge and Radius), `glm-5.3` and `glm-5.3-flash` (ollama-cloud and Radius). **Never** a different model: no Opus to Sonnet.
- **The three modes.** **Do not switch**: today's behaviour, the guard only waits (and a session that is on Radius is not guarded at all: it keeps running). **Switch back when the quota resets** (default): the agent moves back to its old provider once that provider has room again. **Stay on the other provider**: the agent stays on Radius until Radius itself is over the limit, then moves back to its old provider if that one has room, otherwise it waits for the earlier of the two resets.
- **Back is only at the start of a run.** The switch home happens at the first turn of a prompt, not in the middle of a tool loop. The old provider must have room at (threshold - 2) %: at 97 % that means under 95 % of the 5-hour window. That one-way hysteresis is what keeps the agent from flipping back and forth every turn. The 7-day window and a rejected subscription keep their own thresholds (99 %).
- **A model you picked by hand stays.** If you chose Radius yourself, the guard never moves that session back; it only rescues it when Radius is used up.
- **When Radius counts as over.** The plan credit left is `max(5 USD, allowance * (100 - percent) / 100)` or less, and there is no pay-as-you-go money to fall back on (overflow off, or a balance of at most 0.05 USD). The same percent as the guard applies; there is no second Radius percent.
- **No fresh number, no switch.** The guard only moves an agent **to** Radius on a reading that is at most 15 minutes old. A missing, unreadable or old reading means the guard waits as before. An agent that is already on Radius keeps running.
- **The switch is visible.** The status line reads "Switched to Radius until <time> (guard 97 %)" (or "Back on Claude"), and the pane shows a notification. The switch happens at most once per turn, never in a loop.
- **It costs money.** The first turn on Radius is **uncached** (the provider-side prompt cache is lost): an Opus session with 800k tokens of context costs about **4 USD** for that turn. A whole team that switches at once costs about 4 USD per Opus session. With the pay-as-you-go overflow off, the loss is bounded by the plan you paid for.
- **The guard writes nothing.** It never changes `defaultModel`, never writes `settings.json`, never touches another session. Only the web UI setting changes the mode.
- **Turning the mode off does not undo a switch.** A session that is already on Radius stays there (and is no longer guarded); pick the model back by hand.
- **The Radius poll.** With `radiusKeyFile` set, the service asks `https://radius.pi.dev` (GET only) every 5 minutes, and every 60 seconds while the credit is within about 10 points of the limit. Never more than one request per 30 seconds. A 429 or a server error backs it off (at most 30 minutes); each 401 or 403 in a row pauses it longer (30 minutes, then 2 hours, then 6 hours). The journal has one `radius_poll_state` line per change (`ok`, `no_key`, `unauthorized`, `rate_limited`, `unavailable`).
- **The numbers come from the billing API.** A Radius answer carries no rate-limit headers, so the credit is what the seat of your plan says. It is billed monthly on the billing date, and unused credit does not carry over.

**Usage alerts**

- **One push** when a window passes **90 % used**. The windows are the Claude 5-hour and 7-day limits, the Ollama session and weekly limits and the Ollama credits. The text is fixed ("Claude 5-hour limit: 90 % used"). A tap opens the app.
- **One alert per window.** The window has to end in the future and the reading has to be fresh: a reading older than 6 hours never alerts.
- At most **3 usage alerts per hour**, and the same total budget as the other alerts. **Snooze and quiet hours apply** to them too.
- After a restart of the service, a window that is still high can alert **once more**.

**How "Today by session" is worked out**

- **It is pi's own estimate.** The server reads the pi session files under `~/.pi/agent/sessions` and adds up the `cost` pi stored with each assistant reply since local midnight of the server. That is the *estimated cost at API prices*, for every provider together. It is **not a bill**: a Claude subscription, an Ollama plan and Radius credits are priced differently, and most of the tokens are cheap cache reads. Cost is used because it is the only fair common unit across providers.
- **A folder belongs to a session through its panes.** Each pi file records the folder it was started in. A file counts for the herdr session that has a pane in that folder, or in a folder above it; the longest match wins. Two sessions with panes in the same folder share one row, with both names. Spend that matches no session is **Other**. A session that stopped earlier today keeps its share until midnight.
- **It reads only what it should.** Files are opened read-only, never through a link, only when they belong to the service's own user and lie inside the sessions folder. Only session names and dollar amounts ever reach the browser, never a folder, a file name or any text from a conversation.
- **It is cheap to ask.** One scan serves every open page, runs at most once every 5 seconds, and re-reads only what was added to a file since the last time.

## Settings

| Setting | Where | Default | Stored |
|---|---|---|---|
| Quota guard on/off | Settings > Quota | on | server, all devices |
| Quota guard threshold | same row | 97 % (choices 90, 95, 97, 99) | server, all devices |
| Provider failover | same row, under the percent chips | Switch back when the quota resets (choices: Do not switch, Switch back when the quota resets, Stay on the other provider) | server, all devices |
| Usage alert on/off | Settings > Quota | on | server, all devices |
| `ollamaKeyFile` | `config.json` | not set | server only |
| `claudeCredentialsFile` | `config.json` | not set | server only |
| `radiusKeyFile` | `config.json` | not set | server only |

## See also

- [Notifications and activity](Notifications-and-activity.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Configuration reference](Configuration-reference.md)
- [Troubleshooting](Troubleshooting.md)
- The live check of the failover: [docs/live-provider-failover.md](../live-provider-failover.md)
