// The room's icons [lc62 A5d]: hand-written stroke paths on a 24x24 grid (no library, no remote asset). Icon.tsx draws them.
export type IconName = "session" | "ideas" | "queue" | "timeline" | "menu" | "settings" | "team" | "plus" | "terminal" | "chevron" | "paperclip" | "send" | "chat"
  | "layers" | "bars" | "doc" | "arrow-right" | "usage" | "diagnostics" | "activity" | "panel" | "more" | "check" | "bolt" | "circle" | "logout" | "search" | "chevron-right" | "chevron-down" | "chevron-left" | "close" | "copy" | "expand" | "restore" | "bookmark" | "sliders" | "info" | "filter" | "camera" | "user" | "flag" | "home";

export const ICON_PATHS: Record<IconName, string> = {
  home: "M3 11l9-8l9 8M5 9.5V21h5v-6h4v6h5V9.5", // lc130
  session: "M8 7l-5 5l5 5M16 7l5 5l-5 5",
  ideas: "M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z",
  queue: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  timeline: "M3 12h4l3-8l4 16l3-8h4",
  menu: "M4 7h16M4 12h16M4 17h16",
  settings: "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1l2.1-2.1M17 7l2.1-2.1",
  team: "M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.3c2 .6 3.5 2.4 3.5 5.7",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM16 8V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4",
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  restore: "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7",
  terminal: "M4 6l6 6l-6 6M13 18h7",
  chevron: "M6 9l6 6l6-6",
  paperclip: "M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9",
  chat: "M4 5h16v11H9l-5 4z",
  send: "M21 3L10 13.5M21 3l-6.5 18l-4-7.5l-7.5-4z",
  // lc67 C1-T3: the sidebar and top bar, shapes of the Team Room 2.0 mock-up sprite written as one path each
  usage: "M18 20V10M12 20V4M6 20v-6",
  diagnostics: "M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 9h6v6H9zM9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3",
  activity: "M22 12h-4l-3 9L9 3l-3 9H2",
  panel: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 3v18",
  more: "M12 12h.01M19 12h.01M5 12h.01",
  check: "M20 6L9 17l-5-5",
  bolt: "M13 2L3 14h9l-1 8l10-12h-9z",
  circle: "M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16z",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5l-5-5M21 12H9",
  bookmark: "M6 3h12v18l-6-4.5L6 21z",
  search: "M11 3a8 8 0 1 0 0 16a8 8 0 1 0 0-16M21 21l-4.35-4.35",
  "chevron-right": "M9 18l6-6l-6-6",
  "chevron-left": "M15 18l-6-6l6-6",
  "chevron-down": "M6 9l6 6l6-6", // the same shape as `chevron`, under the sidebar's name
  // lc91-a: the drawer menu, the search filters, the profile picture and Edit profile
  sliders: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4",
  info: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v5M12 8h.01",
  filter: "M3 5h18l-7 8v5l-4 2v-7z",
  camera: "M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 10.5a3 3 0 1 0 0 6a3 3 0 1 0 0-6",
  user: "M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8M4 21c0-4 3.6-6 8-6s8 2 8 6",
  flag: "M5 22V3h8l2 2h6v10h-6l-2-2H5", // lc98: Missions
  layers: "M12 3l9 5l-9 5l-9-5zM3 12l9 5l9-5M3 16l9 5l9-5", // lc98-f11: Highlights
  bars: "M4 4v16h16M8 7h7M8 11h11M8 15h5", // lc98-f11: Timeline
  doc: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7", // lc98-f11: a report
  "arrow-right": "M5 12h14M13 6l6 6l-6 6",
};
