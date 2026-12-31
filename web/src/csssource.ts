// The app stylesheet is ten files (ui/ui.css is the 2nd, command.css the 3rd, ui/popover.css the 4th, ui/menu.css the 5th); their ORDER is the cascade (main.tsx imports them in this order) [lc63 T0a].
// NODE ONLY: tests read the sources through here (cssSource() = all ten joined in cascade order). App code must never import this file.
import { readFileSync } from "node:fs";

export const CSS_FILES = ["base.css", "ui/ui.css", "command.css", "ui/popover.css", "ui/menu.css", "shell.css", "panes.css", "chrome.css", "settings.css", "pages.css"] as const;
export type CssFile = (typeof CSS_FILES)[number];

export const cssFile = (name: CssFile): string => readFileSync(new URL(name, import.meta.url), "utf8");

export const cssSource = (): string => CSS_FILES.map(cssFile).join("\n");

/** The Team room's stylesheets (room/room.css, room-team.css, room-brief.css, room-queue.css, room-collab.css, room-avatar.css, room-drawer.css, room-drawer-info.css, room-conv.css, room-roster.css, usage-rings.css, room-avatarpicker.css, room-memberdialog.css, room-templates.css, work/work.css) the wizard's setup/setup.css and agents/agents.css: imported by their own pages, so they are not among CSS_FILES. Tests that scan "all CSS" read all of them. */
export const roomCssSource = (): string => ["room/room.css", "room/room-team.css", "room/room-brief.css", "room/room-queue.css", "room/room-collab.css", "room/room-avatar.css", "room/room-drawer.css", "room/room-drawer-info.css", "room/room-conv.css", "room/room-roster.css", "room/usage-rings.css", "room/room-avatarpicker.css", "room/room-memberdialog.css", "room/room-templates.css", "work/work.css", "setup/setup.css", "agents/agents.css"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");
