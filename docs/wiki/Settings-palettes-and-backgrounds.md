# Settings, palettes and backgrounds

> Choose the light, dark or high-contrast look, put a picture behind your terminals, and learn where each setting is stored.

## What it is

The **settings** button in the sidebar footer (in the drawer on a phone) opens a **panel over the current view**: a right-hand panel on a desktop, a full-screen sheet on a phone. It is not a page: every terminal and control underneath stays alive, and a change shows live on the real terminals.

The panel has **seven tabs** along the top:

| Tab | Sections |
|---|---|
| **Appearance** | **Your profile** (your name and picture), **Color palette**, **Robot animation**, **Text size**, **Background**, **Agent drawer** (where the drawer opens, how much a tool call shows and whether long messages start expanded) |
| **Alerts** | **Alerts for the lead agent**, **Snooze alerts**, **Alert when the lead asks a question**, **Alert when a result needs approval**, **Wait before alerting**, **Quiet hours** |
| **Quota** | a link to **Usage & budget** (the quotas, today's spend and the monthly limits), **Alert when a usage limit is nearly used up**, **Pause agents near the quota limit** |
| **Replies** | **Quick replies** |
| **Providers & models** | **Default model** (which model new sessions and teams use), **Providers** (login, listed models, reply and tool tests, sign in, **Enter API key**), **Local and custom models** (**Add local Ollama**, **Add LM Studio, vLLM or another server**, **Manage connection**) |
| **Integrations** | connected assistants: the switch, their sessions and rights, requests waiting for you, activity, the port, remote sign-in (see [Agent API](Agent-API.md)) |
| **System health** | the verdict, the machine numbers and the versions (see [Diagnostics](Diagnostics.md)) |

Only the chosen tab is drawn. **Appearance** is the first tab; the choice is not kept, so the panel always opens on **Appearance**. A control that lives in another tab takes you there: a tap on the alert chip in the top bar opens **Alerts**. A usage ring in the top bar does not open the panel: it shows its own popover with a link to the **Usage & budget** page.

This page covers your name and picture, the palette, the text size and the backgrounds, all on **Appearance**, and the **Providers & models** tab. The other tabs are on their own pages (see below).

The whole app has **one design**, the Team look: a warm off-white page with white cards, soft borders, a blue accent and a sans-serif type. The palette only changes its colors. There is no second design to switch to. In **Appearance**, **Color palette** shows one card per palette, the chosen one marked.

![Settings > Appearance in the four palettes: Auto (here on a light device), Light, Dark and High contrast; the Color palette list shows the card of each with the chosen one marked, and the panel itself wears the palette](../screenshots/palettes.png)

## How to use it

**Set your name and picture**

1. Open **Settings > Appearance**, first section **Your profile**. **Edit profile** in the **Account** menu at the foot of the sidebar (on a phone: **More**, then **Account**) opens the same section.
2. The card shows a large picture (96 px at the default text size) with a camera badge. Tap the picture or **Upload picture** to pick a file, or drop an image file onto the card. JPEG, PNG and WebP work; SVG files and files over 25 MB are refused, and the card says why. Nothing is uploaded yet.
3. The crop opens: drag the picture (or use the arrow keys) to place it, pinch or use the **Zoom** slider (or **+** and **−**) between 1× and 4×, and watch the round preview. **Save** cuts the square, encodes it as a JPEG of 128 to 512 px under 200 KiB, uploads it and saves your profile; the crop stays until the server confirms. **Cancel** (or Esc) closes the crop and sends nothing, so the old picture stays. A failed upload keeps the crop open for another try.
4. Type a **Display name**; it is saved when you press Enter or leave the field. Up to 40 characters, with at least one letter or digit and common punctuation only. Empty means **You**.
5. **Restore default** (only when a custom picture is set) goes back to the default art. The new picture shows at once on your messages, in the decision inbox, on the activity timeline, on the ideas you added, beside **Account** at the foot of the sidebar and on the phone's **Account** tile.

Name and picture are only labels in this app: nothing is sent to an agent.

**Change a session's icon**

Every session has an icon next to its name in the session list and at the top left of the sidebar. Without a picture it is automatic: up to two upper-case letters in one of six colours, both taken from the session name. The name is split at `-`, `_` and `.`; the icon takes the first letter of the first two parts, or the first two characters when there is only one part (`shop-api` gives `SA`, `shop` gives `SH`). The same name gives the same icon on every device and after a restart. Two sessions can share letters and colour (`shop-api` and `shop-app`).

1. Open the menu **⋯** of the session in the session list (on a phone: **More > Sessions**) and choose **Change icon…**. Every listed session that is not starting has the menu item.
2. Choose **Choose picture** or drop an image file onto the dialog. JPEG, PNG and WebP work; SVG files are refused. Nothing is uploaded yet.
3. The crop opens with a square preview: drag the picture (or use the arrow keys) to place it, pinch or use the **Zoom** slider (or **+** and **−**) between 1× and 4×, then **Save**. The browser cuts a square, encodes it as a 128 × 128 px JPEG of at most 32 KiB, uploads it and saves the session's icon; the crop stays until the server confirms. **Cancel** (or Esc) closes the crop and sends nothing.
4. **Use automatic icon** (only when a session has a picture) removes the picture and brings the automatic icon back.

The picture is shared by all devices, like the other settings. It shows at the top left of the sidebar (also when the sidebar is collapsed), in the session's row before its name (the status dot stays), and on a phone in **More > Sessions** and in the drawer of the terminal pages. Other phone pages have no brand icon. Pages without a session of their own, such as **Activity**, **Usage** and the Settings panel, keep the icon of the last session you looked at; without a remembered session they use the first running one. No session, or a session that is not in the list, shows the Relay logo. The browser tab icon does not change.

**Limits of the icons.** At most 64 sessions can have their own picture. When a 65th session would get one, the browser first drops entries of sessions that are no longer in the loaded session list; if 64 sessions still in use hold one, the dialog says **64 sessions already have their own picture** and nothing is sent. A deleted session keeps its entry, so a new session with the same name gets the picture back; a renamed session counts as a new one. Transparent areas in the picture are filled with the terminal background of the device that uploads it. A picture that fails to load falls back to the automatic icon.

**Pick a color palette**

1. Open **Settings > Appearance**, row **Color palette**.
2. Choose **Auto (follow the device)** (the default), **Light**, **Dark** or **High contrast**. The whole interface follows at once; there is no save button.
   - **Auto** shows Light or Dark, whichever your device is set to, and changes with it. The browser's address bar color follows too.
   - **High contrast** is black and white with strong accent colors, for readability.
3. With the keyboard, the arrow keys move and select in the group; Enter and Space select the focused card.
4. The status line says `Saved` when the server accepted the change and pushed it to every open browser.

**Put a picture behind the terminals**

1. Open **Settings > Appearance**, section **Background**.
2. Choose the scope: **This session: <name>** or **Default**. A [session](Home.md#session) without a choice of its own shows the default.
3. Choose **Use default** (session scope only), **None**, **Preset** or **My picture**.
4. For a preset tap one of the four swatches: **Aurora**, **Dusk**, **Dots** or **Waves**.
5. For your own photo tap **Choose a picture…** and pick an image. The browser shrinks and re-encodes it, then uploads it. **Remove picture** takes it away again.
6. Choose the **Picture strength**: **Strong**, **Medium** or **Faint**. Strong shows the picture the most; Faint keeps the text easiest to read.
7. To hide pictures on one device only, turn **Show backgrounds on this device** to **Off**.

The pictures below show the result behind the terminals, the three strengths side by side and the Background section of the panel on a phone.

![The pane grid of the session shop with a picture behind the four panes](../screenshots/background-desktop.png)

![The right part of the pane grid at the three picture strengths: Strong, Medium and Faint](../screenshots/background-strengths.png)

![The Settings panel on a phone: the Background section with the scope (This session: shop), the choice (My picture), the four preset swatches, the picture buttons, the strength chips, the button for this device and the notes](../screenshots/phone-background-settings.png)

## Providers and models

The **Providers & models** tab holds the one model choice and the provider rows; setup step 4 uses the same controls.

**Choose the default model**

1. Open **Settings > Providers & models**, row **Default model**. Under the heading **Which model should new sessions use?** choose one:
   - **Keep the current model mix** (only on an existing install): every team role keeps its standard model, a Solo start uses pi's default, and nothing changes from older versions. This is `modelDefault: unset`.
   - **Use Pi's default (usually <provider/id>)**: pi is started without a model flag for new sessions and team agents. A team uses pi's listed default at start; this is what a new install gets.
   - **Use this model in Relay**: press **Choose a model** (or the model button when one is already chosen) and pick a provider and model. Every agent without an explicit choice of its own starts on this model.
2. The change is saved at once as `modelDefault` in `settings.json` and reaches every open browser. pi's own default model is never changed.
3. Changing away from **Keep the current model mix** when a saved team preset has open roles (roles without a saved model) first lists those presets and the roles that would change; **Use it** saves the new choice, **Cancel** leaves it as it was.
4. A hint under the choice says that with a default chosen here, teams cannot start in container sessions; choose **Keep the current model mix** to run container teams again. A model that pi no longer lists blocks a start until you choose another one or keep the mix.

**Check providers and tests**

1. Row **Providers** shows the same rows as setup step 4: a provider mark, a login word, the listed models, two test words and a hint line with Relay's billing word and where prompts and code go.
   - Built-in providers read **Login saved (API key)** or **Login saved (subscription)**, never "Signed in"; extension, custom and endpoint providers read **Login not verified**, and a custom provider with a key reads **Set up in pi**. After a refused login test the row adds **The last test was refused: sign in, then test again**.
   - The model count reads **N models listed**, **No models listed** or **Model list not read**.
   - The billing line is fixed guidance, not a provider reading: **Billed per use**, **Uses your plan**, **Billed per use as extra usage, not from your Claude plan**, **Usually billed per use** or **Billing not known**. The destination line says **Prompts and code go to <provider>.**, **... to your server on this computer / the server on your network / that server on the internet.**, or **... where the `claude` program sends them.** See [Provider compatibility](Provider-compatibility.md).
   - If a key exists only in the environment of Relay's service, the row says Relay does not use it and points to `/login <id>` in pi.
2. **Test reply** and **Test tools** are separate and start at **Not verified** (or show the saved mark). Pick a model in **Model to test** when the provider lists more than one. Press **Test reply** or **Test tools**; each asks first and **Yes, send it** runs it. The reply test sends one short message; the tool test asks the model to call the harmless `relay_check` tool once in an empty temporary folder. A passing result shows **Answered in X s** or **Tool call worked** with the model and time; a failure is a fixed word: **No answer in 60 s: check the provider, then test again**, **Login refused: sign in again**, **Model not found: choose another model**, **Not reachable: check that the provider runs and the network**, **No tool call: choose a model with tool support**, **Rate limit reached: wait, then test again**, **No credit left: add credit or choose another provider**, or **Failed: try this model in pi to see why**. Provider text and pi errors are never shown or logged.
3. Limits: one test at a time, at most 60 seconds each, at least 10 seconds apart, at most 20 per hour for the server. A test never retries by itself.
4. A provider from another extension that pi does not know has its reply test run with your installed extensions (the confirm says so) and shows **Tool support not verified** instead of a tool test. A provider that lists no models is not offered a test.
5. **Sign in** appears for built-in providers whose state could be read and for extension providers with listed models (there is no package check in Settings). It starts or reuses a sign-in session and sends `/login <id>`; **Claude Code (claude-bridge)** uses the `claude` login and has no Sign in button. An extension provider with no listed models has no Sign in button in Settings; sign in from pi. A custom provider has no Sign in button. A Relay local/custom connection shows **Sign in** only while its row lists no models or its last test was refused for login.
6. **Another provider** adds a provider id (letters, digits and `. _ -`, at most 40 characters) to the rows; **Check again** refreshes the states and the model list.
7. **Test marks survive a restart.** The last reply and tool mark per provider (model, fixed word, time, milliseconds) is kept in `~/.config/herdr-webui/provider-marks.json` (mode `0600`, at most 64 providers and 64 KiB, no secret, provider name or model response). A missing, corrupt, foreign-owned or others-readable file is ignored. A mark older than seven days adds **Old result: test again**. Saving a new key clears that provider's marks and asks pi for a fresh model list.
8. **Enter API key** appears on OpenAI, Anthropic, OpenRouter and on a Relay local/custom connection. It asks pi's own login to save the key (1024 characters at most, no spaces, no `$`, no leading `!`). The field is cleared when you cancel or leave; the page never shows the key again. The confirm says pi keeps it as plain text in `~/.pi/agent/auth.json` on the Relay computer, where your user and agents running as you can read it, and that it does not go into containers. If a login is already saved, Relay asks for the key again and then asks **Replace the saved ...? It cannot be brought back.** The browser refuses to send a key over plain `http://` from another computer; use a browser on the Relay computer or an `https://` proxy on that computer. A refusal is a fixed sentence (wrong folder, unsafe or foreign-owned pi files, an `auth.json` others can read, a provider base URL moved in `models.json`, a key pi asks more than a key for, or a login changed while you were entering). A successful save says **Key saved. Use Test reply to check that it works.**
9. **Local and custom models** sits under the rows. **Add local Ollama** fills in `Ollama (local)` and `http://localhost:11434/v1`; **Add LM Studio, vLLM or another server** opens an empty form. Fill in the name, server address, whether it needs a key, the model id (or **Find models**), the context window, press **Preview** and then **Yes, connect**. **Find models** sends no key, no proxy and follows no redirects. Relay writes only its own block into pi's `models.json` and refuses comments, invalid JSON, a symlink or a file others can read. A key is entered afterwards with **Enter API key** on its row or `/login <id>` in pi. **Manage connection** opens **Change or repair**, **Disconnect…** and the list of default, preset, template and running sessions that use it. See [Local models and offline use](Local-models-and-offline.md).

## Where settings live

The quick answer to "is this setting shared by my devices?":

- **On the server, shared by all your devices:** your name and picture, the palette, the wait before alerting, the order of the sessions, the quick replies, the snooze, the quiet hours, the usage alert, the two opt-in question and result alert switches, the quota guard, the quota failover, the backgrounds, the session icons, the monthly spend limits, your saved team presets and the Relay default model (`modelDefault`). A change reaches every open browser live, also after a dropped connection.
- **In your browser, per device:** the sidebar width (`hw.sidebar`), the text-size choices (`hw.uitext`, `hw.termtext`), the switch **Show backgrounds on this device** (`hw.bgoff`), the drawer and reading preferences (`hw.drawertab`, `hw.readmode`, `hw.longmessages`), **Robot animation** (`hw.anim`), the roster view and **Show models** choices (`hw.roster.view`, `hw.roster.models`), bookmarks and read markers, the two activity cursors (IndexedDB `hw-activity`) and the login cookie. The service worker's cache holds the rendered page, which carries the palette name (harmless).
- The file on the server is `settings.json`, next to `config.json` in `~/.config/herdr-webui/`. A **missing** file is the normal first run (defaults: auto, 2 min). A corrupt, oversize, unreadable or unknown-valued file gives the defaults plus one [journal](Home.md#journal) line that never contains the content. The server writes the file about one second after a change. It is one JSON object with one key per setting: `owner`, `palette`, `alertDelay`, `sessionOrder`, `quickReplies`, `snooze`, `quietHours`, `usageAlert`, `decisionAlerts`, `quotaGuard`, `quotaFailover`, `backgrounds`, `sessionIcons`, `budgets` (the monthly spend limits per session), `teamPresets` and `modelDefault` (`{ mode: "unset" }`, `{ mode: "pi" }` or `{ mode: "model", ref: "<provider>/<id>" }`).

## Text size

Two controls in **Settings > Appearance**, section **Text size**, both per device and kept in your browser:

1. **Interface text**: **Default**, **Large** or **Extra large** (100 %, 115 %, 130 %). The whole interface grows with it. Touch targets stay at least 44 px.
2. **Terminal text**: **Auto**, **12 px**, **14 px**, **16 px** or **18 px**. It applies to the single view and the zoom view only.

- **Auto** is what the terminal did before: [fill mode](Home.md#fill-mode) uses 14 px in grid cells and in the single and zoom views, and the other views fit their width.
- **In fill mode on a desktop** a fixed terminal size, or a bigger interface text (which makes the sidebar and the [pane](Home.md#pane) header grow), makes herdr resize the real panes, like resizing the browser window. Panes never get fewer than **80 columns**.
- **On a phone or tablet** a bigger terminal text means fewer columns in the filled view. Auto is 14 px; 16 px stays 16 px, and the pane never gets fewer than **32 columns** (the font shrinks only below that). The page and the terminal do not scroll sideways. Grid cells keep their 14 px font.
- **`?singlefont=` in the address still wins** over the setting. The grid cells keep fitting their own font; the setting does not touch them.
- The home-screen app on an iPhone keeps its own choice, separate from the browser.

## Good to know

- **While the panel is open, the page behind is inert:** nothing typed, clicked or zoomed behind it reaches a pane. That needs iOS Safari 15.5 or Chromium 102 or newer; on older engines clicks and selection are blocked but not the keyboard.
- **Back closes the panel.** Opening it pushes one history entry, so the browser's Back (and iOS back) closes it; Esc and **Close** work too. Inside the crop step, Esc cancels the crop only. After a reload with the panel open, that one Back press does nothing.

**Palettes**

- **The terminals stay dark in every palette**, also in Light: the colors that programs print are made for a dark ground, so the terminal is a dark card on the light page. Only High contrast changes the terminal colors.
- A palette change never resizes or reconnects a terminal.
- The server paints the palette into the page it sends, so there is no flash on the next load. For Auto it sends both the light and the dark address-bar color and lets the device choose.
- **Older palette names.** A `settings.json` written by an earlier version may hold `teal` or `graphite`. Both are read as **Dark**, always: the file is not rewritten, so `teal` may stay in it for good and still means Dark. The panel offers only the four palettes above.

**Backgrounds**

- **Strength labels.** The setting file calls it the dimming (`subtle`, `medium`, `strong`). The veil over the picture is 78 %, 86 % or 94 % of the terminal background, so **Strong** picture is a 78 % veil, **Medium** 86 % and **Faint** 94 %. A **new preset starts at Strong**, a **new picture at Medium**.
- **Readability.** The terminal colors do not depend on the page palette, so the same proof holds in Auto, Light and Dark. The default text keeps a contrast of at least 4.5 against a white picture at every strength, and the colored text (ANSI colors) keeps at least 3.0. High contrast has its own terminal colors and passes the same test.
- **Your photo.** The browser shrinks it (long edge at most 1600 px, JPEG, at most 400 KiB) and uploads it. The server strips the metadata again and stores it under a name made from its content. The picture is drawn behind the terminal area with one dimming veil. A session without a background looks exactly as before.
- **Your profile picture.** The avatar uses the same store and upload: the browser sends a JPEG of 128 to 512 px and at most 200 KiB. The server's own limits are looser (a JPEG up to 512 KiB, sides 16 to 2048 px) and apply to every signed-in client, so a client other than this page can store a larger picture. Avatar, background and session-icon uploads share one rate limit of **6 per minute** per login (2 per second): a seventh Save within a minute fails and the status line says "The upload failed. Try again in a few minutes." A small file that decodes into a huge picture can still exhaust the owner's own tab while it decodes; nothing is uploaded then.
- **Session icons.** A session's own picture is a 128 × 128 px JPEG of at most 32 KiB, uploaded through the same store and saved in `sessionIcons` as session name to picture id. The browser fills transparent areas with the terminal background of the device that uploads it, and the server strips the metadata again. The setting holds at most 64 entries; the pictures are kept while a session icon refers to them.
- **Where the files live:** `~/.local/share/herdr-webui/backgrounds/` (directory 0700, files 0600), at most 131 files: 64 session icons, 66 background pictures and your avatar; the browser makes icons at most 32 KiB; the server accepts up to 512 KiB per file, so the worst case is about 65 MiB. There is **no delete button**: a file that nothing refers to and that is older than 10 minutes is removed at the next upload, so a picture you upload but never save (or an icon you remove with **Use automatic icon**) disappears by the same rule. To remove everything, delete the folder; the app recreates it on the next upload.
- **The browser cache.** A picture (a background, a session icon or your avatar) is served with `Cache-Control: private, max-age=31536000, immutable`, so its bytes stay in the device's HTTP cache after you log out. They are decorative; clear the browser cache if that bothers you.
- **A stolen login can** fill the picture store (uploads then answer "The picture store is full" for as long as it keeps uploading, and up to 10 minutes after), download your uploaded pictures (`/api/bg?v=...` serves every picture of the instance to a logged-in browser), and show a picture, preset or session icon on all your devices. All of that is cosmetic: pictures are served as `image/jpeg` with `nosniff` and a sandbox policy and never run. The settings can refer to at most 129 pictures: 64 session backgrounds plus the default, and 64 session icons; with your avatar that is at most 130 in use. The store holds 131 files, so one new upload still fits once old orphans have aged out. The remedy is **Log out all browsers**, then change the token.
- A browser that cannot decode your file says "This browser cannot read that picture. Try a JPEG or PNG."

**Set the agent drawer**

1. Open **Settings > Appearance**, section **Agent drawer**.
2. Row **Opens on** picks the tab the drawer opens with: **Conversation**, **Overview** or **Activity**. The browser remembers the choice for this device.
3. Row **Conversation detail** picks how much a tool call shows: **Clean** counts the tool calls, **Detailed** also names them, **Technical** opens everything. Messages are never hidden. The drawer's **⋯** menu has the same three choices under **Reading mode**. The browser remembers the choice for this device.
4. Row **Long messages** chooses **Folded** (the default) or **Expanded**. **Expanded** opens long messages unfolded in the agent drawer's Conversation tab and on the Conversations page; **Show all** and **Show less** still work. The browser remembers the choice for this device.

**Set the robots**

1. Open **Settings > Appearance**, row **Robot animation**, and choose **Off**, **Calm** or **Full** (the default). **Calm** moves only robots that work or wait for you; **Off** stops robot movement.
2. Your system's **reduce motion** setting always wins, and the choice is kept in this browser on this device only.

**The other tabs**

- **Alerts** (alerts for the lead agent, snooze, **Alert when the lead asks a question**, **Alert when a result needs approval**, wait before alerting, quiet hours): see [Notifications and activity](Notifications-and-activity.md). Snooze sits right under the alerts switch, because it is the one you want quickly.
- **Quota** (a link to **Usage & budget**, the usage alert and the quota guard): see [Usage and quota](Usage-and-quota.md).
- **Replies** (quick replies): see [Replying to agents](Replying-to-agents.md).
- **Providers & models** (the default model for new sessions and the provider rows): see **Providers and models** above.
- **System health** (the verdict, the machine numbers and the versions): see [Diagnostics](Diagnostics.md).

## Settings

| Setting | Choices | Default | Stored |
|---|---|---|---|
| Your name and picture | display name and a square JPEG picture | You and the default art | server, all devices |
| Color palette | Auto, Light, Dark, High contrast | Auto | server, all devices |
| Background (per session and default) | Use default, None, Preset (4), My picture | None | server, all devices |
| Session icon | automatic or own picture | automatic | server, all devices |
| Picture strength | Strong, Medium, Faint | Strong for a preset, Medium for a picture | server, all devices |
| Show backgrounds on this device | On, Off | On | browser, this device |
| Interface text | Default, Large, Extra large | Default | browser, this device |
| Terminal text | Auto, 12, 14, 16, 18 px | Auto | browser, this device |
| Robot animation | Off, Calm, Full | Full | browser, this device |
| Long messages | Folded, Expanded | Folded | browser, this device |
| Alert when the lead asks a question | On, Off | Off | server, all devices |
| Alert when a result needs approval | On, Off | Off | server, all devices |
| Default model (`modelDefault`) | Keep the current model mix, Use Pi's default, Use this model in Relay | Keep the current model mix (existing install); a new install saves Use Pi's default | server, all devices |

## Details for operators

- **What the stripper keeps.** The server never decodes a picture; it walks the bytes and drops everything that is not an image segment: all application segments (Exif with GPS, XMP, ICC, Photoshop, the thumbnail), all comments and everything after the first end of image. What stays is copied unchanged, including the tables and the compressed data, which could hold hidden bytes in a hostile file. They stay inside the picture; a browser refuses such a file.
- **Journal lines.** `background_upload { size, v }` (size in bytes and the content name, never the bytes), `background_refused { code }` (a fixed word such as `unauthorized`, `type`, `length`, `too_large`, `rate`, `invalid`, `full` or `failed`; a forged cookie is logged as `anonymous`) and `settings_change { key: "backgrounds", count }`, `settings_change { key: "sessionIcons", count }`, and for your profile `settings_change { key: "owner", name, avatar }` (presence only, 0 or 1, never the name or the picture name).

## See also

- [Terminals: reading, control and history](Terminals-fill-and-control.md)
- [Notifications and activity](Notifications-and-activity.md)
- [Install pi and providers](Install-pi-and-providers.md)
- [Provider compatibility](Provider-compatibility.md)
- [Local models and offline use](Local-models-and-offline.md)
- [Security model](Security-model.md)
- [Configuration reference](Configuration-reference.md)
