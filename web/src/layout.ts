// Pure layout helpers for the main area: where each pane goes, which panes get a live stream, how wide the used text is.
import type { TabLayout, TabNode } from "../../src/shared/protocol.ts";

/** A pane's rectangle in percent of the main area (0..100). Components feed it to the --x --y --w --h custom properties. */
export interface Cell { paneId: string; left: number; top: number; width: number; height: number }

const pct = (v: number, total: number): number => Math.round((v / total) * 100 * 1000) / 1000;

const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * herdr's rectangles are proportions only (spec). Consistent = a finite positive area, every tab pane has exactly one rectangle,
 * no rectangle belongs to another tab, all rectangles are non-negative, non-empty, inside the area and do not overlap.
 * The server already checks this; the client checks again because the tree is not a trust boundary it can skip.
 */
export function isConsistentLayout(layout: TabLayout, paneIds: string[]): boolean {
  if (!isNum(layout.width) || !isNum(layout.height) || layout.width <= 0 || layout.height <= 0) return false;
  if (layout.panes.length !== paneIds.length) return false;
  const want = new Set(paneIds);
  const seen = new Set<string>();
  for (const r of layout.panes) {
    if (!want.has(r.paneId) || seen.has(r.paneId)) return false;
    seen.add(r.paneId);
    if (![r.x, r.y, r.w, r.h].every(isNum) || r.x < 0 || r.y < 0 || r.w <= 0 || r.h <= 0) return false;
    if (r.x + r.w > layout.width || r.y + r.h > layout.height) return false;
  }
  const p = layout.panes;
  for (let i = 0; i < p.length; i++) {
    for (let j = i + 1; j < p.length; j++) {
      if (p[i].x < p[j].x + p[j].w && p[j].x < p[i].x + p[i].w && p[i].y < p[j].y + p[j].h && p[j].y < p[i].y + p[i].h) return false;
    }
  }
  return true;
}

/** `ceil(sqrt(n))` columns; the last row's cells share its full width. */
function evenGrid(paneIds: string[]): Cell[] {
  const n = paneIds.length;
  if (n === 0) return [];
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  return paneIds.map((paneId, i) => {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols;
    const col = i - row * cols;
    return { paneId, left: pct(col, inRow), top: pct(row, rows), width: pct(1, inRow), height: pct(1, rows) };
  });
}

export function cellsFor(tab: TabNode): Cell[] {
  const l = tab.layout;
  if (!l || !isConsistentLayout(l, tab.paneIds)) return evenGrid(tab.paneIds);
  const byId = new Map(l.panes.map((r) => [r.paneId, r]));
  return tab.paneIds.map((paneId) => {
    const r = byId.get(paneId)!;
    return { paneId, left: pct(r.x, l.width), top: pct(r.y, l.height), width: pct(r.w, l.width), height: pct(r.h, l.height) };
  });
}

/**
 * Which panes of a tab get a live stream (the rest show a placeholder). `recent` = panes remembered as live/focused, oldest first.
 * herdr's focused pane goes first ONLY while nothing is remembered (the first live set): later tree pushes never reshuffle the live panes.
 * A controlled pane is always live. Panes that left the tree are dropped silently and their slot refilled in document order.
 */
export function chooseLive(order: string[], o: { focused?: string; controlled?: string; recent: string[]; cap: number }): { live: string[]; placeholders: string[] } {
  const inOrder = new Set(order);
  const recent = o.recent.filter((id) => inOrder.has(id)); // only this tab's panes count as "remembered" (a new tab starts a first live set)
  const live: string[] = [];
  const add = (id: string | undefined) => {
    if (id !== undefined && inOrder.has(id) && !live.includes(id) && live.length < o.cap) live.push(id);
  };
  add(o.controlled);
  if (recent.length === 0) add(o.focused);
  else recent.slice(-o.cap).forEach(add);
  order.forEach(add);
  return { live, placeholders: order.filter((id) => !live.includes(id)) };
}

/**
 * "Go live" on a placeholder: the least recently focused live pane that is not controlled gives up its slot (position kept).
 * Returns the new live list, `live` itself when `want` is already live, or undefined when nothing can be swapped.
 */
export function goLive(live: string[], want: string, o: { controlled?: string; recent: string[] }): string[] | undefined {
  if (live.includes(want)) return live;
  let victim: string | undefined;
  let best = Infinity;
  for (const id of live) {
    if (id === o.controlled) continue;
    const at = o.recent.lastIndexOf(id); // -1 = never focused = oldest
    if (at < best) { best = at; victim = id; }
  }
  return victim === undefined ? undefined : live.map((id) => (id === victim ? want : id));
}
