# Usage and quota

> See how much of your Claude and Ollama limits you have used, get warned before they run out, and let agents wait for a reset instead of failing.

## What it is

Two small **meters** sit in the status bar (the bottom line; on a phone the line under the status texts): one for **Claude** and one for **Ollama**. A tap opens **Settings** at its **Usage** section, which shows both in full. A meter turns **amber from 80 % used** and **red from 95 %**. A source that is not configured is hidden.

Two extras build on the meters: the **quota guard** makes agents wait when a window is nearly used up, and **usage alerts** send a push when a limit passes 90 %.

![The Usage panel: the Claude 5-hour and 7-day windows with their pace ticks and the Ollama session and week bars](../screenshots/usage-limits-desktop.png)

## How to use it

**Read the meters**

1. Look at the status bar. The **Claude** meter shows the 5-hour window as a percent used (the 7-day window only when there is no 5-hour reading).
2. A thin **tick** on the bar marks how much of the window has passed. A tick **behind** the fill means you are using the window faster than the clock. A **▲** after the percent means that at this rate the limit is reached before the reset.
3. The **Ollama** meter shows the percent used of the session limit on a legacy plan. On a credits plan it shows the dollars left, with the bar showing the share used.
4. Tap a meter to open **Settings > Usage**: the Claude 5-hour and 7-day bars with reset countdowns and the pace in words, and the Ollama session and week bars (percent left) or the included credits.

**Install the pi extensions (once, for Claude meter and guard)**

1. On the host run `bash deploy/quota-guard/install.sh` from your checkout. It copies the guard and the usage exporter into `~/.pi/agent/extensions/`. Details and removal: [deploy/README.md](../../deploy/README.md).
2. Restart your pi sessions so they load the extensions. Without them there is no Claude reading and no guard.

**Set up the Ollama meter (optional)**

1. Create a file that holds only your Ollama API key, readable by you alone, for example `(umask 077; jq -r '."ollama-cloud".key' ~/.pi/agent/auth.json > ~/.config/herdr-webui/ollama.key)`. It must be a regular file (not a symlink), up to 4 KiB of printable characters without spaces.
2. In `config.json` set `"ollamaKeyFile"` to the absolute path of that file, for example `/home/<user>/.config/herdr-webui/ollama.key`.
3. Restart the service: `systemctl --user restart herdr-webui`. A rotated key later works without a restart, because the file is read again on every fetch.

**Turn on the quota guard**

1. Open **Settings > Notifications**, row **Pause agents near the quota limit**.
2. The guard is **on** by default. Pick the threshold: **90 %**, **95 %**, **97 %** (default) or **99 %**.
3. The row shows one line per source, for example "Claude agents pause at 97 % (7 day: 99 %). Now: paused until Sun 06 Dec 14:02."

**Turn on usage alerts**

