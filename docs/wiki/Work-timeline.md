# Activity: the work timeline

> See on one page who of your agents worked when, how work moved from one agent to the next, and when the lead needed you.

## What it is

The **Activity** page is a chart of the day. Each row is one agent, grouped by team. A bar is a stretch of time in which that agent worked. A thin line from one bar to another is a **handoff**: one agent sent a message and the other received it. A small diamond on the lead's row marks an alert: **needs you** (orange) or **finished** (green). A red line marks now.

![The Activity page of a demo shop: Today and Timeline pressed, the group, event and agent filters, the team shop has the rows Milo (lead), Kit (backend), Ada (frontend) and Remy (reviewer) with blue work bars, grey delegated bars and one dashed cancelled bar, a plain pi row of another folder sits below, and a card for the lead's selected bar shows its time, replies, cost and model with Open pane and Close links](../screenshots/timeline-desktop.png)

The data comes from the session files that pi writes in `~/.pi/agent/sessions`. The page reads them on the server, read-only, and shows only times, counts, costs and the agent names. No prompt, no answer text and no folder path leave the server.

## How to use it

**Open it**

1. In the sidebar tap **Activity** (it is not tied to one session: it shows all of them). The command menu (Ctrl/Cmd+K) finds it too. The route is `#/timeline`. The old `#/activity` link opens the same page.
2. Pick **Today**, **7 days** or **30 days**. Today starts at the server's midnight. The time ticks on the axis use your browser's clock. The range is shared with the **Spending by agent** block of the [Usage & budget](Usage-and-quota.md#usage-and-quota) page: picking 7 days here shows 7 days there too.
3. **Timeline** and **List** switch between the chart and the same events as a list. In the chart, **+** and **-** zoom the time axis and **Now** jumps to the present. Scroll the chart sideways to move in time. A range opens zoomed to fit its data (from the earliest bar until now, at least 3 hours per screen, at most the whole range) and scrolled to now. Later refreshes never change your zoom.
4. Three selects filter the page: the first picks a **group** (the team, or another group of sessions), the **Event type** select picks **All events**, **Work**, **Handoffs**, **Needs you** or **Finished**, and the last picks **one agent** (it appears when the group holds more than one). The event type filters both the chart and the list, before the list's cap of 200 events. The group select says "All" until you choose; on a phone it lists the groups directly. The agent select says "All agents" until you choose.
5. Above the chart a line says how many agents have recorded work and in which time zone the times are ("3 agents with recorded work · Times in Europe/Berlin"). The **How activity is calculated** text next to it opens a popover that explains the times and the bars.

**Read a bar**

1. Tap a bar, or focus it with the keyboard and press Enter. A card shows the time span, how long it was, how many replies, the cost and the model.
2. A **blue** bar is work the agent started itself. A **grey** bar is work that began with a message from another agent (it was **delegated**). A **dashed orange** bar ended with an aborted or failed reply (**cancelled**).
3. **Open pane** on the card opens the live pane of that agent, when exactly one live pane has that agent name in that session. Otherwise the card has no link.

**Follow a handoff**

1. A line connects the bar of the sender at the time of the send with the bar of the receiver at the time of the receive. Selecting a bar highlights the handoff lines that touch it.
2. Only handoffs whose two ends are both in the range and both found in the scanned files are drawn.

**On a phone**

1. The page shows **one team at a time**. Pick it in the select at the top. The chart scrolls sideways and the names stay on the left.
2. A screen reader gets each row as a list of its bars, so the chart is not the only way to read it.

![The Activity page on a phone: the select shows the team shop, four rows with their bars and one alert marker on the lead's row](../screenshots/timeline-phone.png)

## Good to know

**What counts as work**

- A bar is built from the time stamps of the entries in the session file. After a finished reply a pause of up to **3 minutes** stays in the same bar. While a tool or the model is running the gap may be up to **30 minutes**. A longer pause starts a new bar. This is an estimate: pi writes an entry when a reply ends, not when it starts. The popover **How activity is calculated** says the same in one line.
- The **List** view shows the same work as a list of events, newest first: how long an agent worked, a handoff to another agent, an agent that needs you and one that finished. It lists at most 200 events and says so when it cut the rest; the event type filter applies before that cap.
- **Skipped lines.** When a line in a session file is too long to read, it is skipped and the page says **N lines were too long to read and were skipped.** It counts lines, not files.
- **Today's recorded assignments.** When the session the navigation shows has a readable queue answer with assignments recorded today, the page adds a line such as **shop, today: at least 3 assignments recorded, 1 of them a review.** It counts recorded assignments only, says **at least** because the server keeps only the newest finished ones, and never counts decisions (decisions are not recorded). The line makes no request of its own.
- A bar shorter than 2 seconds is drawn at a minimum width, so that it can be seen. Its card still shows the real time.
- The cost is pi's own estimate, the same figure as in [Today by session](Usage-and-quota.md).

**Rows and names**

- A team agent's pi session is named `<team>.<role>` (for example `shop.lead`). The page splits the name at the **last dot**: the team is the text before it, the role is the text after it. Agents of the same name and team share one row.
- A pi session without such a name shows as a row **pi**, under a header with the folder name and "(plain)". It is never mixed into a team of the same name.
- The names are plain labels in files of your own user. Anybody who can write your pi files can name a file like another agent. That is why a name is shown as text only and is checked against a fixed alphabet first.

**Alert markers**

- A marker comes from the alert log (see [Notifications and activity](Notifications-and-activity.md)). It sits on the **lead** row of the team whose name equals the herdr session. A team with no lead row gets no marker.
- The markers cover the **last 500 alerts** only. The page says so. Markers need push alerts to be set up: without push there is no alert log.

**Limits and notes**

- The page shows at most 60 rows, a limited number of bars and 800 handoffs. If a range is cut, it says **incomplete**. The oldest bars go first. On a machine with many teams over 30 days, pick one team in the select, or use a shorter range.
- The server reads the session files by itself from its start (at most 64 MiB per round) and then once a minute for what was appended, so the first click normally finds them read. Right after a restart on a large home folder the page can still say **still reading** for a short while and asks again by itself.
- Agents that run in a [container session](Container-sessions-daily-use.md) write their files inside the container. They are not shown, and neither are the runs of pi's sub-agents.
- The server reads at most 300 files of the range (more makes the answer **incomplete**) and only the two directory levels `sessions/<folder>/*.jsonl`.
- Times live only in the session files and in the memory of the service. Nothing new is stored on disk.

## Security

- The page is read-only and behind the login. The server asks for nothing but the range. It opens a file only if it is a normal file of the server's own user inside the sessions folder, and it never follows a link out of it.
- The answer contains only whitelisted fields: names that pass a fixed pattern, times, counts, a cost, a model name that passes a pattern and bounded splits of provider, model and dollars that pass fixed patterns and length limits. Never a path, a prompt or a line of the file.
- One answer is at most 1 MiB. The server answers at most 4 asks per second per connection, and one scan at a time.

## See also

- [Notifications and activity](Notifications-and-activity.md)
- [Usage and quota](Usage-and-quota.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#work-timeline)
- [Security model](Security-model.md)
