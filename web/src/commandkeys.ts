// The command menu's keys [lc67 C2-T2]. Pure: a minimal event shape in, a command name out. The caller decides what to do with it and stops the event only when it got one.
export type CommandKey = "toggle" | "close" | "down" | "up" | "home" | "end" | "run" | "trap";

export interface KeyLike { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean; target?: unknown }

/** True for a target inside a terminal: the frame, or the xterm input textarea (which is inside it). Ctrl+K is "kill to end of line" there. */
export function isTerminalTarget(t: unknown): boolean {
  const closest = (t as { closest?: unknown } | null | undefined)?.closest;
  if (typeof closest !== "function") return false;
  const c = (sel: string): unknown => closest.call(t, sel);
  return !!c(".term-frame") || !!c(".xterm-helper-textarea");
}

const NAV: Readonly<Record<string, CommandKey>> = { Escape: "close", ArrowDown: "down", ArrowUp: "up", Home: "home", End: "end", Enter: "run" };

/**
 * `open`: the palette is on screen. Closed, only the toggle is a command (arrows, Enter, Tab and Escape belong to the page or the terminal).
 * Toggle = Ctrl or Cmd + K without Alt or Shift; Ctrl+K inside a terminal is left to the shell (Cmd+K is not a terminal key and always works).
 */
export function commandKey(e: KeyLike, open: boolean): CommandKey | undefined {
  if (e.isComposing === true) return undefined; // an IME candidate is being picked: Enter, Escape and the arrows are its
  if (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) return e.ctrlKey && !e.metaKey && isTerminalTarget(e.target) ? undefined : "toggle";
  if (!open) return undefined;
  if (e.key === "Tab") return e.ctrlKey || e.metaKey || e.altKey ? undefined : "trap";
  return e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !Object.hasOwn(NAV, e.key) ? undefined : NAV[e.key];
}
