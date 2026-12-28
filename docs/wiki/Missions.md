# Missions

> A larger goal with a title, an objective and optional success criteria, the assignments that work towards it, and one place to see progress, blockers, decisions and results.

## What it is

A **mission** is a record in the session's work log: a title, an objective, optional success criteria, a state (**active**, **needs attention**, **completed**, **archived**) and links to assignments. It does not replace the assignments or the [worker queue](Worker-queue.md): the mission page is the one view that collects them, with a checklist per assignment, who is responsible, dependencies, handoffs, questions to you, deliverables, history and an estimated cost. There is no second status system: the progress is counted from the linked assignments.

A mission is created in the browser:

- **New mission** on the missions page.
- **New mission…** in a [New assignment](New-assignment.md) form.
- **Turn into mission** on an item of [Ideas](Ideas.md): the idea's title, text and reference are kept on the mission.

A mission is not a mission **label**: `herdr-queue --mission "<label>"` on the command line is still a free label that groups queue records; see [Assignments](Worker-queue.md#assignments).

## How to use it

**Open the list**

1. In the sidebar of a running session tap **Missions**, or go to `#/s/<session>/missions`.
2. Each card shows the title and status (**Active**, **Needs attention**, **Completed**, **Archived**), the objective, who leads it ("Milo leads"), the faces of the participants, the progress ("3 of 5 complete", "No assignments yet", or "at least 3 complete" when the records are cut), pending decisions, blockers ("Waiting: <title>", "On hold: …", "Cannot start: …", "No result yet: …"), the number of deliverables and the newest recorded change ("Nothing has been recorded yet" when there is none).
3. The pills **All**, **Active**, **Needs attention**, **Completed** and **Archived** filter the list; **Search missions** looks in the title and the objective. **Show all** clears both when nothing matches.
4. Tap a card to open the mission (`#/s/<session>/missions/<id>`).

**Read a mission**

From top to bottom the page has:

1. The **header**: the title, the status tag, **Message <lead>** and the **⋯** actions menu (*Edit mission*, *Link an assignment*, *Complete mission*, *Archive mission*; a completed mission offers *Reopen mission*, an archived one *Unarchive mission*).
2. **<lead> · Mission lead**: the briefing. It is a fixed text over recorded facts, written by no model: the lead's own words when there are any and they are newer than the newest completed result ("<lead>'s words"), and "From the team's records" as sentences about the newest completed result, results ready for your review, questions that wait, blocked assignments, completed objectives, assignments in progress and assignments queued. With nothing recorded it says "Nothing has been recorded yet."
3. **Questions for you** (only while there are open questions): one block per question with its answer buttons, or **Answer in your own words**, which puts "Answer to <id>: " (the question's 8-character id) at the end of the lead's message field without sending it. An answer is sent only to the pane the server records as the session's lead and that the live session still shows as lead; if there is no such pane, nothing is sent and the page says **<lead> is not running in this session.** A question stays open until an answer names its id, the lead clears it, or 72 hours pass (see [Worker queue](Worker-queue.md#ask-the-owner)). An answered question says "You answered: <answer>" or "Answer not recorded"; one you closed with **Already answered** in the room shows "Closed by the owner without a recorded answer".
4. **Assignments**: the progress text and bar, then one row per assignment, oldest first with queued work last. A row head shows the title, the assignees (the first face, and "+1" and the like for more), the state tag (**Queued**, **Open**, **Delivered**, **Working**, **No result yet**, **Stopping**, **In review**, **Ready for your review**, **Changes requested**, **Done**, **Cancelled**), and **Not reviewed** when a later version waits without a review.
5. Tapping a row expands it in place: while its record loads it says "Reading the assignment…" (or why the read failed, with **Try again**), then **Objective**, **Expected outcome**, **Instructions**, **Earlier versions of the brief** (the older brief texts, newest first; "There is no earlier version." when there is only one), **Decisions**, **Responsibilities** for an assignment with more than one member (each part with its own state, earlier briefs and actions), **Builds on**, **Handoffs**, **Reviews**, **Conversations**, **Deliverables** (links and the number of handed-in files), **Usage and estimated cost**, the link to its history, **Review result** when one waits for you (ready for your review or changes requested), **Open <name>** when the agent runs, and its actions.
6. The footer under the assignments has **New assignment** (the mission is preselected), **Complete mission** once all work is done, **Resolve decision** when a decision waits, and **Review results** (opens the deliverable that is ready for your review or has changes requested).
7. **Objective** and **Success criteria** (the criteria with a **Met** tag for those you ticked at completion).
8. **Team**: the mission lead and every participant, with a former member marked "former member". Below it **Usage and estimated cost** opens an estimate from pi's own figures: "Reading…", "Could not be read" when the records could not be read, "Not attributable", or "At least $0.12, from 2 of 5 assignments (pi's estimate)". It never invents a cost for work that cannot be attributed.
9. **Link an assignment** (in the actions menu) opens a search by title or member over assignments that have no mission yet. **Remove from mission** on a row takes it out of this mission; it does not cancel the work.

![The mission page of Guest checkout: the header with Needs attention, Message Milo and the actions button; the briefing from Milo · Mission lead with the newest result and that one result is ready and one assignment is queued; Assignments 3 of 5 complete with rows for Define the guest flow, Allow orders without a login, Build the payment form, Test desktop checkout (Ready for your review) and Verify guest checkout on mobile with a declined card retry (Queued, Waiting: the agent is busy); New assignment and Review results; and the Objective with its success criteria](../screenshots/mission-page.png)

**Status and progress**

- **Needs attention** means something waits: a result ready for your review, changes requested, no result yet, an open question on a task of the mission, or a queued task that has been stuck for more than two minutes (unless the reason is only that the agent is busy).
- **Active** is a mission that is working without such a blocker.
- **Completed** is a state you set. **Archived** takes it out of the active lists and keeps everything; **Unarchive** returns it to active.
- **Progress** counts completed assignments out of the total; an assignment with several members counts once and is done only when all of them are done (cancelled members are ignored unless all are cancelled). A cancelled group reads **Cancelled**. When the records are cut, the text says "at least N complete" and no bar is drawn.
- The state of an assignment comes from its revision and its gates: an assignment with **Require my approval** stays **Ready for your review** after it is delivered until you approve it; one with an independent reviewer stays **In review** until the reviewer (or you) approves the newest revision.

**Complete a mission**

1. Open **Complete mission** (in the actions menu or the footer once all work is done).
2. The dialog lists open work first when there is any: "Open work must be approved, closed or cancelled first:" with the rows. **Complete mission** is off until that work is done.
3. Tick the success criteria you find met. Nothing is pre-ticked: "Tick what you find met. This is your statement and is stored with the completion." With no criteria it says "This mission has no success criteria."
4. **Complete mission** records the completion and the criteria you ticked. A completed mission can be reopened later; while it is completed or archived the mission itself cannot be edited, linked or completed again, and the assignment rows stay readable.

**In the Team room**

- Up to three active missions appear in a compact **Active missions** block (needs-attention first) with the title, the progress text and "Needs attention · " when it applies; **All missions** opens the list. The block stays in [Focus Mode](Team-room.md).
- A result that waits for your review, or has changes requested, becomes an item of the room's attention banner: it says **Ready for your review** or **Changes requested**, shows the assignment title and offers **Review result**.

## Good to know

- **Briefing, not an assistant.** The briefing sentences are fixed templates over recorded facts (newest result, results ready, questions, blockers, completed objectives, assignments in progress and queued). No model writes them, and nothing is shown that was not recorded.
- **One source of truth.** The mission's status, progress, blockers, decisions, deliverables and usage are computed from the assignment records at read time; the mission record itself only holds its title, objective, criteria and state changes.
- **The lead's words are separate** from the record sentences: when the lead has a summary or progress text on the task that is newer than the newest completed result, it is shown as "<lead>'s words"; everything else is "From the team's records".
- **Costs are pi's estimates.** The mission usage sums what pi recorded for the linked assignments and says "At least" (floored to cents) or "Not attributable". It may be incomplete for work that started before the records did.
- **Completing is your statement.** The criteria you tick are stored with the completion; the relay does not verify them.
- **An unreadable record stops completion.** If the work records contain a line the server cannot read, **Complete mission** is refused ("It could not be saved. Try again.") and automatic reviews stay off until the records are readable again. The mission page then also says "Some older records could not be read."
- **A duplicate retry is safe.** Saving, linking, completing and creating use an operation id; a retry after a lost answer carries that id and is not applied twice.
- **Every mission write is audited** in a `work_write` audit line with the session, event name, code, ids and login fingerprint, never the objective text.
- **History stays** when a session name is reused.

## Limits

- Title at most **80** characters, objective at most **2,000**, up to **10** success criteria of at most **200** characters each. Every text is stored as one line (line breaks become spaces). The editor refuses before sending with a plain reason.
- The list answers carry at most **200 missions** and **400 assignment rows**, and shrink further to fit the answer size; a cut is marked **more** and the page says so where it applies. The newest missions come first.
- Only active missions can be edited, linked, unlinked or completed. Editing a mission someone else changed in the meantime is refused as changed ("Someone else changed this mission. Your input is kept; saving again writes what you changed over it.").
- Linking is offered only for assignments without a mission; one assignment belongs to one mission.
- **One thing is not in the browser:** releasing a held worker is still a command-line action (`herdr-queue release`).
- A mission is not deleted; archive it instead.
- See [Known limits](Known-limits-and-untested-cases.md#missions) for what was not tried yet.

## See also

- [New assignment](New-assignment.md)
- [Deliverables](Deliverables.md)
- [Activity and the work timeline](Work-timeline.md)
- [Team room](Team-room.md)
- [Worker queue](Worker-queue.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#missions)
