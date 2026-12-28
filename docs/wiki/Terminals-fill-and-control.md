# Terminals: reading, control and history

> Read a terminal safely, take control when you want to type, and see more history.

## What it is

Every [pane](Home.md#pane) opens **read-only**: you watch, nothing you type reaches the pane. To type you press **Take control**. The server enforces this with a **control lease** per pane: only one browser can hold it at a time.

The terminals are on their own page: tap **Terminals** at the foot of the sidebar (in the drawer on a phone) or **Open live terminal** in the drawer of an agent of the [Team room](Team-room.md). Whatever the [color palette](Settings-palettes-and-backgrounds.md#how-to-use-it), the terminals stay dark, because the colors programs print are made for a dark ground.

On every device the panes also **fill** their view: the real pane is resized to the screen, so the terminal in the cell *is* the cell. That works on a desktop, a phone, a tablet, a narrow window and in the zoom view; you do not need to do anything for that. The device you are using sets the size: when you tap or type on one device it gets the size, and an idle device gives way. A pane where you pressed **Take control** (you are typing there) is left alone.

## How to use it

**Take control and give it back**

1. In the header of a pane press **Take control**. The pane header then shows a **Controlling** badge.
2. Type as in any terminal. On a touch device the extra key row (**Esc**, **Tab**, **Ctrl**, arrows) appears under the terminal while you control the pane; read-only it is not shown at all.
3. **Paste** sends your clipboard text to the pane. A single line whose clipboard text ends in a line break is inserted without the line break: press **Enter** yourself. A paste of more than one line asks **Paste N lines into this terminal?** first. **Copy** appears when you have selected text.
4. **Fit pane to this screen** is there only while the view does not fill (for example with `?fill=off`) and resizes the real pane to what this screen shows. In a filled view the button does not appear: the pane is sized to the screen by itself.
5. Press **Release** when you are done. The pane is [read-only](Home.md#read-only-and-control) again.

**If another device holds the pane**

1. When another device only set the size, the pane shows "Fitted to your other device. Tap or click to fit it here." A tap or click on this device asks for the size again (at most once a second). It does not ask again on a timer: it waits until the other device releases the pane or you use this device. A size lease can never type.
2. When another browser pressed **Take control**, the pane shows "Another browser controls this pane." and offers **Take over**. A size request never takes a Take control away.

**Take control from a waiting view**

1. Press **Take control here** on a pane fitted by another device. You become the typing device; the phone or other device waits.
2. Press **Release** when you are done. The pane is fitted again on the device you are using (or on the other device if you leave the page).

**Read the history of a pane**

1. Press **History** in the pane header. A read-only view opens over the live terminal. The live terminal keeps running underneath.
2. At the top you pick a view. **Conversation** shows what a `pi` agent said and did, read from the agent's own session record: your messages, its answers, each tool call, short tool results and inbound messages, with a time before each entry. It reaches back much further than the screen, so you can catch a question or a message you missed. **Screen** shows what the terminal itself holds, with colors. For a `pi` agent on this machine Conversation opens first; for other panes you get Screen.
3. To find a word or an error, press the search button in the bar (or **Ctrl+F**, **Cmd+F** on a Mac, while you are in the pane). Type in the box that opens: every match is highlighted and the box shows which one you are on (for example `3 / 17`), or `no match`. **Enter** jumps to the next match, **Shift+Enter** to the previous one, or use the ▲ ▼ buttons. **Esc** closes the search; a second **Esc** leaves History. While a search is open the 3-second refresh is paused so the matches do not move; **Refresh** reloads and searches again.
4. Scroll in it. While you are at the bottom it refreshes every 3 seconds; when you have scrolled up it stays still so it never jumps under your eyes. **Refresh** reloads on demand. A **Screen** view that holds only the plain-text fallback (herdr's text format, no colors) does not refresh by itself: press **Refresh**. On a phone the note about the view gets its own line under the buttons instead of being cut short.
5. Leave with **Live**, **Esc**, the **History** button again, or by typing a key in that pane (that key is swallowed, so type it again).

## Fill mode

[Fill mode](Home.md#fill-mode) is the default on every device: desktop grid cells and the single and zoom views, phones, tablets and narrow windows. It holds the lease **underneath**: the page stays read-only (no "Controlling" badge, no focus steal) and the real pane is resized to the stage at a fixed font, so every browser sees the size of the screen that currently holds it.

- **Font and columns.** Grid cells use 14 px. The single and zoom views use the chosen [Text size](Settings-palettes-and-backgrounds.md#text-size) (Auto = 14 px). On a desktop panes never get fewer than 80 columns; on a phone, tablet or narrow window (below 720 px) there is no 80-column minimum: at 390 px and 14 px the pane gets about 45 columns, and the font shrinks only below 32 columns.
- **The device in use sets the size.** A tap, click, key, wheel or opening the page counts as use for 5 s. That device gets the lease; the other one keeps its own view and shows **Fitted to your other device. Tap or click to fit it here.** A device where you pressed **Take control** is left alone. While one device types, another device's request gets "Another browser controls this pane." with **Take over**; a size request never throws out somebody who is typing.
- **No timer loop.** A waiting device asks once and then stays quiet, with no timer. The server tells it when the pane is free, or its owner uses it (at most one ask per second). Two visible devices without input send nothing.
- **The keyboard does not resize.** Opening or closing the on-screen keyboard on a phone or tablet does not resize the pane: it keeps the rows it had before the keyboard opened, and the terminal scrolls to keep the cursor row visible. Turning the device changes columns and rows to the new shape; turned with the keyboard open, the rows settle with one more resize when the keyboard closes.
- **Address options.** `?fill=off` turns fill mode off in every view; the grid falls back to the [tail view](#the-tail-view-fill-mode-off). `?fillfont=8..18` sets the grid cell font (default 14), `?singlefont=8..18` the single and zoom font (default 14); `?singlefont=` wins over the Text size setting.
- **After a Release or a lost lease** the view takes the lease again and re-fits by itself in about 100 ms. If another browser pressed **Take control**, it stays read-only with the note until the pane is free or you use the device; it does not retry on a timer.
- **Take control keeps the real size.** The server reads the true terminal size and starts the control stream at that size, so taking control does not reset the width. In a filled cell nothing is resized on take. Leaving the view gives the lease back. The [journal](Home.md#journal) line of a take says where the size came from (`size_source`: `pty` = the real size, `applied` = the last size the server applied, `estimate` = the layout); a size lease's line carries `fit: 1`.
- **Zoom and back** each send one resize; zoom uses the single view's font (more columns and rows, not bigger letters). A bigger [Text size](Settings-palettes-and-backgrounds.md#text-size) is the way to bigger letters.
- **If a herdr screen is attached.** With no herdr TUI attached to the [session](Home.md#session), resizing affects nothing else. With one attached, it draws the resized pane top left at about the fill width with an empty rest; typing there still works and the pane snaps back within milliseconds after the release, or if the browser dies. A phone's pane is often taller than the TUI box, so its bottom rows with pi's input line may not be visible there. `?fill=off` keeps the panes at their size.
- **After an update**, reload open desktop tabs: an older tab asks with a plain Take control, which an upgraded server treats as Take control and which blocks a phone's size until the tab is reloaded or hidden.
- **Text size** changes the fill size too: see [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md#text-size).

## The tail view (fill mode off)

With `?fill=off`, every grid cell fits its own terminal to its own box. The font grows until one more step would not fit, so cells differ in size (a wide pane gets a smaller font, never below 8 px). A cell shows the **bottom** of the pane (the newest output, the prompt); the oldest rows at the top are cut away and the size chip reads `V of N rows` (V visible, N in the pane).

- At most a quarter of the rows is cut. The exception is a very tall pane that does not fit even at 8 px: the top is cut anyway so the newest output stays visible.
- The size chip sits in the pane's **⋯** menu and is a button there: click it to show the whole pane (`N rows`) and click again to go back. The choice is kept in memory per pane (it survives zoom, back and a tab switch) and is gone after a reload.
- A controlled pane whose cursor lies in the cut rows shows a `cursor hidden above` chip: what you type would not be visible. Show the whole pane to see it.
- The single pane and the zoom view always show the whole pane with a plain `N rows` chip.
- Drag-selecting upward past the cut can select rows that were never visible, so **Copy** can include them.

## Good to know

- **Read-only is not a suggestion.** The server refuses input to a pane you do not control, whatever the page does.
- **Why Screen can be short.** herdr keeps no scrollback for some agent panes (the `pi` agents among them), so Screen shows only the visible lines, or up to 1000 lines of plain text (without colors, with a note) when herdr has no coloured history. For a `pi` agent use Conversation. Other agents and agents in containers have no Conversation view yet.
- **What Conversation shows.** At most the newest 768 KiB of the last 8 MiB of the session record. Long tool results are shortened (40 lines or 2 KiB each, with a note) and the agent's private reasoning is left out. If the record is too large or not readable, the view says so and Screen stays available.
- **What search covers.** Only what the view holds: up to 15000 terminal rows (a narrow screen wraps more, so it holds less text) and at most 768 KiB. Older text is not searched. Search is case-insensitive plain text and the word you type never leaves your browser.
- **What History shows.** Only color and text attributes survive. Links, clipboard writes, cursor moves, mode changes and control characters are dropped, and at most 768 KiB (the newest part) is kept. History takes no lease and never resizes the pane. Scrolling the live terminal itself does nothing; History is the way in.
- **Everything a pane prints is treated as hostile.** Clipboard writes by a program are swallowed, links are restricted and titles are cleaned.
- **Input limits.** A paste or a chunk over 1 MB is dropped with a note. A single-line paste never carries its trailing line break; press Enter yourself.

## See also

- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Replying to agents](Replying-to-agents.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md)
