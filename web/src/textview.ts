// The wording of the Settings > Text size section (the values live in textsize.ts). Local, per-device values: no status line.
import type { TermTextId, UiTextId } from "./textsize.ts";

export const UI_TEXT_LABELS: Record<UiTextId, string> = { default: "Default", large: "Large", xlarge: "Extra large" };
export const TERM_TEXT_LABELS: Record<TermTextId, string> = { auto: "Auto", "12": "12 px", "14": "14 px", "16": "16 px", "18": "18 px" };

export const TEXT_NOTES = {
  device: "This device only. The home-screen app on an iPhone keeps its own choice.",
  fill: "On a desktop in fill mode a bigger text size makes herdr resize the panes, like resizing the window.",
  phone: "On a phone a wider pane scrolls sideways.",
} as const;
