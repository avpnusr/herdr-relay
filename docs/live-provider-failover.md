# Live check: the provider failover (a session moves to Radius and back)

The failover lets a session leave a provider whose quota is used up and continue on **Radius** with the **same model id**, instead of waiting for the
reset. This document is the step-by-step check the **owner** runs: it configures the Radius poll, forces one real switch, watches the signals and
rolls everything back.

Run it once, on a machine where you are willing to spend a few dollars. Nothing here is automated: it is a checklist with the exact commands and the
exact signals.

## What it proves

- the Radius poll reads the plan credit and the guard sees a fresh reading,
- the guard really switches a running session to the Radius twin (and back),
- the web UI shows the Radius credit and the failover mode,
- the rollback works.

## What it costs

**The first turn on Radius is uncached.** The provider-side prompt cache of the old provider is lost, so the whole context is sent again and billed
again: an **Opus** session with 800k tokens of context costs about **4 USD** for that one turn. A whole team that switches at once costs about 4 USD
per Opus session.

To keep the check cheap: rehearse with `glm-5.3` (an `ollama-cloud` twin, far cheaper than Opus) in a **throwaway session** with a short context. With
the pay-as-you-go overflow off, the loss is bounded by the plan you paid for.

## What you need

- a Radius API key (the gateway is `https://radius.pi.dev`; the key must be able to read the billing API),
- a checkout of this repository on the host,
- a pi session with a model that has a Radius twin: `claude-opus-5-5`, `claude-sonnet-5-5`, `glm-5.3` or `glm-5.3-flash`,
- about ten minutes.

## 1. The key file

The server reads **one file that holds only the key**. It never reads the Radius key from `~/.pi/agent/auth.json` (that file holds the keys of other providers too).

```bash
mkdir -p ~/.config/herdr-webui
(umask 077; printf '%s' "$RADIUS_KEY" > ~/.config/herdr-webui/radius.key)
chmod 600 ~/.config/herdr-webui/radius.key
ls -l ~/.config/herdr-webui/radius.key
```

`ls -l` must show mode `-rw-------` and your own user. The file holds the key and nothing else: no JSON, no quotes, one line (a trailing newline is
allowed). Never print it, never paste it into a chat or a report.

## 2. The config

In `~/.config/herdr-webui/config.json` add the absolute path of that file:

```json
"radiusKeyFile": "/home/<user>/.config/herdr-webui/radius.key"
```

Then restart the service:

```bash
systemctl --user restart herdr-webui
```

Unset means: no Radius meter, **no network call to Radius** and no failover at all.

## 3. The poll and the reading

The first poll lands 5 to 30 seconds after the start; then every 5 minutes (every 60 seconds while the credit is near the limit). Check the journal:

```bash
journalctl --user -u herdr-webui -o cat | grep radius
```

You want one line with `"state":"ok"`. The other states mean something is wrong: `no_key` (the key file is missing, is not yours, is a link, is not
mode `0600` or holds something that is not a key), `unauthorized` (401 or 403), `rate_limited` (429), `unavailable` (network, a server error or an
unreadable answer). The reasons are in `radius_poll_failed` and `radius_key_unusable`; the key itself is never logged.

Then look at the reading the server wrote (next to `claude-usage.json`):

```bash
cat ~/.cache/herdr-webui/radius-usage.json
```

Sane numbers mean:

| Field | What it should be |
|---|---|
| `checkedAt` | the time of the reading (epoch ms) |
| `periodEnd` | the end of the billing period, in the future (the billing date) |
| `allowance` | the plan credit in USD, greater than 0 |
| `used` | the credit already used, from 0 up to `allowance` |
| `overflow` | `false` while the pay-as-you-go overflow is off |
| `available` | the pay-as-you-go balance in USD (`0` when there is none) |
| `tierModels` | the model ids the seat covers: the one you want to use must be in the list |

In the browser: **Settings > Usage > Radius** shows the same numbers as "used / allowance USD" with the reset date, and the summary line names the
failover mode.

## 4. The guard needs the path

The guard reads the files at the paths baked into it at install time. Re-run the installer (it now bakes the Radius path too) and restart every pi:

```bash
cd /path/to/herdr-webui
bash deploy/quota-guard/install.sh
```

The installer prints the paths it baked, among them the Radius reading. Then restart the running pi sessions (`/reload` or a restart): a pi loads
the extensions when it starts.

## 5. The mode

**Settings > Notifications > "Pause agents near the quota limit"** holds the guard switch, the percent chips and **three more chips under the percent
chips**:

