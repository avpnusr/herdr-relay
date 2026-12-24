// The shared action menu [lc91-a]: a native popover="manual" (top layer, so no page z-index or overflow can cover it). The caller owns open/closed: it mounts <Menu> while open.
// Escape and a press outside come from useDismiss, so `onClose` must be idempotent. Placement is placePopover's, the same as the shared Popover.
import type { ComponentChildren, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Icon } from "../room/Icon.tsx";
import type { IconName } from "../room/icons.ts";
import { useDismiss } from "../useDismiss.ts";
import { placePopover } from "./popover.ts";

const ITEMS = '[role="menuitem"], [role="menuitemradio"]';

export interface MenuProps {
  id: string;
  /** Accessible name of the menu. */
  label: string;
  /** The button it opens under; it gets the focus back. */
  anchor: RefObject<HTMLElement | null>;
  /** The element that holds the button AND this menu: a press inside it does not close the menu. */
  within: RefObject<HTMLElement | null>;
  /** Focus the last item on open (ArrowUp on the button), else the first. */
  last?: boolean;
  onClose: () => void;
  children: ComponentChildren;
}

export function Menu({ id, label, anchor, within, last = false, onClose, children }: MenuProps) {
  const panel = useRef<HTMLDivElement>(null);
  const into = useRef<HTMLElement | null>(null); // a group row whose first choice takes the focus once it is rendered
  useDismiss(true, within, onClose);
  const items = (): HTMLElement[] => [...(panel.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
  const place = (): void => {
    const p = panel.current, a = anchor.current;
    if (p === null || a === null) return;
    const at = placePopover(a.getBoundingClientRect(), p.getBoundingClientRect(), { width: document.documentElement.clientWidth, height: window.innerHeight });
    p.style.setProperty("--pop-x", `${at.x}px`); // CSSOM, not a style attribute: the CSP allows it
    p.style.setProperty("--pop-y", `${at.y}px`);
  };

  useLayoutEffect(() => {
    const el = panel.current;
    el?.showPopover();
    place();
    const all = items();
    all[last ? all.length - 1 : 0]?.focus();
    window.addEventListener("resize", place); // never close on resize: opening the menu closes a phone keyboard
    window.visualViewport?.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      // back to the button only if the focus would be lost, never away from what was just pressed
      const f = document.activeElement;
      if (f === null || f === document.body || el?.contains(f) === true) anchor.current?.focus({ preventScroll: true });
    };
  }, []);
  // after every render: a group that opened or closed changes the height
  useLayoutEffect(() => {
    place();
    const row = into.current;
    if (row === null || row.getAttribute("aria-expanded") !== "true") return;
    into.current = null;
    const all = items();
    all[all.indexOf(row) + 1]?.focus();
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Tab") { onClose(); return; } // no preventDefault: the focus moves on
    const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(ITEMS)];
    const item = e.target as HTMLElement;
    const i = all.indexOf(item);
    const go = (to: number): void => { e.preventDefault(); all[(to + all.length) % all.length]?.focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "ArrowRight") {
      const open = item.getAttribute("aria-expanded");
      if (open === "true") go(i + 1);
      else if (open === "false") { e.preventDefault(); into.current = item; item.click(); }
    } else if (e.key === "ArrowLeft") {
      const isOpenRow = (x: HTMLElement): boolean => x.getAttribute("aria-expanded") === "true";
      const row = isOpenRow(item) ? item : item.getAttribute("role") === "menuitemradio" ? all.slice(0, i).reverse().find(isOpenRow) : undefined;
      if (row === undefined) return;
      e.preventDefault();
      row.focus();
      row.click();
    }
  };

  return <div class="ui-menu" id={id} ref={panel} popover="manual" role="menu" aria-label={label} onKeyDown={onKeyDown}>{children}</div>;
}

export interface MenuItemProps {
  icon?: IconName;
  /** Muted text at the end of the row (the current choice). */
  trail?: ComponentChildren;
  /** Given: one choice of a group (menuitemradio); the chosen one shows a check in place of the icon. */
  checked?: boolean;
  /** Given: this row opens and closes a group of choices directly below it; it shows the chevron. */
  expanded?: boolean;
  /** Given: a link, else a button. */
  href?: string;
  onClick: (e: MouseEvent) => void;
  "data-testid"?: string;
  children: ComponentChildren;
  /** Takes something away: the word is red. */
  danger?: boolean;
}

export function MenuItem({ icon, trail, checked, expanded, danger, href, onClick, "data-testid": testid, children }: MenuItemProps) {
  const radio = checked !== undefined;
  const mark = radio ? (checked ? "check" : undefined) : icon;
  const common = { class: danger === true ? "ui-menu-i ui-menu-danger" : "ui-menu-i", role: radio ? "menuitemradio" : "menuitem", tabIndex: -1, "aria-checked": checked, "aria-expanded": expanded, "data-testid": testid, onClick } as const;
  const inner = [
    <span key="i" class="ui-menu-ic">{mark !== undefined && <Icon name={mark} />}</span>,
    <span key="t" class="ui-menu-tx">{children}</span>,
    (trail !== undefined || expanded !== undefined) && <span key="r" class="ui-menu-tr">{trail}{expanded !== undefined && <Icon name={expanded ? "chevron-down" : "chevron-right"} />}</span>,
  ];
  return href !== undefined ? <a {...common} href={href}>{inner}</a> : <button {...common} type="button">{inner}</button>;
}

export function MenuSep() {
  return <div class="ui-menu-sep" role="separator" />;
}
