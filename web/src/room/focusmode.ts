// lc85 F5: the two keys of Focus Mode on the room's team view. Pure.

interface Key { key: string; code: string; altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; defaultPrevented: boolean; target: { tagName?: string; isContentEditable?: boolean; closest?(sel: string): unknown } | null }
const typing = (t: Key["target"]): boolean => t !== null && (t.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName ?? "") || Boolean(t.closest?.(".xterm, .history-dialog")));

/** What closes on its own Escape and therefore goes first. A closed popover stays in the page: only a shown one counts. */
export const OVERLAYS = '[aria-modal="true"], dialog[open], [role="dialog"], [role="menu"], [role="listbox"]';

/** Alt+Shift+F toggles: a modifier, so no single character key to trip over (WCAG 2.1.4). */
export const focusKey = (e: Key, overlay: boolean): boolean => !overlay && e.code === "KeyF" && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && !typing(e.target);
export const exitKey = (e: Key, overlay: boolean): boolean => !overlay && e.key === "Escape" && !e.defaultPrevented && !typing(e.target);
