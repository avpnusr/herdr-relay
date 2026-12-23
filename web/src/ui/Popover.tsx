// The shared popover [lc76 P0]: a native popover="auto" (top layer, light dismiss, one open at a time). Opens on click/tap, keyboard focus and mouse hover; behaviour in popover.ts.
// The trigger is a <button>: never put a Popover inside another button or link (a card puts it beside its card button). The panel holds text; the browser does not move the focus into it.
import { useEffect, useId, useMemo, useRef } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { placePopover, popoverControl } from "./popover.ts";

export interface PopoverProps {
  /** Accessible name of the trigger. */
  label: string;
  /** What the trigger shows (a logo, a ring). */
  trigger: ComponentChildren;
  /** The panel's content; also read to screen readers as the trigger's description. */
  children: ComponentChildren;
  /** Extra class on the wrapper, to place it. */
  class?: string;
  /** A press does this instead of toggling the panel; hover and keyboard focus still show it [lc90-t9]. */
  onPress?: () => void;
}

export function Popover({ label, trigger, children, class: cls, onPress }: PopoverProps) {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const isOpen = (): boolean => panel.current?.matches(":popover-open") ?? false;
  const place = (): void => {
    const p = panel.current, b = button.current;
    if (p === null || b === null || !isOpen()) return;
    const at = placePopover(b.getBoundingClientRect(), p.getBoundingClientRect(), { width: document.documentElement.clientWidth, height: window.innerHeight });
    p.style.setProperty("--pop-x", `${at.x}px`); // CSSOM, not a style attribute: the CSP allows it
    p.style.setProperty("--pop-y", `${at.y}px`);
  };
  const ctl = useMemo(() => popoverControl({
    show: () => { panel.current?.showPopover(); place(); },
    hide: () => panel.current?.hidePopover(),
    isOpen,
    later: (fn, ms) => window.setTimeout(fn, ms),
    cancel: (h) => window.clearTimeout(h),
  }), []);
  // an ancestor taking the focus is a press on the panel's text (a drawer with a tabindex), not leaving
  const inside = (to: EventTarget | null): boolean | null => (to === null || wrap.current === null ? null : wrap.current.contains(to as Node) || (to as Node).contains(wrap.current));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => ctl.key(e);
    document.addEventListener("keydown", onKey, true); // capture: before the drawer's and the page's Escape listeners
    window.addEventListener("scroll", place, true); // a fixed panel stays with its trigger
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      ctl.dispose();
    };
  }, []);

  return (
    <span class={`ui-pop-wrap${cls === undefined ? "" : ` ${cls}`}`} ref={wrap} onPointerEnter={(e) => ctl.enter(e.pointerType)} onPointerLeave={(e) => ctl.leave(e.pointerType)}
      onFocusOut={(e) => ctl.blur(inside(e.relatedTarget))}>
      {/* popovertarget keeps the press on the trigger from light-dismissing; the browser's own toggle is cancelled, popover.ts decides */}
      <button type="button" class="ui-pop-btn" ref={button} popovertarget={id} aria-label={label} aria-describedby={id}
        onClick={onPress === undefined ? (e) => { e.preventDefault(); ctl.click(); } : (e) => { e.preventDefault(); ctl.dismiss(); onPress(); }}
        onFocus={(e) => { if (inside(e.relatedTarget) !== true) ctl.focus(e.currentTarget.matches(":focus-visible")); }}>{trigger}</button>
      <div class="ui-pop" id={id} ref={panel} popover="auto" onToggle={(e) => { if (e.newState === "closed") ctl.closed(); }}>{children}</div>
    </span>
  );
}
