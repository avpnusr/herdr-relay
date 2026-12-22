# Team room

> The home of a session: a summary of how the team is doing, the request that needs you, one card per agent, and your answer one tap away.

## What it is

The **Team room** is the page that opens when you pick a session. It shows the agents of a [team](New-sessions-and-teams.md) as cards with a name, a face, the logo of the model provider and a status, puts the request that needs you above everything else, and lets you answer it on the spot. It is the same data as the [terminals](Sessions-and-the-pane-grid.md): nothing is stored, nothing new leaves the server.

The terminals are one tap away under **Terminals** (`#/s/<session>/terminals`). There is no other design and no switch between two: the room, the [worker queue](Worker-queue.md), [Ideas](Ideas.md), the [Activity page](Work-timeline.md) and [Settings](Settings-palettes-and-backgrounds.md) share one look, in light, dark or high contrast.

From top to bottom the room has:

1. The **header**: "Team room" and the **Terminals** button. The session you are in and the usage rings of your providers (see [Usage and quota](Usage-and-quota.md)) are in the top bar above it.
2. The **request card**, only when something needs you.
3. The **Team summary**: the lead's face, one headline about the team, up to two more lines, the lead's last message, and three actions.
4. **Your team**: filter chips and the **Working now** cards with the **Live collaboration** panel beside them.
5. The **Team roster**: a small tile for every finished and idle agent.

The sidebar of a session has these entries: **Team room**, **Conversations**, **Worker queue**, **Ideas**, **Activity**, and at its foot **Usage & budget**, **Settings**, **Diagnostics**, **Terminals**, the connection state and the **Account** menu. A **My team** list in the sidebar holds one row per agent; a row opens that agent's drawer in the room.

