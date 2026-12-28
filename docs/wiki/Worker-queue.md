# Worker queue

> Let the lead queue several briefs for a worker in advance, so the worker does not sit idle while the lead is busy or away.

## What it is

In a [team](New-sessions-and-teams.md) the **lead** hands each task to a **worker** as a *brief*, a file `.herdr-team/briefs/<name>.md`. A worker that finishes early then waits until the lead notices and sends the next one. With the **worker queue** the lead puts several briefs in a line for each worker (`herdr-queue add`). The web server types the next `GO <task>: ...` into the worker's pane by itself, as soon as the worker has **acknowledged** the previous brief and has been idle for a minute.

The lead works the queue with the `herdr-queue` command; the browser has a [queue screen](#the-queue-screen) in the [Team room](Team-room.md), and from the browser you can also create, edit, reassign, cancel, stop or mark assignments as done ([New assignment](New-assignment.md)), work with [Missions](Missions.md) and read and review [Deliverables](Deliverables.md). A queue entry is only a pointer to a brief file; what the worker reads is the brief.

The same command also carries four things the browser shows: [assignments](#assignments) (who works on what, with a title), [handed-in files](#handing-in-files) (the deliverables), [waits](#what-an-agent-waits-for) (who waits for whom) and [asks](#ask-the-owner) (a question of the lead to you, with answer buttons).

## How it works

1. The lead writes a brief and runs `herdr-queue add backend .herdr-team/briefs/<name>.md`. The task id is the file name without `.md`.
2. The server (every 5 seconds) checks, for each running session, the first open entry of each worker. It delivers it when **all** of these hold:
   - the worker is **free**: its pane still runs pi under the role's name, herdr says *idle* or *done* for at least **60 seconds**, and the last brief sent to it was **acknowledged**;
   - the worker's input box is **visibly empty**: the server reads pi's visible screen just before typing, and unsent text, an open dialog or menu, a scrolled screen or an unrecognized editor makes the brief wait without typing anything;
   - nothing is **on hold** for it (`herdr-queue hold`);
   - the session is **not paused** by a [spend limit](Spend-limits.md) (unknown counts as paused) and is not a [container session](Container-sessions.md);
   - the brief file still passes the checks below.
3. The text typed into the pane is fixed: `GO <task>: read <absolute brief path> and follow it. When it is DONE (not blocked), run herdr-queue done <task>, then send DONE <task> to <prefix>.lead with intercom send.`
4. The worker does the work, runs `herdr-queue done <task>` and sends its usual `DONE` message to the lead. The `done` frees the worker; the next entry is delivered about a minute later at the earliest.

**Why an acknowledgement and not "the worker is idle":** an idle pane also happens while a worker waits for an answer or is blocked. Only `done` says the brief is finished.

Roles that can be queued: the four built-in workers **backend, frontend, tests, debugger** (when the team has that role) and every added member with **write** access, named by its key rather than its display name. With a team record, a built-in worker marked former or read-only and any read-only or removed added member is refused; a leaving member gets no new brief (already queued briefs are still delivered). The lead and the read-only roles (architect, planner, explorer, reviewer, secrev) are refused. Renamed built-in roles are queued under their current key (the team record lists them); without a team record only the four built-in keys exist.

## How to use it

On the host, as the lead (inside a herdr pane of the team; outside one the command does nothing):

```bash
herdr-queue add <role> <path-to-brief>   # relative to the project directory, or an absolute path without symlinks
herdr-queue list [--all]                 # open and sent entries; --all also the finished and dropped ones
herdr-queue drop <id>                    # take back an entry that was not sent yet
herdr-queue hold [role]                  # stop the feed for one role, or for all
herdr-queue release [role]               # start it again
herdr-queue done <task>                  # you acknowledge for a worker that forgot to
herdr-queue assign <worker> <task> --title "<what>"   # record an assignment (see Assignments)
herdr-queue ask "<question>" [--option "<answer>"]... # ask the owner (see Ask the owner)
herdr-queue waiting-for <role> "<what>"               # declare a wait; resume ends it
```

Run `herdr-queue` with nothing after it for the full usage line. `list` also shows the assignment records.

- **Use `hold` before you answer a worker's question or hand it something by hand**, so the queue does not feed it a new brief in between.
- A brief that was **already sent** cannot be taken back: `drop` only hides the row.
- Queue limits: 20 open entries for a worker, 200 for a session, a brief file of at most 256 KiB.
- The skill `herdr-queue` is installed with the command and tells lead and workers these rules. **Restart the running pi sessions** to load it.

## Assignments

A queue entry only points to a brief file. To let the room say **what an agent is working on, who assigned it and when**, the lead records an *assignment*: a title (1 to 80 plain characters), an optional one-line summary, a kind (`task` or `review`), an optional brief name and optional dependencies on other tasks.

```bash
herdr-queue assign <worker> <task> --title "<what>" [--summary "..."] [--mission "<label>"] [--kind task|review] [--brief <name>.md] [--depends-on a,b]
herdr-queue add <role> <path-to-brief> --title "<what>" [--mission "<label>"]  # the same record for a queued brief
herdr-queue assign --for <role> <worker> <task> --title ...  # the lead records for a role that cannot run commands
herdr-queue done <task> --summary "<result>" [--report <name>.md] [--verdict approved|changes]
```

A **mission label** (`--mission`) is a free label of 1 to 60 plain characters that groups related assignments (for example "Checkout"). It is taken as it is written; the queue page groups by the exact text, so the same spelling is one group. It changes nothing else: the assignment keeps its title, kind and worker. A mission label is **not** a [Mission](Missions.md) record: Missions are created in the browser (or from an Idea) and carry an objective, success criteria, a state and linked assignments; a mission label only groups queue rows.

`assign` prints `BRIEF <task>: <title>` and `ok assigned <id> <worker>`; the lead sends the brief by intercom with that `BRIEF` line first. A message is linked to an assignment **only** when it is a confirmed message from the lead to that worker whose first line is exactly that `BRIEF <task>: <title>` line, never by time or similar text. `done` with a summary closes the record and is what counts as a delivered result; a message "DONE <task>" alone is shown as reported, not recorded. A **review** (`--kind review`) is closed with a verdict, `approved` or `changes`, which the room shows as "Review approved" or "Changes requested". A report is a plain file in `.herdr-team/reports/` (same checks as a brief). A role can record only as itself, the lead is never an assignee, and a role that cannot run commands, or has no `hand_in` tool (for example in a container team), is recorded by the lead (`--for`). Command-line records are kept in the same queue log, so its size limits apply; a record that is only an assignment is not a queue entry and never counts against the 20 open entries of a worker (a worker may hold at most 20 open assignments). An assignment created in the browser is kept in the session's work log (`work/<session>/log.jsonl`) and is also queued; both kinds show side by side.

**Read-only agents hand in with `hand_in`.** A read-only teammate (a built-in read-only role or an added member with read access) gets one more tool, `hand_in {task, summary, verdict?, report?}`, besides `read`, `grep`, `find`, `ls` and `intercom`; the team scripts' `--tools` allowlist for a read-only role includes `hand_in` after those existing tools. It runs the installed `herdr-queue done <task> --summary ... [--verdict ...] [--report ...]` for the agent's own task, so the CLI decides whose task it is and the role closes its own work. `verdict` is `approved` or `changes` for a review. The optional `report` is the report text, at most 256 KiB: the tool saves it as `.herdr-team/reports/<task>.md`, or `<task>-2.md` up to `<task>-9.md` when that name exists, passes the file name to the CLI, and removes its file again unless the CLI answers `ok <task> done`. It never overwrites a report and takes no path from the model. The role calls the tool once when the result is complete, then sends DONE to the lead as usual.

- **Running agents need a relaunch.** `hand_in` comes with the team member extension installed by `bash deploy/quota-guard/install.sh` and needs the team scripts' new `--tools` list. A read-only agent that is already running keeps its old list after `/reload`; relaunch it with the team script (or start the team again) to get `hand_in`.
- **Container teams do not get `hand_in`.** A container team loads only its own extensions, so the tool is not there and the lead closes read-only tasks with `herdr-queue done <task> --for <role>` as before.

A **parented** task (`--parent <task>` on `assign` or `add`, with `--title`) is a part of another open task of the lead; `done <task>` is refused while parts are open and says how many.

The [Team room](Team-room.md) shows the records: the **task line** of an agent's card and drawer (title, "Assigned by <lead>" and when, the result of the last task), the **Live collaboration** panel (a brief handed over, a review requested, a result delivered), and the **Team summary** (the last result). Without a record the card shows no task title.

The [queue screen](#the-queue-screen) groups the recorded assignments that carry a **mission label**: one closed block per label, with the count of the recorded assignments that are done ("2 recorded assignments done") and the rows of that group. There is no percent: the total of a mission is not known. Assignments of a [Mission](Missions.md) show the mission link on the row while the mission is active or needs attention.

For a long task with countable stages a worker can put a progress bar on its card: `herdr-queue progress <task> <done>/<total> "<stage, 1 to 60 plain characters>"`. It writes at most once per 30 seconds per assignment (the final `done == total` always passes) and the bar goes away with `done`. Report only counts that were really measured. It can also show failed counts and named stages (`--failed N`, `--stages "Build=ok,Unit tests=now,Report"`) and `--next`.

## Handing in files

An agent hands in the files the owner should read with `herdr-queue deliver`; they become one **version** of the assignment and appear in [Deliverables](Deliverables.md).

```bash
herdr-queue deliver <task> <file>... [--for <role>]
```

- One `deliver` call is one event or nothing: if any file is refused, nothing is recorded and it exits 1 (`file 2: <reason>`), 2 for a file or store problem, 3 when the store is full. Files with unchanged content write nothing (`ok <task> unchanged`).
- It works in an open assignment; with no open one it uses the last done assignment, as the next version. A stopped assignment is refused. It must run inside the project folder.
- A **report** recorded with `done --report <name>.md` is handed in by itself; if the report cannot be stored, `done` still closes the task and prints `report not stored: <why>` (fix the file and use `deliver`). When the report file appears later, the server copies it within an hour of `done` and marks it "Copied on <when>, may differ from what was reported". A second `done` does not hand in again.
- What can be handed in: regular files inside the project, at most **8 MiB** each and **20** with distinct names per hand-in. Files and folders starting with a dot are refused except `.herdr-team/reports/`, so copy screenshots and the like there first. Names that look like secrets or keys (`*.env`, `*.pem`, `*.key`, `id_*`, `auth.json`, `credentials*`, `secrets*`) are refused. A later file with the same name replaces the earlier one and the command prints `replaces the earlier "<name>"; rename the file if both are needed`. A hand-in that cannot fit in one queue-log line (4096 bytes) is refused, never split.

## Ask the owner

When the lead needs your decision or any input, it can ask you in the Team room instead of writing into its terminal:

```bash
herdr-queue ask "<question>" [--option "<answer 1>" --option "<answer 2>"] [--id <task>]
herdr-queue ask --clear [--id <task>]      # the lead withdraws it after it has acted on the answer
```

- **Who.** Only the lead of the team (exit 1 for any other pane). A worker that needs you tells the lead.
- **The question** is 1 to 200 plain characters; an answer option is 1 to 40 plain characters, up to 4, no duplicates, and may not start with `/` or `!`. Plain characters means no quotes, angle brackets, backticks, `$`, braces or line breaks.
- **Give each question its own `--id`.** Two questions without an id replace each other. An ask with the same `--id` as an open one replaces it.
- **In the room** the request card says **Needs your answer**, shows the question with "Re: <task>" when there is an `--id`, and one button per option, then **Answer in your own words** and **Already answered**. A tap on an option sends the lead `Answer to <task> (<id>): <option>` (or `Answer to <id>: <option>` when there is no `--id`); the reply field stays for a free answer. The drawer and the decision inbox offer the same two actions, and with two or more open questions also **Answer all together**.
- **Each answer closes only its own question.** The server reads the 8-character id out of the delivered text, after herdr confirmed the send, and closes exactly that question. A plain message without the `Answer to ...:` prefix closes nothing; the page toast adds how many questions are still open ("Sent to <lead>. 1 question is still open." / "Sent to <lead>. N questions are still open."), and in the agent drawer the sent line says "Message sent. N questions are still open." A text that does not arrive, is refused or is not confirmed closes nothing either.
- **Answer in your own words** puts that question's `Answer to ...:` line at the end of the lead's message field and focuses it (an existing line for the same question moves to the end); nothing is sent until you tap **Send**. **Already answered** closes the question without sending anything to the lead. **Answer all together** puts one prefix line per open question into the lead's draft; a line you leave empty closes nothing.
- **How long it stays.** A question stays until a confirmed answer names its id, until the lead clears it or replaces it with the same `--id`, when you tap **Already answered**, or for **72 hours**. Neither the lead working on nor a server restart hides it. The room and the queue answer show at most 8 asks at a time, newest first; the queue log keeps the newest 32, so older unanswered questions survive newer ones.
- **Work pages use the recorded lead too.** On a mission page or a queue or drawer row, an answer (an option or **Answer in your own words**) is sent only to the pane the server records as the lead and that the live session still shows as lead. If there is none, nothing is sent and the page says **<lead> is not running in this session.**
- **If the lead asks in the terminal** or does not clear the question, you can still tap **Already answered**. A typed message without the prefix is not an answer: the lead runs `herdr-queue ask --clear [--id <task>]` when it has acted on a plain or terminal answer.
- **After an update** questions of the last 72 hours that were answered in plain words but never cleared can appear again once: tap **Already answered** to close them. Reload browser tabs that were open during the update; an older tab still sends `Answer to <task>: ...` without the id, so the server keeps the question open (and with more than four open questions an old tab refuses the answer).
- The number of open asks is on **Team** in the phone bottom bar, on the session in the sidebar and in the browser tab title.
- **Push alert (optional).** A session can alert your phone when the lead asks a question; it is off by default (see [Notifications and activity](Notifications-and-activity.md)).

## Set it up (once)

The queue is installed by the **Ideas** step of the [Setup wizard](Setup-wizard.md), or by `bash deploy/ideas/install.sh` (it calls `deploy/queue/install.sh` last). Both **copy** the files into your home directory (never symlinks into the working copy), refuse to replace a command, program folder or skill folder they did not create, and create the queue folder with mode 0700. The server picks the queue up when it starts.

**After an update** run `bash deploy/ideas/install.sh` first (it installs the new `herdr-queue` CLI), then `scripts/deploy-team-setup.sh` if you use teams, then restart the service. The new server rotates the queue log; an older installed CLI can lose a line while it rotates, so install the new one before the live log reaches 384 KiB.

## What an agent waits for

An agent that cannot continue until another role has finished something can say so. The [Team room](Team-room.md) then shows the chip **Waiting for <name>** on its card and the text in its drawer. It is only information for you: nothing is blocked or sent because of it.

```bash
herdr-queue waiting-for <role> "<what>"               # a worker, for itself: <role> is the one it waits for (another role, or lead)
herdr-queue waiting-for --for <role> <on> "<what>"    # the lead, for any role of the team (also one that cannot run a shell)
herdr-queue resume                                    # a worker: I continue
herdr-queue resume --for <role>                       # the lead, for a role
```

- **Who may declare.** A worker only for itself; the lead for any role of its team with `--for`. The waited-for role (`<on>`) must be a role of the team or `lead`, and not the role itself. Any other pane is refused (exit 1). It works for a worker that never got a queue entry, for example one that is briefed by message.
- **The text** is 1 to 80 characters from letters, digits, spaces and `. , : ; ' ( ) / + _ -`. Anything else is refused.
- **When a wait ends.** At `resume`, when the next brief is sent to that role, when `herdr-queue done` is run for it, when the agent starts working again after it declared (the room hides a wait while the agent works), and after **6 hours** at the latest. An agent that is woken and still waits declares again.
- **Declaring the same thing again** within a minute changes nothing. A new declaration replaces the old one; there is one wait per role.
- `herdr-queue list` shows the waits as quoted data, and the skill `herdr-queue` tells agents and the lead this rule. Roles that cannot run a shell (architect, planner, explorer, reviewer, secrev) are declared for by the lead.
- It is not written to the audit log (it is data, not an action), like `hold`.

## The queue screen

Open a running session and tap **Worker queue** in the sidebar (on a phone: **More**, then **Worker queue**), or go to `#/s/<session>/room/queue`. An old bookmark `#/s/<session>/queue` redirects there. The screen shows what the server would deliver, for each worker that has an entry or a hold, and in the Work view the recorded assignments as rows. Queue entries, holds and releases are still changed with `herdr-queue`; the assignment rows carry the actions of [New assignment](New-assignment.md) (edit, reassign, cancel, stop, close without a result, mark as done, assign again, review result).

![The Worker queue page of the session shop: the Work and Reports 0 tabs; the group Waiting 4 with three queued briefs for Pip and Kit that show Waiting: the agent is offline and the docs wait row for Kit: "the discount endpoint"; the group Assigned, agent not working 2 with rows for Ada and Kit marked No result yet; Recently completed 2 with the approved review Review the pricing rules and Pip's finished Cover the new pricing rules; and the closed Automatic queue, by worker block below](../screenshots/room-queue.png)

The screen has one card per worker, with its face and name.

- **Running:** the brief that was sent and has not been acknowledged ("sent 5 min ago, waiting for done"), with whether the worker's agent is running (running, not running, two panes) and its status (idle, working, done, ...).
- **Queued:** the next briefs in order ("added 2 min ago"), up to 20, then "and N more".
- **Finished:** how many are done, and the latest one.
- **Held:** a badge on a worker you held, and a note when all workers are held.
- **A warning when a worker was restarted** after a brief was sent to it ("This worker was restarted after this brief was sent; it may not have it."). It needs a team that was started or relaunched with the current team script, which records when pi was started in each pane; a pi you restarted by hand is not detected. If the worker's pane is gone, the screen says the brief may be lost.

The room's cards carry the declared waits (at most 16 per session).

The queue view asks the server when it opens and every 5 seconds while it is visible, so it is the server's view at that moment, not a live stream; the assignment rows follow the live work records. It is not available for container sessions, and a session that is not running shows the usual "not running" view instead of the screen.

**Work and Reports**

Above the work groups sit two buttons: **Work** and **Reports N** (N is the number of finished tasks with a recorded report).

- **Work** is the default: the recorded assignments in the groups **Running**, **Waiting**, **Assigned, agent not working**, **Recently completed** and **Working without a recorded assignment**, plus the **Mission** blocks of the assignments that carry a mission label (closed by default; their rows are in the groups as well). Once the work records answer, the rows are the same recorded assignments as on a [Missions](Missions.md) page and in the agent drawer: tapping a row opens its brief, history and actions, and a mission link appears while its mission is active or needs attention. A short note is shown when some older records could not be read. The **Automatic queue, by worker** block below holds the old view, one card per worker.
- **Reports** lists the finished assignments with a recorded report, newest first: the title, the agent, the verdict of a review and when it finished, and the **name** of the report file. It shows names only, no link; the content of a handed-in (or late copied) report is in [Deliverables](Deliverables.md). When the newest finished tasks are capped, the page says so ("Among the newest 20 finished tasks"). With no report recorded it says "No finished task has a recorded report."
- The reports are shown only while the queue answer can be read.

## Good to know

- **Security.** The server types only the fixed `GO` text; the brief's content is never typed. Before every delivery it checks the brief again: a regular file (no symlink), owned by you, not writable by others, at most 256 KiB, in `<project>/.herdr-team/briefs`, and the team's `state.json` (read fresh each time) must name that worker and pane. The `herdr-queue` command trusts the pane id in `HERDR_PANE_ID`, which any process of your user can set: **the pane check is advisory, not a boundary**. A GO is only as trustworthy as whoever can write the briefs folder.
- **Never sent twice.** The server writes "sent" to the log **before** it types. If the typing cannot be confirmed, the entry stays "sent" and is **not** resent; look at the pane.
- **A worker that forgot `done`** stays blocked until you run `herdr-queue done <task>` (or drop the next entries).
- **After a server restart** an idle worker is fed about a minute after the first check that sees its pane (the idle clock starts then, even before an entry exists); the clock is kept in memory.
- **A line to the lead.** When something needs the lead, the server types ONE short line into the lead's pane, for example `[queue] backend: free, queue empty. Run herdr-queue list.` The reasons: a worker is **free** (its last brief is acknowledged, no open queue entry, idle for 2 minutes), **stuck** (a delivered brief is not acknowledged and the worker has been idle for 10 minutes), **down** (it is not running, or runs twice, for 2 minutes while it has work), **blocked** (the next brief cannot be delivered for 2 minutes, for example the file was moved or the worker's input box holds unsent text) and the **reminder** about open work below. Every reason except the reminder is announced once per episode, at most one line every 10 minutes per session, and several reasons and roles are batched into one line. Nothing is typed while the lead is working (it must be idle for at least 2 minutes), while its pi input box is not visibly empty (unsent text or an open dialog, whether typed in the terminal or the web interface), while the session is paused by a spend limit, in a container session, or in the same check that delivers a brief. After a server restart the lines for workers that are already free are not repeated. A line the server could not confirm is not typed again.
- **The reminder about open work.** A role gets a reminder when it has settled (`idle` or `done` in exactly one matching pane), has been idle for at least **10 minutes**, and its newest open work is at least **10 minutes** old. Open work is every open sent assignment (or assignment recorded without a queue entry) of that role in the team folder and every sent brief without an assignment record; queued entries not yet sent, closed or dropped work, another project's work and the lead's own tasks do not count. A task whose dependency is still open and a role whose declared wait is younger than 30 minutes are skipped. The item reads `role: N open (a, b, +N-2), idle M min` (the first two task names only); when a reminder is in the line, the line ends with `. Close finished work with herdr-queue done <task> --for <role>.` instead of `. Run herdr-queue list.`. The first reminder goes as soon as the thresholds are met; it repeats **30, 60, 120 and 240 minutes** after the previous reminder, then stops until the newest open task of that role changes. A line is at most 400 characters; when the roles do not all fit, only the roles that fit are named and the rest get their turn later. A first reminder for a role goes before due repeats.
- **Unsent text or an open dialog.** A queued brief is typed only into a visibly empty pi input box. If the box holds unsent text, a dialog or menu is open, or the editor cannot be recognized (scrolled or unreadable), nothing is typed and the entry stays open; the server checks again every 5 seconds. When the worker is otherwise ready, its queue card and the queue screen show "Waiting: unsent text or an open dialog in this agent's terminal." or "Waiting: this agent's input box is not visible (scrolled, or something is open)." If it stays ready but waiting for 2 minutes, the lead gets the **blocked** line, subject to the same empty-box check. Nothing is lost.
- **A brief that fails the checks** (deleted, moved, or the team changed) is skipped, and the audit log gets one `queue_skipped` line with a reason (`brief`, `team` or `text`); the worker waits.
- **The log and its rotation.** The queue log lives in `~/.local/share/herdr-webui/queue/<session>.jsonl` (mode 0600) and is capped at 1 MiB for adds and 2 MiB in total. When it has grown past **384 KiB** and rotating would make it at least **48 KiB** smaller, the server's queue tick moves the closed work into an archive next to it (`queue/archive/<session>/000001.jsonl`, `000002.jsonl`, ...) and writes a smaller live log. The live log keeps all open work, the newest **20** finished assignments, the newest add and assignment (the project folder is read from them), and the holds, waits and asks. If rotating would gain less, or fails, it waits until the log has grown another 48 KiB; a failed attempt writes one audit line with fixed words only and nothing is lost. The service reads both the archive and the live log, so the queue screen, missions, deliverables and history stay as they are and `work.head` does not change on a rotation.
- **The CLI reads only the live log.** `herdr-queue list --all` does not read the archive, and `done`, `drop`, `deliver` or `assign` for a task that has moved into the archive answer `not found`. The browser pages still show that work; if a worker needs to finish an old open task it is never archived (open work stays live).
- **The work log** is separate: `~/.local/share/herdr-webui/work/<session>/log.jsonl` (mode 0600), capped at 16 MiB and not compacted or split yet.
- **Delete the log only when you have to.** A project folder that was moved or deleted after an `add` makes `done` and `drop` of its entries impossible; deleting the live log is the way out. Do not delete it while agents are working: the work records and the history are read from it.
- **Audit log:** `queue_sent` (with `result` ok, unconfirmed or failed), `queue_unsent` (a prompt refused because the box was not visibly empty; the entry stays open), `queue_skipped`, each with the session, worker and task names only, `queue_notice` (session, the reasons, and `result` ok, unconfirmed, failed or refused; never a task name or the text) and `queue_rotate` on a failed rotation (`session`, `result: "failed"`, and a fixed reason: read, self_check, write, late or throw; never text, path or task).
- **When the empty-box check can be wrong.** The screen is read just before typing; keys typed in the worker's terminal in the same half second can still merge with the brief. An overlay without an `esc` hint can read as empty, so a brief can still be typed into it. A complete dialog box quoted in a worker's answer can look like an open dialog and hold the queue until it scrolls away.
- **Not in this version:** hold and release, adding a brief file, and an opt-out of the line to the lead. The browser can create, edit, reassign, cancel, stop, close and mark assignments as done ([New assignment](New-assignment.md)); work the lead queued with the command line cannot be reassigned there.

## See also

- [New assignment](New-assignment.md)
- [Missions](Missions.md)
- [Deliverables](Deliverables.md)
- [Managing your team](Managing-your-team.md)
- [New sessions and teams](New-sessions-and-teams.md)
- [Ideas](Ideas.md)
- [Team room](Team-room.md)
- [Spend limits](Spend-limits.md)
- [Security model](Security-model.md)
