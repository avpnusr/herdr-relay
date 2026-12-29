# Home page

> What opens when you sign in: every session of the host, what needs you, and the health and spend of the machine, with one tap into a session.

## What it is

The **Home** page is the starting page of Herdr Relay at `#/` (the app's address without another route). It answers three questions at a glance: which sessions exist and are running, where you are needed, and whether the machine can take more work. It is a global page, not one of a session's pages: opening a session shows its [Team room](Team-room.md).

Home only reads. Opening it does not start a session, open a terminal stream or call a model. It uses the session list the app already reads and asks the server for the current questions and results; the health and spend boxes use the same read loops as [Diagnostics](Diagnostics.md) and [Usage and quota](Usage-and-quota.md).

## What opens when

- **Ordinary visits to the app root** (`#/`, no hash, or `#/` after sign-in) open Home, on a desktop and in the installed phone app, also after an upgrade. Even with a single session, Home does not jump into it.
- **Explicit destinations stay explicit.** A session link (`#/s/<session>` or `#/s/<session>/room`), a saved terminal link, a push notification and a reload land on their own page. A session link opens its Team room; a push tap opens the reply field, the decision inbox, the waiting result or the usage page as described in [Notifications and activity](Notifications-and-activity.md). Signing in keeps the address you came for.
- **Setup.** An unfinished first-run draft opens the [setup wizard](Setup-wizard.md) by itself once, right after the login with the setup code, when you enter at Home. Later visits to Home stay on Home and show **Setup is not finished. Finish setup** at the top. A finished install stays on Home. On an empty Home, **Set up providers** links to the wizard; **Run setup again** in Diagnostics opens a rerun, which never opens by itself.
- **Broken or old addresses** (for example `#/attention` or an unknown hash) open Home.
- **Ways back to Home:** the sidebar has **Home** above the sessions list, the phone bottom bar has **Home** first, and the command menu (**Ctrl/Cmd+K**) has **Home** first under **Pages**. [First login and the phone app](First-login-and-phone.md) describes the phone screens.

## What is on Home

At the top are the title **Home** and the **New session** button, which opens the New session dialog ([New sessions and teams](New-sessions-and-teams.md)). Below are the filters and the session list, with the health and spend boxes beside them when the page is wide enough.

![Home on a desktop: the sidebar with Home, the sessions shop and docs and the team of shop; the chips All 2, Running 2, Working 2 and Needs you 3; the Needs you list with the blocked agent tests of shop, one question of the lead of shop and one result of docs to review; the two session rows with their state, agent summary, waiting badge and Terminals link; beside them the Health box saying Ready with memory, disk, load and connection, and the Spend and limits box](../screenshots/home-desktop.png)

Before the list has arrived the page already shows its frame, the disabled chips with `…` and **Loading sessions…**. With no sessions on the host it says **No herdr sessions on this host.** and offers **Set up providers**. A new session that is being started and is not in the list yet appears as a pending row with its current step.

### Counts and filters

The four chips filter the list:

- **All** shows every listed session.
- **Running** shows the sessions that are running.
- **Working** shows the running sessions with at least one working agent; its number counts working agents across all running sessions.
- **Needs you** shows the sessions with something in the Needs you list. Its number counts what waits there: each blocked agent, one for a session's questions and one for its results. Two questions of one session are one entry there, while the session row says **2 waiting**.

The chip numbers are always totals over all sessions, even while a filter or search is applied. **Search sessions** matches the session name and its project folder name. **Reset** appears once a filter or search is active and clears both, back to **All**. When nothing matches, the list says **No session matches.** A polite announcement tells screen readers how many sessions are shown.

Search, filter, **Show all** and the scroll position are kept in memory while the app stays open: coming back from a session restores them, including the scroll position. A reload or a logout starts with **All**, an empty search and the top of the list.

### Needs you

The **Needs you** section lists what you can act on, in this order: blocked agents first, then questions of the lead, then results to review. Inside one kind the longest waiting entry comes first; an entry without a known age comes last. A blocked lead that also has a question is one entry for the question, marked **also waits in the terminal**, not two.

Each entry names the session, what waits (**Blocked, waiting in the terminal**, **1 question**, **2 results to review**) and the age when the server recorded one. A blocked agent adds its agent name; a question or result adds the lead's name and face when known. A blocked agent links to its pane (its terminal), or to the session until the pane tree is known. A question opens the room's decision inbox; a result opens the waiting deliverable when the server names exactly one, otherwise the decision inbox. An entry of a stopped session has no link and says **Start it to answer.**; an entry of a session this app cannot read has no link and says **This app cannot read the session.**

A desktop shows five entries and a phone three, with **Show all N** when more wait. With sessions listed, the section is hidden only when every session was read, nothing waits and the connection is up. Otherwise it stays visible with whatever is known; a lost connection is marked above it.

### All sessions

Every session is listed by default: running, disconnected, incompatible and stopped. The list follows your saved session order; without one the automatic order puts the most blocked sessions first, then running, disconnected, incompatible and stopped sessions, by name. [Sessions and the pane grid](Sessions-and-the-pane-grid.md) describes changing the order.

A row shows the session icon, its name and state (**running**, **stopped**, **disconnected** or **incompatible**). A running session shows its agent summary (**2 working · 1 blocked**, **no agent working** or **no agents**). A row also shows an **N waiting** badge when something waits, current work as **member: title** on a running session when the server recorded it, and the project folder name and newest agent activity with its age (for example **backend finished · 3 min**) when known. Home shows only recorded names, states, counts, ages, folder names and assignment titles, never terminal text, question text or prompt content.

- **One tap into a session.** The body of a running session's row is a normal link to its Team room, with a separate **Terminals** shortcut. A disconnected session also has its room and **Terminals** links. Both are ordinary links, so the browser's link action opens them in a new tab on a desktop.
- **Stopped sessions** have no room link and no row tap action. They have an explicit **Start** button, which is disabled while the connection is down. While the session starts the row shows the current step (**starting server…**, **opening workspace…**, **starting pi…**, **starting the team…** or **adding specialists…**) and no second **Start**. If a start fails, the reason shows in a banner above the page and **Start** is available again. A stopped session with a waiting request says **Start it to answer.** on that entry. Home has no Stop or Delete action; a row tap never starts, stops or deletes a session.
- **Disconnected sessions** lost the connection to their herdr server and the app keeps retrying. The row stays with its room and **Terminals** links, the note **Connection to this session was lost; the app keeps retrying.** and a **Diagnostics** button. It is not treated as clear (see below).
- **Incompatible sessions** run a herdr version this app cannot read. The row has no room or **Terminals** link and no **Start** button. It carries the note that this app cannot read the session, with the recorded herdr version when known and the advice to update herdr or restart the session with a supported version, and a **Diagnostics** button. It is not treated as clear.

The session list is rendered without waiting for optional data: the header, chips and loading state come first, then the rows as the list and their trees arrive.

## Health and spend

### Health

The **Health** box reuses the [Diagnostics](Diagnostics.md) verdict: **Ready**, **Busy**, **Not ready** or **Unknown**, followed by its reasons and a short next step for each reason when one is known. It is advice only and never blocks a control. Below the verdict it shows:

- **Memory:** free of total, or **Not available**.
- **Disk:** one row per filesystem (for example **Disk home**), free of total with used space and percent used, or **Not available**.
- **Load:** the 5-minute load average per core and the core count, or **Not available**.
- **Connection:** **Connected** or **Lost**.
- **Updated** with the age of the reading; tap or click it (or hover on a desktop) for the exact time. With no reading yet it says **No reading yet**. If the server does not answer the diagnostics question it says **No answer: the server is probably older than this app.**
- A **Diagnostics** button opens the full Diagnostics panel.

A reading older than 45 seconds turns the verdict **Unknown** (**Reading is old**); a lost connection also makes it **Unknown** (**No connection**). The box asks again every 15 seconds while the page is visible, pauses while the page is hidden, and after **No answer** stops asking until the connection comes back or you press **Refresh** in Diagnostics. When the four version ids do not agree, the same version note as Diagnostics appears under the numbers (restart needed, rebuild and restart, reload this app, or version could not be read); when they agree, no line is added.

### Spend and limits

The **Spend and limits** box shows:

- **Spend today (estimated, Pi sessions):** today's estimated spend from pi session files. It reads **Nothing recorded today** when there is a reading with no records; a partial reading adds **· incomplete**; a partial reading with no known total, or no reading yet, says **Not available**. A reply without a usable price is counted as **N replies: price unknown** and never as zero: with no priced reply the value is just **1 reply: price unknown** or **3 replies: price unknown**, and with a priced total the count follows it after **·**.
- **Budgets:** the sessions whose monthly spend limit warns (80 % used) or is paused (**PAUSED**), for example **shop: 80 % used; docs: PAUSED**, with **· incomplete** when the scan was partial. With limits set and none warning it says **No budget warnings**; with no limits set it says **No limits set**; without an answer yet it says **Not available**. This month's unpriced replies are added as **· N replies: price unknown**, and a session row with no priced spend says **No cost recorded** instead of **$0.00**. See [Spend limits](Spend-limits.md).
- **Provider limits:** the usable current readings of the configured providers, for example **Claude 42 % used; Ollama 18 % used**, or **Not available** when there is none.
- Links to **Usage & budget** and **Activity**.

A missing reading is never shown as `$0.00`, and an unpriced reply never counts as zero spend: Home shows the count as **N replies: price unknown** or **1 reply: price unknown** instead of an amount.

On a wide screen (at least 52rem of page width) Health and Spend and limits sit in a side column to the right of the list. On narrower screens they stack, Health above the list and Spend and limits below it. On a phone both boxes are folded, with the verdict still visible in the Health summary.

## When something cannot be checked

Questions and results are not part of the session tree. The page asks the server for them when Home opens, and the server then pushes changes to this browser until the connection closes; Home shows the latest answer it received. They cannot be checked when:

- the server is older than this app and does not understand the question, or does not answer within 5 seconds; then the section says **Questions and results cannot be checked on this server.**;
- the answer is still on its way (**Checking questions and results…** while the answer has not arrived; a blocked agent can already be listed from its session tree);
- a session could not be read: a disconnected or incompatible session, a container session, a session whose work records the server reports as unreadable, or a session missing from the answer. Each counts once in **Could not check N sessions. This is not an all-clear.** Only answers the server reported as readable are counted; a container, unreadable or missing session adds no questions or results. The **Needs you** chip does not claim to know the full number.

The **Needs you** chip gives a plain number only when every session was read. Otherwise it shows **N+** when known entries or blocked agents already wait, **?** when nothing known waits but the total is unknown, or **…** while the answer is still being asked for. The section stays visible while anything is unchecked or the connection is down, so an unknown total never looks like an all-clear. Its lines say what is known and what could not be checked.

When every session was read and nothing is blocked or waiting, the section is hidden and its line is not needed. The session list, health and spend boxes stay usable when the question and result check is unavailable.

## On a phone

At 719 px and narrower, the sidebar is a drawer and Home has a bottom bar with **Home** and **More**. **More** opens a sheet with the sidebar destinations: **Sessions**, the session pages that apply (Missions, Worker queue, Deliverables), **Activity**, **Usage**, **Settings**, **Diagnostics**, **Terminals**, **My team** when it applies, and **Account**. On Home the bottom bar has no Team, Chat or Ideas entries.

![Home on a phone: the folded Health box saying Ready, the four chips in two columns, the Needs you list with its three entries, the session search and the start of the shop row with its Terminals link, and the bottom bar with Home and More](../screenshots/phone-home.png)

The chips sit in two columns. The page keeps its tap targets at least 44 px high, health and spend fold into closed boxes (the verdict stays visible in the Health header), and the Needs you list shows three entries before **Show all**. A 360 px wide phone shows no sideways scrolling. Opening the installed phone app normally starts on Home as well.

## Good to know

- Home is not tied to a session: the sidebar and command menu offer it from every page, and `#/` is its address.
- Opening Home starts nothing, opens no terminal and runs no model call. **New session** only opens the dialog; **Start** only sends a start after your tap.
- If the connection drops, Home keeps the last list and shows **Connection lost. This is the last list received.**; the connection banner offers **Retry now**, **Start** is disabled, and the Health verdict becomes **Unknown** (**No connection**). After reconnecting, the session list and the questions arrive again (Home asks for the questions again while it is shown), and the last scroll, filter, search and **Show all** choice stay as you left them.
- No terminal text, secret, question text or private prompt content is shown in the list; counts and ages come from recorded state. See [Security model](Security-model.md).

## See also

- [Team room](Team-room.md): the home of one session.
- [Sessions and the pane grid](Sessions-and-the-pane-grid.md): the sidebar, session order and terminals.
- [Diagnostics](Diagnostics.md): the verdict, reasons and machine numbers.
- [Usage and quota](Usage-and-quota.md) and [Spend limits](Spend-limits.md): spend, budgets and provider limits.
- [First login and the phone app](First-login-and-phone.md): signing in and installing on a phone.
- [Home](Home.md): the rest of the guide.
