// The top bar [lc67 C1-T5]: one slim row above every page of .work. Left: the session switcher (the current session; a list of the others as links). Right: the usage rings.
// Between them the command menu's trigger [lc67 C2-T3]. No page title (pages keep their own header). The drawer toggle stays where it is: PhoneNav's Menu, or the tab strip's.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { SessionSummary } from "../../src/shared/protocol.ts";
import { openCommand } from "./commandstate.ts";
import { shortcutOf } from "./commandview.ts";
import { Dot } from "./Dot.tsx";
import { Icon } from "./room/Icon.tsx";
import { switchItems, switchLabel } from "./topbarview.ts";
import { UsageRings } from "./UsageRings.tsx";
import { useDismiss } from "./useDismiss.ts";

function SessionSwitch({ sessions, order, selected }: { sessions: SessionSummary[]; order: readonly string[]; selected: string | undefined }) {
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setMenu(false), []);
  useDismiss(menu, wrap, close); // Escape or a press outside closes the list
  useEffect(() => { // Escape gives focus back to the chip
    if (!menu) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") toggle.current?.focus(); };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [menu]);
  useEffect(() => { if (menu) wrap.current?.querySelector<HTMLElement>('[aria-current="true"], .top-menu a')?.focus(); }, [menu]); // the current session (else the first) gets focus
  const items = switchItems(sessions, order, selected);
  if (items.length === 0) return null;
  const label = switchLabel(items, selected);
  const current = items.find((i) => i.current);
  return (
    <div class="top-switch" ref={wrap}>
      <button type="button" class="top-chip" ref={toggle} data-testid="top-session" aria-expanded={menu} aria-controls="top-session-list" aria-label={`Switch session, now ${label}`} onClick={() => setMenu(!menu)}>
        {current !== undefined && <Dot state={current.dot} />}
        <span class="top-chip-nm" dir="auto">{label}</span>
        <Icon name="chevron-down" />
      </button>
      {menu && (
        <div class="top-menu" id="top-session-list" data-testid="top-session-list">
          {items.map((i) => (
            <a key={i.name} class={`top-menu-i${i.current ? " is-on" : ""}`} data-testid="top-session-item" data-session={i.name} href={i.href} aria-current={i.current ? "true" : undefined} onClick={close}>
              <Dot state={i.dot} /><span class="top-chip-nm" dir="auto">{i.label}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function TopBar({ sessions, order, selected }: { sessions: SessionSummary[]; order: readonly string[]; selected: string | undefined }) {
  const short = shortcutOf(typeof navigator === "undefined" ? "" : navigator.platform);
  return (
    <div class="top-bar" data-testid="top-bar">
      <SessionSwitch sessions={sessions} order={order} selected={selected} />
      <button type="button" class="top-search" data-testid="palette-open" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" aria-label={`Search and jump (${short.label})`} onClick={() => openCommand()}>
        <Icon name="search" />
        <span class="top-search-t">Search</span>
        <kbd class="top-search-k" aria-hidden="true">{short.kbd}</kbd>
      </button>
      <UsageRings />
    </div>
  );
}
