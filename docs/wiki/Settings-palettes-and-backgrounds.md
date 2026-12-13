# Settings, palettes and backgrounds

> Change the colors, put a picture behind your terminals, and learn where each setting is stored.

## What it is

The **settings** button in the sidebar footer (in the drawer on a phone) opens a **panel over the current view**: a right-hand panel on a desktop, a full-screen sheet on a phone. It is not a page: every terminal and control underneath stays alive, and a change shows live on the real terminals.

The panel has **four tabs** along the top:

| Tab | Sections |
|---|---|
| **Look** | **Appearance** (**Color palette**), **Text size**, **Background** |
| **Alerts** | **Alerts for the lead agent**, **Snooze alerts**, **Wait before alerting**, **Quiet hours** |
| **Quota** | the usage readouts (Claude, Ollama, Radius), **Alert when a usage limit is nearly used up**, **Pause agents near the quota limit** |
| **Replies** | **Quick replies** |

Only the chosen tab is drawn. **Look** is the first tab; the choice is not kept, so the panel always opens on **Look**. A control that lives in another tab takes you there: a tap on a usage meter in the status bar opens **Quota**, a tap on the alert chip opens **Alerts**.

This page covers the palette, the text size and the backgrounds, all on **Look**. The other tabs are on their own pages (see below).

![The three color palettes](../screenshots/palettes.png)

## How to use it

**Pick a color palette**

1. Open **Settings > Look**, row **Color palette**.
2. Choose **Herdr Teal** (the default), **Graphite** or **High contrast**. The whole interface and every open terminal follow at once; there is no save button.
3. With the keyboard, the arrow keys move and select in the group; Enter and Space select the focused card.
4. The status line says `Saved` when the server accepted the change and pushed it to every open browser.

**Put a picture behind the terminals**

