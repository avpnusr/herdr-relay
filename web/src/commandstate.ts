// The command menu's open state [lc67 C2-T2]: a signal like `panelOpen`, and the element to give the focus back to. Not a route and not a history marker.
// Closing does not move focus (the dialog is still mounted and the page behind it inert); the dialog calls `returnCommandFocus` once the page is live again, unless the chosen action opened another overlay.
import { signal } from "./store.ts";

export interface Focusable { focus(): void; isConnected?: boolean }
/** Where the opener comes from: the active element, and the palette's trigger as the fallback (a test passes stubs). */
export interface OpenerEnv { active(): Focusable | null; trigger(): Focusable | null }

export const domEnv: OpenerEnv = {
  active: () => (typeof document === "undefined" || document.activeElement === document.body ? null : (document.activeElement as HTMLElement | null)),
  trigger: () => (typeof document === "undefined" ? null : document.querySelector<HTMLElement>('[data-testid="palette-open"]')),
};

export const cmdOpen = signal(false);

let opener: Focusable | null = null;
let armed = false; // set by an open, spent by the one return
let lookup: OpenerEnv = domEnv;

export function openCommand(env: OpenerEnv = domEnv): void {
  if (cmdOpen.get()) return;
  lookup = env;
  opener = env.active();
  armed = true;
  cmdOpen.set(true);
}

export function closeCommand(): void {
  cmdOpen.set(false);
}

export function toggleCommand(env: OpenerEnv = domEnv): void {
  if (cmdOpen.get()) closeCommand(); else openCommand(env);
}

/** Focus the element the menu was opened from (or the trigger when it is gone), once. */
export function returnCommandFocus(): void {
  if (!armed) return;
  armed = false;
  const o = opener !== null && opener.isConnected !== false ? opener : lookup.trigger();
  opener = null;
  try { o?.focus(); } catch { /* an element that cannot take focus any more: nothing to do */ }
}
