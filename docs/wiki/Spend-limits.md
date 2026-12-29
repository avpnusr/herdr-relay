# Spend limits

> Give a herdr session a monthly budget. At the limit its agents pause by themselves, you get a push alert, and you decide whether to continue.

## What it is

On the **Usage & budget** page (a usage ring in the top bar links to it) the block **Monthly limits** lists every herdr session with the money its pi agents spent this month and an input for a **monthly limit in USD**. A session without a limit is never touched, and that is the default.

- At **80 %** of the limit you get one push alert ("80 % of the monthly limit used"). A tap on it opens **Usage & budget** at that session's row under **Monthly limits**.
- At **100 %** the session is **paused** and you get one push alert; it ends "Tap to open its limit." and a tap opens that session's row under **Monthly limits** (or the **Monthly limits** heading if the row is not there). The pause is **soft**: a turn that is already running ends normally, and each **new** turn of every agent of that session waits. The pi status line says `budget: paused (herdr-webui) - open Usage & budget to continue`.
- The pause ends when you **raise or clear the limit**, tap **Raise limit and resume** or **Continue without limit this month** on the row, or the month changes (spend starts again at the 1st).

The amount is pi's own **list-price estimate** of each reply (the same figure as in [Today by session](Usage-and-quota.md)), not a bill. A reply without a usable price is counted as price unknown, never as `$0.00`: the block lists **N replies: price unknown**, a row with no priced spend shows **No cost recorded**, and the note says **A limit cannot stop a model without a price**. The data comes from the session files that pi writes in `~/.pi/agent/sessions`, read on the server, read-only.

![The Monthly limits block of the Usage & budget page with invented spend: trading-bot is over its limit of 150 and shows PAUSED with the buttons Raise limit and resume and Continue without limit this month, shop is at 87.40 of 150 and shows ok, default and docs have no limit](../screenshots/spend-limits-desktop.png)

## Set it up (once)

1. On the host run `bash deploy/quota-guard/install.sh` from your checkout. It installs a third extension, the **budget guard**, next to the quota guard and the usage exporter. The [Setup wizard](Setup-wizard.md) does the same in its `quota` step.
2. **Restart your running pi sessions** (or `/reload`). Only a pi that loaded the extension writes the marker that tells the server which herdr session it belongs to, and only such a pi obeys a pause. Spend of a pi started before the install is not attributed.
3. Counting starts when the guard is installed, so the **first month under-counts**.

## How to use it

1. Open **Usage & budget** (tap a usage ring in the top bar and then **View usage & budget**, or use the command menu with Ctrl/Cmd+K) and find **Monthly limits**. The page asks again every 30 seconds while it is open.
2. Type an amount (0.01 to 100000, at most two decimals) into the input of a session and press Enter or leave the field. An empty field means **no limit**. A wrong entry puts the old value back and says why.
3. Read the state word of the row: `ok`, `80 % used`, `PAUSED`, `limit off until the 1st of next month` or `no limit`.
4. A **paused** row offers two buttons:
   - **Raise limit and resume** opens a form under the row, prefilled with the current limit, with the amount already spent this month and the minimum amount to enter. Saving writes the new limit without the bypass and lifts the pause. The status line says "Resumed. Waiting turns go on within 30 seconds." once a fresh answer confirms it (or says "Saved, but still paused" when the new limit is already reached, and that the server has not confirmed the answer yet after 5 seconds). **Cancel** and **Escape** close the form without saving.
   - **Continue without limit this month** lets the session run until the month changes, whatever the spend. The row then says `limit off until the 1st of next month`, and the same amount field can still take a new limit.
5. A **continued** row shows **Re-enable limit**. It opens the same form and drops the bypass. If the amount you enter is at or below what is already spent, the note before saving says so, the button reads **Re-enable and pause**, and the session pauses at each agent's next turn. The status line says "Limit is on again. The session is paused."
6. **Container sessions** show "not supported": their pi files live inside the container.

**Quiet hours and snooze.** The pause itself never waits for them. Only the push alert does: during quiet hours or snooze it stays pending and is sent when they end (see [Notifications and activity](Notifications-and-activity.md)). It is sent once per event.

## Good to know

- **A long model call can overshoot.** The check happens before a turn starts, so a very long turn can spend more than the limit before it is held.
- **The server must run.** The pause is a file the server keeps fresh. If the server is down for 10 minutes the file counts as stale and **nothing is held**. A restart reads the files again in the background. This month's totals are kept in a small file, so a restart does not lower them or lift a pause; spend made while the server was down counts once the read reaches it.
- **Not counted:** the spend of a pi sub-agent run unless it carries the marker, spend of container sessions, and spend of pis started before the install or not restarted since.
- **Replies without a usable price** are listed as **N replies: price unknown**, never as dollar spend. A session whose replies have no price shows **No cost recorded** and is not paused by its limit.
- **Incomplete reads** (a very large file, too many files, an unreadable folder) say so in the block and can make the totals too low.
- A session name is the key. A new session with the same name adds to the same total.
- **A total never goes down within a month.** The server keeps the highest reading per session, also after session files are deleted. To correct a wrong total, stop the server, delete `spend-floor.json` (in `~/.cache/herdr-webui` by default) and start it again.
- The limits are one Setting (`budgets`). They travel with [Backup and restore](Backup-and-restore.md); the state file and `spend-floor.json` do not.
- If you raise a limit while the server is down and the read is still incomplete after the restart, the old pause stays until you tap **Continue without limit this month** or the month ends. A raise saved before the first budget evaluation after a server restart is not seen as a raise either (an open tab can still show an answer from before the restart): the old alert marks stay, so no alert fires at the new limit, and with an incomplete read the pause stays and the status line names the spend and the limit as the reason. It errs on the safe side: no overspend.

**The guard is a courtesy brake, not a security boundary.** An agent that runs as your own user can edit the state file or the installed extension and un-pause itself, or run a pi with the herdr session variable of another session and charge that name. Any pi that has the herdr session variable set (your own shell inside a herdr pane, a sub-agent child) is charged to that session. For a hard boundary use the provider's own spend cap. To get out of a pause in an emergency tap **Continue without limit this month**, or stop the server for ten minutes.

## Security

- The guard reads **one fixed file** (its path is written at install time, never taken from the environment), only if it is a normal file of your own user with mode `0600`, at most 64 KiB. Anything unclear lets the turn run.
- The guard writes nothing but the marker entry, opens no network connection and runs no command.
- The state file is `budget-state.json` in the cache folder next to the usage files (mode `0600`, folder `0700`).
- The push alert carries a fixed text, the session name and the limit. No path, no prompt, no answer text.
- The server answers at most 4 asks per second per connection and one scan at a time.

## See also

- [Usage and quota](Usage-and-quota.md)
- [Notifications and activity](Notifications-and-activity.md)
- [Activity (work timeline)](Work-timeline.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#spend-limits)
- [Security model](Security-model.md)
