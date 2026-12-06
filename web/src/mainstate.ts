// Pure decisions of the main area: what is rendered for a tab (grid, zoom, single, phone), which panes keep a live stream,
// who may be controlled, when `z` zooms. The components (MainArea, PaneTerminal) only apply them.
import type { TabNode } from "../../src/shared/protocol.ts";
import { cellsFor, chooseLive, goLive } from "./layout.ts";
import { paneKey } from "./panes.ts";
import type { PaneVariant } from "./term.ts";

/** Live panes per connection. Mirrors `perConnection` of DEFAULT_STREAM_LIMITS in src/server/streams.ts (the server enforces it; the client only plans with it). */
export const STREAM_CAP = 4;

// The pane key (panes.ts) is also the component key: the same key in the grid and zoomed keeps the xterm instance, its stream, sid and lease.

export interface Rect { left: number; top: number; width: number; height: number }
export interface PlanItem {
  key: string;
  paneId: string;
  variant: PaneVariant;
  rect: Rect;
  kind: "live" | "placeholder";
  /** A controlled pane that is not on screen (another one is zoomed or chosen on a phone) stays mounted so its stream and lease survive. */
  hidden: boolean;
}
export interface Plan {
  items: PlanItem[];
  /** The panes that hold a stream (mounted terminals, hidden controlled one included). */
  live: string[];
  /** The zoomed pane, when a valid zoom applies. */
  zoomed?: string;
  /** Phone only: all panes of a multi-pane tab, for the switcher chips. */
  switcher: string[];
}

const FULL: Rect = { left: 0, top: 0, width: 100, height: 100 };

export function planMain(o: {
  session: string; tab: TabNode; zoom?: string; narrow: boolean; phonePane?: string; controlled?: string; recent: string[]; cap: number;
}): Plan {
  const { session, tab } = o;
  const ids = tab.paneIds;
  const has = (p: string | undefined): p is string => p !== undefined && ids.includes(p);
  const item = (paneId: string, variant: PaneVariant, rect: Rect, kind: "live" | "placeholder", hidden = false): PlanItem =>
    ({ key: paneKey(session, paneId), paneId, variant, rect, kind, hidden });
  const withControlled = (items: PlanItem[]): PlanItem[] => {
    // the controlled pane of this tab stays mounted (hidden) when it is not shown, so zoom never ends control
    const c = o.controlled;
    if (!has(c) || items.some((i) => i.paneId === c)) return items;
    const cell = cellsFor(tab).find((x) => x.paneId === c);
    return [...items, item(c, "cell", cell ?? FULL, "live", true)];
  };
  const done = (items: PlanItem[], extra: Partial<Plan> = {}): Plan => ({
    items, live: items.filter((i) => i.kind === "live").map((i) => i.paneId), switcher: [], ...extra,
  });

  if (ids.length === 0) return done([]);

  if (o.narrow) {
    const shown = has(o.phonePane) ? o.phonePane : has(o.zoom) ? o.zoom : has(tab.layout?.focusedPane) ? tab.layout!.focusedPane! : ids[0];
    return done(withControlled([item(shown, "single", FULL, "live")]), { switcher: ids.length > 1 ? ids : [] });
  }
  if (ids.length === 1) return done([item(ids[0], "single", FULL, "live")]);

  const zoomed = has(o.zoom) ? o.zoom : undefined;
  if (zoomed !== undefined) return done(withControlled([item(zoomed, "zoom", FULL, "live")]), { zoomed });

  const { live } = chooseLive(ids, { focused: tab.layout?.focusedPane, controlled: o.controlled, recent: o.recent, cap: o.cap });
  const isLive = new Set(live);
  return done(cellsFor(tab).map((c) => item(c.paneId, "cell", c, isLive.has(c.paneId) ? "live" : "placeholder")));
}

/** Most recently used last. */
export const touch = (recent: string[], pane: string): string[] => [...recent.filter((p) => p !== pane), pane];

/** "Go live" on a placeholder: the new live list and recency order, or undefined when every live pane is controlled. */
export function applyGoLive(live: string[], recent: string[], want: string, controlled: string | undefined): { live: string[]; recent: string[] } | undefined {
  const next = goLive(live, want, { controlled, recent });
  if (next === undefined) return undefined;
  const order = [...recent.filter((p) => next.includes(p)), ...next.filter((p) => !recent.includes(p))];
  return { live: next, recent: touch(order, want) };
}

/** The single controlled pane of the view: a pane reports it took or lost control; a late "lost" of an earlier pane never clears a newer one. */
export function reduceControl(current: string | undefined, pane: string, controlled: boolean): string | undefined {
  if (controlled) return pane;
  return current === pane ? undefined : current;
}
/** True for every pane except the controlled one: such a pane releases its own control (one controlled pane per view). */
export const controlledElsewhere = (current: string | undefined, pane: string): boolean => current !== undefined && current !== pane;
export const shouldRelease = (mode: "observe" | "control", elsewhere: boolean): boolean => mode === "control" && elsewhere;

/** Where the extra keys (Esc, Tab, arrows, Ctrl) go: the controlled pane, but only while it is on screen. A hidden controlled pane gets nothing. */
export const extraKeyTarget = (plan: Plan, controlled: string | undefined): string | undefined =>
  controlled !== undefined && plan.items.some((i) => i.paneId === controlled && !i.hidden) ? controlled : undefined;

/** `z` toggles zoom only from outside a terminal or a text field: a controlled xterm receives the key, and modifiers belong to the browser. */
export function zoomKeyAllowed(e: {
  key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean;
  target: { tagName?: string; isContentEditable?: boolean; closest?(sel: string): unknown } | null;
}): boolean {
  if (e.key !== "z" || e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target;
  if (t === null) return true;
  if (t.isContentEditable === true) return false;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName ?? "")) return false;
  return !t.closest?.(".xterm, .history-dialog, .cell.hidden");
}

/** The first choice seeds from herdr's focus and is then pinned; it is replaced only when the pinned pane is no longer one of `valid` (closed, other tab). */
export const repin = <T,>(current: T | undefined, valid: readonly T[], candidate: T | undefined): T | undefined =>
  current !== undefined && valid.includes(current) ? current : candidate;

/**
 * The pane a phone shows. A route that names a pane of this tab (an agent click in the sidebar) is the user's explicit choice and overrides the pin
 * when it CHANGES; otherwise the pin stays (a chip tap, a TUI focus change) unless that pane is gone, then the seed (the first shown pane) is taken.
 */
export function nextPhonePane(o: { phonePane?: string; routePane?: string; routeChanged: boolean; paneIds: readonly string[]; seed?: string }): string | undefined {
  if (o.routeChanged && o.routePane !== undefined && o.paneIds.includes(o.routePane)) return o.routePane;
  return repin(o.phonePane, o.paneIds, o.seed);
}

/** The pane that has the browser's focus: the pinned one, else the zoomed one, else herdr's focus (first choice only), else the first shown pane. */
export function effectiveFocus(o: { focused?: string; zoom?: string; herdrFocused?: string; shown: string[] }): string | undefined {
  return [o.focused, o.zoom, o.herdrFocused, o.shown[0]].find((p) => p !== undefined && o.shown.includes(p));
}
