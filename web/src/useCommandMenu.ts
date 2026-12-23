// The command menu's wiring in the Shell [lc67 C2-T3]: ONE document keydown listener (CAPTURE phase: xterm stops the event from bubbling) for Ctrl/Cmd+K, and the focus return after a close.
import { useEffect, useRef } from "preact/hooks";
import { commandKey } from "./commandkeys.ts";
import { cmdOpen, returnCommandFocus, toggleCommand } from "./commandstate.ts";
import { panelOpen } from "./panelstate.ts";
import { useSignal } from "./useSignal.ts";

/** Returns whether the menu is open. `overlayOpen`: another overlay (settings, a dialog) is open, so the close does not take the focus back from it. */
export function useCommandMenu(overlayOpen: boolean): boolean {
  const open = useSignal(cmdOpen);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (panelOpen.get()) return; // the settings panel is modal: nothing behind it reacts
      if (commandKey(e, cmdOpen.get()) !== "toggle") return; // every other key is the dialog's own, or the page's
      if (!cmdOpen.get() && document.querySelector(".backdrop, .scroll-overlay, .ui-menu") !== null) return; // a dialog or an action menu (top layer) is open: the palette does not open over it
      e.preventDefault();
      e.stopPropagation();
      toggleCommand();
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, []);
  const was = useRef(false);
  useEffect(() => { // the page is live again (the dialog is gone, .shell no longer inert): the opener takes the focus, once
    if (open) { was.current = true; return; }
    if (!was.current) return;
    was.current = false;
    if (!overlayOpen) returnCommandFocus();
  }, [open]);
  return open;
}