- **Do not switch** - the old behaviour: the guard only waits,
- **Switch back when the quota resets** (the default) - the session returns to its old provider once that provider has room again,
- **Stay on the other provider** - the session stays on Radius until Radius itself is over the limit.

For the check take **Switch back when the quota resets**: it shows both directions. The mode is read at the start of every turn, so a change takes
effect at the next turn (within about 30 seconds).

## 6. Force the switch

The guard switches only when the provider of the current model is really over the threshold. Two ways to get there.

### A. The real one (recommended)

1. Set the guard percent to **90 %** (the lowest chip): **Settings > Notifications > "Pause agents near the quota limit"**.
2. Open **Settings > Usage** and look at the 5-hour percent of the provider your session uses. While it is below 90 %, nothing switches - that is
   correct, not a bug.
3. When it passes 90 %, the next turn of that session switches to Radius. The Claude 7-day window always counts at 99 %, so it never triggers a
   switch by itself.

### B. The rehearsal without waiting (and without burning the team's quota)

The guard reads the usage file at the baked path. Writing a synthetic over-threshold reading into the **real** `~/.cache/herdr-webui/claude-usage.json`
would make **every** agent of your team act on a lie - never do that.

The safe shape is the one of `scripts/live-quota-guard.sh`: a temp `HOME`, `HERDR_WEBUI_CONFIG` pointing at a temp config, so `install.sh` bakes
temp paths, plus a throwaway pi with its own `--agent-dir`. Write a synthetic over-threshold reading into the temp `claude-usage.json` and copy the
real `radius-usage.json` next to it, then run one tiny turn with the smallest twin model (`glm-5.3`). The switch then costs one real Radius turn (a
few cents), not a 4 USD Opus turn.

## 7. The observable signals

After the switch you see exactly this:

1. **The status line** in the pane: `Switched to Radius until <time> (guard 90 %)` (with **Switch back when the quota resets**) or
   `Switched to Radius (guard 90 %)` (with **Stay on the other provider**).
2. **A notification** in the pane with the same text. Every switch says so once; the wait notices are spaced out, the switch notices are not.
3. **The model of the session is the Radius twin**: `/model` in pi shows the same model id with the provider `radius`.
4. **The answer comes from Radius**, with the context sent again (that is the uncached, billable first turn).
5. **There is no journal line for the switch.** The journal only carries the poll states; the switch is visible in the pane and in the session.

## 8. The way back

- With **Switch back when the quota resets**: send a new prompt in that session. At the first turn of the prompt the guard moves it back, as soon as
  the old provider has room again (under 95 % used at a 97 % threshold - the one-way hysteresis, so it cannot flip back and forth every turn). The
  status line reads `Back on Claude`.
- With **Stay on the other provider**: the session stays on Radius until Radius itself is over the limit.
- At any time you can pick the model by hand (`/model`). A session you moved by hand is never moved back by the guard.

## 9. Roll back

1. **Settings > Notifications > "Pause agents near the quota limit" > Do not switch**. The guard only waits again, exactly as before.
2. Pick the model back by hand in the sessions that are on Radius. Turning the mode off does **not** undo a switch.
3. Stop the poll: unset `radiusKeyFile` in `config.json` and `systemctl --user restart herdr-webui`. Without the key the poll makes no request to
   Radius at all.
4. Remove the key file if you do not want it on the host: `rm ~/.config/herdr-webui/radius.key`.
5. The installed guard keeps the Radius path, but without a fresh reading it never switches to Radius: the guard waits as before.

## If something goes wrong

| What you see | Why | What to do |
|---|---|---|
| The agent waits instead of switching | no `radiusKeyFile`; no reading or an older one than 15 minutes; no Radius twin for the model; Radius has no credit left; the mode is **Do not switch**; the guard is off | check the journal (`radius_poll_state`), the reading and the mode |
| The status line never appears | the guard was installed before the Radius path was baked | re-run `install.sh` and restart the pis |
| The agent is on Radius and stays there | the mode is **Stay on the other provider**, or the model was picked by hand | pick the model back, or use **Switch back when the quota resets** |

## What this check does not prove

- Nothing about a very large context: the 4 USD figure for an 800k-token Opus session is an estimate.
- Nothing about a switch back in the middle of a tool loop (the switch back happens at the first turn of a prompt).
- Nothing about Radius' own limits: a Radius answer carries no rate-limit headers, so the numbers come from the billing API, and the plan credit
  resets monthly on the billing date (unused credit does not carry over).
- The switch needs pi to support `setModel` from `turn_start` (verified with pi 1.10.0). An older pi keeps the wait instead of the switch.
