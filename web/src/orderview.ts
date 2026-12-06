// Pure helpers of the sidebar's edit-order mode (the state itself is sessionorder.ts).

export function orderRowView(index: number, count: number): { upDisabled: boolean; downDisabled: boolean } {
  return { upDisabled: index <= 0, downDisabled: index >= count - 1 };
}

/** Which button gets the focus after a move; `index` is the NEW 0-based position: the same direction's button, unless it is now disabled (the row hit an end), then the other one. */
export function focusAfterMove(index: number, count: number, dir: -1 | 1): "up" | "down" {
  const v = orderRowView(index, count);
  if (dir === -1) return v.upDisabled ? "down" : "up";
  return v.downDisabled ? "up" : "down";
}

/** The aria-live sentence; `index` is 0-based. */
export const movedText = (index: number, count: number): string => `moved to ${index + 1} of ${count}`;
