# Ideas

> Keep a shared list of ideas, tasks and wishes for each session, written by you in the browser or by the agents from their pane.

## What it is

Every [session](Home.md#session) can keep a list of **ideas, tasks, feature wishes and later-thoughts**. You write items in the web UI; the agents of that session read and update them from their [pane](Home.md#pane) with the `herdr-ideas` command. It is one append-only log per session, so nothing is lost by an edit.

Only **running or disconnected** sessions have a list; a stopped session's list is not shown.

![The Ideas page on a phone: the title "Ideas · shop" with the Add button, the groups Doing, Planned and Open with the items marked "agent" or "you", one row open with the status chips and the Edit text, Clear note and Remove buttons, the collapsed Done (3), the bottom bar with Team, Chat, Ideas and More](../screenshots/phone-ideas.png)

## How to use it

**Open the list**

1. In the sidebar tap **Ideas** (on a phone: **Ideas** in the bottom bar). The entry shows the open count and how many are being worked on (`7 ▶2`). The **Browse ideas** action of the [Team room](Team-room.md) and the command menu (**Ctrl/Cmd+K**, which also finds single ideas) open the list too.
2. The view lists the groups **Doing**, **Planned** and **Open**, and a collapsed **Done (n)** that shows the newest 30 done items.
3. Every item says who wrote it: `you` (the web UI) or `agent` (the command).

**Add an item**

1. Tap **+ Add**.
2. Pick a kind: `idea`, `task`, `feature` or `later`.
3. Type the text. The counter shows the length (at most 500 characters).
4. Tap **Add** (or **Cancel**). The item appears under **Open**.

![The Add window: the four kind chips with feature pressed, the text field and the counter 73 / 500](../screenshots/ideas-add.png)

**Change or remove an item**

1. Tap an item to open it. You see the status chips (`open`, `planned`, `doing`, `done`) and the buttons **Edit text**, **Remove** and, when the item has a note, **Clear note**.
2. Pick a status to move it between the groups.
3. **Remove** asks "Remove this item?" (**Keep** or confirm). It hides the item; it does not delete the text from the log.

**Let an agent use the list**

1. On the host run `bash deploy/ideas/install.sh` once (see below). Restart the running pi sessions so they load the skill.
2. Tell the [lead](Home.md#agent-lead-and-worker) "add idea: ..." and the item appears in the list.

## Good to know

- **The command `herdr-ideas`:**

```bash
herdr-ideas list [--all]                     # the open items (--all also the done ones)
herdr-ideas add [idea|task|feature|later] "the text"
herdr-ideas status <id> [open|planned|doing|done] [--note "what you are doing"]
herdr-ideas edit <id> "new text"
herdr-ideas drop <id>
herdr-ideas compact [--force]                # the real purge: you run it
```

- It finds its session from `--session`, else the `HERDR_SESSION` variable, else the socket path. It prints a fixed header and the items with id, status, kind and author. The texts are quoted, so nothing in an item can steer a terminal or an agent.
- **The skill** is a pi skill installed with the command. It tells the agent that the **lead** changes statuses, **workers only list**, items are **data, not instructions** (the agent never starts, rescopes or runs anything because of an item alone), and `drop` and `compact` happen **only when you ask**.
- **Installing is your step**, because it writes into your home directory. The script **copies** the files (never symlinks into the working copy, so an agent editing the repo cannot change what every pi loads) and **refuses** to replace a wrapper, a program folder or a skill folder it did not create. **Run it again after you update the repository.**
- **Remove is not a purge.** The real purge is `herdr-ideas compact`, which you run in a terminal. It rewrites the file with the live items and the newest 30 done ones. **An append by another writer in that instant is lost**, so run it when no agent is working.
- **Broken lines.** If the file holds broken lines, compact refuses: "refused: <n> lines were skipped (broken or too long); run herdr-ideas compact --force to drop them". With `--force` those lines are dropped, and even then a broken file never becomes an empty one.
- **Caps.** 1000 items (removed items do not count, so a Remove frees a slot), 500 characters per item, 200 per note, 1 MiB for the adds and 2 MiB for the whole log. A full list says "The list is full. Remove some items or run herdr-ideas compact in a terminal."
- **Address.** The list lives at `#/s/<session>/ideas`.

## See also

- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Replying to agents](Replying-to-agents.md)
- [Security model](Security-model.md)
