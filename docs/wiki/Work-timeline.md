# Activity: highlights, timeline and missions

> One page for what happened in your team: the newest results and what needs you, the whole journal by mission, and the chart of who worked when, with handoffs and alerts.

## What it is

The **Activity** page is global: it is not tied to one session (all sessions can be shown, one is the default). It has three views over the same records and pi session files:

- **Highlights** (`#/activity`): one entry per piece of work and day, newest first, with a briefing on top and every entry expanding into its events, files, actions and records.
- **Timeline** (`#/timeline`): the earlier work timeline as a chart of the day, with bars per agent, handoffs, alert markers, and a **Chart** / **List** switch.
- **By mission** (`#/activity?view=mission`): the same entries grouped by mission.

The view and every filter live in the address, so the browser's Back returns to the same list and a link opens the same view. The old **activity** screen of alerts is gone; the alert log still drives the markers on the Timeline view and is documented in [Notifications and activity](Notifications-and-activity.md).

Above the list sits a **briefing** (Highlights and Timeline): a fixed text over recorded facts, written by no model. Its caption says **Since your last visit** or **In the last 24 hours** next to the lead's (or the team's) name, per device. The headline is the newest completed result recorded since then (or "No new results", or "Nothing has been recorded yet"); below it come the result's summary and fixed sentences about results ready for your review, questions that wait, blocked assignments, completed objectives, assignments in progress and assignments queued. Links like **Review (1)**, **Answer (1)** or **Blocked (1)** go to the screen that holds them.

A folded **About this data** notice carries every diagnostic in one place: **Incomplete: some files or lines were skipped or a limit was reached.**, **Still reading the session files, try again in a moment.**, **Alert markers cover the last 500 alerts.**, the count of skipped long lines, today's recorded assignments ("at least", recorded assignments only), "Only the newest records are loaded: counts say \"at least\".", "Only 16 of N sessions are read.", "The timeline reaches back 31 days at most; Highlights goes back as far as the records.", the oldest record shown and how bars are calculated.

The data comes from two places: the session's work records (assignments, missions, reviews, decisions, hand-ins) and the session files that pi writes in `~/.pi/agent/sessions`. The page reads them on the server, read-only, and shows only recorded names, times, counts, costs and texts. No prompt, no answer text and no folder path leave the server.

![The Timeline view of the Activity page: the All work, Results, Handoffs and Decisions pills, the All agents select and More filters; the Today, 7 days and 30 days range chips, Chart and List, the zoom buttons and Now; the rows Milo (lead), Kit (backend), Ada (frontend) and Remy (reviewer) with work bars, delegated bars and one dashed cancelled bar; the legend; and the Period details card of the selected Remy bar (shop.reviewer, 10m, 2 replies · $0.08, Model: claude-sonnet-4-5, Close)](../screenshots/timeline-desktop.png)

## How to use it

**Open it**

