// Grid tail view: which panes the user switched to the whole pane. In memory only (resets on reload; no localStorage key), keyed by paneKey(session, pane).
import { signal } from "./store.ts";
import type { PaneVariant } from "./term.ts";

/** A signal, so every cell re-renders when a choice changes. A new Set per change: the signal compares by identity. */
export const wholePanes = signal<ReadonlySet<string>>(new Set());

export const isWhole = (key: string): boolean => wholePanes.get().has(key);

export function toggleWhole(key: string): void {
  const next = new Set(wholePanes.get());
  if (!next.delete(key)) next.add(key);
  wholePanes.set(next);
}

export const resetTailView = (): void => wholePanes.set(new Set());

/** The `data-cut` value of the terminal box: only grid cells carry it (single and zoom stay byte-identical); `cut` rows are hidden above. */
export const cutAttr = (variant: PaneVariant, cut: number): string | undefined => (variant === "cell" ? String(Math.max(0, cut)) : undefined);

export interface SizeChip { button: boolean; text: string; title: string; pressed?: boolean }

/**
 * The size chip of a pane header. In grid cells it becomes the tail/whole toggle (aria-pressed: true = whole); single and zoom keep the plain chip (`N rows`).
 * `pending` = a toggle happened just now: going back to the tail the first refit still runs at the whole font where nothing is cut, and a span in between
 * would unmount the button (keyboard focus lost), so the button stays until the cut shows or the flag ends.
 */
export function sizeChip(i: { variant: PaneVariant; rows: number; vis: number; cut: number; whole: boolean; pending: boolean }): SizeChip {
  if (i.variant === "cell" && i.whole) return { button: true, text: `${i.rows} rows`, title: "Show the bottom of the pane", pressed: true };
  if (i.variant === "cell" && i.cut > 0) return { button: true, text: `${i.vis} of ${i.rows} rows`, title: "Show the whole pane", pressed: false };
  if (i.variant === "cell" && i.pending) return { button: true, text: `${i.rows} rows`, title: "Show the whole pane", pressed: false };
  return { button: false, text: `${i.rows} rows`, title: "rows of the displayed terminal" };
}

/** Shown while controlling a pane whose cursor row is among the cut rows (typing would not be visible). */
export const cursorMarker = (controlling: boolean, hidden: boolean): string | undefined => (controlling && hidden ? "cursor hidden above" : undefined);
