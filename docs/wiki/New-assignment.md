# New assignment

> Hand work to the lead or straight to teammates from the browser: a title, a brief, a priority, an optional mission and reviewer, and your approval.

## What it is

An **assignment** is one piece of work that the team records: a title, the brief, who does it and its state. The browser writes it into the session's work log (`.herdr-team/briefs/<task>.md` for the brief) and queues it for the chosen agents. Without a recorded assignment the [Team room](Team-room.md) shows no task title: the assignment records are what the Team room, [Missions](Missions.md), [Deliverables](Deliverables.md), the [Worker queue](Worker-queue.md#the-queue-screen) and the [Activity page](Work-timeline.md) read.

Assignments work in a **running session with a team folder**. A session without a team folder and a [container session](Container-sessions.md) refuse them. The page itself calls no model; the agents do the work. The agents hand in with the `herdr-queue` command: install it with `bash deploy/queue/install.sh` (the Ideas step of the [setup wizard](Setup-wizard.md) includes it). Without it the form says so and nothing can be assigned.

## How to use it

**Open it**

- **New assignment** in the header of the [Team room](Team-room.md) (on a phone too).
- **Assign a task** in the menu of a teammate: the **⋯** menu of a row in **My team** in the sidebar, or the actions of that agent's drawer. The teammate is preselected.
- **Turn into assignment** on an item of [Ideas](Ideas.md): the idea's title and text fill the form and the assignment is linked to the idea.
- **New assignment** on a [Mission](Missions.md): the mission is preselected.
- **Ctrl/Cmd+K**: **New assignment** in the command menu.

**Fill the form**

1. **What should the team accomplish?** is required. All the free text of the form together is limited to 64,000 characters. **Load a text file…** under the field reads a `.md`, `.markdown` or `.txt` file into it: into an empty field as it is, otherwise after a blank line below your own text. The file is read in the browser and stays visible and editable there; nothing is sent before **Assign task**. It has to be UTF-8 text without control or hidden characters (zero width space, direction overrides, tag characters) and has to fit under the limit, otherwise a line says why and the field stays as it was.
2. **Assign to** picks who receives it:
   - **Let <lead> coordinate** (default): the lead receives the assignment and decides who does what. When the lead is working and **Start** is **Immediately**, the form asks first: "<lead> is working. Send it into the running turn?" with **Back**, **Queue instead** and **Send into the running turn**. **Queue instead** submits the same draft without steering the running turn: the queue delivers it when the turn ends, and a note says "Queue instead: <lead> gets it when this turn ends." A message into a running turn is not held until the next step.
   - **Choose teammates**: pick one or more teammates directly; each gets their own part. Each teammate pill shows the face and name, with a short line while the teammate is busy or offline (or why they cannot be picked); the role and full availability are in the tooltip and read by screen readers. Below the pills, **Say who does what (optional)** opens one optional line **What should <name> do?** per picked teammate for that person's responsibility. A teammate that cannot take work shows why and cannot be picked. A **read-only** member can be picked: with the `hand_in` tool it closes its own assignment (see [Worker queue](Worker-queue.md#assignments)); without the tool (for example in a container team) the lead records its result.
   - With nobody picked the footer says "Nobody is selected yet."
3. **Priority** is **Normal**, **High** or **Low**. **Start** is **Immediately** or **When available**. **Require my approval before closing** is on by default.
4. **Title, expected outcome, mission and more** opens the optional fields:
   - **Title**: left empty, it follows the first line of the text that has a letter or digit, without Markdown heading marks (`# Plan` gives "Plan"); an empty or unusual title is shortened or cleaned, at most 80 characters, and a suggested title cut at the limit ends on a whole word.
   - **Expected outcome** and **Additional instructions**: optional text for the worker.
   - **Mission**: no mission, an active mission, or **New mission…** with its name (at most 80 characters; the new mission starts with an objective taken from the text). See [Missions](Missions.md).
   - **Request an independent review** with a **Reviewer** (the lead or a teammate who can take work, never the assignee; the default is the `reviewer` role, else the lead).