1. In the sidebar tap **Activity** (it is not tied to one session). The command menu (Ctrl/Cmd+K) finds it too. **Highlights** opens at `#/activity`, the **Timeline** view at `#/timeline`. The segmented switch at the top swaps **Highlights**, **Timeline** and **By mission**.
2. Above the list the **briefing** shows and its links open the first session that has the waiting item. In **Highlights** the default range is 7 days, in the **Timeline** view it is Today. The range chips are shared with the **Spending by agent** block of the [Usage & budget](Usage-and-quota.md#usage-and-quota) page: picking 7 days here shows 7 days there too.
3. A **More filters** disclosure holds the rest; it opens already when a filter from the address is set. **Kind of update** pills are **All work**, **Results**, **Handoffs** and **Decisions**; the agent select next to them filters by one agent; inside **More filters** are the session, mission, event type, range and search.

**Highlights** (and **By mission**)

1. An entry is one item of work and one day (a piece of work that runs over two days gets an entry per day). Its headline is the strongest recorded event of the day: a review verdict, your review, a completed result, an owner's **Mark as done**, files handed in, a cancellation, a decision answered or asked, a start, an assignment or a mission event. The small line above names the person and the kind (**Work**, **Results**, **Handoffs**, **Decisions**), with the session when several sessions are shown.
2. The tag on the right is the state of the assignment (**Queued**, **Open**, **Delivered**, **Working**, **No result yet**, **Stopping**, **In review**, **Ready for your review**, **Changes requested**, **Done**, **Cancelled**), or **Asked** / **Answered** for a question without an assignment. Below the headline a second line shows the newest result, verdict note or decision text, and a **Then: …** line names the next recorded event of the same work, or **Builds on this: <title> (<who>)**.
 A **Mark as done** by the owner reads **You marked <title> as done** (the face is the role whose row was closed, never the lead), is counted with **Results**, and ends that role's bar in the Timeline.
3. Tap an entry to open it. You see one line per event with its time, face and sentence, then the **records** of the assignment: its title, who, priority and settings (for example "High priority · Immediately · Approval required" while queued; the start text is left out once work is handed in, and a group shows settings only when all its parts agree), **Builds on**, **Handoffs** and **Reviews**, your own verdicts ("You: Approved" or "You: Changes requested: <note> · version N"), and the actions **View report** (one button per deliverable; several files show their titles), **Follow handoff** (jumps to and opens the entry of the work that builds on it), **Review result** and **Message <worker>**. A **Records (n)** disclosure lists the recorded history one line per change (assigned, brief, delivered, progress, review, cancelled and the rest). While the record is still loading it says "Reading the assignment…"; if it cannot be read it says why with **Try again**.
4. The order is frozen while an entry is open: new entries wait and the section says **N new after closing**; closing the entry shows them.
5. Work that matches no recorded assignment appears as an entry per agent and day ("Kit worked 25 min without a recorded assignment") only when no filter is set and the loaded journal is whole.
6. The heading of a section is the day ("Today", "Yesterday", "Mon 22 Dec") and the mission title when the entries belong to one.
7. **By mission** groups the same entries under their mission, then under old mission labels, then under **Without a mission**; each mission group has **Open mission** when it is a real mission. **Older** loads the next page of entries.

![The Activity page for shop in Highlights view: the briefing Milo · Since your last visit, Pip completed Test desktop checkout, Desktop checkout tested. 1 result is ready for your review. 1 assignment is queued., and the link Review (1); the About this data line; the All work, Results, Handoffs and Decisions pills and the All agents select; and the entries below, beginning with a queued assignment given to Pip and Ada, Pip's result ready for your review, and completed results for Ada, Kit and Milo](../screenshots/activity-highlights.png)

**Filters (Highlights and By mission)**

- The pills **All work**, **Results**, **Handoffs** and **Decisions** filter the kind of event; **All agents** / one agent filters by person.
- **More filters** has **Session** (Current, All sessions, or one), **Mission**, **Event type** (Assigned, Started, Files handed in, Completed, Marked as done, Review verdict, Your review, Question for you, Your answer, Cancelled, Mission created, Mission completed), **Range** (**Today**, **7 days**, **30 days**, **Custom** with From and To) and **Search** (searches actor, recipient, title and text; at most 200 characters).
- **Clear filters** appears when something is active and resets everything.
- A search or filter that reaches the server only asks for what matches; the address holds it.

**Timeline**

This is the earlier work timeline, with the added record names and dependency lines.

1. The top row has the range chips **Today**, **7 days** and **30 days** (a custom range is set in **More filters** with From and To) and the **Chart** / **List** switch. In the chart, **+** and **-** zoom the time axis and **Now** jumps to the present. Scroll the chart sideways to move in time. A range opens zoomed to fit its data (from the earliest bar to the end of the work, at least 1 hour per screen, at most the whole range) and scrolled to the work's end. Later refreshes never change your zoom.
2. The selects in **More filters** pick a **Group** (the team, or another group of sessions), an **Event type** (**All events**, **Work**, **Handoffs**, **Needs you**, **Finished**) and, beside them, one agent. The event type and group filter both the chart and the list, before the list's cap of 200 events. The group select says "All" until you choose; on a phone it lists the groups directly. The agent select says "All agents" until you choose; with several agents sharing a role it names them.
3. **List** shows the same events as a list newest first: how long an agent worked, a handoff, an agent that needs you, one that finished. It lists at most 200 events and says so when it cut the rest.
4. Above the chart a line says how many agents have recorded work and the time zone ("3 agents with recorded work · Times in Europe/Berlin"). The legend lists the bar kinds and **selected**, **message** and **builds on**.

**Read a bar**

1. Tap a bar, or focus it with the keyboard and press Enter. The card shows the time span, how long it was, how many replies, the cost and the model, and the assignment name when the bar belongs to one ("One of several" when several were open, "No recorded assignment", "Not attributable" when the record does not say, or "Older than the records loaded here"). Below the card the work's entry opens when the journal knows it.
2. A **blue** bar is work the agent started itself. A **grey** bar is work that began with a message from another agent (it was **delegated**). A **dashed orange** bar ended with an aborted or failed reply (**cancelled**).
3. **Open pane** on the card opens the live pane of that agent, when exactly one live pane has that agent name in that session. Otherwise the card has no link. **Close** hides the card.

**Dependencies and handoffs**

1. A line connects the bar of the sender at the time of the send with the bar of the receiver at the time of the receive. Selecting a bar highlights the handoff lines that touch it. Only handoffs whose two ends are both in the range and both found in the scanned files are drawn.
2. A **builds on** line joins the work of an assignment that a later assignment depends on (`--depends-on`) to the later one.

**Alert markers**

A small diamond on the lead's row marks an alert: **needs you** (orange) or **finished** (green). A red line marks now. The markers cover the last 500 alerts; the notice says so. Markers need push alerts to be set up: without push there is no alert log.

**On a phone**

1. The chart shows **one team at a time**. Pick it under **More filters**. The chart scrolls sideways and the names stay on the left.
2. A screen reader gets each row as a list of its bars, so the chart is not the only way to read it.

![The Timeline view on a phone: the All work, Results, Handoffs and Decisions pills, the All agents select and More filters; the Today, 7 days and 30 days range chips, Chart and List, the zoom buttons and Now; the rows Milo (lead), Kit (backend), Ada (frontend) and Remy (reviewer) with work bars, delegated bars and one dashed cancelled bar; and the legend](../screenshots/timeline-phone.png)

## Good to know

**What counts as work**

- A bar is built from the time stamps of the entries in the session file. After a finished reply a pause of up to **3 minutes** stays in the same bar. While a tool or the model is running the gap may be up to **30 minutes**. A longer pause starts a new bar. This is an estimate: pi writes an entry when a reply ends, not when it starts. The **About this data** help says the same in one line.
- **Skipped lines.** When a line in a session file is too long to read, it is skipped and the notice says **N lines were too long to read and were skipped.** It counts lines, not files.
- **Today's recorded assignments.** When the session the navigation shows has a readable queue answer with assignments recorded today, the notice adds a line such as **shop, today: at least 3 assignments recorded, 1 of them a review.** It counts recorded assignments only, says **at least** because the server keeps only the newest finished ones, and never counts decisions (decisions are not recorded). The line makes no request of its own.
- A bar shorter than 2 seconds is drawn at a minimum width, and a selected bar is drawn at least 12 pixels wide, so that it can be seen. Its card still shows the real time.
- The cost is pi's own estimate, the same figure as in [Today by session](Usage-and-quota.md).

**Entries and names**

- The journal records who did what: who was assigned, who started, who handed files in, who completed, who marked work as done (the owner), who reviewed and with which verdict, who asked or answered a question, cancellations and mission events. A question you closed with **Already answered** reads "You closed a question" (with " about <task>" when it was asked for a task), never the fixed closing text; its closing text is not shown as a decision note. A shared assignment names all its receivers ("to Pip and Ada") and shows the face of the receiver; a handoff keeps the sender's face. Every name and text is shown as text, never as HTML.
- A team agent's pi session is named `<team>.<role>` (for example `shop.lead`). The page splits the name at the **last dot**: the team is the text before it, the role is the text after it. Agents of the same name and team share one row. In the chart a lane shows the agent's name and role (the role wraps when narrow); a chart of one team with nothing else has no team header row.
- A pi session without such a name shows as a row **pi**, under a header with the folder name and "(plain)". It is never mixed into a team of the same name.
- The names are plain labels in files of your own user. Anybody who can write your pi files can name a file like another agent. That is why a name is shown as text only and is checked against a fixed alphabet first.

**Limits and notes**

- The chart shows at most 60 rows, a limited number of bars and 800 handoffs. If a range is cut, it says **incomplete**. The oldest bars go first. On a machine with many teams over 30 days, pick one team in the select, or use a shorter range.
- The server reads the session files by itself from its start (at most 256 MiB per round) and then once a minute for what was appended, so the first click normally finds them read. Right after a restart on a large home folder the page can still say **still reading** for a short while and asks again by itself.
- Agents that run in a [container session](Container-sessions-daily-use.md) write their files inside the container. They are not shown, and neither are the runs of pi's sub-agents.
- The server reads at most 1000 files of the range (more makes the answer **incomplete**) and only the two directory levels `sessions/<folder>/*.jsonl`.
- **Highlights** goes back as far as the recorded work; the **Timeline** view reaches back 31 days at most. A custom range reaches back 31 days in the chart.
- The notice says when the records are cut; counts then say "at least". The server reads at most 16 sessions in one view ("Only 16 of N sessions are read.").
- Times live only in the session files and in the memory of the service for the timeline. The work records are kept in the session's work log (see [Backup and restore](Backup-and-restore.md)).

## Security

- The page is read-only and behind the login. The server asks for nothing but the view, range and filters (all checked against its own parser). For the timeline it opens a file only if it is a normal file of the server's own user inside the sessions folder, and it never follows a link out of it.
- The timeline answer carries only whitelisted fields: names that pass a fixed pattern, times, counts, a cost, a model name that passes a pattern and bounded splits of provider, model and dollars that pass fixed patterns and length limits. Never a path, a prompt or a line of the file. One answer is at most 1 MiB. The server answers at most 4 asks per second per connection, and one scan at a time.
- The work journal carries only the recorded fields of the work log (states, titles, verdicts, notes and the bounded names). The assignment details behind **Records** are loaded from the existing assignment answer, which shows nothing that is not in the work record.

## See also

- [Notifications and activity](Notifications-and-activity.md)
- [Missions](Missions.md)
- [Deliverables](Deliverables.md)
- [New assignment](New-assignment.md)
- [Usage and quota](Usage-and-quota.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#activity-and-the-work-timeline)
- [Security model](Security-model.md)
