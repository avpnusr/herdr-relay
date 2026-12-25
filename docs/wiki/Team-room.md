# Team room

> The home of a session: a summary of how the team is doing, the request that needs you, one card per agent, and your answer one tap away.

## What it is

The **Team room** is the page that opens when you pick a session. It shows the agents of a [team](New-sessions-and-teams.md) as cards with a name, a face, the logo of the model provider and a status, puts the request that needs you above everything else, and lets you answer it on the spot. It is the same data as the [terminals](Sessions-and-the-pane-grid.md): nothing is stored, nothing new leaves the server.

The terminals are one tap away under **Terminals** (`#/s/<session>/terminals`). There is no other design and no switch between two: the room, the [worker queue](Worker-queue.md), [Missions](Missions.md), [Deliverables](Deliverables.md), [Ideas](Ideas.md), the [Activity page](Work-timeline.md) and [Settings](Settings-palettes-and-backgrounds.md) share one look, in light, dark or high contrast.

From top to bottom the room has:

1. The **header**: the title "Team room" (on a phone it is only read out by a screen reader). The session you are in and the usage rings of your providers (see [Usage and quota](Usage-and-quota.md)) are in the top bar above it. In the header sit the **New assignment** button (in a running session with a team), the **Decision inbox (n)** link, when something waits for your decision, and the **Focus** button (on a wide screen).
2. The **request card** (the banner), only when something needs you. It is the one place on the page that asks you for something. A delivered result that waits for your review, or has changes requested, is one of its items: it says **Ready for your review** or **Changes requested**, shows the assignment title and offers **Review result**, which opens the [deliverable](Deliverables.md).
3. The **Team summary**: the lead's face, one headline about the team, up to three more lines, the lead's last message and up to two actions.
4. **Active missions**: up to three active missions (needs-attention first), each with its title and progress ("Needs attention · 2 of 4 complete"), and **All missions**. The block is there only when at least one mission is active; a result that waits for you is in the request card above.
5. **Your team**: filter chips and the **Working now** cards (only the agents that work) with the **Live collaboration** panel beside them.
6. The **Team roster**: every agent that is not working (it needs you, waits, is finished or available), as tiles in the view you chose (**Grid**, **Compact** or **List**).

The sidebar of a session has these entries: **Team room**, **Missions**, **Conversations**, **Worker queue**, **Deliverables**, **Ideas**, **Activity**, and at its foot **Usage & budget**, **Settings**, **Diagnostics**, **Terminals**, the connection state and the **Account** menu (with your avatar; **Edit profile**, **Log out**, **Log out all browsers**). A **My team** list in the sidebar holds one row per agent; a row opens that agent's drawer in the room.

