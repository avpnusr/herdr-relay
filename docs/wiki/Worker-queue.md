# Worker queue

> Let the lead queue several briefs for a worker in advance, so the worker does not sit idle while the lead is busy or away.

## What it is

In a [team](New-sessions-and-teams.md) the **lead** hands each task to a **worker** as a *brief*, a file `.herdr-team/briefs/<name>.md`. A worker that finishes early then waits until the lead notices and sends the next one. With the **worker queue** the lead puts several briefs in a line for each worker (`herdr-queue add`). The web server types the next `GO <task>: ...` into the worker's pane by itself, as soon as the worker has **acknowledged** the previous brief and has been idle for a minute.

The lead works the queue with the `herdr-queue` command; the browser has a read-only [queue page](#the-queue-page). A queue entry is only a pointer to a brief file; what the worker reads is the brief.

## How it works

1. The lead writes a brief and runs `herdr-queue add backend .herdr-team/briefs/<name>.md`. The task id is the file name without `.md`.
2. The server (every 5 seconds) checks, for each running session, the first open entry of each worker. It delivers it when **all** of these hold:
   - the worker is **free**: its pane still runs pi under the role's name, herdr says *idle* or *done* for at least **60 seconds**, and the last brief sent to it was **acknowledged**;
   - nothing is **on hold** for it (`herdr-queue hold`);
   - the session is **not paused** by a [spend limit](Spend-limits.md) (unknown counts as paused) and is not a [container session](Container-sessions.md);
   - the brief file still passes the checks below.
3. The text typed into the pane is fixed: `GO <task>: read <absolute brief path> and follow it. When it is DONE (not blocked), run herdr-queue done <task>, then send DONE <task> to <prefix>.lead with intercom send.`
4. The worker does the work, runs `herdr-queue done <task>` and sends its usual `DONE` message to the lead. The `done` frees the worker; the next entry is delivered about a minute later at the earliest.

**Why an acknowledgement and not "the worker is idle":** an idle pane also happens while a worker waits for an answer or is blocked. Only `done` says the brief is finished.

Roles that can be queued: **backend, frontend, tests, debugger** (when the team has that role). The read-only roles (architect, planner, explorer, reviewer, secrev) and the lead are refused. A team with renamed roles cannot use the queue yet.

## How to use it

On the host, as the lead (inside a herdr pane of the team; outside one the command does nothing):

```bash
herdr-queue add <role> <path-to-brief>   # relative to the project directory, or an absolute path without symlinks
herdr-queue list [--all]                 # open and sent entries; --all also the finished and dropped ones
herdr-queue drop <id>                    # take back an entry that was not sent yet
herdr-queue hold [role]                  # stop the feed for one role, or for all
herdr-queue release [role]               # start it again
herdr-queue done <task>                  # you acknowledge for a worker that forgot to
```

- **Use `hold` before you answer a worker's question or hand it something by hand**, so the queue does not feed it a new brief in between.
- A brief that was **already sent** cannot be taken back: `drop` only hides the row.
- Queue limits: 20 open entries for a worker, 200 for a session, a brief file of at most 256 KiB.
- The skill `herdr-queue` is installed with the command and tells lead and workers these rules. **Restart the running pi sessions** to load it.

## Set it up (once)

The queue is installed by the **Ideas** step of the [Setup wizard](Setup-wizard.md), or by `bash deploy/ideas/install.sh` (it calls `deploy/queue/install.sh` last). Both **copy** the files into your home directory (never symlinks into the working copy), refuse to replace a command, program folder or skill folder they did not create, and create the queue folder with mode 0700. The server picks the queue up when it starts.

## The queue page

Open a running session and tap **Queue** in the tab strip (next to **Ideas**), or go to `#/s/<session>/queue`. The page is read-only: it shows what the server would deliver, for each worker that has an entry or a hold.

- **Running:** the brief that was sent and has not been acknowledged ("sent 5 min ago, waiting for done"), with whether the worker's agent is running (running, not running, two panes) and its status (idle, working, done, ...).
- **Queued:** the next briefs in order ("added 2 min ago"), up to 20, then "and N more".
- **Finished:** how many are done, and the latest one.
- **Held:** a badge on a worker you held, and a note when all workers are held.
- **A warning when a worker was restarted** after a brief was sent to it ("This worker was restarted after this brief was sent; it may not have it."). It needs a team that was started or relaunched with the current team script, which records when pi was started in each pane; a pi you restarted by hand is not detected. If the worker's pane is gone, the page says the brief may be lost.

The page asks the server when it opens and every 5 seconds while it is visible, so it is the server's view at that moment, not a live stream. It does not change anything: to add, hold or acknowledge, use `herdr-queue`. It is not available for container sessions, and a session that is not running shows the usual "not running" view instead of the page.

## Good to know

- **Security.** The server types only the fixed `GO` text; the brief's content is never typed. Before every delivery it checks the brief again: a regular file (no symlink), owned by you, not writable by others, at most 256 KiB, in `<project>/.herdr-team/briefs`, and the team's `state.json` (read fresh each time) must name that worker and pane. The `herdr-queue` command trusts the pane id in `HERDR_PANE_ID`, which any process of your user can set: **the pane check is advisory, not a boundary**. A GO is only as trustworthy as whoever can write the briefs folder.
- **Never sent twice.** The server writes "sent" to the log **before** it types. If the typing cannot be confirmed, the entry stays "sent" and is **not** resent; look at the pane.
- **A worker that forgot `done`** stays blocked until you run `herdr-queue done <task>` (or drop the next entries).
- **After a server restart** an idle worker is fed about a minute after the first check that sees its pane (the idle clock starts then, even before an entry exists); the clock is kept in memory.
- **A line to the lead.** When something needs the lead, the server types ONE short line into the lead's pane, for example `[queue] backend: free, queue empty. Run herdr-queue list.` The four reasons: a worker is **free** (its last brief is acknowledged, nothing is queued, idle for 2 minutes), **stuck** (a delivered brief is not acknowledged and the worker has been idle for 10 minutes), **down** (it is not running, or runs twice, for 2 minutes while it has work) and **blocked** (the next brief cannot be delivered for 2 minutes, for example the file was moved). Every reason is announced once per episode, at most one line every 10 minutes per session, and several reasons are batched into one line. Nothing is typed while the lead is working, while input was typed into the lead's pane in the web interface and no turn has started since (a half-typed draft), when a dialog such as `/model` or `/settings` is open in the lead's pane, while the session is paused by a spend limit, in a container session, or in the same check that delivers a brief. After a server restart the lines for workers that are already free are not repeated. A line the server could not confirm is not typed again.
- **A brief that fails the checks** (deleted, moved, or the team changed) is skipped, and the audit log gets one `queue_skipped` line with a reason (`brief`, `team` or `text`); the worker waits.
- **The log** lives in `~/.local/share/herdr-webui/queue/<session>.jsonl` (mode 0600), is capped at 1 MiB for adds and 2 MiB in total and is never compacted. When `herdr-queue list` shows nothing open and it says the log is nearly full, delete that session's `.jsonl` file to start fresh. A project folder that was moved or deleted after an `add` makes `done` and `drop` of its entries impossible; deleting the log is the way out.
- **Audit log:** `queue_sent` (with `result` ok, unconfirmed or failed), `queue_unsent` and `queue_skipped`, each with the session, worker and task names only, and `queue_notice` (session, the reasons, and `result` ok, unconfirmed, failed or refused; never a task name or the text).
- **Not in this version:** an opt-out of the line to the lead, and changing the queue from the browser.

## See also

- [New sessions and teams](New-sessions-and-teams.md)
- [Ideas](Ideas.md)
- [Spend limits](Spend-limits.md)
- [Security model](Security-model.md)
