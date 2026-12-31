// The settings panel's open state and its browser-history rules. The panel is not a route: opening pushes ONE history entry (same URL, so no
// hashchange) carrying a marker, so the browser's and iOS's Back closes it. Close calls history.back() only when the marker is present; an entry
// replaced by a redirect has none and is just closed. popstate follows the marker, a hashchange while open closes, a stale marker at load is cleared.
import { signal } from "./store.ts";

export const MARKER = { hwSettings: true } as const;

/** The part of `window` used here (a test passes a stub). */
export interface WinLike {
  history: { readonly state: unknown; pushState(state: unknown, title: string): void; replaceState(state: unknown, title: string): void; back(): void };
  addEventListener(type: "popstate" | "hashchange", fn: () => void): void;
  removeEventListener(type: "popstate" | "hashchange", fn: () => void): void;
}

export const panelOpen = signal(false);

let win: WinLike | undefined;
const marked = (w: WinLike): boolean => (w.history.state as { hwSettings?: unknown } | null)?.hwSettings === true;

let section: string | undefined;
/** SPIKE: the section a chip asked the panel to scroll to; the panel takes it once when it mounts. */
export const takePanelSection = (): string | undefined => { const s = section; section = undefined; return s; };

export function openPanel(scrollTo?: string): void {
  section = scrollTo;
  if (panelOpen.get()) return;
  if (win && !marked(win)) win.history.pushState(MARKER, "");
  panelOpen.set(true);
}

export function closePanel(): void {
  if (!panelOpen.get()) return;
  const m = win !== undefined && marked(win);
  panelOpen.set(false); // at once: back() is asynchronous, and a second close before the popstate must not go back a second time
  if (m) win!.history.back();
}

/** For an address that is not a page (`#/agents`, a notification tap): go Home, then open the panel there. After the hashchange, which closes an open one. */
export function openPanelAtHome(section: string): void {
  addEventListener("hashchange", () => openPanel(section), { once: true });
  location.replace("#/");
}

/** Closes the panel, THEN runs `fn` (a navigation): history.back() is asynchronous, so `fn` waits for the popstate of the marker entry, else Back would land on an empty marker.
 *  shortcut: no timeout if the popstate never comes (it always does for a marked entry); add one if a browser is seen to drop it. */
export function closePanelThen(fn: () => void): void {
  const w = win;
  if (!panelOpen.get() || w === undefined || !marked(w)) { closePanel(); fn(); return; }
  const done = () => { w.removeEventListener("popstate", done); fn(); };
  w.addEventListener("popstate", done); // after initPanel's own listener: the panel state is already updated when `fn` runs
  closePanel();
}

/** Registers the history listeners; returns the disposer (which also closes the panel). */
export function initPanel(w: WinLike): () => void {
  win = w;
  if (marked(w)) w.history.replaceState(null, ""); // a reload with the panel open: the marker of the dead panel goes
  panelOpen.set(false);
  const onPop = () => panelOpen.set(marked(w));
  const onHash = () => { if (panelOpen.get()) panelOpen.set(false); }; // a redirect or navigation replaced the entry: never leave a dead panel
  w.addEventListener("popstate", onPop);
  w.addEventListener("hashchange", onHash);
  return () => {
    w.removeEventListener("popstate", onPop);
    w.removeEventListener("hashchange", onHash);
    if (win === w) win = undefined;
    panelOpen.set(false);
  };
}

/** A key pressed while the panel is open: Escape closes it, and no key reaches the document-level handlers (e.g. `z` for zoom). */
export function handlePanelKey(e: { key: string; stopPropagation(): void }): void {
  e.stopPropagation();
  if (e.key === "Escape") closePanel();
}
