// The slim frame above the terminals' tab strip [lc67 C2-T4]: the way back to the Team Room (the same agent's drawer reopens), the session name and the Spaces menu.
// Pane and tab navigation stay in TabStrip / the pane switcher; the drawer toggle on a phone is the tab strip's (this row has none). Every name is a text node.
import { useRef, useState } from "preact/hooks";
import { Icon } from "./room/Icon.tsx";
import { openAgent } from "./room/openagent.ts";
import { getRoomReturn } from "./room/roomreturn.ts";
import { spaceRows, type Selection } from "./shellstate.ts";
import { frameView, plainLeftClick, reopenPane } from "./terminalsframe.ts";
import { useDismiss } from "./useDismiss.ts";
import type { SessionTree } from "../../src/shared/protocol.ts";

export function TerminalsFrame({ session, tree, sel }: { session: string; tree: SessionTree | undefined; sel: Selection }) {
  const v = frameView(session, spaceRows(tree, sel));
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  useDismiss(open, wrap, close); // Escape or a press outside; the menu also closes when the focus leaves it, so it is never open while the focus is in a terminal
  return (
    <div class="tframe" data-testid="terminals-frame">
      <a
        class="tframe-back" data-testid="terminals-back" href={v.backHref}
        onClick={(e) => { const pane = plainLeftClick(e) ? reopenPane(session, getRoomReturn()) : undefined; if (pane !== undefined) openAgent(session, pane); }}
      >
        <Icon name="chevron-left" />
        <span>Team room</span>
      </a>
      <span class="tframe-session" data-testid="terminals-session" dir="auto">{session}</span>
      {v.spaces.length > 0 && (
        <div
          class="tframe-spaces" ref={wrap}
          onFocusOut={(e) => { if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) close(); }}
          onKeyDown={(e) => { if (open && e.key === "Escape") { e.preventDefault(); close(); toggle.current?.focus(); } }}
        >
          <button type="button" class="tframe-btn" ref={toggle} data-testid="terminals-spaces" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span>Spaces</span>
            <Icon name="chevron-down" />
          </button>
          {open && (
            <div class="tframe-menu" data-testid="terminals-spaces-menu" role="group" aria-label="Spaces">
              {v.spaces.map((s) => (
                <a key={s.workspaceId} class="tframe-space" data-testid="terminals-space" href={s.href} aria-current={s.selected ? "true" : undefined} onClick={close} dir="auto">
                  {s.label}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
