# Sessions and the pane grid

> Find your way through sessions, tabs and panes, put your sessions in your own order and rename a tab.

## What it is

herdr organizes work as **sessions**. A [session](Home.md#session) has **spaces** (herdr calls them workspaces), a [space](Home.md#space) has **tabs**, and a [tab](Home.md#tab) has one or more **panes**. A [pane](Home.md#pane) is a terminal; if an agent runs in it, the pane has an [agent state](Home.md#agent-states).

The [Home page](Home-page.md) and the sidebar on the left list all sessions. A session opens on its [Team room](Team-room.md); the **Terminals** entry of the sidebar opens the terminals page, where the main area shows the tab you picked: a **grid** of the panes of that tab, laid out like herdr lays them out. The terminals are dark in every [palette](Settings-palettes-and-backgrounds.md#how-to-use-it). Above the panes sits the top bar: the session switcher on the left, the search button next to it and the usage rings on the right.

![The Terminals page of the session shop: the sidebar with Home, the sessions, the workspace entries (Team room, Missions, Conversations, Worker queue, Deliverables, Ideas, Activity) and the spaces, the top bar with the session switcher, the search button and four usage rings (Claude, Ollama, Radius, OpenAI), and a grid of four panes whose headers show working, blocked, done and idle](../screenshots/grid-desktop.png)

The **⋯** menu of a session row opens over the list instead of pushing it down; a running session offers **Stop**.

![The sidebar with the ⋯ menu of the session docs open, showing its Change icon… button, red Stop docs… button and working directory, and the Terminals page of the same session with two panes: the lead working and the writer finished](../screenshots/sessions-desktop.png)

## How to use it

**Pick a session, a space and a tab**

1. In the sidebar, tap a session under **sessions**. The app opens its [Team room](Team-room.md). Tap **Terminals** (at the foot of the sidebar, in the drawer on a phone) to open the **lead tab**, the tab with the [lead agent](Home.md#agent-lead-and-worker). A session without a lead follows the tab herdr has in focus.
2. Under **spaces** pick a space. Each row says how many tabs it has. The section is hidden while the session has exactly one space, named like the session: there is nothing to choose then.
3. Use the tab strip above the terminals to switch tabs.
4. Under **My team** every agent of the session gets **one line**: its face, its name, its role and its state. The arrow at the right of the section head folds the list away.
5. Tap an agent row to open that agent in the [Team room](Team-room.md).
6. Open the **⋯** menu of a session row for its actions (**Stop**, **Start** or **Delete**) and, when its panes recorded working directories, **Working directory**: the distinct recorded directories, the lead's first, at most three and then **+N more**. A long path is cut from the front so the end that names the project stays visible. It is read-only.

**Find a session or a page without the sidebar**

1. Press **Ctrl** (or **Cmd**) with **K**, or tap the **search** button in the top bar. A search field opens with the hint "Search or jump to…".
2. Type a few letters. The menu offers the actions (**New session**, **New assignment**, **Settings**, **Usage & budget**, **Diagnostics**, **Sign out**, and when the selected session has them **Open latest review** and **Show model assignments**), the pages (**Home**, **Team room**, **Missions**, **Conversations**, **Worker queue**, **Deliverables**, **Ideas**, **Activity**) and further down the sessions, the agents of the open session, its recorded **Assignments**, its **Reports**, its **Bookmarks**, the settings tabs and the ideas of that session. **Open latest review** opens the **Reports** list of the Worker queue when that review has a report file, otherwise the Worker queue. **Show model assignments** opens **Model overview** in the Team room and leaves Focus Mode. **Bookmarked message: <agent>** opens that agent's drawer at the saved row.
3. The arrow keys move, **Enter** opens the chosen entry, **Esc** closes the menu.

![The command menu: the search field "Search or jump to…" above the two groups ACTIONS (New session, New assignment, Settings, Usage & budget, Diagnostics, Open latest review, Show model assignments, Sign out) and PAGES (Home, Team room, and the top of Missions below the scroll), with the Team room behind it](../screenshots/command-menu.png)

**Read the state dots**

| Dot | Meaning | Age |
|---|---|---|
| `working` | The agent is busy. | shown |
| `blocked` | The agent waits for an approval or an answer in the terminal. | shown |
| `done` | The agent finished and waits for you. | shown |
| `idle` | The agent waits at its own input line. | not shown |
| `unknown` | herdr reports no state for this pane. | not shown |

The dot in front of a **running session** shows its agents at a glance: **filled orange** when any agent is blocked, **filled blue** when any agent is working (and none is blocked), **filled green** otherwise (every agent idle or finished, or no agents). A stopped session keeps its hollow dot, and a session whose link was lost keeps its own warning dot. A session row also shows a small number when agents of that session are blocked. After the name of a **blocked**, **done** or **working** agent the row shows a small age: how long the agent has been in that state ("now", "12 min", "2 h 5 min"). The age is there as soon as the server knows the time; until then the row shows none.

The **needs you** list is the hero of the [Team room](Team-room.md): a question the lead asked you comes first, then the **blocked** agents, then the ones that **finished in the last 10 minutes** (newest first). The times come from the server, so every device shows the same list and a reload does not change it.

**Work with the pane grid**

1. A tab with several panes shows a grid of cells. Every cell has a slim header: state dot and pill, the title, **Take control** and the buttons.
2. The working directory, the rows chip and **Zoom** live in the **⋯** menu at the end of the header (a small menu that a click or **Escape** closes). **Zoom** (also a double click on the bare header, or the key `z` for the focused pane; on a desktop, in a tab with two or more panes) shows one pane big. **← Back to tab layout** in the same menu returns.
3. **History** opens a read-only view of the pane's recent output, for a `pi` agent as a conversation (see [Terminals: reading, control and history](Terminals-fill-and-control.md)).
4. **Reply** opens the reply box (see [Replying to agents](Replying-to-agents.md)). It is the one bright button of a pane, and only while the agent is `blocked` or `done`, because that is when it is the likely next step. **Take control** stays a quiet button next to it.
5. On a narrow screen (below 720 px) you get one pane per screen and chips to switch between the panes. The header then does not repeat the name and state that the chips above already show.

![The ⋯ menu of the pane tests, open: the working directory, the rows chip of the tail view (18 rows) and the Zoom button](../screenshots/pane-menu.png)

**Change the order of your sessions**

1. In the **sessions** header tap **Reorder** (the link appears only with two or more sessions). Every row gets **▲** and **▼** buttons.
2. Move the sessions where you want them. There is no dragging in this version.
3. Tap **Done** to leave the mode. **Reset** goes back to the automatic order.

**Rename a tab**

1. Select the tab. The **active** tab has a **✎** button; on a desktop a double click on its name does the same.
2. Type the new name in the field that opens in the tab strip.
3. **Enter** or **✓** saves; **Esc** or **✕** cancels.

## Good to know

- **Only four panes are live at once.** Panes beyond that show "No live stream (4 panes are live at most)." with a **Go live** button, which swaps that pane in for the one you used least recently.
- **Pane sizes.** On every device each filled cell is the real size of its pane ([fill mode](Home.md#fill-mode)); that includes phones, tablets and narrow windows. The fallback tail view, the size chip (`V of N rows`) and the `cursor hidden above` chip are explained in [Terminals: reading, control and history](Terminals-fill-and-control.md#the-tail-view-fill-mode-off).
- **Session order is shared.** It is stored on the server, so all your devices show it. With an order set it wins completely: a blocked session no longer floats to the top (its badge still shows the wait). New sessions come after the listed ones, sorted by name. `#/` opens the [Home page](Home-page.md), which lists the sessions in that order. With two devices the last write wins. The automatic order is blocked sessions first, then running ones, then by name.
- **Renaming** changes herdr's own tab label: it shows on the herdr screen, in the agents and in every browser. Names are at most 40 characters; invisible and control characters are removed and runs of spaces become one. Two tabs of the **same session** cannot share a name (case is ignored); other sessions may reuse it.
- **The field stays open until herdr answers.** A refusal shows its reason next to the field. If nothing comes back within 12 seconds you see "Not confirmed: check the tab". The tab may have been renamed anyway, so look at it before you try again.
- **Scripts that find tabs by name break** when you rename such a tab. Rename those tabs on purpose only.
- **A session row has a state too**: `running`, `stopped`, `incompatible` or `disconnected`. A running or disconnected session has a link into its room; a stopped or incompatible one does not. The `⋯` menu of a row offers Stop, Start or Delete, plus **Working directory** when known, and opens over the list instead of pushing it down (see [New sessions and teams](New-sessions-and-teams.md)).
- **Working directory** is read-only text from the session tree: the distinct current working directories of its panes, cleaned and shown as written. An agent controls its own working directory, so a changed directory shows what the pane reported, not a folder the web UI checked. A path longer than 160 characters is cut at the front and keeps its end.
- **The foot of the sidebar** holds **Usage & budget**, **Settings**, **Diagnostics**, **Terminals**, the connection and your account with your avatar (**Edit profile**, **Log out**, **Log out all browsers**). They stay there while the list above scrolls; on a phone drawer they are always on screen. The **Activity** page (the work timeline) is one of the workspace entries above them.

## Settings

| What | Where | Default |
|---|---|---|
| Order of the sessions | Sidebar, **Reorder** | automatic |
| Sidebar width | Drag the edge of the sidebar | per device, kept in the browser |

## See also

- [Terminals: reading, control and history](Terminals-fill-and-control.md)
- [Replying to agents](Replying-to-agents.md)
- [New sessions and teams](New-sessions-and-teams.md)
- [Ideas](Ideas.md)
