// The command menu's view rules [lc67 C2-T3]. Pure: which row is active, the DOM ids, where a group header goes, the live region text, the shortcut label.
import type { CommandGroup, CommandItem } from "./commanditems.ts";
import type { CommandKey } from "./commandkeys.ts";

export const LIST_ID = "cmd-list";
/** The row INDEX, never the item id: item ids carry raw herdr text (a pane id, an idea id, a session name). */
export const optionId = (i: number): string => `cmd-opt-${i}`;

/** The active index after a move key (arrows wrap, Home/End jump); undefined for a key that does not move. -1 = nothing to select. */
export function moveActive(k: CommandKey, i: number, n: number): number | undefined {
  if (k !== "down" && k !== "up" && k !== "home" && k !== "end") return undefined;
  if (n <= 0) return -1;
  if (k === "home") return 0;
  if (k === "end") return n - 1;
  if (i < 0) return k === "down" ? 0 : n - 1;
  return (i + (k === "down" ? 1 : -1) + n) % n;
}

/** The group to print above row `i`: above the first row and wherever the group changes. */
export const headerAt = (items: readonly CommandItem[], i: number): CommandGroup | undefined => (i === 0 || items[i - 1]!.group !== items[i]!.group ? items[i]!.group : undefined);

export const resultsText = (n: number): string => (n === 0 ? "No results" : n === 1 ? "1 result" : `${n} results`);

/** The hint for the trigger: Cmd+K on Apple platforms, Ctrl+K elsewhere (the key handler accepts both). */
export const shortcutOf = (platform: string): { label: string; kbd: string } => (/Mac|iPhone|iPad|iPod/.test(platform) ? { label: "Cmd+K", kbd: "⌘K" } : { label: "Ctrl+K", kbd: "Ctrl K" });
