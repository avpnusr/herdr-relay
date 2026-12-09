# Sessions and the pane grid

> Find your way through sessions, tabs and panes, put your sessions in your own order and rename a tab.

## What it is

herdr organizes work as **sessions**. A [session](Home.md#session) has **spaces** (herdr calls them workspaces), a [space](Home.md#space) has **tabs**, and a [tab](Home.md#tab) has one or more **panes**. A [pane](Home.md#pane) is a terminal; if an agent runs in it, the pane has an [agent state](Home.md#agent-states).

The sidebar on the left lists all of this. The main area shows the tab you picked: a **grid** of the panes of that tab, laid out like herdr lays them out.

![Two sessions in the sidebar; the row menu of one of them offers Stop](../screenshots/sessions-desktop.png)

## How to use it

**Pick a session, a space and a tab**

1. In the sidebar, tap a session under **sessions**. The app opens its **lead tab**, the tab with the [lead agent](Home.md#agent-lead-and-worker). A session without a lead follows the tab herdr has in focus.
2. Under **spaces** pick a space. Each row says how many tabs it has.
3. Use the tab strip above the terminals to switch tabs.
4. Under **agents** you see every agent of the session, one row each. **grouped** sorts them by space, **flat** shows one list with "space · tab" as the title. Plain shells are not listed.
5. Tap an agent row to open its tab with that pane in focus.

**Read the state dots**

| Dot | Meaning |
|---|---|
| `working` | The agent is busy. |
| `blocked` | The agent waits for an approval or an answer in the terminal. |
| `done` | The agent finished and waits for you. |
| `idle` | The agent waits at its own input line. |
| `unknown` | herdr reports no state for this pane. |

A session row shows a small number when agents of that session are blocked. The agents list puts **blocked** agents first, then agents that **finished in the last 10 minutes** (newest first), then the rest. That is the "needs you" list: only a finish this browser actually saw counts, so opening the app never fills it with old work.

**Work with the pane grid**

1. A tab with several panes shows a grid of cells. Every cell has a slim header: state dot and pill, title, working directory, a size chip and the buttons.
2. **Zoom** (or the key `z` for the focused pane; on a desktop, in a tab with two or more panes) shows one pane big. **← Back to tab layout** returns.
3. **History** opens the last 3000 lines of the pane (see [Terminals: reading, control and history](Terminals-fill-and-control.md)).
4. **Reply** opens the reply box (see [Replying to agents](Replying-to-agents.md)).
5. On a narrow screen (below 720 px) you get one pane per screen and chips to switch between the panes.

**Change the order of your sessions**

1. In the **sessions** header tap **Reorder** (the link appears only with two or more sessions). Every row gets **▲** and **▼** buttons.
2. Move the sessions where you want them. There is no dragging in this version.
3. Tap **Done** to leave the mode. **Reset** goes back to the automatic order.

**Rename a tab**

1. Select the tab. The **active** tab has a **✎** button; on a desktop a double click on its name does the same.
2. Type the new name in the field that opens in the tab strip.
3. **Enter** or **✓** saves; **Esc** or **✕** cancels.

## Good to know

- **Only four panes are live at once.** The status bar shows `streams n/4`. Panes beyond that show "No live stream (4 panes are live at most)." with a **Go live** button, which swaps that pane in for the one you used least recently.
- **Pane sizes.** On a desktop each cell is the real size of its pane ([fill mode](Home.md#fill-mode)). The fallback tail view, the size chip (`V of N rows`) and the `cursor hidden above` chip are explained in [Terminals: reading, control and history](Terminals-fill-and-control.md#the-tail-view-fill-mode-off).
- **Session order is shared.** It is stored on the server, so all your devices show it. With an order set it wins completely: a blocked session no longer floats to the top (its badge still shows the wait). New sessions come after the listed ones, sorted by name. `#/` opens the first running session in your order. With two devices the last write wins. The automatic order is blocked sessions first, then running ones, then by name.
- **Renaming** changes herdr's own tab label: it shows on the herdr screen, in the agents and in every browser. Names are at most 40 characters; invisible and control characters are removed and runs of spaces become one. Two tabs of the **same session** cannot share a name (case is ignored); other sessions may reuse it.
- **The field stays open until herdr answers.** A refusal shows its reason next to the field. If nothing comes back within 12 seconds you see "Not confirmed: check the tab". The tab may have been renamed anyway, so look at it before you try again.
- **Scripts that find tabs by name break** when you rename such a tab. Rename those tabs on purpose only.
- **A session row has a state too**: `running`, `stopped`, `incompatible` or `disconnected`. Only a running session opens; the `⋯` menu of a row offers Stop, Start or Delete (see [New sessions and teams](New-sessions-and-teams.md)).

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
