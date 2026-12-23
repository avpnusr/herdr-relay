// The shared popover's behaviour [lc76 P0], without DOM or Preact so node can test it: when it opens and closes (Popover.tsx) and where it sits.

export const HOVER_MS = 200; // hover intent, and the grace to cross the gap from the trigger to the panel
const EDGE = 8; // px to the view's edges and to the trigger

export interface PopoverHost {
  show(): void;
  hide(): void;
  isOpen(): boolean;
  later(fn: () => void, ms: number): number;
  cancel(handle: number): void;
}

export function popoverControl(host: PopoverHost) {
  let timer: number | undefined;
  let by: "click" | "focus" | "hover" | undefined; // who opened it: only a hover one closes when the pointer leaves, only a clicked one closes on a click
  const drop = (): void => { if (timer !== undefined) host.cancel(timer); timer = undefined; };
  const open = (how: NonNullable<typeof by>): void => { by = how; if (!host.isOpen()) host.show(); };
  const close = (): void => { drop(); by = undefined; if (host.isOpen()) host.hide(); };
  return {
    click(): void { drop(); if (by === "click" && host.isOpen()) close(); else open("click"); },
    /** `visible`: the focus came from the keyboard (:focus-visible). A pointer's focus is followed by its click. */
    focus(visible: boolean): void { if (visible && !host.isOpen()) open("focus"); },
    enter(pointerType: string): void {
      if (pointerType !== "mouse") return;
      drop();
      if (!host.isOpen()) timer = host.later(() => open("hover"), HOVER_MS);
    },
    leave(pointerType: string): void {
      if (pointerType !== "mouse") return;
      drop();
      if (by === "hover" && host.isOpen()) timer = host.later(close, HOVER_MS);
    },
    /** `inside`: the focus went to an element of the popover or its trigger; null: to nothing (the browser's light dismiss covers a press outside). */
    blur(inside: boolean | null): void { if (inside === false) close(); },
    /** Escape on an open popover is consumed: the drawer and the page behind must not close with it. */
    key(e: { key: string; preventDefault(): void; stopPropagation(): void }): void {
      if (e.key !== "Escape" || !host.isOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    },
    /** The trigger does something else now (its press opens another view): the panel goes. */
    dismiss: close,
    /** The browser closed it (a press outside, another popover opened). */
    closed(): void { drop(); by = undefined; },
    dispose: drop,
  };
}

/** Viewport position: centred under the trigger, above it when only there is room, always inside the view. */
export function placePopover(t: { left: number; top: number; bottom: number; width: number }, size: { width: number; height: number }, view: { width: number; height: number }): { x: number; y: number } {
  const clamp = (v: number, max: number): number => Math.max(EDGE, Math.min(v, max - EDGE));
  const below = t.bottom + EDGE, above = t.top - EDGE - size.height;
  const y = below + size.height <= view.height - EDGE || above < EDGE ? clamp(below, view.height - size.height) : above;
  return { x: clamp(t.left + t.width / 2 - size.width / 2, view.width - size.width), y };
}