![The Team room of the session shop on a desktop: the top bar with the session switcher, Search, four usage rings and today's spend; the sidebar; the request card of the lead Milo with its question, the quick replies continue, yes, no and run the tests and the reply field; the Team summary with its counts and the Message Milo and Review results buttons; the filter chips; the Working now cards of Ada and Kit next to the Live collaboration panel; and the Team roster tiles of Milo, docs, Pip and Remy](../screenshots/team-room-desktop.png)

## How to use it

**Open it and leave it**

1. Tap a session in the sidebar, or open the address of the app. Both land on the room of the session (`#/s/<session>/room`); with no session named, the first running one in your order opens.
2. To see the live terminals tap **Terminals** at the foot of the sidebar (on a phone: **More**, then **Terminals**). **Team room** in the sidebar (and **Team** on a phone) brings you back.
3. A session that is not running shows the empty page with the reason ("This session is not running"); a session the server cannot reach right now says "This session is disconnected"; a running session without an agent says "No team yet".

**Read the team summary**

- The summary does not repeat what the banner already shows: the question, the approval request and how many wait are said there only.
- The headline says the most important thing first: who needs your approval (when no banner shows it) or has waited 15 minutes or more, then the lead's own recorded assignment, then who is working, who waits and the last delivered result. With nothing to say it reads "The team is available", or says whose state is unknown.
- Below it are up to three lines, for example the progress an agent reported, what waits on whom, the newest result and **Next for <name>: "<title>"** (the oldest queued assignment). The small label above reads **Team summary**, with the recorded counts when there are any ("Team summary · 2 in progress, 1 queued").
- When the banner is there and the summary has nothing else to say, it shrinks to one line: **Nobody is working right now.**
- It shows the lead's last message ("Milo, 12 min ago: ...") when the message is less than a day old and the banner does not already hold the lead's words.
- **While you were away** appears under the summary when you were away for at least ten minutes and something was recorded since. It leaves out the questions the banner already shows. The button names the counts (for example "2 assignments finished, 1 new question for you"); opening it lists the lines per agent (up to six, then "and N more") and offers **Full activity** and **Mark as read**, plus **Review results** (the [worker queue](Worker-queue.md#the-queue-screen)) when something finished and **Open decision** (the decision inbox below) when something waits for you.
- Up to two actions: **Message <lead>**, and one that fits the moment: **View <name>** (the agent that is stuck), **View progress**, **Review results**, **Browse ideas** (the [Ideas](Ideas.md) page) or **Recent activity**. On a phone, lines that are not urgent fold behind a small arrow.
- The text is a fixed template over facts the room already has: the card states, the assignment titles and the results that agents recorded. Nothing is written by a model.

**Answer the request that needs you**

1. The card at the top says **Needs your answer**, **Needs your approval**, **Ready for your review**, **Changes requested** or **Finished**. It shows the agent's question in big type, since when it waits (**Asked 5 min ago**, **Waiting 5 min**, **Finished 2 min ago**; nothing when no time is recorded), a few lines of context and **Show all** for the rest. A blocked agent with a recorded task also shows **Working on: <title>**. A result that waits for your review, or has changes requested, shows its assignment title and a **Review result** button instead of a reply field.
2. Tap a quick reply (the same chips as in [Replying to agents](Replying-to-agents.md)), or type in the field and press **Send** or **Ctrl/Cmd+Enter**. A small toast says "Sent to <name>". On a phone the card has a **Reply to <name>** button that opens the agent's drawer on the Conversation tab with the message field focused (see below).
3. With several requests the card has **Previous**, **Next** and a "1 of N" counter, and **Show all N**, which lists the other requests in the same card; tap one to open it. The request you are reading stays when a new one arrives. Only a **Finished** item that asks nothing gives way to a question or an approval, and not while you opened it yourself, are using the card or have typed a reply there.
4. A **blocked** agent (it waits for an approval in its terminal) has no reply field: the card says "Needs your approval" and offers **Open live terminal** only, because a reply typed blind could answer a permission prompt.
5. With nothing waiting the card is gone and the team summary tells how the team is.

**Answer a question of the lead**

1. The lead can ask you a question on purpose with `herdr-queue ask` (see [Worker queue](Worker-queue.md#ask-the-owner)). The card then says **Needs your answer**, shows the question in quotes with "Re: <task>" and "Asked 5 min ago", and one **button per answer option** the lead offered.
2. A tap sends the option to the lead as `Answer to <task>: <option>`. The saved quick replies are not shown next to an ask, but the reply field is.
3. Up to four open asks show at once, newest first. An ask goes away when you answer it, when the lead works on after it, or after 24 hours. An ask replaces the "finished" card of the lead: there is one card per need.
4. The browser tab title (it starts with `(2)`), the session row in the sidebar, and **Team** in the phone bottom bar carry how many things wait for you: the open asks and the agents waiting for your approval.

**Message any agent**

1. Every card has a **Message** button (the chat icon). It opens the agent's drawer on its **Conversation** tab with the message field focused, on every screen. The **Message <lead>** action of the team summary does the same for the lead. In the drawer, **Quick replies** only puts a reply into the message field; nothing is sent until you tap **Send**. An answer option of an ask still sends on one tap.
2. A message is not an answer to a request: it goes to the agent at any time. It does not take the control lease.
3. An **available** or **finished** agent takes it at once. A **working pi agent** takes it too: pi queues the message and reads it after its current step, and the field says so. A working agent of another kind and a **blocked** agent are refused, and the card shows no **Message** button for them.

**Find an agent: filters and groups**

- The chips under **Your team** filter the cards: **All**, **Working**, **Needs me** (agents waiting for your approval or your answer), **Waiting** (only while somebody waits), **Finished** and **Available**, each with its count.
- **Working now** holds only the agents that work, in big cards; when nobody works it is not there. The **Team roster** holds everyone else (need you, waiting, finished, available, in that order), with a count such as **3 of 6, 3 active above**. A lead that only asks you a question is finished or idle for herdr, but it counts under **Needs me**: its tile reads **Needs you** while the banner shows the question.
- The roster has the views **Grid**, **Compact** and **List**, and **Show models**, which adds the model name to the cards and tiles (off at first). The browser remembers both. **Grid** lays the tiles out in even rows that fill the width; **Compact** is the same small cards in a tight grid; **List** is one row per agent, stacked.
- Beside them sits **Model overview**. It opens a table with one row per agent: **Agent**, **Configured** (the model the team was started with), **Last confirmed** (the model of the agent's last reply, with the provider) and **Status** (**Confirmed**, **Different from configured**, **Fallback since <time>** or **Not confirmed yet**). **Full ids** switches between the short names and the full model ids. The page shows, it never changes a model; the quota of a confirmed provider is written under the table. On a phone the table becomes one block per agent.
- While you use the grid (the pointer or the focus is in it, or the agent drawer is open) the order does not jump. Changes wait and the button **N updates · Apply now** applies them; otherwise they apply by themselves after a short while.

**Read a card**

- A card under **Working now** shows the face, the **name** and role, a **status** chip, a **task box**, when known what the agent did last and the **Message** button. The logo in the corner is the **provider** of the model the agent really used; tap it for the provider and the model id. It shows a **?** until a reply has confirmed it. When the confirmed model differs from the configured one and is not a fallback, a small **≠** sits under the logo; the logo's popover and accessible label say **Not the configured model.** and the popover names **Configured: <id>**. A fallback shows **⇄** only. While a model change (**Change the model of a running agent**, below) waits, **…** shows instead of both. No model name is added and the card's size does not change.
- A tile of the **Team roster** shows the face, name, role, status and when the agent was last active (**Active 31 min ago**, or for a quota pause **Resets in 12 min** or **Paused until 14:05**), with the provider logo and **Message** in the top corners. It has no task text: what an agent waits for, its last result and its queued work are in its drawer.
- The status chip reads **Working**, **Finished** (for 10 minutes), **Waiting**, **Waiting for input** (your approval or your answer), **Blocked** (a quota pause), **Available**, **Assigned, not started** or **Unknown**. A working card also says how long (**Working for 12 min**).
- The task box of a working card says only what is recorded: **Current task** or **Current review** (with "Assigned by <lead>" and when). Without a recorded assignment it says just **Working** (the lead: **Leading the team**). **Reported done (not recorded)** means the agent said DONE but did not record the result.
- A **progress bar** (**3 of 7**) appears on a task box only when the agent reported counts with `herdr-queue progress`. Nothing is estimated.
- A **paused** agent runs on a provider whose quota guard waits for a reset.

**Look at an agent**

1. Tap a card to open its **drawer**: a right-hand panel on a desktop and full screen on a phone. The fixed **header** shows the face, name, role, status and model ("Provider · model", once a model is known: the last one the relay saw the agent use). For a pi agent of a host session, a tap on the model, or **Change**, opens the model change (**Change the model of a running agent**, below); pointing at it or focusing it shows the full id, the provider and, when the agent normally runs on another model, the fallback line (the header then also says **fallback**). For other agents a tap shows the same details and why the model cannot be changed. The header also has a **search** button (at every width) and a **⋯** menu (**Reading mode** with **Clean**, **Detailed** and **Technical** inside it, **View technical details**, **Open diagnostics**, **Open live terminal**, and for a team member the same actions as in its **My team** row menu, including **Assign a task**, which closes the drawer and opens the [New assignment](New-assignment.md) form with that teammate selected), an expand button on a desktop and the close button. On a phone the header has a **←** button. In a window **600 px high or less** (a phone held sideways, a low desktop window) the drawer is compact: the header leaves out the role and the **Change** button (tap the model instead), and while the search is open the task strip and the message box are hidden until you close it.
2. Under it are three tabs: **Conversation**, **Overview** and **Activity**. The drawer opens on the tab you chose in **Settings > Appearance > Agent drawer > Opens on** (by default **Conversation**). A compact strip under the tabs shows the current task or pending question when there is something going on; tap it to open Overview, or **Hide task** to fold it. A blocked agent also gets a **Terminal** link there. Only the selected tab's body scrolls; header, tabs and foot stay fixed.
3. **Conversation** is the agent's own thread: your prompts on the right, the agent's replies on the left, each tool call group folded into one row ("3 tool calls: read ×3, bash") that opens on a tap, and the intercom messages it sent and received as small labelled rows. A failed reply is marked **Reply failed**; any recorded text is shown below it and a reply with no text shows only the label. The error message itself is never shown. A long inter-agent message is folded until **Show all**. When you have scrolled up, **↓ Latest** (or the number of new messages) takes you back down. In this tab code blocks have a **Copy code** button when the browser has a clipboard (not over plain `http://`). **Load earlier messages** loads an older page; the drawer keeps at most 600 messages.
4. **Search the conversation** (the magnifier in the header, on a phone too) opens a **search toolbar** between the tabs and the thread, so it never lies over a message. It has a **Search conversation…** field over the messages that are loaded, the up and down buttons for the matches ("2/7"; "No match" when nothing fits), a **filter** button that shows the **Sender** list and the **Jump to** list (the latest message, the first unread one, the current assignment, the last finished task, your last message, your saved messages and **Last failed reply (loaded messages only)** when a failed reply is among the loaded messages), and a close button. When you type a word or open the filters, a line under the toolbar says what is searched ("All 42 messages are searched.", "Only the 60 loaded messages are searched." or "Only the latest 600 messages are kept here.") and offers **Load earlier messages** when more can be loaded. The matches are marked in the text. Closing and reopening the search keeps the word and the sender filter.
5. Each message row has a **bookmark** button. A bookmark keeps the place of that message (not its text) for this device, at most 50 per session; the saved ones appear under **Jump to**, and the command menu lists them under **Bookmarks**. Choosing one opens that row at the top of the drawer; a row older than the loaded messages shows the latest messages and says that the bookmarked one is not loaded; typed drafts stay and an open reply box closes.
6. **Overview** holds the status, the question the agent waits on, the current task (with the age "Assigned …"), the latest messages between the lead and the agent (**Show all** opens a long one, **Open** goes to the conversation), who it collaborates with, its dependencies, **Queued work** (**Assignments** once the work records answer: one row per recorded assignment with its state, and the same row actions as on a mission page), recent accomplishments, cancelled work, **Model switches** when the session file records any (or says older history was not read), and the folded **Technical details** (pane id, session and last used model). **Model switches** lists at most the newest 10 recorded switches, newest first, with time, provider and model; **fallback** or **back home** appears only when the recorded switch has that direction. The first model seen is the baseline, not a switch; every later change is one. When older history was not read, the first recorded model change counts too. Only the part of the session file the drawer already reads is used, and the section says **Older history not read** when older switches may exist (also when no switch is in that read part). The section is absent when there is no switch and no partial flag.
7. **Activity** is a timeline of one agent, newest first: assignments, sent briefs, completed work, handoffs, messages, folded tool calls, blocked and finished markers, cancellations and model changes. Older activity is not shown. Each tab keeps your place while you look at another one.
8. The fixed **foot** in Conversation holds a pending ask with its answer options (a tap sends the answer), **Quick replies** (a tap fills the message field, it does not send), **Attach picture** and the message field with **Send**. **Ctrl/Cmd+Enter** sends; while it does, the line **Sending…** shows. On the other tabs the foot has a **Message <name>** button that switches to Conversation and focuses the field. When the agent cannot be messaged the foot says why and links to the terminal. A draft is kept per agent while the page is open (also over closing the drawer and switching tabs) and is lost on reload or logout.
9. **Esc** closes an open popover or menu first, then the model picker, then the open search filters, then the search, then the drawer; the close button or a tap on the dimmed page closes it too, and the focus returns to where it was. On a phone the **←** button or the Back button closes the drawer and stays in the room.
10. **Open live terminal** (in the header menu and in Technical details) opens the agent's pane in the terminals page, read-only until you take control. **Team room** in the sidebar (or the back link of the terminals page) brings you back.

**Change the model of a running agent**

Once, after you install or update Relay, the agents need the model switch extension. `bash deploy/quota-guard/install.sh` installs it together with the quota guard (if the [setup wizard](Setup-wizard.md) installed the quota guard, `deploy/setup.sh update` re-runs that for you). Then restart the agents, or type `/reload` in their terminals when they are idle. Until then the drawer says **This agent has not loaded model switching.**

1. Open the agent's drawer and tap the model in the header, or **Change**.
2. Relay asks that agent for its models. Pick a provider, then a model. The list is what this agent's own pi has, so it can differ from the list in the [New session dialog](New-sessions-and-teams.md). Picking the model it already uses just closes.
3. The drawer shows the model in use and the new one. Tap **Change model**. An idle agent changes at once. For a working agent you choose when:
   - **After this task** (preselected): the change is made when the agent's current run ends (this is not a task of the worker queue). Until then the drawer says "<name> uses <model>. Changes to <model> after this task." and offers **Cancel change**. Choosing another model replaces the waiting one.
   - **Now**: the agent finishes the current answer on the old model; the next step uses the new one.
4. When the agent confirms, the drawer and a short message say "<name> now uses <model>.", and the thinking level too if it changed. Until then the new model is never shown as the one in use. A change that fails says why. If no answer comes, the drawer says which model is in use is not known, asks the agent once more and shows what it finds.

- A change counts for that running session only. It does not change pi's default model, and a team relaunch starts the agent on its configured model again.
- The quota guard still watches the new model: it can make the agent wait or, if you set that, move it to the same model on Radius.
- Only **pi agents of host sessions** can change. Container sessions and other agents (Claude Code) cannot.
- A waiting change is dropped when the agent runs `/new` or `/reload` or ends, when you change its model in the terminal, or when the Relay service restarts.
- After you reload the page a waiting change is still shown; **Cancel change** comes back once you open **Change** again.
- When the conversation is larger than the new model takes, the confirm step warns you: pi may have to shorten it, or the next answer can fail.

![The drawer of the backend agent on a desktop, over the dimmed room: the fixed header with face, name, role, status, model and Change button, the tabs Conversation, Overview and Activity, the task strip, the Conversation thread with a message and folded tool calls, and the fixed foot with Quick replies, the message field and Send](../screenshots/team-room-drawer.png)

**The team members move**

![Animation of three team members, Milo, Kit and Ada, each in five states. Idle: breathes and blinks. Working: looks around with running dots and a blue light. Needs you or waits: tilts to the side with an amber light. Finished: bounces once, smiles, green light. Paused or unknown: holds still](../screenshots/avatar-states.webp)

- Every person has a face with layers that move with the agent's state. An **idle** agent breathes and blinks. A **working** agent looks around, three dots run and a **blue** light glows. An agent that **waits** for something or **needs you** tilts to the side and gets an **amber** light. A **finished** agent bounces once and then shows a **green** light. A **paused** agent and an agent whose state is **unknown** stay still.
- All 15 faces move: the 11 team roles and the four spare faces (a `gate` role shares one of the spare faces). The big faces (the request card, the cards, the team summary on a wide screen) are alive. The small ones (the sidebar, the worker queue, the messages, the handoff rows, the compact summary on a phone) show the still face of the same state.

![Animation of the whole team in a mix of states: Milo (lead), Ada (frontend), Kit (backend), Pip (tests), Nova (architect), Wren (planner), Scout (explorer), Remy (reviewer), Sable (secrev), Buzz (debugger), Sage (senior) and the spares Coral, Sunny, Lime and Rose](../screenshots/avatar-team.webp)

- With the system setting **reduce motion** on, nothing moves: the faces and the lights stay, the movement is off. In **Settings > Appearance**, **Robot animation** can be set to **Off** or **Calm** on this device (Calm moves only robots that work or wait for you); the reduced motion setting still wins.

**Read what an agent did lately**

- A working card can say what the agent did last, for example **Last seen editing files, 2 min ago** (only for something from the last 5 minutes). The numbers are at the top of the drawer's **Activity** tab under **Recent activity**: a small bar strip (the last two hours in ten-minute steps), a plain-words summary of the latest tool calls with its age (**Edited 3 times · 2 min ago**, **Read 12 times**, **Ran 4 commands**, **Searched**, **Used <tool>**), **27 actions in the last hour** and **24 h: 96 tool calls · 18 replies**. A busy agent that passed 4000 actions says **Counted since 10:21**. Without data (not a pi agent of a host session, or no readable session file) neither is shown.
- "Actions" are the agent's tool calls and replies, counted from its own session file. The summary names what was done in a few words; it never shows a file name, a command or a result, and it never says that something worked: a bar is activity, not success.
- The window is the last 24 hours. The bars scale to the busiest bar of that agent (at least 4 actions, so one action never looks like a peak).

**Watch who hands what to whom**

- **Live collaboration** sits beside the working cards (above them on a narrow screen). Each row is one piece of work, not one message: a brief that later turns into a result stays one row. It is a sentence between two faces, for example "Milo → Kit: Discount codes", "docs waits for Kit: the discount endpoint" or "Pip asked Remy to review Login tests", with a state and its age: **Assigned**, **Review requested**, **Waiting for dependency**, **Reported done (not recorded)**, **Result delivered · recorded**, **Review approved**, **Approved after changes**, **Changes requested** or **Review completed**. A review reads "Remy approved the review: Login tests" or "Remy requested changes: Login tests"; a review that asked for changes stays open until it is answered. A tap on a row opens the drawer of the receiving agent. A new row plays a small animation once.
- A row with more than one recorded step has a **History** button. It opens the steps of that piece of work, one line each ("Assigned to Kit", "Kit delivered", "Remy approved"), and **Hide history** closes them again. When only the newest steps are kept, it says **Older steps are not shown**.
- It shows up to 3 rows; **View all activity** opens the [Activity page](Work-timeline.md). With no handoffs at all the panel is not there; with rows but none open it says "Nothing open right now".
- A row that has waited **15 minutes or more** says **Waiting for 20 min** and offers **View conversation**, **Message <name>** and **Ask <name>**. For a brief that was assigned, the row counts only while the worker is idle ("Kit is idle").
- The rows come from the [worker queue](Worker-queue.md) records (`assign`, `add --title`, `done`), from the declared waits and from the confirmed messages between agents.

**Read what the agents say to each other**

1. A card shows a task title only for a recorded assignment (see [Worker queue](Worker-queue.md#assignments)). A working agent that only got a message from the lead says **Working** with the note **Brief from <lead> (not a recorded assignment)**, when the relay could **confirm** that message (see "Good to know").
2. Tap a card. The drawer's **Overview** tab holds the task (for a brief without a record, a short title from the lead's latest confirmed message: its first heading or sentence, at most 90 characters), and **Latest messages** holds the full text of both (**Show all** opens a long one). The **Conversation** tab is that agent's own thread: your prompts on the right, the agent's replies on the left, each tool call group folded into one row ("3 tool calls: read ×3, bash") that opens on a tap, and the intercom messages it sent and received as small labelled rows. A confirmed message shows the sender's face; an incoming message the relay cannot check carries the tag **not checked**; one that is not confirmed carries **unconfirmed**. It updates every 2 seconds while the drawer is open and the page is visible, and stays at the bottom unless you scrolled up (then a **↓ N new messages** button appears). **Load earlier messages** loads an older page; the drawer keeps at most 600 messages. The **Activity** tab lists assignments, handoffs, messages and tool calls as a timeline, newest first.
3. **Conversations** in the sidebar (**Chat** on a phone; `#/s/<session>/room/messages`) shows the messages the team exchanged in the last 24 hours (at most 200). On a wide screen the agents stand in a list on the left and the thread on the right; on a phone the list comes first and a chosen agent opens its thread with a **←** back button. The list has one row per agent with a face, the name, the last message as a preview, the time and the tags **new** and **needs you**. The chips above the list are **All**, **New** (newer than the last time this device opened that agent), **Needs attention** (the agents that wait for you), **Results** (messages with a confirmed `DONE <task>` to the lead) and **Assignments** (messages with a confirmed `BRIEF <task>:` from the lead). Unconfirmed messages never count. With no match the thread says "No confirmed “DONE” messages to the lead" or "No confirmed “BRIEF” messages from the lead". The **Search messages** field searches the text; while it holds a word the list shows only the agents with a match and the thread says "Only messages matching ..." with a **Clear** link. A row shows the sender's face only when the message is confirmed; an unconfirmed one carries the tag **unconfirmed**, and a message only the sender's file knows about carries **sent**. To write to an agent, pick it and use **Message <name>**.
4. This is for reading and for the existing **Message** box: you do not need the terminal to see who asked whom for what. Approvals, stopping an agent and queueing a brief are not part of it.

**The queue screen**

Tap **Worker queue** in the sidebar (on a phone under **More**) to see the [worker queue](Worker-queue.md#the-queue-screen), at `#/s/<session>/room/queue`. The Work view lists the recorded assignments (the same rows as the mission page and the agent drawer) and the Reports view lists the recorded report file names; it is described with its actions in [Worker queue](Worker-queue.md#the-queue-screen). An old bookmark `#/s/<session>/queue` redirects there.

**The decision inbox**

When something waits for your decision, the header of the room carries a **Decision inbox (n)** link. It opens `#/s/<session>/room/decisions`, a read-only list of what waits: the open questions of the open session and the blocked agents of every running session, the one that waits longest first.

- A question of the lead shows the question, "Re: <task>" and one button per answer option. A tap sends the answer. With two or more open questions the page says: **Any answer or message to the lead closes all its open questions. Answer them together in the conversation.**
- A blocked agent shows "Blocked, waiting for your approval." and no answer buttons: it waits for you in its terminal.
- **Open conversation** opens the drawer of that agent in the open session; for another session it jumps to that session.
- The page adds nothing of its own and asks nothing new: an item is gone when the server stops reporting it. While the answer cannot be read (the connection is down or the session list is not loaded) the page says "Not everything can be read right now" instead of claiming that nothing waits; when everything is readable and nothing waits it says "No recorded questions or blocked agents."
- Questions from other sessions appear when you open them.

**Focus Mode**

The **Focus** button in the room header (on a wide screen; on a phone there is no button, the shortcut still works) hides the navigation: the sidebar, the session switcher, the search and the phone bar. It also folds away the Team roster (every agent that is not working, also one that waits; requests stay in the banner) and the **While you were away** panel. What stays is what needs you: the request card, the team summary, the agents that work, the decision inbox link and the usage rings.

- When the session has recorded assignments with a **mission label** (`herdr-queue assign --mission` or `add --mission`) and at least one of them is assigned and not done, a line under the header reads **Mission: <label>** (or **Missions: ...** separated by ·). Queued work does not count, and without a recorded mission the line is not there.
- **Alt+Shift+F** turns it on and off; the button then reads **Exit focus**. **Esc** turns it off. An open drawer or dialog takes the **Esc** first, so the second **Esc** leaves Focus Mode.
- It is not kept: it ends when you change the view (the queue, the conversations or the decisions) and when you reload the page.
- The **Active missions** block stays in Focus Mode, because it is what is being worked on.
- An old **mission label** (`herdr-queue assign --mission` or `add --mission`, not a Mission record) still gets a line under the header when the session has no active mission records: **Mission: <label>** or **Missions: ...** separated by ·, for labels with an assigned, unfinished task. Queued work does not count.

**On a phone**

![The Team room on a phone: the top bar with the session switcher, the search button and one usage ring; the request card of Milo with the Reply to Milo button; the Team summary; the filter chips; the first Working now card (Ada); and the bottom bar with Team, Chat, Ideas and More](../screenshots/team-room-phone.png)

1. The bottom bar has **Team**, **Chat**, **Ideas** and **More**. **Team** carries what waits for you (the open asks and the agents waiting for your approval) and reads "Team, N waiting for you"; **More** opens a sheet with **Sessions**, **My team**, the worker queue (with its open count), **Missions**, **Deliverables**, **Activity**, **Usage**, **Settings**, **Diagnostics**, **Terminals** and **Account** (**Edit profile**, **Log out**, **Log out all browsers**), and carries the queue's open count. The terminals page has no bottom bar: it keeps the **☰** button that opens the sidebar drawer.
2. **Reply to <name>** opens the agent's drawer full screen on the **Conversation** tab with the message field focused. The **←** button or the phone's Back button closes it and stays in the room. A message sent in the drawer does not close it: it shows **Message sent** and your message at the end of the thread.
3. A push alert for the lead opens the room for that session. A finished agent gets its message field focused (on a desktop: the request card's field; on a phone: the full-screen drawer on Conversation); a blocked or other agent gets its drawer without focusing the message field. The tap sends nothing.

![The drawer of the lead Milo full screen on a phone: the ← button and the header with the model and Change, the tabs Conversation, Overview and Activity, the conversation with the messages to the team and Milo's question, and the fixed foot with Quick replies and the message field](../screenshots/team-room-phone-chat.png)

**With the keyboard**

- **Ctrl/Cmd+K** opens the command menu (the **Search** button in the top bar): it finds sessions, agents, assignments, reports, bookmarks, pages, Settings tabs and ideas.
- The first Tab stop is **Skip to team** (**Skip to the queue** on the queue screen, **Skip to the messages** on the conversations screen). Then Tab goes through the session list, the header, the request card and the cards.
- The arrow keys move between the requests of the pager. Enter on a card opens its drawer. In the drawer **Tab** stays inside; **Esc** closes an open popover first, then the drawer.
- **Reduced motion:** with the system setting "reduce motion" on, the room's animations are switched off.

**Look**

- The look follows the **Color palette** in [Settings](Settings-palettes-and-backgrounds.md#how-to-use-it): Auto (the device decides), Light, Dark or High contrast. Faces and status chips have a light and a dark form.
- The **terminals stay dark** in every palette, because their colors are made for a dark ground.
- **Interface text** (Default, Large, Extra large) grows the room too; the tap targets stay at least 44 px.

## Good to know

**The rules that keep it honest**

- **Names and faces.** The name and the face come from the agent's **role name** in the team (for example `lead`, `backend`, `reviewer`): each of the 11 roles has a fixed name and face, so every device shows the same. A `gate` role (a standing test-gate worker) is **Vera**, with the same face as the spare Lime. An agent whose name is not in that list gets a plain name and one of four spare faces, always the same one for the same name. The faces are fixed art and not generated from your data.
- **Status only from herdr.** A card says what herdr reports: Working, Available, Finished, or Waiting for input (approval or answer). A progress bar shows only counts the agent reported itself (`herdr-queue progress`); there is no estimate of a finish time. There is no "Error" status, because herdr reports none. **Waiting** and **Paused** come from what agents declared and from the quota guard.
- **Who takes the top card.** A **blocked** agent of any role always shows its approval request and only the terminal link. Of the other agents only the **lead** can: when it finished within the last 10 minutes, when its last message ends with a question (it holds until the lead works again), or when it asked on purpose with `herdr-queue ask`. A finished worker never becomes a request card. In a session that is not a team the older rule holds: any blocked or recently finished agent can.
- **Current assignment.** It comes from the records of the [worker queue](Worker-queue.md#assignments) (`assign`, or `add` with a title). Without a record the card shows no task title: nothing is invented. When the agent's pane was restarted after the brief was sent, the task is not shown.
- **Handoffs.** A handoff with a task name is exact only when it comes from a queue record. A message from one agent to another is shown as "sent a message", without a task and without its text. The messages come from the same files as the [Activity page](Work-timeline.md).
- **Waiting for.** "Waiting for <name>" appears only when an agent **declared** it with `herdr-queue waiting-for` (see [Worker queue](Worker-queue.md#what-an-agent-waits-for)). The tile says **Waiting**; on whom is in the drawer and in **Live collaboration**. It is hidden while the agent is working and after 6 hours. The drawer lists it under **Dependencies** ("None declared" otherwise).
- **Messages between agents** are read from the pi session files of the agents (the same source as the [Activity page](Work-timeline.md)), for pi agents of host sessions only. A message is **confirmed** only when the sender's own session file records it as sent to that agent and the receiver's file records it as received. That says the two files agree. It is **not** authentication: a process of your user can write both files. The room therefore says "confirmed" and never "verified", and only a confirmed message from the lead can appear as "Latest message from <lead>" on a card. The names in messages are claims: the relay maps `<session>.<role>` to the one agent with that role name and shows the raw name when it cannot.
- **Text is text.** Everything herdr or an agent wrote is shown as text and never as HTML. Messages and replies written in markdown are **displayed formatted**: **bold**, *italic*, `code`, code blocks, lists, quotes, headings and tables (in the conversations page, the drawer, the request card and the Reply dialog); one-line previews show the same words without the marks. A web link (`http` or `https`) is clickable and opens in a new tab; it always shows its real address, and a markdown link shows its text followed by that address in brackets. It stays plain text in a folded message (until **Show all**), in a table cell, in the Reply dialog and in one-line previews, and when it is not safe to open: another scheme, a user name or password in it, hidden characters, the relay's own address, or an address that may have been cut short. Images and HTML stay plain text; a picture you attached shows as its `picture: <path>` text, not as an image.

## See also

- [Managing your team](Managing-your-team.md)
- [Replying to agents](Replying-to-agents.md#in-the-team-room)
- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Worker queue](Worker-queue.md)
- [Activity (work timeline)](Work-timeline.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#team-room)
- [Security model](Security-model.md)