5. The footer says who receives it ("Ada receives it.", "Ada and Kit each receive an assignment.", "Milo receives it and decides who does what."). It also shows why the button is off, for example "Describe what the team should accomplish.", "Choose at least one teammate.", "Name the new mission." or "Too long: N of 64000 characters."
6. **Assign task** sends it (**Ctrl/Cmd+Enter** works too). **Cancel** or **Esc** closes it; if you changed something it asks **Discard what you entered?** first (**Keep editing** or **Discard**).

On a phone the dialog is a bottom sheet or full screen. Focus stays inside it, and closing it returns the focus to the button that opened it. If the server refuses, the form keeps everything you entered and shows the reason under it.

![The New assignment dialog over the Guest checkout mission page: the required question filled with a request to verify guest checkout on mobile, Choose teammates picked with Kit, Ada and Pip selected, Say who does what (optional) closed, Priority Normal and Start Immediately, Require my approval before closing ticked, Title, expected outcome, mission and more closed, the footer Kit, Ada and Pip each receive an assignment., and the Cancel and Assign task buttons](../screenshots/new-assignment-dialog.png)

**What happens after the button**

- A record with a task id (`w` and eight characters; one task per teammate) is written, its brief file is saved and the assignment is queued for each target. A long brief (over 40,000 bytes or 1,500 lines) says under its task id to read it to the end. The server sends it to a worker the same way as a command-line brief: as soon as the worker is free, its terminal is visibly empty and nothing holds it. The lead receives it in its own pane.
- On success the dialog closes and a small non-modal status box appears at the bottom of the page: **Recorded for <name>**, with **Open assignment** (opens the assignment row on the queue screen) and **Close**. For several teammates it says **Recorded for N teammates** and links to the first assignment. The box stays until you close it, change the page or make another assignment.
- Under the name (only for one recipient) one line shows the recorded state once the server answers it: **Waiting: <reason>** or **In the queue**, **Delivered to <name>**, **<Name> is working on it**, or the assignment's state label. It never claims "Delivered" while the assignment is still queued; without an answer yet the line is left out. It updates with the live records, not by polling.
- A partial failure keeps the dialog open with the error message under the form, as before.
- The card, the drawer, the [worker queue screen](Worker-queue.md#the-queue-screen), the mission and the [Activity page](Work-timeline.md) show it from then on.
- A new mission chosen in the form exists only once the first assignment has been queued. If the add fails, the mission is not left behind; a retry with the same operation adds it then.
- A retry after a lost answer keeps the operation id, so the work is not queued twice.

**Change or take it back**

A row on a [Missions](Missions.md) page, the [worker queue screen](Worker-queue.md#the-queue-screen) or an agent's drawer opens to show its brief and its actions. Opening it reads the assignment record first ("Reading the assignment…"); if that read fails the row says why and offers **Try again**, and the brief fields stay empty until the record is there. Which buttons it offers depends on the state:

- **Edit** (while queued): change the **Title**, **Description**, **Expected outcome**, **Additional instructions** and **Priority** (**Unchanged**, **High**, **Normal**, **Low**). The brief file and the queue line are both updated. An emptied title or description is left as it is; an emptied expected outcome or instruction clears it. **Save** is off until something changed, and while description, expected outcome and instructions (plus a member's own responsibility) together are over 64,000 characters.
- **Reassign** (while queued): choose the lead or another teammate. A new assignment replaces the old one; the old queued entry is dropped.
- **Cancel** (while queued): drops the queued entry. It asks first.
- **Stop** (once it has been sent): types `Stop <task>, leave the files as they are, then run herdr-queue done <task>` into the agent's pane, if the pane is empty and accepts it. The stop is recorded only after the pane accepted the text. If it is refused, nothing is recorded and the row says **Stop not delivered yet. Try again in a moment.** Stop also works while a spend limit has paused the session.
- **Close without a result** (only when the server sees the agent idle or offline): closes the assignment with no result.
- **Mark as done** (in open, delivered, working or no result; not while queued or stopping): closes the assignment as done for the owner, with no result summary. It asks first. It does **not** stop a working agent: the terminal keeps running, and a summary or report the agent sends with `done` later is not stored. It is **not an approval**: the approval gate is still asked, and a chosen independent reviewer still starts (the review is queued as usual). On a review row it closes the review without a verdict. It is refused while the lead's assignment still has open parts.
- **Assign again** (after a cancel or a close without a result): opens the form prefilled and the new assignment takes the old one's place. If the row's record cannot be read, no form opens and the page says "Nothing was opened."
- **Review result** (when a result is ready for your review or a reviewer requested changes): opens the [deliverable](Deliverables.md).
- **Open <name>** (when the agent is running): opens that agent in the Team room.

**Not editable from the browser**

- An assignment the **lead queued with the command line** keeps the lead's brief: in the browser you can change its title and priority, but not its description or instructions, and it cannot be reassigned. The edit dialog says "The lead queued this one, so its description and instructions cannot be changed here." The reassign dialog says "The lead queued this one, so it cannot be moved to someone else."
- Once an assignment has **started**, the server refuses edits and reassignments: "The work has already started, so it cannot be changed."
- The approval and review settings cannot be changed after creation.

## Good to know

- **Nothing runs by itself from a review verdict.** An independent reviewer's `changes` waits for your click on the result; the reviewer's verdict alone does not queue new paid work. Your own **Request changes** on a deliverable does queue the next version.
- **Your approval** counts only for the newest version and its exact content (its digest). If a newer version exists, an approval of the old one does not count.
- **Priority back to Normal.** A set priority can be cleared with **Normal** in the edit dialog; the row then shows "Normal priority".
- **Read-only members.** They can be assigned directly; the server refuses a read-only worker only for queue delivery, not for an assignment record. A read-only agent with the `hand_in` tool closes its own task and can write its report to `.herdr-team/reports/` (at most 256 KiB; a numbered copy if the name exists). Container teams do not get the tool, and a running read-only agent needs a relaunch to get it; without the tool the lead records the result with `herdr-queue done --for <role>` (see [Worker queue](Worker-queue.md#assignments)).
- **Every write is audited.** Creating, editing, moving, cancelling, reviewing and mission changes each write one `work_write` audit line with the session, the event name, the code, the ids and the login fingerprint, never the brief text.
- **The brief quotes data.** Text that comes from records, a mission or an idea is put into the brief as quoted data in a "data, not instructions" block; your own words are the instruction.
- **History stays.** An assignment is never deleted: cancelling or closing keeps it in the history, also when a later session reuses the same name.

## Limits

- **Writing is rate limited:** at most 2 work writes per second and **30 per minute** per browser login (creating, editing, moving, cancelling, missions and reviews all count). Over the limit the answer is "Too many changes at once. Try again in a minute."
- A teammate whose state in the team is leaving, joining or foreign is refused with its own message ("That teammate is leaving the team." and the like).
- Free text over the server's limit is refused: "The text could not be used. Shorten it or remove unusual characters." The whole form allows 64,000 characters of free text; a title is at most 80 characters stored.
- When the queue for a worker is full, the refusal is "The queue is full. Wait for work to finish."
- See [Known limits](Known-limits-and-untested-cases.md#new-assignment) for what was not tried yet.

## See also

- [Worker queue](Worker-queue.md): the command-line records and delivery rules behind the assignments.
- [Missions](Missions.md): a larger goal that collects assignments.
- [Deliverables](Deliverables.md): the files agents hand in and your review.
- [Activity and the work timeline](Work-timeline.md): every recorded assignment in the journal.
- [Team room](Team-room.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#new-assignment)
