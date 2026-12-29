# Session icon

Status: built (v0.6.0), without the browser tab icon (reviewed by the architect).

## Intent

The icon at the top left of the sidebar is the same Relay logo for every session. Each session gets its own icon, so sessions can be told apart at a glance.

## Approaches

1. Automatic only: nothing to set up, but the look cannot be chosen.
2. Upload only: exactly the chosen picture, but all sessions without one look alike.
3. **Both (the owner's choice):** an automatic icon that works at once, replaceable by an own picture.

## What the user sees

### Automatic icon

- A rounded tile with up to two letters in upper case, in one of six colours picked from the session name. The same name gives the same icon on every device and after a restart.
- Letters: split the name at `-`, `_` and `.`, skip empty parts, take the first letter of the first two parts; with one part, its first two characters.
- Two sessions can share letters and colour (`shop-api`, `shop-app`): the automatic icon does not guarantee a difference. The own picture is the way out.

### Own picture

- "Change icon..." in the session's menu, offered for every listed session (today the menu is missing for disconnected and incompatible sessions). The dialog is hosted by the Shell, like the stop and delete dialogs.
- Choose or drop a picture, crop it to a square (the crop gets a square shape option), save. "Use automatic icon" removes it.
- Known limits: transparent areas are filled with the terminal background of the device that uploads; SVG files are refused.

### Where the icon shows

- Top left of the sidebar, also when collapsed.
- The session's row in the list, before the name. The status dot always stays. Collapsed sidebar: the icon with the dot at its corner. Rows in reorder mode get the icon too; rows of a session being created do not.
- Phone: in More > Sessions and in the drawer of the terminal pages. Other phone pages have no brand icon and get none.

### Which session

The one the sidebar already points at: pages such as Activity and Usage, and the Settings panel, keep the last one. Without a remembered session the first running one is used. A session that is not in the list, or no session at all, shows the Relay logo.

## How

- A new server setting `sessionIcons`: session name to picture id, at most 64 entries, strict parser like `backgrounds`. It applies to all devices. Two saves at the same moment: the later one wins, as with backgrounds.
- The picture reuses the upload path of the owner's picture (decode, crop, encode, upload) with its own save: JPEG, metadata removed, served only after login.
- **Size:** 128 x 128 px, at most 32 KiB, made so by the browser; the server's own limit stays 512 KiB. 64 icons are then 2 MiB. Without this cap the pictures alone could pass the backup file limit of 64 MiB, and there would be no backup at all.
- The picture store's cleanup counts `sessionIcons` as in use, and its file limit grows from 67 by 64.
- A deleted session keeps its entry, so a new session of the same name gets the picture back. A renamed session counts as a new one. Only when a 65th entry would be added does the browser drop all entries that are not in the loaded, non-empty session list. If 64 are still in use: "64 sessions already have their own picture", nothing is sent.
- A picture that fails to load falls back to the automatic icon.
- Colours live in the palette blocks with a contrast check for the letters; no `style` attributes. Icons are decorative: the session name stays as text.
- Backup and restore carry the setting and the pictures.
- Going back to the previous release (`setup.sh back`): the own pictures are kept only until the first settings change or picture upload on the old version; after that they must be chosen again. Nothing else is lost.
- To update as well: the test that pins the file limit of 67, and the wiki pages `Settings-palettes-and-backgrounds.md` and `Backup-and-restore.md`.

## Not included

- The installed app icon on a phone's home screen (one per installation).
- The icon in push notifications.
- The session icon on the browser tab (owner: build without it; it can follow later).
- Emoji or a gallery of ready-made icons.
- A change to the login page.

## Left to the builder

The six colour values and the dialog layout.
