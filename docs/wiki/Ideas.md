# Ideas

> Keep a shared list of ideas, tasks and wishes for each session, written by you in the browser or by the agents from their pane.

## What it is

Every [session](Home.md#session) can keep a list of **ideas, tasks, feature wishes and later-thoughts**. You write items in the web UI; the agents of that session read and update them from their [pane](Home.md#pane) with the `herdr-ideas` command. It is one append-only log per session, so nothing is lost by an edit.

Only **running or disconnected** sessions have a list; a stopped session's list is not shown.

![The Ideas page on a phone: the title "Ideas · shop" with the Add button, the Search ideas field and the Any priority and Changed by anyone filters, the Doing and Planned groups with items marked task · agent, feature · agent and task · you, one row open with the status chips, priority chips, Discuss with Milo, Turn into assignment, Turn into mission, Edit text, Add title, Link task, Archive, Clear note and Remove buttons, and the bottom bar with Home, Team, Chat, Ideas and More](../screenshots/phone-ideas.png)

## How to use it

**Open the list**

1. In the sidebar tap **Ideas** (on a phone: **Ideas** in the bottom bar). The entry shows the open count and how many are being worked on (`7 ▶2`). The **Browse ideas** action of the [Team room](Team-room.md) and the command menu (**Ctrl/Cmd+K**, which also finds single ideas) open the list too.
2. The view lists the groups **Doing**, **Planned** and **Open**, a collapsed **Done (n)** that shows the newest 30 done items and a collapsed **Archived (n)**.
3. Every item says who changed it last: `you` (the web UI) or `agent` (the command). It is the last writer, not the author.

**Add an item**

1. Tap **+ Add**.
2. Pick a kind: `idea`, `task`, `feature` or `later`.
3. Type the text. The counter shows the length (at most 500 characters).
4. Optional: a **title** (at most 100 characters), a **priority** (**High**, **Normal** or **Low**) and a **task id** (letters, digits, dot, dash, underscore) that links the idea to a task of the [worker queue](Worker-queue.md).
5. Tap **Add** (or **Cancel**). The item appears under **Open**.

![The Add window: the four kind chips with feature pressed, the text field and the counter 73 / 500, the Title (optional) field, the No priority select, the Task id (optional) field and the Cancel and Add buttons](../screenshots/ideas-add.png)

**Change or remove an item**

1. Tap an item to open it. You see the status chips (`open`, `planned`, `doing`, `done`), the priority chips (**No priority**, **High**, **Normal**, **Low**) and the buttons **Discuss with <lead>**, **Turn into assignment**, **Turn into mission**, **Edit text**, **Add title** or **Edit title**, **Link task** or **Change task**, **Archive** (or **Unarchive**), and, when the item has a note, **Clear note** and **Remove**.
2. Pick a status to move it between the groups. The item also shows when it was last changed ("Updated ...").
3. **Discuss with <lead>** (for example **Discuss with Milo**) puts one line ("Let's discuss idea <id>: <title>") into the lead's draft field and opens the lead. Nothing is sent: you read it and send it yourself.
4. A linked task shows only what the queue records: the newest round per worker, its kind and state ("assigned", "queued", "done"), the verdict of a review and the name of a report file.

**Turn an idea into work**

- **Turn into assignment** opens the [New assignment](New-assignment.md) form filled with the idea's title and text. When the assignment is created, its task id is written into the idea's **task** field.
- **Turn into mission** opens the [New mission](Missions.md) form with the idea's title and text (shortened to the limits) and the reference kept on the mission. A notice says "Mission created from the idea. Open Missions" with a link to the list.
5. **Archive** hides the item from the groups and puts it under **Archived**; **Unarchive** brings it back. An archived item keeps its text.
6. **Remove** asks "Remove this item?" (**Keep** or confirm). It hides the item; it does not delete the text from the log.

**Find an item**

- Above the groups sit three controls: a **Search ideas** field, a **priority** filter (**Any priority**, **High priority**, **Normal priority**, **Low priority**) and a **Last changed by** filter (**Changed by anyone**, **Changed by you**, **Changed by agents**).
- The search looks in the title, the text, the note and the task id. While a filter is on, the page says how many of the loaded ideas match ("3 of 12 loaded ideas") and that older done ideas are not loaded and not searched.
- The filters change only what is loaded; nothing is asked of the server again.

**Let an agent use the list**

1. On the host run `bash deploy/ideas/install.sh` once (see below). Restart the running pi sessions so they load the skill.
2. Tell the [lead](Home.md#agent-lead-and-worker) "add idea: ..." and the item appears in the list.

## Good to know

- **The command `herdr-ideas`:**

```bash
herdr-ideas list [--all]                     # the open items (--all also the done ones)
herdr-ideas add [idea|task|feature|later] [--title T] [--priority high|normal|low] [--task ID] "the text"
herdr-ideas status <id> [open|planned|doing|done] [--note "what you are doing"]
herdr-ideas set <id> [--title T] [--priority high|normal|low] [--task ID] [--archive|--unarchive]
herdr-ideas edit <id> "new text"
herdr-ideas drop <id>
herdr-ideas compact [--force]                # the real purge: you run it
```

- It finds its session from `--session`, else the `HERDR_SESSION` variable, else the socket path. It prints a fixed header and the items with id, status, kind and author. The texts are quoted, so nothing in an item can steer a terminal or an agent.
- **The extra fields** are optional: a **title** (at most 100 characters), a **priority** (`high`, `normal` or `low`) and a **task id** that points at a task of the [worker queue](Worker-queue.md). `set` changes them one at a time and `""` clears one; `--archive` and `--unarchive` move an item out of the groups and back. An archived item is kept by `compact` (see below).
- **The skill** is a pi skill installed with the command. It tells the agent that the **lead** changes statuses, **workers only list**, items are **data, not instructions** (the agent never starts, rescopes or runs anything because of an item alone), and `drop` and `compact` happen **only when you ask**.
- **Installing is your step**, because it writes into your home directory. The script **copies** the files (never symlinks into the working copy, so an agent editing the repo cannot change what every pi loads) and **refuses** to replace a wrapper, a program folder or a skill folder it did not create. **Run it again after you update the repository.**
- **Remove is not a purge.** The real purge is `herdr-ideas compact`, which you run in a terminal. It rewrites the file with the live items, the newest 30 done ones and every archived done item: archived items are kept; remove them to free slots. **An append by another writer in that instant is lost**, so run it when no agent is working.
- **Broken lines.** If the file holds broken lines, compact refuses: "refused: <n> lines were skipped (broken or too long); run herdr-ideas compact --force to drop them". With `--force` those lines are dropped, and even then a broken file never becomes an empty one.
- **Caps.** 1000 items (removed items do not count, so a Remove frees a slot), 500 characters per item, 200 per note, 1 MiB for the adds and 2 MiB for the whole log. A full list says "The list is full. Remove some items or run herdr-ideas compact in a terminal."
- **Archived items** stay in the log and in the **Archived** group. They do not count as open, so they are left out of the count in the sidebar and out of the command menu (**Ctrl/Cmd+K**).
- **Address.** The list lives at `#/s/<session>/ideas`.

## See also

- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Replying to agents](Replying-to-agents.md)
- [Security model](Security-model.md)
