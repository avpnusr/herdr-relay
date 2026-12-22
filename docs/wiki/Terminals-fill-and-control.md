# Terminals: reading, control and history

> Read a terminal safely, take control when you want to type, and see more history.

## What it is

Every [pane](Home.md#pane) opens **read-only**: you watch, nothing you type reaches the pane. To type you press **Take control**. The server enforces this with a **control lease** per pane: only one browser can hold it at a time.

The terminals are on their own page: tap **Terminals** at the foot of the sidebar (in the drawer on a phone) or **Open live terminal** in the drawer of an agent of the [Team room](Team-room.md). Whatever the [color palette](Settings-palettes-and-backgrounds.md#how-to-use-it), the terminals stay dark, because the colors programs print are made for a dark ground.

On a desktop the panes also **fill** their view: the real pane is resized to exactly the size of the cell, so the terminal in the cell *is* the cell. You do not need to do anything for that.

## How to use it

**Take control and give it back**

1. In the header of a pane press **Take control**. The pane header then shows a **Controlling** badge.
2. Type as in any terminal. On a touch device the extra key row (**Esc**, **Tab**, **Ctrl**, arrows) appears under the terminal while you control the pane; read-only it is not shown at all.
3. **Paste** sends your clipboard text to the pane. **Copy** appears when you have selected text.
4. While you control the pane, **Fit pane to this screen** resizes the real pane to what this screen shows.
5. Press **Release** when you are done. The pane is [read-only](Home.md#read-only-and-control) again.

**If another browser holds the pane**

1. The pane shows "Another browser controls this pane." and the button reads **Take control here**.
2. Press **Take over** to take the lease from the other browser.

**Read the history of a pane**

1. Press **History** in the pane header. A read-only view opens over the live terminal. The live terminal keeps running underneath.
2. At the top you pick a view. **Conversation** shows what a `pi` agent said and did, read from the agent's own session record: your messages, its answers, each tool call, short tool results and inbound messages, with a time before each entry. It reaches back much further than the screen, so you can catch a question or a message you missed. **Screen** shows what the terminal itself holds, with colors. For a `pi` agent on this machine Conversation opens first; for other panes you get Screen.
3. To find a word or an error, press the search button in the bar (or **Ctrl+F**, **Cmd+F** on a Mac, while you are in the pane). Type in the box that opens: every match is highlighted and the box shows which one you are on (for example `3 / 17`), or `no match`. **Enter** jumps to the next match, **Shift+Enter** to the previous one, or use the ▲ ▼ buttons. **Esc** closes the search; a second **Esc** leaves History. While a search is open the 3-second refresh is paused so the matches do not move; **Refresh** reloads and searches again.
4. Scroll in it. While you are at the bottom it refreshes every 3 seconds; when you have scrolled up it stays still so it never jumps under your eyes. **Refresh** reloads on demand. A **Screen** view that holds only the plain-text fallback (herdr's text format, no colors) does not refresh by itself: press **Refresh**. On a phone the note about the view gets its own line under the buttons instead of being cut short.
5. Leave with **Live**, **Esc**, the **History** button again, or by typing a key in that pane (that key is swallowed, so type it again).

## Fill mode

[Fill mode](Home.md#fill-mode) is the default. Grid cells and the single-pane view on a desktop hold the lease **underneath**: the page stays read-only (no "Controlling" badge, no focus steal) and the real pane is resized to `columns = floor(stage width / cell width)` and `rows = floor(stage height / cell height)` at a fixed 14 px font. Every browser that opens the [tab](Home.md#tab) sees the same size.

- **When it is off.** Fill mode is off on touch devices (coarse pointer) and on a narrow layout (below 720 px). The single view also needs a window of at least 900 px. `?fill=off` in the address turns it off for the grid.
- **Address options.** `?fillfont=8..18` sets the font of the grid cells (default 14), `?singlefont=8..18` the font of the single view (default 14). `?singlefont=` wins over the text-size setting.
- **After a Release or a lost lease** the view takes the lease again and re-fits by itself in about 100 ms. If another browser holds the pane, it stays read-only with a note and retries after 2, 4, 8, 16 and 30 seconds, never in a storm.
- **Take control keeps the real size.** The server reads the true terminal size of the pane and starts the control stream at that size, so taking control does not reset the width. In a filled cell nothing is resized at all. Leaving the view gives the lease back. The [journal](Home.md#journal) line of a take says where the size came from (`size_source`: `pty` = the real size, `applied` = the last size the server applied, `estimate` = the layout).
- **If a herdr screen is attached.** With no herdr TUI attached to the [session](Home.md#session), resizing affects nothing else. With one attached, it draws the resized pane cropped (if bigger than its box) or padded (if smaller), never reflowed, for as long as the web view holds it. It snaps back within milliseconds after the release, or if the browser dies. `?fill=off` keeps the panes at their size.
- **Text size** changes the fill size too: see [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md#text-size).

## The tail view (fill mode off)

With `?fill=off`, on a touch device or on a narrow screen, every grid cell fits its own terminal to its own box. The font grows until one more step would not fit, so cells differ in size (a wide pane gets a smaller font, never below 8 px). A cell shows the **bottom** of the pane (the newest output, the prompt); the oldest rows at the top are cut away and the size chip reads `V of N rows` (V visible, N in the pane).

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
- **Input limits.** A paste or a chunk over 1 MB is dropped with a note.

## See also

- [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Replying to agents](Replying-to-agents.md)
- [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md)
- [Known limits and untested cases](Known-limits-and-untested-cases.md)
