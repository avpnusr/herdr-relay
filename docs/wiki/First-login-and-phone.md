# First login and the phone app

> Sign in for the first time, put the app on your phone's Home Screen and learn what is different on a touch screen.

## What it is

herdr-webui asks for one login token. On a first start with `deploy/setup.sh web`, the page asks for a one-time setup code and then shows you the login token it creates **once**. On any other start, create the token once on the host with `init`; the app shows it to you **once**. After you sign in, the browser keeps a cookie for 30 days, also when the service restarts (details: [Security model](Security-model.md)).

On a phone you can install the app: it then opens full screen, without the browser bars, and it is the only way to receive push alerts on an iPhone.

## How to use it

**Sign in**

**First start with the web wizard.** With no login token yet, `deploy/setup.sh web` prints the address and a one-time setup code. Open the address (use the printed `ssh -L` command first on a remote server), enter the code, save the login token the page shows once, and the wizard opens. Details: [Setup wizard](Setup-wizard.md#first-start-in-the-browser).

1. Open the address of your herdr-webui (for example `https://webui.example.lan`).
2. Type the login token into the **Token** field and tap **Sign in**.
3. If the token is wrong you see only "Login failed." The message never says which part was wrong.
4. After 10 tries from one address within 10 minutes (50 from all addresses together), every try fails with "Login failed." for the rest of those 10 minutes, even with the right token. Wait and try again. The limits are in [Security model](Security-model.md).

**Install it on an iPhone**

1. Open the address in **Safari** (not inside another app).
2. Tap **Share**, then **Add to Home Screen**.
3. Open the app from the new icon. Push alerts only work from that icon, not from a Safari tab. See [Notifications and activity](Notifications-and-activity.md).

**Install it on Android**

1. Open the address in Chrome.
2. Use the browser menu and choose to install or add the app to the Home Screen.

On a phone the terminals page keeps its own slim rows: the top bar with the session switcher, the search button and a usage ring, the **‹ Team room** back link with the session name and the **Spaces** menu, the tab strip with a **☰** button, the chips of the panes and one pane per screen.

![A single pane on a phone: the top bar with the session switcher shop, the search button and a usage ring, the Team room back link with the session name and the Spaces menu, the tab strip with the tab discounts, the chips of the panes (working lead, done tests, blocked …) and one pane whose header has Take control, History, Reply and the ⋯ button](../screenshots/phone-terminal.png)

**Find your way around on a phone**

1. The bottom bar has **Home**, **Team**, **Chat**, **Ideas** and **More**. **Home** opens the [Home page](Home-page.md); on Home (or without a session) the bar shows only **Home** and **More**. **More** opens a sheet with the destinations of the sidebar: **Sessions** (a [session](Home.md#session) or a [space](Home.md#space)), **My team** (the agents of the session), the worker queue, the **Activity** page, **Usage**, **Settings**, **Diagnostics**, **Terminals** and **Account** (with **Edit profile**, **Log out** and **Log out all browsers**). The terminals page has no bottom bar; its **☰** button in the tab strip opens the sidebar drawer.
2. A tab with several [panes](Home.md#pane) shows **one pane per screen**. Chips above the terminal switch between the panes of the tab, and the pane header below then drops the name and state it would only repeat.
3. A touch keyboard row (**Esc**, **Tab**, **Ctrl**, the arrow keys) appears under a terminal **only while you control that pane**; read-only it takes no room (see [Terminals: reading, control and history](Terminals-fill-and-control.md)). The **⋯** menu for the directory, the rows chip and Zoom sits in that same pane header.
4. The top bar of a phone holds the session you are in, the search button and the usage rings. When the rings do not fit, one ring (the most critical provider) stands for all of them and opens a sheet with every provider (see [Usage and quota](Usage-and-quota.md)).
5. To answer an agent without a terminal keyboard, tap **Reply** on its pane (see [Replying to agents](Replying-to-agents.md)).
6. The **Paste** button of a controlled pane sends the clipboard text to the terminal. A single line that ends in a line break is inserted without it; press Enter yourself.

## Good to know

- **HTTPS is needed on a phone.** Installing the app and push alerts do not work over plain `http://`. Put a reverse proxy with HTTPS in front of the service. See [Install](Install.md).
- **Touch targets are at least 44 px.** A bigger interface text makes them larger, never smaller. See [Settings, palettes and backgrounds](Settings-palettes-and-backgrounds.md).
- **Phones also size the terminal.** [Fill mode](Home.md#fill-mode) works on a phone, tablet, narrow window and zoom view too: the real pane is resized to the screen by itself (about 45 columns at 14 px on a 390 px phone). The device in use sets the size; an idle one gives way, and a pane where you pressed Take control is left alone. Opening the on-screen keyboard does not resize the pane. `?fill=off` keeps the old side-scrolling view. See [Terminals: reading, control and history](Terminals-fill-and-control.md).
- **The connection can drop.** iOS closes the connection whenever the app goes to the background. The chip at the foot of the sidebar then says "Reconnecting…", terminals reopen [read-only](Home.md#read-only-and-control) when the connection is back, and a request you made while disconnected is not sent ("Not connected: the request was not sent.").
- **Offline is only a fallback.** A service worker keeps a copy of the app page so it can open without a network. Sessions, terminals and alerts need the server; nothing from `/api` or the live connection is cached.
- **"Log out"** ends this browser's login. **"Log out all browsers"** ends every login at once, also the ones on other devices, and removes the stored push subscriptions. A login lasts 30 days from sign-in, and alerts on a device end when its login ends ([details](Notifications-and-activity.md)). Use **Log out all browsers** if a phone is lost. After that, change the token with `rotate` and restart the service; a new token ends all saved logins too.
- **Text size.** If the text is small on your phone, make the interface text **Large** or **Extra large**, per device, in Settings.
- **A restart of the service keeps your browser signed in** for the rest of the 30 days, because logins are saved (only hashes of the cookies, not the cookies) and tied to the current token. **Log out** ends this browser, **Log out all browsers** ends all logins, and a new token ends all of them. Running sessions keep running.
- **After an update**, pull, build and restart as described in [Install](Install.md), then swipe the app away and open it once. An iOS app restored from memory keeps the old page.
- **Where is the journal (the service log)?** `journalctl --user -u herdr-webui`. See [Troubleshooting](Troubleshooting.md).

## See also

- Next: [Sessions and the pane grid](Sessions-and-the-pane-grid.md)
- [Install](Install.md)
- [Notifications and activity](Notifications-and-activity.md)
- [Security model](Security-model.md)
- [Troubleshooting](Troubleshooting.md)
