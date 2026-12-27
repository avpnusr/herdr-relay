# Replying to agents

> Answer a waiting agent with the Reply box, a one-tap quick reply or a picture, without taking control of its terminal.

## What it is

Every agent [pane](Home.md#pane) on the terminals page has a **Reply** button. (The [Team room](Team-room.md), the home of a session, has its own way to answer, described [below](#in-the-team-room).) It opens a small dialog with a text field, **Send** and **Cancel**. You write your answer and the agent receives it as if you had typed it at its prompt.

This is the natural next step after a "Finished, waiting for you" push alert: no terminal, no typing on a phone's terminal keyboard.

![The reply dialog "Reply to docs" on a phone over the pane header: the quick reply chips continue, yes, no and run the tests, the text field, the Attach picture button, the counter 0 / 4000 and the Cancel and Send buttons](../screenshots/phone-quick-replies.png)

## How to use it

**Send a reply**

1. Tap **Reply** in the header of the agent's pane, or press **`r`** on a keyboard (see below). Reply is the bright button of a pane header while the agent is `done`; for a `blocked` agent **Take control** is the bright button instead and Reply stays quiet (a reply typed blind could answer a permission prompt).
2. Type the answer. The counter shows its length (at most 4000 characters).
3. Tap **Send**, or press **Ctrl/Cmd+Enter**. **Esc** closes the dialog.
4. The dialog closes when the text was typed into the agent. That means "typed", not "the agent accepted it".

**Open the box from a push**

1. Tap a push alert of the lead agent. The app opens the [Team room](Team-room.md) of that session with the reply field focused (on a phone: the full-screen agent drawer on its Conversation tab, with the message field focused), see [Notifications and activity](Notifications-and-activity.md).
2. A **blocked** agent gets its drawer only, with no message field. A reply would answer a permission prompt blind; use **Open live terminal** and **Take control** there.
3. The tap sends nothing. Only the ids of the session, the tab and the pane travel with it.

**Use the keyboard shortcut**

1. Click a [read-only](Home.md#read-only-and-control) pane so it has the focus ring (a pane that is not under control).
2. Press a plain **`r`**. The reply dialog for that pane opens.

**Send a quick reply**

1. Open the reply dialog. A row of chips sits above the text field.
2. Tap a chip. Its text goes to the agent **at once**, through the same checks as a typed reply. The dialog closes and your own text stays for next time.
3. To edit the chips open **Settings > Replies**: add (**Add reply**), change, delete and reorder. The four starters are "continue", "yes", "no" and "run the tests". Once the server's saved list has arrived and has at least one reply, a **Preview** shows the chips as the reply box shows them; an empty list says "No quick replies: the reply box shows no chips." A changed text saves when you leave the field or press Enter, and a move or delete after a short pause, never on every keystroke.

**Attach a picture**

1. In the reply dialog tap **Attach picture** and pick an image (a screenshot or a photo).
2. The app shrinks it in your browser, uploads it, and appends `picture: <path>` to your draft.
3. Nothing is sent by itself. Edit the text if you like and tap **Send**. The agent reads the file at that path like any other file.

## In the Team room

The [Team room](Team-room.md) has its own way to reply. It does not use the Reply dialog, but it sends through the same checks and limits (see "Limits" below).

- **Desktop:** the card at the top shows the agent's question with the quick-reply chips and a reply field. On this card a quick-reply chip sends at once. Send a typed message with the button or **Ctrl/Cmd+Enter**. A toast says "Sent to <name>". Only the lead gets this card, when it finished or when its last message ends with a question; a blocked agent shows its approval request and **Open live terminal**.
- **A question the lead asked on purpose** (`herdr-queue ask`, see [Worker queue](Worker-queue.md#ask-the-owner)): the card says **Needs your answer** and shows a button for each answer the lead offered, then **Answer in your own words** and **Already answered**, next to the reply field. A tap sends `Answer to <task> (<id>): <option>` (or `Answer to <id>: <option>` without a task) through the same checks as a typed reply, and closes only that question; the others stay open. The saved quick replies are not shown for an ask. **Already answered** closes the question without sending anything to the lead; a plain message without the prefix closes nothing, and the page toast adds how many questions are still open ("Sent to <lead>. 1 question is still open." or "Sent to <lead>. N questions are still open."). In the drawer with two or more open questions, **Answer all together** fills one prefix line per question.
- **Phone:** **Reply to <name>** opens the agent's drawer full screen on the **Conversation** tab with the message field focused. In the drawer, **Quick replies** only fills the message field; tap **Send** to send. The **←** button or the Back button closes the drawer; it stays open after a message is sent.
- **Message any agent:** every card has a **Message** button (the chat icon), so you can write to an agent at any time, not only to answer a request. It opens the same drawer on the Conversation tab with the message field focused. The same rules as above apply: an idle or finished agent and a working pi agent accept it, a working agent of another kind and a blocked agent do not (and show no button).
- **See the conversation:** the drawer's **Conversation** tab shows the thread above the message field: your earlier prompts, its replies, folded tool calls and the messages it exchanged with other agents. **Load earlier messages** loads an older page. The magnifier in the header (on a desktop and a phone) opens a **search toolbar** between the tabs and the thread: it finds a word in the loaded messages, has a filter button with a **Sender** list and a **Jump to** list, says how many messages are searched and offers **Load earlier messages** when more remain. The header's **⋯** menu holds **Reading mode** (**Clean**, **Detailed** or **Technical**), **View technical details**, **Open diagnostics** and **Open live terminal**. Every message has a **bookmark** button that keeps the place of that message for this device. An incoming agent message the relay cannot check carries the tag **not checked**; one that is not confirmed carries **unconfirmed**. It is read-only and for pi agents of host sessions; other agents show "No conversation available for this agent". A prompt you typed in the terminal and one sent from the room look the same.
- **Push tap:** a tap on the lead's alert opens the room of that session with the reply field focused (on a phone: the full-screen drawer on Conversation, with the message field focused). For a blocked or other agent the tap opens its drawer without focusing the message field. The tap sends nothing.
- The agent's last message appears in the card and in the drawer, read by the same rules as in the dialog (see "The agent's last message" below).

## Good to know

**Who can be answered**

- **No Take control needed.** A reply does not take the control lease. It works from the read-only view and also while another browser or the herdr screen holds the pane. The page stays read-only.
- **Who accepts a reply**: `idle` and `done` agents accept one. A **working pi agent** also accepts the message: pi queues it as its own steering message and reads it after its current step. A working agent of any other kind is refused (it could take the text as an answer to a prompt or dialog). A `blocked` agent is refused (it waits for an approval in the terminal). A plain shell has nobody to reply to. The dialog says why and **Send** stays disabled.
- **herdr's own gate.** herdr accepts a prompt only when the agent is the foreground program of the pane. A program in front of the agent (vim, less, a password prompt), an agent that already exited and a plain shell are refused, and nothing is typed.
- **Unsent text or an open dialog.** For a pi agent, the server reads the visible terminal screen just before typing. If the input box already holds unsent text, or a dialog box or menu is open, nothing is typed and nothing reaches the pane. The Reply dialog, quick replies, pictures, Team room messages and answer buttons all use this check. The box shows "The terminal has unsent text or an open dialog. Not sent. Finish it in the terminal first."; your text stays in the box. Finish or clear the terminal input (with Take control if needed) and send again. Other agent kinds keep the status rule above.

**The agent's last message**

- For a pi agent in a host session, the dialog shows the end of the agent's last spoken message above the quick replies, so you can see the question you are answering without leaving the dialog. It shows the last five lines (at most about 400 characters) with a label such as "Last message, 3 min ago". **Show all** opens the whole text (up to 4000 characters, the end of a longer message) in a box of its own; **Show less** closes it again.
- The block appears only when there is something to show. It never delays the dialog: the text box and Send work at once, and when the message cannot be read (a Claude Code pane, a container session, no session file) nothing is shown and nothing says why.
- It is read once when the dialog opens and **once more** when the agent turns idle or done while the dialog is open. It does not update while you type.
- It shows the agent's last spoken message of the **current turn**. A turn with no text of its own shows nothing; if its last step was a tool call, the text written before it still shows. A note from another agent that arrives while the agent is idle does not hide the last message; a message that starts a new turn does.

**The text**

- Control characters and escape sequences are removed. Line breaks and tabs become spaces, because the text arrives as raw keystrokes and a line break would submit early.
- **A reply that starts with `!` is refused.** In pi and Claude Code a message that starts with `!` runs a shell command without asking the model. The hint says "Use Take control for that." A leading `/` is allowed: it is an agent command such as `/compact` or `/model`.
- **The draft** stays in the box until the reply is sent. It is lost when you log out or reload the page.

**Limits and "Not confirmed"**

- 6 replies per minute per login, at least 1.5 seconds between two of them, 30 per minute over the whole server, and one at a time per browser connection.
- **"Not confirmed"** means the request was written but no answer came back: the reply may have been delivered. It is never sent again by itself. The button reads **Send again**. Check the pane before you do.
- Quick-reply chips are disabled while the agent takes no prompt (blocked, or a working non-pi agent), while a prompt is in flight and while an earlier reply is unconfirmed.
- **Screen check limits.** The screen is read just before typing; keys typed in the terminal in the same half second can still merge with the reply. An overlay without an `esc` hint can read as an empty editor, so a reply can still land in it. A complete dialog box quoted in an answer can look like an open dialog and refuse the reply until it scrolls away. If pi's screen cannot be read, a typed reply is sent as before; a queued brief waits (see [Worker queue](Worker-queue.md)).

**The shortcut `r` in detail**

- It works anywhere in a read-only pane, also after a click into its terminal. In a pane **under control** (or while Take control is pending) the `r` goes to the terminal.
- It does not fire in a text field, with Ctrl/Cmd/Alt held, or while Settings, the History view or another dialog is open. It needs an agent pane on screen.
- The `z` zoom shortcut does not yet work after a click into a terminal body.

**Privacy**

- The server [journal](Home.md#journal) gets one line per attempt with the [session](Home.md#session), the pane, the length and the result. Never the text.
- **A reply is a command to an agent**, as powerful as typing into a controlled terminal, because the agent can run code. It is audited and rate-limited.

## Attach a picture: details

- Your browser re-encodes the picture: the long edge goes to at most **2000 px** and the result to at most **3 MiB**. A file over 25 MB is refused before anything is sent. A PNG stays a PNG when it fits (screenshots keep sharp text); anything else becomes a JPEG. HEIC, WebP and GIF (first frame) are decoded by the browser, so no EXIF and no GPS leave your phone. Safari can decode HEIC; desktop Chrome and Firefox cannot and say "This browser cannot read that picture. Try a JPEG or PNG."
- The server strips the file again. It never decodes it; it keeps only the image parts and drops metadata and anything after the end of the image.
- The files live in `~/.local/share/herdr-webui/uploads/`, at most **64**. A file older than 7 days is removed. When the store is full, the oldest file older than 15 minutes is evicted; a younger file is never evicted, so a full store can answer "the picture store is full of recent pictures" for up to 15 minutes.
- The inserted text is the **path**, not the picture. It never starts with `/` (pi would read it as a command) and never uses `@`.
- **It is not a vault.** Anything that can read your home directory can read these files. There is no route that serves an upload back.
- A home directory with a space in its path does not work: the reply box refuses such a path and the upload fails.
- Text inside a screenshot can still be followed by a careless agent. Claude Code may ask for permission before it reads a path outside its project; you approve it.
- Picture upload is not available in [container sessions](Home.md#container-session) yet; the dialog says so.
- **What stays in the file.** The bytes inside the kept parts of a picture (the compressed image data, a palette) are copied unchanged, so arbitrary bytes could hide inside the compressed data. That is bounded (3 MiB per file, 64 files), the files are never served by the app (there is no download route) and never executed.
- **What a stolen login can do.** It can store up to 64 images on your machine (about 11 minutes at 6 per minute fills the cap, after which it is refused) and learn your absolute home path from the answer. It **cannot read anything back**. It can also keep the server busy: at most 4 uploads run at once, and 4 stalled uploads of a logged-in client hold those places until the 30 second request timeout. **Log out all browsers** is the remedy.
- **A weak connection.** An upload that takes longer than the 30 second request timeout fails with the fixed upload text and nothing is stored; a 3 MiB picture needs about 100 KB/s. At most 4 uploads run at once (a fifth gets "busy"; try again in 5 seconds).

## Settings

| Setting | Value | Stored |
|---|---|---|
| Quick replies | up to 12, each up to 200 characters; starters: continue, yes, no, run the tests | on the server, shared by all devices |

## See also

- [Notifications and activity](Notifications-and-activity.md)
- [Terminals: reading, control and history](Terminals-fill-and-control.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Security model](Security-model.md)
