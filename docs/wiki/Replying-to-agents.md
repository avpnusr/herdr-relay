# Replying to agents

> Answer a waiting agent with the Reply box, a one-tap quick reply or a picture, without taking control of its terminal.

## What it is

Every agent [pane](Home.md#pane) has a **Reply** button. It opens a small dialog with a text field, **Send** and **Cancel**. You write your answer and the agent receives it as if you had typed it at its prompt.

This is the natural next step after a "Finished, waiting for you" push alert: no terminal, no typing on a phone's terminal keyboard.

![The reply dialog on a phone with the quick reply chips above the text field](../screenshots/phone-quick-replies.png)

## How to use it

**Send a reply**

1. Tap **Reply** in the header of the agent's pane, or press **`r`** on a keyboard (see below). Reply is the one bright button of a pane header, and it is bright only while the agent is `blocked` or `done`; Take control stays a quiet button next to it.
2. Type the answer. The counter shows its length (at most 4000 characters).
3. Tap **Send**, or press **Ctrl/Cmd+Enter**. **Esc** closes the dialog.
4. The dialog closes when the text was typed into the agent. That means "typed", not "the agent accepted it".

**Open the box from a push**

1. Tap a push alert of the lead agent. The app opens on that agent's pane: the pane is zoomed and the **Reply** box is open (see [Notifications and activity](Notifications-and-activity.md)).
2. A **blocked** agent gets the zoom only. The box would answer a permission prompt blind, so there it stays closed; use **Take control** there.
3. The tap sends nothing. Only the ids of the session, the tab and the pane travel with it.

**Use the keyboard shortcut**

1. Click a [read-only](Home.md#read-only-and-control) pane so it has the focus ring (a pane that is not under control).
2. Press a plain **`r`**. The reply dialog for that pane opens.

**Send a quick reply**

1. Open the reply dialog. A row of chips sits above the text field.
2. Tap a chip. Its text goes to the agent **at once**, through the same checks as a typed reply. The dialog closes and your own text stays for next time.
3. To edit the chips open **Settings > Replies**: add (**Add reply**), change, delete and reorder. The four starters are "continue", "yes", "no" and "run the tests".

**Attach a picture**

1. In the reply dialog tap **Attach picture** and pick an image (a screenshot or a photo).
2. The app shrinks it in your browser, uploads it, and appends `picture: <path>` to your draft.
3. Nothing is sent by itself. Edit the text if you like and tap **Send**. The agent reads the file at that path like any other file.

## Good to know

**Who can be answered**

- **No Take control needed.** A reply does not take the control lease. It works from the read-only view and also while another browser or the herdr screen holds the pane. The page stays read-only.
- **Only a waiting agent accepts a reply**: one that is `idle` or `done`. A `working` agent is refused (the text would be typed into the live turn). A `blocked` agent is refused (it waits for an approval in the terminal). A plain shell has nobody to reply to. The dialog says why and **Send** stays disabled.
- **herdr's own gate.** herdr accepts a prompt only when the agent is the foreground program of the pane. A program in front of the agent (vim, less, a password prompt), an agent that already exited and a plain shell are refused, and nothing is typed.

**The text**

- Control characters and escape sequences are removed. Line breaks and tabs become spaces, because the text arrives as raw keystrokes and a line break would submit early.
- **A reply that starts with `!` is refused.** In pi and Claude Code a message that starts with `!` runs a shell command without asking the model. The hint says "Use Take control for that." A leading `/` is allowed: it is an agent command such as `/compact` or `/model`.
- **The draft** stays in the box until the reply is sent. It is lost when you log out or reload the page.

**Limits and "Not confirmed"**

- 6 replies per minute per login, at least 1.5 seconds between two of them, 30 per minute over the whole server, and one at a time per browser connection.
- **"Not confirmed"** means the request was written but no answer came back: the reply may have been delivered. It is never sent again by itself. The button reads **Send again**. Check the pane before you do.
- Quick-reply chips are disabled while the agent takes no prompt (working or blocked), while a prompt is in flight and while an earlier reply is unconfirmed.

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
