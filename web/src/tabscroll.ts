// Where the tab list must be scrolled so one item (the active tab with its pencil) is fully visible. Pure: positions are in the list's CONTENT coordinates
// (itemLeft = item.left - list.left + list.scrollLeft), so the caller measures once and assigns the result to `scrollLeft` (the page itself never scrolls).

/** Unchanged when the item is fully visible; its right edge at the list's right edge when clipped on the right; its left edge at the left edge when clipped on the left (or wider than the list). */
export function scrollLeftFor(listWidth: number, scrollLeft: number, itemLeft: number, itemWidth: number): number {
  if (![listWidth, scrollLeft, itemLeft, itemWidth].every(Number.isFinite)) return scrollLeft; // not measurable (hidden, detached): leave it
  const right = itemLeft + itemWidth;
  if (itemLeft >= scrollLeft && right <= scrollLeft + listWidth) return scrollLeft;
  if (itemLeft < scrollLeft || itemWidth > listWidth) return Math.max(0, itemLeft);
  return Math.max(0, right - listWidth);
}