1. Open **Settings > Look**, section **Background**.
2. Choose the scope: **This session: <name>** or **Default**. A [session](Home.md#session) without a choice of its own shows the default.
3. Choose **Use default** (session scope only), **None**, **Preset** or **My picture**.
4. For a preset tap one of the four swatches: **Aurora**, **Dusk**, **Dots** or **Waves**.
5. For your own photo tap **Choose a picture…** and pick an image. The browser shrinks and re-encodes it, then uploads it. **Remove picture** takes it away again.
6. Choose the **Picture strength**: **Strong**, **Medium** or **Faint**. Strong shows the picture the most; Faint keeps the text easiest to read.
7. To hide pictures on one device only, turn **Show backgrounds on this device** to **Off**.

![The pane grid of a session with a picture behind the terminals](../screenshots/background-desktop.png)

![The right part of the pane grid at the three picture strengths: Strong, Medium and Faint](../screenshots/background-strengths.png)

![The Settings panel on a phone: the Background section with the scope, the choice, the four preset swatches, the picture button, the strength chips, the device switch and the notes](../screenshots/phone-background-settings.png)

## Where settings live

The quick answer to "is this setting shared by my devices?":

- **On the server, shared by all your devices:** the palette, the wait before alerting, the order of the sessions, the quick replies, the snooze, the quiet hours, the usage alert, the quota guard and the backgrounds. A change reaches every open browser live, also after a dropped connection.
- **In your browser, per device:** the sidebar width (`hw.sidebar`), the text-size choices (`hw.uitext`, `hw.termtext`), the switch **Show backgrounds on this device** (`hw.bgoff`) and the two activity cursors (IndexedDB `hw-activity`). Besides those, the browser keeps only the login cookie. The service worker's cache holds the rendered page, which carries the palette name (harmless).
- The file on the server is `settings.json`, next to `config.json` in `~/.config/herdr-webui/`. A **missing** file is the normal first run (defaults: teal, 2 min). A corrupt, oversize, unreadable or unknown-valued file gives the defaults plus one [journal](Home.md#journal) line that never contains the content. The server writes the file about one second after a change. It is one JSON object with one key per setting: `palette`, `alertDelay`, `sessionOrder`, `quickReplies`, `snooze`, `quietHours`, `usageAlert`, `quotaGuard` and `backgrounds`.

## Text size

Two controls in **Settings > Look**, section **Text size**, both per device and kept in your browser:

1. **Interface text**: **Default**, **Large** or **Extra large** (100 %, 115 %, 130 %). The whole interface grows with it. Touch targets stay at least 44 px.
2. **Terminal text**: **Auto**, **12 px**, **14 px**, **16 px** or **18 px**. It applies to the single view and the zoom view only.

- **Auto** is what the terminal did before: [fill mode](Home.md#fill-mode) uses the fixed 14 px, the other views fit their width.
- **In fill mode on a desktop** a fixed terminal size, or a bigger interface text (which makes the sidebar and the [pane](Home.md#pane) header grow), makes herdr resize the real panes, like resizing the browser window. Panes never get fewer than **80 columns**.
- **On a phone** the terminal keeps the chosen size, scrolls sideways when the pane is wider than the screen and stays at the bottom, so the agent's input line stays visible.
- **`?singlefont=` in the address still wins** over the setting. The grid cells keep fitting their own font; the setting does not touch them.
- The home-screen app on an iPhone keeps its own choice, separate from the browser.

## Good to know

- **While the panel is open, the page behind is inert:** nothing typed, clicked or zoomed behind it reaches a pane. That needs iOS Safari 15.5 or Chromium 102 or newer; on older engines clicks and selection are blocked but not the keyboard.
- **Back closes the panel.** Opening it pushes one history entry, so the browser's Back (and iOS back) closes it; Esc and **Close** work too. After a reload with the panel open, that one Back press does nothing.

**Palettes**

- A palette change never resizes or reconnects a terminal. It does reset the colors a program set itself (the ANSI palette, foreground, background, cursor): the terminal follows the palette again.
- The server paints the palette into the page it sends, so there is no flash on the next load.

**Backgrounds**

- **Strength labels.** The setting file calls it the dimming (`subtle`, `medium`, `strong`). The veil over the picture is 78 %, 86 % or 94 % of the terminal background, so **Strong** picture is a 78 % veil, **Medium** 86 % and **Faint** 94 %. A **new preset starts at Strong**, a **new picture at Medium**.
- **Readability.** The default text keeps a contrast of at least 4.5 against a white picture in every palette and strength. In Graphite and High contrast the colored text (ANSI colors) keeps at least 3.0; the teal palette is exempt. That is why the panel says "Graphite and High contrast keep colored text most readable over a picture."
- **Your photo.** The browser shrinks it (long edge at most 1600 px, JPEG, at most 400 KiB) and uploads it. The server strips the metadata again and stores it under a name made from its content. The picture is drawn behind the terminal area with one dimming veil. A session without a background looks exactly as before.
- **Where the files live:** `~/.local/share/herdr-webui/backgrounds/` (directory 0700, files 0600), at most 66 files of 512 KiB (33 MiB). There is **no delete button**: a file that nothing refers to and that is older than 10 minutes is removed at the next upload, so a picture you upload but never save disappears by the same rule. To remove everything, delete the folder; the app recreates it on the next upload.
- **The browser cache.** A picture is served with `Cache-Control: private, max-age=31536000, immutable`, so its bytes stay in the device's HTTP cache after you log out. They are decorative; clear the browser cache if that bothers you.
- **A stolen login can** fill the picture store (uploads then answer "The picture store is full" for as long as it keeps uploading, and up to 10 minutes after), download your uploaded pictures (`/api/bg?v=...` serves every picture of the instance to a logged-in browser), and show a picture or preset on all your devices. All of that is cosmetic: pictures are served as `image/jpeg` with `nosniff` and a sandbox policy and never run. The setting can refer to 65 pictures at most (64 sessions plus the default), the store holds 66 files, so one upload still fits once old orphans have aged out. The remedy is **Log out all browsers**, then change the token.
- A browser that cannot decode your file says "This browser cannot read that picture. Try a JPEG or PNG."

**The other tabs**

- **Alerts** (alerts for the lead agent, snooze, wait before alerting, quiet hours): see [Notifications and activity](Notifications-and-activity.md). Snooze sits right under the alerts switch, because it is the one you want quickly.
- **Quota** (the Claude, Ollama and Radius readouts, the usage alert and the quota guard): see [Usage and quota](Usage-and-quota.md).
- **Replies** (quick replies): see [Replying to agents](Replying-to-agents.md).

## Settings

| Setting | Choices | Default | Stored |
|---|---|---|---|
| Color palette | Herdr Teal, Graphite, High contrast | Herdr Teal | server, all devices |
| Background (per session and default) | Use default, None, Preset (4), My picture | None | server, all devices |
| Picture strength | Strong, Medium, Faint | Strong for a preset, Medium for a picture | server, all devices |
| Show backgrounds on this device | On, Off | On | browser, this device |
| Interface text | Default, Large, Extra large | Default | browser, this device |
| Terminal text | Auto, 12, 14, 16, 18 px | Auto | browser, this device |

## Details for operators

- **What the stripper keeps.** The server never decodes a picture; it walks the bytes and drops everything that is not an image segment: all application segments (Exif with GPS, XMP, ICC, Photoshop, the thumbnail), all comments and everything after the first end of image. What stays is copied unchanged, including the tables and the compressed data, which could hold hidden bytes in a hostile file. They stay inside the picture; a browser refuses such a file.
- **Journal lines.** `background_upload { size, v }` (size in bytes and the content name, never the bytes), `background_refused { code }` (a fixed word such as `unauthorized`, `type`, `length`, `too_large`, `rate`, `invalid`, `full` or `failed`; a forged cookie is logged as `anonymous`) and `settings_change { key: "backgrounds", count }`.

## See also

- [Terminals: reading, control and history](Terminals-fill-and-control.md)
- [Notifications and activity](Notifications-and-activity.md)
- [Security model](Security-model.md)
- [Configuration reference](Configuration-reference.md)
