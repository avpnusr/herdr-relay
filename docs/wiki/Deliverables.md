# Deliverables

> The files agents hand in, in one searchable library: read them, ask a question, request changes, and approve the version you actually read.

## What it is

When an agent finishes work it can **hand in files** with the [worker queue](Worker-queue.md): a Markdown report, a screenshot, code, a diff, a PDF or another file, up to 20 files per hand-in. Every hand-in becomes a new **version** (revision) of its assignment and every file is stored on the host under the session's work folder. The **Deliverables** page lists them and opens a viewer for one version.

The page is read from the session's work records. Both it and [Missions](Missions.md) exist for a running or disconnected session; a stopped session shows the empty page instead.

## How to use it

**Browse the library**

1. In the sidebar of a session tap **Deliverables**, or go to `#/s/<session>/deliverables`. The **Reports N** button of the [worker queue screen](Worker-queue.md#the-queue-screen) lists the recorded report file names; a report that was handed in (or copied late) appears here with its content.
2. **Search deliverables** looks in the title, the mission title, the agent's name and role, and the file names. The pills **All**, **Ready for your review**, **Changes requested**, **Approved**, **No review requested** and **Still working** filter by review status. **More filters** has **Mission**, **Assignment**, **Agent**, **File type** (**Report**, **Screenshot**, **Code**, **Changes**, **PDF**, **Text**, **File**) and local days **From** and **To**.
3. Filters, search text and the opened version live in the address, so the browser's Back returns to the filtered list and a link opens the same view. **Clear filters** resets them.
4. A card shows the title and the review tag, the creator (face, name and role) and the time, **Not reviewed** when it applies, the mission, the version number, the file count and, for a report the server copied later, "Copied on <when>, may differ from what was reported".
5. **Older** loads the next page. With no deliverables at all the page says "No deliverables yet." and links to the worker queue.

**Read one version**

Tap a card to open `#/s/<session>/deliverables/<id>`.

- The **header** shows the creator's face, name, role and context (the mission and when, or just when), the review tag and **Not reviewed**, and the **Expand the viewer** button (on a phone it sits beside **Download**). The wide view hides the rest of the page; **Leave the wide view** or **Esc** closes it.
- With more than one version the **Version** select lists them newest first ("3 (newest)"). The viewer never swaps the version under you: when a newer one exists it says "A newer version exists." with **Show version 3**.
- **File tabs** one per file, labelled by type (**Report**, **Screenshot**, **Code**, **Changes**, **PDF**, **Text**, **File**); when there are several files of one type, by file name. The report comes first.
- The **document** is shown as what it is: Markdown formatted, plain text as text, code with syntax colours, a diff with added and removed lines, an image inline. A PDF is not embedded: it offers **Open in a new tab** and **Download**. A file type that cannot be shown says "This file type cannot be shown here." and offers Download.
- Text over **512 KiB** is shown shortened with "Shortened, download the full file."; **Download** always serves the whole file. **Copy** copies the shown text when the browser has a clipboard (not over plain `http://`).
- A file the server no longer has says **File no longer available.** and offers no download. A failed load says "The file could not be loaded." with **Download**.
- **Review history (n)** lists the recorded verdicts on this work: who approved or asked for changes to which version, when, and the note. Only your verdicts are recorded here today. An independent reviewer's verdict and summary are shown beside Approve under **Independent review**, and on the row and in the reviews of the assignment.
- **Mission** opens the mission and **Assignment** opens the assignment row on the queue screen.

![The Deliverables viewer for Test desktop checkout: Pip · Tester, Guest checkout, the time, Ready for your review and the expand button; the Report, Screenshot and Code tabs with Report selected; the file desktop-report.md; the report heading Guests can now pay without an account, its paragraph and three bullets; Copy and Download; the Evidence section with Requested, Delivered and Independent review; and the buttons Mission, Assignment, Ask a question, Request changes and Approve](../screenshots/deliverable-viewer.png)

**Ask a question**

**Ask a question** puts a line "About <title>, revision <n>: " into a draft in the creator's message box and opens that agent's conversation. Nothing is sent: you finish the message and tap **Send**. If the agent is not running the page says so instead.

**Request changes**

1. Tap **Request changes**. A feedback field opens ("Feedback for <name>").
2. Type the feedback. Above the button the page says "This queues a new task for <name> and uses model time. Only a question? Use Ask a question." Tap **Send and queue rework**. The button is off while the field is empty. **Cancel** closes the field. When nobody in the team can take the work, the page says "Nobody in the team can take this on right now." instead.
3. The server records a **Changes requested** verdict for this exact version and digest, and queues one **rework** assignment for the worker (or for the person you pick when the creator cannot take it back: the select says "<name> cannot take this back. Send it to", with "Nobody in the team can take this on right now." when nobody can). The new assignment carries the feedback and your original text, and it becomes the next version when it is finished.
4. One rework at a time: if there is other open work on this assignment the server refuses as changed (the page shows the fixed changed text, "A newer version exists. Review that one."). A **Request changes** is off while the version is still being worked on ("Handed in, still working").

**Approve**

**Approve** records your approval of the version and the content the viewer loaded (its digest). It is off with the reason shown beside it when it cannot apply:

- "A newer version exists. Review that one." (you are looking at an older version)
- "Still working: it can be approved once it is handed in."
- "This version is approved."

Your approval of the newest version answers the **Require my approval** gate and also ends **In review**, even while an independent reviewer has not answered. If the assignment has no gate and no independent review, Approve can still be used to state your approval ("No review requested" is not an error).

Beside **Approve**, only while it is offered, the viewer warns when you are deciding over another review (there is no extra confirm dialog):

- In **In review** with an open reviewer: "<name> has not answered yet. Approving accepts it without that review; a review already queued still runs."
- In **In review** and the review ended without a verdict: "The review ended without a verdict. Approving accepts this version anyway."
- In **In review** with no review record for this version yet: "The requested review has no answer yet. Approving accepts it without that review."
- Newest independent verdict is **Changes requested**: "<name> asked for changes. Approving accepts this version anyway."

**Evidence beside Approve**

Above the action buttons the viewer shows **Evidence** for the version on screen. Request and review text is shown as plain text (no Markdown or links), three lines at a time with **Show all** and **Show less** when it is longer:

| Line | Shows | When missing |
|---|---|---|
| **Requested** | The expected outcome of the assignment, else its task text | "No request text is recorded." |
| **You asked for** (version 2 and up) | Your last change request note before this version | The line is left out |
| **Delivered** | The recorded completion summary and the file count ("1 file", "N files" or "No files") | "No summary was recorded." |
| **Independent review** | Each review of this version: "<name> approved: <summary>", "<name> asked for changes: <summary>", "Asked <name>, no answer yet" or "<name>: the review ended without a verdict" | "No independent review of this version." |

- Without files the summary stands in the document above "No files were handed in with this version." A version that also carries files added after it was finished says "Files added after it was finished".
- A review belongs to the version it was made for by the hand-in time of that version; a version created by a late file copy counts from the copy time. If the records are cut or unreadable, a missing request or missing review says "Not shown: the records are incomplete." instead of claiming nothing was recorded.

**After a decision: Next result**

After a confirmed **Approve** or **Request changes**, the viewer shows **Next result (N waiting)** as the primary button. It opens the next result that waits for you in [Deliverables](Deliverables.md), without the current work (or another teammate's waiting part of the same work), and keeps the list filter (`?state=ready` and the like), so Back returns to the same list. The focus moves to it.

When no other result waits and the records are complete, the viewer says "No other result is waiting." If the answer was cut or carries a notice, it says nothing.

**Ask for an independent review**

When a chain has an independent reviewer set and its newest version has no review, the version and its rows show **Not reviewed**. Under the viewer a **Request review** button asks for one:

- No reviewer is sent first: the server uses the reviewer fixed at creation when it can still review (a current teammate or the lead who is not the worker of the version). While such a reviewer exists, it is the only choice. If nobody is set, or the fixed reviewer cannot review (for example left the team or wrote the version), it answers `member` and the viewer opens a **Reviewer** select with the lead and the other active teammates except the author.
- The server queues one review assignment for that reviewer, never the worker of the version or its rework author, and says "Review requested."; the note stays on the row after the button's block goes. One review per version; asking again is refused as changed.
- With nobody else in the team the page says "Nobody else in the team can review this right now."

**What the tags mean**

| Tag | Meaning |
|---|---|
| **No review requested** | No independent review was asked for and you have not decided |
| **Ready for your review** | The work is delivered and waits for your review or approval |
| **In review** | An independent reviewer was asked and has not approved yet |
| **Changes requested** | A verdict asked for changes; the next version is waiting |
| **Approved** | You approved this version |
| **Handed in, still working** | Files arrived while the agent still works on the assignment |
| **Not reviewed** | An independent reviewer is configured for this work, and this newest version has no review yet |

## Good to know

- **One verdict per version and content.** An approval or a request for changes names the version and its digest. If the files changed in the meantime, or a newer version exists, the server refuses ("A newer version exists. Review that one."); your click is never applied to work you did not read.
- **Your approval always wins on the newest digest.** The state ends "In review" on your approval of the newest digest, even if an independent reviewer has not answered; a later agent `changes` does not undo it.
- **A reviewer's `changes` alone does not start work.** Nothing restarts paid work by itself; the next version is queued by your **Request changes** (or by the lead's own action).
- **One automatic review per `done`.** The relay asks the configured reviewer once, after the work is done; a later hand-in has no automatic review and shows **Not reviewed** with the button.
- **Mark as done is not an approval.** When you close a task with **Mark as done** ([New assignment](New-assignment.md)), the chosen independent reviewer still starts as after any done, and the approval gate is still asked. Closing a review row with **Mark as done** records no verdict.
- **Files are not in the backup.** The backup holds the work records (see [Backup and restore](Backup-and-restore.md)), never the handed-in files. After a restore into a host without the files they show **File no longer available.**
- **Reports copied later.** When `herdr-queue done` named a report file and the file was written after the hand-in, the relay copies it within an hour of `done` and marks it "Copied on <when>, may differ from what was reported". For a task finished more than an hour ago no file is copied.
- **A hand-in that does not fit is refused, never split.** A hand-in becomes one line in the queue log; if it cannot fit in one line it is refused.
- **Same name, other content.** A later hand-in with the same file name replaces the earlier file in that hand-in; the command prints `replaces the earlier "<name>"; rename the file if both are needed`.
- **Text and names are data.** Titles, file names, reports and diffs are shown as text or through the Markdown renderer, never as HTML. A download link uses the file index, never the file name in the address.

## Limits

- At most **20 files** in one hand-in; each file at most **8 MiB**; all files of one session share a **512 MiB** store. A file name is 1 to 120 characters, no path separators or dot names.
- A hand-in is refused when the assignment is stopped or closed; only an open assignment (or the last finished one, as the next version) takes files.
- **Versions are not deleted and not overwritten.** A change is a new version; the old ones stay in the select and their review history stays.
- The shown text of a large file is shortened at 512 KiB (the download is complete).
- PDFs open in a new tab instead of inside the page.
- The library asks for the newest deliverables first and loads more with **Older**; when the records are incomplete the page shows the server's notice ("Some older records could not be read.").
- Only your own approvals are recorded in the viewer's review history; the independent reviewer's verdict and summary are under **Independent review** beside Approve, on the assignment rows, in **Reviews** and in the **Activity** page.
- See [Known limits](Known-limits-and-untested-cases.md#deliverables) for what was not tried yet.

## See also

- [Missions](Missions.md)
- [New assignment](New-assignment.md)
- [Worker queue](Worker-queue.md#handing-in-files)
- [Activity and the work timeline](Work-timeline.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md#deliverables)