![The Team room of the session shop on a desktop: the top bar with the session switcher, Search, four usage rings and today's spend; the sidebar; the request card of the lead Milo with its question, the quick replies continue, yes, no and run the tests and the reply field; the Team summary; the filter chips; the Working now cards of Ada, Kit and docs next to the Live collaboration panel; and the Team roster tiles of Milo, Pip and Remy](../screenshots/team-room-desktop.png)

## How to use it

**Open it and leave it**

1. Tap a session in the sidebar, or open the address of the app. Both land on the room of the session (`#/s/<session>/room`); with no session named, the first running one in your order opens.
2. To see the live terminals tap **Terminals** at the foot of the sidebar, or the **Terminals** button at the top right of the room. **Team room** in the sidebar (and **Team** on a phone) brings you back.
3. A session that is not running shows the empty page with the reason ("This session is not running"); a session the server cannot reach right now says "This session is disconnected"; a running session without an agent says "No team yet".

**Read the team summary**

- The headline says the most important thing first: how many decisions wait for you (or, when only the lead asks, "<lead> is waiting for your answer" with the question), then who needs your approval or has waited a long time, then the last delivered result, then who is working on what. With nothing to say it reads "The team is available" and "Nothing is assigned right now."
- It shows the lead's last message ("Milo, 12 min ago: ...") when the message is less than a day old, and small counts of the agents that are **working**, **finished** and **idle**.
- Three actions: **Message <lead>**, **Browse ideas** (the [Ideas](Ideas.md) page) and **View recent progress** (the conversations page, see below).
- The text is a fixed template over facts the room already has: the card states, the assignment titles and the results that agents recorded. Nothing is written by a model.

**Answer the request that needs you**

1. The card at the top says **Needs your input**, **Needs your answer** or **Needs your approval**. It shows the agent's question in big type, a few lines of context and **Show all** for the rest.
2. Tap a quick reply (the same chips as in [Replying to agents](Replying-to-agents.md)), or type in the field and press **Send** or **Ctrl/Cmd+Enter**. A small toast says "Sent to <name>". On a phone the card has a **Reply to <name>** button that opens the agent's drawer on the Conversation tab with the message field focused (see below).
3. With several requests the card has **Previous** and **Next** and a "1 of N" counter.
4. A **blocked** agent (it waits for an approval in its terminal) has no reply field: the card says "Needs your approval" and offers **Open live terminal** only, because a reply typed blind could answer a permission prompt.
5. With nothing waiting the card is gone and the team summary tells how the team is.

**Answer a question of the lead**

1. The lead can ask you a question on purpose with `herdr-queue ask` (see [Worker queue](Worker-queue.md#ask-the-owner)). The card then says **Needs your answer**, shows the question in quotes with "Re: <task>" and "Asked 5 min ago", and one **button per answer option** the lead offered.
2. A tap sends the option to the lead as `Answer to <task>: <option>`. The saved quick replies are not shown next to an ask, but the reply field is.
3. Up to four open asks show at once, newest first. An ask goes away when you answer it, when the lead works on after it, or after 24 hours. An ask replaces the "finished" card of the lead: there is one card per need.
4. The browser tab title (it starts with `(2)`), the session row in the sidebar, and **Team** in the phone bottom bar carry the number of open asks.

**Message any agent**

1. Every card has a **Message** button (the chat icon). It opens the agent's drawer on its **Conversation** tab with the message field focused, on every screen. The **Message <lead>** action of the team summary does the same for the lead. In the drawer, **Quick replies** only puts a reply into the message field; nothing is sent until you tap **Send**. An answer option of an ask still sends on one tap.
2. A message is not an answer to a request: it goes to the agent at any time. It does not take the control lease.
3. An **idle** or **finished** agent takes it at once. A **working pi agent** takes it too: pi queues the message and reads it after its current step, and the field says so. A working agent of another kind and a **blocked** agent are refused, and the card shows no **Message** button for them.

**Find an agent: filters and groups**

- The chips under **Your team** filter the cards: **All**, **Working**, **Needs me** (agents waiting for your approval), **Waiting** (only while somebody waits), **Finished** and **Idle**, each with its count.
- **Working now** holds the agents that work, need your approval or wait, in big cards. The **Team roster** holds the finished and idle agents as small tiles of one size, with a count such as **3 of 6, 3 active above**. A lead that only asks you a question is finished or idle for herdr, so it stays in the roster with **Needs input** while the request card above shows the question.
- The roster has **Grid** and **List**, and **Show models**, which adds the model name to the cards and tiles (off at first). The browser remembers both.
- While you use the grid (the pointer or the focus is in it, or the agent drawer is open) the order does not jump. Changes wait and the button **N updates · Apply now** applies them; otherwise they apply by themselves after a short while.

**Read a card**

- A card under **Working now** shows the face, the **name** and role, a **status** chip, a **task box**, the **Recent activity** row and the **Message** button. The logo in the corner is the **provider** of the model the agent really used; tap it for the provider and the model id. It shows a **?** until a reply has confirmed it.
- A tile of the **Team roster** shows the face, name, role, status and when the agent was last active (**Active 31 min ago**, or its quota pause), with the provider logo and **Message** in the top corners. It has no task text.
- The status chip reads **Working**, **Finished**, **Waiting** (on a card **Waiting for <name>** when there is no task box that already says it), **Needs you** (approval), **Needs input**, **Paused** or **Idle**. A working card also says how long (**Working for 12 min**).
- The task box says only what is recorded: **Current task** (with "Assigned by <lead>" and when), **Last task**, **Last completed** (with the result the agent recorded), **Next task** (waits to start), **Waiting for <name>**, **Needs your approval** or **Available for assignments**. A working agent without a recorded assignment says just **Working** (the lead: **Leading the team**). **Reported done (not recorded)** means the agent said DONE but did not record the result.
- A **progress bar** (**3 of 7**) appears on a task box only when the agent reported counts with `herdr-queue progress`. Nothing is estimated.
- A **paused** agent runs on a provider whose quota guard waits for a reset ("Waiting for quota reset in 12 min" or "Provider paused until 14:05").

**Look at an agent**

1. Tap a card to open its **drawer**: a right-hand panel on a desktop and full screen on a phone. The fixed **header** shows the face, name, role, status and model (the last model the relay saw the agent use, else the card's model; the model button opens the full id, provider and, when the agent normally runs on another model, the fallback line; the button then also says **fallback**). The header also has a menu (**View technical details**, **Open diagnostics**, **Open live terminal**), an expand button on a desktop and the close button. On a phone the header has a **←** button.
2. Under it are three tabs: **Conversation**, **Overview** and **Activity**. A compact strip under the tabs shows the current task or pending question when there is something going on; tap it to open Overview, or **Hide task** to fold it. A blocked agent also gets a **Terminal** link there. Only the selected tab's body scrolls; header, tabs and foot stay fixed.
3. **Conversation** is the agent's own thread: your prompts on the right, the agent's replies on the left, each tool call group folded into one row ("3 tool calls: read ×3, bash") that opens on a tap, and the intercom messages it sent and received as small labelled rows. A long inter-agent message is folded until **Show all**. When you have scrolled up, **↓ Latest** (or the number of new messages) takes you back down. In this tab code blocks have a **Copy code** button when the browser has a clipboard (not over plain `http://`). **Load earlier messages** loads an older page; the drawer keeps at most 600 messages.
4. **Overview** holds the status, the question the agent waits on, the current task, the latest messages between the lead and the agent (**Show all** opens a long one), who it collaborates with, its dependencies, queued work, recent accomplishments and the folded **Technical details** (pane id, session and last used model).
5. **Activity** is a timeline of one agent, newest first: assignments, sent briefs, completed work, handoffs, messages, folded tool calls, blocked and finished markers, cancellations and model changes. Older activity is not shown. Each tab keeps your place while you look at another one.
6. The fixed **foot** in Conversation holds a pending ask with its answer options (a tap sends the answer), **Quick replies** (a tap fills the message field, it does not send), **Attach picture** and the message field with **Send**. **Ctrl/Cmd+Enter** sends; while it does, the line **Sending…** shows. On the other tabs the foot has a **Message <name>** button that switches to Conversation and focuses the field. When the agent cannot be messaged the foot says why and links to the terminal. A draft is kept per agent while the page is open (also over closing the drawer and switching tabs) and is lost on reload or logout.
7. **Esc** closes an open popover first, then the drawer; the close button or a tap on the dimmed page closes it too, and the focus returns to where it was. On a phone the **←** button or the Back button closes the drawer and stays in the room.
8. **Open live terminal** (in the header menu and in Technical details) opens the agent's pane in the terminals page, read-only until you take control. **Team room** in the sidebar (or the back link of the terminals page) brings you back.

![The drawer of the backend agent on a desktop, over the dimmed room: the fixed header with face, name, role, status and model, the tabs Conversation, Overview and Activity, the task strip, the Conversation thread with a message and folded tool calls, and the fixed foot with Quick replies, the message field and Send](../screenshots/team-room-drawer.png)

**The team members move**

![Animation of three team members, Milo, Kit and Ada, each in five states. Idle: breathes and blinks. Working: looks around with running dots and a blue light. Needs you or waits: tilts to the side with an amber light. Finished: bounces once, smiles, green light. Paused or unknown: holds still](../screenshots/avatar-states.webp)

- Every person has a face with layers that move with the agent's state. An **idle** agent breathes and blinks. A **working** agent looks around, three dots run and a **blue** light glows. An agent that **waits** for something or **needs you** tilts to the side and gets an **amber** light. A **finished** agent bounces once and then shows a **green** light. A **paused** agent and an agent whose state is **unknown** stay still.
- All 15 faces move: the 11 team roles and the four spare faces. The big faces (the request card, the cards, the team summary on a wide screen) are alive. The small ones (the sidebar, the worker queue, the messages, the handoff rows, the compact summary on a phone) show the still face of the same state.

![Animation of the whole team in a mix of states: Milo (lead), Ada (frontend), Kit (backend), Pip (tests), Nova (architect), Wren (planner), Scout (explorer), Remy (reviewer), Sable (secrev), Buzz (debugger), Sage (senior) and the spares Coral, Sunny, Lime and Rose](../screenshots/avatar-team.webp)

- With the system setting **reduce motion** on, nothing moves: the faces and the lights stay, the movement is off.

**Read what an agent did lately**

- On every card under **Working now** the **Recent activity** row shows what the agent did: a small bar strip (the last two hours in ten-minute steps), a plain-words summary of the latest tool calls with its age (**Edited 3 times · 2 min ago**, **Read 12 times**, **Ran 4 commands**, **Searched**, **Used <tool>**), **27 actions in the last hour** and **24 h: 96 tool calls · 18 replies**. A busy agent that passed 4000 actions says **Counted since 10:21**. The status line from herdr (Working for 12 min) stays under it. A working agent without data (not a pi agent of a host session, or no readable session file) shows only the status line.
- "Actions" are the agent's tool calls and replies, counted from its own session file. The summary names what was done in a few words; it never shows a file name, a command or a result, and it never says that something worked: a bar is activity, not success.
- The window is the last 24 hours. The bars scale to the busiest bar of that agent (at least 4 actions, so one action never looks like a peak).

**Watch who hands what to whom**

- **Live collaboration** sits beside the working cards (above them on a narrow screen). Each row is a sentence between two faces, for example "Milo → Kit: Discount codes", "docs waits for Kit: the discount endpoint" or "Pip asked Remy to review Login tests", with a state and its age: **Assigned**, **Review requested**, **Waiting for dependency**, **Reported done (not recorded)**, **Result delivered · recorded**, **Review approved**, **Changes requested** or **Review completed**. A tap on a row opens the drawer of the receiving agent. A new row plays a small animation once.
- It shows up to 3 rows; **View all activity** opens the [Activity page](Work-timeline.md). With no handoffs at all the panel is not there; with rows but none open it says "Nothing open right now".
- A row that has waited **15 minutes or more** says **Waiting for 20 min** and offers **View conversation**, **Message <name>** and **Ask <name>**. For a brief that was assigned, the row counts only while the worker is idle ("Kit is idle").
- The rows come from the [worker queue](Worker-queue.md) records (`assign`, `add --title`, `done`), from the declared waits and from the confirmed messages between agents.

**Read what the agents say to each other**

1. A card shows a task title only for a recorded assignment (see [Worker queue](Worker-queue.md#assignments)). A working agent that only got a message from the lead says **Working** with the note **Brief from <lead> (not a recorded assignment)**, when the relay could **confirm** that message (see "Good to know").
2. Tap a card. The drawer's **Overview** tab holds the task (for a brief without a record, a short title from the lead's latest confirmed message: its first heading or sentence, at most 90 characters), and **Latest messages** holds the full text of both (**Show all** opens a long one). The **Conversation** tab is that agent's own thread: your prompts on the right, the agent's replies on the left, each tool call group folded into one row ("3 tool calls: read ×3, bash") that opens on a tap, and the intercom messages it sent and received as small labelled rows. A confirmed message shows the sender's face; an incoming message the relay cannot check carries the tag **not checked**; one that is not confirmed carries **unconfirmed**. It updates every 2 seconds while the drawer is open and the page is visible, and stays at the bottom unless you scrolled up (then a **↓ N new messages** button appears). **Load earlier messages** loads an older page; the drawer keeps at most 600 messages. The **Activity** tab lists assignments, handoffs, messages and tool calls as a timeline, newest first.
3. **Conversations** in the sidebar (**Chat** on a phone; `#/s/<session>/room/messages`) lists the messages the team exchanged in the last 24 hours, oldest first with the newest at the bottom, as **Ada → Kit · 14:03** with the full text (**Show all** for a long one). The chips filter by agent. A row shows the sender's face only when the message is confirmed; an unconfirmed one carries the tag **unconfirmed**, and a message only the sender's file knows about carries **sent**.
4. This is for reading and for the existing **Message** box: you do not need the terminal to see who asked whom for what. Approvals, stopping an agent and queueing a brief are not part of it.

**The queue screen**

Tap **Worker queue** in the sidebar (on a phone under **More**) to see the [worker queue](Worker-queue.md#the-queue-screen), at `#/s/<session>/room/queue`. It is read-only. An old bookmark `#/s/<session>/queue` redirects there.

**On a phone**

![The Team room on a phone: the top bar with the session switcher, the search button and one usage ring; the request card of Milo with the Reply to Milo button; the Team summary; the filter chips; the first Working now card (Ada); and the bottom bar with Team, Chat, Ideas and More](../screenshots/team-room-phone.png)

1. The bottom bar has **Team**, **Chat**, **Ideas** and **More**. **Team** carries the number of open asks; **More** opens the sidebar drawer with the session list, the worker queue (with its open count), Terminals, Usage & budget and Settings, and carries the queue's open count. The terminals page has no bottom bar: it keeps the **☰** button that opens the same drawer.
2. **Reply to <name>** opens the agent's drawer full screen on the **Conversation** tab with the message field focused. The **←** button or the phone's Back button closes it and stays in the room. A message sent in the drawer does not close it: it shows **Message sent** and your message at the end of the thread.
3. A push alert for the lead opens the room for that session. A finished agent gets its message field focused (on a desktop: the request card's field; on a phone: the full-screen drawer on Conversation); a blocked or other agent gets its drawer without focusing the message field. The tap sends nothing.

![The drawer of the lead Milo full screen on a phone: the ← button and the header, the tabs Conversation, Overview and Activity, the conversation with the messages to the team and Milo's question, and the fixed foot with Quick replies and the message field](../screenshots/team-room-phone-chat.png)

**With the keyboard**

- **Ctrl/Cmd+K** opens the command menu (the **Search** button in the top bar): it finds sessions, agents, pages, Settings tabs and ideas.
- The first Tab stop is **Skip to team** (**Skip to the queue** on the queue screen, **Skip to the messages** on the conversations screen). Then Tab goes through the session list, the header, the request card and the cards.
- The arrow keys move between the requests of the pager. Enter on a card opens its drawer. In the drawer **Tab** stays inside; **Esc** closes an open popover first, then the drawer.
- **Reduced motion:** with the system setting "reduce motion" on, the room's animations are switched off.

**Look**

- The look follows the **Color palette** in [Settings](Settings-palettes-and-backgrounds.md#how-to-use-it): Auto (the device decides), Light, Dark or High contrast. Faces and status chips have a light and a dark form.
- The **terminals stay dark** in every palette, because their colors are made for a dark ground.
- **Interface text** (Default, Large, Extra large) grows the room too; the tap targets stay at least 44 px.

## Good to know

**The rules that keep it honest**

- **Names and faces.** The name and the face come from the agent's **role name** in the team (for example `lead`, `backend`, `reviewer`): each of the 11 roles has a fixed name and face, so every device shows the same. An agent whose name is not in that list gets a plain name and one of four spare faces, always the same one for the same name. The faces are fixed art and not generated from your data.
- **Status only from herdr.** A card says what herdr reports: Working, Idle, Finished, or Needs input / Needs approval. A progress bar shows only counts the agent reported itself (`herdr-queue progress`); there is no estimate of a finish time. There is no "Error" status, because herdr reports none. **Waiting** and **Paused** come from what agents declared and from the quota guard.
- **Who takes the top card.** A **blocked** agent of any role always shows its approval request and only the terminal link. Of the other agents only the **lead** can: when it finished within the last 10 minutes, when its last message ends with a question (it holds until the lead works again), or when it asked on purpose with `herdr-queue ask`. A finished worker never becomes a request card. In a session that is not a team the older rule holds: any blocked or recently finished agent can.
- **Current assignment.** It comes from the records of the [worker queue](Worker-queue.md#assignments) (`assign`, or `add` with a title). Without a record the card shows no task title: nothing is invented. When the agent's pane was restarted after the brief was sent, the task is not shown.
- **Handoffs.** A handoff with a task name is exact only when it comes from a queue record. A message from one agent to another is shown as "sent a message", without a task and without its text. The messages come from the same files as the [Activity page](Work-timeline.md).
- **Waiting for.** The chip "Waiting for <name>" appears only when an agent **declared** it with `herdr-queue waiting-for` (see [Worker queue](Worker-queue.md#what-an-agent-waits-for)). It is hidden while the agent is working and after 6 hours. The drawer lists it under **Dependencies** ("None declared" otherwise).
- **Messages between agents** are read from the pi session files of the agents (the same source as the [Activity page](Work-timeline.md)), for pi agents of host sessions only. A message is **confirmed** only when the sender's own session file records it as sent to that agent and the receiver's file records it as received. That says the two files agree. It is **not** authentication: a process of your user can write both files. The room therefore says "confirmed" and never "verified", and only a confirmed message from the lead can appear as "Latest message from <lead>" on a card. The names in messages are claims: the relay maps `<session>.<role>` to the one agent with that role name and shows the raw name when it cannot.
- **Text is text.** Everything herdr or an agent wrote is shown as text and never as HTML. Messages and replies written in markdown are **displayed formatted**: **bold**, *italic*, `code`, code blocks, lists, quotes, headings and tables (in the conversations page, the drawer, the request card and the Reply dialog); one-line previews show the same words without the marks. A web link (`http` or `https`) is clickable and opens in a new tab; it always shows its real address, and a markdown link shows its text followed by that address in brackets. It stays plain text in a folded message (until **Show all**), in a table cell, in the Reply dialog and in one-line previews, and when it is not safe to open: another scheme, a user name or password in it, hidden characters, the relay's own address, or an address that may have been cut short. Images and HTML stay plain text; a picture you attached shows as its `picture: <path>` text, not as an image.

## See also

- [Replying to agents](Replying-to-agents.md#in-the-team-room)
- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Worker queue](Worker-queue.md)
- [Activity (work timeline)](Work-timeline.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#team-room)
- [Security model](Security-model.md)
