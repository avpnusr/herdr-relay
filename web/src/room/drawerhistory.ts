// The agent drawer's history rules on a phone [lc74 T9b], after panelstate.ts: opening pushes ONE entry (same URL, so no hashchange) with a marker, so the Back closes the drawer and stays in the room.
// The open state itself is RoomPage's. A marked entry always lies on top of a room entry, so going back from it never leaves the room.
import type { WinLike } from "../panelstate.ts";
import type { RoomReturn } from "./roomreturn.ts";

const marked = (w: WinLike): boolean => (w.history.state as { hwDrawer?: unknown } | null)?.hwDrawer === true;

let left: unknown; // the state already gone back from: back() is asynchronous, a second close before the popstate must not go back again
let entry: string | undefined; // the URL of the drawer's entry
export type DrawerWin = WinLike & { readonly location: { readonly href: string } };

/** The drawer is open: push the entry, unless this one is marked already (the Back from the terminal lands on it). Nothing on top of the settings panel's entry (diagnostics open, the phone rotated). */
export function enterDrawer(w: DrawerWin): void {
  if ((w.history.state as { hwSettings?: unknown } | null)?.hwSettings === true) return;
  entry = w.location.href;
  if (!marked(w)) w.history.pushState({ hwDrawer: true }, "");
}

/** The drawer was closed by the app: its entry goes. After the Back, or after a navigation, the entry is not marked and nothing happens. */
export function leaveDrawer(w: WinLike): void {
  entry = undefined; // a later Back to this URL closes nothing
  const s = w.history.state;
  if (!marked(w) || s === left) return;
  left = s;
  w.history.back();
}

/** Calls `close` when the Back left the drawer's entry; returns the disposer. A link out of the drawer fires popstate too, with another URL: closing there would beat a quick Back to the drawer.
 * A Back that LANDS on a marked entry while no drawer is open (left below by a push tap or a view change) goes on: it would show nothing. */
export function onDrawerBack(w: DrawerWin, close: () => void, isOpen: () => boolean): () => void {
  const onPop = () => {
    if (marked(w)) { if (!isOpen()) w.history.back(); }
    else if (w.location.href === entry) close();
  };
  w.addEventListener("popstate", onPop);
  return () => w.removeEventListener("popstate", onPop);
}

/** When the room mounts: the pane to reopen if this is the drawer's entry (the Back from the terminal); a marker with nothing to reopen (a reload) is cleared. */
export function drawerReturn(w: WinLike, ret: RoomReturn | undefined, session: string): string | undefined {
  if (!marked(w)) return undefined;
  if (ret?.session === session && ret.pane !== undefined) return ret.pane;
  w.history.replaceState(null, "");
  return undefined;
}
