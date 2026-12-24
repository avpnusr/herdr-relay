// [lc94-p10b] A "..." button with its menu (ui/Menu.tsx): a member's row and the team header. The caller says whether it is open, so only one is.
import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import { Icon } from "./room/Icon.tsx";
import { Menu } from "./ui/Menu.tsx";

export function MemberMenu({ id, label, testid, buttonClass, open, onOpen, children }: { id: string; label: string; testid: string; buttonClass: string; open: boolean; onOpen(open: boolean): void; children: ComponentChildren }) {
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span class="side-more-wrap" ref={wrap}>
      <button type="button" ref={button} class={buttonClass} data-testid={testid} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => onOpen(!open)}><Icon name="more" /></button>
      {open && <Menu id={id} label={label} anchor={button} within={wrap} onClose={() => onOpen(false)}>{children}</Menu>}
    </span>
  );
}