1. Open **Settings > Notifications**, row **Alert when a usage limit is nearly used up**.
2. Press the switch (**On**/**Off**). It is on by default. You need push alerts set up on your device (see [Notifications and activity](Notifications-and-activity.md)).

**Let a waiting agent continue**

1. **Recognize a waiting agent:** its pi status line reads "Waiting for Claude quota until ...". It stays `working`; it is not idle, done or blocked, so the "needs you" list leaves it alone.
2. **On a phone:** switch the quota guard off in Settings. The server writes the setting within about a second and the guard re-reads it after at most about 30 seconds, so the agent is released within about 31 seconds and its turn runs on. The turn may then fail at the limit, because the window is still used up.
3. **In a terminal:** **Esc** ends the wait but **aborts the run**: the turn never runs and the agent goes idle.

## Good to know

**Why the meter can be late or old**

- **Claude has no official polling API.** A small pi extension (`deploy/pi-extension/usage-export.ts`) writes the usage numbers that the Claude bridge reports to a cache file. The meter therefore updates **when some pi session gets a Claude reply**, not on a clock. No Claude login token is touched.
- An old reading is **dimmed** and shows its age. Without any reading the panel says "No reading yet: install the usage-export pi extension".
- **`0% · reset`.** Once the reset time of a window has passed, the meter shows `0% · reset` until the next Claude reply brings a new reading. The old percent is gone because a new window starts empty.
- **Pace** exists for Claude only. There is no verdict in the first 5 % of a window, for an old reading or without a reset time. Ollama has no tick because its legacy session length is not published.
- **Ollama** needs an API key in a file that only the server reads (`ollamaKeyFile`). The server asks `https://ollama.com/api/balance` every 5 minutes, and once a minute while an Ollama window is within 10 points of the quota-guard threshold; never more than once a minute, and it honors `Retry-After` (capped at 10 minutes). The key goes only to that address, never into a log, an error or a message to the browser. A refused key, a rate limit or an unreachable API shows a short text instead of a bar. Without the key file the panel says "Not configured: set `ollamaKeyFile` in config.json".

**Quota guard**

- **What it is.** When a window is used up, the provider answers with an error, the turn ends and the agent sits there; herdr reads that as "finished". The guard is a small pi extension: at the start of a turn it checks the window of its own model's provider and, if it is nearly used up, **waits until the window is back**. When the window resets, the turn runs by itself.
- **The Claude 7-day window uses `max(percent, 99)`.** At 97 % agents pause at 99 % of the weekly window, and at 90 % or 95 % they still pause at 99 %. The cost: one request can still cross 100 % and fail once.
- **Several agents share one reading,** so a lagging reading lets about as many turns over the line as there are agents.
- **Ollama** works the same way with credits, or with the session and week windows. The credits belong to the account of the server's key file; it is assumed that this is the account your pis use. Without the key file Ollama agents never wait.
- **Extra Usage.** A request served from Extra Usage does not make the guard wait for that signal, but a window over the threshold still waits.
- **It fails open.** A missing, unreadable or unparsable usage file, an Ollama file older than 15 minutes, or a server that is down: the guard does not wait. The Claude windows deliberately have no age rule, because usage only rises until the reset, so even an old reading that is over the threshold keeps the whole team waiting.
- **Not covered:** auto-compaction requests, pi children started with `--no-extensions` or another agent folder, a trusted project that ships its own `.pi/extensions` and excludes the guard, a turn that already failed on a quota error (the guard waits before a failing request, it never resumes a dead turn), and providers other than Claude and Ollama.
- **The summary line is the server's view.** It is computed from the reading the server pushed to the browser, while the guard reads the files on disk. In rare cases the two differ.
- **A hand-edited `settings.json`.** The guard reads only the `quotaGuard` key, and only when the file is a plain file of your user that is not group- or world-writable. A file you saved with such a mode is ignored: the guard then uses the default (on, 97 %), and the switch in the web UI has no effect. Let the server write the file.
- **You cannot reply to a waiting agent** from the browser: the Reply box refuses a working agent.

**Usage alerts**

- **One push** when a window passes **90 % used**. The windows are the Claude 5-hour and 7-day limits, the Ollama session and weekly limits and the Ollama credits. The text is fixed ("Claude 5-hour limit: 90 % used"). A tap opens the app.
- **One alert per window.** The window has to end in the future and the reading has to be fresh: a reading older than 6 hours never alerts.
- At most **3 usage alerts per hour**, and the same total budget as the other alerts. **Snooze and quiet hours apply** to them too.
- After a restart of the service, a window that is still high can alert **once more**.

## Settings

| Setting | Where | Default | Stored |
|---|---|---|---|
| Quota guard on/off | Settings > Notifications | on | server, all devices |
| Quota guard threshold | same row | 97 % (choices 90, 95, 97, 99) | server, all devices |
| Usage alert on/off | Settings > Notifications | on | server, all devices |
| `ollamaKeyFile` | `config.json` | not set | server only |

## See also

- [Notifications and activity](Notifications-and-activity.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Configuration reference](Configuration-reference.md)
- [Troubleshooting](Troubleshooting.md)
