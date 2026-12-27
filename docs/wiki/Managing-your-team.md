# Managing your team

> Add, edit, copy and remove the agents of a running team from the browser.

## What it is

The **My team** list in the sidebar shows the lead and one row per member. From it you change who is in the team and what each one is told to do. An agent that is not running is still listed, marked **Joining**, **Leaving** or **Offline**.

This needs the same setup as [starting a team](New-sessions-and-teams.md) (`teamSetupDir`) and a session on the host. When your team cannot be changed, the **+** button says why.

![The Team room of a demo session with the menu of one row in My team open: Open details, Send message, Assign a task, Edit team member, Change model, Duplicate team member, Save as template and Remove from team](../screenshots/team-member-menu.png)

## How to use it

**Once, for a team that is already running**

1. After you install or update Relay: run `bash deploy/queue/install.sh` first (an older `herdr-queue` can lose a line when the new server rotates the queue log), then `scripts/deploy-team-setup.sh`, restart the Relay service, then run `bash deploy/quota-guard/install.sh`.
2. Open the **⋯** menu of **My team** and tap **Activate for this team**. Relay types `/reload` into the agents that are free and tells you who got it.
3. An agent listed as **Waiting** is busy, has unsent text in its terminal or is not running. When it is free, activate again or type `/reload` in its terminal. **Read-only agents** need a relaunch for the `hand_in` tool: `/reload` keeps their old `--tools` list. Relaunch the agent with the team script (or start the team again); in a container team the tool is not available and the lead closes their tasks ([Worker queue](Worker-queue.md#assignments)).

Run step 2 again after every update of the extension; read-only agents need a relaunch as noted in step 3.

**Add a member**

1. Tap **+** (**Add team member**) in the **My team** header.
2. Pick a **specialist**, one of **My templates**, or **Custom worker** to start from scratch.
3. Set the name, face, role, an optional description, the model and the **Role instructions** (up to 16,000 characters).
4. Tick **Save as reusable template** if you want it again.
5. Tap **Add to team**. You can close the window; the start goes on.

![The Add team member window: the list of built-in specialists on the left, and the form with name, role, avatar, description, model and role instructions](../screenshots/team-add-member.png)

A session with a single pi agent and no team yet works too: that agent becomes the lead. A team holds 24 members and the lead.

**Add specialists while you start a team**

In [New session](New-sessions-and-teams.md), choose **Team**. Under **More specialists**, tick built-in specialists or your own templates, with or without a size preset. They join after the others. **Use one model for all N…** also applies to the chosen specialists; without it each specialist keeps its own template model, and if that model is not in pi's list the specialist is not added. If one does not join, the result says why and offers **Try again**, which lets you choose another model for a specialist whose model was not in pi's list. This is not offered for a team in a container.

**Edit a member**

1. Open the **⋯** menu of the member's row and tap **Edit team member** (or **Change model**).
2. Change the name, face, role, description, instructions or model, then save.

New instructions apply with the member's **next task**. A working agent changes its model after the current task. A rename changes what you see; the agent keeps the internal name that the [worker queue](Worker-queue.md) and intercom use.

For the lead you can change only the name, face and model.

**Copy a member**

**Duplicate team member** fills the add form with the role and instructions of an existing member. History and tasks are not copied.

**Templates**

**Manage templates** (in the **⋯** menu of **My team**, or in the add window) lets you write, edit, duplicate and delete your templates, up to 40. **Save as template** in a member's menu makes one from that member. A template is a starting point: changing or deleting it never changes a member.

**Reorder**

The **⋯** menu of **My team** has **Reorder team** (up and down buttons, and a drag handle on each member row for the pointer) and sorting by name, role or activity.

**Remove a member**

1. Choose **Remove from team** in the member's menu. The window shows what the member holds: open work, waiting briefs, who waits for it.
2. A member that is free with nothing open or waiting is removed when you confirm. Relay quits its pi and closes its pane. The removal is refused, with the reason, while a program is still running in the member's terminal or there is unsent text in it; finish or clear that work, then try again.
3. Open work blocks the removal. Choose **Finish current work first**: the member is **Leaving**, gets nothing new, and is removed once it has been free with nothing open or waiting for about a minute. **Cancel removal** takes that back.
4. Briefs still waiting in the queue can be moved to another member that may write. **Draft a reassign request** puts a message into the lead's message box; you decide whether to send it.
5. An **Offline** member can be removed. Move its waiting briefs first; work it had started stays recorded under its name.

The lead cannot be removed. **Team history** (same **⋯** menu) lists who left and shows their conversation, read only. Joins, changes and departures also appear on the [Activity page](Work-timeline.md).

**Restart a member whose pi ended**

When a member's pane is still there but pi is not running in it, its menu has **Restart**. It starts pi again in that pane and keeps the conversation. If the pane is gone, remove the member and add a new one.

**When the model differs**

The member's drawer shows **Model differs: running …, configured …** (or **set to …** when the model was only reported and no reply has come from it yet). Open it and choose **Switch to configured model**, **Keep current and save it** or **Choose another model**. The reason line comes only from a recorded switch: **You switched it here at …**, **Fell back after an error at …**, or **Changed outside Herdr Relay.** (a change made outside Relay, such as in the terminal; Relay does not know why it happened). With no recorded switch for the running model, there is no reason line.

## Good to know

**Status words**

- **Working**, **Waiting**, **Waiting for input** and **Blocked** (a quota pause) say what holds the agent.
- **Finished** shows for 10 minutes after an agent finished. Then it reads **Available**. After a restart of the Relay service the time is unknown, so it reads Available at once.
- **Assigned, not started** means a task is recorded but the agent is not working on it.

**After a herdr restart**

With the Relay service running, the agents come back with their conversation, name, model and role instructions. An agent that Relay can recognise neither by its name nor by its conversation file stays unconnected: it has no role text and **all tools**, also if it was read only. Check the team list after a restart.

**Limits**

- The lead's instructions are the team's `lead.md`. You cannot edit them here, nor anyone's thinking level or tools. A change of the lead's model counts for the running session only.
- A lead you started yourself gets the team rule files only when its pi name is `<session>.lead`. Otherwise it learns only who is in the team.
- A model change made in the terminal shows **Changed outside Herdr Relay.**; Relay does not know why it happened.
- Teams in a container, and teams started with the small script (`herdr-team-small.sh`), cannot be changed here.
- An agent in the team that the team script does not know can get a name, face, role and description, but Relay does not manage its instructions or model, restart it, remove it or queue work for it.
- The **Completed …** line under an available member's status comes only from a recorded, finished assignment in the worker queue; without a queue record there is no line.
- **Role instructions: in use** in the agent's details means the instructions are in its prompt, not that the model follows them; nobody can prove the model follows them.
- With models of the `anthropic` or `openai-codex` providers, changed instructions reach a running agent as a correction on top of the old text, until the conversation is compacted.
- Changes reach an agent in the middle of a run at its next run.
- A member that is stuck and never becomes free cannot be removed here. Answer it or stop it in its terminal first.
- At most 30 team changes per hour. The running-agent cap (`teamAgentCap`) counts too.
- Old `teams/<session>.old-<time>/` folders in `~/.local/share/herdr-webui/` keep the role texts you typed. Relay never removes them.
- Agents with a shell run as your user and can edit the team's files. Role instructions and "read only" are not a security boundary.

## See also

- [Team room](Team-room.md)
- [New sessions and teams](New-sessions-and-teams.md)
- [Worker queue](Worker-queue.md)
